'use strict'
const { test } = require('node:test')
const assert = require('node:assert/strict')
const { readFileSync } = require('node:fs')
const ts = require('typescript')

const bucket = 'valve-test-storage'
const catalog = 'music/catalog.json'
const recording = 'audio/piece-one/922748f5-1421-4052-9361-55419a413372.mp3'
const origin = 'https://valve.invalid'
const generation = '99999999999999999'
const meta = {
  generation,
  size: '6',
  contentType: 'audio/mpeg',
  md5Hash: 'md5-example',
  crc32c: 'crc-example',
}

// Execute the production adapter, substituting only the identity and HTTP
// boundaries. No environment credentials or network access are needed.
function fixture(t) {
  const env = { VALVE_GCS_BUCKET: bucket }
  const deps = { 'server-only': {}, './gcpAuth': { googleAccessToken: async () => 'test-only' } }
  function load(module) {
    const source = readFileSync(require.resolve('../app/' + module + '.ts'), 'utf8')
    const { outputText } = ts.transpileModule(source, {
      compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
    })
    const exports = {}
    new Function('exports', 'require', 'process', outputText)(
      exports,
      (id) => {
        assert(id in deps)
        return deps[id]
      },
      { env },
    )
    return exports
  }
  deps['./audioFiles'] = load('audioFiles')
  const requests = []
  const responses = []
  t.mock.method(globalThis, 'fetch', async (input, init) => {
    const url = new URL(input)
    requests.push({ ...init, url })
    const res = responses.shift()
    if (res instanceof Error) throw res
    return res ?? new Response(null, { status: 500 })
  })
  t.after(() => {
    for (const r of requests) {
      assert.equal(r.url.origin, 'https://storage.googleapis.com')
      assert.equal(r.headers.get('authorization'), 'Bearer test-only')
      assert.equal(r.cache, 'no-store')
      assert.equal(r.redirect, 'error')
    }
    assert.equal(responses.length, 0)
  })
  return { api: load('gcs'), requests, responses, env }
}

test('GCS writes bind to the exact generation read with the catalog, including first-write races', async (t) => {
  const { api, requests, responses } = fixture(t)
  const body = JSON.stringify(['B♭'])
  const size = String(Buffer.byteLength(body))
  const write = { contentType: 'application/json', access: 'private', addRandomSuffix: false }
  responses.push(
    new Response(body, { headers: { 'x-goog-generation': generation, etag: '"other-tag"' } }),
    Response.json({ ...meta, size }),
    new Response(null, { status: 412 }),
    new Response(null, { status: 404 }),
    new Response(null, { status: 412 }),
  )
  const prior = await api.get(catalog, { access: 'private', useCache: false })
  assert.equal(prior.blob.etag, generation)
  assert.equal(await new Response(prior.stream).text(), body)
  await api.put(catalog, body, { ...write, ifMatch: prior.blob.etag })
  await assert.rejects(
    api.put(catalog, body, { ...write, ifMatch: prior.blob.etag }),
    api.BlobPreconditionFailedError,
  )
  assert.equal(await api.get(catalog), null)
  await assert.rejects(
    api.put(catalog, body, { ...write, allowOverwrite: false }),
    api.BlobPreconditionFailedError,
  )
  assert.equal(requests[0].url.pathname, '/storage/v1/b/' + bucket + '/o/music%2Fcatalog.json')
  assert.equal(requests[0].url.searchParams.get('alt'), 'media')
  assert.equal(requests[0].headers.get('accept-encoding'), 'identity')
  assert.deepEqual(
    requests
      .filter((r) => r.method === 'POST')
      .map((r) => r.url.searchParams.get('ifGenerationMatch')),
    [generation, generation, '0'],
  )
  const upload = requests[1]
  assert.equal(upload.headers.get('content-length'), size)
  assert.equal(await new Response(upload.body).text(), body)
  assert.equal(upload.url.searchParams.get('name'), catalog)
  assert.equal(upload.url.searchParams.get('uploadType'), 'media')
  await assert.rejects(api.put(catalog, body, { ...write, ifMatch: '"not-a-generation"' }))
  assert.equal(requests.length, 5)
})

test('GCS streams uploads, returns integrity metadata and forwards bounded audio range requests', async (t) => {
  const { api, requests, responses } = fixture(t)
  const expected = {
    size: 6,
    etag: generation,
    contentType: 'audio/mpeg',
    md5Hash: meta.md5Hash,
    crc32c: meta.crc32c,
  }
  responses.push(
    Response.json(meta),
    Response.json(meta),
    new Response('ab', {
      status: 206,
      headers: {
        'Content-Range': 'bytes 0-1/6',
        'Content-Length': '2',
        'Content-Type': 'audio/mpeg',
        'x-goog-generation': generation,
      },
    }),
    Response.json(meta),
    new Response(null, { status: 404 }),
  )
  const stream = new Response('abcdef').body
  assert.deepEqual(
    await api.putObject(recording, stream, { contentType: 'audio/mpeg', length: 6 }),
    expected,
  )
  assert.equal(requests[0].body, stream)
  assert.equal(requests[0].headers.get('content-length'), '6')
  assert.equal(requests[0].url.searchParams.get('ifGenerationMatch'), '0')
  assert.deepEqual(await api.head(recording), expected)
  assert.equal(requests[1].url.searchParams.get('alt'), null)
  const options = {
    access: 'private',
    headers: { range: 'bytes=0-1', cookie: 'never-forward', authorization: 'never-forward' },
  }
  const result = await api.get(recording, options)
  assert.equal(result.statusCode, 200)
  assert.equal(result.headers.get('content-range'), 'bytes 0-1/6')
  assert.equal(requests[2].headers.get('range'), 'bytes=0-1')
  assert.equal(requests[2].headers.get('cookie'), null)
  assert.equal(await new Response(result.stream).text(), 'ab')
  await assert.rejects(
    api.putObject(recording, new Uint8Array(8), { contentType: 'audio/mpeg' }),
    /size changed/,
  )
  await assert.rejects(api.head(recording), api.BlobNotFoundError)
})

test('GCS resumable recording sessions bind a fresh path, size, type and web origin', async (t) => {
  const { api, requests, responses } = fixture(t)
  const valid =
    'https://storage.googleapis.com/upload/storage/v1/b/' + bucket + '/o?upload_id=example'
  const create = () => api.beginAudioUpload(recording, 'audio/mpeg', 1234, origin)
  for (const location of [
    valid,
    valid.replace('https:', 'http:'),
    valid.replace('googleapis.com', 'googleapis.com.invalid'),
    valid.replace(bucket, 'another-bucket'),
    valid.split('?')[0],
  ]) {
    responses.push(new Response(null, { headers: { location } }))
    if (location === valid) assert.equal(await create(), location)
    else await assert.rejects(create(), /Invalid Google Cloud Storage upload session/)
  }
  const upload = requests[0]
  assert.equal(upload.url.searchParams.get('name'), recording)
  assert.equal(upload.url.searchParams.get('uploadType'), 'resumable')
  assert.equal(upload.url.searchParams.get('ifGenerationMatch'), '0')
  assert.equal(upload.headers.get('origin'), origin)
  assert.equal(upload.headers.get('x-upload-content-length'), '1234')
  assert.equal(upload.headers.get('x-upload-content-type'), 'audio/mpeg')
  assert.equal(JSON.parse(upload.body).cacheControl, 'private, no-store')
  await assert.rejects(api.beginAudioUpload(catalog, 'audio/mpeg', 4, origin))
  await assert.rejects(api.beginAudioUpload(recording, 'audio/wav', 4, origin))
  await assert.rejects(api.beginAudioUpload(recording, 'audio/mpeg', 2 ** 30, origin))
  await assert.rejects(api.beginAudioUpload(recording, 'audio/mpeg', 0, origin))
  await assert.rejects(
    api.beginAudioUpload(recording, 'audio/mpeg', 4, 'https://site.invalid/path'),
  )
  assert.equal(requests.length, 5)
})

test('GCS deletes tolerate missing files, and configuration and access errors fail closed', async (t) => {
  const { api, requests, responses, env } = fixture(t)
  responses.push(
    new Response(null, { status: 404 }),
    new Response(null, { status: 204 }),
    new Response('private', { status: 403 }),
    new Error('private'),
    new Response('private', { status: 503 }),
  )
  await api.del([recording, 'music/piece/page.jpg'])
  assert.equal(requests[0].method, 'DELETE')
  assert.equal(requests[1].method, 'DELETE')
  await assert.rejects(api.get('permissions/readers.json'), /HTTP 403/)
  await assert.rejects(api.get(catalog), /^Error: Could not contact Google Cloud Storage\.$/)
  await assert.rejects(api.del(recording), /HTTP 503/)
  env.VALVE_GCS_BUCKET = 'incorrect/bucket'
  await assert.rejects(api.get(catalog), /not configured/)
  assert.equal(requests.length, 5)
})

test('a proxy omitting generation headers cannot pair stale bytes with a newer catalog version', async (t) => {
  const { api, requests, responses } = fixture(t)
  responses.push(
    new Response('stale'),
    Response.json(meta),
    new Response('latest'),
    new Response('stale'),
    Response.json(meta),
    new Response(null, { status: 412 }),
  )
  const result = await api.get(catalog)
  assert.equal(result.blob.etag, generation)
  assert.equal(await new Response(result.stream).text(), 'latest')
  assert.equal(requests[2].url.searchParams.get('ifGenerationMatch'), generation)
  await assert.rejects(api.get(catalog), api.BlobPreconditionFailedError)
})

test('a missing object returns even if Next.js retains another branch of its response', { timeout: 2000 }, async (t) => {
  const { api, responses } = fixture(t)
  const [a, b] = new ReadableStream({ start(c) { c.enqueue(new Uint8Array([0])) } }).tee()
  responses.push(new Response(a, { status: 404 }))
  try {
    await assert.rejects(api.head(recording), api.BlobNotFoundError)
  } finally {
    void b.cancel()
  }
})
