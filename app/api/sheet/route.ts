import { writesPaused } from '@/app/objects'
import { get, put } from '@/app/objects'
import { administrator, audience } from '@/app/access'
import { validSheet, folder, failure, fetchLibrary } from '@/app/storage'
import { fileKeys } from '@/app/music'

export const dynamic = 'force-dynamic'
const maxBytes = 4 * 1024 * 1024

export async function GET(req: Request) {
  const key = new URL(req.url).searchParams.get('key') || ''
  if (!validSheet.test(key)) return failure('Invalid page.')
  const { user, allowed } = await audience()
  if (!allowed) return failure('Sign in with an approved Google account.', 403)
  if (user.role !== 'admin') {
    // Uploaded drafts and files left by interrupted imports are never public.
    const item = (await fetchLibrary()).find((item) => item.id === key.split('/')[0])
    if (!item || item.kind === 'set' || !fileKeys(item).includes(key))
      return failure('Missing page.', 404)
  }
  const file = await get(folder + key, { access: 'private' })
  if (file?.statusCode !== 200) return failure('Missing page.', 404)
  return new Response(file.stream, {
    headers: {
      'Content-Type': 'image/jpeg',
      'Cache-Control': 'private, no-store',
      'Cross-Origin-Resource-Policy': 'same-origin',
      'X-Content-Type-Options': 'nosniff',
    },
  })
}

export async function POST(req: Request) {
  if (!(await administrator(req)))
    return failure('Sign in as the administrator to upload pages.', 403)
  if (await writesPaused()) return failure('Storage is moving. Keep this tab open and retry in a few minutes.', 503)
  const id = new URL(req.url).searchParams.get('piece') || ''
  const key = id + '/' + crypto.randomUUID() + '.jpg'
  if (!validSheet.test(key) || req.headers.get('Content-Type') !== 'image/jpeg')
    return failure('Unsupported image.')
  if (Number(req.headers.get('Content-Length')) > maxBytes)
    return failure('Page too large. Try a smaller photo.', 413)
  const bytes = Buffer.from(await req.arrayBuffer())
  if (bytes[0] !== 255 || bytes[1] !== 216 || bytes.length > maxBytes)
    return failure('Couldn’t read this page. Try a smaller photo.')
  await put(folder + key, bytes, {
    access: 'private',
    addRandomSuffix: false,
    allowOverwrite: false,
    contentType: 'image/jpeg',
  })
  return Response.json({ key })
}
