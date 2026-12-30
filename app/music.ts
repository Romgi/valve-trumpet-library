import practice from './practice.json'

export interface Entry {
  id: string
  title: string
  added: number
  revision: number
}
export interface Piece extends Entry {
  kind: 'piece'
  composer: string
  part: string
  bands: string[]
  notes: string
  pages: string[]
  cover: number
  customCover?: { key: string; position: number }
  received?: string
  lastPlayed?: string
  favorite: boolean
}
export interface Setlist extends Entry {
  kind: 'set'
  items: string[]
}
export type RecordItem = Piece | Setlist
export const samples = practice as Piece[]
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
export async function request<T>(url: string, init: RequestInit) {
  const r = await fetch(url, { ...init, headers: { ...init.headers, 'X-Valve': 'library' } })
  if (r.redirected || !r.headers.get('content-type')?.includes('application/json'))
    throw Error('Couldn’t reach the library. Check your connection and sign-in, then try again.')
  const data = (await r.json()) as T & { error?: string }
  if (!r.ok) throw Error(data.error || 'Couldn’t save. Please try again.')
  return data
}
