'use strict'
const { test } = require('node:test')
const assert = require('node:assert/strict')
const { readFileSync } = require('node:fs')
const ts = require('typescript')

// Exercise the real Blob SDK, Google adapter, and permissions with local
// fixtures in place of network, identity and the catalog.
const origin = 'https://valve.invalid'
const owner = 'owner@gmail.com'
const sample = Buffer.from('0123456789')
const key = 'audio/suite/922748f5-1421-4052-9361-55419a413372.mp3'
const encode = (value) => Buffer.from(JSON.stringify(value)).toString('base64url')
function setup(t) {
  const saved = process.env
  const env = {
    VERCEL_ENV: 'production',
    VALVE_STORAGE: 'vercel',
    VERCEL_OIDC_TOKEN: 'dummy.' + encode({ exp: Math.ceil(Date.now() / 1000) + 3600 }) + '.test',
    BLOB_STORE_ID: 'store_offline',
    BLOB_WEBHOOK_PUBLIC_KEY: 'unused-in-offline-test',
    VERCEL_BLOB_RETRIES: '0',
    VALVE_PRIVATE_PROJECT: 'enabled',
    VALVE_PUBLIC_READ: 'enabled',
    VALVE_ADMIN_EMAIL: owner,
    VALVE_GCS_BUCKET: 'valve-audio-test',
  }
  process.env = env
  globalThis.location = { href: origin }
  t.after(() => {
    process.env = saved
    delete globalThis.location
  })

  const state = {
    email: null,
    track: { name: 'Ensemble', key, private: false },
    ignoreRange: false,
    reads: [],
    grants: [],
    uploads: [],
    parts: [],
    sessions: [],
    offset: null,
    completed: false,
  }
  const deps = {
    'server-only': {},
    './gcpAuth': { googleAccessToken: async () => 'offline' },
    './session': {
      currentIdentity: async () => state.email && { email: state.email },
      normalizeEmail: (value) => value.toLowerCase(),
    },
    '@/app/storage': {
      fetchLibrary: async () => [
        { kind: 'piece', id: 'suite', recordings: state.track ? [state.track] : [] },
      ],
      failure: (error, status = 400) => Response.json({ error }, { status }),
    },
  }
  function load(name, workerScope) {
    const source = readFileSync(require.resolve('../app/' + name + '.ts'), 'utf8')
    const { outputText } = ts.transpileModule(source, {
      compilerOptions: {
        target: ts.ScriptTarget.ES2022,
        module: ts.ModuleKind.CommonJS,
        esModuleInterop: true,
      },
    })
    const exports = {}
    const code = outputText.replace('import.meta.url', "'https://valve.invalid/worker.js'")
    new Function('exports', 'require', 'Worker', 'self', code)(
      exports,
      (id) => deps[id] ?? require(id),
      LocalWorker,
      workerScope,
    )
    return exports
  }

  // Keep the real message handlers, decoder and encoder, substituting only
  // the browser's thread boundary and the Google HTTP transport.
  class LocalWorker {
    constructor() {
      this.scope = { postMessage: (data) => !this.done && this.onmessage({ data }) }
      load('recording.worker', this.scope)
    }
    postMessage(data) {
      this.scope.onmessage({ data })
    }
    terminate() {
      this.done = true
      state.terminated = true
    }
  }
  deps['./wavePcm'] = load('wavePcm')
  deps['./encodeRecording'] = load('encodeRecording')
  deps['./compactAudio'] = load('compactAudio')
  const formats = load('audioFiles')
  deps['./audioFiles'] = deps['@/app/audioFiles'] = formats
  deps['./origin'] = load('origin')
  deps['./gcs'] = deps['@/app/gcs'] = load('gcs')
  deps['./objects'] = deps['@/app/objects'] = load('objects')
  deps['@/app/access'] = load('access')
  const route = load('api/audio/route')
  const { uploadAudio } = load('uploadAudio')
  const read = (range, method = 'GET', path = key) =>
    route[method](
      new Request(origin + formats.audioUrl(path), {
        method,
        headers: range ? { Range: range } : {},
      }),
    )
  const post = (path, site = origin, size) =>
    route.POST(
      new Request(origin + '/api/audio', {
        method: 'POST',
        headers: { Origin: site, 'X-Valve': 'library' },
        body: JSON.stringify(
          size !== undefined
            ? { type: 'audio.start', key: path, size }
            : {
                type: 'blob.generate-presigned-url',
                payload: { multipart: false, pathname: path },
              },
        ),
      }),
    )

  const readInline = globalThis.fetch
  t.mock.method(globalThis, 'fetch', async (input, init) => {
    const url = new URL(input, origin)
    if (url.protocol === 'data:') return readInline(input)
    const h = new Headers(init.headers)
    if (url.origin === origin) {
      const res = await route.POST(
        new Request(url, { ...init, headers: { ...init.headers, Origin: origin } }),
      )
      if (res.ok) assert.match(res.headers.get('cache-control'), /no-store/)
      return res
    }
    const google = url.hostname === 'storage.googleapis.com'
    if (google && init.method === 'PUT') {
      const current = state.sessions.at(-1)
      assert.equal(url.href, current.url)
      assert.equal(h.get('content-range'), 'bytes */' + current.size)
      assert.equal(init.credentials, 'omit')
      assert.equal(h.has('authorization'), false)
      if (state.completed) return Response.json({ name: current.key, size: current.size })
      return new Response(null, {
        status: 308,
        headers: { range: 'bytes=0-' + (state.offset - 1) },
      })
    }
    if (google && init.method === 'POST') {
      assert.equal(h.get('authorization'), 'Bearer offline')
      assert.equal(url.searchParams.get('uploadType'), 'resumable')
      assert.equal(url.searchParams.get('ifGenerationMatch'), '0')
      const location = url.origin + url.pathname + '?upload_id=test'
      state.sessions.push({
        key: url.searchParams.get('name'),
        size: Number(h.get('x-upload-content-length')),
        type: h.get('x-upload-content-type'),
        origin: h.get('origin'),
        url: location,
      })
      return new Response(null, { headers: { Location: location } })
    }
    if (google || url.hostname === 'offline.private.blob.vercel-storage.com') {
      const path = decodeURIComponent(url.pathname)
      assert.equal(env.VALVE_STORAGE === 'google', google)
      if (path.endsWith('/permissions/readers.json')) {
        if (!google) return new Response(null, { status: 404 })
        return Response.json(
          { publicRead: env.VALVE_PUBLIC_READ === 'enabled', readers: [] },
          { headers: { 'x-goog-generation': '100' } },
        )
      }
      assert.equal(path, google ? '/storage/v1/b/valve-audio-test/o/' + key : '/' + key)
      if (google && !url.searchParams.has('alt')) {
        state.reads.push('head')
        return Response.json({
          size: String(sample.length),
          generation: '123',
          contentType: 'audio/mpeg',
        })
      }
      const range = h.get('range')
      state.reads.push(range)
      if (!range || state.ignoreRange)
        return new Response(sample, { headers: { 'content-length': String(sample.length) } })
      const [first, last] = range.slice(6).split('-').map(Number)
      return new Response(sample.subarray(first, last + 1), {
        status: 206,
        headers: {
          'content-length': String(last - first + 1),
          'content-range': 'bytes ' + first + '-' + last + '/' + sample.length,
        },
      })
    }
    assert.equal(url.host, 'vercel.com')
    if (url.searchParams.has('url')) {
      assert.equal(url.searchParams.get('url'), key)
      state.reads.push('head')
      return Response.json({ size: sample.length, pathname: key })
    }
    if (url.pathname === '/api/blob/signed-token') {
      const grant = JSON.parse(init.body)
      state.grants.push(grant)
      return Response.json({
        delegationToken: encode({ ...grant, storeId: env.BLOB_STORE_ID }) + '.offline',
        clientSigningToken: 'dummy-local-value',
        validUntil: grant.validUntil,
      })
    }
    const pathname = url.searchParams.get('pathname')
    const action = h.get('x-mpu-action')
    state.uploads.push({
      pathname,
      access: h.get('x-vercel-blob-access'),
      type: h.get('x-content-type'),
      overwrite: url.searchParams.get('vercel-blob-allow-overwrite'),
      hasBearer: h.has('authorization'),
    })
    if (action === 'create') return Response.json({ key: pathname, uploadId: 'test' })
    if (action === 'upload') {
      state.parts.push(Number(h.get('x-mpu-part-number')))
      return Response.json({ etag: 'test' })
    }
    return Response.json({ pathname })
  })
  return { state, read, post, env, formats, uploadAudio }
}

test('recordings require owner upload authorization, an approved file type and a safe immutable path', async (t) => {
  const { state, post, formats, uploadAudio } = setup(t)
  assert.equal((await post(key)).status, 403)
  state.email = owner
  assert.equal((await post(key, 'https://other.invalid')).status, 403)
  for (const path of [
    'music/catalog.json',
    'audio/../' + key,
    key + '.html',
    key.replace('suite', 'another/suite'),
  ])
    assert.equal((await post(path)).status, 400)
  for (const file of [
    new File([], 'empty.mp3'),
    new File([sample], 'image.png'),
    { name: 'too-big.wav', size: formats.maxAudioBytes + 1 },
  ]) {
    await assert.rejects(uploadAudio('suite', file, () => {}))
  }
  assert.equal(formats.audioType('test.constructor'), undefined)
  assert.equal(formats.audioType('test.m4a'), 'audio/mp4')
  assert.equal(state.grants.length, 0)
})

test('direct private uploads bind each grant to one path and file type, including multipart', async (t) => {
  const { state, formats, uploadAudio } = setup(t)
  state.email = owner
  for (const [name, body, type] of [
    ['Small.MP3', sample, 'audio/mpeg'],
    ['Concert.m4a', new Uint8Array(11 * 1024 * 1024), 'audio/mp4'],
  ]) {
    const path = await uploadAudio('suite', new File([body], name), () => {})
    assert.match(path, formats.validAudio)
    assert.ok(path.startsWith('audio/suite/'))
    const grant = state.grants.at(-1)
    assert.equal(grant.pathname, path)
    assert.deepEqual(grant.operations, ['put'])
    assert.deepEqual(grant.allowedContentTypes, [type])
    assert.equal(grant.maximumSizeInBytes, formats.maxAudioBytes)
    assert.ok(grant.validUntil > Date.now() && grant.validUntil <= Date.now() + 30 * 60 * 1000)
    assert.ok(state.uploads.length)
    for (const upload of state.uploads.splice(0)) {
      assert.deepEqual(upload, {
        pathname: path,
        access: 'private',
        type,
        overwrite: 'false',
        hasBearer: false,
      })
    }
  }
  assert.deepEqual(state.parts.sort(), [1, 2])
})

test('shared audio supports full playback, Safari probes, bounded, open and suffix ranges', async (t) => {
  const { read, state } = setup(t)
  const check = await read(null, 'HEAD')
  assert.equal(check.status, 200)
  assert.equal(check.headers.get('content-length'), '10')
  assert.equal(check.body, null)
  const full = await read()
  assert.equal(full.status, 200)
  assert.equal(full.headers.get('content-type'), 'audio/mpeg')
  assert.match(full.headers.get('cache-control'), /no-store/)
  assert.equal(full.headers.get('accept-ranges'), 'bytes')
  assert.equal(await full.text(), '0123456789')
  for (const [range, expected, start, end] of [
    ['0-1', '01', 0, 1],
    ['3-6', '3456', 3, 6],
    ['8-', '89', 8, 9],
    ['-3', '789', 7, 9],
    ['9-100', '9', 9, 9],
  ]) {
    const res = await read('bytes=' + range)
    assert.equal(res.status, 206)
    assert.equal(res.headers.get('content-range'), 'bytes ' + start + '-' + end + '/10')
    assert.equal(res.headers.get('content-length'), String(expected.length))
    assert.equal(await res.text(), expected)
    assert.equal(state.reads.at(-1), 'bytes=' + start + '-' + end)
  }
  for (const range of ['bytes=10-', 'bytes=3-2', 'bytes=0-1,3-4', 'bytes=-0']) {
    const res = await read(range)
    assert.equal(res.status, 416)
    assert.equal(res.headers.get('content-range'), 'bytes */10')
  }
  state.ignoreRange = true
  assert.equal(await (await read('bytes=2-4')).text(), '234')
})

test('playing or seeking an old URL respects private tracks, deleted references and access changes', async (t) => {
  const { read, state, env } = setup(t)
  state.track.private = true
  assert.equal((await read()).status, 404)
  assert.equal((await read(null, 'HEAD')).status, 404)
  delete state.track.private
  assert.equal((await read('bytes=0-1')).status, 404)
  state.track.private = false
  env.VALVE_PUBLIC_READ = 'disabled'
  assert.equal((await read()).status, 403)
  state.email = owner
  state.track.private = true
  assert.equal(state.reads.length, 0)
  assert.equal((await read()).status, 200)
  state.track = null
  assert.equal((await read()).status, 404)
  assert.equal((await read(null, 'GET', 'permissions/readers.json')).status, 400)
  assert.equal(state.reads.length, 1)
})

function googleFixture(t) {
  const fixture = setup(t)
  const { state } = fixture
  fixture.env.VALVE_STORAGE = 'google'
  const prior = globalThis.XMLHttpRequest
  t.after(() => {
    if (prior) globalThis.XMLHttpRequest = prior
    else delete globalThis.XMLHttpRequest
  })
  globalThis.XMLHttpRequest = class {
    upload = {}
    headers = new Headers()
    open(method, url) {
      assert.equal(method, 'PUT')
      assert.equal(url, state.sessions.at(-1).url)
    }
    setRequestHeader(key, value) {
      this.headers.set(key, value)
    }
    send(file) {
      const current = state.sessions.at(-1)
      state.sent = file
      assert.equal(this.headers.get('Content-Type'), current.type)
      assert.equal(this.headers.has('Authorization'), false)
      state.parts.push({ range: this.headers.get('Content-Range'), size: file.size })
      this.upload.onprogress({ loaded: file.size / 2 })
      if (this.aborted) return
      if (state.offset && state.parts.length === 1) {
        this.status = 0
        this.onerror()
      } else {
        this.response = { name: current.key, size: String(current.size) }
        this.status = 201
        this.onload()
      }
      this.onloadend()
    }
    abort() {
      this.aborted = true
      this.onabort()
      this.onloadend()
    }
  }
  return fixture
}

test('upload authorization follows storage mode, validates size and stops while writes are paused', async (t) => {
  const { state, post, formats, env, uploadAudio } = setup(t)
  env.VALVE_STORAGE = 'google'
  assert.equal((await post(key, origin, 10)).status, 403)
  state.email = owner
  assert.equal((await post(key, 'https://other.invalid', 10)).status, 403)
  for (const size of [0, -1, 0.5, '10', formats.maxAudioBytes + 1])
    assert.equal((await post(key, origin, size)).status, 400)
  assert.equal((await post(key)).status, 409)
  assert.equal((await post('permissions/readers.json', origin, 10)).status, 400)
  env.VALVE_STORAGE = 'copying'
  assert.equal((await post(key, origin, 10)).status, 503)
  assert.equal((await post(key)).status, 503)
  await assert.rejects(
    uploadAudio('suite', new File([sample], 'test.mp3'), () => {}),
    /Keep this tab open/,
  )
  assert.equal(state.grants.length, 0)
  assert.equal(state.sessions.length, 0)
})

test('private Google recording uploads report progress, resume from confirmed offsets and support cancellation', async (t) => {
  const { state, uploadAudio, formats } = googleFixture(t)
  state.email = owner
  state.offset = 4
  const progress = []
  const file = new File([sample], 'practice.m4a')
  const path = await uploadAudio('suite', file, (n) => progress.push(n))
  assert.match(path, formats.validAudio)
  assert.equal(state.grants.length, 0)
  assert.equal(state.sessions.length, 1)
  const session = state.sessions[0]
  assert.equal(session.key, path)
  assert.equal(session.origin, origin)
  assert.equal(session.size, sample.length)
  assert.equal(session.type, 'audio/mp4')
  assert.deepEqual(state.parts, [
    { range: null, size: 10 },
    { range: 'bytes 4-9/10', size: 6 },
  ])
  assert.deepEqual(progress, [50, 70, 100])
  state.completed = true
  state.parts.length = 0
  await uploadAudio('suite', file, () => {})
  assert.equal(state.parts.length, 1)
  const ctrl = new AbortController()
  await assert.rejects(
    uploadAudio('suite', file, () => ctrl.abort(), ctrl.signal),
    { name: 'AbortError' },
  )
})

test('Google playback honors the same public, private and revoked access rules, including range requests', async (t) => {
  const { state, read, env } = setup(t)
  env.VALVE_STORAGE = 'google'
  assert.equal(await (await read()).text(), '0123456789')
  const res = await read('bytes=0-1')
  assert.equal(res.status, 206)
  assert.equal(res.headers.get('content-range'), 'bytes 0-1/10')
  assert.equal(await res.text(), '01')
  const before = state.reads.length
  state.track.private = true
  assert.equal((await read('bytes=2-4')).status, 404)
  state.track.private = false
  env.VALVE_PUBLIC_READ = 'disabled'
  assert.equal((await read()).status, 403)
  assert.equal(state.reads.length, before)
  state.email = owner
  assert.equal((await read(null, 'HEAD')).headers.get('content-length'), '10')
})

function stereoWav(frames = 44100) {
  const bytes = Buffer.alloc(44 + frames * 4)
  bytes.write('RIFF')
  bytes.writeUInt32LE(bytes.length - 8, 4)
  bytes.write('WAVEfmt ', 8)
  bytes.writeUInt32LE(16, 16)
  bytes.writeUInt16LE(1, 20)
  bytes.writeUInt16LE(2, 22)
  bytes.writeUInt32LE(44100, 24)
  bytes.writeUInt32LE(44100 * 4, 28)
  bytes.writeUInt16LE(4, 32)
  bytes.writeUInt16LE(16, 34)
  bytes.write('data', 36)
  bytes.writeUInt32LE(frames * 4, 40)
  for (let i = 0; i < frames; i++) {
    const phase = (i * 2 * Math.PI) / 44100
    bytes.writeInt16LE(Math.round(16000 * Math.sin(440 * phase)), 44 + i * 4)
    bytes.writeInt16LE(Math.round(16000 * Math.sin(660 * phase)), 46 + i * 4)
  }
  return new File([bytes], 'Warm.up.WAV', { type: 'audio/wav' })
}

test('new WAV and FLAC uploads send a real, smaller MP3 with the source duration and pitches', async (t) => {
  const { state, uploadAudio } = googleFixture(t)
  state.email = owner
  const { MPEGDecoder } = await import('mpg123-decoder')
  const wav = stereoWav()
  // The FLAC fixture contains one second of a generated mono 440 Hz sine wave.
  const flac = new File([readFileSync(require.resolve('./fixtures/440hz.flac'))], 'Concert.flac')
  for (const source of [wav, flac]) {
    const statuses = []
    const path = await uploadAudio(
      'suite',
      source,
      (p) => statuses.push('upload' + p),
      undefined,
      (p) => statuses.push('convert' + p),
    )
    assert.match(path, /^audio\/suite\/[a-f0-9-]+\.mp3$/)
    assert.equal(statuses[0], 'convert0')
    assert.equal(statuses.at(-1), 'upload100')
    assert.ok(
      statuses.includes('convert99') && statuses.indexOf('convert99') < statuses.indexOf('upload0'),
    )
    assert.equal(state.terminated, true)
    const stored = state.sent
    assert.equal(stored.type, 'audio/mpeg')
    assert.ok(stored.size < source.size)
    assert.equal(stored.name, source === wav ? 'Warm.up.mp3' : 'Concert.mp3')
    const grant = state.sessions.at(-1)
    assert.equal(grant.key, path)
    assert.equal(grant.size, stored.size)
    assert.equal(grant.type, 'audio/mpeg')
    const decoder = new MPEGDecoder()
    await decoder.ready
    const pcm = decoder.decode(new Uint8Array(await stored.arrayBuffer()))
    decoder.free()
    assert.equal(pcm.errors.length, 0)
    assert.equal(pcm.sampleRate, 44100)
    assert.ok(Math.abs(pcm.samplesDecoded / 44100 - 1) < 0.07)
    const tones = source === wav ? [440, 660] : [440]
    for (const [i, hz] of tones.entries()) {
      const samples = pcm.channelData[i]
      let crossings = 0
      for (let j = 11025; j < 33075; j++) if (samples[j - 1] < 0 && samples[j] >= 0) crossings++
      assert.ok(Math.abs(crossings * 2 - hz) <= 2)
    }
  }
  assert.equal(state.sessions.length, 2)
  assert.equal(state.parts.length, 2)
})

test('cancelled and damaged lossless recordings request no upload session', async (t) => {
  const { state, uploadAudio } = googleFixture(t)
  state.email = owner
  for (const name of ['broken.wav', 'broken.flac']) {
    await assert.rejects(
      uploadAudio('suite', new File([sample], name), () => {}),
      /WAV|FLAC/,
    )
  }
  const controller = new AbortController()
  await assert.rejects(
    uploadAudio(
      'suite',
      stereoWav(),
      () => {},
      controller.signal,
      (p) => {
        if (p > 0) controller.abort()
      },
    ),
    { name: 'AbortError' },
  )
  assert.equal(state.sessions.length, 0)
  assert.equal(state.terminated, true)
})

test('a clip that is already smaller than an MP3 keeps its original bytes', async (t) => {
  const { state, uploadAudio } = googleFixture(t)
  state.email = owner
  const tiny = stereoWav(40)
  const key = await uploadAudio('suite', tiny, () => {})
  assert.match(key, /\.wav$/)
  assert.equal(state.sent, tiny)
  assert.equal(state.sessions.length, 1)
})
