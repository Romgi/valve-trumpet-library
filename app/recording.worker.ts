import { encodeRecording } from './encodeRecording'

self.onmessage = async ({ data }: MessageEvent<File>) => {
  try {
    const audio = await encodeRecording(data, (percent) => self.postMessage({ percent }))
    self.postMessage({ audio })
  } catch (error) {
    self.postMessage({
      error: error instanceof Error ? error.message : 'Unable to read this recording.',
    })
  }
}
