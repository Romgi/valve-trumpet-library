import 'server-only'
import { getVercelOidcToken } from '@vercel/oidc'

const storage = 'https://www.googleapis.com/auth/devstorage.read_write'
const iam = 'https://www.googleapis.com/auth/iam'
const providerPath =
  /^projects\/\d+\/locations\/global\/workloadIdentityPools\/[a-z0-9-]+\/providers\/[a-z0-9-]+$/
const serviceAccount = /^[a-z0-9-]+@[a-z0-9-]+\.iam\.gserviceaccount\.com$/
const earlyRefresh = 90_000

type Credential = { token: string; expires: number }
let cache: { identity: string; value: Promise<Credential> } | undefined

// Only contact fixed Google endpoints. Prevent cache persistence and keep raw
// response bodies and upstream exceptions (which can contain tokens) private.
async function post(stage: string, endpoint: string, init: RequestInit) {
  const res = await fetch(endpoint, {
    ...init,
    method: 'POST',
    cache: 'no-store',
    redirect: 'error',
    signal: AbortSignal.timeout(15_000),
  }).catch(() => null)
  if (!res?.ok) throw new Error(stage + ' failed' + (res ? ' (HTTP ' + res.status + ')' : ''))
  return res.json().catch(() => null)
}

function credential(token: unknown, expires: number): Credential {
  if (typeof token !== 'string' || !token || !Number.isFinite(expires) || expires <= Date.now())
    throw new Error('Invalid Google credential response')
  return { token, expires }
}

async function exchange(provider: string, account: string) {
  const audience = '//iam.googleapis.com/' + provider
  const jwt = await getVercelOidcToken({
    audience: 'https:' + audience,
    signal: AbortSignal.timeout(15_000),
  }).catch(() => null)
  if (!jwt) throw new Error('Vercel workload identity unavailable')

  const start = Date.now()
  const result = await post('Google identity exchange', 'https://sts.googleapis.com/v1/token', {
    body: new URLSearchParams({
      grant_type: 'urn:ietf:params:oauth:grant-type:token-exchange',
      audience,
      scope: account ? iam : storage,
      requested_token_type: 'urn:ietf:params:oauth:token-type:access_token',
      subject_token_type: 'urn:ietf:params:oauth:token-type:jwt',
      subject_token: jwt,
    }),
  })
  const federated = credential(result?.access_token, start + result?.expires_in * 1000)
  if (!account) return federated

  const target = 'https://iamcredentials.googleapis.com/v1/projects/-/serviceAccounts/'
  const resultSA = await post(
    'Google service account exchange',
    target + account + ':generateAccessToken',
    {
      headers: { Authorization: 'Bearer ' + federated.token, 'Content-Type': 'application/json' },
      body: JSON.stringify({ scope: [storage], lifetime: '3600s' }),
    },
  )
  return credential(resultSA?.accessToken, Date.parse(resultSA?.expireTime))
}

export async function googleAccessToken(): Promise<string> {
  const provider = process.env.VALVE_GCP_PROVIDER?.trim() ?? ''
  const account = process.env.VALVE_GCP_SERVICE_ACCOUNT?.trim() ?? ''
  if (
    process.env.VERCEL_ENV !== 'production' ||
    !providerPath.test(provider) ||
    (account && !serviceAccount.test(account))
  )
    throw new Error('Google Cloud storage identity is not configured for this deployment')

  // Share a single exchange across simultaneous sheet requests in this worker.
  // Never cache the Vercel OIDC JWT or a failed exchange.
  const identity = provider + ':' + account
  const prior = cache
  if (prior?.identity === identity) {
    const saved = await prior.value
    if (saved.expires > Date.now() + earlyRefresh) return saved.token
    if (cache === prior) cache = undefined
  }
  if (cache?.identity !== identity) cache = { identity, value: exchange(provider, account) }
  const pending = cache
  try {
    return (await pending.value).token
  } catch (error) {
    if (cache === pending) cache = undefined
    throw error
  }
}
