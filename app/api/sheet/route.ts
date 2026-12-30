import { get, put } from '@vercel/blob'
import { libraryAccess } from '@/app/access'
import { validSheet, folder, failure } from '@/app/storage'

export const dynamic = 'force-dynamic'
const maxBytes = 4 * 1024 * 1024

export async function GET(req: Request) {
  const access = await libraryAccess()
  if (!access) return failure('Sign in to use Valve.', 401)
  const key = new URL(req.url).searchParams.get('key') || ''
  if (!validSheet.test(key)) return failure('Invalid page.')
  const file = await get(folder + key, { access: 'private' })
  if (file?.statusCode !== 200) return failure('Missing page.', 404)
  return new Response(file.stream, {
    headers: {
      'Content-Type': 'image/jpeg',
      'Cache-Control': 'private, max-age=86400, immutable',
      'X-Content-Type-Options': 'nosniff',
    },
  })
}

export async function POST(req: Request) {
  const access = await libraryAccess()
  if (!access) return failure('Sign in to use Valve.', 401)
  if (req.headers.get('X-Valve') !== 'library') return failure('Sign in again to upload pages.', 403)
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
