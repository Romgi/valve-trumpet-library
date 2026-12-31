import 'server-only'
import { createHash, randomBytes } from 'node:crypto'
import { cookies } from 'next/headers'
import { createRemoteJWKSet, jwtVerify, SignJWT } from 'jose'

export type Identity = { email: string; sub: string }
export const normalizeEmail = (email: string) => email.trim().toLowerCase()

const googleKeys = createRemoteJWKSet(new URL('https://www.googleapis.com/oauth2/v3/certs'))
const challengeName = '__Host-valve-challenge'
const sessionName = '__Host-valve-session'
const issuer = 'valve-library'
const challengeLifetime = 10 * 60
const sessionLifetime = 7 * 24 * 60 * 60
const cookieOptions = { secure: true, httpOnly: true, sameSite: 'lax', path: '/' } as const

function config() {
  const clientId = process.env.GOOGLE_CLIENT_ID?.trim()
  const secret = process.env.VALVE_SESSION_SECRET
  if (!clientId || !secret || !/^[A-Za-z0-9_-]{43,}$/.test(secret)) return null
  return { clientId, key: Buffer.from(secret, 'base64url') }
}

// Only the digest is passed to Google. The proof stays in this browser's HttpOnly cookie.
const digest = (proof: string) => createHash('sha256').update(proof).digest('base64url')

export async function beginLogin() {
  const settings = config()
  if (!settings) return null
  const proof = randomBytes(32).toString('base64url')
  const jar = await cookies()
  // Only the short-lived challenge travels on Google's cross-site form POST.
  // The actual signed session stays SameSite=Lax.
  jar.set(challengeName, proof, { ...cookieOptions, sameSite: 'none', maxAge: challengeLifetime })
  return { clientId: settings.clientId, nonce: digest(proof) }
}

export async function login(credential: string) {
  const settings = config()
  const jar = await cookies()
  const proof = jar.get(challengeName)?.value
  if (!settings || !proof) return false
  jar.set(challengeName, '', { ...cookieOptions, maxAge: 0 })

  const verified = await jwtVerify(credential, googleKeys, {
    algorithms: ['RS256'],
    issuer: ['https://accounts.google.com', 'accounts.google.com'],
    audience: settings.clientId,
    requiredClaims: ['sub', 'email', 'email_verified', 'exp', 'nonce'],
    maxTokenAge: challengeLifetime,
    clockTolerance: 10,
  }).catch(() => null)
  if (!verified) return false
  const { aud, azp, sub, email, email_verified, hd, nonce } = verified.payload
  if (
    aud !== settings.clientId ||
    (azp !== undefined && azp !== settings.clientId) ||
    nonce !== digest(proof) ||
    typeof sub !== 'string' ||
    !sub ||
    sub.length > 255 ||
    typeof email !== 'string' ||
    email_verified !== true
  )
    return false

  // For third-party mailboxes Google may only have verified ownership at registration.
  const address = normalizeEmail(email)
  if (!address.endsWith('@gmail.com') && !(typeof hd === 'string' && hd.trim())) return false

  // Never cache roles or the Google credential. Permissions are resolved for each request.
  const session = await new SignJWT({ email: address })
    .setProtectedHeader({ alg: 'HS256', typ: 'JWT' })
    .setIssuer(issuer)
    .setAudience(settings.clientId)
    .setSubject(sub)
    .setIssuedAt()
    .setExpirationTime(Math.floor(Date.now() / 1000) + sessionLifetime)
    .sign(settings.key)
  jar.set(sessionName, session, { ...cookieOptions, maxAge: sessionLifetime })
  return true
}

export async function currentIdentity(): Promise<Identity | null> {
  const settings = config()
  if (!settings) return null
  const session = (await cookies()).get(sessionName)?.value
  if (!session) return null
  const verified = await jwtVerify(session, settings.key, {
    algorithms: ['HS256'],
    issuer,
    audience: settings.clientId,
    requiredClaims: ['sub', 'exp', 'email'],
    maxTokenAge: sessionLifetime,
  }).catch(() => null)
  if (!verified) return null
  const { email, sub } = verified.payload
  if (typeof email !== 'string' || !sub || typeof sub !== 'string') return null
  return { email: normalizeEmail(email), sub }
}

export async function logout() {
  const jar = await cookies()
  for (const name of [sessionName, challengeName]) {
    jar.set(name, '', { ...cookieOptions, maxAge: 0 })
  }
}
