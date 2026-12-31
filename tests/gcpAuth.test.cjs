'use strict'
const { test } = require('node:test')
const assert = require('node:assert/strict')
const { readFileSync } = require('node:fs')
const ts = require('typescript')

// The helper is loaded in isolation so even a local build with real environment
// variables can never use them or contact either token service during a test.
const source = readFileSync(require.resolve('../app/gcpAuth.ts'), 'utf8')
const { outputText } = ts.transpileModule(source, {
  compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
})
const provider =
  'projects/123456789012/locations/global/workloadIdentityPools/valve/providers/vercel'
const account = 'reader@valve-test.iam.gserviceaccount.com'
const storage = 'https://www.googleapis.com/auth/devstorage.read_write'

function setup() {
  const env = { VERCEL_ENV: 'production', VALVE_GCP_PROVIDER: provider }
  const state = { now: Date.now(), fetches: [], issuances: [], failure: '' }
  const deps = {
    'server-only': {},
    '@vercel/oidc': {
      async getVercelOidcToken(opts) {
        state.issuances.push(opts)
        if (state.failure === 'vercel') throw Error('sensitive issuer diagnostics')
        return 'fixture.oidc.token'
      },
    },
  }
  const fetch = async (url, init) => {
    state.fetches.push({ url, ...init })
    if (state.failure === 'transport') throw Error('sensitive network diagnostics')
    if (state.failure === 'http')
      return new Response('sensitive service diagnostics', { status: 403 })
    if (state.failure === 'body') return new Response('sensitive invalid response')
    if (url === 'https://sts.googleapis.com/v1/token')
      return Response.json({
        access_token: 'federated-' + state.fetches.length,
        expires_in: state.failure === 'expired' ? -100 : 3600,
      })
    if (
      url ===
      'https://iamcredentials.googleapis.com/v1/projects/-/serviceAccounts/' +
        account +
        ':generateAccessToken'
    )
      return Response.json({
        accessToken: 'impersonated-' + state.fetches.length,
        expireTime: new Date(state.now + 600_000).toISOString(),
      })
    throw Error('Unexpected endpoint')
  }
  class FakeDate extends Date {
    static now() {
      return state.now
    }
  }
  const exports = {}
  new Function('exports', 'require', 'process', 'fetch', 'Date', outputText)(
    exports,
    (name) => {
      assert.ok(Object.hasOwn(deps, name))
      return deps[name]
    },
    { env },
    fetch,
    FakeDate,
  )
  return { env, state, token: exports.googleAccessToken }
}

test('production storage uses a Google-targeted OIDC credential and coalesces refreshes', async () => {
  const { state, token } = setup()
  const burst = () => Promise.all(Array.from({ length: 20 }, () => token()))
  assert.deepEqual(await burst(), Array(20).fill('federated-1'))
  assert.equal(state.issuances.length, 1)
  assert.equal(state.issuances[0].audience, 'https://iam.googleapis.com/' + provider)
  const [request] = state.fetches
  assert.equal(request.method, 'POST')
  assert.equal(request.cache, 'no-store')
  assert.equal(request.redirect, 'error')
  assert.equal(request.headers, undefined)
  assert.deepEqual(Object.fromEntries(request.body), {
    grant_type: 'urn:ietf:params:oauth:grant-type:token-exchange',
    audience: '//iam.googleapis.com/' + provider,
    scope: storage,
    requested_token_type: 'urn:ietf:params:oauth:token-type:access_token',
    subject_token_type: 'urn:ietf:params:oauth:token-type:jwt',
    subject_token: 'fixture.oidc.token',
  })
  state.now += 2_000_000
  assert.equal(await token(), 'federated-1')
  state.now += 1_550_000
  assert.deepEqual(await burst(), Array(20).fill('federated-2'))
  assert.equal(state.issuances.length, 2)
  assert.equal(state.fetches.length, 2)
})

test('optional service account requests only storage scope and respects its own expiry', async () => {
  const { env, state, token } = setup()
  assert.equal(await token(), 'federated-1')
  env.VALVE_GCP_SERVICE_ACCOUNT = account
  assert.equal(await token(), 'impersonated-3')
  const [, exchange, service] = state.fetches
  assert.equal(exchange.body.get('scope'), 'https://www.googleapis.com/auth/iam')
  assert.equal(service.headers.Authorization, 'Bearer federated-2')
  assert.deepEqual(JSON.parse(service.body), { scope: [storage], lifetime: '3600s' })
  assert.equal(await token(), 'impersonated-3')
  state.now += 550_000
  assert.equal(await token(), 'impersonated-5')
})

test('wrong deployments and malformed Google settings cannot obtain a storage credential', async () => {
  for (const config of [
    { VERCEL_ENV: 'preview' },
    { VERCEL_ENV: undefined },
    { VALVE_GCP_PROVIDER: 'https://example.invalid' },
    { VALVE_GCP_SERVICE_ACCOUNT: 'invalid/path' },
  ]) {
    const { env, state, token } = setup()
    Object.assign(env, config)
    await assert.rejects(token, /not configured/)
    assert.equal(state.issuances.length, 0)
    assert.equal(state.fetches.length, 0)
  }
})

test('failed exchanges omit credential details and recover on the next request', async () => {
  for (const stage of ['vercel', 'transport', 'http', 'body', 'expired']) {
    const { state, token } = setup()
    state.failure = stage
    await assert.rejects(token, (error) => {
      assert.doesNotMatch(error.stack, /sensitive|fixture|federated-/)
      return true
    })
    state.failure = ''
    assert.match(await token(), /^federated-/)
    assert.equal(state.issuances.length, 2)
  }
})
