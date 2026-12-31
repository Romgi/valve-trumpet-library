import { sameOrigin } from '@/app/origin'
import { libraryAccess } from '@/app/access'
import { beginLogin, login, logout } from '@/app/session'

export const dynamic = 'force-dynamic'

function reply(body: object, status = 200) {
  return Response.json(body, { status, headers: { 'Cache-Control': 'private, no-store' } })
}

async function permitted(req: Request) {
  return (await libraryAccess()) && sameOrigin(req)
}

const denied = () => reply({ error: 'Open Valve in this browser to sign in or out.' }, 403)

export async function GET(req: Request) {
  if (!(await permitted(req))) return denied()
  const challenge = await beginLogin()
  if (!challenge) return reply({ error: 'Google sign-in is not configured yet.' }, 503)
  return reply(challenge)
}

export async function POST(req: Request) {
  if (!(await permitted(req))) return denied()
  if (
    req.headers.get('Content-Type')?.split(';')[0].trim() !== 'application/json' ||
    Number(req.headers.get('Content-Length')) > 16_384
  )
    return reply({ error: 'Invalid sign-in request.' }, 400)
  const body = await req.json().catch(() => null)
  if (typeof body?.credential !== 'string' || !body.credential || body.credential.length > 12_288)
    return reply({ error: 'Select your Google account and try again.' }, 400)
  if (!(await login(body.credential)))
    return reply(
      {
        error: 'Couldn’t verify this sign-in. Try again with a Gmail or Google Workspace account.',
      },
      401,
    )
  return reply({ ok: true })
}

export async function DELETE(req: Request) {
  if (!(await permitted(req))) return denied()
  await logout()
  return reply({ ok: true })
}
