import 'server-only'
import { googleAccessToken } from './gcpAuth'
import { audioType, maxAudioBytes, validAudio } from './audioFiles'

// Only the server can read objects. A recording upload gets a single-use
// session for one new object, never a Google access token.
const host = 'https://storage.googleapis.com'
const fields = 'generation,size,contentType,md5Hash,crc32c'
export class BlobPreconditionFailedError extends Error {}
export class BlobNotFoundError extends Error {}

function endpoint(key: string, upload?: 'media' | 'resumable', match = '0') {
  const bucket = process.env.VALVE_GCS_BUCKET?.trim()
  if (!bucket || !/^[a-z0-9][a-z0-9._-]{1,220}[a-z0-9]$/.test(bucket))
    throw Error('Google Cloud Storage bucket is not configured.')
  if (!key || key === '.' || key === '..') throw Error('Invalid object name.')
  const base = host + (upload ? '/upload' : '') + '/storage/v1/b/' + bucket + '/o'
  if (!upload) return new URL(base + '/' + encodeURIComponent(key))
  if (!/^\d+$/.test(match)) throw Error('Invalid object generation.')
  const url = new URL(base)
  url.searchParams.set('uploadType', upload)
  url.searchParams.set('name', key)
  url.searchParams.set('ifGenerationMatch', match)
  return url
}

type Init = RequestInit & { duplex?: 'half' }
async function request(url: URL, init: Init) {
  const headers = new Headers(init.headers)
  headers.set('Authorization', 'Bearer ' + (await googleAccessToken()))
  const response = await fetch(url, {
    ...init,
    signal: init.signal ?? AbortSignal.timeout(90_000),
    headers,
    cache: 'no-store',
    redirect: 'error',
  }).catch(() => null)
  if (!response) throw Error('Could not contact Google Cloud Storage.')
  if (response.ok) return response
  // Avoid returning upstream error bodies, bucket URLs or response headers to clients.
  // Next.js may tee a GET response. Waiting on one branch's cancellation
  // can deadlock until the framework releases the other branch.
  void response.body?.cancel().catch(() => {})
  if (response.status === 404) throw new BlobNotFoundError('Object not found.')
  if (response.status === 412) throw new BlobPreconditionFailedError('Object version changed.')
  throw Error('Google Cloud Storage request failed (HTTP ' + response.status + ').')
}

// A generation is an opaque decimal string. Converting it to a JS number
// can lose precision and cause incorrect compare-and-swap writes.
async function metadata(res: Response) {
  const value = await res.json().catch(() => null)
  const size = Number(value?.size)
  if (
    typeof value?.generation !== 'string' ||
    !/^\d+$/.test(value.generation) ||
    value.size == null ||
    !Number.isSafeInteger(size) ||
    size < 0
  )
    throw Error('Invalid Google Cloud Storage metadata.')
  return {
    etag: value.generation as string,
    size,
    contentType:
      typeof value.contentType === 'string'
        ? (value.contentType as string)
        : 'application/octet-stream',
    md5Hash: typeof value.md5Hash === 'string' ? (value.md5Hash as string) : undefined,
    crc32c: typeof value.crc32c === 'string' ? (value.crc32c as string) : undefined,
  }
}

export async function head(key: string, options: { abortSignal?: AbortSignal } = {}) {
  const url = endpoint(key)
  url.searchParams.set('fields', fields)
  return metadata(await request(url, { method: 'GET', signal: options.abortSignal }))
}

type ReadOptions = {
  access: 'private'
  useCache?: false
  headers?: HeadersInit
  abortSignal?: AbortSignal
}
export async function get(key: string, options: ReadOptions = { access: 'private' }) {
  const url = endpoint(key)
  url.searchParams.set('alt', 'media')
  const headers = new Headers({ 'Accept-Encoding': 'identity' })
  const range = new Headers(options.headers).get('range')
  if (range) headers.set('Range', range)
  try {
    const init = { method: 'GET', headers, signal: options.abortSignal }
    let res = await request(url, init)
    // Read the version and bytes together. A separate metadata read could
    // race a concurrent update to the catalog or access settings.
    let etag = res.headers.get('x-goog-generation') ?? ''
    if (key.endsWith('.json') && !/^\d+$/.test(etag)) {
      // Some proxies omit custom headers. In that case discard these bytes
      // and require the version from metadata on the replacement download.
      void res.body?.cancel().catch(() => {})
      etag = (await head(key, options)).etag
      url.searchParams.set('ifGenerationMatch', etag)
      res = await request(url, init)
    }
    if (!res.body) throw Error('Missing object data.')
    return {
      statusCode: 200 as const,
      stream: res.body,
      headers: res.headers,
      blob: {
        etag,
        size: Number(res.headers.get('content-length') ?? 0),
        contentType: res.headers.get('content-type') ?? 'application/octet-stream',
      },
    }
  } catch (error) {
    if (error instanceof BlobNotFoundError) return null
    throw error
  }
}

export async function putObject(
  key: string,
  body: Uint8Array | ReadableStream<Uint8Array>,
  options: { contentType: string; ifMatch?: string; length?: number },
) {
  const url = endpoint(key, 'media', options.ifMatch)
  url.searchParams.set('fields', fields)
  const headers = new Headers({ 'Content-Type': options.contentType })
  const length = options.length ?? (body instanceof Uint8Array ? body.byteLength : undefined)
  if (length !== undefined) headers.set('Content-Length', String(length))
  const result = await metadata(
    await request(url, {
      method: 'POST',
      headers,
      body: body as BodyInit,
      duplex: 'half',
    }),
  )
  if (length !== undefined && result.size !== length) throw Error('Uploaded object size changed.')
  return result
}

export async function put(
  key: string,
  body: string | Uint8Array,
  options: {
    access: 'private'
    contentType: string
    addRandomSuffix: false
    allowOverwrite?: false
    ifMatch?: string
  },
) {
  return putObject(key, typeof body === 'string' ? new TextEncoder().encode(body) : body, options)
}

export async function del(keys: string | string[]) {
  const files = Array.isArray(keys) ? keys : [keys]
  // Limit concurrent requests when a whole score or book is removed.
  for (let i = 0; i < files.length; i += 8) {
    await Promise.all(
      files.slice(i, i + 8).map(async (key) => {
        try {
          await request(endpoint(key), { method: 'DELETE' })
        } catch (error) {
          if (!(error instanceof BlobNotFoundError)) throw error
        }
      }),
    )
  }
}

export async function beginAudioUpload(
  key: string,
  contentType: string,
  size: number,
  origin: string,
) {
  if (
    !validAudio.test(key) ||
    audioType(key) !== contentType ||
    !Number.isSafeInteger(size) ||
    size < 1 ||
    size > maxAudioBytes
  )
    throw Error('Invalid recording.')
  if (!URL.canParse(origin) || new URL(origin).origin !== origin || !origin.startsWith('https://'))
    throw Error('Invalid upload origin.')
  const url = endpoint(key, 'resumable')
  const res = await request(url, {
    method: 'POST',
    headers: {
      Origin: origin,
      'Content-Type': 'application/json',
      'X-Upload-Content-Type': contentType,
      'X-Upload-Content-Length': String(size),
    },
    body: JSON.stringify({ contentType, cacheControl: 'private, no-store' }),
  })
  const location = res.headers.get('location')
  void res.body?.cancel().catch(() => {})
  const session = location && URL.canParse(location) ? new URL(location) : null
  if (
    !session ||
    session.origin !== host ||
    session.username ||
    session.password ||
    session.hash ||
    session.pathname !== url.pathname ||
    !session.searchParams.get('upload_id')
  )
    throw Error('Invalid Google Cloud Storage upload session.')
  return session.href
}
