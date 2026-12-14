import { describe, expect, it } from 'vitest'
import { computeDiff, formatDiffHuman, hasDrift } from '../../src/cli/diff'

describe('computeDiff', () => {
  it('returns empty diff for identical objects', () => {
    const d = computeDiff({ a: 1 }, { a: 1 })
    expect(d.changed).toHaveLength(0)
    expect(d.added).toHaveLength(0)
    expect(d.removed).toHaveLength(0)
  })

  it('detects changed leaf value', () => {
    const d = computeDiff({ name: 'Alice' }, { name: 'Bob' })
    expect(d.changed).toEqual([{ path: 'name', from: 'Alice', to: 'Bob' }])
  })

  it('detects added key', () => {
    const d = computeDiff({ a: 1 }, { a: 1, b: 2 })
    expect(d.added).toEqual([{ path: 'b', from: undefined, to: 2 }])
  })

  it('detects removed key', () => {
    const d = computeDiff({ a: 1, b: 2 }, { a: 1 })
    expect(d.removed).toEqual([{ path: 'b', from: 2, to: undefined }])
  })

  it('uses dot-notation for nested paths', () => {
    const d = computeDiff({ user: { name: 'Alice' } }, { user: { name: 'Bob' } })
    expect(d.changed[0]?.path).toBe('user.name')
  })

  it('returns empty diff for equal arrays', () => {
    const d = computeDiff(
      { tags: ['a', 'b'], pair: ['x', 1] },
      { tags: ['a', 'b'], pair: ['x', 1] },
    )
    expect(d).toEqual({ changed: [], added: [], removed: [] })
  })

  it('reports a changed array element once, at its index', () => {
    const d = computeDiff({ tags: ['a', 'b', 'c'] }, { tags: ['a', 'x', 'c'] })
    expect(d).toEqual({
      changed: [{ path: 'tags.1', from: 'b', to: 'x' }],
      added: [],
      removed: [],
    })
  })

  it('reports the extra elements of a longer array as added', () => {
    const d = computeDiff({ tags: ['a'] }, { tags: ['a', 'b', 'c'] })
    expect(d).toEqual({
      changed: [],
      added: [
        { path: 'tags.1', from: undefined, to: 'b' },
        { path: 'tags.2', from: undefined, to: 'c' },
      ],
      removed: [],
    })
  })

  it('reports the missing elements of a shorter array as removed', () => {
    const d = computeDiff({ tags: ['a', 'b', 'c'] }, { tags: ['a'] })
    expect(d).toEqual({
      changed: [],
      added: [],
      removed: [
        { path: 'tags.1', from: 'b', to: undefined },
        { path: 'tags.2', from: 'c', to: undefined },
      ],
    })
  })

  it('recurses into an object inside an array', () => {
    const d = computeDiff(
      {
        items: [
          { sku: 'a', price: 1 },
          { sku: 'b', price: 2 },
        ],
      },
      {
        items: [
          { sku: 'a', price: 1 },
          { sku: 'b', price: 3, stock: 4 },
        ],
      },
    )
    expect(d).toEqual({
      changed: [{ path: 'items.1.price', from: 2, to: 3 }],
      added: [{ path: 'items.1.stock', from: undefined, to: 4 }],
      removed: [],
    })
  })

  it('recurses into an array inside an array', () => {
    const d = computeDiff(
      {
        grid: [
          [1, 2],
          [3, 4],
        ],
      },
      {
        grid: [
          [1, 2],
          [3, 5],
        ],
      },
    )
    expect(d.changed).toEqual([{ path: 'grid.1.1', from: 4, to: 5 }])
  })

  it('uses the bare index as the path in a top-level array', () => {
    const d = computeDiff(['a', 'b'], ['a', 'c', 'd'])
    expect(d).toEqual({
      changed: [{ path: '1', from: 'b', to: 'c' }],
      added: [{ path: '2', from: undefined, to: 'd' }],
      removed: [],
    })
  })

  it('reports a value that turns from an array into an object as one change', () => {
    const d = computeDiff({ value: ['a'] }, { value: { 0: 'a' } })
    expect(d.changed).toEqual([{ path: 'value', from: ['a'], to: { 0: 'a' } }])
  })

  it('treats a Date as equal to the ISO string a snapshot stores for it', () => {
    const stored = { createdAt: '2024-01-02T03:04:05.678Z' }
    const generated = { createdAt: new Date('2024-01-02T03:04:05.678Z') }
    expect(hasDrift(computeDiff(stored, generated))).toBe(false)
    expect(hasDrift(computeDiff(generated, generated))).toBe(false)
  })

  it('reports a changed Date in its JSON form', () => {
    const d = computeDiff(
      { createdAt: new Date('2024-01-02T00:00:00.000Z') },
      { createdAt: new Date('2024-01-03T00:00:00.000Z') },
    )
    expect(d.changed).toEqual([
      { path: 'createdAt', from: '2024-01-02T00:00:00.000Z', to: '2024-01-03T00:00:00.000Z' },
    ])
  })

  it('ignores a key whose value is undefined, which a snapshot does not store', () => {
    expect(hasDrift(computeDiff({ a: 1 }, { a: 1, b: undefined }))).toBe(false)
  })

  it('treats a field named like an Object.prototype member as any other field', () => {
    expect(computeDiff({}, { constructor: 'x', toString: 1 })).toEqual({
      changed: [],
      added: [
        { path: 'constructor', from: undefined, to: 'x' },
        { path: 'toString', from: undefined, to: 1 },
      ],
      removed: [],
    })
    expect(computeDiff({ valueOf: true }, {}).removed).toEqual([
      { path: 'valueOf', from: true, to: undefined },
    ])
  })

  it('compares an undefined fixture without throwing', () => {
    expect(hasDrift(computeDiff(undefined, undefined))).toBe(false)
    expect(computeDiff({ a: 1 }, undefined).changed).toEqual([
      { path: '', from: { a: 1 }, to: undefined },
    ])
  })
})

describe('hasDrift', () => {
  it('returns false when no changes', () => {
    expect(hasDrift({ changed: [], added: [], removed: [] })).toBe(false)
  })

  it('returns true when there are changes', () => {
    expect(hasDrift({ changed: [{ path: 'x', from: 1, to: 2 }], added: [], removed: [] })).toBe(
      true,
    )
  })
})

describe('formatDiffHuman', () => {
  it('formats changed entries with ~', () => {
    const out = formatDiffHuman({
      changed: [{ path: 'id', from: 'a', to: 'b' }],
      added: [],
      removed: [],
    })
    expect(out).toContain('~ id:')
    expect(out).toContain('"a"')
    expect(out).toContain('"b"')
  })

  it('formats added entries with +', () => {
    const out = formatDiffHuman({
      changed: [],
      added: [{ path: 'email', from: undefined, to: 'x@y.com' }],
      removed: [],
    })
    expect(out).toContain('+ email:')
  })

  it('formats removed entries with -', () => {
    const out = formatDiffHuman({
      changed: [],
      added: [],
      removed: [{ path: 'phone', from: '555', to: undefined }],
    })
    expect(out).toContain('- phone:')
  })

  it('formats array elements with index segments in the path', () => {
    const out = formatDiffHuman(
      computeDiff({ tags: ['a', 'b'], scores: [1, 2] }, { tags: ['a', 'c', 'd'], scores: [1] }),
    )
    expect(out).toBe('~ tags.1: "b" → "c"\n+ tags.2: "d"\n- scores.1: 2')
  })
})
