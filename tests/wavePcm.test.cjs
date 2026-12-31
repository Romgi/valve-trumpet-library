'use strict'
const { test } = require('node:test')
const assert = require('node:assert/strict')
const { readFileSync } = require('node:fs')
const ts = require('typescript')

const source = readFileSync(require.resolve('../app/wavePcm.ts'), 'utf8')
const { outputText } = ts.transpileModule(source, {
  compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
})
const api = {}
new Function('exports', outputText)(api)
const { decodeWave } = api

function chunk(name, data) {
  const header = Buffer.alloc(8)
  header.write(name)
  header.writeUInt32LE(data.length, 4)
  return Buffer.concat([header, data, Buffer.alloc(data.length % 2)])
}

function wave(...parts) {
  const body = Buffer.concat([Buffer.from('WAVE'), ...parts])
  return new Blob([chunk('RIFF', body)])
}

function fmt({ encoding = 1, bits = 16, channels = 1, rate = 48000, validBits } = {}) {
  const frame = (bits / 8) * channels
  const data = Buffer.alloc(validBits === undefined ? 16 : 40)
  data.writeUInt16LE(validBits === undefined ? encoding : 0xfffe, 0)
  data.writeUInt16LE(channels, 2)
  data.writeUInt32LE(rate, 4)
  data.writeUInt32LE(frame * rate, 8)
  data.writeUInt16LE(frame, 12)
  data.writeUInt16LE(bits, 14)
  if (validBits !== undefined) {
    data.writeUInt16LE(22, 16)
    data.writeUInt16LE(validBits, 18)
    data.writeUInt32LE(channels === 1 ? 4 : 3, 20)
    data.writeUInt32LE(encoding, 24)
    Buffer.from('00001000800000aa00389b71', 'hex').copy(data, 28)
  }
  return chunk('fmt ', data)
}

async function first(file) {
  const { value } = await decodeWave(file).next()
  assert.equal(value.progress, 1)
  return value.channelData.map((channel) => {
    assert.ok(channel instanceof Float32Array)
    return Array.from(channel)
  })
}

test('PCM handles unsigned 8-bit, signed 16/24/32-bit and left-aligned extensible samples', async () => {
  for (const bits of [8, 16, 24, 32]) {
    const data = Buffer.alloc((bits / 8) * 5)
    const scale = 2 ** (bits - 1)
    const values = [-scale, -scale / 2, 0, scale / 2, scale - 1]
    values.forEach((value, index) => {
      if (bits === 8) data.writeUInt8(value + 128, index)
      else data.writeIntLE(value, index * (bits / 8), bits / 8)
    })
    const file = wave(fmt({ bits }), chunk('data', data))
    assert.deepEqual(await first(file), [values.map((v) => Math.fround(v / scale))])
  }
  const file = wave(
    chunk('JUNK', Buffer.from('abc')),
    fmt({ bits: 32, validBits: 24, channels: 2 }),
    chunk('data', Buffer.from('000000800000004000000020000000c0', 'hex')),
    chunk('LIST', Buffer.from('INFO')),
  )
  assert.deepEqual(await first(file), [
    [-1, 0.25],
    [0.5, -0.5],
  ])
})

test('IEEE float and extensible float support 32 and 64 bits and clip peaks', async () => {
  for (const bits of [32, 64]) {
    const raw = Buffer.alloc((bits / 8) * 4)
    const write = bits === 32 ? 'writeFloatLE' : 'writeDoubleLE'
    ;[-1.2, 0.125, -0.25, 2].forEach((value, i) => raw[write](value, i * (bits / 8)))
    for (const validBits of [undefined, bits]) {
      const file = wave(fmt({ encoding: 3, bits, validBits }), chunk('data', raw))
      assert.deepEqual(await first(file), [[-1, 0.125, -0.25, 1]])
    }
    raw[write](NaN, 0)
    await assert.rejects(first(wave(fmt({ encoding: 3, bits }), chunk('data', raw))), /damaged/)
  }
})

test('large metadata is skipped and stereo frames are read only on demand with exact progress', async () => {
  const body = Buffer.alloc(65536 * 2 + 4)
  body.writeInt16LE(16384, body.length - 6)
  body.writeInt16LE(-32768, body.length - 4)
  const raw = wave(
    fmt({ channels: 2, rate: 44100 }),
    chunk('JUNK', Buffer.alloc(1024 * 1024 + 1)),
    chunk('data', body),
  )
  const lengths = []
  const file = new (class extends Blob {
    arrayBuffer() {
      assert.fail('Must not read the entire file')
    }
    slice(start, end) {
      lengths.push(end - start)
      return super.slice(start, end)
    }
  })([raw])
  const stream = decodeWave(file)
  const { value: firstBlock } = await stream.next()
  assert.equal(firstBlock.sampleRate, 44100)
  assert.equal(firstBlock.progress, (65536 * 2) / body.length)
  assert.equal(firstBlock.channelData[0].length, 32768)
  assert.equal(firstBlock.channelData[1].at(-1), 0.5)
  assert.equal(lengths.at(-1), 65536 * 2)
  assert.ok(lengths.slice(0, -1).every((bytes) => bytes <= 40))
  const { value: last } = await stream.next()
  assert.equal(lengths.at(-1), 4)
  assert.equal(last.progress, 1)
  assert.deepEqual(
    last.channelData.map((v) => Array.from(v)),
    [[-1], [0]],
  )
  assert.equal((await stream.next()).done, true)
})

test('bad chunk boundaries, missing data and inconsistent formats produce actionable errors', async () => {
  const data = chunk('data', Buffer.alloc(4))
  const truncated = wave(fmt(), data).slice(0, -1)
  const tooLong = Buffer.from(data)
  tooLong.writeUInt32LE(5000, 4)
  const badFrame = fmt()
  badFrame.writeUInt16LE(4, 8 + 12)
  const badExtension = fmt({ validBits: 16 })
  badExtension.writeUInt16LE(29, 8 + 16)
  for (const file of [
    new Blob(),
    truncated,
    wave(fmt(), tooLong),
    wave(fmt(), data, Buffer.from('xx')),
    wave(fmt(), chunk('data', Buffer.alloc(0))),
    wave(fmt({ channels: 2 }), chunk('data', Buffer.alloc(2))),
    wave(fmt()),
    wave(data),
    wave(badFrame, data),
    wave(fmt({ validBits: 24 }), data),
    wave(badExtension, data),
    wave(chunk('fmt ', Buffer.alloc(6)), data),
  ])
    await assert.rejects(first(file), /WAV.*damaged/)
})

test('rejects non-PCM codecs, invalid extensible GUIDs, multichannel and unsafe rates', async () => {
  const foreign = fmt({ validBits: 16 })
  foreign[foreign.length - 1] ^= 1
  for (const format of [
    fmt({ encoding: 6, bits: 8 }),
    fmt({ encoding: 3, bits: 16 }),
    fmt({ encoding: 7, validBits: 16 }),
    fmt({ channels: 6 }),
    fmt({ rate: 0 }),
    foreign,
  ]) {
    await assert.rejects(first(wave(format, chunk('data', Buffer.alloc(12)))), /WAV.*supported/)
  }
})
