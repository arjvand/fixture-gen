/**
 * `generateFromJsonSchema`, keyword by keyword and in combinations.
 *
 * Every schema is generated with 25 seeds and every fixture is checked by Ajv
 * (draft 2020-12, with format assertions): see `test/helpers/json-schema.ts`.
 * Where a test says `judge: 'validator'`, Ajv is known to be wrong for that
 * schema, and the library's own validator judges instead.
 */
import { describe, expect, it } from 'vitest'
import { type JSONSchemaInput, generateFromJsonSchema } from '../src/index'
import { SEEDS, expectValidFixtures, fixtures } from './helpers/json-schema'

type Fixture = Record<string, unknown>

const string: JSONSchemaInput = { type: 'string' }
const integer: JSONSchemaInput = { type: 'integer' }
const boolean: JSONSchemaInput = { type: 'boolean' }

const keysOf = (value: unknown): string[] => Object.keys(value as object)

describe('allOf', () => {
  it('applies the constraints of every member, whatever its kind', () => {
    const strings = expectValidFixtures({
      allOf: [{ type: 'string' }, { minLength: 5 }, { maxLength: 8 }],
    })
    const numbers = expectValidFixtures({
      type: 'integer',
      allOf: [{ minimum: 3 }, { maximum: 9 }, { multipleOf: 3 }],
    })

    expect(new Set(strings.map((value) => (value as string).length)).size).toBeGreaterThan(1)
    expect(new Set(numbers)).toEqual(new Set([3, 6, 9]))
  })

  it('keeps the type, properties and required of the schema next to it', () => {
    const values = expectValidFixtures({
      type: 'object',
      properties: { kind: { enum: ['a', 'b'] }, size: integer },
      required: ['kind', 'size'],
      allOf: [{ minProperties: 1 }, { properties: { size: { minimum: 5, maximum: 7 } } }],
    }) as Fixture[]

    for (const value of values) {
      expect(['a', 'b']).toContain(value.kind)
      expect(value.size).toBeGreaterThanOrEqual(5)
      expect(value.size).toBeLessThanOrEqual(7)
    }
  })

  it('merges object members with the properties of the schema, in the order 1.4 used', () => {
    const schema: JSONSchemaInput = {
      type: 'object',
      properties: { id: string },
      required: ['id'],
      allOf: [{ $ref: '#/$defs/stamps' }, { properties: { extra: integer }, required: ['extra'] }],
      $defs: {
        stamps: {
          type: 'object',
          properties: {
            createdAt: { type: 'string', format: 'date-time' },
            updatedAt: { type: 'string', format: 'date-time' },
          },
          required: ['createdAt'],
        },
      },
    }

    for (const value of expectValidFixtures(schema)) {
      // The properties of the members come first, then the schema's own.
      expect(keysOf(value)).toEqual(['createdAt', 'updatedAt', 'extra', 'id'])
    }
  })

  it('respects a closed object next to it', () => {
    const values = expectValidFixtures({
      type: 'object',
      additionalProperties: false,
      properties: { a: string, b: integer },
      allOf: [{ required: ['a'] }, { properties: { b: { minimum: 5 } } }],
    }) as Fixture[]

    for (const value of values) expect(value.b).toBeGreaterThanOrEqual(5)
  })

  it('leaves out what a closed member does not know', () => {
    // `extra` is not a property of the closed member, so no valid object has it.
    const values = expectValidFixtures({
      type: 'object',
      properties: { extra: string },
      allOf: [{ properties: { id: integer }, required: ['id'], additionalProperties: false }],
    })

    for (const value of values) expect(keysOf(value)).toEqual(['id'])
  })

  it('chooses a branch in every member that has an anyOf', () => {
    // Only "number" is in both lists.
    const values = expectValidFixtures({
      allOf: [
        { anyOf: [{ type: 'string' }, { type: 'number' }] },
        { anyOf: [{ type: 'number' }, { type: 'boolean' }] },
      ],
    })

    for (const value of values) expect(value).toBeTypeOf('number')
  })
})

describe('if / then / else', () => {
  it('applies then or else to the generated value', () => {
    const values = expectValidFixtures({
      type: 'object',
      properties: { country: { enum: ['us', 'ca', 'nl'] }, zip: string },
      required: ['country', 'zip'],
      if: { properties: { country: { const: 'us' } } },
      then: { properties: { zip: { pattern: '^\\d{5}$' } } },
      else: { properties: { zip: { pattern: '^[A-Z]\\d[A-Z] \\d[A-Z]\\d$' } } },
    }) as Fixture[]

    for (const { country, zip } of values) {
      expect(zip).toMatch(country === 'us' ? /^\d{5}$/ : /^[A-Z]\d[A-Z] \d[A-Z]\d$/)
    }
    expect(new Set(values.map((value) => value.country)).size).toBe(3)
  })

  it('requires and forbids properties by a discriminator, block by block', () => {
    const kinds = ['a', 'b', 'c', 'd', 'e']
    const values = expectValidFixtures({
      type: 'object',
      properties: {
        kind: { enum: kinds },
        a: string,
        b: integer,
        c: boolean,
        d: { type: 'array', items: string },
        e: { type: 'null' },
      },
      required: ['kind'],
      allOf: kinds.map((kind) => ({
        if: { properties: { kind: { const: kind } }, required: ['kind'] },
        then: { required: [kind] },
        else: { properties: { [kind]: false } },
      })),
    }) as Fixture[]

    for (const value of values) expect(keysOf(value)).toEqual(['kind', value.kind])
    expect(new Set(values.map((value) => value.kind)).size).toBe(5)
  })

  it('keeps the value that decided the condition', () => {
    // The discriminator is generated once more with `then` merged in: it must not change.
    const schema: JSONSchemaInput = {
      type: 'object',
      properties: { mode: { enum: ['fixed', 'free'] }, value: integer },
      required: ['mode', 'value'],
      if: { properties: { mode: { const: 'fixed' } } },
      then: { properties: { value: { const: 42 } } },
    }
    const plain = fixtures({ ...schema, if: undefined, then: undefined }) as Fixture[]
    const values = expectValidFixtures(schema) as Fixture[]

    expect(values.map((value) => value.mode)).toEqual(plain.map((value) => value.mode))
    for (const value of values) {
      if (value.mode === 'fixed') expect(value.value).toBe(42)
    }
  })

  it('applies a condition inside array items', () => {
    const values = expectValidFixtures({
      type: 'array',
      minItems: 3,
      items: {
        type: 'object',
        properties: { t: { enum: ['x', 'y'] }, v: {} },
        required: ['t', 'v'],
        if: { properties: { t: { const: 'x' } } },
        then: { properties: { v: { type: 'integer', minimum: 10 } } },
        else: { properties: { v: { type: 'string', minLength: 2 } } },
      },
    }) as Fixture[][]

    for (const item of values.flat())
      expect(item.v).toBeTypeOf(item.t === 'x' ? 'number' : 'string')
  })

  it('applies a condition inside then', () => {
    const values = expectValidFixtures({
      type: 'object',
      properties: { a: { enum: [1, 2] }, b: { enum: [1, 2] }, c: string, d: string },
      required: ['a', 'b'],
      if: { properties: { a: { const: 1 } } },
      then: {
        if: { properties: { b: { const: 1 } } },
        then: { required: ['c'] },
        else: { required: ['d'], properties: { c: false } },
      },
      else: { properties: { c: false, d: false } },
    }) as Fixture[]

    for (const value of values) {
      const expected =
        value.a === 2 ? ['a', 'b'] : value.b === 1 ? ['a', 'b', 'c', 'd'] : ['a', 'b', 'd']
      expect(keysOf(value)).toEqual(expected)
    }
  })

  it('leaves out a property that then forbids', () => {
    const values = expectValidFixtures({
      type: 'object',
      properties: { a: boolean, b: string },
      required: ['a'],
      if: { properties: { a: { const: true } } },
      then: { properties: { b: false } },
    }) as Fixture[]

    for (const value of values) expect('b' in value).toBe(value.a === false)
  })

  it('decides a condition on the type that was chosen', () => {
    const values = expectValidFixtures({
      type: ['string', 'integer'],
      if: { type: 'string' },
      then: { minLength: 6 },
      else: { minimum: 100 },
    })

    expect(new Set(values.map((value) => typeof value))).toEqual(new Set(['string', 'number']))
  })

  it('makes a condition come out the other way when its branch cannot be satisfied', () => {
    // Only a number between 5 and 10 escapes the `else`, which nothing satisfies.
    const escaped = expectValidFixtures({
      type: 'number',
      if: { minimum: 5, maximum: 10 },
      else: false,
    })
    // And only an object without `legacy` escapes the `then`.
    const avoided = expectValidFixtures({
      type: 'object',
      properties: { legacy: { type: 'boolean' }, name: { type: 'string' } },
      required: ['name'],
      if: { required: ['legacy'] },
      then: { type: 'null' },
    })

    for (const value of escaped) {
      expect(value).toBeGreaterThanOrEqual(5)
      expect(value).toBeLessThanOrEqual(10)
    }
    for (const value of avoided) expect(keysOf(value)).toEqual(['name'])
  })

  it('applies branches that depend on a property which another branch forbids', () => {
    // `tracking` is there at first, which asks for `carrier`; but for a letter both are forbidden.
    const values = expectValidFixtures({
      type: 'object',
      properties: {
        kind: { enum: ['letter', 'parcel'] },
        carrier: { type: 'string' },
        tracking: { type: 'string' },
      },
      required: ['kind'],
      allOf: [
        { if: { required: ['tracking'] }, then: { required: ['carrier'] } },
        {
          if: { properties: { kind: { const: 'parcel' } } },
          else: { properties: { carrier: false, tracking: false } },
        },
      ],
    }) as Fixture[]

    for (const value of values) {
      expect(keysOf(value)).toEqual(
        value.kind === 'letter' ? ['kind'] : ['kind', 'carrier', 'tracking'],
      )
    }
    expect(new Set(values.map((value) => value.kind)).size).toBe(2)
  })

  it('reads else without then, and ignores an if that has neither', () => {
    const withElse = expectValidFixtures({
      type: 'integer',
      minimum: 0,
      maximum: 20,
      if: { maximum: 9 },
      else: { multipleOf: 5 },
    })
    const alone = { type: 'integer', minimum: 0, maximum: 20 }

    for (const value of withElse)
      expect((value as number) < 10 || (value as number) % 5 === 0).toBe(true)
    expect(fixtures({ ...alone, if: { maximum: 9 } })).toEqual(fixtures(alone))
  })
})

describe('dependentRequired and dependentSchemas', () => {
  it('requires the dependents of a property that is there', () => {
    const declared = expectValidFixtures({
      type: 'object',
      properties: { card: string, billing: string },
      dependentRequired: { card: ['billing'] },
    })
    const undeclared = expectValidFixtures({
      type: 'object',
      properties: { card: string },
      required: ['card'],
      dependentRequired: { card: ['billing', 'cvc'] },
    })

    for (const value of declared) expect(keysOf(value)).toEqual(['card', 'billing'])
    for (const value of undeclared) expect(keysOf(value)).toEqual(['card', 'billing', 'cvc'])
  })

  it('applies the schema that depends on a property', () => {
    const values = expectValidFixtures({
      type: 'object',
      properties: { card: string, cvc: {} },
      required: ['card'],
      dependentSchemas: {
        card: { properties: { cvc: { type: 'string', pattern: '^\\d{3}$' } }, required: ['cvc'] },
      },
    }) as Fixture[]

    for (const value of values) expect(value.cvc).toMatch(/^\d{3}$/)
  })

  it('reads the draft-07 keyword dependencies in both of its forms', () => {
    // Ajv is set up for draft 2020-12, which does not have this keyword: the validator judges.
    const values = expectValidFixtures(
      {
        type: 'object',
        properties: { a: integer, b: integer, c: {} },
        required: ['a'],
        dependencies: { a: ['b'], b: { required: ['c'], properties: { c: { const: 'x' } } } },
      },
      { judge: 'validator' },
    )

    for (const value of values) expect(value).toMatchObject({ b: expect.any(Number), c: 'x' })
  })
})

describe('oneOf', () => {
  it('generates a value that matches one branch only', () => {
    const values = expectValidFixtures({ oneOf: [{ type: 'number' }, { type: 'integer' }] })

    for (const value of values) expect(Number.isInteger(value)).toBe(false)
  })

  it('has exactly one of the properties that the branches require', () => {
    const properties = { a: string, b: string, c: integer }
    const two = expectValidFixtures({
      type: 'object',
      properties,
      oneOf: [{ required: ['a'] }, { required: ['b'] }],
    })
    const three = expectValidFixtures({
      type: 'object',
      properties,
      oneOf: [{ required: ['a'] }, { required: ['b'] }, { required: ['c'] }],
    })

    for (const value of two) expect(keysOf(value).filter((key) => key !== 'c')).toHaveLength(1)
    for (const value of three) expect(keysOf(value)).toHaveLength(1)
    expect(new Set(three.map((value) => keysOf(value)[0]))).toEqual(new Set(['a', 'b', 'c']))
  })

  it('combines the chosen branch with the properties next to it', () => {
    const values = expectValidFixtures({
      type: 'object',
      properties: { id: integer, name: string },
      required: ['id'],
      oneOf: [
        { properties: { kind: { const: 'cat' }, meow: boolean }, required: ['kind', 'meow'] },
        { properties: { kind: { const: 'dog' }, bark: boolean }, required: ['kind', 'bark'] },
      ],
    }) as Fixture[]

    for (const value of values) {
      expect(keysOf(value)).toEqual(['id', 'name', 'kind', value.kind === 'cat' ? 'meow' : 'bark'])
    }
  })

  it('tells branches apart by a discriminator that they do not require', () => {
    const values = expectValidFixtures({
      oneOf: [
        { type: 'object', properties: { kind: { const: 'a' }, n: integer } },
        { type: 'object', properties: { kind: { const: 'b' }, s: string } },
      ],
    }) as Fixture[]

    for (const value of values) expect(['a', 'b']).toContain(value.kind)
  })

  it('makes a value of one branch fail a branch that would accept it', () => {
    // An object with `a` alone also satisfies the second branch, which asks for nothing.
    const values = expectValidFixtures({
      oneOf: [
        { type: 'object', properties: { a: string } },
        { type: 'object', properties: { b: integer } },
      ],
    }) as Fixture[]

    // So the other property is there as well, with a value that its branch rejects.
    for (const { a, b } of values) expect(typeof a === 'string').not.toBe(Number.isInteger(b))
    expect(new Set(values.map((value) => typeof value.a)).size).toBe(2)
  })

  it.each<[string, JSONSchemaInput]>([
    [
      'ranges that overlap',
      {
        type: 'integer',
        oneOf: [
          { minimum: 0, maximum: 10 },
          { minimum: 5, maximum: 20 },
        ],
      },
    ],
    [
      'multiples that coincide',
      { type: 'integer', minimum: 1, maximum: 60, oneOf: [{ multipleOf: 3 }, { multipleOf: 5 }] },
    ],
    [
      'string lengths that overlap',
      { type: 'string', oneOf: [{ maxLength: 5 }, { minLength: 4 }] },
    ],
    ['enums that share a value', { oneOf: [{ enum: ['a', 'b', 'c'] }, { enum: ['c', 'd'] }] }],
    [
      'referenced branches',
      {
        oneOf: [{ $ref: '#/$defs/a' }, { $ref: '#/$defs/b' }],
        $defs: {
          a: { type: 'object', properties: { t: { const: 1 }, x: string }, required: ['t'] },
          b: { type: 'object', properties: { t: { const: 2 }, y: integer }, required: ['t'] },
        },
      },
    ],
    [
      'a branch that is a oneOf itself',
      {
        oneOf: [
          { type: 'null' },
          { oneOf: [{ type: 'string', maxLength: 3 }, { type: 'integer' }] },
        ],
      },
    ],
  ])('finds an exclusive value for %s', (_name, schema) => {
    expectValidFixtures(schema)
  })

  it('never takes the value that two enums share', () => {
    const values = expectValidFixtures({ oneOf: [{ enum: ['a', 'b', 'c'] }, { enum: ['c', 'd'] }] })

    expect(new Set(values)).toEqual(new Set(['a', 'b', 'd']))
  })
})

describe('anyOf', () => {
  it('combines the chosen branch with the type next to it', () => {
    const values = expectValidFixtures({
      type: 'string',
      anyOf: [{ minLength: 8 }, { pattern: '^[a-c]{2}$' }],
    })

    for (const value of values) expect(value).toMatch(/^([a-c]{2}|.{8,})$/)
  })

  it('combines the chosen branch with the properties next to it', () => {
    const values = expectValidFixtures({
      type: 'object',
      properties: { a: string, b: integer },
      anyOf: [{ required: ['a'] }, { required: ['b'] }],
    })

    for (const value of values) expect(keysOf(value)).toEqual(['a', 'b'])
  })

  it('chooses in an anyOf and a oneOf that stand side by side', () => {
    const values = expectValidFixtures({
      type: 'object',
      properties: { a: string, b: string, c: integer, d: integer },
      anyOf: [{ required: ['a'] }, { required: ['b'] }],
      oneOf: [{ required: ['c'] }, { required: ['d'] }],
    }) as Fixture[]

    for (const value of values) expect('c' in value).not.toBe('d' in value)
  })

  it('reaches every branch', () => {
    const values = expectValidFixtures({
      type: 'object',
      anyOf: [
        { properties: { k: { const: 1 }, a: string }, required: ['k', 'a'] },
        { properties: { k: { const: 2 }, b: integer }, required: ['k', 'b'] },
        { properties: { k: { const: 3 }, c: boolean }, required: ['k', 'c'] },
      ],
    }) as Fixture[]

    expect(new Set(values.map((value) => value.k))).toEqual(new Set([1, 2, 3]))
  })

  it('treats an anyOf or oneOf with one branch as that branch', () => {
    const branch: JSONSchemaInput = {
      type: 'object',
      properties: { id: integer, name: string },
      required: ['id'],
    }

    expect(fixtures({ anyOf: [branch] })).toEqual(fixtures(branch))
    expect(fixtures({ oneOf: [branch], description: 'wrapped' })).toEqual(fixtures(branch))
    expectValidFixtures({ type: 'object', oneOf: [branch], not: { required: ['name'] } })
  })

  it('generates a union inside a union', () => {
    const values = expectValidFixtures({
      anyOf: [{ anyOf: [{ type: 'string' }, { type: 'boolean' }] }, { type: 'integer' }],
    })

    expect(new Set(values.map((value) => typeof value)).size).toBeGreaterThan(1)
  })
})

describe('not', () => {
  it('leaves out a property that must not be there', () => {
    const one = expectValidFixtures({
      type: 'object',
      properties: { a: string, b: string },
      not: { required: ['a'] },
    })
    const oneOfTwo = expectValidFixtures({
      type: 'object',
      properties: { a: string, b: string },
      required: ['a'],
      not: { required: ['a', 'b'] },
    })
    const neither = expectValidFixtures({
      type: 'object',
      properties: { a: string, b: string, c: string },
      not: { anyOf: [{ required: ['a'] }, { required: ['b'] }] },
    })

    for (const value of one) expect(keysOf(value)).toEqual(['b'])
    for (const value of oneOfTwo) expect(keysOf(value)).toEqual(['a'])
    for (const value of neither) expect(keysOf(value)).toEqual(['c'])
  })

  it('takes the forbidden values out of an enum', () => {
    const constant = expectValidFixtures({ enum: ['a', 'b', 'c'], not: { const: 'b' } })
    const several = expectValidFixtures({
      type: 'string',
      enum: ['a', 'b', 'c', 'd'],
      not: { enum: ['a', 'd'] },
    })

    expect(new Set(constant)).toEqual(new Set(['a', 'c']))
    expect(new Set(several)).toEqual(new Set(['b', 'c']))
  })

  it('chooses a type that is allowed', () => {
    const listed = expectValidFixtures({
      type: ['string', 'integer', 'boolean'],
      not: { type: 'string' },
    })
    const alternatives = expectValidFixtures({
      type: ['string', 'integer', 'boolean'],
      not: { anyOf: [{ type: 'string' }, { type: 'boolean' }] },
    })
    const untyped = expectValidFixtures({
      type: 'object',
      properties: { v: { not: { type: 'string' } }, w: { not: { type: ['string', 'number'] } } },
      required: ['v', 'w'],
    }) as Fixture[]

    expect(new Set(listed.map((value) => typeof value))).toEqual(new Set(['number', 'boolean']))
    for (const value of alternatives) expect(value).toBeTypeOf('number')
    for (const { v, w } of untyped) {
      expect(v).not.toBeTypeOf('string')
      expect(['string', 'number']).not.toContain(typeof w)
    }
  })

  it('gives a property a value that the negated schema rejects', () => {
    const values = expectValidFixtures({
      type: 'object',
      properties: { kind: { enum: ['a', 'b', 'c'] } },
      required: ['kind'],
      not: { properties: { kind: { const: 'a' } } },
    }) as Fixture[]

    expect(new Set(values.map((value) => value.kind))).toEqual(new Set(['b', 'c']))
  })

  it('finds the values that are left of a type with few values', () => {
    const integers = expectValidFixtures({
      type: 'integer',
      minimum: 0,
      maximum: 3,
      not: { enum: [0, 1, 2] },
    })
    const bounded = expectValidFixtures({
      type: 'integer',
      exclusiveMinimum: 0,
      exclusiveMaximum: 50,
      multipleOf: 7,
      not: { maximum: 40 },
    })
    const booleans = expectValidFixtures({ type: 'boolean', not: { const: true } })

    expect(new Set(integers)).toEqual(new Set([3]))
    expect(new Set(bounded)).toEqual(new Set([42, 49]))
    expect(new Set(booleans)).toEqual(new Set([false]))
  })

  it.each<[string, JSONSchemaInput]>([
    ['a pattern', { type: 'string', not: { pattern: '^a' } }],
    ['a multiple', { type: 'integer', minimum: 0, maximum: 100, not: { multipleOf: 2 } }],
    ['a lower limit', { type: 'integer', minimum: 0, maximum: 100, not: { minimum: 10 } }],
    ['an upper limit', { type: 'number', not: { exclusiveMaximum: 900 } }],
    ['a length', { type: 'string', not: { minLength: 3 } }],
    ['a size', { type: 'array', items: integer, not: { maxItems: 4 } }],
    [
      'a limit without a type',
      { type: 'object', properties: { n: { not: { minimum: 5 } } }, required: ['n'] },
    ],
  ])('stays outside %s', (_name, schema) => {
    expectValidFixtures(schema)
  })
})

describe('object keywords', () => {
  it('leaves out a property whose schema is false', () => {
    for (const value of expectValidFixtures({
      type: 'object',
      properties: { a: string, b: false },
    })) {
      expect(keysOf(value)).toEqual(['a'])
    }
  })

  it('adds properties up to minProperties', () => {
    const declared = expectValidFixtures({
      type: 'object',
      properties: { a: string },
      minProperties: 3,
    })
    const alone = expectValidFixtures({ type: 'object', minProperties: 2 })
    const closed = expectValidFixtures({
      type: 'object',
      properties: { a: string, b: integer },
      additionalProperties: false,
      minProperties: 2,
    })

    for (const value of declared) expect(keysOf(value)).toHaveLength(3)
    for (const value of alone) expect(keysOf(value)).toHaveLength(2)
    for (const value of closed) expect(keysOf(value)).toEqual(['a', 'b'])
  })

  it('gives an optional property without a type a value when minProperties needs it', () => {
    const values = expectValidFixtures({
      type: 'object',
      properties: { meta: {}, limit: { minimum: 3, maximum: 7 } },
      additionalProperties: false,
      minProperties: 2,
    }) as Fixture[]

    for (const value of values) {
      expect(keysOf(value)).toEqual(['meta', 'limit'])
      expect(value.limit).toBeTypeOf('number')
    }
  })

  it('drops optional properties down to maxProperties, never required ones', () => {
    const values = expectValidFixtures({
      type: 'object',
      properties: { a: string, b: string, c: string, d: string },
      required: ['c'],
      maxProperties: 2,
    })

    for (const value of values) expect(keysOf(value)).toEqual(['a', 'c'])
  })

  it('generates entries for a schema that only describes additional properties', () => {
    const values = expectValidFixtures({
      type: 'object',
      additionalProperties: { type: 'integer', minimum: 0 },
    })
    const sized = expectValidFixtures({
      type: 'object',
      additionalProperties: integer,
      minProperties: 4,
      maxProperties: 5,
    })

    for (const value of values) {
      expect(keysOf(value).length).toBeGreaterThanOrEqual(1)
      expect(keysOf(value).length).toBeLessThanOrEqual(3)
    }
    for (const value of sized) expect([4, 5]).toContain(keysOf(value).length)
  })

  it('generates property names that match patternProperties', () => {
    const single = expectValidFixtures({
      type: 'object',
      patternProperties: { '^x-[a-z]{3}$': integer },
      additionalProperties: false,
    })
    const open = expectValidFixtures({
      type: 'object',
      patternProperties: { '^s_': string },
    })
    const several = expectValidFixtures({
      type: 'object',
      patternProperties: { '^s_': string, '^n_': { type: 'number' } },
      additionalProperties: false,
      minProperties: 3,
    }) as Fixture[]

    for (const value of single) {
      expect(keysOf(value).length).toBeGreaterThan(0)
      for (const key of keysOf(value)) expect(key).toMatch(/^x-[a-z]{3}$/)
    }
    for (const value of open) {
      for (const key of keysOf(value)) expect(key).toMatch(/^s_/)
    }
    for (const value of several) {
      expect(keysOf(value).length).toBeGreaterThanOrEqual(3)
      for (const [key, item] of Object.entries(value)) {
        expect(item).toBeTypeOf(key.startsWith('s_') ? 'string' : 'number')
      }
    }
  })

  it('applies a pattern to a declared property that matches it', () => {
    const values = expectValidFixtures({
      type: 'object',
      properties: { s_a: { minLength: 6 } },
      required: ['s_a'],
      patternProperties: { '^s_': { type: 'string', maxLength: 8 } },
    }) as Fixture[]

    for (const value of values) expect((value.s_a as string).length).toBeGreaterThanOrEqual(6)
  })

  it('generates property names that satisfy propertyNames', () => {
    const pattern = expectValidFixtures({
      type: 'object',
      propertyNames: { pattern: '^[A-Z]{3}$' },
      additionalProperties: boolean,
    })
    const short = expectValidFixtures({
      type: 'object',
      propertyNames: { maxLength: 3 },
      minProperties: 2,
    })
    const listed = expectValidFixtures({
      type: 'object',
      propertyNames: { enum: ['a', 'b', 'c'] },
      additionalProperties: integer,
      minProperties: 2,
    })

    for (const value of pattern) expect(keysOf(value).join('')).toMatch(/^([A-Z]{3})+$/)
    for (const value of short) expect(keysOf(value).every((key) => key.length <= 3)).toBe(true)
    for (const value of listed) expect(keysOf(value).length).toBeGreaterThanOrEqual(2)
  })

  it('generates a required property that is not declared', () => {
    const free = expectValidFixtures({ type: 'object', required: ['a', 'b'] })
    const governed = expectValidFixtures({
      type: 'object',
      properties: { a: string },
      required: ['a', 'b'],
      additionalProperties: integer,
    }) as Fixture[]
    const empty = expectValidFixtures({
      type: 'object',
      properties: { meta: {}, other: true },
      required: ['meta', 'other'],
    })

    for (const value of free) expect(keysOf(value)).toEqual(['a', 'b'])
    for (const value of governed) expect(value.b).toBeTypeOf('number')
    for (const value of empty) expect(keysOf(value)).toEqual(['meta', 'other'])
  })

  it('respects unevaluatedProperties: false over allOf and over then', () => {
    const overAllOf = expectValidFixtures({
      type: 'object',
      allOf: [{ properties: { a: string }, required: ['a'] }, { properties: { b: integer } }],
      unevaluatedProperties: false,
      minProperties: 2,
    })
    const overThen = expectValidFixtures({
      type: 'object',
      properties: { k: { enum: [1, 2] } },
      required: ['k'],
      if: { properties: { k: { const: 1 } } },
      then: { properties: { one: string }, required: ['one'] },
      else: { properties: { two: integer }, required: ['two'] },
      unevaluatedProperties: false,
    }) as Fixture[]

    for (const value of overAllOf) expect(keysOf(value)).toEqual(['a', 'b'])
    for (const value of overThen)
      expect(keysOf(value)).toEqual(['k', value.k === 1 ? 'one' : 'two'])
  })

  it('leaves out what a member with unevaluatedProperties: false cannot see', () => {
    // The member does not see `extra`, which stands next to it: no valid object has it.
    const values = expectValidFixtures({
      type: 'object',
      properties: { extra: string },
      allOf: [{ properties: { id: integer }, required: ['id'], unevaluatedProperties: false }],
    })

    for (const value of values) expect(keysOf(value)).toEqual(['id'])
  })

  it('generates further properties from unevaluatedProperties in schema form', () => {
    const values = expectValidFixtures({
      type: 'object',
      properties: { a: string },
      unevaluatedProperties: boolean,
      minProperties: 3,
    }) as Fixture[]

    for (const value of values) {
      const { a, ...rest } = value
      expect(a).toBeTypeOf('string')
      expect(Object.values(rest).map((item) => typeof item)).toEqual(['boolean', 'boolean'])
    }
  })
})

describe('array keywords', () => {
  const count = (value: unknown, matches: (item: unknown) => boolean): number =>
    (value as unknown[]).filter(matches).length

  it('places an item that contains asks for', () => {
    const constant = expectValidFixtures({ type: 'array', contains: { const: 'x' } })
    const withItems = expectValidFixtures({
      type: 'array',
      items: { type: 'integer', minimum: 0, maximum: 100 },
      contains: { minimum: 90 },
      minItems: 3,
    })

    for (const value of constant) expect(value).toContain('x')
    for (const value of withItems)
      expect(count(value, (item) => (item as number) >= 90)).toBeGreaterThan(0)
  })

  it('makes exactly as many items match as minContains and maxContains allow', () => {
    const exactly = expectValidFixtures({
      type: 'array',
      items: integer,
      contains: { multipleOf: 7 },
      minContains: 2,
      maxContains: 2,
      minItems: 5,
    })
    const none = expectValidFixtures({
      type: 'array',
      items: { type: 'integer', minimum: 0, maximum: 5 },
      contains: { const: 3 },
      minContains: 0,
      maxContains: 0,
      minItems: 4,
    })

    for (const value of exactly) expect(count(value, (item) => (item as number) % 7 === 0)).toBe(2)
    for (const value of none) expect(value).not.toContain(3)
  })

  it('places the match where prefixItems and items allow it', () => {
    const values = expectValidFixtures({
      type: 'array',
      prefixItems: [string, integer],
      contains: boolean,
    }) as unknown[][]

    for (const value of values) {
      expect(value.slice(0, 2).map((item) => typeof item)).toEqual(['string', 'number'])
      expect(value.slice(2)).toContainEqual(expect.any(Boolean))
    }
  })

  it('places the matches of contains when they need a second pattern', () => {
    const values = expectValidFixtures({
      type: 'array',
      items: { type: 'string', pattern: '^[a-z]{3}$' },
      contains: { pattern: '^x' },
      minContains: 2,
      maxContains: 3,
      minItems: 5,
      maxItems: 7,
    }) as string[][]

    for (const value of values) {
      const matches = value.filter((item) => item.startsWith('x')).length
      expect(matches).toBeGreaterThanOrEqual(2)
      expect(matches).toBeLessThanOrEqual(3)
    }
  })

  it('lets one item satisfy two contains schemas where it has to', () => {
    // Room for one item only, which must be both at least 5 and even.
    const values = expectValidFixtures({
      type: 'array',
      items: { type: 'integer', minimum: 0, maximum: 10 },
      maxItems: 1,
      allOf: [{ contains: { minimum: 5 } }, { contains: { multipleOf: 2 } }],
    })

    for (const value of values) expect([[6], [8], [10]]).toContainEqual(value)
  })

  it('keeps items unique next to contains', () => {
    const values = expectValidFixtures({
      type: 'array',
      items: { enum: [1, 2, 3, 4] },
      uniqueItems: true,
      contains: { const: 4 },
      minItems: 3,
    }) as number[][]

    for (const value of values) expect(new Set(value).size).toBe(value.length)
  })

  it('generates no items beyond prefixItems where none are allowed', () => {
    const closedByItems = expectValidFixtures({
      type: 'array',
      prefixItems: [string, integer],
      items: false,
    })
    const closedByUnevaluated = expectValidFixtures({
      type: 'array',
      prefixItems: [string, integer],
      unevaluatedItems: false,
    })
    const none = expectValidFixtures({ type: 'array', items: false })

    for (const value of [...closedByItems, ...closedByUnevaluated]) expect(value).toHaveLength(2)
    for (const value of none) expect(value).toEqual([])
  })

  it('respects minItems and maxItems next to prefixItems', () => {
    const longer = expectValidFixtures({
      type: 'array',
      prefixItems: [string],
      items: integer,
      minItems: 4,
      maxItems: 5,
    })
    const shorter = expectValidFixtures({
      type: 'array',
      prefixItems: [string, integer, boolean],
      maxItems: 2,
    })

    for (const value of longer) expect([4, 5]).toContain((value as unknown[]).length)
    for (const value of shorter) expect(value).toHaveLength(2)
  })

  it('generates further items from unevaluatedItems in schema form', () => {
    const values = expectValidFixtures({
      type: 'array',
      prefixItems: [string],
      unevaluatedItems: boolean,
      minItems: 3,
    }) as unknown[][]

    for (const value of values) {
      expect(value.slice(1).every((item) => typeof item === 'boolean')).toBe(true)
    }
  })

  it('reads the draft-07 form of a tuple', () => {
    // Ajv is set up for draft 2020-12, which rejects `items` as a list: the validator judges.
    const closed = expectValidFixtures(
      { type: 'array', items: [string, integer], additionalItems: false },
      { judge: 'validator' },
    )
    const open = expectValidFixtures(
      { type: 'array', items: [string], additionalItems: boolean, minItems: 3 },
      { judge: 'validator' },
    ) as unknown[][]

    for (const value of closed) expect(value).toEqual([expect.any(String), expect.any(Number)])
    for (const [first, ...rest] of open) {
      expect(first).toBeTypeOf('string')
      expect(rest.map((item) => typeof item)).toEqual(['boolean', 'boolean'])
    }
  })

  it('generates differing items where uniqueItems says so and nothing says what they are', () => {
    const values = expectValidFixtures({
      type: 'array',
      minItems: 3,
      uniqueItems: true,
    }) as unknown[][]

    for (const value of values) expect(new Set(value).size).toBe(value.length)
  })
})

describe('multipleOf', () => {
  it('generates multiples inside the bounds', () => {
    const plain = expectValidFixtures({ type: 'integer', multipleOf: 7 })
    const bounded = expectValidFixtures({
      type: 'integer',
      minimum: 10,
      maximum: 50,
      multipleOf: 12,
    })
    const negative = expectValidFixtures({ type: 'integer', maximum: -1, multipleOf: 4 })

    for (const value of plain) expect((value as number) % 7).toBe(0)
    expect(new Set(bounded)).toEqual(new Set([12, 24, 36, 48]))
    for (const value of negative) expect(value).toBeLessThan(0)
  })

  it('finds the first multiple above a lower bound when there is no upper bound', () => {
    expect(new Set(expectValidFixtures({ type: 'integer', minimum: 1, multipleOf: 5000 }))).toEqual(
      new Set([5000]),
    )
  })

  it('leaves exclusive bounds out', () => {
    const values = expectValidFixtures({
      type: 'number',
      exclusiveMinimum: 1,
      exclusiveMaximum: 2.5,
      multipleOf: 0.5,
    })

    expect(new Set(values)).toEqual(new Set([1.5, 2]))
  })

  it('generates steps that are exact in binary as they are', () => {
    const values = expectValidFixtures({ type: 'number', minimum: 0, maximum: 3, multipleOf: 0.25 })

    for (const value of values) expect(Number.isInteger((value as number) * 4)).toBe(true)
    expect(new Set(values).size).toBeGreaterThan(5)
  })

  it('generates decimal steps without rounding errors', () => {
    // Ajv divides as floats and rejects 0.3 for a step of 0.1, so the validator judges.
    const tenths = expectValidFixtures(
      { type: 'number', minimum: 0, maximum: 1, multipleOf: 0.1 },
      { judge: 'validator' },
    )
    const cents = expectValidFixtures(
      { type: 'number', minimum: 0, maximum: 500, multipleOf: 0.01 },
      { judge: 'validator' },
    )

    for (const value of tenths) expect(String(value).length).toBeLessThanOrEqual(3)
    for (const value of cents) expect(String(value)).toMatch(/^\d+(\.\d{1,2})?$/)
    expect(new Set(tenths).size).toBeGreaterThan(5)
  })

  it('generates the integers among the multiples of a fraction', () => {
    const values = expectValidFixtures({
      type: 'integer',
      minimum: 1,
      maximum: 20,
      multipleOf: 1.5,
    })

    for (const value of values) expect((value as number) % 3).toBe(0)
  })

  it('reads the draft-04 form of an exclusive bound', () => {
    // Ajv is set up for draft 2020-12, where the keyword is a number: the validator judges.
    const values = expectValidFixtures(
      { type: 'integer', minimum: 5, exclusiveMinimum: true, maximum: 8, exclusiveMaximum: true },
      { judge: 'validator' },
    )

    expect(new Set(values)).toEqual(new Set([6, 7]))
  })

  it('takes the stricter of an inclusive and an exclusive bound', () => {
    const values = expectValidFixtures({
      type: 'integer',
      minimum: 0,
      exclusiveMinimum: 5,
      maximum: 9,
      exclusiveMaximum: 20,
    })

    for (const value of values) expect([6, 7, 8, 9]).toContain(value)
  })
})

describe('strings', () => {
  it('generates the formats that Ajv asserts', () => {
    const formats = ['date-time', 'date', 'time', 'email', 'uri', 'uuid', 'ipv4', 'ipv6']
    const values = expectValidFixtures({
      type: 'object',
      properties: Object.fromEntries(formats.map((format) => [format, { type: 'string', format }])),
      required: formats,
    }) as Fixture[]

    for (const value of values) {
      expect(value['date-time']).toMatch(/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/)
      expect(value.time).toMatch(/^\d\d:\d\d:\d\dZ$/)
    }
  })

  it('satisfies two patterns at once', () => {
    const values = expectValidFixtures({
      allOf: [
        { type: 'string', pattern: '^user-' },
        { type: 'string', pattern: '\\d{2}$', minLength: 10 },
      ],
    })

    for (const value of values) expect(value).toMatch(/^user-.*\d{2}$/)
  })

  it('fits a pattern into length bounds', () => {
    const bounded = expectValidFixtures({
      type: 'string',
      pattern: '^[a-z]{2,10}$',
      minLength: 5,
      maxLength: 8,
    })
    const prefix = expectValidFixtures({ type: 'string', pattern: '^id-', minLength: 12 })
    const suffix = expectValidFixtures({ type: 'string', pattern: '\\.json$', minLength: 12 })

    for (const value of bounded) expect(value).toMatch(/^[a-z]{5,8}$/)
    for (const value of prefix) expect(value).toMatch(/^id-.{9,}$/)
    for (const value of suffix) expect(value).toMatch(/^.{7,}\.json$/)
  })

  it.each<[string, JSONSchemaInput]>([
    ['an open quantifier', { pattern: '^[a-c]+$', minLength: 6, maxLength: 8 }],
    ['several quantifiers', { pattern: '^[A-Z][a-z]+ [A-Z][a-z]+$', minLength: 14, maxLength: 14 }],
    ['a repeated group', { pattern: '^([a-z]{2,4}-)+[a-z]+$', minLength: 15, maxLength: 20 }],
    ['a maximum alone', { pattern: '^[a-z]+-?[a-z]*$', maxLength: 3 }],
    [
      'members of an allOf',
      { allOf: [{ minLength: 6 }, { maxLength: 8 }, { pattern: '^[a-c]+$' }] },
    ],
  ])('keeps to the length limits next to a pattern with %s', (_name, schema) => {
    expectValidFixtures({ type: 'string', ...schema })
  })

  it.each<[string, JSONSchemaInput]>([
    ['a prefix inside a fixed length', { allOf: [{ pattern: '^[a-z]{3}$' }, { pattern: '^x' }] }],
    ['a suffix inside a fixed length', { allOf: [{ pattern: '^[a-z]{3}$' }, { pattern: 'q$' }] }],
    [
      'three patterns',
      { allOf: [{ pattern: '^a' }, { pattern: 'z$' }, { pattern: '^[a-z]{5,}$' }] },
    ],
    ['a date', { format: 'date', pattern: '^\\d{4}-\\d{2}-\\d{2}$' }],
    ['a URI with a given scheme', { format: 'uri', pattern: '^https://' }],
    ['an address in a given domain', { format: 'email', pattern: '@example\\.com$' }],
  ])('satisfies several demands on one string: %s', (_name, schema) => {
    expectValidFixtures({ type: 'string', ...schema })
  })
})

describe('enum and const', () => {
  it('chooses among all the members of an enum, whatever their type', () => {
    const members = [null, { a: 1 }, [1, 2], 'x', 3]
    const values = expectValidFixtures({ enum: members })

    for (const member of members) expect(values).toContainEqual(member)
    expect(generateFromJsonSchema({ enum: [null] }, { seed: 1 })).toBe(null)
    expect(generateFromJsonSchema({ const: null }, { seed: 1 })).toBe(null)
  })

  it('leaves out the members that the rest of the schema rejects', () => {
    const values = expectValidFixtures({ type: 'string', enum: [1, 'a', null, 'b'] })

    expect(new Set(values)).toEqual(new Set(['a', 'b']))
  })

  it('generates a const of any type', () => {
    const value = { a: [1, { b: 2 }] }

    expect(expectValidFixtures({ const: value })[0]).toEqual(value)
    expect(expectValidFixtures({ const: [1, 'two', null] })[0]).toEqual([1, 'two', null])
  })

  it('hands out a copy, so that a fixture shares nothing with the schema', () => {
    const constant = { list: [1, 2], nested: { deep: { on: true } } }
    const member = { tags: ['a'] }
    const schema: JSONSchemaInput = {
      type: 'object',
      properties: { fixed: { const: constant }, chosen: { enum: [member, [member]] } },
      required: ['fixed', 'chosen'],
    }
    const before = JSON.stringify(schema)

    for (const seed of SEEDS) {
      const value = generateFromJsonSchema(schema, { seed }) as {
        fixed: typeof constant
        chosen: typeof member | (typeof member)[]
      }
      expect(value.fixed).toEqual(constant)
      expect(value.fixed).not.toBe(constant)
      expect(value.fixed.nested.deep).not.toBe(constant.nested.deep)
      // Mutating the fixture must leave the schema alone.
      value.fixed.list.push(3)
      value.fixed.nested.deep.on = false
      const chosen = Array.isArray(value.chosen) ? value.chosen[0] : value.chosen
      expect(chosen).not.toBe(member)
      chosen?.tags.push('b')
    }

    expect(JSON.stringify(schema)).toBe(before)
  })
})

describe('types', () => {
  it('chooses among the types of a list', () => {
    const values = expectValidFixtures({
      type: ['string', 'integer', 'boolean'],
      minLength: 3,
      minimum: 5,
    })

    expect(new Set(values.map((value) => typeof value))).toEqual(
      new Set(['string', 'number', 'boolean']),
    )
  })

  it('generates an object for a schema that only has properties, as before', () => {
    expect(
      generateFromJsonSchema({ properties: { a: integer }, required: ['a'] }, { seed: 1 }),
    ).toEqual({
      a: expect.any(Number),
    })
  })

  it('generates nothing for a schema that names no type, unless a value is required', () => {
    expect(generateFromJsonSchema({}, { seed: 1 })).toBeUndefined()
    expect(generateFromJsonSchema({ minLength: 3 }, { seed: 1 })).toBeUndefined()
    // In a required property the keywords tell the type.
    const values = expectValidFixtures({
      type: 'object',
      properties: {
        text: { minLength: 3, maxLength: 5 },
        amount: { minimum: 2, maximum: 4 },
        list: { minItems: 2, items: boolean },
        map: { minProperties: 1 },
        optional: { minLength: 3 },
      },
      required: ['text', 'amount', 'list', 'map'],
    }) as Fixture[]

    for (const value of values) {
      expect(value).toMatchObject({
        text: expect.any(String),
        amount: expect.any(Number),
        list: expect.any(Array),
        map: expect.any(Object),
      })
      expect(value).not.toHaveProperty('optional')
    }
  })
})

// Schemas for which the generator is known to produce invalid fixtures. Each is
// satisfiable, and each test would pass if the limit were lifted: they are skipped,
// not deleted, so that the limits stay written down next to the tests.
describe('known limits', () => {
  // `flattenSchema` folds `unevaluatedProperties` of a member into the schema around
  // it when the member has branches of its own (`anyOf`, `oneOf`, `if`,
  // `dependentSchemas`): it cannot tell what those evaluate. The member then no
  // longer forbids the properties that stand next to it, here `extra`.
  it.skip('a member that closes itself with unevaluatedProperties and has branches', () => {
    expectValidFixtures({
      type: 'object',
      properties: { extra: string },
      allOf: [
        {
          properties: { id: integer },
          required: ['id'],
          anyOf: [{ properties: { a: { type: 'null' } } }, { properties: { b: { type: 'null' } } }],
          unevaluatedProperties: false,
        },
      ],
    })
  })

  // The same limit through `dependentSchemas`: once `name` is there, `kind` is not
  // allowed any more, but it is generated.
  it.skip('a dependent schema that closes itself and has dependentSchemas of its own', () => {
    expectValidFixtures({
      type: 'object',
      properties: { name: integer, kind: string },
      dependentSchemas: {
        name: {
          properties: { name: {} },
          unevaluatedProperties: false,
          dependentSchemas: { name: { maxProperties: 2 } },
        },
      },
    })
  })

  // A `not` is turned into something to generate for `required`, `properties`, `type`,
  // `anyOf` and the numeric and size limits. Failing this one takes a property that the
  // negated schema does not know, which nothing here derives.
  it.skip('a not that only an unevaluated property can fail', () => {
    expectValidFixtures({
      type: 'object',
      properties: { tag: false },
      not: { properties: {}, unevaluatedProperties: false },
    })
  })

  // A `not` around a `pattern` is left to further attempts with other random strings.
  // The strings of the engine are lower-case letters, which this pattern always matches.
  it.skip('a not around a pattern that every generated string matches', () => {
    expectValidFixtures({ type: 'string', not: { pattern: '^[a-z]+$' } })
  })
})
