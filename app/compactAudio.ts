export async function compactAudio(
  source: File,
  progress: (percent: number) => void,
  signal?: AbortSignal,
): Promise<File> {
  signal?.throwIfAborted()
  const failure = 'Couldn’t convert this recording. Try a mono or stereo WAV, FLAC or MP3.'
  const worker = new Worker(new URL('./recording.worker.ts', import.meta.url), { type: 'module' })
  let cancel: (() => void) | undefined
  try {
    const output = await new Promise<Blob | null>((resolve, reject) => {
      cancel = () => reject(signal?.reason ?? new DOMException('Cancelled', 'AbortError'))
      signal?.addEventListener('abort', cancel, { once: true })
      worker.onerror = worker.onmessageerror = () => reject(Error(failure))
      worker.onmessage = ({ data }) => {
        if (typeof data.percent === 'number') progress(data.percent)
        else if (data.error) reject(Error(data.error))
        else if (
          data.audio === null ||
          (data.audio instanceof Blob && data.audio.size && data.audio.type === 'audio/mpeg')
        )
          resolve(data.audio)
        else reject(Error(failure))
      }
      worker.postMessage(source)
    })
    signal?.throwIfAborted()
    if (!output || output.size >= source.size) return source
    return new File([output], source.name.replace(/\.(wav|flac)$/i, '.mp3'), { type: 'audio/mpeg' })
  } finally {
    if (cancel) signal?.removeEventListener('abort', cancel)
    worker.terminate()
  }
}
