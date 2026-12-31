import practice from './practice.json'

export interface Entry {
  id: string
  title: string
  added: number
  revision: number
}
export interface ScorePart {
  id: string
  part: string
  pages: string[]
}
export interface Recording {
  key: string
  name: string
  // Sharing requires an explicit opt-in, including for older or incomplete records.
  private?: boolean
}
export interface Piece extends Entry {
  kind: 'piece'
  composer: string
  // Keep the first part in its original fields so existing libraries need no migration.
  part: string
  partId?: string
  additionalParts?: ScorePart[]
  assignedPartId?: string
  recordings?: Recording[]
  bands: string[]
  notes: string
  pages: string[]
  cover: number
  customCover?: { key: string; position: number }
  received?: string
  lastPlayed?: string
  favorite: boolean
}
export interface Resource extends Entry {
  kind: 'resource'
  author: string
  category: string
  pages: string[]
  notes: string
  favorite: boolean
  cover: number
  customCover?: Piece['customCover']
}
export interface Setlist extends Entry {
  kind: 'set'
  items: string[]
}
export type RecordItem = Piece | Resource | Setlist
export const samples = practice as Piece[]

export function partsOf(p: Piece): ScorePart[] {
  return [{ id: p.partId ?? 'main', part: p.part, pages: p.pages }, ...(p.additionalParts ?? [])]
}

export function fileKeys(item: Piece | Resource) {
  const keys = item.kind === 'piece' ? partsOf(item).flatMap((part) => part.pages) : [...item.pages]
  if (item.customCover) keys.push(item.customCover.key)
  if (item.kind === 'piece') for (const track of item.recordings ?? []) keys.push(track.key)
  return keys
}

export function assignedPart(p: Piece): ScorePart {
  const parts = partsOf(p)
  return parts.find((part) => part.id === p.assignedPartId) ?? parts[0]
}

export function partFor(p: Piece, id?: string): ScorePart {
  return (id && partsOf(p).find((part) => part.id === id)) || assignedPart(p)
}

export function withParts(p: Piece, parts: ScorePart[], assignedId: string): Piece {
  const [first, ...additionalParts] = parts
  if (!first) throw new Error('Keep at least one part in this piece.')
  return {
    ...p,
    partId: first.id,
    part: first.part,
    pages: first.pages,
    additionalParts,
    assignedPartId: parts.some((part) => part.id === assignedId) ? assignedId : first.id,
  }
}

export function partBookmark(p: Piece, part: ScorePart) {
  return part.id === 'main' ? p.id : p.id + ':' + part.id
}

// Store calendar dates without a time zone so they survive travel and DST changes.
export function today() {
  const now = new Date()
  return [
    String(now.getFullYear()),
    String(now.getMonth() + 1).padStart(2, '0'),
    String(now.getDate()).padStart(2, '0'),
  ].join('-')
}
const format = new Intl.DateTimeFormat('en-US', {
  year: 'numeric',
  month: 'short',
  day: 'numeric',
  timeZone: 'UTC',
})
export function dateLabel(date?: string) {
  return date ? format.format(new Date(date + 'T00:00:00Z')) : 'Not set'
}
export function compareDates(a: string | undefined, b: string | undefined, oldestFirst: boolean) {
  if (!a || !b) return Number(!!b) - Number(!!a)
  if (a === b) return 0
  return (a < b ? -1 : 1) * (oldestFirst ? 1 : -1)
}
export const plural = (n: number, noun: string) => n + ' ' + noun + (n === 1 ? '' : 's')
export const sample = (id: string) => id.startsWith('practice-')
export const imageURL = (key: string) =>
  /^(blob:|\/scores\/)/.test(key) ? key : '/api/sheet?key=' + encodeURIComponent(key)
export const normalize = (s: string) =>
  s
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .trim()
export const compareStrings = (a: string, b: string) =>
  a.localeCompare(b, 'en', { sensitivity: 'base', numeric: true })
export function move<T>(list: T[], from: number, to: number) {
  const next = list.slice()
  next.splice(to, 0, ...next.splice(from, 1))
  return next
}
export class RecordConflict extends Error {
  current: RecordItem
  constructor(message: string, current: RecordItem) {
    super(message)
    this.current = current
  }
}
export class AccessDenied extends Error {}

export async function request<T>(url: string, init: RequestInit) {
  const r = await fetch(url, { ...init, headers: { ...init.headers, 'X-Valve': 'library' } })
  if (r.redirected || !r.headers.get('content-type')?.includes('application/json'))
    throw Error('Couldn’t reach the library. Check your connection and sign-in, then try again.')
  const data = (await r.json()) as T & { error?: string; current?: RecordItem }
  if (r.status === 401 || r.status === 403)
    throw new AccessDenied(data.error || 'Sign in with an approved account.')
  if (r.status === 409 && data.error && data.current)
    throw new RecordConflict(data.error, data.current)
  if (!r.ok) throw Error(data.error || 'Couldn’t save. Please try again.')
  return data
}
