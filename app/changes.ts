import {
  assignedPart,
  fileKeys,
  partsOf,
  withParts,
  RecordConflict,
  request,
  type Piece,
  type RecordItem,
  type Resource,
} from './music'

// Compare the values sent over the wire, ignoring object key order and absent optional fields.
// Arrays retain their order, including sheet pages and setlist entries.
function canonical(value: unknown) {
  return JSON.stringify(value, (_, v) =>
    v && typeof v === 'object' && !Array.isArray(v)
      ? Object.fromEntries(
          Object.keys(v)
            .sort()
            .map((key) => [key, v[key]]),
        )
      : v,
  )
}

export function sameData(a: unknown, b: unknown) {
  return canonical(a) === canonical(b)
}

function mergeGroups<T extends RecordItem>(base: T, draft: T, current: T, groups: (keyof T)[][]) {
  const merged = { ...current }
  for (const keys of groups) {
    const values = (item: T) => keys.map((key) => item[key])
    const before = values(base)
    const edited = values(draft)
    if (sameData(before, edited) || sameData(edited, values(current))) continue
    if (!sameData(before, values(current))) return null
    for (const key of keys) merged[key] = draft[key]
  }
  return merged
}

// A legacy single-part score and a score saved by the new editor can be equivalent.
function normalized(p: Piece) {
  return withParts(p, partsOf(p), assignedPart(p).id)
}

export function mergeEdit(base: RecordItem, draft: RecordItem, current: RecordItem) {
  if (
    base.id !== draft.id ||
    base.id !== current.id ||
    base.revision !== draft.revision ||
    current.revision <= base.revision
  )
    return null
  if (base.kind === 'set' && draft.kind === 'set' && current.kind === 'set')
    return mergeGroups(base, draft, current, [['title'], ['items']])
  let merged: Piece | Resource | null
  if (base.kind === 'resource' && draft.kind === 'resource' && current.kind === 'resource') {
    merged = mergeGroups(base, draft, current, [
      ['title'],
      ['author'],
      ['category'],
      ['notes'],
      ['favorite'],
      ['cover', 'customCover'],
      ['pages'],
    ])
  } else if (base.kind === 'piece' && draft.kind === 'piece' && current.kind === 'piece') {
    if (base.additionalParts?.length && !draft.additionalParts) return null
    if (base.recordings?.length && !draft.recordings) return null
    // Always keep pages, part identities and assignment together.
    merged = mergeGroups(normalized(base), normalized(draft), normalized(current), [
      ['title'],
      ['composer'],
      ['bands'],
      ['notes'],
      ['favorite'],
      ['received'],
      ['lastPlayed'],
      ['recordings'],
      ['cover', 'customCover'],
      ['part', 'pages', 'partId', 'additionalParts', 'assignedPartId'],
    ])
  } else return null
  // A lost acknowledgement followed by removal can leave the original draft
  // pointing at a deleted upload. Don't reintroduce files across a gap in history.
  if (merged && current.revision > base.revision + 1) {
    const available = new Set(fileKeys(current))
    if (fileKeys(merged).some((key) => !available.has(key))) return null
  }
  return merged
}

export async function submitRecord(draft: RecordItem, deleting: boolean, base?: RecordItem) {
  const send = (item: RecordItem) =>
    request<RecordItem>('/api/records', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ item, del: deleting }),
    })
  try {
    return await send(draft)
  } catch (error) {
    if (deleting || !base || !(error instanceof RecordConflict)) throw error
    const merged = mergeEdit(base, draft, error.current)
    if (!merged) throw error
    // Retry once, still using the saved revision so another intervening edit is protected.
    return sameData(merged, error.current) ? error.current : send(merged)
  }
}
