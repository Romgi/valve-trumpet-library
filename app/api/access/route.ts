import { writesPaused } from '@/app/objects'
import { accessChange, administrator, readAccess, updateAccess } from '@/app/access'
import { normalizeEmail } from '@/app/session'
import { failure } from '@/app/storage'

export const dynamic = 'force-dynamic'
const denied = () => failure('Only the library administrator can manage access.', 403)
const reply = (settings: object) =>
  Response.json(settings, { headers: { 'Cache-Control': 'private, no-store' } })
const issue = () => failure('Couldn’t reach your sharing settings. Please try again.', 503)

export async function GET(req: Request) {
  if (!(await administrator(req))) return denied()
  try {
    return reply((await readAccess()).settings)
  } catch {
    return issue()
  }
}

export async function POST(req: Request) {
  if (!(await administrator(req))) return denied()
  if (await writesPaused())
    return failure('Storage is moving. Keep this tab open and retry in a few minutes.', 503)
  if (Number(req.headers.get('content-length')) > 2048) return failure('Invalid request.')
  const change = accessChange.safeParse(await req.json().catch(() => null))
  if (!change.success)
    return failure('Choose a visibility setting or enter a valid Google email address.')
  if (
    change.data.action !== 'visibility' &&
    change.data.email === normalizeEmail(process.env.VALVE_ADMIN_EMAIL || '')
  )
    return failure('The administrator always has access.')
  try {
    return reply(await updateAccess(change.data))
  } catch {
    return issue()
  }
}
