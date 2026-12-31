'use strict'
const { test } = require('node:test')
const assert = require('node:assert/strict')
const { readFileSync } = require('node:fs')
const { randomBytes } = require('node:crypto')
const ts = require('typescript')
const jose = require('jose')

const origin = 'https://valve.invalid'
const sessionCookie = '__Host-valve-session'
const proofCookie = '__Host-valve-challenge'
const clientId = 'local-test.apps.googleusercontent.com'
const testKey = () => randomBytes(48).toString('base64url')

function setup(t) {
  const jar = new Map()
  const env = { GOOGLE_CLIENT_ID: clientId, VALVE_SESSION_SECRET: testKey() }
  const cookies = async () => ({
    get: (name) => jar.get(name),
    set(name, value, options) {
      assert.equal(options.httpOnly, true)
      assert.equal(options.secure, true)
      if (options.maxAge) assert.equal(options.sameSite, name === proofCookie ? 'none' : 'lax')
      assert.equal(options.path, '/')
      assert.equal(options.domain, undefined)
      if (!options.maxAge) jar.delete(name)
      else jar.set(name, { value, ...options })
    },
  })
  const dependencies = new Map([
    ['next/headers', { cookies }],
    ['node:crypto', require('node:crypto')],
    ['server-only', {}],
    ['jose', jose],
    ['@/app/access', { libraryAccess: async () => true }],
  ])
  function load(path) {
    const source = readFileSync(require.resolve(path), 'utf8')
    const code = ts.transpileModule(source, {
      compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
    }).outputText
    const exports = {}
    function resolve(name) {
      assert.ok(dependencies.has(name), name)
      return dependencies.get(name)
    }
    new Function('exports', 'require', 'process', code)(exports, resolve, { env })
    return exports
  }
  dependencies.set('@/app/origin', load('../app/origin.ts'))
  const session = load('../app/session.ts')
  dependencies.set('@/app/session', session)
  const routes = load('../app/api/session/route.ts')
  async function send(method, credential, headers = {}) {
    const request = new Request(origin + '/api/session', {
      method,
      headers: {
        'X-Valve': 'library',
        'Content-Type': 'application/json',
        ...(method === 'GET' ? {} : { Origin: origin }),
        ...headers,
      },
      body: method === 'POST' ? JSON.stringify({ credential }) : undefined,
    })
    const response = await routes[method](request)
    assert.match(response.headers.get('Cache-Control'), /no-store/)
    return response
  }

  // Emulate Google's signing service locally. No network, production keys or real users.
  let keys = []
  t.mock.method(globalThis, 'fetch', async (url) => {
    assert.equal(url, 'https://www.googleapis.com/oauth2/v3/certs')
    return Response.json({ keys })
  })
  async function signer(trusted = true) {
    const { publicKey, privateKey } = await jose.generateKeyPair('RS256')
    if (trusted) keys = [{ ...(await jose.exportJWK(publicKey)), kid: 'local', alg: 'RS256' }]
    return async (override = {}) => {
      const start = await send('GET')
      assert.equal(start.status, 200)
      const challenge = await start.json()
      assert.equal(challenge.clientId, clientId)
      assert.ok(challenge.nonce)
      assert.notEqual(challenge.nonce, jar.get(proofCookie).value)
      const now = Math.floor(Date.now() / 1000)
      return new jose.SignJWT({
        sub: '12345678',
        aud: clientId,
        iss: 'https://accounts.google.com',
        nonce: challenge.nonce,
        email: 'Test.Account@gmail.com',
        email_verified: true,
        iat: now,
        exp: now + 3600,
        ...override,
      })
        .setProtectedHeader({ alg: 'RS256', kid: 'local' })
        .sign(privateKey)
    }
  }
  return { send, jar, env, session, signer, load }
}

test('Google form redirects require both CSRF tokens and a fresh browser-bound credential', async (t) => {
  const { load, jar, session, signer } = setup(t)
  const google = load('../app/api/session/google/route.ts')
  const token = await signer()
  const csrf = testKey()
  async function redirect(fields, cookie, expected = '/?signin=retry') {
    if (cookie === undefined) jar.delete('g_csrf_token')
    else jar.set('g_csrf_token', { value: cookie })
    const response = await google.POST(
      new Request(origin + '/api/session/google', {
        method: 'POST',
        headers: { Origin: 'https://accounts.google.com', 'Sec-Fetch-Site': 'cross-site' },
        body: new URLSearchParams(fields),
      }),
    )
    assert.equal(response.status, 303)
    assert.equal(response.headers.get('Location'), expected)
    assert.match(response.headers.get('Cache-Control'), /private/)
    assert.match(response.headers.get('Cache-Control'), /no-store/)
  }
  await redirect({ credential: await token(), g_csrf_token: csrf }, undefined)
  await redirect({ credential: await token() }, csrf)
  await redirect({ credential: await token(), g_csrf_token: '' }, '')
  await redirect({ credential: await token(), g_csrf_token: csrf }, 'different')
  await redirect({ g_csrf_token: csrf }, csrf)
  await redirect({ credential: await token({ nonce: 'wrong' }), g_csrf_token: csrf }, csrf)
  assert.equal(await session.currentIdentity(), null)
  const fields = { credential: await token(), g_csrf_token: csrf }
  await redirect(fields, csrf, '/')
  assert.deepEqual(await session.currentIdentity(), {
    email: 'test.account@gmail.com',
    sub: '12345678',
  })
  assert.equal(jar.has(proofCookie), false)
  jar.delete(sessionCookie)
  await redirect(fields, csrf)
  assert.equal(await session.currentIdentity(), null)
})

test('Google credentials create a signed seven-day identity without caching permissions', async (t) => {
  const { session, send, jar, env, signer } = setup(t)
  assert.equal(await session.currentIdentity(), null)
  const token = await signer()
  const credential = await token()
  const login = await send('POST', credential)
  assert.equal(login.status, 200)
  assert.deepEqual(await login.json(), { ok: true })
  assert.equal(jar.has(proofCookie), false)
  assert.equal((await send('POST', credential)).status, 401)
  assert.deepEqual(await session.currentIdentity(), {
    email: 'test.account@gmail.com',
    sub: '12345678',
  })
  const cookie = jar.get(sessionCookie)
  assert.equal(cookie.maxAge, 604800)
  assert.notEqual(cookie.value, credential)
  assert.equal(jose.decodeJwt(cookie.value).role, undefined)
  const secret = env.VALVE_SESSION_SECRET
  env.VALVE_SESSION_SECRET = testKey()
  assert.equal(await session.currentIdentity(), null)
  env.VALVE_SESSION_SECRET = secret
  const now = Math.floor(Date.now() / 1000)
  cookie.value = await new jose.SignJWT({
    email: 'test.account@gmail.com',
    sub: '12345678',
    iss: 'valve-library',
    aud: clientId,
    iat: now - 610000,
    exp: now - 1,
  })
    .setProtectedHeader({ alg: 'HS256' })
    .sign(Buffer.from(secret, 'base64url'))
  assert.equal(await session.currentIdentity(), null)
  const workspace = await token({
    email: 'Admin@school.example',
    hd: 'school.example',
    iss: 'accounts.google.com',
  })
  assert.equal((await send('POST', workspace)).status, 200)
  assert.equal((await session.currentIdentity()).email, 'admin@school.example')
  assert.equal((await send('DELETE')).status, 200)
  assert.equal(jar.size, 0)
  assert.equal(await session.currentIdentity(), null)
})

test('a foreign, stale, unsigned, mismatched or unverified identity cannot log in', async (t) => {
  const { session, send, jar, signer } = setup(t)
  const token = await signer()
  const now = Math.floor(Date.now() / 1000)
  for (const changes of [
    { aud: 'another-client' },
    { azp: 'another-client' },
    { iss: 'https://wrong.invalid' },
    { exp: now - 500 },
    { exp: undefined },
    { iat: now + 100 },
    { iat: now - 700 },
    { sub: '' },
    { nonce: 'wrong' },
    { email_verified: false },
    { email_verified: 'true' },
    { email: 'third-party@example.com' },
    { email: 'third-party@example.com', hd: '' },
  ]) {
    assert.equal((await send('POST', await token(changes))).status, 401, JSON.stringify(changes))
    assert.equal(jar.has(proofCookie), false)
  }
  const revoked = await token()
  await send('GET')
  assert.equal((await send('POST', revoked)).status, 401)
  const forged = await (await signer(false))()
  assert.equal((await send('POST', forged)).status, 401)
  await send('GET')
  assert.equal((await send('POST', 'invalid')).status, 401)
  assert.equal(await session.currentIdentity(), null)
  assert.equal(jar.has(sessionCookie), false)
})

test('session mutations enforce the same origin and configuration', async (t) => {
  const { session, send, env, jar } = setup(t)
  for (const method of ['GET', 'POST', 'DELETE']) {
    for (const headers of [
      { Origin: 'https://untrusted.invalid' },
      { 'Sec-Fetch-Site': 'cross-site' },
      { 'X-Valve': '' },
    ])
      assert.equal((await send(method, 'example', headers)).status, 403)
  }
  assert.equal((await send('POST', 'example', { 'Content-Type': 'text/plain' })).status, 400)
  assert.equal((await send('POST', 'a'.repeat(13000))).status, 400)
  assert.equal((await send('POST', 'example', { Host: 'other.invalid' })).status, 403)
  assert.equal(
    (await send('POST', 'example', { Host: 'real.invalid', Origin: 'https://real.invalid' }))
      .status,
    401,
  )
  delete env.VALVE_SESSION_SECRET
  assert.equal((await send('GET')).status, 503)
  assert.equal(await session.currentIdentity(), null)
  assert.equal(jar.size, 0)
})
