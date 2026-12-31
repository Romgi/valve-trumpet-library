import { BlobNotFoundError, BlobPreconditionFailedError, del, get, head, put } from '@vercel/blob'
import { audioType, validAudio, maxAudioBytes } from './audioFiles'
import { samples, type RecordItem } from './music'
import { sameData } from './changes'

export const folder = 'music/'
const catalog = folder + 'catalog.json'
export const validSheet = /^[a-z0-9-]{1,60}\/[a-f0-9-]{36}\.jpg$/
export const failure = (error: string, status = 400) => Response.json({ error }, { status })
export async function remove(keys: string[]) {
  const paths = [
    ...new Set(
      keys.flatMap((key) =>
        validAudio.test(key) ? [key] : validSheet.test(key) ? [folder + key] : [],
      ),
    ),
  ]
  // A multi-part score can contain many thousands of images.
  for (let i = 0; i < paths.length; i += 500) await del(paths.slice(i, i + 500))
}

// Keep only the owner's edits. Null marks a deletion, including removed practice scores.
type Changes = Map<string, RecordItem | null>
async function readCatalog(): Promise<{ changes: Changes; etag?: string }> {
  // Compressed responses can carry a weak ETag, which cannot satisfy ifMatch.
  // Always use the strong version of the exact catalog we are about to edit.
  const file = await get(catalog, {
    access: 'private',
    useCache: false,
    headers: { 'accept-encoding': 'identity' },
  })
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

type SaveResult =
  | { previous?: RecordItem; saved: RecordItem }
  | { issue: 'removed' | 'kind' | 'incompatible' | 'busy' | 'missing-audio' }
  | { issue: 'changed'; current: RecordItem }

export async function saveRecord(item: RecordItem, deleting: boolean): Promise<SaveResult> {
  const saved = { ...item, revision: item.revision + 1 }
  // Retry unrelated simultaneous edits, but never replace a newer version of this record.
  for (let attempt = 0; attempt < 4; attempt++) {
    if (attempt) {
      const delay = (15 + Math.random() * 25) * 2 ** (attempt - 1)
      await new Promise((resolve) => setTimeout(resolve, delay))
    }
    const { changes, etag } = await readCatalog()
    const previous = changes.has(item.id)
      ? changes.get(item.id)
      : samples.find((p) => p.id === item.id)
    // The write may have committed even if the client never received the response.
    // Return the original result without writing again or deleting any more files.
    if (previous === null) return deleting ? { saved } : { issue: 'removed' }
    if (!previous && (deleting || item.revision !== 0)) return { issue: 'removed' }
    if (previous && previous.kind !== item.kind) return { issue: 'kind' }
    if (previous && previous.revision !== item.revision) {
      if (!deleting && previous.revision === saved.revision && sameData(previous, saved))
        return { saved: previous }
      return { issue: 'changed', current: previous }
    }
    // Older editors must not silently drop a score or recording. Clearing a list requires [].
    if (
      previous?.kind === 'piece' &&
      item.kind === 'piece' &&
      ((previous.additionalParts?.length && !item.additionalParts) ||
        (previous.recordings?.length && !item.recordings))
    )
      return { issue: 'incompatible' }
    if (!deleting && item.kind === 'piece' && item.recordings?.length) {
      const known = new Set(
        previous?.kind === 'piece' ? previous.recordings?.map((r) => r.key) : [],
      )
      const uploads = item.recordings.filter((r) => !known.has(r.key))
      // Verify new client uploads in private storage before committing references.
      for (let offset = 0; offset < uploads.length; offset += 5) {
        try {
          const checks = await Promise.all(
            uploads.slice(offset, offset + 5).map(async ({ key }) => {
              const file = await head(key)
              return (
                file &&
                file.size > 0 &&
                file.size <= maxAudioBytes &&
                file.contentType.split(';')[0] === audioType(key)
              )
            }),
          )
          if (!checks.every(Boolean)) return { issue: 'missing-audio' }
        } catch (error) {
          if (error instanceof BlobNotFoundError) return { issue: 'missing-audio' }
          throw error
        }
      }
    }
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
  console.warn('Catalog write preconditions failed after retries.')
  return { issue: 'busy' }
}
