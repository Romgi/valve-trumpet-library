'use strict'
const test = require('node:test')
// Uses an in-memory fake for @vercel/blob. No network, no writes, no production credentials.
const fs = require('node:fs')
const path = require('node:path')
const assert = require('node:assert').strict
const { createRequire } = require('node:module')
const root = path.resolve(__dirname, '..')
const local = createRequire(path.join(root, 'package.json'))
const ts = local('typescript')
globalThis.fetch = () => {
  throw Error('Unexpected external request')
}
const owner = 'test-admin@gmail.com'
let account = owner
const env = {
  NODE_ENV: 'production',
  VERCEL_ENV: 'production',
  VALVE_STORAGE: 'vercel',
  VERCEL: '1',
  VALVE_ADMIN_EMAIL: owner,
}
const store = new Map()
const catalog = 'music/catalog.json'
let generation = 0
class BlobPreconditionFailedError extends Error {}
class BlobNotFoundError extends Error {}
const blob = {
  BlobPreconditionFailedError,
  BlobNotFoundError,
  async head(key) {
    const row = store.get(key)
    if (!row) throw new BlobNotFoundError()
    return {
      pathname: key,
      contentType: row.contentType,
      size: row.size ?? row.data.length,
      etag: row.etag,
    }
  },
  async get(key, options) {
    assert.equal(options.access, 'private')
    if (key.endsWith('.json')) {
      assert.equal(options.useCache, false)
      assert.equal(options.headers['accept-encoding'], 'identity')
    }
    const row = store.get(key)
    if (!row) return null
    return {
      statusCode: 200,
      stream: new Response(row.data).body,
      blob: { etag: row.etag, contentType: row.contentType },
    }
  },
  async put(key, data, options) {
    assert.equal(options.access, 'private')
    assert.equal(options.addRandomSuffix, false)
    assert.equal(options.contentType, key.endsWith('.json') ? 'application/json' : 'image/jpeg')
    if (options.ifMatch && options.ifMatch !== store.get(key)?.etag) {
      throw new BlobPreconditionFailedError()
    }
    if (!options.ifMatch && store.has(key) && !options.allowOverwrite) {
      throw new Error('Blob already exists')
    }
    const etag = 'etag-' + ++generation
    store.set(key, { data: Buffer.from(data), etag, contentType: options.contentType })
    return { pathname: key, etag }
  },
  async del(keys) {
    for (const path of keys) {
      assert.notEqual(path, catalog)
      assert.match(
        path,
        /^(?:music\/[a-z0-9-]+\/[a-f0-9-]+\.jpg|audio\/[a-z0-9-]+\/[a-f0-9-]+\.(?:mp3|wav))$/,
      )
      store.delete(path)
    }
  },
}

const cache = new Map()
function load(file) {
  if (cache.has(file)) return cache.get(file)
  assert.ok(file.startsWith(path.join(root, 'app') + '/'))
  if (file.endsWith('.json')) return JSON.parse(fs.readFileSync(file, 'utf8'))
  const source = fs.readFileSync(file + '.ts', 'utf8')
  const code = ts.transpileModule(source, {
    compilerOptions: {
      target: ts.ScriptTarget.ES2022,
      module: ts.ModuleKind.CommonJS,
      esModuleInterop: true,
    },
  }).outputText
  function scopedRequire(name) {
    if (name === './session' || name === '@/app/session')
      return {
        normalizeEmail: (email) => email.trim().toLowerCase(),
        currentIdentity: async () => (account ? { email: account, sub: 'test-only' } : null),
      }
    if (name === '@vercel/blob') return blob
    if (name === 'zod') return local('zod')
    if (name === 'server-only') return {}
    if (name.startsWith('@/app/')) return load(path.resolve(root, name.slice(2)))
    if (name.startsWith('./')) return load(path.resolve(path.dirname(file), name))
    throw Error('Unapproved import: ' + name)
  }
  const exports = {}
  cache.set(file, exports)
  new Function('exports', 'require', 'process', code)(exports, scopedRequire, { env })
  return exports
}

const records = load(path.join(root, 'app/api/records/route'))
const sheets = load(path.join(root, 'app/api/sheet/route'))
const { samples, partsOf, partFor, assignedPart, withParts, partBookmark } = load(
  path.join(root, 'app/music'),
)
const endpoint = 'https://valve.invalid/api/'
const page = Buffer.from([255, 216, 255, 217])
const headers = { 'X-Valve': 'library', Origin: 'https://valve.invalid' }
function save(item, del = false, valid = true) {
  return records.POST(
    new Request(endpoint + 'records', {
      method: 'POST',
      headers: valid ? headers : {},
      body: JSON.stringify({ item, del }),
    }),
  )
}
function upload(id, body = page, extra = headers) {
  return sheets.POST(
    new Request(endpoint + 'sheet?piece=' + encodeURIComponent(id), {
      method: 'POST',
      headers: { 'Content-Type': 'image/jpeg', ...extra },
      body,
    }),
  )
}
function download(key) {
  return sheets.GET(new Request(endpoint + 'sheet?key=' + encodeURIComponent(key)))
}
async function ok(response) {
  const r = await response
  const body = await r.json()
  assert.equal(r.status, 200, JSON.stringify(body).slice(0, 200))
  return body
}
async function status(response, expected) {
  assert.equal((await response).status, expected)
}

test('saves independent part scores, assignments and bookmarks and cleans up only unused files', async () => {
  env.VALVE_PRIVATE_PROJECT = 'enabled'
  const [example, other] = await ok(records.GET())
  const get = async (id) => (await ok(records.GET())).find((piece) => piece.id === id)
  const useKey = async (id) => (await ok(upload(id))).key
  const id = 'multipart-demo'
  const [first, second, third, shared, cover] = await Promise.all(
    Array.from({ length: 5 }, () => useKey(id)),
  )
  const legacy = await ok(
    save({
      ...example,
      id,
      title: 'Summer Overture',
      part: 'Trumpet 1',
      pages: [first, shared],
      customCover: { key: cover, position: 42 },
      received: '2026-06-01',
      lastPlayed: '2026-12-25',
    }),
  )
  assert.equal(legacy.additionalParts, undefined)
  assert.equal(assignedPart(legacy).id, 'main')
  assert.deepEqual(
    partsOf(legacy).map((p) => p.pages),
    [[first, shared]],
  )
  assert.equal(partBookmark(legacy, assignedPart(legacy)), id)
  const two = { id: 'part-2', part: 'Trumpet 2', pages: [second, shared] }
  const three = { id: 'part-3', part: 'Cornet 4', pages: [third] }
  const payload = { ...legacy, additionalParts: [two, three] }
  for (const item of [
    { ...payload, part: ' ' },
    { ...payload, partId: 'part-2' },
    { ...payload, assignedPartId: 'unknown' },
    { ...payload, additionalParts: [two, { ...three, id: 'main' }] },
    { ...payload, additionalParts: [two, { ...three, id: two.id }] },
    { ...payload, additionalParts: [two, { ...three, id: '../escape' }] },
    { ...payload, additionalParts: [two, { ...three, part: '1st Trumpet' }] },
    { ...payload, additionalParts: [two, { ...three, part: '  B♭ Trumpet II  ' }] },
    { ...payload, additionalParts: [two, { ...three, part: '  ' }] },
    { ...payload, additionalParts: [two, { ...three, part: 'x'.repeat(121) }] },
    { ...payload, additionalParts: [two, { ...three, pages: [] }] },
    { ...payload, additionalParts: [two, { ...three, pages: Array(501).fill(third) }] },
    {
      ...payload,
      additionalParts: [two, { ...three, pages: [third.replace(id, 'unauthorized')] }],
    },
    { ...payload, additionalParts: [two, { ...three, pages: [example.pages[0]] }] },
    { ...payload, additionalParts: [two, { ...three, pages: [cover] }] },
    {
      ...payload,
      additionalParts: Array.from({ length: 100 }, (_, n) => ({
        ...three,
        id: 'a' + n,
        part: 'Horn ' + n,
      })),
    },
    { ...payload, customCover: { key: third, position: 30 } },
    { ...payload, customCover: { key: cover.replace(id, 'unauthorized'), position: 20 } },
    { ...example, additionalParts: [{ ...three, pages: [other.pages[0]] }] },
  ])
    await status(save(item), 400)
  assert.deepEqual(await get(id), legacy)

  const initial = await ok(save(payload))
  assert.deepEqual(initial, { ...payload, revision: legacy.revision + 1 })
  assert.deepEqual(await get(id), initial)
  assert.deepEqual(assignedPart(initial), partsOf(initial)[0])
  assert.deepEqual(partFor(initial, two.id).pages, [second, shared])
  const chosen = await ok(save(withParts(initial, partsOf(initial), three.id)))
  assert.equal(assignedPart(await get(id)).id, three.id)
  assert.deepEqual(partFor(chosen).pages, [third])
  assert.deepEqual(partFor(chosen, 'invalid').pages, [third])
  assert.equal(partBookmark(chosen, three), id + ':' + three.id)
  const edited = await ok(save({ ...chosen, favorite: true }))
  assert.deepEqual(edited.additionalParts, [two, three])
  assert.deepEqual(assignedPart(edited), three)
  assert.deepEqual(await get(id), edited)

  const oldTab = { ...legacy, revision: edited.revision }
  await status(save(oldTab), 409)
  await status(save(oldTab, true), 409)
  await status(save(chosen), 409)
  assert.deepEqual(await get(id), edited)
  for (const key of [first, second, third, shared, cover]) await status(download(key), 200)

  const promoted = await ok(save(withParts(edited, [two, three], three.id)))
  assert.equal(promoted.partId, two.id)
  assert.equal(assignedPart(promoted).id, three.id)
  assert.deepEqual(promoted.pages, [second, shared])
  await status(download(first), 404)
  for (const key of [second, third, shared, cover]) await status(download(key), 200)
  const noExtras = await ok(save(withParts(promoted, [two], three.id)))
  assert.deepEqual(noExtras.additionalParts, [])
  assert.equal(noExtras.assignedPartId, two.id)
  await status(download(third), 404)
  for (const key of [second, shared, cover]) await status(download(key), 200)

  const newPage = await useKey(id)
  const nextCover = await useKey(id)
  const restored = await ok(
    save({
      ...withParts(noExtras, [two, { ...three, pages: [newPage, shared] }], three.id),
      customCover: { key: nextCover, position: 60 },
    }),
  )
  await status(download(cover), 404)
  for (const key of [second, newPage, shared, nextCover]) await status(download(key), 200)
  await ok(save(restored, true))
  assert.equal(await get(id), undefined)
  assert.deepEqual([...store.keys()], [catalog])
  const extra = await useKey(example.id)
  const practice = await ok(
    save(withParts(example, [{ ...three, pages: [extra] }, partsOf(example)[0]], 'main')),
  )
  assert.deepEqual(assignedPart(practice).pages, example.pages)
  await ok(save(practice, true))
  assert.deepEqual([...store.keys()], [catalog])
  assert.deepEqual(await ok(records.GET()), samples.slice(1))
})

const { submitRecord } = load(path.join(root, 'app/changes'))
function isolatedLibrary(t) {
  env.VALVE_PRIVATE_PROJECT = 'enabled'
  store.clear()
  t.mock.method(globalThis, 'fetch', (url, init) => {
    assert.equal(url, '/api/records')
    return records.POST(
      new Request(endpoint + 'records', {
        ...init,
        headers: { ...init.headers, Origin: 'https://valve.invalid' },
      }),
    )
  })
}

// Direct audio uploads reach the private store before the owner saves the piece.
function recording(id, name, extension = 'mp3', contentType = 'audio/mpeg') {
  const key = 'audio/' + id + '/' + crypto.randomUUID() + '.' + extension
  store.set(key, {
    data: Buffer.from('ID3 test fixture'),
    contentType,
    etag: 'etag-' + ++generation,
  })
  return { key, name }
}

test('named recordings keep their order through retries and remove only discarded files', async (t) => {
  isolatedLibrary(t)
  const id = 'recorded'
  const image = (await ok(upload(id))).key
  const slow = recording(id, 'Slow practice')
  const full = recording(id, 'Full tempo', 'wav', 'audio/wav')
  const draft = { ...samples[0], id, pages: [image], recordings: [slow, full] }
  const created = await submitRecord(draft, false)
  assert.deepEqual(created.recordings, [slow, full])
  const version = generation
  assert.deepEqual(await submitRecord(draft, false), created)
  assert.equal(generation, version)

  const renamed = { ...slow, name: 'At 80 bpm' }
  const edit = { ...created, recordings: [full, { ...renamed, name: '  At 80 bpm  ' }] }
  const saved = await submitRecord(edit, false, created)
  assert.deepEqual(saved.recordings, [full, renamed])
  assert.deepEqual(await submitRecord(edit, false, created), saved)
  assert.deepEqual(
    (await ok(records.GET())).find((p) => p.id === id),
    saved,
  )
  await status(save({ ...saved, recordings: undefined }), 409)
  assert.ok(store.has(slow.key) && store.has(full.key))
  const keep = await ok(save({ ...saved, recordings: [renamed] }))
  assert.equal(store.has(full.key), false)
  assert.ok(store.has(slow.key))
  await status(download(image), 200)
  await submitRecord(keep, true)
  await submitRecord(keep, true)
  assert.deepEqual([...store.keys()], [catalog])
})

test('recordings merge with part changes but stale saves cannot overwrite or restore tracks', async (t) => {
  isolatedLibrary(t)
  const base = samples[0]
  const track = recording(base.id, 'Rehearsal')
  const draft = { ...base, recordings: [track] }
  const extra = { id: 'extra', part: 'Cornet 4', pages: [(await ok(upload(base.id))).key] }
  await ok(save(withParts(base, [...partsOf(base), extra], extra.id)))
  const merged = await submitRecord(draft, false, base)
  assert.deepEqual(merged.recordings, [track])
  assert.deepEqual(assignedPart(merged), extra)
  const edited = await ok(save({ ...merged, recordings: [{ ...track, name: 'Final take' }] }))
  await assert.rejects(submitRecord({ ...merged, recordings: [] }, false, merged), /newer version/)
  assert.ok(store.has(track.key))
  const cleared = await ok(save({ ...edited, recordings: [] }))
  assert.equal(store.has(track.key), false)
  await assert.rejects(submitRecord(draft, false, base), /newer version/)
  assert.deepEqual(
    (await ok(records.GET())).find((p) => p.id === base.id),
    cleared,
  )
  await status(download(extra.pages[0]), 200)
})

test('the catalog accepts up to 50 valid uploads belonging to the same piece', async (t) => {
  isolatedLibrary(t)
  const base = samples[0]
  const id = base.id
  const valid = recording(id, 'x'.repeat(160))
  const missing = recording(id, 'Missing')
  store.delete(missing.key)
  const empty = recording(id, 'Empty')
  store.get(empty.key).size = 0
  const tooLarge = recording(id, 'Too large')
  store.get(tooLarge.key).size = load(path.join(root, 'app/audioFiles')).maxAudioBytes + 1
  const tracks = [valid, ...Array.from({ length: 49 }, (_, i) => recording(id, 'Take ' + i))]
  for (const recordings of [
    [valid, { ...valid, name: 'Duplicate' }],
    [recording(samples[1].id, 'Other piece')],
    [recording(id, 'Wrong extension', 'html')],
    [recording(id, 'Wrong content type', 'mp3', 'text/html')],
    [missing],
    [empty],
    [tooLarge],
    [{ ...valid, name: '  ' }],
    [{ ...valid, name: 'x'.repeat(161) }],
    [{ ...valid, private: 'yes' }],
    [...tracks, recording(id, 'Too many')],
  ])
    await status(save({ ...base, recordings }), 400)
  assert.deepEqual(await ok(records.GET()), samples)
  assert.deepEqual((await ok(save({ ...base, recordings: tracks }))).recordings, tracks)
})

test('new score, extra part and delete can each be retried after a lost response', async (t) => {
  isolatedLibrary(t)
  const id = 'new-score'
  const draft = {
    ...samples[0],
    id,
    title: 'New score',
    part: 'Trumpet 1',
    pages: [(await ok(upload(id))).key],
    notes: 'Count carefully. '.repeat(300),
  }
  const created = await submitRecord(draft, false)
  const version = generation
  assert.deepEqual(await submitRecord(draft, false), created)
  assert.equal(generation, version)
  const second = { id: 'extra', part: 'Cornet 2', pages: [(await ok(upload(id))).key] }
  const edit = withParts(created, [...partsOf(created), second], 'main')
  const updated = await submitRecord(edit, false, created)
  const savedVersion = generation
  assert.deepEqual(await submitRecord(edit, false, created), updated)
  assert.equal(generation, savedVersion)
  const library = await ok(records.GET())
  assert.deepEqual(
    library.filter((p) => p.id === id),
    [updated],
  )
  assert.deepEqual(partsOf(updated), [...partsOf(created), second])
  assert.equal(assignedPart(updated).id, 'main')
  await submitRecord(updated, true)
  const deletedVersion = generation
  await submitRecord(updated, true)
  assert.equal(deletedVersion, generation)
  await status(save(updated), 409)
  assert.deepEqual([...store.keys()], [catalog])
})

test('adding parts preserves unrelated saves and refuses conflicting page edits or stale deletes', async (t) => {
  isolatedLibrary(t)
  const original = samples[0]
  const id = original.id
  const extra = { id: 'extra', part: 'Trumpet 2', pages: [(await ok(upload(id))).key] }
  const draft = withParts(original, [...partsOf(original), extra], 'main')
  await ok(save({ ...original, favorite: true, lastPlayed: '2026-12-30' }))
  const combined = await submitRecord(draft, false, original)
  assert.equal(combined.revision, 2)
  assert.equal(combined.favorite, true)
  assert.equal(combined.lastPlayed, '2026-12-30')
  assert.deepEqual(combined.additionalParts, [extra])
  await assert.rejects(submitRecord(draft, true, original), /newer version/)
  const replacement = (await ok(upload(id))).key
  const replaced = await ok(
    save({ ...combined, additionalParts: [{ ...extra, pages: [replacement] }] }),
  )
  await status(download(extra.pages[0]), 404)
  const changedScore = withParts(combined, partsOf(combined).slice(0, 1), 'main')
  await assert.rejects(submitRecord(changedScore, false, combined), /newer version/)
  const titleOnly = await submitRecord({ ...combined, title: 'New title' }, false, combined)
  assert.deepEqual(titleOnly.additionalParts, replaced.additionalParts)
  await status(download(replacement), 200)
  const oldTab = { ...replaced, additionalParts: undefined }
  await assert.rejects(submitRecord(oldTab, false, replaced), /newer version/)
  assert.deepEqual(
    (await ok(records.GET())).find((p) => p.id === id),
    titleOnly,
  )
})

test('an interrupted save cannot restore a part deleted after it was saved', async (t) => {
  isolatedLibrary(t)
  const original = samples[0]
  const extra = { id: 'extra', part: 'Cornet 1', pages: [(await ok(upload(original.id))).key] }
  const draft = withParts(original, [...partsOf(original), extra], 'main')
  const saved = await ok(save(draft))
  const removed = await ok(save(withParts(saved, partsOf(original), 'main')))
  await status(download(extra.pages[0]), 404)
  await assert.rejects(submitRecord(draft, false, original), /newer version/)
  const edited = await submitRecord({ ...original, favorite: true }, false, original)
  assert.deepEqual(edited, { ...removed, favorite: true, revision: removed.revision + 1 })
})

test('temporary catalog contention retries and never reports another device', async (t) => {
  isolatedLibrary(t)
  const draft = {
    kind: 'set',
    title: 'First set',
    items: [],
    id: 'test-set',
    revision: 0,
    added: 1,
  }
  const existing = await ok(save(draft))
  const put = blob.put
  let attempts = 0
  t.mock.method(blob, 'put', (...args) => {
    attempts++
    if (attempts <= 2) throw new BlobPreconditionFailedError()
    return put(...args)
  })
  const result = await ok(save({ ...existing, title: 'Renamed' }))
  assert.equal(attempts, 3)
  assert.equal(result.revision, 2)
  const replay = await ok(save({ ...existing, title: 'Renamed' }))
  assert.equal(attempts, 3)
  assert.deepEqual(replay, result)
  blob.put.mock.mockImplementation(() => {
    throw new BlobPreconditionFailedError()
  })
  const warn = t.mock.method(console, 'warn', () => {})
  const unavailable = await save({ ...result, title: 'One more edit' })
  assert.equal(unavailable.status, 503)
  assert.equal(warn.mock.callCount(), 1)
  assert.match((await unavailable.json()).error, /try again without refreshing/)
  assert.deepEqual(
    (await ok(records.GET())).find((v) => v.id === result.id),
    result,
  )
})

function resource(id, pages) {
  return {
    kind: 'resource',
    id,
    revision: 0,
    added: 1000,
    title: 'Daily technical studies',
    author: 'A. Player',
    category: 'Study book',
    notes: 'Start slowly.',
    favorite: false,
    pages,
    cover: 2,
  }
}

test('resources keep their own pages and covers, including after retries, edits and deletion', async (t) => {
  isolatedLibrary(t)
  const id = 'study-book'
  const [one, two, three, cover, replacement] = await Promise.all(
    Array.from({ length: 5 }, async () => (await ok(upload(id))).key),
  )
  const draft = { ...resource(id, [one, two, three]), customCover: { key: cover, position: 28 } }
  const created = await submitRecord(draft, false)
  const version = generation
  assert.deepEqual(created, { ...draft, revision: 1 })
  assert.deepEqual(await submitRecord(draft, false), created)
  assert.equal(generation, version)
  assert.deepEqual(await ok(records.GET()), [...samples, created])

  const score = { ...samples[0], id, pages: [one], revision: created.revision }
  await status(save(score), 409)
  await status(save(score, true), 409)
  const starred = await submitRecord({ ...created, favorite: true }, false, created)
  const edit = {
    ...created,
    category: '  Lip flexibility  ',
    pages: [three, one],
    customCover: { key: replacement, position: 52 },
  }
  const edited = await submitRecord(edit, false, created)
  assert.deepEqual(edited, { ...edit, category: 'Lip flexibility', favorite: true, revision: 3 })
  await assert.rejects(
    submitRecord({ ...starred, pages: [one, two] }, false, starred),
    /newer version of this resource/,
  )
  await assert.rejects(submitRecord(starred, true), /newer version of this resource/)
  assert.deepEqual(await ok(records.GET()), [...samples, edited])
  for (const key of [two, cover]) await status(download(key), 404)
  for (const key of [one, three, replacement]) await status(download(key), 200)
  await submitRecord(edited, true)
  const deleted = generation
  await submitRecord(edited, true)
  assert.equal(generation, deleted)
  await status(save(edited), 409)
  assert.deepEqual([...store.keys()], [catalog])
  assert.deepEqual(await ok(records.GET()), samples)
})

test('resources require valid metadata and owned uploads and allow up to 500 pages', async (t) => {
  isolatedLibrary(t)
  const id = 'scale-sheets'
  const keys = await Promise.all(
    Array.from({ length: 500 }, async () => (await ok(upload(id))).key),
  )
  const other = (await ok(upload('different-book'))).key
  const draft = { ...resource(id, [keys[0]]), category: 'Scale sheet', author: '' }
  await status(save(draft, false, false), 403)
  for (const invalid of [
    { title: ' ' },
    { author: 'x'.repeat(201) },
    { category: ' ' },
    { category: 'a'.repeat(61) },
    { pages: [] },
    { pages: [...keys, keys[0]] },
    { pages: [other] },
    { pages: samples[0].pages },
    { id: samples[0].id, pages: samples[0].pages },
    { id: 'practice-test', pages: [keys[0].replace(id, 'practice-test')] },
    { customCover: { key: keys[0], position: 0 } },
    { customCover: { key: other, position: 50 } },
  ])
    await status(save({ ...draft, ...invalid }), 400)
  assert.deepEqual(await ok(records.GET()), samples)
  const book = await ok(save({ ...draft, pages: keys }))
  assert.deepEqual(book.pages, keys)
  await ok(save(book, true))
  await status(download(other), 200)
  assert.deepEqual([...store.keys()].sort(), [catalog, 'music/' + other].sort())
})

test('a resource retry cannot restore pages or covers removed after an interrupted save', async (t) => {
  isolatedLibrary(t)
  const id = 'warm-up'
  const key = async () => (await ok(upload(id))).key
  const first = await ok(save(resource(id, [await key()])))
  const extra = await key()
  const cover = { key: await key(), position: 50 }
  const draft = { ...first, pages: [...first.pages, extra], customCover: cover }
  const saved = await ok(save(draft))
  const current = await ok(save({ ...first, revision: saved.revision }))
  for (const key of [extra, cover.key]) await status(download(key), 404)
  for (const stale of [
    { ...first, pages: draft.pages },
    { ...first, customCover: cover },
  ])
    await assert.rejects(submitRecord(stale, false, first), /newer version of this resource/)
  const updated = await submitRecord({ ...first, notes: 'Rest between sets.' }, false, first)
  assert.deepEqual(updated, {
    ...current,
    notes: 'Rest between sets.',
    revision: current.revision + 1,
  })
})

test('resource browsing remembers position, custom categories, notes, and pins', () => {
  const { asScore, asResource, categories, findResources, lastPage } = load(
    path.join(root, 'app/resources'),
  )
  const book = {
    kind: 'resource',
    title: 'Daily Flexibility',
    author: 'M. Rivera',
    category: 'Lip slurs',
    id: 'daily',
    revision: 1,
    added: 1,
    cover: 2,
    customCover: undefined,
    pages: ['a', 'b', 'c'],
    notes: 'Smooth transitions',
    favorite: false,
  }
  const sheet = {
    ...book,
    title: 'All keys',
    category: 'Scale sheet',
    id: 'keys',
    added: 2,
    author: '',
    pages: ['d'],
    notes: 'Études in major keys',
  }
  const books = [book, sheet]
  const recent = { daily: { page: 1, time: 50 } }
  assert.deepEqual(asResource(asScore(book)), book)
  assert.deepEqual(categories([...books, { ...book, category: 'lip slurs' }]), [
    'Lip slurs',
    'Scale sheet',
  ])
  assert.ok(categories(books, true).includes('Study book'))
  assert.ok(categories(books, true).includes('Lip slurs'))
  assert.deepEqual(findResources(books, 'smooth rivera', 'Lip slurs', 'new', recent), [book])
  assert.deepEqual(findResources(books, 'Etudes', 'Scale sheet', 'new', recent), [sheet])
  assert.deepEqual(findResources(books, '', 'Scale sheet', 'used', recent), [sheet])
  for (const sort of ['used', 'pages', 'author'])
    assert.deepEqual(findResources(books, '', '', sort, recent), books)
  for (const sort of ['title', 'new'])
    assert.deepEqual(findResources(books, '', '', sort, recent), [sheet, book])
  const pinned = { ...book, favorite: true }
  assert.deepEqual(findResources([sheet, pinned], '', '', 'new', recent), [pinned, sheet])
  assert.equal(lastPage(book, recent), 1)
  assert.equal(lastPage(sheet, recent), 0)
  assert.equal(lastPage({ ...book, pages: ['a'] }, recent), 0)
})

const access = load(path.join(root, 'app/api/access/route'))
function settings(change, extra = headers) {
  const method = change ? 'POST' : 'GET'
  return access[method](
    new Request(endpoint + 'access', { method, headers: extra, body: JSON.stringify(change) }),
  )
}
test('listeners see only explicitly shared recordings and cannot change them', async (t) => {
  isolatedLibrary(t)
  t.after(() => {
    account = owner
    delete env.VALVE_PUBLIC_READ
  })
  env.VALVE_PUBLIC_READ = 'enabled'
  const base = samples[0]
  const personal = recording(base.id, 'Personal rehearsal')
  const hidden = { ...recording(base.id, 'Hidden track'), private: true }
  const publicTrack = recording(base.id, 'Concert')
  const recordings = [personal, { ...publicTrack, private: false }, hidden]
  const piece = await ok(save({ ...base, recordings }))
  const email = 'reader@gmail.com'
  for (const reader of [null, email]) {
    if (reader) {
      await ok(settings({ action: 'add', email }))
      await ok(settings({ action: 'visibility', publicRead: false }))
    }
    account = reader
    const list = await ok(records.GET())
    assert.deepEqual(list.find((p) => p.id === base.id).recordings, [publicTrack])
    const serialized = JSON.stringify(list)
    for (const track of [personal, hidden]) {
      assert.ok(!serialized.includes(track.name))
      assert.ok(!serialized.includes(track.key))
    }
    await status(save({ ...piece, recordings: [] }), 403)
    await status(save(piece, true), 403)
    account = owner
    assert.deepEqual((await ok(records.GET())).find((p) => p.id === base.id).recordings, recordings)
  }
  await ok(save({ ...piece, recordings: [personal, { ...publicTrack, private: true }, hidden] }))
  account = email
  const restricted = (await ok(records.GET())).find((p) => p.id === base.id)
  assert.deepEqual(restricted.recordings ?? [], [])
  assert.ok(store.has(publicTrack.key))
})

test('visitors see every published score, part, setlist and resource with no owner data or writes', async (t) => {
  isolatedLibrary(t)
  t.after(() => {
    account = owner
    delete env.VALVE_PUBLIC_READ
  })
  env.VALVE_PUBLIC_READ = 'enabled'
  const id = 'public-example'
  const [main, second, cover, draft] = await Promise.all(
    Array.from({ length: 4 }, async () => (await ok(upload(id))).key),
  )
  const added = 1777777777777
  const piece = await ok(
    save({
      ...samples[0],
      id,
      added,
      pages: [main],
      part: 'Trumpet 1',
      customCover: { key: cover, position: 22 },
      favorite: true,
      assignedPartId: 'second',
      additionalParts: [{ id: 'second', part: 'Cornet 2', pages: [second] }],
      received: '2026-01-01',
      lastPlayed: '2026-02-01',
      notes: 'Private rehearsal',
    }),
  )
  const bookPage = (await ok(upload('book'))).key
  await ok(
    save({
      kind: 'resource',
      id: 'book',
      title: 'Scales',
      category: 'Practice',
      author: '',
      favorite: true,
      notes: 'Private scales',
      cover: 1,
      added,
      revision: 0,
      pages: [bookPage],
    }),
  )
  await ok(save({ kind: 'set', id: 'concert', title: 'Concert', items: [id], added, revision: 0 }))
  const badOrigin = { ...headers, Origin: 'https://other.invalid' }
  await status(upload(id, page, badOrigin), 403)
  await status(settings({ action: 'visibility', publicRead: false }, badOrigin), 403)
  await status(save(piece, false, false), 403)
  assert.equal((await ok(records.GET())).find((item) => item.id === id).notes, piece.notes)
  await status(download(draft), 200)
  const version = generation
  for (const visitor of [null, 'someone@gmail.com']) {
    account = visitor
    const res = await records.GET()
    assert.match(res.headers.get('Cache-Control'), /no-store/)
    const all = await ok(res)
    assert.doesNotMatch(
      JSON.stringify(all),
      /Private|assignedPartId|lastPlayed|received|2026-01-01|2026-02-01|1777777777777|@gmail.com/,
    )
    const visible = all.find((item) => item.id === id)
    assert.equal(visible.favorite, false)
    assert.deepEqual(
      partsOf(visible).map((part) => part.pages),
      [[main], [second]],
    )
    assert.deepEqual(all.find((item) => item.id === 'concert').items, [id])
    assert.deepEqual(all.find((item) => item.id === 'book').pages, [bookPage])
    for (const key of [main, second, cover, bookPage]) {
      const sheet = await download(key)
      assert.equal(sheet.status, 200)
      assert.match(sheet.headers.get('Cache-Control'), /no-store/)
    }
    await status(download(draft), 404)
    await status(settings(), 403)
    await status(settings({ action: 'add', email: 'someone@gmail.com' }), 403)
    await status(upload(id), 403)
    await status(save(piece), 403)
    await status(save(piece, true), 403)
  }
  assert.equal(generation, version)
})

test('restricted mode takes effect on every request, grants read only and revokes immediately', async (t) => {
  isolatedLibrary(t)
  t.after(() => {
    account = owner
    delete env.VALVE_PUBLIC_READ
    env.VERCEL_ENV = 'production'
  })
  env.VALVE_PUBLIC_READ = 'enabled'
  const email = 'reader@gmail.com'
  const id = 'restricted-test'
  const key = (await ok(upload(id))).key
  const piece = await ok(save({ ...samples[0], id, pages: [key], notes: 'Private text' }))
  assert.deepEqual(await ok(settings()), { readers: [], publicRead: true })
  await status(settings({ action: 'remove', email: owner }), 400)
  await status(settings({ action: 'add', email: 'bad' }), 400)
  await ok(settings({ action: 'visibility', publicRead: false }))
  for (const viewer of [null, email]) {
    account = viewer
    await status(records.GET(), 403)
    await status(download(key), 403)
  }
  account = owner
  await ok(settings({ action: 'add', email: email.toUpperCase() }))
  assert.deepEqual(await ok(settings()), { readers: [email], publicRead: false })
  account = email
  assert.equal((await ok(records.GET())).find((item) => item.id === id).notes, '')
  await status(download(key), 200)
  await status(save(piece), 403)
  await status(save(piece, true), 403)
  await status(upload(id), 403)
  await status(settings(), 403)
  await status(settings({ action: 'visibility', publicRead: true }), 403)
  account = owner
  await ok(settings({ action: 'remove', email }))
  account = email
  await status(records.GET(), 403)
  await status(download(key), 403)
  account = owner
  await ok(settings({ action: 'visibility', publicRead: true }))
  env.VERCEL_ENV = 'preview'
  await status(records.GET(), 403)
  await status(download(key), 403)
  await status(settings(), 403)
  await status(save(piece), 403)
})
