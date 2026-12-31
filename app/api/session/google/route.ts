import { cookies } from 'next/headers'
import { libraryAccess } from '@/app/access'
import { login } from '@/app/session'

export const dynamic = 'force-dynamic'

// Google's redirect mode posts directly to this endpoint. Keep credentials out
// of URLs and only return to fixed paths in this app.
function back(success: boolean) {
  return new Response(null, {
    status: 303,
    headers: {
      Location: success ? '/' : '/?signin=retry',
      'Cache-Control': 'private, no-store',
      'Referrer-Policy': 'no-referrer',
    },
  })
}

export async function POST(req: Request) {
  if (
    !(await libraryAccess()) ||
    req.headers.get('content-type')?.split(';')[0].trim() !== 'application/x-www-form-urlencoded' ||
    Number(req.headers.get('content-length')) > 16384
  )
    return back(false)
  const csrf = (await cookies()).get('g_csrf_token')?.value
  if (!csrf) return back(false)
  const body = await req.formData().catch(() => null)
  if (!body || body.get('g_csrf_token') !== csrf) return back(false)
  const credential = body.get('credential')
  if (typeof credential !== 'string' || !credential || credential.length > 12288) return back(false)
  // Verify Google's signature, the browser-specific nonce and the email exactly
  // as in popup mode. The Google CSRF cookie alone never grants a session.
  return back(await login(credential))
}
