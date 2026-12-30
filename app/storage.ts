import { BlobPreconditionFailedError, del, get, put } from '@vercel/blob'
import { samples, type RecordItem } from './music'

export const folder = 'music/'
const catalog = folder + 'catalog.json'
export const validSheet = /^[a-z0-9-]{1,60}\/[a-f0-9-]{36}\.jpg$/
export const failure = (error: string, status = 400) => Response.json({ error }, { status })
export async function remove(keys: string[]) {
  const paths = [...new Set(keys.filter((key) => validSheet.test(key)).map((key) => folder + key))]
  // A multi-part score can contain many thousands of images.
  for (let i = 0; i < paths.length; i += 500) await del(paths.slice(i, i + 500))
}

// Keep only the owner's edits. Null marks a deletion, including removed practice scores.
type Changes = Map<string, RecordItem | null>
async function readCatalog(): Promise<{ changes: Changes; etag?: string }> {
  const file = await get(catalog, { access: 'private', useCache: false })
  if (!file) return { changes: new Map() }
  if (file.statusCode !== 200 || !file.blob.etag) throw Error('Could not read the catalog version.')
  const entries = await new Response(file.stream).json()
  if (!Array.isArray(entries)) throw Error('Invalid catalog.')
  return { changes: new Map(entries), etag: file.blob.etag }
}

export async function fetchLibrary() {
  const { changes } = await readCatalog()
  const records = new Map<string, RecordItem>(samples.map((item) => [item.id, item]))
  for (const [id, item] of changes) {
    if (item) records.set(id, item)
    else records.delete(id)
  }
  return Array.from(records.values())
}

export async function saveRecord(item: RecordItem, deleting: boolean) {
  const saved = { ...item, revision: item.revision + 1 }
  // Retry unrelated simultaneous edits, but never replace a newer version of this record.
  for (let attempt = 0; attempt < 3; attempt++) {
    const { changes, etag } = await readCatalog()
    const previous = changes.has(item.id)
      ? changes.get(item.id)
      : samples.find((p) => p.id === item.id)
    if (previous === null || (previous?.revision ?? 0) !== item.revision) return null
    if (previous ? previous.kind !== item.kind : deleting) return null
    // An older tab may know only the first part. Removing all extras requires an explicit [].
    if (
      previous?.kind === 'piece' &&
      previous.additionalParts?.length &&
      item.kind === 'piece' &&
      !item.additionalParts
    )
      return null
    changes.set(item.id, deleting ? null : saved)
    try {
      await put(catalog, JSON.stringify([...changes]), {
        access: 'private',
        contentType: 'application/json',
        addRandomSuffix: false,
        ...(etag ? { ifMatch: etag } : { allowOverwrite: false }),
      })
      return { previous, saved }
    } catch (error) {
      if (error instanceof BlobPreconditionFailedError) continue
      // Racing first writes have no ETag yet. A create-only collision is a generic Blob error.
      if (!etag && (await readCatalog()).etag) continue
      throw error
    }
  }
  return null
}
