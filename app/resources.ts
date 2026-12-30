import { compareStrings, normalize, type Piece, type Resource } from './music'

export const resourceTypes = [
  'Study book',
  'Scale sheet',
  'Étude',
  'Warm-up',
  'Exercise',
  'Reference',
  'Other',
] as const

// Resources use the same page editor, cover art and stand as a single score.
// The catalog stores them separately, without instrument, band or assignment fields.
export function asScore({ author, category, ...entry }: Resource): Piece {
  return { ...entry, kind: 'piece', composer: author, part: category, bands: [] }
}

export function asResource(draft: Piece): Resource {
  return {
    kind: 'resource',
    id: draft.id,
    added: draft.added,
    revision: draft.revision,
    title: draft.title,
    author: draft.composer,
    category: draft.part,
    pages: draft.pages,
    notes: draft.notes,
    cover: draft.cover,
    customCover: draft.customCover,
    favorite: draft.favorite,
  }
}

export type ReadingHistory = Record<string, { page: number; time: number }>

export function lastPage(resource: Resource, recent: ReadingHistory) {
  const page = recent[resource.id]?.page
  return page > 0 && page < resource.pages.length ? page : 0
}

export function categories(resources: Resource[], includePresets = false) {
  const names = new Map<string, string>()
  if (includePresets) for (const name of resourceTypes) names.set(normalize(name), name)
  for (const resource of resources) {
    const key = normalize(resource.category)
    if (!names.has(key)) names.set(key, resource.category)
  }
  return Array.from(names.values())
}

export function findResources(
  resources: Resource[],
  query: string,
  category: string,
  sort: string,
  recent: ReadingHistory,
) {
  const words = normalize(query).split(/\s+/)
  return resources
    .filter((r) => {
      if (category && normalize(r.category) !== normalize(category)) return false
      if (!query) return true
      const haystack = normalize([r.title, r.author, r.category, r.notes].join(' '))
      return words.every((word) => haystack.includes(word))
    })
    .sort((a, b) => {
      if (a.favorite !== b.favorite) return a.favorite ? -1 : 1
      const title = compareStrings(a.title, b.title)
      switch (sort) {
        case 'title':
          return title
        case 'author':
          return compareStrings(a.author || '\uffff', b.author || '\uffff') || title
        case 'pages':
          return b.pages.length - a.pages.length || title
        case 'used':
          return (recent[b.id]?.time || 0) - (recent[a.id]?.time || 0) || b.added - a.added
        default:
          return b.added - a.added || title
      }
    })
}
