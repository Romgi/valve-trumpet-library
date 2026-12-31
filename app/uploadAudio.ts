import { audioType, losslessRecording, maxAudioBytes, validAudio } from './audioFiles'

// Send the File directly so the browser can stream it without making a copy
// in JavaScript. The Google session URI never goes into persistent storage.
async function uploadGoogle(
  session: string,
  key: string,
  file: File,
  contentType: string,
  onProgress: (percent: number) => void,
  signal?: AbortSignal,
) {
  const url = new URL(session)
  if (url.origin !== 'https://storage.googleapis.com' || !url.searchParams.get('upload_id'))
    throw Error('Unexpected upload destination.')

  function send(offset: number) {
    signal?.throwIfAborted()
    return new Promise<XMLHttpRequest>((resolve, reject) => {
      const xhr = new XMLHttpRequest()
      const abort = () => xhr.abort()
      xhr.open('PUT', session)
      xhr.responseType = 'json'
      xhr.setRequestHeader('Content-Type', contentType)
      if (offset)
        xhr.setRequestHeader(
          'Content-Range',
          'bytes ' + offset + '-' + (file.size - 1) + '/' + file.size,
        )
      xhr.upload.onprogress = (e) =>
        onProgress(Math.min(99, ((offset + e.loaded) * 100) / file.size))
      xhr.onload = xhr.onerror = xhr.ontimeout = () => resolve(xhr)
      xhr.onabort = () => reject(new Error('Recording upload cancelled.'))
      xhr.onloadend = () => signal?.removeEventListener('abort', abort)
      signal?.addEventListener('abort', abort, { once: true })
      xhr.send(offset ? file.slice(offset) : file)
    })
  }

  function check(metadata: { name?: string; size?: string } | null) {
    if (metadata?.name !== key || Number(metadata.size) !== file.size)
      throw Error('Unexpected recording metadata.')
    onProgress(100)
  }

  // On an interrupted transfer, ask Google how many bytes were committed
  // before resending. A lost final response may already represent a success.
  let offset = 0
  for (let attempt = 0; attempt < 3; attempt++) {
    const result = await send(offset)
    if (result.status === 200 || result.status === 201) return check(result.response)
    if (result.status && result.status < 500 && ![308, 408, 429].includes(result.status)) break
    const status = await fetch(session, {
      method: 'PUT',
      headers: { 'Content-Range': 'bytes */' + file.size },
      credentials: 'omit',
      redirect: 'error',
      signal,
    })
    if (status.status === 200 || status.status === 201) return check(await status.json())
    if (status.status !== 308) break
    const range = status.headers.get('range')?.match(/^bytes=0-(\d+)$/i)
    offset = range ? Number(range[1]) + 1 : 0
    if (offset >= file.size) break
  }
  throw Error('Incomplete recording upload.')
}

// Recordings travel straight from the browser to the private store. Only the
// authorization request and the resulting catalog key pass through Next.js.
export async function uploadAudio(
  pieceId: string,
  source: File,
  onProgress: (percent: number) => void,
  signal?: AbortSignal,
  onCompress: (percent: number) => void = () => {},
): Promise<string> {
  if (!audioType(source.name)) throw Error('Choose a supported audio format.')
  if (!source.size) throw Error('This recording is empty. Choose another file.')
  if (source.size > maxAudioBytes) throw Error('Choose a recording up to 200 MB.')
  // Do this before asking for an upload URL. The grant and the catalog key
  // must describe the bytes being stored, even on an interrupted upload.
  signal?.throwIfAborted()
  let file = source
  if (losslessRecording(source.name)) {
    onCompress(0)
    const { compactAudio } = await import('./compactAudio')
    file = await compactAudio(source, onCompress, signal)
    signal?.throwIfAborted()
    onProgress(0)
  }
  const contentType = audioType(file.name)!
  const ext = file.name.slice(file.name.lastIndexOf('.') + 1).toLowerCase()
  const key = 'audio/' + pieceId + '/' + crypto.randomUUID() + '.' + ext
  if (!validAudio.test(key)) throw Error('Couldn’t attach this recording to the piece.')

  signal?.throwIfAborted()
  const response = await fetch('/api/audio', {
    method: 'POST',
    headers: { 'X-Valve': 'library', 'Content-Type': 'application/json' },
    body: JSON.stringify({ type: 'audio.start', key, size: file.size }),
    cache: 'no-store',
    redirect: 'error',
    signal,
  }).catch(() => null)
  signal?.throwIfAborted()
  if (response?.status === 503)
    throw Error(
      'Storage is temporarily unavailable. Keep this tab open and retry in a few minutes.',
    )
  try {
    if (!response?.ok) throw Error('Upload authorization failed.')
    const target = await response.json()
    if (target.provider === 'google') {
      await uploadGoogle(target.session, key, file, contentType, onProgress, signal)
      return key
    }
    if (target.provider !== 'vercel') throw Error('Unknown upload destination.')
    const { uploadPresigned } = await import('@vercel/blob/client')
    signal?.throwIfAborted()
    const blob = await uploadPresigned(key, file, {
      access: 'private',
      handleUploadUrl: '/api/audio',
      headers: { 'X-Valve': 'library' },
      contentType,
      multipart: file.size > 10 * 1024 * 1024,
      abortSignal: signal,
      onUploadProgress: ({ percentage }) => onProgress(percentage),
    })
    if (blob.pathname !== key) throw Error('Unexpected recording path.')
    return key
  } catch {
    signal?.throwIfAborted()
    throw Error('Couldn’t upload the recording. Check your connection and sign-in, then try again.')
  }
}
