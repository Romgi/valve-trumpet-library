import { issueSignedToken } from '@vercel/blob'
import { handleUploadPresigned } from '@vercel/blob/client'
import { administrator, audience, visibleLibrary } from '@/app/access'
import { audioType, maxAudioBytes, validAudio } from '@/app/audioFiles'
import { beginAudioUpload } from '@/app/gcs'
import { BlobNotFoundError, get, head, usingGoogle, writesPaused } from '@/app/objects'
import { failure, fetchLibrary } from '@/app/storage'

export const dynamic = 'force-dynamic'

export async function POST(req: Request) {
  if (!(await administrator(req))) return failure('Only the owner can upload recordings.', 403)
  if (Number(req.headers.get('content-length')) > 2048) return failure('Invalid upload request.')
  const body = await req.json().catch(() => null)
  const start = body?.type === 'audio.start'
  const key = start ? body.key : body?.payload?.pathname
  if (typeof key !== 'string' || !validAudio.test(key)) return failure('Invalid recording path.')
  const headers = { 'Cache-Control': 'private, no-store' }
  try {
    if (await writesPaused())
      return failure('Storage is being moved. Retry the upload in a moment.', 503)
    const google = await usingGoogle()
    if (start) {
      const size = body.size
      if (!Number.isSafeInteger(size) || size <= 0 || size > maxAudioBytes)
        return failure('Choose a recording up to 200 MB.')
      if (!google) return Response.json({ provider: 'vercel' }, { headers })
      const session = await beginAudioUpload(key, audioType(key)!, size, req.headers.get('origin')!)
      return Response.json({ provider: 'google', session }, { headers })
    }
    if (body.type !== 'blob.generate-presigned-url' || typeof body.payload.multipart !== 'boolean')
      return failure('Invalid upload request.')
    if (google) return failure('Reload Valve before uploading a recording.', 409)
    const result = await handleUploadPresigned({
      body,
      request: req,
      getSignedToken: async (pathname) => ({
        token: await issueSignedToken({
          pathname,
          operations: ['put'],
          validUntil: Date.now() + 30 * 60 * 1000,
          allowedContentTypes: [audioType(pathname)!],
          maximumSizeInBytes: maxAudioBytes,
        }),
        urlOptions: { allowOverwrite: false, addRandomSuffix: false },
      }),
    })
    return Response.json(result, { headers })
  } catch {
    return failure('Couldn’t start the upload. Please try again.', 503)
  }
}

// Media elements use single byte ranges, including a two-byte Safari probe.
function byteRange(header: string, size: number) {
  const m = /^bytes=(\d*)-(\d*)$/i.exec(header)
  if (!m || (!m[1] && !m[2])) return null
  const start = m[1] ? Number(m[1]) : Math.max(size - Number(m[2]), 0)
  const end = m[1] && m[2] ? Math.min(Number(m[2]), size - 1) : size - 1
  return start <= end ? { start, end } : null
}

// An origin can ignore a Range header. Slice that response progressively,
// cancelling the upstream transfer as soon as the requested bytes have arrived.
function sliceStream(stream: ReadableStream<Uint8Array>, start: number, end: number) {
  let position = 0
  return stream.pipeThrough(
    new TransformStream<Uint8Array, Uint8Array>({
      transform(chunk, controller) {
        const offset = position
        position += chunk.length
        if (position > start)
          controller.enqueue(chunk.subarray(Math.max(0, start - offset), end + 1 - offset))
        if (position > end) controller.terminate()
      },
    }),
  )
}

async function serve(req: Request) {
  const key = new URL(req.url).searchParams.get('key') ?? ''
  if (!validAudio.test(key)) return failure('Invalid recording.')
  const { user, allowed } = await audience()
  if (!allowed) return failure('Sign in with an approved Google account.', 403)

  // Recheck the current piece on every seek so a private, deleted or unattached
  // file cannot be read just by retaining a playback URL.
  const id = key.split('/')[1]
  const item = (await fetchLibrary()).find((item) => item.id === id)
  const piece = item && visibleLibrary([item], user)[0]
  if (piece?.kind !== 'piece' || !piece.recordings?.some((entry) => entry.key === key))
    return failure('Recording unavailable.', 404)

  const headers = new Headers({
    'Content-Type': audioType(key)!,
    'Accept-Ranges': 'bytes',
    'Cache-Control': 'private, no-store, no-transform',
    'Cross-Origin-Resource-Policy': 'same-origin',
    'X-Content-Type-Options': 'nosniff',
  })
  const range = req.headers.get('Range')
  const options = { access: 'private' as const, abortSignal: req.signal }
  const upstream: Record<string, string> = { 'accept-encoding': 'identity' }
  let part
  if (req.method === 'HEAD' || range) {
    const { size } = await head(key, { abortSignal: req.signal })
    if (!size || size > maxAudioBytes) return failure('Recording unavailable.', 404)
    if (req.method === 'HEAD') {
      headers.set('Content-Length', String(size))
      return new Response(null, { headers })
    }
    part = byteRange(range!, size)
    if (!part) {
      headers.set('Content-Range', 'bytes */' + size)
      return new Response(null, { status: 416, headers })
    }
    upstream.range = 'bytes=' + part.start + '-' + part.end
    headers.set('Content-Range', 'bytes ' + part.start + '-' + part.end + '/' + size)
    headers.set('Content-Length', String(part.end - part.start + 1))
  }

  const file = await get(key, { ...options, headers: upstream })
  if (!file || !file.stream) return failure('Recording unavailable.', 404)
  if (file.blob.size > maxAudioBytes) {
    await file.stream.cancel().catch(() => {})
    return failure('Recording unavailable.', 404)
  }
  if (!part) {
    if (file.blob.size) headers.set('Content-Length', String(file.blob.size))
    return new Response(file.stream, { headers })
  }

  // The Blob SDK reports statusCode 200 even for 206 responses. It preserves
  // the original Content-Range header and returns only the requested bytes.
  const stream = file.headers.has('content-range')
    ? file.stream
    : sliceStream(file.stream, part.start, part.end)
  return new Response(stream, { status: 206, headers })
}

export async function GET(req: Request) {
  try {
    return await serve(req)
  } catch (error) {
    if (error instanceof BlobNotFoundError) return failure('Recording unavailable.', 404)
    return failure('Couldn’t load the recording. Please try again.', 503)
  }
}

export async function HEAD(req: Request) {
  const response = await GET(req)
  return new Response(null, { status: response.status, headers: response.headers })
}
