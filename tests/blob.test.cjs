'use strict'
const test = require('node:test')
const assert = require('node:assert/strict')
const { readFileSync } = require('node:fs')
const { createRequire } = require('node:module')
const ts = require('typescript')

// Transpile the app in memory. Use the installed Blob SDK and intercept only its HTTP calls.
function load(file) {
  const local = createRequire(file)
  const code = ts.transpileModule(readFileSync(file, 'utf8'), {
    compilerOptions: {
      target: ts.ScriptTarget.ES2022,
      module: ts.ModuleKind.CommonJS,
      esModuleInterop: true,
    },
  }).outputText
  const exports = {}
  function scopedRequire(name) {
    if (name.startsWith('./') && !name.endsWith('.json')) return load(local.resolve(name + '.ts'))
    return local(name)
  }
  new Function('exports', 'require', code)(exports, scopedRequire)
  return exports
}

test('saves a large catalog with the strong ETag from its uncached private read', async (t) => {
  const env = process.env
  process.env = { BLOB_READ_WRITE_TOKEN: 'vercel_blob_rw_dummy_offline' }
  t.after(() => {
    process.env = env
  })

  const catalog = 'music/catalog.json'
  const previous = {
    ...require('../app/practice.json')[0],
    revision: 1,
    notes: 'Legato. '.repeat(600),
  }
  const edit = { ...previous, favorite: !previous.favorite }
  const expected = { ...edit, revision: 2 }
  const etag = '"catalog-v1"'
  const requests = []
  let written
  t.mock.method(globalThis, 'fetch', async (input, init) => {
    const url = new URL(input)
    const headers = new Headers(init.headers)
    if (init.method === 'GET') {
      assert.equal(url.hostname, 'dummy.private.blob.vercel-storage.com')
      assert.equal(url.pathname, '/' + catalog)
      assert.equal(url.searchParams.get('cache'), '0')
      // Compressed responses can have weak ETags that Blob refuses for conditional writes.
      const encoding = headers.get('accept-encoding')
      requests.push({ method: 'GET', encoding })
      return Response.json([[previous.id, previous]], {
        headers: { etag: encoding === 'identity' ? etag : 'W/' + etag },
      })
    }
    assert.equal(init.method, 'PUT')
    assert.equal(url.searchParams.get('pathname'), catalog)
    const ifMatch = headers.get('x-if-match')
    requests.push({ method: 'PUT', ifMatch })
    if (ifMatch !== etag)
      return Response.json({ error: { code: 'precondition_failed' } }, { status: 412 })
    written = JSON.parse(init.body)
    return Response.json({ pathname: catalog, etag: '"catalog-v2"' })
  })

  const { saveRecord } = load(require.resolve('../app/storage.ts'))
  const result = await saveRecord(edit, false)
  assert.deepEqual(requests, [
    { method: 'GET', encoding: 'identity' },
    { method: 'PUT', ifMatch: etag },
  ])
  assert.deepEqual(written, [[previous.id, expected]])
  assert.deepEqual(result.saved, expected)
})
