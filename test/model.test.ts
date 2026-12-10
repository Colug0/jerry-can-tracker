import { describe, expect, it } from 'vitest'
import { buildSets, fillInOrder, isDate, localDate, nextFilled, reconcile, reconcileFilled, totals } from '../src/model.js'

const diesel = {
  id: 'dieselCans',
  name: 'Diesel',
  kind: 'fuel',
  fluid: 'diesel',
  cans: [
    { name: 'Big', capacity: 20, count: 2 },
    { name: 'Small', capacity: 5 }
  ]
}

describe('buildSets', () => {
  it('expands cans by count with stable keys', () => {
    const { sets, errors } = buildSets([diesel])
    expect(errors).toEqual([])
    expect(sets[0].cans).toEqual([
      { key: '0-0', name: 'Big 1', capacity: 20 },
      { key: '0-1', name: 'Big 2', capacity: 20 },
      { key: '1-0', name: 'Small', capacity: 5 }
    ])
    expect(sets[0].fluid).toBe('diesel')
  })

  it('rejects invalid ids, duplicate paths and sets without cans', () => {
    const { sets, errors } = buildSets([
      { ...diesel, id: '_bad' },
      diesel,
      { ...diesel, name: 'Twin' },
      { ...diesel, id: 'empty', cans: [] },
      { ...diesel, id: 'zero', cans: [{ name: 'x', capacity: 0 }] }
    ])
    expect(sets.map((s) => s.id)).toEqual(['dieselCans'])
    expect(errors).toHaveLength(5) // the zero-capacity set reports its can and "no cans"
    expect(errors[1]).toContain('id "dieselCans" is used twice')
  })

  it('accepts numeric ids', () => {
    const { sets, errors } = buildSets([
      { ...diesel, id: '1' },
      { ...diesel, id: '2b', name: 'Two' }
    ])
    expect(errors).toEqual([])
    expect(sets.map((s) => s.id)).toEqual(['1', '2b'])
  })

  it('rejects ids that are not a single path segment', () => {
    const { sets, errors } = buildSets(['', '_x', 'a.b', 'a-b', 'a b', 'ä'].map((id) => ({ ...diesel, id })))
    expect(sets).toEqual([])
    expect(errors).toHaveLength(6)
  })

  it('rejects the same id under a different tank kind', () => {
    const { sets, errors } = buildSets([diesel, { ...diesel, kind: 'freshWater', fluid: 'fresh water' }])
    expect(sets.map((s) => s.kind)).toEqual(['fuel'])
    expect(errors).toEqual(['Set "Diesel": id "dieselCans" is used twice'])
  })

  it('handles a missing configuration', () => {
    expect(buildSets(undefined)).toEqual({ sets: [], errors: [] })
  })

  it('drops an unknown fluid and defaults the kind to fuel', () => {
    const { sets } = buildSets([{ ...diesel, kind: 'nonsense', fluid: 'beer' }])
    expect(sets[0].kind).toBe('fuel')
    expect(sets[0].fluid).toBeUndefined()
  })
})

describe('reconcile', () => {
  it('keeps known cans, starts new cans empty and drops removed ones', () => {
    const { sets } = buildSets([diesel])
    const levels = reconcile(sets, { dieselCans: { '0-0': 1, '0-1': 1.7, '9-9': 1 }, gone: { '0-0': 1 } })
    expect(levels).toEqual({ dieselCans: { '0-0': 1, '0-1': 1, '1-0': 0 } })
  })

  it('tolerates garbage', () => {
    const { sets } = buildSets([diesel])
    expect(reconcile(sets, 'nope')).toEqual({ dieselCans: { '0-0': 0, '0-1': 0, '1-0': 0 } })
  })
})

describe('totals and fillInOrder', () => {
  const { sets } = buildSets([diesel])
  const set = sets[0]

  it('sums capacity and volume', () => {
    expect(totals(set, { '0-0': 1, '0-1': 0.5, '1-0': 0 })).toEqual({ capacity: 45, volume: 30, level: 30 / 45 })
  })

  it('fills cans in configured order', () => {
    expect(fillInOrder(set, 27.5)).toEqual({ '0-0': 1, '0-1': 0.375, '1-0': 0 })
    expect(fillInOrder(set, 45)).toEqual({ '0-0': 1, '0-1': 1, '1-0': 1 })
    expect(fillInOrder(set, -3)).toEqual({ '0-0': 0, '0-1': 0, '1-0': 0 })
  })
})

describe('fill dates', () => {
  it('accepts only real calendar dates', () => {
    expect(isDate('2026-12-11')).toBe(true)
    expect(isDate('2028-02-29')).toBe(true)
    for (const v of ['2026-02-30', '2026-13-01', '2026-1-01', '11.12.2026', '', 20261211, undefined]) {
      expect(isDate(v)).toBe(false)
    }
  })

  it('writes the local date', () => {
    expect(localDate(new Date(2026, 0, 5, 23, 59))).toBe('2026-01-05')
  })

  it('keeps the oldest fuel: dates new fuel, keeps topped-up cans, clears empty ones', () => {
    const before = { a: 0, b: 0.5, c: 1, d: 0.2 }
    const after = { a: 0.5, b: 1, c: 0, d: 0.2 }
    const filled = { b: '2026-10-01', c: '2026-09-01', d: '2026-08-01' }
    expect(nextFilled(before, after, filled, '2026-12-11')).toEqual({ a: '2026-12-11', b: '2026-10-01', d: '2026-08-01' })
  })

  it('dates listed cans explicitly and leaves cans from before dates were kept undated', () => {
    const before = { a: 1, b: 1 }
    const after = { a: 1, b: 1 }
    expect(nextFilled(before, after, { a: '2026-10-01' }, '2026-12-01', ['a'])).toEqual({ a: '2026-12-01' })
    expect(nextFilled({ a: 1 }, { a: 0 }, { a: '2026-10-01' }, '2026-12-01', ['a'])).toEqual({})
  })

  it('reconciles stored dates with the levels', () => {
    const { sets } = buildSets([diesel])
    const levels = { dieselCans: { '0-0': 1, '0-1': 0, '1-0': 0.5 } }
    const stored = { dieselCans: { '0-0': '2026-11-01', '0-1': '2026-11-02', '1-0': 'soon', '9-9': '2026-01-01' }, gone: {} }
    expect(reconcileFilled(sets, levels, stored)).toEqual({ dieselCans: { '0-0': '2026-11-01' } })
    expect(reconcileFilled(sets, levels, 'nope')).toEqual({ dieselCans: {} })
  })
})
