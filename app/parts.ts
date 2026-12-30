// Interpret familiar part labels at read time. Keep the player's original spelling on the score.
export const partPresets = [
  'B♭ Trumpet',
  ...['Trumpet', 'Cornet'].flatMap((name) => [1, 2, 3, 4].map((n) => name + ' ' + n)),
]

const ordinals = new Map([
  ['i', 1], ['ii', 2], ['iii', 3], ['iv', 4],
  ['first', 1], ['second', 2], ['third', 3], ['fourth', 4],
])

function parsePart(text: string) {
  const raw = text.trim().replace(/\s+/g, ' ')
  let instrument = raw.toLowerCase()
    .replace(/([a-z])#?(\d)/g, '$1 $2')
    .replace(/\b(?:trpt|tpt)\b\.?/g, 'trumpet')
    .replace(/\b(?:crnt|cnt)\b\.?/g, 'cornet')
    .replace(/\b(?:no\.?|part)\s*(?=\d)/g, '')
    .replace(/#(?=\d)/g, '')
    .replace(/(\d+)(?:st|nd|rd|th)\b/g, '$1')
    .replace(/^(trumpet|cornet) (\S+) (?:in )?b(?:♭|b|[ -]flat)$/, '$1 $2')
    .trim()

  const tokens = instrument.split(/\s+/)
  let number: number | undefined
  if (tokens.length > 1) {
    for (const index of [tokens.length - 1, 0]) {
      const token = tokens[index]
      number = /^\d+$/.test(token) ? Number(token) : ordinals.get(token)
      if (number !== undefined) {
        tokens.splice(index, 1)
        instrument = tokens.join(' ')
        break
      }
    }
  }
  // B-flat is the default here. Keep other keys and variants such as soprano cornet distinct.
  instrument = instrument
    .replace(/^b(?:♭|b|[ -]flat) (trumpet|cornet)$/, '$1')
    .replace(/^(trumpet|cornet) (?:in )?b(?:♭|b|[ -]flat)$/, '$1')
  const rank = !instrument ? 3 : instrument === 'trumpet' ? 0 : instrument === 'cornet' ? 1 : 2
  const name = rank === 0 ? 'Trumpet' : 'Cornet'
  const suffix = number === undefined ? '' : ' ' + number
  const label = rank < 2 ? name + suffix : raw
  return { instrument, number, rank, key: instrument + suffix, label }
}

export const partKey = (text: string) => parsePart(text).key
export const partLabel = (text: string) => parsePart(text).label

const alphabetical = new Intl.Collator('en', { sensitivity: 'base', numeric: true })
export function compareParts(a: string, b: string) {
  const left = parsePart(a)
  const right = parsePart(b)
  return (
    left.rank - right.rank ||
    alphabetical.compare(left.instrument, right.instrument) ||
    (left.number ?? Number.MAX_VALUE) - (right.number ?? Number.MAX_VALUE)
  )
}

// Build the list once per library revision so sorting a search result is a pair of lookups.
export function indexParts(values: string[]) {
  const names = [...new Set(values)].sort(compareParts)
  const choices = new Map<string, string>()
  const order = new Map<string, number>()
  const entries = new Map<string, { key: string; label: string; order: number }>()
  for (const name of names) {
    const part = parsePart(name)
    const key = 'part:' + part.key
    if (!choices.has(key)) {
      order.set(key, choices.size)
      choices.set(key, part.label || 'No part')
    }
    entries.set(name, { key, label: part.label, order: order.get(key)! })
  }
  return { names, choices, entries }
}
