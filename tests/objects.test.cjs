'use strict'
const { test } = require('node:test')
const assert = require('node:assert/strict')
const { readFileSync } = require('node:fs')
const ts = require('typescript')
const { BlobNotFoundError, BlobPreconditionFailedError } = require('@vercel/blob')

const catalog = 'music/catalog.json'
const readers = 'permissions/readers.json'
const audio = 'audio/suite/922748f5-1421-4052-9361-55419a413372.mp3'
const read = { access: 'private', useCache: false }
const write = { access: 'private', addRandomSuffix: false, contentType: 'application/json' }

// The old store deliberately still has data. Any fallback to its stale
// visibility settings or recordings must fail these tests.
function setup(t, mode) {
  const env = { VALVE_STORAGE: mode, VALVE_GCS_BUCKET: 'valve-offline-test' }
  const vercel = { BlobNotFoundError, BlobPreconditionFailedError }
  const legacy = []
  for (const op of ['get', 'head', 'put', 'del']) {
    vercel[op] = async (key) => {
      legacy.push([op, key])
      return { etag: 'old' }
    }
  }
  const deps = {
    '@vercel/blob': vercel,
    'server-only': {},
    './gcpAuth': { googleAccessToken: async () => 'offline' },
  }
  function load(name) {
    const source = readFileSync(require.resolve('../app/' + name + '.ts'), 'utf8')
    const { outputText } = ts.transpileModule(source, {
      compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
    })
    const exports = {}
    new Function('exports', 'require', 'process', outputText)(exports, (id) => deps[id], { env })
    return exports
  }
  deps['./audioFiles'] = load('audioFiles')
  deps['./gcs'] = load('gcs')
  const google = []
  const responses = []
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    google.push({ url: new URL(url), ...init })
    return responses.shift() ?? new Response(null, { status: 503 })
  })
  t.after(() => {
    if (mode === 'google') assert.deepEqual(legacy, [])
    else assert.deepEqual(google, [])
    assert.equal(responses.length, 0)
  })
  return { api: load('objects'), legacy, google, responses, env }
}

test('losing the production provider setting cannot silently reopen the old store', async (t) => {
  const { api, legacy, env } = setup(t, undefined)
  env.VERCEL_ENV = 'production'
  await assert.rejects(api.get(readers, read), /Unknown storage configuration/)
  await assert.rejects(api.put(catalog, '[]', write), /Unknown storage configuration/)
  assert.deepEqual(legacy, [])
})

test('copying keeps reads on the source and prevents writes and deletes in either store', async (t) => {
  const { api, legacy } = setup(t, 'copying')
  assert.equal(await api.writesPaused(), true)
  assert.equal(await api.usingGoogle(), false)
  await api.get(catalog, read)
  await api.head(audio)
  await assert.rejects(api.put(catalog, '[]', write), /Migration in progress/)
  await assert.rejects(api.del([audio]), /Migration in progress/)
  assert.deepEqual(legacy, [
    ['get', catalog],
    ['head', audio],
  ])
})

test('Google errors never cause reads or mutations in the old store', async (t) => {
  const { api, google } = setup(t, 'google')
  assert.equal(await api.writesPaused(), false)
  assert.equal(await api.usingGoogle(), true)
  await assert.rejects(api.get(readers, read), /503/)
  await assert.rejects(api.head(audio), /503/)
  await assert.rejects(api.put(catalog, '[]', write), /503/)
  await assert.rejects(api.del([audio]), /503/)
  assert.deepEqual(
    google.map((req) => req.method),
    ['GET', 'GET', 'POST', 'DELETE'],
  )
})

test('missing private metadata fails closed while missing recordings remain unavailable', async (t) => {
  const { api, responses } = setup(t, 'google')
  for (let i = 0; i < 4; i++) responses.push(new Response(null, { status: 404 }))
  await assert.rejects(api.get(catalog, read), /Library data unavailable/)
  await assert.rejects(api.get(readers, read), /Library data unavailable/)
  assert.equal(await api.get(audio, read), null)
  await assert.rejects(api.head(audio), BlobNotFoundError)
})

test('Google conditional writes retain exact generation numbers and signal retryable conflicts', async (t) => {
  const { api, google, responses } = setup(t, 'google')
  const generation = '99999999999999999'
  responses.push(
    new Response('[]', { headers: { 'x-goog-generation': generation } }),
    new Response(null, { status: 412 }),
    new Response(null, { status: 412 }),
  )
  const file = await api.get(catalog, read)
  await assert.rejects(
    api.put(catalog, '[]', { ...write, ifMatch: file.blob.etag }),
    BlobPreconditionFailedError,
  )
  await assert.rejects(
    api.put(catalog, '[]', { ...write, allowOverwrite: false }),
    BlobPreconditionFailedError,
  )
  for (const req of google.slice(1)) {
    assert.equal(req.url.pathname, '/upload/storage/v1/b/valve-offline-test/o')
    assert.equal(req.url.searchParams.get('name'), catalog)
    assert.equal(req.url.searchParams.get('uploadType'), 'media')
  }
  assert.deepEqual(
    google.slice(1).map((r) => r.url.searchParams.get('ifGenerationMatch')),
    [generation, '0'],
  )
})
