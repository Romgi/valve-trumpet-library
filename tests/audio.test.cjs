'use strict'
const { test } = require('node:test')
const assert = require('node:assert/strict')
const { readFileSync } = require('node:fs')
const ts = require('typescript')

// Exercise the real Blob client, server SDK and permissions. Replace only
// network requests, the identity provider and the catalog with local fixtures.
const origin = 'https://valve.invalid'
const owner = 'owner@gmail.com'
const sample = Buffer.from('0123456789')
const key = 'audio/suite/922748f5-1421-4052-9361-55419a413372.mp3'
const encode = (value) => Buffer.from(JSON.stringify(value)).toString('base64url')
function setup(t) {
  const saved = process.env
  const env = {
    VERCEL_ENV: 'production',
    VERCEL_OIDC_TOKEN: 'dummy.' + encode({ exp: Math.ceil(Date.now() / 1000) + 3600 }) + '.test',
    BLOB_STORE_ID: 'store_offline',
    BLOB_WEBHOOK_PUBLIC_KEY: 'unused-in-offline-test',
    VERCEL_BLOB_RETRIES: '0',
    VALVE_PRIVATE_PROJECT: 'enabled',
    VALVE_PUBLIC_READ: 'enabled',
    VALVE_ADMIN_EMAIL: owner,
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
  }
  const deps = {
    'server-only': {},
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
  function load(name) {
    const source = readFileSync(require.resolve('../app/' + name + '.ts'), 'utf8')
    const { outputText } = ts.transpileModule(source, {
      compilerOptions: {
        target: ts.ScriptTarget.ES2022,
        module: ts.ModuleKind.CommonJS,
        esModuleInterop: true,
      },
    })
    const exports = {}
    new Function('exports', 'require', outputText)(exports, (id) => deps[id] ?? require(id))
    return exports
  }

  const formats = load('audioFiles')
  deps['./audioFiles'] = deps['@/app/audioFiles'] = formats
  deps['./origin'] = load('origin')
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
  const post = (path, site = origin) =>
    route.POST(
      new Request(origin + '/api/audio', {
        method: 'POST',
        headers: { Origin: site, 'X-Valve': 'library' },
        body: JSON.stringify({
          type: 'blob.generate-presigned-url',
          payload: { multipart: false, pathname: path },
        }),
      }),
    )

  t.mock.method(globalThis, 'fetch', async (input, init) => {
    const url = new URL(input)
    const h = new Headers(init.headers)
    if (url.origin === origin) {
      const res = await route.POST(
        new Request(url, { ...init, headers: { ...init.headers, Origin: origin } }),
      )
      assert.equal(res.status, 200)
      assert.match(res.headers.get('cache-control'), /no-store/)
      return res
    }
    if (url.hostname === 'offline.private.blob.vercel-storage.com') {
      if (url.pathname === '/permissions/readers.json') return new Response(null, { status: 404 })
      assert.equal(url.pathname, '/' + key)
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
    ['Concert.wav', new Uint8Array(11 * 1024 * 1024), 'audio/wav'],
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
