import { describe, expect, it } from 'vitest'
import type { JSONSchema, JSONSchemaDefinition, RefResolver } from '../src/introspect/json-schema'
import { flattenSchema, mergeSchemas } from '../src/introspect/json-schema-merge'
import { type Prng, createPrng } from '../src/prng'
import { createAjv } from './helpers/ajv'

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

/**
 * The `then` keyword. Biome's `noThenProperty` rule takes any object with a
 * `then` key for a thenable, so the schemas below write the key as `[THEN]`.
 */
const THEN = 'then'

/** Freezes a value all the way down, so that any write to it throws. */
function deepFreeze<T>(value: T): T {
  if (typeof value === 'object' && value !== null && !Object.isFrozen(value)) {
    Object.freeze(value)
    for (const child of Object.values(value)) deepFreeze(child)
  }
  return value
}

/**
 * A resolver for references into one document: `#` is the document, `#/a/b` a
 * JSON Pointer into it. Any other reference, and a pointer to nothing, is
 * unresolved.
 */
function pointerResolver(root: JSONSchemaDefinition): RefResolver {
  return (ref) => {
    if (ref === '#') return root
    if (!ref.startsWith('#/')) return undefined
    let node: unknown = root
    for (const token of ref.slice(2).split('/')) {
      const key = token.replace(/~1/g, '/').replace(/~0/g, '~')
      if (typeof node !== 'object' || node === null || !Object.hasOwn(node, key)) return undefined
      node = (node as Record<string, unknown>)[key]
    }
    return node as JSONSchemaDefinition
  }
}

/** Flattens a document against itself. */
const flat = (schema: JSONSchemaDefinition): JSONSchemaDefinition =>
  flattenSchema(schema, pointerResolver(schema))

/** A flattened document without the `$defs` it carries along. */
function body(schema: JSONSchemaDefinition): JSONSchemaDefinition {
  if (typeof schema === 'boolean') return schema
  const { $defs, ...rest } = schema
  return rest
}

/** The keywords that a residue member may hold. */
const RESIDUE_KEYWORDS = new Set([
  'anyOf',
  'oneOf',
  'not',
  'if',
  'then',
  'else',
  'contains',
  'minContains',
  'maxContains',
  'pattern',
  'format',
  'multipleOf',
  '$ref',
])

/** The keyword that has to be taken at the top level for `keyword` to be residue. */
const residueHead = (keyword: string): string =>
  keyword === 'then' || keyword === 'else'
    ? 'if'
    : keyword === 'minContains' || keyword === 'maxContains'
      ? 'contains'
      : keyword

/**
 * Checks the shape that `flattenSchema` promises: no `$ref` other than an
 * unresolved one, and an `allOf` that holds nothing but residue.
 */
function expectFlattened(result: JSONSchemaDefinition, resolve: RefResolver): void {
  if (typeof result === 'boolean') return
  if (result.$ref !== undefined) expect(resolve(result.$ref)).toBeUndefined()
  if (result.allOf === undefined) return
  expect(result.allOf.length).toBeGreaterThan(0)
  for (const member of result.allOf) {
    expect(typeof member).toBe('object')
    for (const keyword of Object.keys(member as JSONSchema)) {
      expect(RESIDUE_KEYWORDS).toContain(keyword)
      // Residue exists only because the top level had the keyword already.
      expect(result).toHaveProperty(residueHead(keyword))
    }
    const ref = (member as JSONSchema).$ref
    if (ref !== undefined) expect(resolve(ref)).toBeUndefined()
  }
}

// ---------------------------------------------------------------------------
// mergeSchemas: one case per rule
// ---------------------------------------------------------------------------

interface PairCase {
  name: string
  a: JSONSchemaDefinition
  b: JSONSchemaDefinition
  expected: JSONSchemaDefinition
  /**
   * Set when the result is a documented approximation, to what the exact result
   * would differ in. Ajv has to disagree with such a result.
   */
  approximation?: string
  /** Set when Ajv cannot compile the pair, to the reason. */
  uncompilable?: string
}

/** `$defs` that the pair cases may refer to. */
const PAIR_DEFS: Record<string, JSONSchemaDefinition> = {
  name: { type: 'string', minLength: 1 },
  count: { type: 'integer', minimum: 0 },
}
const NAME_REF: JSONSchema = { $ref: '#/$defs/name' }
const COUNT_REF: JSONSchema = { $ref: '#/$defs/count' }

/** Every instance type but the listed ones, in the order the merge writes them. */
const typesExcept = (...dead: string[]): string[] =>
  ['null', 'boolean', 'object', 'array', 'number', 'string'].filter((t) => !dead.includes(t))

const TYPE_CASES: PairCase[] = [
  {
    name: 'keeps a type that both sides have',
    a: { type: 'string' },
    b: { type: 'string', minLength: 1 },
    expected: { type: 'string', minLength: 1 },
  },
  {
    name: 'uses the type of the first side when the second has none',
    a: { type: 'string' },
    b: { minLength: 1 },
    expected: { type: 'string', minLength: 1 },
  },
  {
    name: 'uses the type of the second side when the first has none',
    a: { minLength: 1 },
    b: { type: 'string' },
    expected: { minLength: 1, type: 'string' },
  },
  {
    name: 'intersects two type sets',
    a: { type: ['string', 'number'] },
    b: { type: ['number', 'null'] },
    expected: { type: 'number' },
  },
  {
    name: 'keeps a set, in the order of the first side, when several types are shared',
    a: { type: ['string', 'number', 'null'] },
    b: { type: ['null', 'string'] },
    expected: { type: ['string', 'null'] },
  },
  {
    name: 'narrows number to integer',
    a: { type: 'number' },
    b: { type: 'integer' },
    expected: { type: 'integer' },
  },
  {
    name: 'keeps integer against number',
    a: { type: 'integer' },
    b: { type: 'number' },
    expected: { type: 'integer' },
  },
  {
    name: 'narrows number to integer inside a set',
    a: { type: ['number', 'string'] },
    b: { type: ['integer', 'null'] },
    expected: { type: 'integer' },
  },
  {
    name: 'does not repeat integer when the first side lists number and integer',
    a: { type: ['number', 'integer'] },
    b: { type: 'integer' },
    expected: { type: 'integer' },
  },
  {
    name: 'gives false for types that do not meet',
    a: { type: 'string' },
    b: { type: 'number' },
    expected: false,
  },
  {
    name: 'gives false for type sets that do not meet',
    a: { type: ['string', 'null'] },
    b: { type: ['integer', 'boolean'] },
    expected: false,
  },
]

const VALUE_CASES: PairCase[] = [
  {
    name: 'intersects two enums in the order of the first',
    a: { enum: [1, 2, 3] },
    b: { enum: [3, 2, 5] },
    expected: { enum: [2, 3] },
  },
  {
    name: 'compares enum values deeply, whatever the key order',
    a: { enum: [{ a: 1, b: [2] }, 'x'] },
    b: { enum: [{ b: [2], a: 1 }, 'y'] },
    expected: { enum: [{ a: 1, b: [2] }] },
  },
  {
    name: 'gives false for enums that share nothing',
    a: { enum: [1] },
    b: { enum: [2] },
    expected: false,
  },
  {
    name: 'keeps a const that both sides have',
    a: { const: { a: 1 }, title: 't' },
    b: { const: { a: 1 } },
    expected: { const: { a: 1 }, title: 't' },
  },
  {
    name: 'gives false for two different consts',
    a: { const: 1 },
    b: { const: 2 },
    expected: false,
  },
  {
    name: 'keeps a const that the other enum contains',
    a: { const: 2 },
    b: { enum: [1, 2] },
    expected: { const: 2 },
  },
  {
    name: 'keeps the const of the second side that the enum of the first contains',
    a: { enum: [1, 2] },
    b: { const: 2 },
    expected: { const: 2 },
  },
  {
    name: 'treats a null const like any other value',
    a: { const: null },
    b: { enum: [null, 1] },
    expected: { const: null },
  },
  {
    name: 'gives false for a const that the other enum lacks',
    a: { const: 3 },
    b: { enum: [1, 2] },
    expected: false,
  },
  {
    name: 'gives false when a const is missing from the enum beside it',
    a: { const: 3, enum: [1, 2] },
    b: { title: 't' },
    expected: false,
  },
  {
    name: 'tells an array from an object with the same keys',
    a: { enum: [[1, 2], 'a'] },
    b: { enum: [{ 0: 1, 1: 2 }, 'a'] },
    expected: { enum: ['a'] },
  },
  {
    name: 'gives false for a const array against a const object with the same keys',
    a: { const: [1, 2] },
    b: { const: { 0: 1, 1: 2 } },
    expected: false,
  },
  {
    name: 'carries an enum over when only one side has one',
    a: { enum: [1, 2] },
    b: { type: 'number' },
    expected: { enum: [1, 2], type: 'number' },
  },
]

const NUMBER_CASES: PairCase[] = [
  {
    name: 'takes the larger minimum and the smaller maximum',
    a: { minimum: 1, maximum: 10 },
    b: { minimum: 3, maximum: 7 },
    expected: { minimum: 3, maximum: 7 },
  },
  {
    name: 'takes the tighter bounds from the first side as well',
    a: { minimum: 3, maximum: 7 },
    b: { minimum: 1, maximum: 10 },
    expected: { minimum: 3, maximum: 7 },
  },
  {
    name: 'takes the larger exclusiveMinimum and the smaller exclusiveMaximum',
    a: { exclusiveMinimum: 1, exclusiveMaximum: 9 },
    b: { exclusiveMinimum: 4, exclusiveMaximum: 12 },
    expected: { exclusiveMinimum: 4, exclusiveMaximum: 9 },
  },
  {
    name: 'keeps an inclusive and an exclusive bound side by side',
    a: { minimum: 5 },
    b: { exclusiveMinimum: 5 },
    expected: { minimum: 5, exclusiveMinimum: 5 },
  },
  {
    name: 'keeps a multipleOf that both sides have',
    a: { multipleOf: 2, type: 'number' },
    b: { multipleOf: 2 },
    expected: { multipleOf: 2, type: 'number' },
  },
  {
    name: 'takes the larger multipleOf when the smaller divides it',
    a: { multipleOf: 2 },
    b: { multipleOf: 8 },
    expected: { multipleOf: 8 },
  },
  {
    name: 'takes the larger multipleOf when it comes first',
    a: { multipleOf: 8 },
    b: { multipleOf: 2 },
    expected: { multipleOf: 8 },
  },
  {
    name: 'takes the least common multiple of two integers',
    a: { multipleOf: 4 },
    b: { multipleOf: 6 },
    expected: { multipleOf: 12 },
  },
  {
    name: 'takes the larger of two fractions when the smaller divides it',
    a: { multipleOf: 0.5 },
    b: { multipleOf: 1.5 },
    expected: { multipleOf: 1.5 },
  },
  {
    name: 'takes an integer that a fraction divides',
    a: { multipleOf: 2 },
    b: { multipleOf: 0.5 },
    expected: { multipleOf: 2 },
  },
  {
    name: 'leaves a multipleOf that cannot be combined as residue',
    a: { multipleOf: 0.5 },
    b: { multipleOf: 0.75 },
    expected: { multipleOf: 0.5, allOf: [{ multipleOf: 0.75 }] },
  },
]

const STRING_CASES: PairCase[] = [
  {
    name: 'takes the larger minLength and the smaller maxLength',
    a: { minLength: 1, maxLength: 9 },
    b: { minLength: 3, maxLength: 5 },
    expected: { minLength: 3, maxLength: 5 },
  },
  {
    name: 'keeps a pattern that both sides have',
    a: { pattern: '^a', type: 'string' },
    b: { pattern: '^a' },
    expected: { pattern: '^a', type: 'string' },
  },
  {
    name: 'leaves a second pattern as residue',
    a: { pattern: '^a' },
    b: { pattern: 'b$' },
    expected: { pattern: '^a', allOf: [{ pattern: 'b$' }] },
  },
  {
    name: 'keeps a format that both sides have',
    a: { format: 'date', type: 'string' },
    b: { format: 'date' },
    expected: { format: 'date', type: 'string' },
  },
  {
    name: 'leaves a second format as residue',
    a: { format: 'date' },
    b: { format: 'email' },
    expected: { format: 'date', allOf: [{ format: 'email' }] },
  },
  {
    name: 'puts a second pattern and a second format into one residue member',
    a: { pattern: '^a', format: 'date', minLength: 2 },
    b: { format: 'email', maxLength: 30, pattern: 'b$' },
    expected: {
      pattern: '^a',
      format: 'date',
      minLength: 2,
      maxLength: 30,
      allOf: [{ format: 'email', pattern: 'b$' }],
    },
  },
]

const ARRAY_CASES: PairCase[] = [
  {
    name: 'takes the larger minItems, the smaller maxItems, and uniqueItems from either side',
    a: { minItems: 1, maxItems: 5, uniqueItems: false },
    b: { minItems: 2, maxItems: 9, uniqueItems: true },
    expected: { minItems: 2, maxItems: 5, uniqueItems: true },
  },
  {
    name: 'merges items',
    a: { items: { type: 'number' } },
    b: { items: { minimum: 0 } },
    expected: { items: { type: 'number', minimum: 0 } },
  },
  {
    name: 'gives items false for item schemas that do not meet',
    a: { items: { type: 'number' } },
    b: { items: { type: 'string' } },
    expected: { items: false },
  },
  {
    name: 'merges prefixItems position by position',
    a: { prefixItems: [{ type: 'string' }, { type: 'number' }] },
    b: { prefixItems: [{ minLength: 1 }] },
    expected: { prefixItems: [{ type: 'string', minLength: 1 }, { type: 'number' }] },
  },
  {
    name: 'merges a position that one side lacks with the items of that side',
    a: { prefixItems: [{ type: 'string' }], items: { type: 'number' } },
    b: { prefixItems: [{ minLength: 1 }, { minimum: 0 }], items: { maximum: 9 } },
    expected: {
      prefixItems: [
        { type: 'string', minLength: 1 },
        { type: 'number', minimum: 0 },
      ],
      items: { type: 'number', maximum: 9 },
    },
  },
  {
    name: 'merges prefixItems with the items of a side that has no prefixItems',
    a: { prefixItems: [{ type: 'string' }] },
    b: { items: { minLength: 2 } },
    expected: { prefixItems: [{ type: 'string', minLength: 2 }], items: { minLength: 2 } },
  },
  {
    name: 'forbids a position beyond a closed tuple',
    a: { prefixItems: [{ type: 'string' }], items: false },
    b: { prefixItems: [{}, { type: 'number' }] },
    expected: { prefixItems: [{ type: 'string' }, false], items: false },
  },
  {
    name: 'merges unevaluatedItems',
    a: { unevaluatedItems: { type: 'number' } },
    b: { unevaluatedItems: { minimum: 0 } },
    expected: { unevaluatedItems: { type: 'number', minimum: 0 } },
  },
  {
    name: 'carries the contains group over when only one side has it',
    a: { contains: { type: 'number' }, minContains: 2, maxContains: 4 },
    b: { minItems: 1 },
    expected: { contains: { type: 'number' }, minContains: 2, maxContains: 4, minItems: 1 },
  },
  {
    name: 'leaves the whole second contains group as residue',
    a: { contains: { type: 'number' }, minContains: 2 },
    b: { contains: { type: 'string' }, maxContains: 3 },
    expected: {
      contains: { type: 'number' },
      minContains: 2,
      allOf: [{ contains: { type: 'string' }, maxContains: 3 }],
    },
  },
  {
    name: 'merges minContains and maxContains of the same contains',
    a: { contains: { type: 'number' }, minContains: 1, maxContains: 5 },
    b: { contains: { type: 'number' }, minContains: 2, maxContains: 4 },
    expected: { contains: { type: 'number' }, minContains: 2, maxContains: 4 },
  },
  {
    name: 'counts a missing minContains as 1 when both sides have the same contains',
    a: { contains: { type: 'number' } },
    b: { contains: { type: 'number' }, minContains: 0 },
    expected: { contains: { type: 'number' }, minContains: 1 },
  },
  {
    name: 'does so when the first side has the minContains',
    a: { contains: { type: 'number' }, minContains: 0, maxContains: 2 },
    b: { contains: { type: 'number' } },
    expected: { contains: { type: 'number' }, minContains: 1, maxContains: 2 },
  },
  {
    name: 'keeps a minContains of 0 when the other side has no contains',
    a: { contains: { type: 'number' }, minContains: 0 },
    b: { minItems: 1 },
    expected: { contains: { type: 'number' }, minContains: 0, minItems: 1 },
  },
  {
    name: 'drops minContains and maxContains of a side without contains',
    a: { minContains: 2, maxContains: 3 },
    b: { contains: { type: 'number' } },
    expected: { contains: { type: 'number' } },
  },
  {
    name: 'drops them on the second side too',
    a: { contains: { type: 'number' } },
    b: { minContains: 2, maxContains: 3 },
    expected: { contains: { type: 'number' } },
  },
]

const OBJECT_CASES: PairCase[] = [
  {
    name: 'unites required without duplicates, first side first',
    a: { required: ['a', 'b'] },
    b: { required: ['c', 'b', 'x-1'] },
    expected: { required: ['a', 'b', 'c', 'x-1'] },
  },
  {
    name: 'takes the larger minProperties and the smaller maxProperties',
    a: { minProperties: 1, maxProperties: 5 },
    b: { minProperties: 2, maxProperties: 9 },
    expected: { minProperties: 2, maxProperties: 5 },
  },
  {
    name: 'unites dependentRequired key by key',
    a: { dependentRequired: { a: ['b'], c: ['a'] } },
    b: { dependentRequired: { a: ['c', 'b'], b: ['c'] } },
    expected: { dependentRequired: { a: ['b', 'c'], c: ['a'], b: ['c'] } },
  },
  {
    name: 'merges dependentSchemas key by key',
    a: { dependentSchemas: { a: { required: ['b'] } } },
    b: { dependentSchemas: { a: { required: ['c'] }, b: { minProperties: 2 } } },
    expected: { dependentSchemas: { a: { required: ['b', 'c'] }, b: { minProperties: 2 } } },
  },
  {
    name: 'merges propertyNames',
    a: { propertyNames: { minLength: 2 } },
    b: { propertyNames: { maxLength: 3 } },
    expected: { propertyNames: { minLength: 2, maxLength: 3 } },
  },
  {
    name: 'merges unevaluatedProperties',
    a: { unevaluatedProperties: { type: 'string' } },
    b: { unevaluatedProperties: { minLength: 1 } },
    expected: { unevaluatedProperties: { type: 'string', minLength: 1 } },
  },
]

const PROPERTY_CASES: PairCase[] = [
  {
    name: 'merges a property that both sides name',
    a: { properties: { a: { type: 'string' }, b: { type: 'number' } } },
    b: { properties: { a: { minLength: 2 }, c: { type: 'null' } } },
    expected: {
      properties: {
        a: { type: 'string', minLength: 2 },
        b: { type: 'number' },
        c: { type: 'null' },
      },
    },
  },
  {
    name: 'forbids a property that a closed first side does not name',
    a: { properties: { a: { type: 'string' } }, additionalProperties: false },
    b: { properties: { b: { type: 'number' } } },
    expected: { properties: { a: { type: 'string' }, b: false }, additionalProperties: false },
  },
  {
    name: 'forbids a property that a closed second side does not name',
    a: { properties: { b: { type: 'number' } } },
    b: { properties: { a: { type: 'string' } }, additionalProperties: false },
    expected: { properties: { b: false, a: { type: 'string' } }, additionalProperties: false },
  },
  {
    name: 'forbids every named property of a side when the other allows none',
    a: { properties: { a: { type: 'string' } } },
    b: { additionalProperties: false },
    expected: { properties: { a: false }, additionalProperties: false },
  },
  {
    name: 'gives false for an object that requires a forbidden property',
    a: { type: 'object', properties: { a: {} }, additionalProperties: false },
    b: { properties: { b: {} }, required: ['b'] },
    expected: false,
  },
  {
    name: 'gives false for an object that requires a property no side allows',
    a: { type: 'object', required: ['b'] },
    b: { additionalProperties: false },
    expected: false,
  },
  {
    name: 'rules out objects only, when the type is open and a required property is forbidden',
    a: { properties: { a: {} }, additionalProperties: false },
    b: { properties: { b: {} }, required: ['b'] },
    expected: {
      properties: { a: {}, b: false },
      additionalProperties: false,
      required: ['b'],
      type: typesExcept('object'),
    },
  },
  {
    name: 'applies the additionalProperties of each side to the properties only the other names',
    a: { properties: { a: { type: 'string' } }, additionalProperties: { type: 'string' } },
    b: { properties: { b: { maxLength: 3 } }, additionalProperties: { minLength: 2 } },
    expected: {
      properties: { a: { type: 'string', minLength: 2 }, b: { type: 'string', maxLength: 3 } },
      additionalProperties: { type: 'string', minLength: 2 },
    },
  },
  {
    name: 'carries additionalProperties over when only one side has it',
    a: { properties: { a: { type: 'string' } } },
    b: { additionalProperties: { type: 'number' } },
    expected: { properties: { a: false }, additionalProperties: { type: 'number' } },
  },
  {
    name: 'merges a pattern that both sides have',
    a: { patternProperties: { '^x-': { type: 'string' } } },
    b: { patternProperties: { '^x-': { minLength: 2 }, '^y-': { type: 'number' } } },
    expected: {
      patternProperties: { '^x-': { type: 'string', minLength: 2 }, '^y-': { type: 'number' } },
    },
  },
  {
    name: 'applies a pattern of one side to a property that the other side names',
    a: { patternProperties: { '^x-': { type: 'string' } } },
    b: { properties: { 'x-1': { minLength: 2 }, a: { type: 'number' } } },
    expected: {
      patternProperties: { '^x-': { type: 'string' } },
      properties: { 'x-1': { type: 'string', minLength: 2 }, a: { type: 'number' } },
    },
  },
  {
    name: 'does not apply additionalProperties to a property that a pattern of the same side matches',
    a: { patternProperties: { '^x-': { type: 'string' } }, additionalProperties: false },
    b: { properties: { 'x-1': { minLength: 2 }, a: { type: 'number' } } },
    expected: {
      patternProperties: { '^x-': { type: 'string' } },
      additionalProperties: false,
      properties: { 'x-1': { type: 'string', minLength: 2 }, a: false },
    },
  },
  {
    name: 'merges a pattern of one side with the additionalProperties of the other',
    a: { patternProperties: { '^x-': { type: 'string' } } },
    b: { additionalProperties: { minLength: 2 } },
    expected: {
      patternProperties: { '^x-': { type: 'string', minLength: 2 } },
      additionalProperties: { minLength: 2 },
    },
  },
  {
    name: 'drops a pattern of one side when the other side allows no additional properties',
    a: { patternProperties: { '^x-': { type: 'string' } } },
    b: { properties: { 'x-1': {}, a: {} }, additionalProperties: false },
    expected: { properties: { 'x-1': { type: 'string' }, a: {} }, additionalProperties: false },
  },
  {
    name: 'keeps what a dropped pattern asked of a property that its own side names',
    a: {
      properties: { 'x-1': { type: 'string' } },
      patternProperties: { '^x-': { minLength: 2 } },
    },
    b: { properties: { 'x-1': { maxLength: 5 } }, additionalProperties: false },
    expected: {
      properties: { 'x-1': { type: 'string', minLength: 2, maxLength: 5 } },
      additionalProperties: false,
    },
  },
  {
    name: 'keeps a pattern that both sides forbid',
    a: { patternProperties: { '^x-': false } },
    b: { patternProperties: { '^x-': { type: 'string' } }, additionalProperties: false },
    expected: { patternProperties: { '^x-': false }, additionalProperties: false },
  },
  {
    name: 'merges additionalProperties',
    a: { additionalProperties: { type: 'string' } },
    b: { additionalProperties: { minLength: 2 } },
    expected: { additionalProperties: { type: 'string', minLength: 2 } },
  },
  {
    name: 'reads a pattern in unicode mode',
    a: { patternProperties: { '^\\p{Lu}': { type: 'string' } }, additionalProperties: false },
    b: { properties: { Abc: { minLength: 1 }, abc: {} } },
    expected: {
      patternProperties: { '^\\p{Lu}': { type: 'string' } },
      additionalProperties: false,
      properties: { Abc: { type: 'string', minLength: 1 }, abc: false },
    },
  },
  {
    name: 'reads a pattern that unicode mode rejects in the legacy mode',
    a: { patternProperties: { '^x\\-': { type: 'string' } }, additionalProperties: false },
    b: { properties: { 'x-1': { minLength: 2 }, a: {} } },
    expected: {
      patternProperties: { '^x\\-': { type: 'string' } },
      additionalProperties: false,
      properties: { 'x-1': { type: 'string', minLength: 2 }, a: false },
    },
    uncompilable: 'Ajv compiles patterns in unicode mode only, where this one is not valid',
  },
  {
    name: 'treats a pattern that is not a regular expression as matching nothing',
    a: { patternProperties: { '[': { type: 'string' } }, additionalProperties: false },
    b: { properties: { a: { type: 'number' } } },
    expected: {
      patternProperties: { '[': { type: 'string' } },
      additionalProperties: false,
      properties: { a: false },
    },
    uncompilable: 'not a regular expression in any mode',
  },
  {
    name: 'cannot intersect different patterns that match the same key (too loose)',
    a: { patternProperties: { '^x-': { type: 'string' } }, additionalProperties: false },
    b: { patternProperties: { '1$': { minLength: 2 } } },
    expected: { patternProperties: { '^x-': { type: 'string' } }, additionalProperties: false },
    approximation: 'overlapping patterns: "x-1" should also need minLength 2',
  },
  {
    name: 'cannot intersect different patterns that match the same key (too strict)',
    a: {
      patternProperties: { '^x-': { type: 'string' } },
      additionalProperties: { type: 'number' },
    },
    b: { patternProperties: { '1$': { minLength: 2 } } },
    expected: {
      patternProperties: { '^x-': { type: 'string' }, '1$': { type: 'number', minLength: 2 } },
      additionalProperties: { type: 'number' },
    },
    approximation:
      'overlapping patterns: "x-1" is a string for one pattern, a number for the other',
  },
  {
    name: 'is too strict for a named key that matches a pattern of the other side',
    a: { patternProperties: { '^x-': { type: 'string' } } },
    b: { properties: { 'x-1': { minLength: 2 } }, additionalProperties: { maxLength: 5 } },
    expected: {
      patternProperties: { '^x-': { type: 'string', maxLength: 5 } },
      properties: { 'x-1': { type: 'string', minLength: 2 } },
      additionalProperties: { maxLength: 5 },
    },
    approximation: 'schema-valued additionalProperties: "x-1" should not need maxLength 5',
  },
  {
    name: 'lets unevaluatedProperties see the properties of the other side',
    a: { properties: { a: {} }, unevaluatedProperties: false },
    b: { properties: { b: {} } },
    expected: { properties: { a: {}, b: {} }, unevaluatedProperties: false },
    approximation: 'unevaluatedProperties of one side should forbid "b"',
  },
]

const A1: JSONSchema = { type: 'string' }
const A2: JSONSchema = { type: 'number' }
const B1: JSONSchema = { minLength: 2 }
const B2: JSONSchema = { minimum: 2 }
const IF_A: JSONSchema = { properties: { a: { const: 1 } }, required: ['a'] }
const IF_B: JSONSchema = { properties: { b: { const: 1 } }, required: ['b'] }

const LOGIC_CASES: PairCase[] = [
  {
    name: 'carries anyOf, oneOf and not over when only one side has them',
    a: { anyOf: [A1, A2], not: { const: 'ab' } },
    b: { oneOf: [B1, B2], maxLength: 4 },
    expected: { anyOf: [A1, A2], not: { const: 'ab' }, oneOf: [B1, B2], maxLength: 4 },
  },
  {
    name: 'leaves a second anyOf as residue and still carries the rest over',
    a: { anyOf: [A1, A2] },
    b: { anyOf: [B1, B2], oneOf: [A1, B2] },
    expected: { anyOf: [A1, A2], oneOf: [A1, B2], allOf: [{ anyOf: [B1, B2] }] },
  },
  {
    name: 'keeps an anyOf that both sides have once',
    a: { anyOf: [A1, A2], title: 't' },
    b: { anyOf: [A1, A2] },
    expected: { anyOf: [A1, A2], title: 't' },
  },
  {
    name: 'puts a second oneOf and a second not into one residue member',
    a: { oneOf: [A1, A2], not: { const: 1 } },
    b: { not: { const: 2 }, oneOf: [B1, B2] },
    expected: {
      oneOf: [A1, A2],
      not: { const: 1 },
      allOf: [{ not: { const: 2 }, oneOf: [B1, B2] }],
    },
  },
  {
    name: 'carries the if group over when only one side has it',
    a: { type: 'object' },
    b: { if: IF_A, [THEN]: { required: ['b'] }, else: { required: ['c'] } },
    expected: { type: 'object', if: IF_A, [THEN]: { required: ['b'] }, else: { required: ['c'] } },
  },
  {
    name: 'leaves the whole second if group as residue',
    a: { if: IF_A, [THEN]: { required: ['b'] } },
    b: { if: IF_B, [THEN]: { required: ['c'] }, else: { required: ['a'] } },
    expected: {
      if: IF_A,
      [THEN]: { required: ['b'] },
      allOf: [{ if: IF_B, [THEN]: { required: ['c'] }, else: { required: ['a'] } }],
    },
  },
  {
    name: 'merges then and else of the same if',
    a: { if: IF_A, [THEN]: { required: ['b'] } },
    b: { if: IF_A, [THEN]: { required: ['c'] }, else: { maxProperties: 1 } },
    expected: { if: IF_A, [THEN]: { required: ['b', 'c'] }, else: { maxProperties: 1 } },
  },
  {
    name: 'drops then and else of a first side without if',
    a: { [THEN]: { required: ['b'] }, else: false, type: 'object' },
    b: { if: IF_A },
    expected: { type: 'object', if: IF_A },
  },
  {
    name: 'drops then and else of a second side without if',
    a: { if: IF_A, type: 'object' },
    b: { [THEN]: { required: ['b'] }, else: false },
    expected: { if: IF_A, type: 'object' },
  },
  {
    name: 'drops then and else when no side has an if',
    a: { [THEN]: false, type: 'object' },
    b: { else: false, minProperties: 1 },
    expected: { type: 'object', minProperties: 1 },
  },
]

const ANNOTATION_CASES: PairCase[] = [
  {
    name: 'keeps the annotations of the first side and adds those only the second has',
    a: { title: 'A', description: 'first', examples: [1], deprecated: true },
    b: { title: 'B', default: 1, examples: [2], readOnly: true, deprecated: false },
    expected: {
      title: 'A',
      description: 'first',
      examples: [1],
      deprecated: true,
      default: 1,
      readOnly: true,
    },
  },
  {
    name: 'keeps the identifiers and definitions of the first side',
    a: { $comment: 'a', $defs: { x: { type: 'string' } }, type: 'object' },
    b: { $comment: 'b', $defs: { y: { type: 'number' } }, $anchor: 'b', minProperties: 1 },
    expected: {
      $comment: 'a',
      $defs: { x: { type: 'string' } },
      type: 'object',
      $anchor: 'b',
      minProperties: 1,
    },
  },
  {
    name: 'keeps a first value that is null',
    a: { default: null, examples: [null], 'x-nullable': null, type: ['string', 'null'] },
    b: { default: 'a', examples: ['a'], 'x-nullable': true, minLength: 1 },
    expected: {
      default: null,
      examples: [null],
      'x-nullable': null,
      type: ['string', 'null'],
      minLength: 1,
    },
  },
  {
    name: 'takes a null from the second side when the first has no value',
    a: { type: ['string', 'null'] },
    b: { default: null, 'x-nullable': null },
    expected: { type: ['string', 'null'], default: null, 'x-nullable': null },
  },
  {
    name: 'keeps the first value of an unknown keyword',
    a: { 'x-order': 1, type: 'string' },
    b: { 'x-order': 2, 'x-label': 'b' },
    expected: { 'x-order': 1, type: 'string', 'x-label': 'b' },
  },
]

const CONTRADICTION_CASES: PairCase[] = [
  {
    name: 'gives false for a number with minimum above maximum',
    a: { type: 'number', minimum: 5 },
    b: { maximum: 1 },
    expected: false,
  },
  {
    name: 'gives false for an integer with exclusiveMinimum at maximum',
    a: { type: 'integer', exclusiveMinimum: 3 },
    b: { maximum: 3 },
    expected: false,
  },
  {
    name: 'gives false for a number with minimum at exclusiveMaximum',
    a: { type: 'number', minimum: 3 },
    b: { exclusiveMaximum: 3 },
    expected: false,
  },
  {
    name: 'gives false for a number with exclusiveMinimum at exclusiveMaximum',
    a: { type: 'number', exclusiveMinimum: 3 },
    b: { exclusiveMaximum: 3 },
    expected: false,
  },
  {
    name: 'accepts a number whose minimum equals its maximum',
    a: { type: 'number', minimum: 3 },
    b: { maximum: 3 },
    expected: { type: 'number', minimum: 3, maximum: 3 },
  },
  {
    name: 'gives false for a string with minLength above maxLength',
    a: { type: 'string', minLength: 5 },
    b: { maxLength: 1 },
    expected: false,
  },
  {
    name: 'gives false for an array with minItems above maxItems',
    a: { type: 'array', minItems: 5 },
    b: { maxItems: 1 },
    expected: false,
  },
  {
    name: 'gives false for an object with minProperties above maxProperties',
    a: { type: 'object', minProperties: 5 },
    b: { maxProperties: 1 },
    expected: false,
  },
  {
    name: 'rules out only the type that the contradiction is about',
    a: { type: ['string', 'null'], minLength: 5 },
    b: { maxLength: 1 },
    expected: { type: 'null', minLength: 5, maxLength: 1 },
  },
  {
    name: 'rules out integers along with numbers',
    a: { type: ['integer', 'number', 'string'], minimum: 5 },
    b: { maximum: 1 },
    expected: { type: 'string', minimum: 5, maximum: 1 },
  },
  {
    name: 'rules out numbers only, when the type is open',
    a: { minimum: 5 },
    b: { maximum: 1 },
    expected: { minimum: 5, maximum: 1, type: typesExcept('number') },
  },
  {
    name: 'rules out several types at once',
    a: { minLength: 5, minItems: 3, type: ['string', 'array', 'boolean', 'object'] },
    b: { maxLength: 1, maxItems: 2 },
    expected: {
      minLength: 5,
      minItems: 3,
      type: ['boolean', 'object'],
      maxLength: 1,
      maxItems: 2,
    },
  },
]

const REF_CASES: PairCase[] = [
  {
    name: 'leaves a $ref operand and the other schema to flattenSchema',
    a: NAME_REF,
    b: { maxLength: 3 },
    expected: { allOf: [NAME_REF, { maxLength: 3 }] },
  },
  {
    name: 'does so when the $ref is on the second side',
    a: { maxLength: 3 },
    b: { $ref: '#/$defs/name', minLength: 2 },
    expected: { allOf: [{ maxLength: 3 }, { $ref: '#/$defs/name', minLength: 2 }] },
  },
  {
    name: 'keeps two different $refs apart',
    a: NAME_REF,
    b: COUNT_REF,
    expected: { allOf: [NAME_REF, COUNT_REF] },
  },
  {
    name: 'returns one of two equal $ref schemas',
    a: { $ref: '#/$defs/name', maxLength: 3 },
    b: { maxLength: 3, $ref: '#/$defs/name' },
    expected: { $ref: '#/$defs/name', maxLength: 3 },
  },
  {
    name: 'defers a property that one side defines by $ref',
    a: { properties: { a: NAME_REF, b: COUNT_REF } },
    b: { properties: { a: { maxLength: 3 }, c: NAME_REF } },
    expected: {
      properties: { a: { allOf: [NAME_REF, { maxLength: 3 }] }, b: COUNT_REF, c: NAME_REF },
    },
  },
  {
    name: 'folds the allOf of an operand in when no member has a $ref',
    a: { allOf: [{ type: 'string' }, { minLength: 2 }], title: 't' },
    b: { maxLength: 5, allOf: [{ pattern: '^a' }] },
    expected: { title: 't', type: 'string', minLength: 2, maxLength: 5, pattern: '^a' },
  },
  {
    name: 'keeps the allOf of the first operand when a member has a $ref',
    a: { allOf: [NAME_REF, { minLength: 2 }], title: 't' },
    b: { maxLength: 5 },
    expected: { title: 't', allOf: [NAME_REF, { minLength: 2 }], maxLength: 5 },
  },
  {
    name: 'keeps the allOf of the second operand when a member has a $ref',
    a: { type: 'string', pattern: '^a' },
    b: { maxLength: 5, pattern: 'b$', allOf: [{ minLength: 2 }, NAME_REF] },
    expected: {
      type: 'string',
      pattern: '^a',
      maxLength: 5,
      allOf: [{ pattern: 'b$' }, { minLength: 2 }, NAME_REF],
    },
  },
]

const PAIR_GROUPS: Array<[string, PairCase[]]> = [
  ['type', TYPE_CASES],
  ['const and enum', VALUE_CASES],
  ['numbers', NUMBER_CASES],
  ['strings', STRING_CASES],
  ['arrays', ARRAY_CASES],
  ['objects', OBJECT_CASES],
  ['properties, patternProperties and additionalProperties', PROPERTY_CASES],
  ['anyOf, oneOf, not and if', LOGIC_CASES],
  ['annotations, identifiers and unknown keywords', ANNOTATION_CASES],
  ['contradictions', CONTRADICTION_CASES],
  ['$ref and allOf in an operand', REF_CASES],
]

describe('mergeSchemas', () => {
  describe('limits', () => {
    it.each([
      ['larger', 'minimum'],
      ['larger', 'exclusiveMinimum'],
      ['larger', 'minLength'],
      ['larger', 'minItems'],
      ['larger', 'minProperties'],
      ['smaller', 'maximum'],
      ['smaller', 'exclusiveMaximum'],
      ['smaller', 'maxLength'],
      ['smaller', 'maxItems'],
      ['smaller', 'maxProperties'],
    ])('takes the %s value of %s, whichever side has it', (which, keyword) => {
      const expected = { [keyword]: which === 'larger' ? 7 : 3 }
      expect(mergeSchemas({ [keyword]: 3 }, { [keyword]: 7 })).toStrictEqual(expected)
      expect(mergeSchemas({ [keyword]: 7 }, { [keyword]: 3 })).toStrictEqual(expected)
    })
  })

  for (const [group, cases] of PAIR_GROUPS) {
    describe(group, () => {
      it.each(cases)('$name', ({ a, b, expected }) => {
        expect(mergeSchemas(deepFreeze(a), deepFreeze(b))).toStrictEqual(expected)
      })
    })
  }

  describe('identity and absorption', () => {
    const schema: JSONSchema = deepFreeze({ type: 'string', allOf: [{ minLength: 1 }] })

    it('returns the other operand, untouched, for true and {}', () => {
      expect(mergeSchemas(true, schema)).toBe(schema)
      expect(mergeSchemas(schema, true)).toBe(schema)
      expect(mergeSchemas({}, schema)).toBe(schema)
      expect(mergeSchemas(schema, {})).toBe(schema)
    })

    it('accepts everything when both operands do', () => {
      expect(mergeSchemas(true, true)).toBe(true)
      expect(mergeSchemas({}, true)).toStrictEqual({})
      expect(mergeSchemas(true, {})).toStrictEqual({})
      expect(mergeSchemas({}, {})).toStrictEqual({})
    })

    it('returns false as soon as one operand is false', () => {
      expect(mergeSchemas(false, schema)).toBe(false)
      expect(mergeSchemas(schema, false)).toBe(false)
      expect(mergeSchemas(false, true)).toBe(false)
      expect(mergeSchemas({}, false)).toBe(false)
      expect(mergeSchemas(false, false)).toBe(false)
    })

    it('returns the first operand when the two are deeply equal', () => {
      const a: JSONSchema = { $ref: '#/$defs/name', maxLength: 3 }
      expect(mergeSchemas(a, { maxLength: 3, $ref: '#/$defs/name' })).toBe(a)
      expect(mergeSchemas(schema, { allOf: [{ minLength: 1 }], type: 'string' })).toBe(schema)
    })
  })

  describe('shape of the result', () => {
    it("lists the first side's keys in its order, then the second side's new keys", () => {
      const merged = mergeSchemas(
        { title: 't', type: 'object', properties: { z: {}, a: {} }, minProperties: 1 },
        {
          description: 'd',
          minProperties: 2,
          properties: { m: {}, a: { type: 'string' } },
          required: ['a'],
          type: 'object',
        },
      ) as JSONSchema
      expect(Object.keys(merged)).toEqual([
        'title',
        'type',
        'properties',
        'minProperties',
        'description',
        'required',
      ])
      expect(Object.keys(merged.properties ?? {})).toEqual(['z', 'a', 'm'])
    })

    it('appends the residue after the keywords', () => {
      const merged = mergeSchemas({ pattern: '^a', anyOf: [A1] }, { anyOf: [B1], title: 't' })
      expect(Object.keys(merged as JSONSchema)).toEqual(['pattern', 'anyOf', 'title', 'allOf'])
    })

    it('hands a subschema over as it is when only one side has it', () => {
      const a: JSONSchema = {
        properties: { a: { allOf: [{ type: 'string' }] }, b: { $ref: '#/$defs/name' } },
        patternProperties: { '^x-': { type: 'string' } },
        items: { allOf: [{ type: 'number' }] },
        prefixItems: [{ allOf: [{ type: 'null' }] }],
      }
      const merged = mergeSchemas(a, { required: ['a'], minItems: 1 }) as JSONSchema
      expect(merged.properties).toBe(a.properties)
      expect(merged.patternProperties).toBe(a.patternProperties)
      expect(merged.items).toBe(a.items)
      expect(merged.prefixItems).toBe(a.prefixItems)
    })

    it('hands a property over as it is when only one side says anything about it', () => {
      const a: JSONSchema = { properties: { a: { allOf: [{ type: 'string' }] }, b: {} } }
      const b: JSONSchema = { properties: { c: { $ref: '#/$defs/name' } } }
      const merged = mergeSchemas(a, b) as JSONSchema
      expect(merged.properties?.a).toBe(a.properties?.a)
      expect(merged.properties?.b).toBe(a.properties?.b)
      expect(merged.properties?.c).toBe(b.properties?.c)
    })

    it('treats a keyword whose value is undefined as absent', () => {
      expect(
        mergeSchemas({ type: 'string', title: undefined }, { type: 'string', minLength: 3 }),
      ).toStrictEqual({ type: 'string', minLength: 3 })
      expect(
        mergeSchemas(
          { minLength: undefined, maxLength: 5 },
          { minLength: 2, maxLength: undefined },
        ),
      ).toStrictEqual({ minLength: 2, maxLength: 5 })
      expect(
        flat({ type: 'string', pattern: undefined, allOf: [{ pattern: '^a', title: undefined }] }),
      ).toStrictEqual({ type: 'string', pattern: '^a' })
    })

    it('does not add the same residue twice', () => {
      const a: JSONSchema = { pattern: '^a', if: IF_A, [THEN]: { required: ['b'] } }
      const b: JSONSchema = { pattern: 'b$', if: IF_B, else: { required: ['c'] } }
      const once = mergeSchemas(a, b)
      expect(once).toStrictEqual({
        pattern: '^a',
        if: IF_A,
        [THEN]: { required: ['b'] },
        allOf: [{ pattern: 'b$', if: IF_B, else: { required: ['c'] } }],
      })
      expect(mergeSchemas(once, b)).toStrictEqual(once)
    })

    it('reads property names such as constructor and __proto__ as plain names', () => {
      const a = JSON.parse(
        '{"properties":{"__proto__":{"type":"string"},"constructor":{"type":"number"}},"additionalProperties":false}',
      ) as JSONSchema
      const b = JSON.parse(
        '{"properties":{"toString":{"type":"boolean"},"__proto__":{"minLength":1}},"required":["constructor"]}',
      ) as JSONSchema
      const merged = mergeSchemas(deepFreeze(a), deepFreeze(b)) as JSONSchema
      const properties = merged.properties ?? {}
      expect(Object.keys(properties)).toEqual(['__proto__', 'constructor', 'toString'])
      expect(Object.getOwnPropertyDescriptor(properties, '__proto__')?.value).toStrictEqual({
        type: 'string',
        minLength: 1,
      })
      expect(Object.getOwnPropertyDescriptor(properties, 'constructor')?.value).toStrictEqual({
        type: 'number',
      })
      expect(Object.getOwnPropertyDescriptor(properties, 'toString')?.value).toBe(false)
      expect(Object.getPrototypeOf(properties)).toBe(Object.prototype)
      expect(merged.required).toEqual(['constructor'])
      expect(merged.type).toBeUndefined()
    })
  })
})

// ---------------------------------------------------------------------------
// flattenSchema
// ---------------------------------------------------------------------------

/** The schema from issue #9. */
const ISSUE_9: JSONSchema = {
  type: 'object',
  properties: { kind: { enum: ['a', 'b'] }, x: { type: 'string' } },
  required: ['kind'],
  allOf: [{ if: { properties: { kind: { const: 'a' } } }, [THEN]: { required: ['x'] } }],
}

/** Issue #9 with several conditional members. */
const ISSUE_9_SEVERAL: JSONSchema = {
  type: 'object',
  properties: { kind: { enum: ['a', 'b', 'c'] }, x: { type: 'string' }, y: { type: 'number' } },
  required: ['kind'],
  allOf: [
    { if: { properties: { kind: { const: 'a' } } }, [THEN]: { required: ['x'] } },
    { if: { properties: { kind: { const: 'b' } } }, [THEN]: { required: ['y'] } },
    {
      if: { properties: { kind: { const: 'c' } } },
      [THEN]: { properties: { x: false } },
      else: { minProperties: 2 },
    },
  ],
}

/** Issue #11: the siblings of a `$ref` apply as well. */
const ISSUE_11: JSONSchema = {
  $defs: {
    base: {
      type: 'object',
      properties: { x: { type: 'string' }, y: { type: 'number' } },
      required: ['y'],
    },
  },
  $ref: '#/$defs/base',
  required: ['x'],
}

const REF_CHAIN: JSONSchema = {
  $defs: {
    one: { $ref: '#/$defs/two', minLength: 2, title: 'one', description: 'one' },
    two: { $ref: '#/$defs/three', maxLength: 9, title: 'two', description: 'two', $comment: 'two' },
    three: { type: 'string', pattern: '^a', title: 'three', default: 'abc' },
  },
  title: 'own',
  $ref: '#/$defs/one',
  allOf: [{ title: 'member', description: 'member', $comment: 'member', examples: ['abc'] }],
}

const REF_CYCLE: JSONSchema = {
  $defs: {
    a: { $ref: '#/$defs/b', minLength: 1 },
    b: { $ref: '#/$defs/a', maxLength: 5 },
    node: { type: 'object', allOf: [{ $ref: '#/$defs/node' }, { minProperties: 1 }] },
  },
}

/** A `then` and an `else` that mean nothing where they stand. */
const STRAY_THEN: JSONSchema = {
  [THEN]: { required: ['b'] },
  else: false,
  allOf: [{ if: IF_A }],
}

/** A `minContains` and a `maxContains` that mean nothing where they stand. */
const STRAY_MIN_CONTAINS: JSONSchema = {
  minContains: 2,
  maxContains: 3,
  allOf: [{ contains: { type: 'number' } }],
}

describe('flattenSchema', () => {
  describe('allOf', () => {
    it('keeps the parent of the if/then member from issue #9', () => {
      expect(flat(deepFreeze(ISSUE_9))).toStrictEqual({
        type: 'object',
        properties: { kind: { enum: ['a', 'b'] }, x: { type: 'string' } },
        required: ['kind'],
        if: { properties: { kind: { const: 'a' } } },
        [THEN]: { required: ['x'] },
      })
    })

    it('leaves every if/then member after the first as residue', () => {
      expect(flat(deepFreeze(ISSUE_9_SEVERAL))).toStrictEqual({
        type: 'object',
        properties: {
          kind: { enum: ['a', 'b', 'c'] },
          x: { type: 'string' },
          y: { type: 'number' },
        },
        required: ['kind'],
        if: { properties: { kind: { const: 'a' } } },
        [THEN]: { required: ['x'] },
        allOf: [
          { if: { properties: { kind: { const: 'b' } } }, [THEN]: { required: ['y'] } },
          {
            if: { properties: { kind: { const: 'c' } } },
            [THEN]: { properties: { x: false } },
            else: { minProperties: 2 },
          },
        ],
      })
    })

    it('keeps every member of an allOf whose members are not objects', () => {
      const schema: JSONSchema = {
        allOf: [{ type: 'string' }, { minLength: 3 }, { pattern: '^a' }, { maxLength: 9 }],
      }
      expect(flat(deepFreeze(schema))).toStrictEqual({
        type: 'string',
        minLength: 3,
        pattern: '^a',
        maxLength: 9,
      })
    })

    it('merges object members with the parent and with each other', () => {
      const schema: JSONSchema = {
        type: 'object',
        properties: { a: { type: 'string' } },
        required: ['a'],
        allOf: [
          { properties: { b: { type: 'number' } }, required: ['b'] },
          { properties: { a: { minLength: 2 }, c: { type: 'null' } }, minProperties: 2 },
        ],
      }
      expect(flat(deepFreeze(schema))).toStrictEqual({
        type: 'object',
        properties: {
          a: { type: 'string', minLength: 2 },
          b: { type: 'number' },
          c: { type: 'null' },
        },
        required: ['a', 'b'],
        minProperties: 2,
      })
    })

    it('flattens a member that has an allOf of its own', () => {
      const schema: JSONSchema = {
        allOf: [{ allOf: [{ type: 'string' }, { allOf: [{ minLength: 1 }] }], maxLength: 5 }],
      }
      expect(flat(deepFreeze(schema))).toStrictEqual({ maxLength: 5, type: 'string', minLength: 1 })
    })

    it('puts a keyword at the top level when it is free there, into the residue when not', () => {
      const schema: JSONSchema = {
        anyOf: [A1, A2],
        allOf: [
          { anyOf: [B1, B2], not: { const: 1 }, pattern: '^a' },
          { not: { const: 2 }, pattern: 'b$', format: 'date', oneOf: [A1, B2] },
        ],
      }
      expect(flat(deepFreeze(schema))).toStrictEqual({
        anyOf: [A1, A2],
        not: { const: 1 },
        pattern: '^a',
        format: 'date',
        oneOf: [A1, B2],
        allOf: [{ anyOf: [B1, B2] }, { not: { const: 2 }, pattern: 'b$' }],
      })
    })

    it('does not let a closed member accept the properties of the parent', () => {
      const schema: JSONSchema = {
        properties: { extra: { type: 'string' } },
        allOf: [
          { type: 'object', properties: { id: { type: 'integer' } }, additionalProperties: false },
        ],
      }
      expect(flat(deepFreeze(schema))).toStrictEqual({
        properties: { extra: false, id: { type: 'integer' } },
        type: 'object',
        additionalProperties: false,
      })
    })

    it('does not give a meaning to a then or a minContains that had none', () => {
      // The parent's `then` has no `if` beside it, and the member's `if` must not become one.
      expect(flat(deepFreeze(STRAY_THEN))).toStrictEqual({ if: IF_A })
      expect(flat(deepFreeze(STRAY_MIN_CONTAINS))).toStrictEqual({ contains: { type: 'number' } })
    })

    it('returns false when a member is false or contradicts the parent', () => {
      expect(flat({ type: 'string', allOf: [false] })).toBe(false)
      expect(flat({ type: 'string', allOf: [{ type: 'number' }] })).toBe(false)
      expect(flat({ allOf: [{ const: 1 }, { const: 2 }] })).toBe(false)
      expect(flat({ type: 'string', allOf: [{ minLength: 3 }, { maxLength: 2 }] })).toBe(false)
    })

    it('ignores members that accept everything', () => {
      expect(flat({ type: 'string', allOf: [true, {}] })).toStrictEqual({ type: 'string' })
      expect(flat({ type: 'string', allOf: [] })).toStrictEqual({ type: 'string' })
    })
  })

  describe('$ref', () => {
    it('keeps the siblings of a $ref (issue #11)', () => {
      expect(body(flat(deepFreeze(ISSUE_11)))).toStrictEqual({
        required: ['x', 'y'],
        type: 'object',
        properties: { x: { type: 'string' }, y: { type: 'number' } },
      })
    })

    it('follows a chain of references', () => {
      expect(body(flat(deepFreeze(REF_CHAIN)))).toStrictEqual({
        title: 'own',
        minLength: 2,
        description: 'one',
        maxLength: 9,
        $comment: 'two',
        type: 'string',
        pattern: '^a',
        default: 'abc',
        examples: ['abc'],
      })
    })

    it("lists the schema's own keywords first, then the target's, then the members'", () => {
      const schema: JSONSchema = {
        $defs: { base: { type: 'object', minProperties: 1, title: 'base' } },
        allOf: [{ maxProperties: 5, required: ['a'] }],
        required: ['b'],
        $ref: '#/$defs/base',
        description: 'own',
      }
      const result = flat(deepFreeze(schema)) as JSONSchema
      expect(Object.keys(result)).toEqual([
        '$defs',
        'required',
        'description',
        'type',
        'minProperties',
        'title',
        'maxProperties',
      ])
      expect(result.required).toEqual(['b', 'a'])
    })

    it('skips a reference that is already being expanded', () => {
      expect(body(flat(deepFreeze({ ...REF_CYCLE, $ref: '#/$defs/a' })))).toStrictEqual({
        minLength: 1,
        maxLength: 5,
      })
      expect(body(flat(deepFreeze({ ...REF_CYCLE, $ref: '#/$defs/node' })))).toStrictEqual({
        type: 'object',
        minProperties: 1,
      })
      expect(flat(deepFreeze({ type: 'string', $ref: '#', allOf: [{ $ref: '#' }] }))).toStrictEqual(
        {
          type: 'string',
        },
      )
    })

    it('keeps a $ref that cannot be resolved, and still merges its siblings', () => {
      const schema: JSONSchema = {
        $ref: 'https://example.com/missing.json',
        type: 'string',
        allOf: [{ minLength: 2 }],
      }
      expect(flat(deepFreeze(schema))).toStrictEqual({
        type: 'string',
        $ref: 'https://example.com/missing.json',
        minLength: 2,
      })
    })

    it('lifts an unresolved $ref out of an allOf member, and leaves a second one as residue', () => {
      const schema: JSONSchema = {
        type: 'object',
        allOf: [
          { $ref: 'urn:missing:a', required: ['a'] },
          { $ref: 'urn:missing:b', required: ['b'] },
          { $ref: 'urn:missing:a', minProperties: 1 },
        ],
      }
      const resolve: RefResolver = () => undefined
      const result = flattenSchema(deepFreeze(schema), resolve)
      expect(result).toStrictEqual({
        type: 'object',
        required: ['a', 'b'],
        $ref: 'urn:missing:a',
        minProperties: 1,
        allOf: [{ $ref: 'urn:missing:b' }],
      })
      expectFlattened(result, resolve)
    })

    it('does not repeat an unresolved $ref that the residue of a member brings again', () => {
      const schema: JSONSchema = {
        title: 't',
        $ref: 'urn:missing:b',
        allOf: [
          { $ref: 'urn:missing:a', allOf: [{ $ref: 'urn:missing:b' }, { $ref: 'urn:missing:c' }] },
        ],
      }
      expect(flattenSchema(deepFreeze(schema), () => undefined)).toStrictEqual({
        title: 't',
        $ref: 'urn:missing:b',
        allOf: [{ $ref: 'urn:missing:a' }, { $ref: 'urn:missing:c' }],
      })
    })

    it('keeps an unresolved $ref that a resolved target leads to', () => {
      const schema: JSONSchema = {
        $defs: { a: { $ref: 'urn:missing:a', type: 'string' } },
        $ref: '#/$defs/a',
        minLength: 1,
      }
      expect(body(flat(deepFreeze(schema)))).toStrictEqual({
        minLength: 1,
        type: 'string',
        $ref: 'urn:missing:a',
      })
    })

    it('applies a boolean target', () => {
      const defs = { yes: true, no: false }
      expect(body(flat({ $defs: defs, $ref: '#/$defs/yes', type: 'string' }))).toStrictEqual({
        type: 'string',
      })
      expect(flat({ $defs: defs, $ref: '#/$defs/no', type: 'string' })).toBe(false)
      expect(flat({ $defs: defs, type: 'string', allOf: [{ $ref: '#/$defs/no' }] })).toBe(false)
    })

    it('does not let a closed target accept the siblings of the $ref', () => {
      const schema: JSONSchema = {
        $defs: {
          closed: {
            type: 'object',
            properties: { id: { type: 'integer' } },
            additionalProperties: false,
          },
        },
        $ref: '#/$defs/closed',
        properties: { extra: { type: 'string' } },
        required: ['id'],
      }
      expect(body(flat(deepFreeze(schema)))).toStrictEqual({
        properties: { extra: false, id: { type: 'integer' } },
        required: ['id'],
        type: 'object',
        additionalProperties: false,
      })
      expect(flat(deepFreeze({ ...schema, required: ['extra'] }))).toBe(false)
    })
  })

  describe('shape of the result', () => {
    it('returns a boolean schema as it is', () => {
      expect(flattenSchema(true, () => undefined)).toBe(true)
      expect(flattenSchema(false, () => undefined)).toBe(false)
    })

    it('returns a schema without $ref and allOf unchanged', () => {
      const schema: JSONSchema = deepFreeze({
        type: 'object',
        properties: { a: { $ref: '#/$defs/name' } },
        [THEN]: { required: ['a'] },
        minimum: 5,
        maximum: 1,
      })
      expect(flat(schema)).toStrictEqual(schema)
    })

    it('leaves nested subschemas alone', () => {
      const schema: JSONSchema = deepFreeze({
        $defs: { name: { type: 'string' } },
        properties: {
          p: { $ref: '#/$defs/name' },
          q: { allOf: [{ type: 'string' }, { minLength: 1 }] },
        },
        items: { $ref: '#/$defs/name', maxLength: 3 },
        anyOf: [{ allOf: [{ type: 'null' }] }],
        allOf: [{ required: ['p'] }],
      })
      const result = flat(schema) as JSONSchema
      expect(result.properties).toBe(schema.properties)
      expect(result.items).toBe(schema.items)
      expect(result.anyOf).toBe(schema.anyOf)
      expect(result.required).toEqual(['p'])
    })

    it('defers a nested subschema that two parts define and one of them by $ref', () => {
      const schema: JSONSchema = deepFreeze({
        $defs: { name: { type: 'string' } },
        properties: { p: { $ref: '#/$defs/name' } },
        allOf: [{ properties: { p: { minLength: 1 } } }],
      })
      expect(body(flat(schema))).toStrictEqual({
        properties: { p: { allOf: [{ $ref: '#/$defs/name' }, { minLength: 1 }] } },
      })
    })

    it('compares the residue with the final multipleOf', () => {
      // 0.75 cannot be combined with 0.5, but it divides the 1.5 that comes later.
      const schema: JSONSchema = {
        allOf: [
          { multipleOf: 0.5 },
          { multipleOf: 0.75 },
          { multipleOf: 1.5 },
          { multipleOf: 1.25 },
        ],
      }
      const result = flat(deepFreeze(schema))
      expect(result).toStrictEqual({ multipleOf: 1.5, allOf: [{ multipleOf: 1.25 }] })
      expect(flat(result)).toStrictEqual(result)
    })

    it.each([
      ['issue #9', ISSUE_9],
      ['issue #9 with several conditional members', ISSUE_9_SEVERAL],
      ['issue #11', ISSUE_11],
      ['a chain of references', REF_CHAIN],
      ['a cycle of references', { ...REF_CYCLE, $ref: '#/$defs/a' }],
    ])('is idempotent and keeps its promises for %s', (_name, schema) => {
      const resolve = pointerResolver(schema)
      const once = flattenSchema(deepFreeze(schema), resolve)
      expectFlattened(once, resolve)
      expect(flattenSchema(deepFreeze(once), resolve)).toStrictEqual(once)
    })
  })
})

// ---------------------------------------------------------------------------
// Robustness
// ---------------------------------------------------------------------------

describe('malformed input', () => {
  // Things that are not JSON Schema but that a caller may hand over all the same.
  const MALFORMED: unknown[] = [
    null,
    0,
    'schema',
    [],
    [{ type: 'string' }],
    { type: 5 },
    { type: null },
    { type: [null, 1, 'string'] },
    { enum: 'x' },
    { enum: [] },
    { required: 'a' },
    { required: [1, null, {}, 'a'] },
    { properties: 5 },
    { properties: null },
    { properties: { a: 5, b: null, c: 'x' } },
    { patternProperties: { '[': {}, '(?<x>': true, '\\-': { type: 'string' } } },
    { patternProperties: [] },
    { additionalProperties: 'no' },
    { allOf: 'x' },
    { allOf: [null, 5, 'x', [], {}] },
    { allOf: { type: 'string' } },
    { anyOf: {} },
    { oneOf: null },
    { not: 5 },
    { $ref: 5 },
    { $ref: null },
    { $ref: ['#'] },
    { prefixItems: {} },
    { prefixItems: [null, 5] },
    { items: [{ type: 'string' }] },
    { dependentRequired: [] },
    { dependentRequired: { a: 'b' } },
    { dependentSchemas: 'x' },
    { dependentSchemas: { a: null } },
    { minimum: 'a', maximum: {} },
    { minimum: null, maximum: [] },
    // Objects that throw when they are turned into a number or a string.
    { minimum: { toString: 'x' }, maximum: { valueOf: null, toString: null } },
    { minLength: Object.create(null), maxLength: 3, minItems: { toString: 1 }, maxItems: 0 },
    { multipleOf: { toString: null }, minProperties: [{ toString: 0 }], maxProperties: 1 },
    { multipleOf: 'x' },
    { multipleOf: 0 },
    { multipleOf: -2 },
    { multipleOf: Number.NaN, allOf: [{ multipleOf: 2 }, { multipleOf: Number.NaN }] },
    { if: 5, [THEN]: 'x', else: null },
    { contains: null, minContains: 'x' },
    { const: undefined, title: undefined, type: undefined },
    { minLength: null, maxLength: [] },
    { uniqueItems: 'yes' },
    { format: 7, pattern: 7 },
    { propertyNames: 3, unevaluatedProperties: 'x', unevaluatedItems: null },
  ]
  // Well-formed schemas that share keywords with the above.
  const SOUND: JSONSchemaDefinition[] = [
    true,
    false,
    {},
    { type: ['string', 'null'], enum: ['a', null], minLength: 1, maxLength: 3, pattern: 'a' },
    { type: 'number', minimum: 0, maximum: 9, multipleOf: 3, format: 'x', const: 3 },
    {
      type: 'object',
      properties: { a: {}, b: false },
      patternProperties: { '^x-': {} },
      additionalProperties: false,
      required: ['a'],
      dependentRequired: { a: ['b'] },
      dependentSchemas: { a: {} },
      propertyNames: {},
      unevaluatedProperties: false,
    },
    {
      type: 'array',
      items: {},
      prefixItems: [{}],
      contains: {},
      minContains: 1,
      unevaluatedItems: false,
    },
    { anyOf: [{}], oneOf: [{}], not: {}, if: {}, [THEN]: {}, else: {}, allOf: [{ $ref: '#' }] },
    { $ref: '#/$defs/x', allOf: [{ type: 'string' }] },
  ]
  const ALL = deepFreeze([...MALFORMED, ...SOUND]) as JSONSchemaDefinition[]

  it('never makes mergeSchemas throw or write to its input', () => {
    for (const a of ALL) {
      for (const b of ALL) expect(() => mergeSchemas(a, b)).not.toThrow()
    }
  })

  it('never makes flattenSchema throw or write to its input', () => {
    const resolvers: RefResolver[] = [
      () => undefined,
      () => true,
      () => false,
      () => null as unknown as undefined,
      ...ALL.map((target) => () => target),
    ]
    for (const resolve of resolvers) {
      for (const schema of ALL) expect(() => flattenSchema(schema, resolve)).not.toThrow()
      expect(() => flattenSchema({ allOf: ALL }, resolve)).not.toThrow()
      expect(() => flattenSchema({ $ref: '#', allOf: [...ALL].reverse() }, resolve)).not.toThrow()
    }
  })

  it('does not ask the resolver about a $ref that is not a string', () => {
    const asked: unknown[] = []
    const resolve: RefResolver = (ref) => {
      asked.push(ref)
      return undefined
    }
    const schema = { $ref: 5, type: 'string', allOf: [{ $ref: null }, { $ref: ['#'] }] }
    expect(flattenSchema(schema as unknown as JSONSchema, resolve)).toStrictEqual({
      type: 'string',
    })
    expect(asked).toEqual([])
  })
})

// ---------------------------------------------------------------------------
// Agreement with Ajv
// ---------------------------------------------------------------------------

const SCALARS: unknown[] = [
  null,
  true,
  false,
  0,
  1,
  2,
  3,
  -1,
  1.5,
  2.5,
  3.75,
  4,
  6,
  12,
  '',
  'a',
  'ab',
  'abc',
  'b',
  'bab',
  '2020-01-01',
  'x@y.zz',
]
/** Property names of generated instances: plain ones and ones that match `^x-` or `^y-`. */
const KEYS = ['a', 'b', 'c', 'x-1', 'x-2', 'y-1']

function randomValue(r: Prng, depth: number): unknown {
  const roll = r.next()
  if (depth <= 0 || roll < 0.4) return r.pick(SCALARS)
  if (roll < 0.65) return Array.from({ length: r.int(0, 4) }, () => randomValue(r, depth - 1))
  const out: Record<string, unknown> = {}
  for (let n = r.int(0, 4); n > 0; n--) out[r.pick(KEYS)] = randomValue(r, depth - 1)
  return out
}

/** The values every schema of the corpus is asked about. */
function valuePool(): unknown[] {
  const values: unknown[] = [
    ...SCALARS,
    [],
    [1],
    [1, 1],
    [1, 2, 3],
    ['a', 1],
    ['a', 'ab', 'abc'],
    [null, [], {}],
    {},
    { a: 1 },
    { a: 'ab' },
    { a: 1, b: 1 },
    { a: 'ab', b: 2, c: null },
    { b: 1 },
    { c: 1 },
    { 'x-1': 'ab' },
    { 'x-1': 'a' },
    { 'x-1': 1 },
    { 'x-1': 'abcdefg' },
    { a: 'ab', 'x-1': 'ab' },
    { 'x-1': 'ab', 'x-2': 1, 'y-1': 2 },
    { 'y-1': 'a', c: null },
    { Abc: 'x' },
    { Abc: 1 },
    { Abc: '', abc: 1 },
    { abc: 1 },
    // For the schemas of issues #9 and #11.
    { kind: 'a' },
    { kind: 'a', x: 's' },
    { kind: 'b' },
    { kind: 'b', y: 1 },
    { kind: 'c' },
    { kind: 'c', x: 's' },
    { kind: 'c', y: 1 },
    { kind: 'd', x: 's' },
    { x: 's' },
    { x: 's', y: 1 },
    { y: 1 },
    { x: 1, y: 's' },
    { id: 1 },
    { id: 1, extra: 's' },
    { id: 's' },
    { extra: 's' },
  ]
  const r = createPrng(20261214)
  for (let i = 0; i < 110; i++) values.push(randomValue(r, 3))
  return values
}

/**
 * What a generated case may contain. Each flag keeps a case away from something
 * on which Ajv and a merged schema cannot be compared.
 *
 * The first two are about a weakness of Ajv 8: it loses track of the evaluated
 * properties when a subschema that applies only to some values (`anyOf`,
 * `oneOf`, `if`, `dependentSchemas`) meets a keyword that depends on them. In
 * `allErrors` mode, which `createAjv` turns on, it throws a TypeError while it
 * validates an object against `patternProperties` next to such a subschema, or
 * next to a `$ref` to a schema with `patternProperties`. And it takes a
 * property that a `$ref` or an `allOf` member evaluated for unevaluated when an
 * `if` or an `anyOf` beside it names properties too.
 *
 * The flags avoid the combinations met so far, and the corpus below is free of
 * them. Should Ajv throw a TypeError or a ReferenceError from its generated
 * code on a changed corpus, it is one more of these, not a fault of the merge.
 */
interface Shape {
  /**
   * Use `anyOf`, `oneOf`, `if` and `dependentSchemas`. A case without them may
   * use `patternProperties`, and a document without them may close itself with
   * `unevaluatedProperties` and `unevaluatedItems`.
   */
  branches: boolean
  /** Use `patternProperties`. Never with branches, and never in a document. */
  patterns: boolean
  /**
   * `additionalProperties` may be a schema. Property names then never match a
   * pattern, because a named key that matches a pattern of the other side is a
   * documented approximation when the naming side has such a schema.
   */
  additionalSchemas: boolean
  /**
   * Use `prefixItems`, and no `uniqueItems`. When a schema object has both and
   * its `items` names a type, Ajv compares only the items of that type, and so
   * misses equal items at the `prefixItems` positions. So a case has tuples or
   * unique items, not both.
   */
  tuples: boolean
}

const TYPE_NAMES = ['null', 'boolean', 'object', 'array', 'number', 'integer', 'string']
/**
 * Patterns for `patternProperties`. No key matches both: different patterns
 * that match the same key are a documented approximation.
 */
const KEY_PATTERNS = ['^x-', '^y-']
/**
 * Integers and binary fractions. A decimal fraction such as 0.1 is not exact in
 * floating point, so whether it divides another number depends on rounding.
 */
const MULTIPLES = [1, 2, 3, 4, 6, 0.5, 1.5, 0.25, 2.5]

/**
 * A random schema of at most `depth` levels of subschemas. Keywords that `like`
 * has are likely, so that two schemas often meet on a keyword, and its `type`
 * and `enum` are often taken over, so that the two do not always exclude each
 * other. There is no `allOf`, `$ref`, `unevaluatedProperties` or
 * `unevaluatedItems`: the callers add those where they are wanted.
 */
function randomSchema(
  r: Prng,
  depth: number,
  shape: Shape,
  like: JSONSchemaDefinition = true,
): JSONSchemaDefinition {
  if (r.next() < 0.05) return r.next() < 0.6
  const s: JSONSchema = {}
  const bias: JSONSchema = typeof like === 'object' ? like : {}
  const want = (keyword: string, chance: number) =>
    r.next() < (Object.hasOwn(bias, keyword) ? 0.6 : chance)
  const some = <T>(pool: readonly T[], most: number): T[] => [
    ...new Set(Array.from({ length: r.int(1, most) }, () => r.pick(pool))),
  ]
  const sub = () => randomSchema(r, depth - 1, shape)
  const subs = (most: number) => Array.from({ length: r.int(1, most) }, sub)
  const nested = depth > 0
  const names = shape.additionalSchemas ? ['a', 'b', 'c'] : ['a', 'b', 'c', 'x-1', 'x-2']

  if (want('type', 0.3)) {
    const fresh = r.next() < 0.7 ? r.pick(TYPE_NAMES) : some(TYPE_NAMES, 3)
    s.type = bias.type !== undefined && r.next() < 0.6 ? bias.type : fresh
  }
  if (want('const', 0.04)) s.const = r.pick(SCALARS)
  if (want('enum', 0.08)) {
    const known = bias.enum !== undefined && r.next() < 0.6 ? bias.enum : []
    s.enum = some([...known, ...some(SCALARS, 6)], 6)
  }

  if (want('minimum', 0.1)) s.minimum = r.int(-1, 4)
  if (want('maximum', 0.1)) s.maximum = r.int(0, 6)
  if (want('exclusiveMinimum', 0.05)) s.exclusiveMinimum = r.int(-1, 3)
  if (want('exclusiveMaximum', 0.05)) s.exclusiveMaximum = r.int(1, 6)
  if (want('multipleOf', 0.1)) s.multipleOf = r.pick(MULTIPLES)

  if (want('minLength', 0.1)) s.minLength = r.int(0, 3)
  if (want('maxLength', 0.1)) s.maxLength = r.int(0, 4)
  if (want('pattern', 0.08)) s.pattern = r.pick(['^a', 'b$', '^[a-c]*$', '^\\d'])
  if (want('format', 0.05)) s.format = r.pick(['date', 'email', 'ipv4'])

  if (want('minItems', 0.1)) s.minItems = r.int(0, 3)
  if (want('maxItems', 0.1)) s.maxItems = r.int(0, 4)
  if (!shape.tuples && want('uniqueItems', 0.1)) s.uniqueItems = r.next() < 0.8
  if (nested && want('items', 0.12)) s.items = sub()
  if (nested && shape.tuples && want('prefixItems', 0.12)) s.prefixItems = subs(3)
  if (nested && want('contains', 0.06)) {
    // With the same `contains` on both sides, minContains and maxContains are merged.
    s.contains = bias.contains !== undefined && r.next() < 0.5 ? bias.contains : sub()
    if (r.next() < 0.4) s.minContains = r.int(0, 2)
    if (r.next() < 0.4) s.maxContains = r.int(1, 3)
  }
  // Without `contains` this means nothing, and the merge has to drop it.
  if (r.next() < 0.02) s.minContains = 2

  if (nested && want('properties', 0.2)) {
    s.properties = {}
    for (const name of some(names, 3)) s.properties[name] = sub()
  }
  if (want('required', 0.12)) s.required = some(['a', 'b', 'c', 'x-1', 'y-1'], 2)
  if (nested && shape.patterns && want('patternProperties', 0.1)) {
    s.patternProperties = {}
    for (const pattern of some(KEY_PATTERNS, 2)) s.patternProperties[pattern] = sub()
  }
  if (want('additionalProperties', 0.1)) {
    s.additionalProperties =
      nested && shape.additionalSchemas && r.next() < 0.6 ? sub() : r.next() < 0.3
  }
  if (want('minProperties', 0.06)) s.minProperties = r.int(0, 2)
  if (want('maxProperties', 0.06)) s.maxProperties = r.int(0, 3)
  if (want('propertyNames', 0.04)) s.propertyNames = { pattern: r.pick(['^[a-c]$', '^x-', '-']) }
  if (want('dependentRequired', 0.04)) s.dependentRequired = { [r.pick(names)]: some(names, 2) }
  if (nested && shape.branches && want('dependentSchemas', 0.05)) {
    s.dependentSchemas = { [r.pick(names)]: sub() }
  }

  if (nested && shape.branches && want('anyOf', 0.08)) s.anyOf = subs(3)
  if (nested && shape.branches && want('oneOf', 0.06)) s.oneOf = subs(3)
  if (nested && want('not', 0.05)) s.not = sub()
  if (nested && shape.branches && want('if', 0.1)) {
    // With the same `if` on both sides, then and else are merged.
    s.if = bias.if !== undefined && r.next() < 0.5 ? bias.if : sub()
    if (r.next() < 0.7) s[THEN] = sub()
    if (r.next() < 0.5) s.else = sub()
  }
  // Without `if` this means nothing, and the merge has to drop it.
  if (nested && r.next() < 0.02) s.else = sub()

  if (want('title', 0.05)) s.title = r.pick(['one', 'two'])
  if (want('default', 0.03)) s.default = r.pick(SCALARS)
  return s
}

/** Simple subschemas for the object-heavy corpus, so that a verdict hinges on the keys. */
const LEAVES: JSONSchemaDefinition[] = [
  true,
  false,
  {},
  { type: 'string' },
  { type: 'number' },
  { type: 'integer' },
  { type: ['string', 'null'] },
  { minimum: 2 },
  { maximum: 2 },
  { minLength: 2 },
  { enum: [1, 'a', 'ab'] },
  { const: 1 },
]

/** A random schema that is all about property names, where the scoping rules live. */
function randomObjectSchema(r: Prng, depth: number, shape: Shape): JSONSchema {
  const s: JSONSchema = {}
  const some = <T>(pool: readonly T[], most: number): T[] => [
    ...new Set(Array.from({ length: r.int(1, most) }, () => r.pick(pool))),
  ]
  const leaf = (): JSONSchemaDefinition =>
    depth > 0 && r.next() < 0.15 ? randomObjectSchema(r, depth - 1, shape) : r.pick(LEAVES)
  const names = shape.additionalSchemas ? ['a', 'b', 'c'] : ['a', 'b', 'c', 'x-1', 'x-2', 'y-1']

  if (r.next() < 0.4) s.type = 'object'
  if (r.next() < 0.75) {
    s.properties = {}
    for (const name of some(names, 3)) s.properties[name] = leaf()
  }
  if (shape.patterns && r.next() < 0.45) {
    s.patternProperties = {}
    for (const pattern of some(KEY_PATTERNS, 2)) s.patternProperties[pattern] = leaf()
  }
  if (r.next() < 0.5) {
    s.additionalProperties = shape.additionalSchemas && r.next() < 0.6 ? leaf() : r.next() < 0.3
  }
  if (r.next() < 0.35) s.required = some(['a', 'b', 'c', 'x-1', 'y-1'], 2)
  if (r.next() < 0.1) s.minProperties = r.int(0, 2)
  if (r.next() < 0.1) s.maxProperties = r.int(1, 3)
  if (r.next() < 0.08) s.propertyNames = { pattern: r.pick(['^[a-c]$', '^x-', '-']) }
  if (r.next() < 0.08) s.dependentRequired = { [r.pick(names)]: some(names, 2) }
  if (shape.branches && depth > 0 && r.next() < 0.15) {
    s.dependentSchemas = { [r.pick(names)]: randomObjectSchema(r, 0, shape) }
  }
  return s
}

function shapeOf(r: Prng): Shape {
  const branches = r.next() < 0.5
  return {
    branches,
    patterns: !branches,
    additionalSchemas: r.next() < 0.5,
    tuples: r.next() < 0.5,
  }
}

/** A schema that may hold an `allOf` of its own, to be folded in by the merge. */
function withOwnAllOf(r: Prng, schema: JSONSchemaDefinition, shape: Shape): JSONSchemaDefinition {
  if (typeof schema === 'boolean' || r.next() > 0.25) return schema
  const members = Array.from({ length: r.int(1, 2) }, () => randomSchema(r, 1, shape, schema))
  return { ...schema, allOf: members }
}

interface GeneratedPair {
  a: JSONSchemaDefinition
  b: JSONSchemaDefinition
}

function generatedPairs(): GeneratedPair[] {
  const pairs: GeneratedPair[] = []
  for (let i = 0; i < 160; i++) {
    const r = createPrng(1_000 + i)
    const shape = shapeOf(r)
    const a = randomSchema(r, 2, shape)
    const b = randomSchema(r, 2, shape, a)
    pairs.push({ a: withOwnAllOf(r, a, shape), b: withOwnAllOf(r, b, shape) })
  }
  for (let i = 0; i < 160; i++) {
    const r = createPrng(2_000 + i)
    const shape = shapeOf(r)
    pairs.push({ a: randomObjectSchema(r, 1, shape), b: randomObjectSchema(r, 1, shape) })
  }
  return pairs
}

/**
 * A random document: `$defs` that may refer to later `$defs` (so that there
 * are chains but no cycles, which Ajv cannot validate), and a root that refers
 * to them from its `$ref` and from `allOf` members.
 */
function randomDocument(r: Prng): JSONSchema {
  const shape = { ...shapeOf(r), patterns: false }
  const root = randomSchema(r, 2, shape)
  const document: JSONSchema = typeof root === 'boolean' ? {} : root
  const defs: Record<string, JSONSchemaDefinition> = {}
  const count = r.int(1, 3)
  const refTo = (from: number): JSONSchema => ({ $ref: `#/$defs/d${r.int(from, count - 1)}` })
  for (let d = 0; d < count; d++) {
    const def = r.next() < 0.3 ? randomObjectSchema(r, 1, shape) : randomSchema(r, 2, shape, root)
    const refers = typeof def === 'object' && d < count - 1 && r.next() < 0.4
    defs[`d${d}`] = refers ? { ...def, ...refTo(d + 1) } : withOwnAllOf(r, def, shape)
  }
  document.$defs = defs
  if (r.next() < 0.6) document.$ref = refTo(0).$ref
  if (r.next() < 0.7) {
    document.allOf = Array.from({ length: r.int(1, 3) }, () => {
      const roll = r.next()
      if (roll < 0.4) return refTo(0)
      const member = randomSchema(r, 2, shape, root)
      return typeof member === 'object' && roll < 0.6 ? { ...member, ...refTo(0) } : member
    })
  }
  // `unevaluated*` at the root sees through `$ref` and `allOf`, so folding those
  // in keeps its meaning. In a member it would not see the root's keywords: that
  // is the documented approximation, and the generator stays away from it.
  if (!shape.branches) {
    if (r.next() < 0.25)
      document.unevaluatedProperties = r.next() < 0.6 ? false : { type: 'string' }
    if (r.next() < 0.25) document.unevaluatedItems = r.next() < 0.6 ? false : { type: 'number' }
  }
  return document
}

/** Hand-written documents: the ones from the tests above and a few that Ajv can judge. */
const DOCUMENTS: JSONSchema[] = [
  ISSUE_9,
  ISSUE_9_SEVERAL,
  ISSUE_11,
  REF_CHAIN,
  STRAY_THEN,
  STRAY_MIN_CONTAINS,
  {
    $defs: {
      closed: {
        type: 'object',
        properties: { id: { type: 'integer' } },
        additionalProperties: false,
      },
    },
    $ref: '#/$defs/closed',
    properties: { extra: { type: 'string' } },
  },
  {
    $defs: { base: { type: 'object', properties: { id: { type: 'integer' } }, required: ['id'] } },
    $ref: '#/$defs/base',
    properties: { extra: { type: 'string' } },
    unevaluatedProperties: false,
  },
  {
    $defs: {
      base: {
        properties: { a: { type: 'string' } },
        patternProperties: { '^x-': { minLength: 2 } },
      },
      named: { properties: { 'x-1': { maxLength: 3 }, b: { type: 'number' } } },
    },
    allOf: [{ $ref: '#/$defs/base' }, { $ref: '#/$defs/named' }],
    additionalProperties: false,
  },
  {
    $defs: { item: { type: 'number', minimum: 1 } },
    type: 'array',
    prefixItems: [{ type: 'string' }],
    allOf: [
      {
        prefixItems: [{ minLength: 1 }, { $ref: '#/$defs/item' }],
        items: { $ref: '#/$defs/item' },
      },
      { items: { maximum: 3 }, contains: { const: 2 } },
      { contains: { const: 3 }, maxContains: 1 },
    ],
    unevaluatedItems: false,
  },
  {
    allOf: [{ multipleOf: 0.5 }, { multipleOf: 0.75 }, { multipleOf: 1.5 }, { multipleOf: 1.25 }],
  },
  {
    type: ['string', 'number', 'null'],
    allOf: [
      { minLength: 3, minimum: 2 },
      { maxLength: 2 },
      { anyOf: [{ maximum: 3 }, { const: 12 }] },
    ],
  },
]

/** A member that closes itself with `unevaluatedProperties`, which does not see its siblings. */
const CLOSED_MEMBER: JSONSchema = {
  properties: { extra: { type: 'string' } },
  allOf: [{ properties: { id: { type: 'integer' } }, unevaluatedProperties: false }],
}

/** The same, where the member can evaluate more than its own `properties`. */
const CLOSED_MEMBER_WITH_BRANCHES: JSONSchema = {
  properties: { extra: { type: 'string' } },
  allOf: [
    {
      properties: { id: { type: 'integer' } },
      anyOf: [{ properties: { a: {} } }, { properties: { b: {} } }],
      unevaluatedProperties: false,
    },
  ],
}

const PAIR_CASES = PAIR_GROUPS.flatMap(([, group]) => group)

describe('agreement with Ajv', () => {
  const values = valuePool()
  const ajv = createAjv()

  /**
   * Compares the verdicts on every value of the pool. Returns a description of
   * the first disagreement, and counts the valid and invalid verdicts.
   */
  function compare(
    original: JSONSchemaDefinition,
    merged: JSONSchemaDefinition,
    tally: { valid: number; invalid: number },
  ): string | undefined {
    const expected = ajv.compile(original)
    const actual = ajv.compile(merged)
    for (const value of values) {
      const verdict = expected(value)
      if (verdict) tally.valid++
      else tally.invalid++
      if (actual(value) !== verdict) {
        return `${JSON.stringify(value)} is ${verdict ? 'valid' : 'invalid'} for ${JSON.stringify(
          original,
        )} but not for ${JSON.stringify(merged)}`
      }
    }
    return undefined
  }

  /** A corpus is worth something only if both verdicts are common in it. */
  function expectBothVerdicts(tally: { valid: number; invalid: number }): void {
    const total = tally.valid + tally.invalid
    expect(tally.valid / total).toBeGreaterThan(0.1)
    expect(tally.invalid / total).toBeGreaterThan(0.1)
  }

  it('mergeSchemas(a, b) accepts what { allOf: [a, b] } accepts: the cases above', () => {
    const tally = { valid: 0, invalid: 0 }
    const cases = PAIR_CASES.filter((pair) => !pair.approximation && !pair.uncompilable)
    for (const { name, a, b } of cases) {
      const merged = mergeSchemas(a, b)
      const problem = compare(
        { $defs: PAIR_DEFS, allOf: [a, b] },
        { $defs: PAIR_DEFS, allOf: [merged] },
        tally,
      )
      expect(problem, name).toBeUndefined()
    }
    expect(cases.length).toBeGreaterThan(100)
    expectBothVerdicts(tally)
  })

  // The pairs that the test above leaves out are the ones below, and each of
  // them is left out for a reason that Ajv itself confirms.
  it('mergeSchemas(a, b) differs from { allOf: [a, b] } where an approximation is documented', () => {
    const cases = PAIR_CASES.filter((pair) => pair.approximation)
    expect(cases.length).toBeGreaterThan(0)
    for (const { name, a, b } of cases) {
      const problem = compare({ allOf: [a, b] }, mergeSchemas(a, b), { valid: 0, invalid: 0 })
      expect(problem, name).toBeDefined()
    }
  })

  it('leaves out the pairs that Ajv cannot compile', () => {
    const cases = PAIR_CASES.filter((pair) => pair.uncompilable)
    expect(cases.length).toBeGreaterThan(0)
    for (const { name, a, b } of cases) {
      expect(() => ajv.compile({ allOf: [a, b] }), name).toThrow()
    }
  })

  it(
    'mergeSchemas(a, b) accepts what { allOf: [a, b] } accepts: generated pairs',
    {
      timeout: 60_000,
    },
    () => {
      const tally = { valid: 0, invalid: 0 }
      const pairs = generatedPairs()
      let impossible = 0
      for (const { a, b } of pairs) {
        const merged = mergeSchemas(deepFreeze(a), deepFreeze(b))
        if (merged === false) impossible++
        expect(compare({ allOf: [a, b] }, merged, tally)).toBeUndefined()
        // Merging is deterministic.
        expect(mergeSchemas(a, b)).toStrictEqual(merged)
      }
      expectBothVerdicts(tally)
      // Some pairs have to be impossible, and most of them possible.
      expect(impossible).toBeGreaterThan(10)
      expect(impossible).toBeLessThan(pairs.length / 2)
    },
  )

  it('flattenSchema(schema) accepts what the schema accepts: hand-written documents', () => {
    const tally = { valid: 0, invalid: 0 }
    for (const document of DOCUMENTS) {
      const resolve = pointerResolver(document)
      const flattened = flattenSchema(deepFreeze(document), resolve)
      expectFlattened(flattened, resolve)
      // Nested references still point into the document's `$defs`.
      const problem = compare(document, { $defs: document.$defs ?? {}, allOf: [flattened] }, tally)
      expect(problem).toBeUndefined()
      expect(flattenSchema(flattened, resolve)).toStrictEqual(flattened)
    }
    expectBothVerdicts(tally)
  })

  it('flattenSchema(schema) keeps a member that closes itself closed to its siblings', () => {
    const flattened = flat(deepFreeze(CLOSED_MEMBER))
    // `extra` is not evaluated inside the member, so the original forbids it.
    expect(flattened).toStrictEqual({
      properties: { extra: false, id: { type: 'integer' } },
      additionalProperties: false,
    })
    expect(compare(CLOSED_MEMBER, flattened, { valid: 0, invalid: 0 })).toBeUndefined()
  })

  it.each([
    [
      'a $ref target that closes itself',
      {
        $defs: { base: { properties: { id: { type: 'integer' } }, unevaluatedProperties: false } },
        $ref: '#/$defs/base',
        properties: { extra: { type: 'string' } },
      },
    ],
    [
      'a member with unevaluatedProperties in schema form',
      {
        properties: { extra: { type: 'string' }, flag: { type: 'boolean' } },
        allOf: [{ properties: { id: {} }, unevaluatedProperties: { type: 'boolean' } }],
      },
    ],
    [
      'a member that has additionalProperties as well',
      {
        properties: { extra: { type: 'string' } },
        allOf: [
          {
            properties: { id: {} },
            additionalProperties: { minLength: 2 },
            unevaluatedProperties: false,
          },
        ],
      },
    ],
    [
      'a member that closes itself next to the unevaluatedProperties of the schema',
      {
        properties: { extra: { type: 'string' } },
        allOf: [{ properties: { id: {} }, unevaluatedProperties: { type: 'string' } }],
        unevaluatedProperties: false,
      },
    ],
    [
      'a member that closes its items',
      {
        prefixItems: [{}, { type: 'string' }],
        allOf: [{ prefixItems: [{ type: 'integer' }], unevaluatedItems: false }],
      },
    ],
    [
      'a member with unevaluatedItems next to items',
      {
        allOf: [
          {
            prefixItems: [{ type: 'integer' }],
            items: { type: 'string' },
            unevaluatedItems: false,
          },
        ],
        maxItems: 3,
      },
    ],
  ])('flattenSchema(schema) accepts what the schema accepts: %s', (_name, document) => {
    const resolve = pointerResolver(document as JSONSchema)
    const flattened = flattenSchema(deepFreeze(document as JSONSchema), resolve)
    expectFlattened(flattened, resolve)
    const problem = compare(
      document,
      { $defs: (document as JSONSchema).$defs ?? {}, allOf: [flattened] },
      { valid: 0, invalid: 0 },
    )
    expect(problem).toBeUndefined()
    expect(flattenSchema(flattened, resolve)).toStrictEqual(flattened)
  })

  it('closes a subschema that closes itself before it is merged with its counterpart', () => {
    // The two `address` schemas are schemas of their own: the closed one does not see
    // the `zip` that the other one adds, so an address with `zip` is not valid.
    const closedAddress = { properties: { city: { type: 'string' } }, unevaluatedProperties: false }
    const withZip = { properties: { zip: { type: 'string' } } }
    const original = {
      allOf: [{ properties: { address: closedAddress } }, { properties: { address: withZip } }],
    }
    const merged = mergeSchemas(
      deepFreeze({ properties: { address: closedAddress } }),
      deepFreeze({ properties: { address: withZip } }),
    )

    expect(merged).toStrictEqual({
      properties: {
        address: {
          properties: { city: { type: 'string' }, zip: false },
          additionalProperties: false,
        },
      },
    })
    const expected = ajv.compile(original)
    const actual = ajv.compile(merged)
    for (const value of [
      {},
      { address: {} },
      { address: { city: 'x' } },
      { address: { zip: 'x' } },
      { address: { city: 'x', zip: 'x' } },
      { address: { city: 1 } },
      { address: { other: 1 } },
      { address: 5 },
    ]) {
      expect(actual(value), JSON.stringify(value)).toBe(expected(value))
    }
    // A subschema that has nothing to be merged with stays as it is written.
    expect(
      mergeSchemas({ properties: { address: closedAddress } }, { required: ['address'] }),
    ).toEqual({
      properties: { address: closedAddress },
      required: ['address'],
    })
    // And so do the two schemas themselves: the caller knows whether one sees the other.
    expect(mergeSchemas(closedAddress, withZip)).toStrictEqual({
      properties: { city: { type: 'string' }, zip: { type: 'string' } },
      unevaluatedProperties: false,
    })
  })

  it('flattenSchema(schema) is too permissive for a closed member that has branches', () => {
    const flattened = flat(deepFreeze(CLOSED_MEMBER_WITH_BRANCHES))
    // The member is left as it is, so its `unevaluatedProperties` becomes that of the whole.
    expect(flattened).toMatchObject({ unevaluatedProperties: false })
    expect(compare(CLOSED_MEMBER_WITH_BRANCHES, flattened, { valid: 0, invalid: 0 })).toBeDefined()
  })

  it(
    'flattenSchema(schema) accepts what the schema accepts: generated documents',
    {
      timeout: 60_000,
    },
    () => {
      const tally = { valid: 0, invalid: 0 }
      const count = 180
      let impossible = 0
      let residue = 0
      for (let i = 0; i < count; i++) {
        const document = deepFreeze(randomDocument(createPrng(3_000 + i)))
        const resolve = pointerResolver(document)
        const flattened = flattenSchema(document, resolve)
        if (flattened === false) impossible++
        else if (typeof flattened === 'object' && flattened.allOf) residue++
        expectFlattened(flattened, resolve)
        const problem = compare(
          document,
          { $defs: document.$defs ?? {}, allOf: [flattened] },
          tally,
        )
        expect(problem).toBeUndefined()
        // Flattening again changes nothing.
        expect(flattenSchema(deepFreeze(flattened), resolve)).toStrictEqual(flattened)
      }
      expectBothVerdicts(tally)
      // Most documents have to be possible, and some have to leave residue.
      expect(impossible).toBeLessThan(count / 2)
      expect(residue).toBeGreaterThan(5)
    },
  )
})
