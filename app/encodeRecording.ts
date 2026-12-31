import { createMp3Encoder } from 'wasm-media-encoders'
import { decodeWave } from './wavePcm'

const invalidFlac =
  'This FLAC recording is incomplete or unsupported. Try a different copy or an MP3.'

// Check the frame count from STREAMINFO so a clipped last frame cannot turn
// into a successful, shortened recording. Zero denotes an unknown length.
async function* decodeFlac(file: Blob) {
  const header = new Uint8Array(await file.slice(0, 42).arrayBuffer())
  if (
    header.length < 42 ||
    new DataView(header.buffer).getUint32(0) !== 0x664c6143 ||
    (header[4] & 127) !== 0 ||
    header[5] ||
    header[6] ||
    header[7] !== 34
  )
    throw Error(invalidFlac)
  const expected = (header[21] & 15) * 2 ** 32 + new DataView(header.buffer).getUint32(22)
  const { FLACDecoder } = await import('@wasm-audio-decoders/flac')
  const decoder = new FLACDecoder()
  await decoder.ready
  let decoded = 0
  try {
    let offset = 0
    while (true) {
      const last = offset === file.size
      const data = file.slice(offset, offset + 16384)
      const result = last
        ? await decoder.flush()
        : await decoder.decode(new Uint8Array(await data.arrayBuffer()))
      offset += data.size
      if (result.errors.length) throw Error(invalidFlac)
      if (result.samplesDecoded) {
        decoded += result.samplesDecoded
        yield {
          channelData: result.channelData,
          sampleRate: result.sampleRate,
          progress: offset / file.size,
        }
      }
      if (last) break
    }
    if (!decoded || (expected && expected !== decoded)) throw Error(invalidFlac)
  } finally {
    decoder.free()
  }
}

// Use a constant bit rate so the browser can seek into a recording by byte
// range. LAME resamples high-resolution inputs to the nearest supported rate.
const rates = [8000, 11025, 12000, 16000, 22050, 24000, 32000, 44100, 48000] as const
export async function encodeRecording(file: File, progress: (percent: number) => void) {
  const input = /\.flac$/i.test(file.name) ? decodeFlac(file) : decodeWave(file)
  const encoder = await createMp3Encoder()
  let rate = 0,
    channels = 0,
    total = 0,
    previous = -1
  const chunks: Uint8Array<ArrayBuffer>[] = []
  function append(bytes: Uint8Array) {
    // LAME reuses its output buffer on each call.
    if (bytes.length) chunks.push(bytes.slice())
    total += bytes.length
  }
  for await (const block of input) {
    const { sampleRate, channelData } = block
    if (!rate) {
      rate = sampleRate
      channels = channelData.length
      if ((channels !== 1 && channels !== 2) || rate < 8000 || rate > 384000)
        throw Error('Choose a mono or stereo recording with a sample rate of at least 8 kHz.')
      const outputSampleRate = rates.find((r) => r >= rate) ?? 48000
      const bitrate =
        rate <= 12000 ? 40 : rate <= 24000 ? (channels === 1 ? 64 : 96) : channels === 1 ? 96 : 160
      encoder.configure({ sampleRate, channels, bitrate, outputSampleRate })
    }
    if (channels !== channelData.length || rate !== sampleRate)
      throw Error('The recording format changes partway through.')
    for (let i = 0; i < channelData[0].length; i += 16384) {
      append(encoder.encode(channelData.map((ch) => ch.subarray(i, i + 16384))))
      // A very short clip or an unusually efficient lossless file can already be smaller.
      if (total >= file.size) return null
    }
    const percent = Math.min(99, Math.floor(block.progress * 100))
    if (percent !== previous) {
      previous = percent
      progress(percent)
    }
  }
  if (!rate) throw Error('The recording contains no audio.')
  append(encoder.finalize())
  if (!total) throw Error('No MP3 audio was produced.')
  return total < file.size ? new Blob(chunks, { type: 'audio/mpeg' }) : null
}
