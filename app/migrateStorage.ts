import 'server-only'
import { createHash } from 'node:crypto'
import { get, list } from '@vercel/blob'
import { audioType, validAudio } from './audioFiles'
import { fileKeys, type RecordItem } from './music'
import { validSheet } from './storage'
import * as gcs from './gcs'

const catalogKey = 'music/catalog.json'
const settingsKey = 'permissions/readers.json'
const maxBatch = 250
const read = (key: string) =>
  get(key, {
    access: 'private',
    useCache: false,
    headers: { 'accept-encoding': 'identity' },
    abortSignal: AbortSignal.timeout(120_000),
  })
type FileInfo = { key: string; size: number; etag: string }

async function media() {
  const files = new Map<string, FileInfo>()
  const cursors = new Set<string>()
  let cursor: string | undefined
  for (;;) {
    const page = await list({ cursor, limit: 1000, abortSignal: AbortSignal.timeout(30_000) })
    for (const { pathname: key, size, etag, uploadedAt } of page.blobs) {
      if (!(key.startsWith('music/') && validSheet.test(key.slice(6))) && !validAudio.test(key))
        continue
      if (files.has(key) || !Number.isSafeInteger(size) || size <= 0)
        throw Error('Invalid source inventory.')
      files.set(key, { key, size, etag: etag || uploadedAt?.toISOString() })
    }
    if (!page.hasMore) return files
    if (!page.cursor || cursors.has(page.cursor)) throw Error('Incomplete source inventory.')
    cursor = page.cursor
    cursors.add(cursor)
  }
}

function parse(bytes: Uint8Array) {
  try {
    return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes))
  } catch {
    throw Error('Unreadable storage metadata.')
  }
}

async function snapshot() {
  const [objects, catalog, settings] = await Promise.all([
    media(),
    read(catalogKey),
    read(settingsKey),
  ])
  if (catalog?.statusCode !== 200 || (settings && settings.statusCode !== 200))
    throw Error('Missing library metadata.')
  const catalogBytes = new Uint8Array(await new Response(catalog.stream).arrayBuffer())
  const settingsBytes = settings
    ? new Uint8Array(await new Response(settings.stream).arrayBuffer())
    : Buffer.from(
        JSON.stringify({ publicRead: process.env.VALVE_PUBLIC_READ === 'enabled', readers: [] }),
      )
  const entries = parse(catalogBytes) as [string, RecordItem | null][]
  const permissions = parse(settingsBytes)
  if (
    !Array.isArray(entries) ||
    typeof permissions?.publicRead !== 'boolean' ||
    !Array.isArray(permissions.readers) ||
    !permissions.readers.every((email: unknown) => typeof email === 'string')
  )
    throw Error('Invalid library metadata.')
  const referenced = new Set<string>()
  for (const entry of entries) {
    if (!Array.isArray(entry) || entry.length !== 2) throw Error('Invalid catalog entry.')
    const item = entry[1]
    if (item === null || item?.kind === 'set') continue
    if (item?.kind !== 'piece' && item?.kind !== 'resource') throw Error('Unknown catalog record.')
    for (const key of fileKeys(item)) {
      if (!key.startsWith('/scores/')) referenced.add(validAudio.test(key) ? key : 'music/' + key)
    }
  }
  // Sort independently of provider pagination. The fingerprint binds each media
  // object version and both private documents to a single source snapshot.
  const files = [...objects.values()].sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0))
  const fingerprint = createHash('sha256')
    .update(catalogBytes)
    .update('\0')
    .update(settingsBytes)
    .update('\0')
    .update(JSON.stringify(files))
    .digest('hex')
  const audio = files.filter((f) => f.key.startsWith('audio/')).length
  const stats = {
    files: files.length,
    bytes: files.reduce((n, f) => n + f.size, 0),
    audio,
    sheets: files.length - audio,
    referenced: referenced.size,
    missing: [...referenced].filter((key) => !objects.has(key)).length,
    fingerprint,
  }
  return { files, catalogBytes, settingsBytes, stats }
}

export async function inventory() {
  return (await snapshot()).stats
}

async function checked(fingerprint: string) {
  if (process.env.VALVE_STORAGE !== 'copying') throw Error('Storage copying is disabled.')
  const source = await snapshot()
  if (source.stats.fingerprint !== fingerprint)
    throw Error('Source library changed. Repeat inventory.')
  if (source.stats.missing) throw Error('Referenced files are missing from the source.')
  return source
}

type Metadata = Awaited<ReturnType<typeof gcs.head>>
function verify(file: Metadata, size: number, digest: string) {
  if (file.size !== size || !digest || file.md5Hash !== digest)
    throw Error('Storage verification failed.')
}
const checksum = (bytes: Uint8Array) => createHash('md5').update(bytes).digest('base64')

// All writes are conditional creates. A completed object from a prior attempt
// is reusable only if the source length and checksum both match.
async function createJSON(key: string, bytes: Uint8Array) {
  try {
    verify(
      await gcs.putObject(key, bytes, { contentType: 'application/json' }),
      bytes.length,
      checksum(bytes),
    )
  } catch (e) {
    if (!(e instanceof gcs.BlobPreconditionFailedError)) throw e
    verify(await gcs.head(key), bytes.length, checksum(bytes))
  }
}

async function transfer({ key, size }: FileInfo) {
  const existing = await gcs.head(key).catch((e) => {
    if (e instanceof gcs.BlobNotFoundError) return null
    throw e
  })
  const source = await read(key)
  if (source?.statusCode !== 200) throw Error('Source file unavailable.')
  const hash = createHash('md5')
  let count = 0
  const stream = source.stream.pipeThrough(
    new TransformStream<Uint8Array, Uint8Array>({
      transform(chunk, controller) {
        count += chunk.byteLength
        hash.update(chunk)
        controller.enqueue(chunk)
      },
    }),
  )
  if (existing) await stream.pipeTo(new WritableStream())
  const destination =
    existing ??
    (await gcs.putObject(key, stream, {
      contentType: audioType(key) ?? 'image/jpeg',
      length: size,
    }))
  if (count !== size) throw Error('Source file size changed.')
  const digest = hash.digest('base64')
  verify(destination, size, digest)
  return { digest, existing: !!existing }
}

async function bounded<T, U>(items: T[], concurrency: number, fn: (item: T) => Promise<U>) {
  const results: U[] = []
  for (let i = 0; i < items.length; i += concurrency) {
    results.push(...(await Promise.all(items.slice(i, i + concurrency).map(fn))))
  }
  return results
}

const receipt = (fingerprint: string, offset: number) =>
  'migration/' + fingerprint + '/' + offset + '.json'

export async function copyBatch(offset: number, limit: number, fingerprint: string) {
  if (
    !Number.isSafeInteger(offset) ||
    offset < 0 ||
    !Number.isSafeInteger(limit) ||
    limit < 1 ||
    limit > maxBatch
  )
    throw Error('Invalid copy batch.')
  const { files } = await checked(fingerprint)
  if (offset > files.length) throw Error('Invalid copy offset.')
  const batch = files.slice(offset, offset + limit)
  const results = await bounded(batch, 6, transfer)
  // A small receipt lets final verification compare each destination hash to
  // its source without paying to transfer the entire Vercel library twice.
  if (batch.length)
    await createJSON(
      receipt(fingerprint, offset),
      Buffer.from(JSON.stringify(results.map((r) => r.digest))),
    )
  const existing = results.filter((r) => r.existing).length
  const next = offset + batch.length
  return {
    offset,
    next,
    files: batch.length,
    bytes: batch.reduce((n, f) => n + f.size, 0),
    copied: batch.length - existing,
    existing,
    done: next === files.length,
  }
}

export async function finishCopy(fingerprint: string) {
  const { files, stats } = await checked(fingerprint)
  const hashes: string[] = []
  while (hashes.length < files.length) {
    const result = await gcs.get(receipt(fingerprint, hashes.length))
    if (!result) throw Error('Missing transfer batch.')
    const values = parse(new Uint8Array(await new Response(result.stream).arrayBuffer()))
    if (
      !Array.isArray(values) ||
      !values.length ||
      hashes.length + values.length > files.length ||
      !values.every((v) => typeof v === 'string' && v.length === 24)
    )
      throw Error('Invalid transfer receipt.')
    hashes.push(...values)
  }
  await bounded(
    files.map((file, i) => ({ ...file, digest: hashes[i] })),
    12,
    async (file) => {
      verify(await gcs.head(file.key), file.size, file.digest)
    },
  )
  const { settingsBytes, catalogBytes } = await checked(fingerprint)
  // Publish permissions first. The app refuses to open an incomplete destination.
  await createJSON(settingsKey, settingsBytes)
  await createJSON(catalogKey, catalogBytes)
  for (const [key, bytes] of [
    [settingsKey, settingsBytes],
    [catalogKey, catalogBytes],
  ] as const) {
    const data = await gcs.get(key)
    if (!data || !Buffer.from(await new Response(data.stream).arrayBuffer()).equals(bytes))
      throw Error('Metadata read-back verification failed.')
  }
  return { files: stats.files, bytes: stats.bytes, verified: files.length, ready: true }
}
