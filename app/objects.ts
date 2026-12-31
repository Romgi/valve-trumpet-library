import * as vercel from '@vercel/blob'

// Pin each deployment to one store. A Google outage must never reveal an old
// copy of a recording, roll back sharing settings or split writes across stores.
function mode() {
  const value =
    process.env.VALVE_STORAGE || (process.env.VERCEL_ENV === 'production' ? '' : 'vercel')
  if (value !== 'vercel' && value !== 'copying' && value !== 'google') {
    throw Error('Unknown storage configuration.')
  }
  return value
}
export async function usingGoogle() {
  return mode() === 'google'
}
export async function writesPaused() {
  return mode() === 'copying'
}

export const { BlobNotFoundError, BlobPreconditionFailedError } = vercel
type Options = {
  access: 'private'
  headers?: Record<string, string>
  useCache?: false
  abortSignal?: AbortSignal
}
export async function get(key: string, options: Options) {
  if (!(await usingGoogle())) return vercel.get(key, options)
  const object = await (await import('./gcs')).get(key, options)
  if (!object && (key === 'music/catalog.json' || key === 'permissions/readers.json'))
    throw Error('Library data unavailable.')
  return object
}
export async function head(key: string, options: { abortSignal?: AbortSignal } = {}) {
  if (!(await usingGoogle())) return vercel.head(key, options)
  const google = await import('./gcs')
  try {
    return await google.head(key, options)
  } catch (error) {
    if (error instanceof google.BlobNotFoundError) throw new BlobNotFoundError()
    throw error
  }
}
export async function put(
  key: string,
  body: string | Buffer,
  options: {
    access: 'private'
    contentType: string
    addRandomSuffix: false
    allowOverwrite?: false
    ifMatch?: string
  },
) {
  if (await writesPaused()) throw Error('Migration in progress.')
  if (!(await usingGoogle())) return vercel.put(key, body, options)
  const google = await import('./gcs')
  try {
    return await google.put(key, body, options)
  } catch (error) {
    if (error instanceof google.BlobPreconditionFailedError) throw new BlobPreconditionFailedError()
    throw error
  }
}
export async function del(keys: string[]) {
  if (await writesPaused()) throw Error('Migration in progress.')
  if (!(await usingGoogle())) return vercel.del(keys)
  return (await import('./gcs')).del(keys)
}
