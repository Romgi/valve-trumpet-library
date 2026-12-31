import 'server-only'
import { sameOrigin } from './origin'
import { BlobPreconditionFailedError, get, put } from '@vercel/blob'
import { z } from 'zod'
import { currentIdentity, normalizeEmail } from './session'
import { type RecordItem } from './music'
import type { Viewer } from './permissions'

export async function libraryAccess() {
  return (
    process.env.VALVE_PRIVATE_PROJECT === 'enabled' &&
    (!process.env.VERCEL_ENV || process.env.VERCEL_ENV === 'production')
  )
}

// Keep sharing preferences outside the music catalog and out of public responses.
const settingsKey = 'permissions/readers.json'
const address = z.string().trim().max(254).email().transform(normalizeEmail)
const preferences = z.object({ publicRead: z.boolean(), readers: z.array(address) })
export const accessChange = z.discriminatedUnion('action', [
  z.object({ action: z.literal('visibility'), publicRead: z.boolean() }),
  z.object({ action: z.enum(['add', 'remove']), email: address }),
])
type Settings = z.infer<typeof preferences>

export async function readAccess(): Promise<{ settings: Settings; etag?: string }> {
  const file = await get(settingsKey, {
    access: 'private',
    useCache: false,
    headers: { 'accept-encoding': 'identity' },
  })
  if (!file)
    return { settings: { publicRead: process.env.VALVE_PUBLIC_READ === 'enabled', readers: [] } }
  if (file.statusCode !== 200 || !file.blob.etag) throw Error('Sharing preferences unavailable')
  return {
    settings: preferences.parse(await new Response(file.stream).json()),
    etag: file.blob.etag,
  }
}

export async function updateAccess(change: z.infer<typeof accessChange>) {
  for (let attempt = 0; attempt < 4; attempt++) {
    const { settings, etag } = await readAccess()
    if (change.action === 'visibility') settings.publicRead = change.publicRead
    else {
      const readers = new Set(settings.readers)
      if (change.action === 'add') readers.add(change.email)
      else readers.delete(change.email)
      settings.readers = [...readers].sort()
    }
    try {
      await put(settingsKey, JSON.stringify(settings), {
        access: 'private',
        addRandomSuffix: false,
        contentType: 'application/json',
        ...(etag ? { ifMatch: etag } : { allowOverwrite: false }),
      })
      return settings
    } catch (error) {
      if (error instanceof BlobPreconditionFailedError) continue
      if (!etag && (await readAccess()).etag) continue
      throw error
    }
  }
  throw Error('Please retry the sharing change.')
}

async function signedAccount(): Promise<Viewer> {
  const identity = await currentIdentity()
  if (!identity) return { role: 'viewer' }
  const admin = normalizeEmail(process.env.VALVE_ADMIN_EMAIL || '')
  const email = identity.email
  return { email, role: admin && email === admin ? 'admin' : 'viewer' }
}

// Permissions are checked on every request. The session itself grants no write access.
export async function administrator(req: Request) {
  if (!(await libraryAccess()) || (req.method !== 'GET' && !sameOrigin(req))) return false
  return (await signedAccount()).role === 'admin'
}

export async function audience(): Promise<{ user: Viewer; allowed: boolean }> {
  if (!(await libraryAccess())) return { user: { role: 'viewer' }, allowed: false }
  const user = await signedAccount()
  if (user.role === 'admin') return { user, allowed: true }
  const { settings } = await readAccess()
  if (user.email && settings.readers.includes(user.email)) user.role = 'reader'
  return { user, allowed: settings.publicRead || user.role === 'reader' }
}

// Build the reader projection explicitly so future private fields cannot leak to
// React Server Components or the JSON API. Preserve ordering without timestamps.
export function visibleLibrary(items: RecordItem[], user: Viewer): RecordItem[] {
  if (user.role === 'admin') return items
  const order = new Map([...items].sort((a, b) => a.added - b.added).map((v, i) => [v.id, i + 1]))
  return items.map((item) => {
    const base = { id: item.id, title: item.title, added: order.get(item.id)!, revision: 0 }
    if (item.kind === 'set') return { ...base, kind: 'set', items: item.items }
    const pages = {
      ...base,
      pages: item.pages,
      cover: item.cover,
      customCover: item.customCover,
      notes: '',
      favorite: false,
    }
    if (item.kind === 'resource')
      return { ...pages, kind: 'resource', author: item.author, category: item.category }
    const shared = item.recordings?.filter((track) => track.private === false)
    return {
      ...pages,
      kind: 'piece',
      composer: item.composer,
      bands: item.bands,
      part: item.part,
      partId: item.partId,
      additionalParts: item.additionalParts?.map(({ id, part, pages }) => ({ id, part, pages })),
      ...(shared?.length ? { recordings: shared.map(({ name, key }) => ({ name, key })) } : {}),
    }
  })
}
