/**
 * The options of `generate` with JSON Schema input that needs decisions while
 * generating: scenarios, `overrides`, field `generators`, the schema-wide
 * `generator` and `refine`. Also determinism, and `generateFromOpenApi`, which
 * reads its component schemas the same way.
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  type GenerateContext,
  type JSONSchemaInput,
  type OpenAPIObject,
  generateFromJsonSchema,
  generateFromOpenApi,
} from '../src/index'
import { SEEDS, judgeOf } from './helpers/json-schema'

type Fixture = Record<string, unknown>

/** A schema with a condition at the root and one inside, `contains`, a map and `multipleOf`. */
const ORDER: JSONSchemaInput = {
  type: 'object',
  properties: {
    kind: { enum: ['a', 'b'] },
    x: { type: 'string', minLength: 2, maxLength: 5 },
    n: { type: 'integer', minimum: 10, maximum: 20, multipleOf: 5 },
    tags: {
      type: 'array',
      items: { type: 'string' },
      contains: { const: 'vip' },
      minItems: 1,
      maxItems: 4,
    },
    meta: { type: 'object', additionalProperties: { type: 'boolean' } },
    nested: {
      type: 'object',
      properties: { deep: { type: 'integer' }, opt: { type: 'string' } },
      required: ['deep'],
      if: { required: ['opt'] },
      then: { properties: { deep: { minimum: 100 } } },
    },
  },
  required: ['kind', 'n', 'nested'],
  allOf: [
    {
      if: { properties: { kind: { const: 'a' } } },
      then: { required: ['x'] },
      else: { properties: { x: false } },
    },
  ],
  unevaluatedProperties: false,
}

const isValidOrder = judgeOf(ORDER)

afterEach(() => {
  vi.restoreAllMocks()
})

describe('scenarios', () => {
  it('generates valid data by default and in happy-path, and the same in both', () => {
    for (const seed of SEEDS) {
      const value = generateFromJsonSchema(ORDER, { seed })
      expect(isValidOrder(value), JSON.stringify(value)).toBe(true)
      expect(generateFromJsonSchema(ORDER, { seed, scenario: 'happy-path' })).toEqual(value)
    }
  })

  it('generates valid data at the limits in boundary-min and boundary-max', () => {
    for (const seed of SEEDS) {
      const min = generateFromJsonSchema(ORDER, { seed, scenario: 'boundary-min' }) as Fixture
      const max = generateFromJsonSchema(ORDER, { seed, scenario: 'boundary-max' }) as Fixture

      expect(isValidOrder(min), JSON.stringify(min)).toBe(true)
      expect(isValidOrder(max), JSON.stringify(max)).toBe(true)
      // The lowest and the highest multiple of 5 between 10 and 20.
      expect(min.n).toBe(10)
      expect(max.n).toBe(20)
      // An array that has to contain something is as short and as long as it may be.
      expect(min.tags).toEqual(['vip'])
      expect(max.tags).toHaveLength(4)
      expect(max.tags).toContain('vip')
      // The limit that `then` adds is a limit like any other.
      expect(min.nested).toEqual({ deep: 100, opt: '' })
    }
  })

  it('leaves out what is optional in empty-state, but not what a condition requires', () => {
    for (const seed of SEEDS) {
      const value = generateFromJsonSchema(ORDER, { seed, scenario: 'empty-state' }) as Fixture

      expect(Object.keys(value)).toEqual(
        value.kind === 'a' ? ['kind', 'x', 'n', 'nested'] : ['kind', 'n', 'nested'],
      )
      expect(value.nested).toEqual({ deep: expect.any(Number) })
    }
    expect(
      generateFromJsonSchema(
        { type: 'object', additionalProperties: { type: 'integer' } },
        { seed: 1, scenario: 'empty-state' },
      ),
    ).toEqual({})
    expect(
      generateFromJsonSchema(
        { type: 'array', items: { type: 'integer' }, contains: { const: 1 } },
        { seed: 1, scenario: 'empty-state' },
      ),
    ).toEqual([])
  })

  it('replaces nested objects by null in missing-subtree', () => {
    for (const seed of SEEDS) {
      const value = generateFromJsonSchema(ORDER, { seed, scenario: 'missing-subtree' }) as Fixture

      expect(value.nested).toBe(null)
      expect(value.kind).toBeDefined()
    }
  })

  it('generates a value of the wrong type in invalid', () => {
    expect(generateFromJsonSchema(ORDER, { seed: 1, scenario: 'invalid' })).toBe(null)
    expect(generateFromJsonSchema({ type: 'string' }, { seed: 1, scenario: 'invalid' })).toBe(42)
    // Also where the schema needs a decision before its type is known.
    expect(
      generateFromJsonSchema(
        { type: 'string', oneOf: [{ maxLength: 3 }, { minLength: 3 }] },
        { seed: 1, scenario: 'invalid' },
      ),
    ).toBe(42)
    expect(
      generateFromJsonSchema(
        { type: 'integer', not: { multipleOf: 2 } },
        { seed: 1, scenario: 'invalid' },
      ),
    ).toBe('not-a-number')
  })
})

describe('overrides and refine', () => {
  it('pins fields after generation', () => {
    const value = generateFromJsonSchema(ORDER, {
      seed: 1,
      overrides: { n: 15, extra: true },
    }) as Fixture

    expect(value).toMatchObject({ n: 15, extra: true, nested: { deep: expect.any(Number) } })
  })

  it('passes the generated record to refine', () => {
    const plain = generateFromJsonSchema(ORDER, { seed: 3 }) as Fixture
    const refined = generateFromJsonSchema(ORDER, {
      seed: 3,
      refine: (record) => ({ n: ((record as Fixture).n as number) + 1 }),
    })

    expect(refined).toEqual({ ...plain, n: (plain.n as number) + 1 })
  })
})

describe('field generators', () => {
  it('decides a condition by the value that a generator gave', () => {
    for (const seed of SEEDS) {
      const a = generateFromJsonSchema(ORDER, { seed, generators: { kind: () => 'a' } }) as Fixture
      const b = generateFromJsonSchema(ORDER, { seed, generators: { kind: () => 'b' } }) as Fixture

      expect(a).toMatchObject({ kind: 'a', x: expect.any(String) })
      expect(b.kind).toBe('b')
      expect(b).not.toHaveProperty('x')
      expect(isValidOrder(a) && isValidOrder(b)).toBe(true)
    }
  })

  it('reaches fields inside conditions, arrays and maps by their path', () => {
    const value = generateFromJsonSchema(ORDER, {
      seed: 1,
      generators: {
        x: () => 'own',
        'tags.*': ({ prng }) => `tag-${prng.int(0, 9)}`,
        'nested.opt': () => 'inside',
        'nested.deep': () => 250,
      },
    }) as Fixture & { tags: string[] }

    expect(value).toMatchObject({ kind: 'a', x: 'own', nested: { opt: 'inside', deep: 250 } })
    // The item that `contains` asks for is a constant: a generator cannot change it.
    expect(value.tags[0]).toBe('vip')
    for (const tag of value.tags.slice(1)) expect(tag).toMatch(/^tag-\d$/)
    expect(isValidOrder(value)).toBe(true)
  })

  it('ignores a value that the schema of the field rejects', () => {
    const plain = generateFromJsonSchema(ORDER, { seed: 1 }) as Fixture
    const withInvalid = generateFromJsonSchema(ORDER, {
      seed: 1,
      generators: {
        kind: () => 'not in the enum',
        // Not a multiple of 5.
        n: () => 12,
        // Too low once `then` applies, which it does as `opt` is there.
        'nested.deep': () => 7,
      },
    }) as Fixture

    expect(withInvalid.kind).toBe(plain.kind)
    expect(withInvalid.n).toBe(plain.n)
    expect((withInvalid.nested as Fixture).deep).toBeGreaterThanOrEqual(100)
    expect(isValidOrder(withInvalid)).toBe(true)
    expect(generateFromJsonSchema(ORDER, { seed: 1, generators: { n: () => 15 } })).toMatchObject({
      n: 15,
    })
  })

  it('checks a value for a schema with conditions against the whole of that schema', () => {
    const valid = { kind: 'b', n: 10, nested: { deep: 1 } }
    const invalid = { kind: 'a', n: 10, nested: { deep: 1 } }

    expect(generateFromJsonSchema(ORDER, { seed: 1, generators: { '': () => valid } })).toBe(valid)
    // `kind: 'a'` requires `x`: the value is not taken, and the built-in one is generated.
    expect(generateFromJsonSchema(ORDER, { seed: 1, generators: { '': () => invalid } })).toEqual(
      generateFromJsonSchema(ORDER, { seed: 1 }),
    )
  })

  it('takes a time with or without a time zone for format time', () => {
    const schema: JSONSchemaInput = { type: 'string', format: 'time' }
    const withGenerator = (value: string) =>
      generateFromJsonSchema(schema, { seed: 1, generators: { '': () => value } })

    expect(withGenerator('10:00:00+02:00')).toBe('10:00:00+02:00')
    // The engine's own time has no zone: such a value gets the "Z" that JSON Schema asks for.
    expect(withGenerator('10:00:00')).toBe('10:00:00Z')
    expect(withGenerator('half past ten')).toBe(generateFromJsonSchema(schema, { seed: 1 }))
  })
})

describe('the schema-wide generator', () => {
  it('is asked for every node, the dynamic ones included', () => {
    const seen: string[] = []
    const value = generateFromJsonSchema(ORDER, {
      seed: 1,
      generator: ({ node, pathKey }: GenerateContext) => {
        seen.push(`${pathKey}:${node.kind}`)
        return node.kind === 'string' ? 'S!' : undefined
      },
    }) as Fixture & { tags: string[] }

    expect(value).toMatchObject({ x: 'S!', nested: { opt: 'S!' } })
    expect(value.tags).toEqual(['vip', ...value.tags.slice(1).map(() => 'S!')])
    // A schema with a condition is a dynamic node first, then the object that it decided on.
    expect(seen.slice(0, 2)).toEqual([':dynamic', ':object'])
    expect(seen).toContain('nested:dynamic')
    expect(seen).toContain('nested.deep:integer')
    expect(seen).toContain('kind:enum')
  })

  it('can replace a dynamic node as a whole', () => {
    const value = generateFromJsonSchema(ORDER, {
      seed: 1,
      generator: ({ node, pathKey }) =>
        node.kind === 'dynamic' && pathKey === 'nested' ? { deep: 5 } : undefined,
    }) as Fixture

    expect(value.nested).toEqual({ deep: 5 })
    expect(isValidOrder(value)).toBe(true)
  })
})

describe('determinism', () => {
  const schemas: JSONSchemaInput[] = [
    ORDER,
    { oneOf: [{ type: 'number' }, { type: 'integer' }] },
    { type: 'object', propertyNames: { pattern: '^[a-z]{3}$' }, minProperties: 3 },
    {
      type: 'array',
      items: { type: 'integer' },
      contains: { multipleOf: 7 },
      minContains: 2,
      minItems: 4,
    },
    { type: 'string', pattern: '^id-', minLength: 10, not: { pattern: 'x' } },
    { type: 'object', properties: { next: { $ref: '#' }, v: { enum: [1, { two: 2 }, null] } } },
  ]

  it('gives the same fixture for the same seed, and others for other seeds', () => {
    for (const schema of schemas) {
      const first = SEEDS.map((seed) => generateFromJsonSchema(schema, { seed }))
      const second = SEEDS.map((seed) => generateFromJsonSchema(schema, { seed }))

      expect(second).toEqual(first)
      expect(JSON.stringify(second)).toBe(JSON.stringify(first))
      expect(new Set(first.map((value) => JSON.stringify(value))).size).toBeGreaterThan(5)
    }
  })

  it('does not depend on what was generated before', () => {
    const alone = generateFromJsonSchema(ORDER, { seed: 7 })
    for (const schema of schemas)
      generateFromJsonSchema(schema, { seed: 99, scenario: 'boundary-max' })

    expect(generateFromJsonSchema(ORDER, { seed: 7 })).toEqual(alone)
  })

  it('reads a seed as generate does', () => {
    expect(generateFromJsonSchema(ORDER)).toEqual(generateFromJsonSchema(ORDER, { seed: 0 }))
    expect(generateFromJsonSchema(ORDER, { seed: 2 ** 32 + 7 })).toEqual(
      generateFromJsonSchema(ORDER, { seed: 7 }),
    )
  })

  it('does not change the schema it is given', () => {
    const before = JSON.stringify(schemas)
    const frozen = structuredClone(schemas)
    const freeze = (value: unknown): void => {
      if (typeof value === 'object' && value !== null && !Object.isFrozen(value)) {
        Object.freeze(value)
        Object.values(value).forEach(freeze)
      }
    }
    freeze(frozen)

    for (const schema of frozen) {
      for (const seed of SEEDS) expect(() => generateFromJsonSchema(schema, { seed })).not.toThrow()
    }
    expect(JSON.stringify(schemas)).toBe(before)
  })
})

describe('generateFromOpenApi', () => {
  const spec: OpenAPIObject = {
    openapi: '3.1.0',
    info: { title: 'Pets', version: '1.0.0' },
    components: {
      schemas: {
        Base: {
          type: 'object',
          properties: { id: { type: 'string', format: 'uuid' } },
          required: ['id'],
        },
        Pet: {
          allOf: [
            { $ref: '#/components/schemas/Base' },
            {
              type: 'object',
              properties: {
                kind: { enum: ['cat', 'dog'] },
                lives: { type: 'integer', minimum: 1, maximum: 9 },
                owner: { $ref: '#/components/schemas/Owner/properties/name' },
              },
              required: ['kind', 'owner'],
            },
          ],
          if: { properties: { kind: { const: 'cat' } } },
          then: { required: ['lives'] },
          else: { properties: { lives: {} }, not: { required: ['lives'] } },
        },
        Owner: {
          type: 'object',
          properties: {
            name: { type: 'string', minLength: 3, maxLength: 3 },
            pets: { type: 'array', items: { $ref: '#/components/schemas/Pet' }, maxItems: 2 },
          },
          required: ['name'],
        },
        Tagged: {
          $ref: '#/components/schemas/Base',
          properties: { tag: { const: 'next to the reference' } },
          required: ['tag'],
        },
        Node: {
          type: 'object',
          properties: {
            id: { type: 'integer' },
            child: { $ref: '#/components/schemas/Node' },
          },
          required: ['id'],
        },
        Folder: {
          type: 'object',
          properties: {
            parent: { $ref: '#/components/schemas/Folder' },
            name: { type: 'string' },
          },
        },
      },
    },
  }
  const component = (name: string) => judgeOf({ ...spec, $ref: `#/components/schemas/${name}` })

  it('reads allOf, conditions and pointers into other components', () => {
    const isPet = component('Pet')
    for (const seed of SEEDS) {
      const pet = generateFromOpenApi(spec, 'Pet', { seed }) as Fixture

      expect(isPet(pet), JSON.stringify(pet)).toBe(true)
      expect('lives' in pet).toBe(pet.kind === 'cat')
      expect(pet.owner).toHaveLength(3)
    }
  })

  it('applies the keywords next to a $ref', () => {
    expect(generateFromOpenApi(spec, 'Tagged', { seed: 1 })).toEqual({
      tag: 'next to the reference',
      id: expect.any(String),
    })
  })

  it('ends a recursive component with a valid value', () => {
    const isNode = component('Node')
    const isOwner = component('Owner')
    for (const seed of SEEDS) {
      const node = generateFromOpenApi(spec, 'Node', { seed })
      // `id` is required, so the recursion cannot end in an empty object: `child` is left out.
      expect(node).toEqual({ id: expect.any(Number), child: { id: expect.any(Number) } })
      expect(isNode(node)).toBe(true)
      expect(isOwner(generateFromOpenApi(spec, 'Owner', { seed }))).toBe(true)
    }
  })

  it('ends a recursive component in an empty object where that is valid, as it always did', () => {
    expect(generateFromOpenApi(spec, 'Folder', { seed: 1 })).toEqual({
      parent: { parent: {}, name: expect.any(String) },
      name: expect.any(String),
    })
  })

  it('warns about a reference to another file, without pointing to an option it does not have', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const external: OpenAPIObject = {
      openapi: '3.1.0',
      info: { title: 'External', version: '1.0.0' },
      components: {
        schemas: {
          Order: {
            type: 'object',
            properties: {
              id: { type: 'integer' },
              customer: { $ref: './customer.yaml#/Customer' },
            },
            required: ['id', 'customer'],
          },
        },
      },
    }

    expect(generateFromOpenApi(external, 'Order', { seed: 1 })).toEqual({
      id: expect.any(Number),
      customer: expect.anything(),
    })
    generateFromOpenApi(external, 'Order', { seed: 2 })
    expect(warn).toHaveBeenCalledTimes(1)
    expect(warn.mock.calls[0]?.[0]).toBe(
      'fixture-gen: cannot resolve $ref "customer.yaml#/Customer", so any value is generated in its place. References to other files are not resolved: bundle the spec first.',
    )
  })

  it('still throws for a component that is not there', () => {
    expect(() => generateFromOpenApi(spec, 'Missing', { seed: 1 })).toThrow(
      'fixture-gen: schema "Missing" not found in OpenAPI components/schemas',
    )
    expect(() => generateFromOpenApi(spec, 'toString', { seed: 1 })).toThrow(/not found/)
    expect(() =>
      generateFromOpenApi({ openapi: '3.1.0', info: { title: 't', version: '1' } }, 'Pet'),
    ).toThrow('fixture-gen: OpenAPI spec has no components/schemas')
  })

  it('finds a component whose name needs escaping in a pointer', () => {
    const odd: OpenAPIObject = {
      openapi: '3.1.0',
      info: { title: 'Odd names', version: '1.0.0' },
      components: {
        schemas: {
          'a/b~c d%e#f': { const: 'found' },
          User: {
            type: 'object',
            properties: { ref: { $ref: '#/components/schemas/a~1b~0c d%25e%23f' } },
            required: ['ref'],
          },
        },
      },
    }

    expect(generateFromOpenApi(odd, 'a/b~c d%e#f', { seed: 1 })).toBe('found')
    expect(generateFromOpenApi(odd, 'User', { seed: 1 })).toEqual({ ref: 'found' })
  })
})
