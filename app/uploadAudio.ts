import { audioType, maxAudioBytes, validAudio } from './audioFiles'

// Recordings travel straight from the browser to the private store. Only the
// authorization request and the resulting catalog key pass through Next.js.
export async function uploadAudio(
  pieceId: string,
  file: File,
  onProgress: (percent: number) => void,
  signal?: AbortSignal,
): Promise<string> {
  const contentType = audioType(file.name)
  if (!contentType) throw Error('Choose a supported audio format.')
  if (!file.size) throw Error('This recording is empty. Choose another file.')
  if (file.size > maxAudioBytes) throw Error('Choose a recording up to 200 MB.')
  const ext = file.name.slice(file.name.lastIndexOf('.') + 1).toLowerCase()
  const key = 'audio/' + pieceId + '/' + crypto.randomUUID() + '.' + ext
  if (!validAudio.test(key)) throw Error('Couldn’t attach this recording to the piece.')

  const { uploadPresigned } = await import('@vercel/blob/client')
  signal?.throwIfAborted()
  try {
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
