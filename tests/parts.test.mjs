import assert from 'node:assert/strict'
import test from 'node:test'
import { compareParts, indexParts, partKey, partLabel } from '../app/parts.ts'

test('sorts numbered seats naturally within each instrument and puts blanks last', () => {
  const expected = [
    'Trumpet 1', 'Trumpet 2', 'Trumpet 3', 'Trumpet 4', 'Trumpet 10', 'Trumpet',
    'Cornet 1', 'Cornet 2', 'Cornet 3', 'Cornet 4', 'Cornet',
    'Alto Horn 2', 'Alto Horn 10', 'Flugelhorn 1', '',
  ]
  assert.deepEqual([...expected].reverse().sort(compareParts), expected)
  assert.ok(compareParts('   ', 'Tuba') > 0)
})

test('groups familiar spellings under the same numbered part', () => {
  const variants = {
    'Trumpet 1': ['1st Trumpet', 'Trumpet I', 'Tpt. 1', 'Tpt1', 'B♭ Trumpet 1', '1st Bb Trumpet', 'Trumpet 1 in Bb'],
    'Cornet 2': ['Cornet II', '2nd Cornet', 'B♭ Cornet 2', '2nd Bb Cornet'],
  }
  for (const [label, names] of Object.entries(variants)) {
    for (const name of names) {
      assert.equal(partKey(name), partKey(label), name)
      assert.equal(partLabel(name), label, name)
      assert.equal(compareParts(name, label), 0, name)
    }
  }
})

test('keeps other instrument types distinct from the standard parts', () => {
  assert.notEqual(partKey('C Trumpet 1'), partKey('Trumpet 1'))
  assert.notEqual(partKey('Soprano Cornet 2'), partKey('Cornet 2'))
})

test('offers one exact filter per part and preserves original labels', () => {
  const values = ['Cornet 2', '1st Trumpet', 'Trumpet 10', '', 'Trumpet I', 'Cornet 2']
  const { choices, entries } = indexParts(values)
  assert.deepEqual([...choices.values()], ['Trumpet 1', 'Trumpet 10', 'Cornet 2', 'No part'])
  const first = entries.get('1st Trumpet')
  assert.equal(first.order, entries.get('Trumpet I').order)
  assert.notEqual(first.key, entries.get('Trumpet 10').key)
  assert.deepEqual(values.filter((v) => entries.get(v).key === first.key), ['1st Trumpet', 'Trumpet I'])
})
