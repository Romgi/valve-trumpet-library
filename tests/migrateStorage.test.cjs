'use strict'
const test = require('node:test')
const assert = require('node:assert/strict')
const { readFileSync } = require('node:fs')
const { createHash } = require('node:crypto')
const ts = require('typescript')

// Private test doubles only. Do not read credentials, project settings or real stores.
const catalog = 'music/catalog.json'
const settings = 'permissions/readers.json'
const key = (i, id = 'piece') =>
  'music/' + id + '/00000000-0000-4000-8000-' + String(i).padStart(12, '0') + '.jpg'
const audio = 'audio/piece/00000000-0000-4000-8000-000000000099.m4a'
const checksum = (bytes) => createHash('md5').update(bytes).digest('base64')
const json = (v) => Buffer.from(JSON.stringify(v, null, 2) + '\n')
const compiled = new Map()
function setup() {
  const source = new Map([
    [key(3), Buffer.from('custom cover')],
    [audio, Buffer.from('private audio')],
    [key(1), Buffer.from('page 1')],
    [key(2), Buffer.from('page 2')],
    [key(4, 'scales'), Buffer.from('resource')],
    [key(5, 'draft'), Buffer.from('unsaved draft')],
    ['other/unrelated.json', Buffer.from('unrelated')],
    [
      catalog,
      json([
        [
          'piece',
          {
            kind: 'piece',
            notes: 'Confidential',
            pages: [key(1).slice(6)],
            customCover: { key: key(3).slice(6) },
            additionalParts: [{ pages: [key(2).slice(6), key(1).slice(6)] }],
            recordings: [{ key: audio, private: true, name: 'Private take' }],
          },
        ],
        ['scales', { kind: 'resource', pages: [key(4, 'scales').slice(6)] }],
        ['practice', { kind: 'piece', pages: ['/scores/ode-1.png'] }],
        ['removed', null],
        ['setlist', { kind: 'set', items: ['piece'] }],
      ]),
    ],
    [settings, json({ publicRead: false, readers: ['private@example.test'] })],
  ])
  const destination = new Map()
  class BlobNotFoundError extends Error {}
  class BlobPreconditionFailedError extends Error {}
  const env = { VALVE_STORAGE: 'copying', VALVE_PUBLIC_READ: 'enabled' }
  const state = {
    pages: 0,
    active: 0,
    max: 0,
    writes: [],
    failAfterUpload: false,
    badDigest: false,
  }
  function object(data) {
    if (!data) return null
    const stream = new ReadableStream({
      start(controller) {
        controller.enqueue(data.subarray(0, 2))
        controller.enqueue(data.subarray(2))
        controller.close()
      },
    })
    return { statusCode: 200, stream, blob: { etag: checksum(data), size: data.length } }
  }
  const vercel = {
    async list({ cursor }) {
      state.pages++
      const start = Number(cursor || 0)
      const blobs = [...source]
        .slice(start, start + 2)
        .map(([pathname, data]) => ({ pathname, size: data.length, etag: checksum(data) }))
      return { blobs, cursor: String(start + 2), hasMore: source.size > start + 2 }
    },
    async get(path, options) {
      assert.equal(options.access, 'private')
      assert.equal(options.useCache, false)
      assert.equal(options.headers['accept-encoding'], 'identity')
      return object(source.get(path))
    },
  }
  const gcs = {
    BlobNotFoundError,
    BlobPreconditionFailedError,
    async head(path) {
      const data = destination.get(path)
      if (!data) throw new BlobNotFoundError()
      return { size: data.length, md5Hash: state.badDigest ? 'bad' : checksum(data) }
    },
    async get(path) {
      return object(destination.get(path))
    },
    async putObject(path, body, opts) {
      assert.equal(opts.ifMatch, undefined)
      if (destination.has(path)) throw new BlobPreconditionFailedError()
      if (!path.endsWith('.json')) {
        assert.ok(body instanceof ReadableStream)
        assert.equal(opts.length, source.get(path).length)
        assert.equal(opts.contentType, path === audio ? 'audio/mp4' : 'image/jpeg')
      }
      state.active++
      state.max = Math.max(state.max, state.active)
      const data = Buffer.from(await new Response(body).arrayBuffer())
      state.active--
      state.writes.push(path)
      destination.set(path, data)
      if (state.failAfterUpload) throw Error('Lost response')
      return gcs.head(path)
    },
  }
  const deps = {
    'server-only': {},
    'node:crypto': require('node:crypto'),
    '@vercel/blob': vercel,
    './gcs': gcs,
    './objects': {},
    './changes': {},
    './practice.json': [],
  }
  function load(file) {
    if (!compiled.has(file))
      compiled.set(
        file,
        ts.transpileModule(readFileSync(require.resolve('../app/' + file + '.ts'), 'utf8'), {
          compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
        }).outputText,
      )
    const exports = {}
    new Function('exports', 'require', 'process', compiled.get(file))(
      exports,
      (name) => {
        assert.ok(Object.hasOwn(deps, name), name)
        return deps[name]
      },
      { env },
    )
    return exports
  }
  deps['./music'] = load('music')
  deps['./audioFiles'] = load('audioFiles')
  deps['./storage'] = load('storage')
  return { ...load('migrateStorage'), source, destination, state, env }
}

test('migration inventories every part and private recording, verifies drafts, then commits exact metadata', async () => {
  const { source, destination, state, inventory, copyBatch, finishCopy } = setup()
  const info = await inventory()
  assert.ok(state.pages > 1)
  const { fingerprint, bytes } = info
  assert.match(fingerprint, /^[a-f0-9]{64}$/)
  assert.deepEqual(info, {
    files: 6,
    bytes,
    audio: 1,
    sheets: 5,
    referenced: 5,
    missing: 0,
    fingerprint,
  })
  assert.equal(
    bytes,
    [...source.entries()].slice(0, 6).reduce((n, [, v]) => n + v.length, 0),
  )
  const first = await copyBatch(0, 4, fingerprint)
  assert.equal(first.copied, 4)
  assert.equal(first.next, 4)
  assert.equal(first.done, false)
  assert.equal((await copyBatch(0, 4, fingerprint)).existing, 4)
  await assert.rejects(finishCopy(fingerprint), /Missing transfer batch/)
  assert.equal(destination.has(catalog), false)
  const last = await copyBatch(4, 4, fingerprint)
  assert.equal(last.files, 2)
  assert.equal(last.done, true)
  assert.equal(last.bytes + first.bytes, bytes)
  assert.deepEqual(await finishCopy(fingerprint), { files: 6, bytes, verified: 6, ready: true })
  await finishCopy(fingerprint)
  assert.deepEqual(state.writes.slice(-2), [settings, catalog])
  for (const [path, data] of source) {
    if (path.startsWith('other/')) assert.equal(destination.has(path), false)
    else assert.deepEqual(destination.get(path), data)
  }
})

test('migration rejects missing references, mismatched snapshots and attempts outside the write lock', async () => {
  const { source, destination, env, inventory, copyBatch, finishCopy } = setup()
  const { fingerprint } = await inventory()
  env.VALVE_STORAGE = 'vercel'
  await assert.rejects(copyBatch(0, 100, fingerprint), /disabled/)
  await assert.rejects(finishCopy(fingerprint), /disabled/)
  env.VALVE_STORAGE = 'copying'
  source.set(audio, Buffer.from('changed audio'))
  await assert.rejects(copyBatch(0, 100, fingerprint), /changed/)
  source.delete(key(2))
  source.delete(audio)
  const invalid = await inventory()
  assert.equal(invalid.missing, 2)
  await assert.rejects(copyBatch(0, 100, invalid.fingerprint), /missing/)
  assert.equal(destination.size, 0)
})

test('migration bounds concurrency, resumes partial copies and checks every destination hash before catalog publication', async () => {
  const { source, destination, state, inventory, copyBatch, finishCopy } = setup()
  for (let i = 10; i < 30; i++) source.set(key(i), Buffer.from('draft ' + i))
  const { fingerprint } = await inventory()
  state.failAfterUpload = true
  await assert.rejects(copyBatch(0, 100, fingerprint), /Lost response/)
  state.failAfterUpload = false
  const completed = await copyBatch(0, 100, fingerprint)
  assert.ok(completed.existing > 0)
  assert.ok(state.max <= 6)
  destination.set(key(2), Buffer.from('page X'))
  await assert.rejects(finishCopy(fingerprint), /verification failed/)
  await assert.rejects(copyBatch(0, 100, fingerprint), /verification failed/)
  assert.equal(destination.has(catalog), false)
  assert.equal(destination.has(settings), false)
})

test('migration preserves divergent destination metadata and snapshots the sharing fallback', async () => {
  const { source, destination, inventory, copyBatch, finishCopy } = setup()
  source.delete(settings)
  const { fingerprint } = await inventory()
  await copyBatch(0, 100, fingerprint)
  destination.set(catalog, Buffer.from('preexisting'))
  await assert.rejects(finishCopy(fingerprint), /verification failed/)
  assert.equal(destination.get(catalog).toString(), 'preexisting')
  assert.deepEqual(JSON.parse(destination.get(settings)), { publicRead: true, readers: [] })
})

test('migration refuses bad upload checksums and malformed source metadata', async () => {
  const { source, destination, state, inventory, copyBatch } = setup()
  const { fingerprint } = await inventory()
  state.badDigest = true
  await assert.rejects(copyBatch(0, 100, fingerprint), /verification failed/)
  assert.equal(destination.has(catalog), false)
  source.set(settings, Buffer.from('private invalid input'))
  await assert.rejects(inventory(), /^Error: Unreadable storage metadata\.$/)
})
