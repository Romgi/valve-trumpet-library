import { z } from 'zod'
import { libraryAccess } from '@/app/access'
import { validSheet, remove, failure, fetchLibrary, saveRecord } from '@/app/storage'
import { samples } from '@/app/music'

export const dynamic = 'force-dynamic'

const id = z.string().regex(/^[a-z0-9-]{1,60}$/)
const base = z.object({
  id,
  revision: z.number().int().nonnegative(),
  title: z.string().trim().min(1).max(220),
  added: z.number().int().nonnegative(),
})
const record = z.discriminatedUnion('kind', [
  base.extend({
    kind: z.literal('piece'),
    composer: z.string().trim().max(200),
    part: z.string().trim().max(120),
    notes: z.string().trim().max(8000),
    favorite: z.boolean(),
    bands: z.array(z.string().trim().min(1).max(120)).max(40),
    cover: z.number().int().min(0).max(99),
    customCover: z
      .object({ key: z.string().regex(validSheet), position: z.number().int().min(0).max(100) })
      .optional(),
    received: z.string().date().optional(),
    lastPlayed: z.string().date().optional(),
    pages: z.array(z.string().max(200)).min(1).max(500),
  }),
  base.extend({ kind: z.literal('set'), items: z.array(id).max(1000) }),
])

export async function GET() {
  const access = await libraryAccess()
  if (!access) return failure('Sign in to use Valve.', 401)
  return Response.json(await fetchLibrary(), {
    headers: { 'Cache-Control': 'private, no-store' },
  })
}

export async function POST(req: Request) {
  const access = await libraryAccess()
  if (!access) return failure('Sign in to use Valve.', 401)
  if (req.headers.get('X-Valve') !== 'library') return failure('Sign in again to save changes.', 403)
  const parsed = z.object({ item: record, del: z.boolean().optional() }).safeParse(
    await req.json().catch(() => null),
  )
  if (!parsed.success) return failure('Check your piece details and page count, then try again.')
  const { item, del } = parsed.data
  const practice = samples.find((p) => p.id === item.id)
  if (item.kind === 'piece' && item.customCover) {
    const key = item.customCover.key
    if (!key.startsWith(item.id + '/') || item.pages.includes(key))
      return failure('Invalid cover. Choose a different image.')
  }
  if (
    item.kind === 'piece' &&
    !item.pages.every(
      (page) =>
        (validSheet.test(page) && page.startsWith(item.id + '/')) || practice?.pages.includes(page),
    )
  )
    return failure('Invalid page. Add the page again.')
  const result = await saveRecord(item, !!del)
  if (!result) return failure('This changed on another device. Refresh the library and try again.', 409)
  const { previous, saved } = result
  if (previous?.kind === 'piece') {
    const next = new Set(del || item.kind !== 'piece' ? [] : [...item.pages, item.customCover?.key])
    const owned = previous.customCover ? [...previous.pages, previous.customCover.key] : previous.pages
    const removed = owned.filter((k) => validSheet.test(k) && !next.has(k))
    if (removed.length) await remove(removed).catch(() => console.error('Page cleanup failed'))
  }
  return Response.json(saved)
}
