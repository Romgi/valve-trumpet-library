const damaged = 'This WAV is incomplete or damaged. Export the recording again as WAV or MP3.'
const unsupported = 'This WAV format isn’t supported. Export a mono or stereo PCM WAV or MP3.'

async function read(file: Blob, offset: number, length: number) {
  const bytes = await file.slice(offset, offset + length).arrayBuffer()
  if (bytes.byteLength !== length) throw Error(damaged)
  return new DataView(bytes)
}

function fourCC(view: DataView, offset = 0) {
  return String.fromCharCode(...new Uint8Array(view.buffer, view.byteOffset + offset, 4))
}

type SampleReader = (view: DataView, offset: number) => number

function sampleReader(encoding: number, bits: number): SampleReader {
  if (encoding === 1) {
    // WAV uses unsigned 8-bit PCM and signed little-endian PCM at higher depths.
    // In extensible PCM, fewer valid bits are left-aligned in the container.
    if (bits === 8) return (v, i) => (v.getUint8(i) - 128) / 128
    if (bits === 16) return (v, i) => v.getInt16(i, true) / 32768
    if (bits === 24) return (v, i) => ((v.getInt8(i + 2) << 16) | v.getUint16(i, true)) / 8388608
    if (bits === 32) return (v, i) => v.getInt32(i, true) / 2147483648
  }
  if (encoding === 3 && (bits === 32 || bits === 64)) {
    return (v, i) => {
      const value = bits === 32 ? v.getFloat32(i, true) : v.getFloat64(i, true)
      if (!Number.isFinite(value)) throw Error(damaged)
      return Math.min(1, Math.max(-1, value))
    }
  }
  throw Error(unsupported)
}

function parseFormat(view: DataView, length: number) {
  if (length < 16 || length === 17) throw Error(damaged)
  let encoding = view.getUint16(0, true)
  const channels = view.getUint16(2, true)
  const sampleRate = view.getUint32(4, true)
  const byteRate = view.getUint32(8, true)
  const frameBytes = view.getUint16(12, true)
  const bits = view.getUint16(14, true)
  const extra = length >= 18 ? view.getUint16(16, true) : 0
  if (extra && extra + 18 > length) throw Error(damaged)
  if (encoding === 0xfffe) {
    if (extra < 22) throw Error(damaged)
    // WAVE_FORMAT_EXTENSIBLE defines a GUID, not just a two-byte format tag.
    const suffix = [0, 0, 16, 0, 128, 0, 0, 170, 0, 56, 155, 113]
    if (suffix.some((byte, i) => view.getUint8(28 + i) !== byte)) throw Error(unsupported)
    encoding = view.getUint32(24, true)
    const validBits = view.getUint16(18, true)
    if (validBits > bits || (encoding === 3 && validBits && validBits !== bits))
      throw Error(damaged)
  }
  if (channels !== 1 && channels !== 2) throw Error(unsupported)
  if (sampleRate < 8000 || sampleRate > 384000)
    throw Error('This WAV sample rate isn’t supported. Export the recording at 44.1 or 48 kHz.')
  const sample = sampleReader(encoding, bits)
  if (frameBytes !== (channels * bits) / 8 || byteRate !== sampleRate * frameBytes)
    throw Error(damaged)
  return { channels, sampleRate, frameBytes, sampleBytes: bits / 8, sample }
}

async function waveLayout(file: Blob) {
  const header = await read(file, 0, 12)
  if (fourCC(header) !== 'RIFF' || fourCC(header, 8) !== 'WAVE') throw Error(unsupported)
  const end = 8 + header.getUint32(4, true)
  if (end < 12 || end > file.size) throw Error(damaged)
  let format: ReturnType<typeof parseFormat> | undefined
  let dataStart = 0
  let dataBytes = 0
  let chunks = 0
  // Inspect only chunk headers and the format. Seek past any artwork, metadata
  // and sample data without buffering them, even in a large broadcast WAV.
  for (let offset = 12; offset < end;) {
    if (offset + 8 > end) throw Error(damaged)
    if (++chunks > 4096) throw Error(unsupported)
    const chunk = await read(file, offset, 8)
    const id = fourCC(chunk)
    const length = chunk.getUint32(4, true)
    const start = offset + 8
    if (start + length > end) throw Error(damaged)
    if (id === 'fmt ') {
      if (format) throw Error(damaged)
      format = parseFormat(await read(file, start, Math.min(length, 40)), length)
    } else if (id === 'data') {
      if (!format || !length) throw Error(damaged)
      if (dataStart) throw Error(unsupported)
      dataStart = start
      dataBytes = length
    }
    // RIFF chunks start on even offsets. Some writers omit the final pad byte.
    offset = start + length + (length & 1)
  }
  if (!format || !dataStart || dataBytes % format.frameBytes) throw Error(damaged)
  return { ...format, dataStart, dataBytes }
}

/** Yield at most 65,536 interleaved samples at a time, split into channels. */
export async function* decodeWave(file: Blob) {
  const { channels, sampleRate, sampleBytes, frameBytes, sample, dataStart, dataBytes } =
    await waveLayout(file)
  const blockBytes = 65536 * sampleBytes
  for (let offset = 0; offset < dataBytes; offset += blockBytes) {
    const size = Math.min(blockBytes, dataBytes - offset)
    const view = await read(file, dataStart + offset, size)
    const frames = size / frameBytes
    const channelData = Array.from({ length: channels }, () => new Float32Array(frames))
    let index = 0
    for (let frame = 0; frame < frames; frame++) {
      for (let channel = 0; channel < channels; channel++) {
        channelData[channel][frame] = sample(view, index)
        index += sampleBytes
      }
    }
    yield { channelData, sampleRate, progress: (offset + size) / dataBytes }
  }
}
