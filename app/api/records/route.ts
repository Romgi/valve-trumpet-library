import { writesPaused } from '@/app/objects'
import { z } from 'zod'
import { administrator, audience, visibleLibrary } from '@/app/access'
import { validSheet, remove, failure, fetchLibrary, saveRecord } from '@/app/storage'
import { fileKeys, partsOf, sample, samples, type Piece, type Resource } from '@/app/music'
import { partKey } from '@/app/parts'
import { validAudio } from '@/app/audioFiles'

export const dynamic = 'force-dynamic'

const id = z.string().regex(/^[a-z0-9-]{1,60}$/)
const part = z.string().trim().max(120)
const pages = z.array(z.string().max(200)).min(1).max(500)
const base = z.object({
  id,
  revision: z.number().int().nonnegative(),
  title: z.string().trim().min(1).max(220),
  added: z.number().int().nonnegative(),
})
const pagedRecord = base.extend({
  pages,
  notes: z.string().trim().max(8000),
  favorite: z.boolean(),
  cover: z.number().int().min(0).max(99),
  customCover: z
    .object({ key: z.string().regex(validSheet), position: z.number().int().min(0).max(100) })
    .optional(),
})
const record = z.discriminatedUnion('kind', [
  pagedRecord.extend({
    kind: z.literal('piece'),
    composer: z.string().trim().max(200),
    part,
    partId: id.optional(),
    additionalParts: z.array(z.object({ id, part, pages })).max(99).optional(),
    assignedPartId: id.optional(),
    bands: z.array(z.string().trim().min(1).max(120)).max(40),
    received: z.string().date().optional(),
    lastPlayed: z.string().date().optional(),
    recordings: z
      .array(
        z.object({
          key: z.string().max(150).regex(validAudio),
          name: z.string().trim().min(1).max(160),
          private: z.boolean().optional(),
        }),
      )
      .max(50)
      .optional(),
  }),
  pagedRecord.extend({
    kind: z.literal('resource'),
    author: z.string().trim().max(200),
    category: z.string().trim().min(1).max(60),
  }),
  base.extend({ kind: z.literal('set'), items: z.array(id).max(1000) }),
])

function validateParts(piece: Piece) {
  const parts = partsOf(piece)
  const ids = new Set(parts.map((p) => p.id))
  if (ids.size !== parts.length) return 'Each part needs a unique ID.'
  if (piece.assignedPartId && !ids.has(piece.assignedPartId))
    return 'Choose one of the listed parts as your part.'
  if (parts.length > 1) {
    const names = new Set(parts.map((p) => partKey(p.part)))
    if (names.has('') || names.size !== parts.length) return 'Give each part a distinct name.'
  }
}

function validateFiles(item: Piece | Resource) {
  if (item.kind === 'resource' && sample(item.id)) return 'Invalid resource ID.'
  const prefix = item.id + '/'
  if (item.kind === 'piece' && item.recordings?.length) {
    const keys = new Set<string>()
    for (const { key } of item.recordings) {
      if (!key.startsWith('audio/' + prefix)) return 'Attach the recording to this piece first.'
      if (keys.has(key)) return 'Each recording can only be attached once.'
      keys.add(key)
    }
  }
  const cover = item.customCover?.key
  if (cover && !cover.startsWith(prefix)) return 'Invalid cover. Choose a different image.'
  const practice = samples.find((p) => p.id === item.id)
  for (const { pages } of item.kind === 'piece' ? partsOf(item) : [item]) {
    for (const page of pages) {
      if (page === cover) return 'The cover must be separate from the pages.'
      if (validSheet.test(page) && page.startsWith(prefix)) continue
      if (!practice?.pages.includes(page)) return 'Invalid page. Add the page again.'
    }
  }
}

// Shared sheets can move between parts. Only discard images the entire piece has stopped using.
function ownedFiles(item: Piece | Resource) {
  return fileKeys(item).filter(
    (key) =>
      (key.startsWith(item.id + '/') && validSheet.test(key)) ||
      (key.startsWith('audio/' + item.id + '/') && validAudio.test(key)),
  )
}

export async function GET(req?: Request) {
  const { user, allowed } = await audience()
  if (!allowed) return failure('Sign in with an approved Google account to view this library.', 403)
  const expected = req?.headers.get('X-Valve-Role')
  if (expected && expected !== user.role) return failure('Reload to update your access.', 403)
  return Response.json(visibleLibrary(await fetchLibrary(), user), {
    headers: { 'Cache-Control': 'private, no-store' },
  })
}

export async function POST(req: Request) {
  if (!(await administrator(req)))
    return failure('Sign in as the administrator to save changes.', 403)
  if (await writesPaused())
    return failure('Storage is moving. Keep this tab open and retry in a few minutes.', 503)
  const parsed = z
    .object({ item: record, del: z.boolean().optional() })
    .safeParse(await req.json().catch(() => null))
  if (!parsed.success) return failure('Check the details and page count, then try again.')
  const { item, del } = parsed.data
  if (item.kind === 'piece') {
    const error = validateParts(item)
    if (error) return failure(error)
  }
  if (item.kind !== 'set') {
    const error = validateFiles(item)
    if (error) return failure(error)
  }
  const result = await saveRecord(item, !!del)
  if ('issue' in result) {
    const name = item.kind === 'set' ? 'setlist' : item.kind
    switch (result.issue) {
      case 'missing-audio':
        return failure(
          'A recording is missing or could not be read. Remove it and attach the file again.',
        )
      case 'busy':
        return failure('The library is busy. Wait a moment and try again without refreshing.', 503)
      case 'removed':
        return failure('This ' + name + ' has already been removed from the library.', 409)
      case 'kind':
        return failure('A different type of item already uses this ID.', 409)
      case 'incompatible':
        return failure(
          'This version of Valve can’t edit all the saved parts or recordings. Open the latest version of Valve.',
          409,
        )
      case 'changed':
        return Response.json(
          {
            error:
              'A newer version of this ' + name + ' is saved. Reopen it to review the changes.',
            current: result.current,
          },
          { status: 409, headers: { 'Cache-Control': 'private, no-store' } },
        )
    }
  }
  const { previous, saved } = result
  if (previous && previous.kind !== 'set') {
    const next = new Set(del || saved.kind === 'set' ? [] : ownedFiles(saved))
    const removed = ownedFiles(previous).filter((key) => !next.has(key))
    if (removed.length) await remove(removed).catch(() => console.error('File cleanup failed'))
  }
  return Response.json(saved)
}
