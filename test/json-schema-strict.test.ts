/**
 * The two modes of `generateFromJsonSchema`.
 *
 * By default the schema never makes it throw: what it cannot read or satisfy is
 * generated as well as possible. With `strict: true` it throws instead, before
 * generating for what it cannot read, and after generating if the value is not
 * valid.
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { type JSONSchemaInput, defineScenario, generateFromJsonSchema } from '../src/index'
import { SEEDS, expectValidFixtures } from './helpers/json-schema'

afterEach(() => {
  vi.restoreAllMocks()
})

/** The message of the error that generating `schema` in strict mode throws. */
function problemsOf(schema: JSONSchemaInput, schemas?: Record<string, JSONSchemaInput>): string {
  try {
    generateFromJsonSchema(schema, { strict: true, schemas })
  } catch (error) {
    return (error as Error).message
  }
  throw new Error('strict mode did not throw')
}

describe('strict: what is reported before generating', () => {
  it('reports a keyword that the generator does not read, with its place', () => {
    const message = problemsOf({
      type: 'object',
      nullable: true,
      properties: {
        node: { $dynamicRef: '#node' },
        list: { type: 'array', items: { anyOf: [{ example: 1 }, { type: 'string' }] } },
        'odd/na~me': { discriminator: { propertyName: 'kind' } },
      },
    })

    expect(message).toContain('fixture-gen: the JSON Schema has 4 problem(s)')
    expect(message).toContain('\n  - #: unsupported keyword "nullable"')
    expect(message).toContain('\n  - #/properties/node: unsupported keyword "$dynamicRef"')
    expect(message).toContain(
      '\n  - #/properties/list/items/anyOf/0: unsupported keyword "example"',
    )
    // The place is a JSON Pointer, so "/" and "~" in a name are escaped.
    expect(message).toContain('\n  - #/properties/odd~1na~0me: unsupported keyword "discriminator"')
  })

  it('reports a format that has no generator', () => {
    const message = problemsOf({
      type: 'object',
      properties: {
        host: { type: 'string', format: 'hostname' },
        mail: { type: 'string', format: 'email' },
        when: { type: 'string', format: 'date-time' },
      },
    })

    expect(message).toContain('1 problem(s)')
    expect(message).toContain('#/properties/host: no generator for format "hostname"')
  })

  it('reports a $ref that cannot be resolved, as it was written', () => {
    const message = problemsOf({
      type: 'object',
      properties: {
        other: { $ref: 'missing.schema.json#/$defs/id' },
        local: { $ref: '#/$defs/nowhere' },
        fine: { $ref: '#/$defs/there' },
      },
      $defs: { there: { type: 'string' } },
    })

    expect(message).toContain('2 problem(s)')
    expect(message).toContain(
      '#/properties/other: cannot resolve $ref "missing.schema.json#/$defs/id"',
    )
    expect(message).toContain('#/properties/local: cannot resolve $ref "#/$defs/nowhere"')
  })

  it('follows references, also into other documents, and names the place there', () => {
    const message = problemsOf(
      {
        type: 'object',
        properties: {
          local: { $ref: '#/$defs/item' },
          remote: { $ref: 'common.schema.json#/$defs/money' },
          whole: { $ref: 'common.schema.json' },
        },
        $defs: { item: { type: 'array', items: { formatMaximum: '2030' } } },
      },
      {
        'common.schema.json': {
          deprecatedSince: 2,
          $defs: {
            money: {
              type: 'object',
              properties: { amount: { type: 'number', precision: 2 }, unit: { $ref: '#/$defs/u' } },
            },
            u: { enum: ['EUR'], enumNames: ['Euro'] },
          },
        },
      },
    )

    expect(message).toContain('#/$defs/item/items: unsupported keyword "formatMaximum"')
    expect(message).toContain(
      'common.schema.json#/$defs/money/properties/amount: unsupported keyword "precision"',
    )
    expect(message).toContain('common.schema.json#/$defs/u: unsupported keyword "enumNames"')
    expect(message).toContain('common.schema.json#: unsupported keyword "deprecatedSince"')
    expect(message).toContain('4 problem(s)')
  })

  it('reports each problem once, however often its schema is referred to', () => {
    const message = problemsOf({
      type: 'object',
      properties: {
        a: { $ref: '#/$defs/node' },
        b: { $ref: '#/$defs/node' },
        c: { type: 'array', items: { $ref: '#/$defs/node' } },
      },
      $defs: {
        node: { type: 'object', properties: { next: { $ref: '#/$defs/node' } }, unknown: 1 },
      },
    })

    expect(message).toContain('1 problem(s)')
    expect(message).toContain('#/$defs/node: unsupported keyword "unknown"')
  })

  it('does not look into definitions that nothing refers to, nor into data', () => {
    const schema: JSONSchemaInput = {
      type: 'object',
      properties: {
        used: { $ref: '#/$defs/used' },
        fixed: { const: { nullable: true, $ref: 'not-a-reference' } },
        chosen: { enum: [{ discriminator: 1 }], default: { anything: 1 }, examples: [{ goes: 1 }] },
      },
      required: ['used', 'fixed', 'chosen'],
      $defs: { used: { type: 'integer' }, unused: { nullable: true, $ref: 'nowhere.json' } },
    }

    expect(generateFromJsonSchema(schema, { seed: 1, strict: true })).toEqual({
      used: expect.any(Number),
      fixed: { nullable: true, $ref: 'not-a-reference' },
      chosen: { discriminator: 1 },
    })
  })

  it('accepts annotations and keywords that start with x-', () => {
    const schema: JSONSchemaInput = {
      $schema: 'https://json-schema.org/draft/2020-12/schema',
      $id: 'https://example.com/annotated.json',
      $anchor: 'top',
      $comment: 'a comment',
      title: 'Annotated',
      description: 'Only annotations next to the type',
      default: 'x',
      examples: ['y'],
      deprecated: false,
      readOnly: true,
      writeOnly: false,
      contentEncoding: 'base64',
      contentMediaType: 'image/png',
      contentSchema: { anything: 'is data here' },
      'x-internal': { nullable: true },
      $defs: {},
      definitions: {},
      type: 'string',
    }

    expect(generateFromJsonSchema(schema, { seed: 1, strict: true })).toBeTypeOf('string')
  })

  it('reads the draft-07 keyword forms without complaint', () => {
    const schema: JSONSchemaInput = {
      type: 'object',
      properties: {
        pair: {
          type: 'array',
          items: [{ type: 'string' }, { type: 'integer' }],
          additionalItems: false,
        },
        a: { type: 'integer' },
      },
      required: ['pair', 'a'],
      dependencies: { a: ['pair'] },
      definitions: { unused: {} },
    }

    expect(generateFromJsonSchema(schema, { seed: 1, strict: true })).toEqual({
      pair: [expect.any(String), expect.any(Number)],
      a: expect.any(Number),
    })
  })

  it('does not warn, since it throws', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})

    expect(() =>
      generateFromJsonSchema({ $ref: 'strict-does-not-warn.json' }, { seed: 1, strict: true }),
    ).toThrow(/cannot resolve \$ref "strict-does-not-warn\.json"/)
    expect(warn).not.toHaveBeenCalled()
  })
})

describe('strict: the generated value', () => {
  const unsatisfiable: [string, JSONSchemaInput][] = [
    ['limits that contradict each other', { type: 'integer', minimum: 5, maximum: 1 }],
    ['a type that is ruled out', { type: 'string', not: { type: 'string' } }],
    ['an empty enum', { enum: [] }],
    [
      'a required property that is forbidden',
      { type: 'object', properties: { a: false }, required: ['a'] },
    ],
    [
      'a recursion without an end',
      { type: 'object', properties: { next: { $ref: '#' } }, required: ['next'] },
    ],
    ['no multiple in the range', { type: 'integer', minimum: 1, maximum: 4, multipleOf: 5 }],
  ]

  it.each(unsatisfiable)('throws when no valid value could be generated: %s', (_name, schema) => {
    expect(() => generateFromJsonSchema(schema, { seed: 1, strict: true })).toThrow(
      'fixture-gen: no value that satisfies the JSON Schema could be generated (strict mode)',
    )
  })

  it.each(unsatisfiable)('does not throw for the same schema by default: %s', (_name, schema) => {
    for (const seed of SEEDS) expect(() => generateFromJsonSchema(schema, { seed })).not.toThrow()
  })

  it('does not throw for schemas that are fine', () => {
    const schemas: JSONSchemaInput[] = [
      { type: 'string', format: 'uuid' },
      {},
      true as unknown as JSONSchemaInput,
      {
        type: 'object',
        properties: { kind: { enum: ['a', 'b'] }, x: { type: 'string' } },
        required: ['kind'],
        allOf: [{ if: { properties: { kind: { const: 'a' } } }, then: { required: ['x'] } }],
        unevaluatedProperties: false,
      },
      { oneOf: [{ type: 'number' }, { type: 'integer' }] },
      { type: 'array', items: { type: 'integer' }, contains: { multipleOf: 5 }, minContains: 2 },
      {
        type: 'object',
        propertyNames: { pattern: '^[a-z]+$' },
        minProperties: 2,
        not: { required: ['x'] },
      },
    ]

    for (const schema of schemas) {
      for (const seed of SEEDS) {
        expect(() => generateFromJsonSchema(schema, { seed, strict: true })).not.toThrow()
      }
    }
  })

  it('generates what the default mode generates', () => {
    const schema: JSONSchemaInput = {
      type: 'object',
      properties: { a: { type: 'string' }, b: { type: 'integer' }, c: { type: 'boolean' } },
      oneOf: [{ required: ['a'] }, { required: ['b'] }],
      minProperties: 2,
    }

    for (const seed of SEEDS) {
      expect(generateFromJsonSchema(schema, { seed, strict: true })).toEqual(
        generateFromJsonSchema(schema, { seed }),
      )
    }
    expectValidFixtures(schema)
  })

  it('checks the value in the scenarios that generate valid data only', () => {
    const schema: JSONSchemaInput = { type: 'integer', minimum: 5, maximum: 1 }
    const strict = (scenario?: string) => () =>
      generateFromJsonSchema(schema, { seed: 1, strict: true, scenario })

    for (const scenario of [undefined, 'happy-path', 'boundary-min', 'boundary-max']) {
      expect(strict(scenario), `scenario ${scenario}`).toThrow(/no value that satisfies/)
    }
    // These generate incomplete or invalid data on purpose.
    for (const scenario of ['empty-state', 'invalid', 'missing-subtree']) {
      expect(strict(scenario), `scenario ${scenario}`).not.toThrow()
    }
  })

  it('checks what a user-defined scenario is based on, not what it changes', () => {
    defineScenario('strict-test/negative', { extends: 'boundary-min', n: -1 })
    const schema: JSONSchemaInput = {
      type: 'object',
      properties: { n: { type: 'integer', minimum: 3 } },
      required: ['n'],
    }

    expect(
      generateFromJsonSchema(schema, { seed: 1, strict: true, scenario: 'strict-test/negative' }),
    ).toEqual({ n: -1 })
  })

  it('leaves overrides and refine to the caller', () => {
    const schema: JSONSchemaInput = {
      type: 'object',
      properties: { n: { type: 'integer', minimum: 3 }, s: { type: 'string' } },
      required: ['n', 's'],
    }

    expect(
      generateFromJsonSchema(schema, { seed: 1, strict: true, overrides: { n: 'not a number' } }),
    ).toMatchObject({ n: 'not a number' })
    expect(
      generateFromJsonSchema(schema, { seed: 1, strict: true, refine: () => ({ s: undefined }) }),
    ).toMatchObject({ s: undefined })
  })

  it('reports the problems of the schema before it looks at any value', () => {
    expect(() =>
      generateFromJsonSchema(
        { type: 'integer', minimum: 5, maximum: 1, nullable: true },
        { strict: true },
      ),
    ).toThrow(/unsupported keyword "nullable"/)
  })
})

describe('default mode: the schema never makes generation throw', () => {
  const malformed: [string, unknown][] = [
    [
      'required that is no list',
      { type: 'object', properties: { a: { type: 'string' } }, required: 'a' },
    ],
    ['properties that is no object', { type: 'object', properties: 5 }],
    ['a type that does not exist', { type: 'file' }],
    ['a list of types with junk', { type: ['string', 5, null] }],
    ['a pattern that is no regular expression', { type: 'string', pattern: '([a-z' }],
    [
      'a property pattern that is no regular expression',
      { type: 'object', patternProperties: { '(': {} }, minProperties: 1 },
    ],
    ['limits of the wrong type', { type: 'string', minLength: '3', maxLength: null }],
    ['limits that contradict each other', { type: 'number', minimum: 2, exclusiveMaximum: 2 }],
    ['lengths that contradict each other', { type: 'string', minLength: 9, maxLength: 2 }],
    ['sizes that contradict each other', { type: 'array', items: {}, minItems: 3, maxItems: 1 }],
    [
      'counts that are no counts',
      { type: 'array', contains: {}, minContains: -1, maxContains: 0.5 },
    ],
    ['a multipleOf of zero', { type: 'integer', multipleOf: 0 }],
    ['an empty anyOf', { anyOf: [] }],
    ['an empty oneOf next to a type', { type: 'string', oneOf: [] }],
    ['a oneOf that is no list', { oneOf: { type: 'string' } }],
    ['an allOf with junk', { allOf: [null, 5, 'x', { type: 'string' }] }],
    ['a $ref that is no string', { $ref: 5 }],
    ['a $ref that is no URI', { $ref: 'http://[bad' }],
    ['a reference to itself and nothing else', { $ref: '#' }],
    [
      'references in a circle',
      { $ref: '#/$defs/a', $defs: { a: { $ref: '#/$defs/b' }, b: { $ref: '#/$defs/a' } } },
    ],
    ['an enum that is no list', { enum: 'x' }],
    ['a not that is no schema', { type: 'string', not: 5 }],
    ['an if that is no schema', { type: 'string', if: 5, then: 'x', else: null }],
    [
      'dependents of the wrong type',
      {
        type: 'object',
        dependentRequired: { a: 'b' },
        dependentSchemas: { a: 5 },
        properties: { a: {} },
        required: ['a'],
      },
    ],
    [
      'a property called __proto__',
      JSON.parse(
        '{"type":"object","properties":{"__proto__":{"type":"string"}},"required":["__proto__"]}',
      ),
    ],
    ['null', null],
    ['a number', 7],
    ['an array', [{ type: 'string' }]],
  ]

  it.each(malformed)('%s', (_name, schema) => {
    vi.spyOn(console, 'warn').mockImplementation(() => {})

    for (const scenario of [undefined, 'boundary-min', 'boundary-max', 'empty-state', 'invalid']) {
      for (const seed of [0, 1, 2]) {
        expect(() =>
          generateFromJsonSchema(schema as JSONSchemaInput, { seed, scenario }),
        ).not.toThrow()
      }
    }
  })

  it('does not hang on sizes and nesting that no one can generate', () => {
    const nested = (depth: number): JSONSchemaInput =>
      Array.from({ length: depth }).reduce<JSONSchemaInput>(
        (schema) => ({ type: 'object', properties: { a: schema }, required: ['a'] }),
        { type: 'integer' },
      )
    const schemas: JSONSchemaInput[] = [
      { type: 'object', minProperties: 1e9 },
      { type: 'array', contains: { const: 1 }, minContains: 1e9 },
      { type: 'array', prefixItems: [{}], items: { type: 'integer' }, minItems: 1e9 },
      { type: 'string', pattern: '^(a{1000000000}){1000000000}$' },
      nested(3000),
      { allOf: [nested(3000)] },
    ]
    const started = performance.now()

    for (const schema of schemas)
      expect(() => generateFromJsonSchema(schema, { seed: 1 })).not.toThrow()
    expect(performance.now() - started).toBeLessThan(5000)
  })

  it('gives up on a schema that nothing satisfies after a bounded number of attempts', () => {
    // Every level is unsatisfiable only because of the innermost one, so each level
    // would try again and again: the attempts are counted for the whole call.
    const impossible: JSONSchemaInput = {
      type: 'string',
      oneOf: [{ minLength: 1 }, { maxLength: 9 }],
      not: { type: 'string' },
    }
    const wrap = (schema: JSONSchemaInput): JSONSchemaInput => ({
      type: 'object',
      properties: { a: schema, b: schema },
      required: ['a', 'b'],
      oneOf: [{ required: ['a'] }, { required: ['b'] }],
    })
    const schema = [1, 2, 3, 4, 5, 6].reduce(wrap, impossible)
    const started = performance.now()

    expect(() => generateFromJsonSchema(schema, { seed: 1 })).not.toThrow()
    expect(performance.now() - started).toBeLessThan(2000)
  })
})
