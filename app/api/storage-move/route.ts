import { createHash, randomUUID, timingSafeEqual } from 'node:crypto'
import * as google from '@/app/gcs'
import { inventory, copyBatch, finishCopy } from '@/app/migrateStorage'

export const maxDuration = 300
export const dynamic = 'force-dynamic'

// Time-limited server-to-server job. No owner cookies, object names, upload
// contents, destinations or access policies are accepted from the caller.
function permitted(req: Request) {
  if (
    process.env.VERCEL_ENV !== 'production' ||
    process.env.VALVE_PRIVATE_PROJECT !== 'enabled' ||
    !['vercel', 'copying'].includes(process.env.VALVE_STORAGE ?? '') ||
    req.headers.has('origin')
  ) return false
  const [expiry, digest] = (process.env.VALVE_MOVE_GUARD || '').split('.')
  const bearer = /^Bearer ([a-zA-Z0-9_-]{64})$/.exec(req.headers.get('authorization') || '')
  if (!bearer || !(Number(expiry) > Date.now()) || !/^[0-9a-f]{64}$/.test(digest)) return false
  return timingSafeEqual(createHash('sha256').update(bearer[1]).digest(), Buffer.from(digest, 'hex'))
}

const reply = (value: unknown, status = 200) =>
  Response.json(value, { status, headers: { 'Cache-Control': 'private, no-store' } })

async function probe() {
  const key = 'migration/probe-' + randomUUID() + '.json'
  const value = JSON.stringify({ verified: true })
  const created = await google.putObject(key, Buffer.from(value), { contentType: 'application/json' })
  try {
    const result = await google.get(key)
    if (!result || result.blob.etag !== created.etag || await new Response(result.stream).text() !== value)
      throw Error('Metadata read-back verification failed.')
    const next = await google.putObject(key, Buffer.from(value), { contentType: 'application/json', ifMatch: created.etag })
    if (next.etag === created.etag) throw Error('Storage verification failed.')
  } finally {
    await google.del(key)
  }
  const origin = 'https://valve-trumpet-library.vercel.app'
  const track = 'audio/migration-check/' + randomUUID() + '.mp3'
  const session = await google.beginAudioUpload(track, 'audio/mpeg', 4, origin).catch(() => null)
  if (!session) return { google: true, audio: 'session failed' }
  const preflight = await fetch(session, {
    method: 'OPTIONS', redirect: 'error', cache: 'no-store',
    headers: { Origin: origin, 'Access-Control-Request-Method': 'PUT', 'Access-Control-Request-Headers': 'content-type' },
  })
  const cors = (res: Response) => [origin, '*'].includes(res.headers.get('access-control-allow-origin') ?? '')
  const uploaded = await fetch(session, {
    method: 'PUT', redirect: 'error', cache: 'no-store',
    headers: { Origin: origin, 'Content-Type': 'audio/mpeg' }, body: Buffer.from([1, 2, 3, 4]),
  })
  if (!uploaded.ok) return { google: true, audio: uploaded.status }
  try {
    const info = await uploaded.json()
    const range = await google.get(track, { access: 'private', headers: { Range: 'bytes=1-2' } })
    const bytes = range && new Uint8Array(await new Response(range.stream).arrayBuffer())
    return {
      google: true, preflight: preflight.ok && cors(preflight), cors: cors(uploaded),
      audio: info.name === track && Number(info.size) === 4,
      range: bytes?.length === 2 && bytes[0] === 2 && bytes[1] === 3,
    }
  } finally {
    await google.del(track)
  }
}

export async function POST(req: Request) {
  if (!permitted(req)) return new Response(null, { status: 404 })
  try {
    const { action, offset, fingerprint } = await req.json()
    if (action === 'probe') return reply(await probe())
    if (action === 'inventory') return reply(await inventory())
    if (process.env.VALVE_STORAGE !== 'copying' || !/^[0-9a-f]{64}$/.test(fingerprint))
      return reply({ error: 'not copying' }, 409)
    if (action === 'copy') return reply(await copyBatch(offset, 100, fingerprint))
    if (action === 'finish') return reply(await finishCopy(fingerprint))
    return reply({ error: 'unknown step' }, 400)
  } catch (error) {
    const message = error instanceof Error ? error.message : ''
    const known = /^(?:Google (?:identity exchange|Cloud Storage request) failed(?: \(HTTP \d{3}\)\.?)?|Vercel workload identity unavailable|Google Cloud storage identity is not configured for this deployment|Could not contact Google Cloud Storage\.|Source library changed\. Repeat inventory\.|Source file unavailable\.|Referenced files are missing from the source\.|Missing library metadata\.|Invalid library metadata\.|Metadata read-back verification failed\.|Missing transfer batch\.|Storage verification failed\.|Source file size changed\.|Object version changed\.|Object not found\.|Invalid Google Cloud Storage metadata\.|Uploaded object size changed\.)$/
    const name = error instanceof Error && /^Blob[A-Za-z]+Error$/.test(error.name) ? error.name : 'job failed'
    return reply({ error: known.test(message) ? message : name }, 502)
  }
}
