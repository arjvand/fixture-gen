/**
 * The reproductions of issues #9 to #13, as the issues give them.
 *
 * Each schema is generated with 25 seeds, and Ajv says whether a fixture is
 * valid. The keywords of #13 have their own tests in
 * `json-schema-keywords.test.ts`; here is one schema for each row of its table.
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { type JSONSchemaInput, generateFromJsonSchema } from '../src/index'
import { SEEDS, expectValidFixtures } from './helpers/json-schema'

type Fixture = Record<string, unknown>

afterEach(() => {
  vi.restoreAllMocks()
})

describe('issue #9: allOf with a non-object member drops the parent object', () => {
  const schema: JSONSchemaInput = {
    type: 'object',
    properties: {
      kind: { enum: ['a', 'b'] },
      x: { type: 'string' },
    },
    required: ['kind'],
    allOf: [{ if: { properties: { kind: { const: 'a' } } }, then: { required: ['x'] } }],
  }

  it('generates an object with kind', () => {
    const value = generateFromJsonSchema(schema, { seed: 1 }) as Fixture

    expect(value).toBeTypeOf('object')
    expect(['a', 'b']).toContain(value.kind)
  })

  it('generates a valid instance for every seed', () => {
    const values = expectValidFixtures(schema) as Fixture[]

    expect(new Set(values.map((value) => value.kind))).toEqual(new Set(['a', 'b']))
  })

  it('keeps every member of a mixed allOf, not only the first', () => {
    const values = expectValidFixtures({
      allOf: [
        { type: 'object', properties: { a: { type: 'string' } }, required: ['a'] },
        { minProperties: 2 },
        { properties: { b: { type: 'integer', minimum: 7, maximum: 9 } }, required: ['b'] },
        { not: { required: ['c'] } },
      ],
    }) as Fixture[]

    for (const value of values) expect([7, 8, 9]).toContain(value.b)
  })
})

describe('issue #10: if / then / else', () => {
  it('requires what then requires when the discriminator matches', () => {
    // `x` is optional in `properties`: only the `then` of the block makes it required.
    const schema: JSONSchemaInput = {
      type: 'object',
      properties: { kind: { enum: ['a', 'b'] }, x: { type: 'string' }, y: { type: 'integer' } },
      required: ['kind'],
      maxProperties: 2,
      allOf: [
        { if: { properties: { kind: { const: 'a' } } }, then: { required: ['x'] } },
        { if: { properties: { kind: { const: 'b' } } }, then: { required: ['y'] } },
      ],
    }
    const values = expectValidFixtures(schema) as Fixture[]

    for (const value of values) {
      expect(Object.keys(value)).toEqual(value.kind === 'a' ? ['kind', 'x'] : ['kind', 'y'])
    }
  })

  it('does not include a value that else forbids', () => {
    const values = expectValidFixtures({
      type: 'object',
      properties: { kind: { enum: ['a', 'b'] }, x: { type: 'string' } },
      required: ['kind'],
      if: { properties: { kind: { const: 'a' } } },
      then: { required: ['x'] },
      else: { properties: { x: false } },
    }) as Fixture[]

    for (const value of values) expect('x' in value).toBe(value.kind === 'a')
  })
})

describe('issue #11: $ref to another document, and $ref siblings', () => {
  const common: JSONSchemaInput = {
    type: 'object',
    properties: { id: { $ref: '#/$defs/id' } },
    required: ['id'],
    $defs: { id: { type: 'string', pattern: '^common-\\d{3}$' } },
  }

  it('resolves "common.schema.json#/$defs/id" in that document, not in the local $defs', () => {
    const values = expectValidFixtures(
      {
        type: 'object',
        properties: { id: { $ref: 'common.schema.json#/$defs/id' } },
        required: ['id'],
        $defs: { id: { type: 'integer' } },
      },
      { schemas: { 'common.schema.json': common } },
    ) as Fixture[]

    for (const value of values) expect(value.id).toMatch(/^common-\d{3}$/)
  })

  it('resolves "common.schema.json" and "#"', () => {
    const values = expectValidFixtures(
      {
        type: 'object',
        properties: { whole: { $ref: 'common.schema.json' }, self: { $ref: '#' } },
        required: ['whole'],
      },
      { schemas: { 'common.schema.json': common } },
    ) as Fixture[]

    for (const value of values) {
      expect(value.whole).toEqual({ id: expect.stringMatching(/^common-\d{3}$/) })
      // The root again, in which the recursion ends: no `self` without end.
      expect(value.self).toEqual({ whole: { id: expect.any(String) } })
    }
  })

  it('finds a registered schema by its $id', () => {
    const values = expectValidFixtures(
      { $ref: 'https://example.com/common.schema.json#/$defs/id' },
      { schemas: [{ ...common, $id: 'https://example.com/common.schema.json' }] },
    )

    for (const value of values) expect(value).toMatch(/^common-\d{3}$/)
  })

  it('applies the keywords next to a $ref', () => {
    const values = expectValidFixtures({
      $ref: '#/$defs/base',
      required: ['x'],
      $defs: {
        base: {
          type: 'object',
          properties: { x: { type: 'string' }, y: { type: 'integer' } },
          maxProperties: 1,
        },
      },
    })

    for (const value of values) expect(Object.keys(value as object)).toEqual(['x'])
  })

  it('warns about a $ref that does not resolve, and throws in strict mode', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const schema: JSONSchemaInput = {
      type: 'object',
      properties: { id: { $ref: 'issue-11-missing.schema.json#/$defs/id' } },
      required: ['id'],
    }

    expect(generateFromJsonSchema(schema, { seed: 1 })).toHaveProperty('id')
    expect(warn).toHaveBeenCalledTimes(1)
    expect(warn.mock.calls[0]?.[0]).toContain('issue-11-missing.schema.json#/$defs/id')
    expect(() => generateFromJsonSchema(schema, { seed: 1, strict: true })).toThrow(
      /#\/properties\/id: cannot resolve \$ref "issue-11-missing\.schema\.json#\/\$defs\/id"/,
    )
  })
})

describe('issue #12: oneOf is generated like anyOf', () => {
  it('generates a number that is not an integer', () => {
    const schema: JSONSchemaInput = { oneOf: [{ type: 'number' }, { type: 'integer' }] }

    expect(Number.isInteger(generateFromJsonSchema(schema, { seed: 1 }))).toBe(false)
    for (const value of expectValidFixtures(schema)) expect(Number.isInteger(value)).toBe(false)
  })

  it('leaves a oneOf that is exclusive by its discriminator as it was', () => {
    const values = expectValidFixtures({
      oneOf: [
        {
          type: 'object',
          properties: { kind: { const: 'circle' }, r: { type: 'number' } },
          required: ['kind', 'r'],
        },
        {
          type: 'object',
          properties: { kind: { const: 'square' }, side: { type: 'number' } },
          required: ['kind', 'side'],
        },
      ],
    }) as Fixture[]

    expect(new Set(values.map((value) => value.kind))).toEqual(new Set(['circle', 'square']))
  })
})

describe('issue #13: keywords that were not read', () => {
  it.each<[string, JSONSchemaInput]>([
    [
      'if / then / else',
      {
        type: 'integer',
        minimum: 0,
        maximum: 100,
        if: { maximum: 50 },
        then: { multipleOf: 10 },
        else: { multipleOf: 25 },
      },
    ],
    ['not', { type: 'integer', minimum: 0, maximum: 3, not: { enum: [0, 3] } }],
    ['minProperties', { type: 'object', minProperties: 1 }],
    [
      'maxProperties',
      {
        type: 'object',
        properties: { a: {}, b: { type: 'null' }, c: { type: 'null' } },
        maxProperties: 1,
      },
    ],
    [
      'additionalProperties in schema form',
      { type: 'object', additionalProperties: { type: 'boolean' } },
    ],
    [
      'patternProperties',
      {
        type: 'object',
        patternProperties: { '^S_': { type: 'string' }, '^I_': { type: 'integer' } },
        additionalProperties: false,
        minProperties: 2,
      },
    ],
    [
      'propertyNames',
      { type: 'object', propertyNames: { pattern: '^[a-z]{2}$' }, minProperties: 2 },
    ],
    [
      'dependentRequired',
      {
        type: 'object',
        properties: { a: { type: 'null' } },
        required: ['a'],
        dependentRequired: { a: ['b'] },
      },
    ],
    [
      'dependentSchemas',
      {
        type: 'object',
        properties: { a: { type: 'null' }, b: {} },
        required: ['a'],
        dependentSchemas: { a: { properties: { b: { const: 1 } }, required: ['b'] } },
      },
    ],
    ['contains', { type: 'array', items: { type: 'integer' }, contains: { const: 7 } }],
    [
      'minContains / maxContains',
      {
        type: 'array',
        items: { enum: [1, 2] },
        contains: { const: 2 },
        minContains: 2,
        maxContains: 2,
        minItems: 4,
      },
    ],
    ['multipleOf', { type: 'integer', multipleOf: 9 }],
    [
      'unevaluatedProperties',
      {
        type: 'object',
        allOf: [{ properties: { a: { type: 'null' } } }],
        unevaluatedProperties: false,
        minProperties: 1,
      },
    ],
  ])('reads %s', (_keyword, schema) => {
    expectValidFixtures(schema)
  })

  it('no longer generates {} for an object that needs properties', () => {
    const needsOne = SEEDS.map((seed) =>
      generateFromJsonSchema({ type: 'object', minProperties: 1 }, { seed }),
    )
    const map = SEEDS.map((seed) =>
      generateFromJsonSchema(
        { type: 'object', additionalProperties: { type: 'boolean' } },
        { seed },
      ),
    )

    for (const value of [...needsOne, ...map])
      expect(Object.keys(value as object).length).toBeGreaterThan(0)
  })

  it('uses every pattern of patternProperties, with keys that match', () => {
    const values = expectValidFixtures({
      type: 'object',
      patternProperties: { '^S_': { type: 'string' }, '^I_': { type: 'integer' } },
      minProperties: 2,
    }) as Fixture[]

    for (const value of values) {
      const keys = Object.keys(value)
      expect(keys.some((key) => key.startsWith('S_'))).toBe(true)
      expect(keys.some((key) => key.startsWith('I_'))).toBe(true)
    }
  })

  it('reports a keyword that is not read when strict is set', () => {
    expect(() =>
      generateFromJsonSchema({ type: 'string', $dynamicRef: '#node' }, { seed: 1, strict: true }),
    ).toThrow(/#: unsupported keyword "\$dynamicRef"/)
  })
})
