import { describe, expect, it } from 'vitest'
import type { JSONSchemaDefinition, RefResolver } from '../src/introspect/json-schema'
import { validateJsonSchema } from '../src/introspect/json-schema-validate'
import { type Prng, createPrng } from '../src/prng'
import { createAjv } from './helpers/ajv'

const UUID = '2eb8aa08-aa98-11ea-b4aa-73b441d16380'

/**
 * The `then` keyword, for use as a computed key. Biome's noThenProperty rule
 * rejects a literal `then` key, as it would make a real object thenable.
 */
const THEN = 'then'

/** Readable form of a value for assertion messages, including non-JSON ones. */
function show(value: unknown): string {
  if (value === undefined) return 'undefined'
  if (typeof value === 'number' && !Number.isFinite(value)) return String(value)
  if (typeof value === 'function' || typeof value === 'symbol' || typeof value === 'bigint') {
    return String(value)
  }
  return (
    JSON.stringify(value, (_key, v) => {
      if (v === undefined) return '<undefined>'
      if (typeof v === 'number' && !Number.isFinite(v)) return `<${v}>`
      if (typeof v === 'function' || typeof v === 'symbol' || typeof v === 'bigint') {
        return `<${String(v)}>`
      }
      return v
    }) ?? String(value)
  )
}

interface Row {
  name: string
  schema: JSONSchemaDefinition
  valid?: unknown[]
  invalid?: unknown[]
}

function runRows(rows: Row[]): void {
  it.each(rows)('$name', ({ schema, valid = [], invalid = [] }) => {
    for (const value of valid) {
      expect(validateJsonSchema(schema, value), `should accept ${show(value)}`).toBe(true)
    }
    for (const value of invalid) {
      expect(validateJsonSchema(schema, value), `should reject ${show(value)}`).toBe(false)
    }
  })
}

/** For the tests that loop over many cases: the default of 5 s is tight on a busy machine. */
const SLOW = 60_000

// ── Keyword table ────────────────────────────────────────────────────────────
//
// Schemas and values here are valid draft 2020-12 and plain JSON, so Ajv can
// check the table itself: see "the keyword table agrees with Ajv" below.

const KEYWORD_ROWS: Row[] = [
  // boolean schemas
  { name: 'true accepts everything', schema: true, valid: [0, '', null, false, {}, [], [1, 'a']] },
  { name: 'false accepts nothing', schema: false, invalid: [0, '', null, false, {}, []] },
  { name: 'the empty schema accepts everything', schema: {}, valid: [0, '', null, {}, []] },

  // type
  { name: 'type string', schema: { type: 'string' }, valid: ['', 'a'], invalid: [1, null, {}, []] },
  {
    name: 'type number',
    schema: { type: 'number' },
    valid: [0, -1.5, 1e300],
    invalid: ['1', null, true, [], {}],
  },
  {
    name: 'type integer accepts 1.0',
    schema: { type: 'integer' },
    valid: [0, -3, Number('1.0'), 2e21],
    invalid: [1.5, '1', null, true],
  },
  {
    name: 'type boolean',
    schema: { type: 'boolean' },
    valid: [true, false],
    invalid: [0, 1, 'true', null],
  },
  { name: 'type null', schema: { type: 'null' }, valid: [null], invalid: [0, '', false, {}, []] },
  {
    name: 'type object',
    schema: { type: 'object' },
    valid: [{}, { a: 1 }],
    invalid: [[], null, 'a', 1],
  },
  {
    name: 'type array',
    schema: { type: 'array' },
    valid: [[], [1, 'a']],
    invalid: [{}, null, 'a', 1],
  },
  {
    name: 'type as a list',
    schema: { type: ['string', 'null', 'integer'] },
    valid: ['a', null, 3],
    invalid: [1.5, true, {}, []],
  },

  // enum, const
  {
    name: 'enum compares deeply and ignores key order',
    schema: { enum: [1, 'a', null, [1, 2], { a: 1, b: [true] }] },
    valid: [1, 'a', null, [1, 2], { b: [true], a: 1 }],
    invalid: [2, 'A', '1', true, [2, 1], [1, 2, 3], [1], { a: 1 }, { a: 1, b: [true], c: 0 }, {}],
  },
  {
    name: 'enum keeps 0, false, "" and null apart',
    schema: { enum: [0, ''] },
    valid: [0, -0, ''],
    invalid: [false, null, [], {}, '0'],
  },
  {
    name: 'const with nested data ignores key order',
    schema: { const: { a: [1, { b: null }], c: 'x' } },
    valid: [{ c: 'x', a: [1, { b: null }] }],
    invalid: [
      { a: [1, { b: null }] },
      { a: [{ b: null }, 1], c: 'x' },
      { a: [1, { b: null }], c: 'x', d: 1 },
      { a: [1, { b: 0 }], c: 'x' },
      { a: [1, {}], c: 'x' },
    ],
  },
  { name: 'const null', schema: { const: null }, valid: [null], invalid: [0, false, '', {}, []] },
  {
    name: 'const 1',
    schema: { const: 1 },
    valid: [1, Number('1.0')],
    invalid: [true, '1', 2, [1]],
  },
  { name: 'const false', schema: { const: false }, valid: [false], invalid: [0, '', null, true] },
  { name: 'const []', schema: { const: [] }, valid: [[]], invalid: [{}, [[]], null, ''] },
  { name: 'const {}', schema: { const: {} }, valid: [{}], invalid: [[], { a: 1 }, null] },

  // numbers
  { name: 'minimum', schema: { minimum: 2 }, valid: [2, 2.5, 100, 'a', null], invalid: [1.99, -5] },
  { name: 'maximum', schema: { maximum: 2 }, valid: [2, 1.5, -100, 'a', []], invalid: [2.01, 5] },
  {
    name: 'exclusiveMinimum',
    schema: { exclusiveMinimum: 2 },
    valid: [2.01, 3, '2'],
    invalid: [2, 1],
  },
  {
    name: 'exclusiveMaximum',
    schema: { exclusiveMaximum: 2 },
    valid: [1.99, -3, '2'],
    invalid: [2, 3],
  },
  {
    name: 'multipleOf integer',
    schema: { multipleOf: 3 },
    valid: [0, 3, -9, 3e6, 'a', null],
    invalid: [1, 4, 4.5, -2],
  },
  {
    name: 'multipleOf fraction',
    schema: { multipleOf: 0.25 },
    valid: [0, 0.25, 1, -1.75],
    invalid: [0.1, 0.3, 1.2],
  },

  // strings
  {
    name: 'minLength counts code points',
    schema: { minLength: 2 },
    valid: ['ab', 'a😀', '😀😀', 5, null, ['a']],
    invalid: ['', 'a', '😀'],
  },
  {
    name: 'maxLength counts code points',
    schema: { maxLength: 2 },
    valid: ['', 'ab', '😀😀', 12345],
    invalid: ['abc', '😀😀😀', 'a😀b'],
  },
  {
    name: 'pattern is not anchored',
    schema: { pattern: 'b+' },
    valid: ['b', 'abc', 'abbbc', 7],
    invalid: ['', 'ac', 'B'],
  },
  {
    name: 'pattern anchored',
    schema: { pattern: '^a+$' },
    valid: ['a', 'aaa'],
    invalid: ['', 'ab'],
  },
  {
    name: 'pattern is compiled with the u flag',
    schema: { pattern: '^.\\p{Lu}$' },
    valid: ['😀A', 'aÉ'],
    invalid: ['😀a', 'A', '😀😀A'],
  },

  // formats
  {
    name: 'format date',
    schema: { format: 'date' },
    valid: ['2024-02-29', '2000-02-29', '1999-12-31', '0000-02-29', 20240229, null],
    invalid: [
      '2023-02-29',
      '1900-02-29',
      '2024-13-01',
      '2024-00-10',
      '2024-04-31',
      '2024-01-00',
      '2024-1-01',
      '20240101',
      '2024-01-01T00:00:00Z',
      '',
    ],
  },
  {
    name: 'format time needs a time zone',
    schema: { format: 'time' },
    valid: ['10:00:00Z', '23:59:59z', '00:00:00.123+05:30', '10:00:00-23:59', '10:00:00+0100'],
    invalid: [
      '10:00:00',
      '24:00:00Z',
      '10:60:00Z',
      '10:00:61Z',
      '10:00Z',
      '1:00:00Z',
      '10:00:00+24:00',
      '',
    ],
  },
  {
    name: 'format date-time needs a time zone',
    schema: { format: 'date-time' },
    valid: ['2024-02-29T10:00:00Z', '2024-02-29t10:00:00.5+01:00', '2024-02-29 10:00:00Z'],
    invalid: [
      '2024-02-29T10:00:00',
      '2023-02-29T10:00:00Z',
      '2024-02-29',
      '10:00:00Z',
      '2024-02-29T25:00:00Z',
      '2024-02-29TT10:00:00Z',
      '2024-02-29_10:00:00Z',
      '2024-02-2910:00:00Z',
      '',
    ],
  },
  {
    name: 'format email',
    schema: { format: 'email' },
    valid: ['a@b.co', 'first.last+tag@sub.example.com', 'A_b-c@EXAMPLE.org'],
    invalid: ['a@b', 'a b@c.de', '@b.co', 'a@', 'a..b@c.de', '.a@b.co', 'a@-b.co', 'a@b.co.', ''],
  },
  {
    name: 'format uri',
    schema: { format: 'uri' },
    valid: [
      'https://example.com',
      'https://user:pw@example.com:8080/a/b?c=d&e=%20#frag',
      'mailto:a@b.co',
      'urn:isbn:0451450523',
      'file:///etc/hosts',
      'http://[::1]:3000/x',
    ],
    invalid: [
      'example.com',
      '/a/b',
      '//example.com',
      'https://exa mple.com',
      'https://example.com/<a>',
      'https://example.com/a%2',
      'http:',
      'http://a#b#c',
      '1http://a',
      '',
    ],
  },
  {
    name: 'format uuid',
    schema: { format: 'uuid' },
    valid: [UUID, UUID.toUpperCase(), `urn:uuid:${UUID}`],
    invalid: [UUID.slice(1), `${UUID}0`, UUID.replace(/-/g, ''), UUID.replace('2', 'g'), ''],
  },
  {
    name: 'format ipv4',
    schema: { format: 'ipv4' },
    valid: ['0.0.0.0', '127.0.0.1', '255.255.255.255'],
    invalid: ['256.0.0.1', '1.2.3', '1.2.3.4.5', '01.2.3.4', '1.2.3.4.', 'a.b.c.d', '::1', ''],
  },
  {
    name: 'format ipv6',
    schema: { format: 'ipv6' },
    valid: [
      '::',
      '::1',
      '1::',
      '2001:db8::8a2e:370:7334',
      '1:2:3:4:5:6:7:8',
      '1:2:3:4:5:6::8',
      '::2:3:4:5:6:7:8',
      '::ffff:1.2.3.4',
      '1:2:3:4:5:6:1.2.3.4',
    ],
    invalid: [
      '1:2:3:4:5:6:7',
      '1:2:3:4:5:6:7:8:9',
      '1:2:3:4:5:6:7::8',
      '::1:2:3:4:5:6:7:8',
      '1:2:3:4:5:6:7:1.2.3.4',
      '1::2::3',
      ':::',
      '12345::',
      '::g',
      '1.2.3.4',
      '',
    ],
  },

  // objects
  {
    name: 'properties',
    schema: { properties: { a: { type: 'string' }, b: { type: 'number' } } },
    valid: [{}, { a: 'x' }, { a: 'x', b: 1, c: null }, 'str', [1]],
    invalid: [{ a: 1 }, { a: 'x', b: 'y' }],
  },
  {
    name: 'patternProperties',
    schema: { patternProperties: { '^n': { type: 'number' }, s$: { type: 'string' } } },
    valid: [{}, { n1: 1, as: 'a', other: null }, 'str'],
    invalid: [{ n1: 'x' }, { as: 1 }, { ns: 1 }, { ns: 'a' }],
  },
  {
    name: 'additionalProperties false',
    schema: {
      properties: { a: true },
      patternProperties: { '^x': true },
      additionalProperties: false,
    },
    valid: [{}, { a: 1 }, { a: 1, x1: 2, xyz: 3 }, [1, 2], 'str'],
    invalid: [{ b: 1 }, { a: 1, y: 2 }, { ax: 1 }],
  },
  {
    name: 'additionalProperties schema',
    schema: { properties: { a: true }, additionalProperties: { type: 'number' } },
    valid: [{ a: 'x', b: 1, c: 2 }, {}],
    invalid: [{ a: 'x', b: 'y' }],
  },
  {
    name: 'required',
    schema: { required: ['a', 'b'] },
    valid: [{ a: 1, b: null }, { a: 0, b: false, c: 1 }, 'str', [], null],
    invalid: [{}, { a: 1 }, { b: 2 }],
  },
  {
    name: 'minProperties',
    schema: { minProperties: 2 },
    valid: [{ a: 1, b: 2 }, { a: 1, b: 2, c: 3 }, [], 'a'],
    invalid: [{}, { a: 1 }],
  },
  {
    name: 'maxProperties',
    schema: { maxProperties: 1 },
    valid: [{}, { a: 1 }, [1, 2, 3], 'abc'],
    invalid: [{ a: 1, b: 2 }],
  },
  {
    name: 'propertyNames',
    schema: { propertyNames: { pattern: '^[a-z]+$', maxLength: 3 } },
    valid: [{}, { abc: 1, x: 2 }, ['ABCD'], 'ABCD'],
    invalid: [{ A: 1 }, { abcd: 1 }, { ok: 1, 'not ok': 2 }],
  },
  {
    name: 'propertyNames false',
    schema: { propertyNames: false },
    valid: [{}, [1], 'a'],
    invalid: [{ a: 1 }],
  },
  {
    name: 'dependentRequired',
    schema: { dependentRequired: { a: ['b', 'c'] } },
    valid: [{}, { b: 1 }, { a: 1, b: 2, c: 3 }, ['a'], 'a'],
    invalid: [{ a: 1 }, { a: 1, b: 2 }, { a: 1, c: 3 }],
  },
  {
    name: 'dependentSchemas',
    schema: {
      dependentSchemas: { a: { required: ['b'], properties: { b: { type: 'number' } } } },
    },
    valid: [{}, { b: 'x' }, { a: 1, b: 2 }, ['a']],
    invalid: [{ a: 1 }, { a: 1, b: 'x' }],
  },

  // arrays
  {
    name: 'prefixItems',
    schema: { prefixItems: [{ type: 'string' }, { type: 'number' }] },
    valid: [[], ['a'], ['a', 1], ['a', 1, null, {}], { 0: 1 }, 'ab'],
    invalid: [[1], ['a', 'b'], [null, 1]],
  },
  {
    name: 'items',
    schema: { items: { type: 'number' } },
    valid: [[], [1, 2, 3], { a: 'x' }, 'abc'],
    invalid: [[1, 'a'], [null]],
  },
  {
    name: 'items starts after prefixItems',
    schema: { prefixItems: [{ type: 'string' }], items: { type: 'number' } },
    valid: [[], ['a'], ['a', 1, 2]],
    invalid: [['a', 'b'], [1], ['a', 1, 'c']],
  },
  {
    name: 'items false closes a tuple',
    schema: { prefixItems: [true, true], items: false },
    valid: [[], [1], [1, 2]],
    invalid: [[1, 2, 3]],
  },
  {
    name: 'minItems',
    schema: { minItems: 2 },
    valid: [[1, 2], [1, 2, 3], 'a', {}],
    invalid: [[], [1]],
  },
  {
    name: 'maxItems',
    schema: { maxItems: 1 },
    valid: [[], [1], 'abc', { a: 1, b: 2 }],
    invalid: [[1, 2]],
  },
  {
    name: 'uniqueItems compares deeply',
    schema: { uniqueItems: true },
    valid: [
      [],
      [1],
      [1, 2],
      [1, '1'],
      [0, false],
      [1, true],
      [null, 0, ''],
      [[1], [2]],
      [{ a: 1 }, { a: 2 }],
      [{}, []],
      'aa',
    ],
    invalid: [
      [1, 1],
      [1, 2, 1],
      ['a', 'a'],
      [
        { a: 1, b: 2 },
        { b: 2, a: 1 },
      ],
      [
        [1, [2]],
        [1, [2]],
      ],
      [null, null],
      [[], []],
      [{}, {}],
    ],
  },
  { name: 'uniqueItems false', schema: { uniqueItems: false }, valid: [[1, 1], []] },
  {
    name: 'contains',
    schema: { contains: { type: 'number' } },
    valid: [[1], ['a', 1, 'b'], [1, 2], 'a', {}],
    invalid: [[], ['a'], [null, 'x']],
  },
  {
    name: 'minContains and maxContains',
    schema: { contains: { type: 'number' }, minContains: 2, maxContains: 3 },
    valid: [
      [1, 2],
      [1, 'a', 2, 3],
      ['x', 1, 2],
    ],
    invalid: [[], [1], ['a', 'b'], [1, 2, 3, 4]],
  },
  {
    name: 'minContains 0 makes contains optional',
    schema: { contains: { type: 'number' }, minContains: 0 },
    valid: [[], ['a'], [1, 2]],
  },
  {
    name: 'minContains 0 with maxContains',
    schema: { contains: { type: 'number' }, minContains: 0, maxContains: 1 },
    valid: [[], ['a'], [1, 'a']],
    invalid: [[1, 2]],
  },
  {
    name: 'maxContains alone still needs one match',
    schema: { contains: { type: 'number' }, maxContains: 1 },
    valid: [[1], ['a', 1]],
    invalid: [[], ['a'], [1, 2]],
  },
  {
    name: 'minContains without contains is ignored',
    schema: { minContains: 2, maxContains: 0 },
    valid: [[], [1], [1, 2, 3]],
  },
  { name: 'contains true', schema: { contains: true }, valid: [[1], [null]], invalid: [[]] },
  { name: 'contains false', schema: { contains: false }, valid: ['a'], invalid: [[], [1]] },

  // in-place applicators
  {
    name: 'allOf',
    schema: { allOf: [{ type: 'number' }, { minimum: 1 }, { multipleOf: 2 }] },
    valid: [2, 4],
    invalid: [0, 3, '2', null],
  },
  {
    name: 'anyOf',
    schema: { anyOf: [{ type: 'string' }, { minimum: 5 }] },
    valid: ['a', 5, 6, null],
    invalid: [4, -1],
  },
  {
    name: 'oneOf needs exactly one match',
    schema: { oneOf: [{ type: 'number' }, { minimum: 5 }] },
    valid: [3, 'a', null],
    invalid: [5, 7],
  },
  {
    name: 'oneOf with two identical branches never matches',
    schema: { oneOf: [{ type: 'string' }, { type: 'string' }, { type: 'number' }] },
    valid: [1],
    invalid: ['a', null],
  },
  {
    name: 'not',
    schema: { not: { type: 'string' } },
    valid: [1, null, {}, []],
    invalid: ['', 'a'],
  },
  { name: 'not not', schema: { not: { not: { minimum: 3 } } }, valid: [3, 'a'], invalid: [2] },
  {
    name: 'if then else',
    schema: { if: { type: 'number' }, [THEN]: { minimum: 0 }, else: { type: 'string' } },
    valid: [0, 5, 'a'],
    invalid: [-1, null, true, []],
  },
  {
    name: 'if then',
    schema: { if: { type: 'number' }, [THEN]: { minimum: 0 } },
    valid: [0, 'a', null],
    invalid: [-1],
  },
  {
    name: 'if else',
    schema: { if: { type: 'number' }, else: { type: 'string' } },
    valid: [-1, 'a'],
    invalid: [null, []],
  },
  { name: 'if alone asserts nothing', schema: { if: { type: 'number' } }, valid: [1, 'a', null] },
  {
    name: 'then and else without if are ignored',
    schema: { [THEN]: false, else: false },
    valid: [1, 'a', null, {}],
  },
  {
    name: 'allOf of if/then blocks next to properties',
    schema: {
      type: 'object',
      properties: { kind: { enum: ['card', 'bank'] }, number: { type: 'string' } },
      required: ['kind'],
      allOf: [
        { if: { properties: { kind: { const: 'card' } } }, [THEN]: { required: ['number'] } },
        { if: { properties: { kind: { const: 'bank' } } }, [THEN]: { required: ['iban'] } },
      ],
    },
    valid: [
      { kind: 'card', number: '4111' },
      { kind: 'bank', iban: 'DE00' },
    ],
    invalid: [{ kind: 'card' }, { kind: 'bank', number: '4111' }, { kind: 'cash' }, {}, 'card'],
  },

  // $ref
  {
    name: '$ref into $defs',
    schema: { $ref: '#/$defs/pos', $defs: { pos: { type: 'number', minimum: 0 } } },
    valid: [0, 5],
    invalid: [-1, 'a'],
  },
  {
    name: 'keywords next to $ref apply as well',
    schema: { $ref: '#/$defs/pos', maximum: 5, $defs: { pos: { type: 'number', minimum: 0 } } },
    valid: [0, 5],
    invalid: [-1, 6, 'a'],
  },
  {
    name: '$ref to the root recurses',
    schema: {
      type: 'object',
      properties: { value: { type: 'number' }, kids: { type: 'array', items: { $ref: '#' } } },
      required: ['value'],
    },
    valid: [{ value: 1 }, { value: 1, kids: [{ value: 2, kids: [{ value: 3, kids: [] }] }] }],
    invalid: [
      {},
      { value: 1, kids: [{ value: 2, kids: [{ value: 'x' }] }] },
      { value: 1, kids: [1] },
    ],
  },
  {
    name: '$ref pointers unescape ~1, ~0 and percent-encoding',
    schema: {
      properties: {
        slash: { $ref: '#/$defs/a~1b' },
        tilde: { $ref: '#/$defs/c~0d' },
        space: { $ref: '#/$defs/e%20f' },
        percent: { $ref: '#/$defs/g%25h' },
      },
      $defs: {
        'a/b': { type: 'number' },
        'c~d': { type: 'string' },
        'e f': { type: 'null' },
        'g%h': { type: 'boolean' },
      },
    },
    valid: [{ slash: 1, tilde: 'a', space: null, percent: true }, {}],
    invalid: [{ slash: 'a' }, { tilde: 1 }, { space: 0 }, { percent: 'x' }],
  },
  {
    name: '$ref pointers can walk any keyword and array index',
    schema: {
      prefixItems: [
        { type: 'string' },
        { $ref: '#/prefixItems/0' },
        { $ref: '#/$defs/list/items' },
      ],
      $defs: { list: { items: { type: 'number' } } },
    },
    valid: [['a', 'b', 1], ['a']],
    invalid: [
      ['a', 1],
      ['a', 'b', 'c'],
    ],
  },
  {
    name: '$ref to a boolean schema',
    schema: {
      properties: { a: { $ref: '#/$defs/yes' }, b: { $ref: '#/$defs/no' } },
      $defs: { yes: true, no: false },
    },
    valid: [{}, { a: 1 }],
    invalid: [{ b: 1 }],
  },
  {
    name: '$ref chains and mutual recursion',
    schema: {
      $ref: '#/$defs/list',
      $defs: {
        list: { $ref: '#/$defs/items' },
        items: { type: 'array', items: { $ref: '#/$defs/node' } },
        node: {
          type: 'object',
          properties: { name: { type: 'string' }, children: { $ref: '#/$defs/list' } },
          required: ['name'],
        },
      },
    },
    valid: [[], [{ name: 'a' }], [{ name: 'a', children: [{ name: 'b', children: [] }] }]],
    invalid: [{}, [{}], [{ name: 'a', children: [{ name: 1 }] }], [{ name: 'a', children: {} }]],
  },

  // unevaluatedProperties
  {
    name: 'unevaluatedProperties false alone',
    schema: { unevaluatedProperties: false },
    valid: [{}, [1], 'a'],
    invalid: [{ a: 1 }],
  },
  {
    name: 'unevaluatedProperties as a schema',
    schema: { properties: { a: true }, unevaluatedProperties: { type: 'number' } },
    valid: [{ a: 'x', b: 1 }, {}],
    invalid: [{ a: 'x', b: 'y' }],
  },
  {
    name: 'unevaluatedProperties sees properties, patternProperties, additionalProperties',
    schema: {
      properties: { a: true },
      patternProperties: { '^p': true },
      unevaluatedProperties: false,
    },
    valid: [{ a: 1, p1: 2 }, {}],
    invalid: [{ a: 1, b: 2 }, { q: 1 }],
  },
  {
    name: 'unevaluatedProperties after additionalProperties has nothing left',
    schema: { additionalProperties: { type: 'number' }, unevaluatedProperties: false },
    valid: [{ a: 1, b: 2 }, {}],
    invalid: [{ a: 'x' }],
  },
  {
    name: 'unevaluatedProperties sees through allOf',
    schema: {
      allOf: [{ properties: { a: true } }, { properties: { b: true } }],
      unevaluatedProperties: false,
    },
    valid: [{ a: 1, b: 2 }, { a: 1 }, {}],
    invalid: [{ a: 1, c: 3 }],
  },
  {
    name: 'unevaluatedProperties sees every passing anyOf branch',
    schema: {
      anyOf: [
        { properties: { a: { type: 'number' } }, required: ['a'] },
        { properties: { b: { type: 'number' } }, required: ['b'] },
      ],
      unevaluatedProperties: false,
    },
    valid: [{ a: 1 }, { b: 1 }, { a: 1, b: 2 }],
    invalid: [{ a: 1, b: 'x' }, { a: 1, c: 3 }, {}],
  },
  {
    name: 'unevaluatedProperties sees the passing oneOf branch',
    schema: {
      oneOf: [
        { properties: { a: { const: 1 } }, required: ['a'] },
        { properties: { b: { const: 2 } }, required: ['b'] },
      ],
      unevaluatedProperties: false,
    },
    valid: [{ a: 1 }, { b: 2 }],
    invalid: [{ a: 1, b: 2 }, { a: 1, b: 3 }, { a: 1, c: 0 }, {}],
  },
  {
    name: 'unevaluatedProperties sees if with then or else',
    schema: {
      if: { properties: { kind: { const: 'a' } }, required: ['kind'] },
      [THEN]: { properties: { a: true } },
      else: { properties: { b: true } },
      unevaluatedProperties: false,
    },
    valid: [{ kind: 'a', a: 1 }, { kind: 'a' }, { b: 1 }, {}],
    invalid: [{ kind: 'a', b: 1 }, { kind: 'b', b: 1 }, { a: 1 }],
  },
  {
    name: 'unevaluatedProperties sees through $ref',
    schema: {
      $ref: '#/$defs/base',
      properties: { own: true },
      unevaluatedProperties: false,
      $defs: { base: { properties: { a: { type: 'number' } } } },
    },
    valid: [{ a: 1, own: 2 }, {}],
    invalid: [{ a: 1, other: 2 }, { a: 'x' }],
  },
  {
    name: 'unevaluatedProperties sees dependentSchemas',
    schema: {
      properties: { a: true },
      dependentSchemas: { a: { properties: { b: true } } },
      unevaluatedProperties: false,
    },
    valid: [{ a: 1, b: 2 }, { a: 1 }, {}],
    invalid: [{ b: 2 }, { a: 1, c: 3 }],
  },
  {
    name: 'unevaluatedProperties gets nothing from not',
    schema: { not: { properties: { a: true }, required: ['z'] }, unevaluatedProperties: false },
    valid: [{}],
    invalid: [{ a: 1 }, { z: 1 }],
  },
  {
    name: 'unevaluatedProperties cannot see into a sibling subschema',
    schema: { allOf: [{ properties: { a: true } }, { unevaluatedProperties: false }] },
    valid: [{}],
    invalid: [{ a: 1 }],
  },
  {
    name: 'unevaluatedProperties is scoped to its own object',
    schema: {
      properties: { inner: { properties: { a: true }, unevaluatedProperties: false } },
      unevaluatedProperties: false,
    },
    valid: [{ inner: { a: 1 } }, { inner: {} }, {}],
    invalid: [{ inner: { b: 1 } }, { inner: { a: 1 }, a: 1 }],
  },
  {
    name: 'a nested unevaluatedProperties evaluates for the outer one',
    schema: {
      allOf: [{ unevaluatedProperties: { type: 'number' } }],
      unevaluatedProperties: false,
    },
    valid: [{ a: 1, b: 2 }, {}],
    invalid: [{ a: 'x' }],
  },

  // unevaluatedItems
  {
    name: 'unevaluatedItems false alone',
    schema: { unevaluatedItems: false },
    valid: [[], {}, 'a'],
    invalid: [[1]],
  },
  {
    name: 'unevaluatedItems as a schema',
    schema: { prefixItems: [{ type: 'string' }], unevaluatedItems: { type: 'number' } },
    valid: [['a'], ['a', 1, 2], []],
    invalid: [['a', 'b'], [1]],
  },
  {
    name: 'unevaluatedItems after items has nothing left',
    schema: { items: { type: 'number' }, unevaluatedItems: false },
    valid: [[], [1, 2]],
    invalid: [['a']],
  },
  {
    name: 'unevaluatedItems sees the longest prefixItems through allOf',
    schema: {
      allOf: [{ prefixItems: [true] }, { prefixItems: [true, { type: 'number' }] }],
      unevaluatedItems: false,
    },
    valid: [[], ['a'], ['a', 1]],
    invalid: [
      ['a', 1, 2],
      ['a', 'b'],
    ],
  },
  {
    name: 'unevaluatedItems sees if with then or else',
    schema: {
      if: { prefixItems: [{ const: 'pair' }], minItems: 1 },
      [THEN]: { prefixItems: [true, true, true] },
      else: { prefixItems: [true, true] },
      unevaluatedItems: false,
    },
    valid: [['pair', 1, 2], ['pair'], ['x', 1], []],
    invalid: [
      ['pair', 1, 2, 3],
      ['x', 1, 2],
    ],
  },
  {
    name: 'unevaluatedItems sees through $ref',
    schema: {
      $ref: '#/$defs/pair',
      unevaluatedItems: false,
      $defs: { pair: { prefixItems: [{ type: 'string' }, { type: 'number' }] } },
    },
    valid: [[], ['a'], ['a', 1]],
    invalid: [['a', 1, 2], [1]],
  },
  {
    name: 'unevaluatedItems cannot see into a sibling subschema',
    schema: { allOf: [{ prefixItems: [true] }, { unevaluatedItems: false }] },
    valid: [[]],
    invalid: [[1]],
  },
]

describe('validateJsonSchema: keywords', () => {
  runRows(KEYWORD_ROWS)

  it('the keyword table agrees with Ajv', { timeout: SLOW }, () => {
    const ajv = createAjv()
    const wrong: string[] = []
    for (const { name, schema, valid = [], invalid = [] } of KEYWORD_ROWS) {
      const check = ajv.compile(schema)
      for (const value of valid)
        if (!check(value)) wrong.push(`${name}: Ajv rejects ${show(value)}`)
      for (const value of invalid)
        if (check(value)) wrong.push(`${name}: Ajv accepts ${show(value)}`)
    }
    expect(wrong).toEqual([])
  })
})

// ── Beyond Ajv ───────────────────────────────────────────────────────────────
//
// Cases Ajv cannot arbitrate: it is known to deviate from the specification
// there, or it rejects the schema or the value outright. Expected results come
// from the draft 2020-12 specification. The `unevaluated*` rows mirror cases of
// the official JSON-Schema-Test-Suite (unevaluatedItems.json,
// unevaluatedProperties.json).

// multipleOf is decided on the decimal forms of the two numbers, which is what
// the specification asks for ("division results in an integer"). Ajv divides
// floats instead: it rejects 0.3 for 0.1 (2.9999999999999996), and its test for
// an integer quotient breaks down from 1e21 up.
describe('validateJsonSchema: multipleOf', () => {
  runRows([
    {
      name: 'a float division that is not exact does not matter',
      schema: { multipleOf: 0.1 },
      valid: [0, 0.1, 0.3, 0.6, 0.7, 1.1, 3, -0.3, 123456.7, 123456789012.3, 1e15, 1e22],
      invalid: [0.35, 0.05, 0.31, 0.299, 0.3000001, 1e-9, 123456789012.35],
    },
    {
      name: 'two decimals',
      schema: { multipleOf: 0.01 },
      valid: [0.07, 19.99, 1, 4.35, 12345678901.23],
      invalid: [0.005, 19.995, 0.0700001],
    },
    {
      name: 'noise left by float arithmetic is not rounded away',
      schema: { multipleOf: 0.1 },
      invalid: [0.1 + 0.2, 0.1 * 3, 0.7 + 0.1, 0.30000000000000004],
    },
    {
      name: 'numbers in exponent notation',
      schema: { multipleOf: 1e-7 },
      valid: [3e-7, 0.0000012, 1, 2.5e-6],
      invalid: [3.5e-7, 1e-8],
    },
    {
      name: 'an integer divisor',
      schema: { multipleOf: 2 },
      valid: [4, 1e15, 1e21, 1e300],
      invalid: [3, 1e15 + 1, 2.0000000000000004, 3.9999999999999996],
    },
    {
      name: 'an integer divisor and large values',
      schema: { multipleOf: 1000 },
      valid: [1700000000000000],
      invalid: [1700000000000001],
    },
    {
      name: 'multipleOf 1 means integer',
      schema: { multipleOf: 1 },
      valid: [5, -5, 1e21, 1e300],
      invalid: [0.5, 1e-10, 2.9999999999999996],
    },
    {
      name: 'a quotient too large for a float to hold exactly',
      schema: { multipleOf: 3 },
      valid: [3e21],
      invalid: [1e20, 1e21],
    },
    {
      name: 'a fractional divisor and a large value',
      schema: { multipleOf: 1.5 },
      valid: [3, 4.5, -1.5, 1.5e15],
      invalid: [1, 2, 1e15, Number.MAX_SAFE_INTEGER, 1e17],
    },
    {
      name: 'a quotient that overflows',
      schema: { multipleOf: 0.123456789 },
      valid: [0.123456789, 0.246913578],
      invalid: [1e308],
    },
    {
      name: 'an exact multiple whose quotient overflows',
      schema: { multipleOf: 0.5 },
      valid: [1e308],
    },
    {
      name: 'the smallest numbers',
      schema: { multipleOf: 5e-324 },
      valid: [5e-324, 1e-323, 1, 1e308],
    },
  ])

  it('ignores a multipleOf that is not a positive number', () => {
    for (const multipleOf of [0, Number.NaN, 'x', null, {}, []]) {
      expect(validateJsonSchema({ multipleOf } as JSONSchemaDefinition, 7), show(multipleOf)).toBe(
        true,
      )
    }
    expect(typeof validateJsonSchema({ multipleOf: Number.POSITIVE_INFINITY }, 7)).toBe('boolean')
    expect(typeof validateJsonSchema({ multipleOf: -2 }, 7)).toBe('boolean')
  })
})

describe('validateJsonSchema: unevaluated items and properties beyond Ajv', () => {
  runRows([
    {
      name: 'contains evaluates only the items that match',
      schema: { prefixItems: [true], contains: { type: 'string' }, unevaluatedItems: false },
      valid: [[1, 'foo'], ['foo']],
      invalid: [[1, 2], [1, 2, 'foo'], []],
    },
    {
      name: 'contains evaluates all items when all match',
      schema: { contains: { type: 'string' }, unevaluatedItems: false },
      valid: [['a'], ['a', 'b']],
      invalid: [['a', 1], [1], []],
    },
    {
      name: 'contains true evaluates every item',
      schema: { contains: true, unevaluatedItems: false },
      valid: [[1, 2], ['a']],
      invalid: [[]],
    },
    {
      name: 'contains with minContains 0 still evaluates its matches',
      schema: { contains: { type: 'string' }, minContains: 0, unevaluatedItems: false },
      valid: [[], ['foo', 'bar']],
      invalid: [[0], ['foo', 0]],
    },
    {
      name: 'several contains through allOf',
      schema: {
        allOf: [{ contains: { multipleOf: 2 } }, { contains: { multipleOf: 3 } }],
        unevaluatedItems: { multipleOf: 5 },
      },
      valid: [[2, 3, 4, 5, 6]],
      invalid: [[2, 3, 4, 7, 8]],
    },
    {
      name: 'an if without then or else still evaluates when it passes',
      schema: {
        if: { contains: { const: 'a' } },
        [THEN]: {
          if: { contains: { const: 'b' } },
          [THEN]: { if: { contains: { const: 'c' } } },
        },
        unevaluatedItems: false,
      },
      valid: [[], ['a', 'a'], ['a', 'b', 'a', 'b', 'a'], ['c', 'a', 'c', 'c', 'b', 'a']],
      invalid: [
        ['b', 'b'],
        ['c', 'c'],
        ['c', 'b', 'c', 'b', 'c'],
        ['c', 'a', 'c', 'a', 'c'],
      ],
    },
    {
      name: 'an if alone evaluates properties when it passes',
      schema: { if: { properties: { a: true }, required: ['a'] }, unevaluatedProperties: false },
      valid: [{ a: 1 }, {}],
      invalid: [{ b: 1 }, { a: 1, b: 1 }],
    },
    {
      name: 'an if with a trivial then evaluates properties when it passes',
      schema: {
        if: { properties: { a: true }, required: ['a'] },
        [THEN]: true,
        unevaluatedProperties: false,
      },
      valid: [{ a: 1 }, {}],
      invalid: [{ b: 1 }],
    },
    {
      name: 'a failing oneOf branch evaluates nothing',
      schema: { oneOf: [{}, { prefixItems: [false] }], unevaluatedItems: { type: 'number' } },
      valid: [[1], [1, 2]],
      // the empty array matches both branches
      invalid: [['a'], []],
    },
    {
      name: 'a failing anyOf branch evaluates nothing',
      schema: {
        anyOf: [{ patternProperties: { '^a': { type: 'boolean' } } }, {}],
        unevaluatedProperties: { type: 'number' },
      },
      valid: [{ a: true }, { a: true, b: 1 }, { a: 1 }, {}],
      invalid: [{ a: 'x' }, { a: true, b: 'x' }],
    },
    {
      name: 'the branch if did not take evaluates nothing',
      schema: { if: true, else: { prefixItems: [true] }, unevaluatedItems: false },
      valid: [[]],
      invalid: [[1]],
    },
    {
      name: 'a nested unevaluatedItems evaluates for the outer one',
      schema: { anyOf: [{ unevaluatedItems: { type: 'number' } }], unevaluatedItems: false },
      valid: [[], [1, 2]],
      invalid: [['a']],
    },
    {
      name: 'items seen through anyOf and allOf',
      schema: { anyOf: [{ allOf: [{ items: true }] }], unevaluatedItems: false },
      valid: [[], [1, 'a', {}]],
    },
    {
      name: 'dependentSchemas that did not apply evaluates nothing',
      schema: {
        dependentSchemas: { a: { properties: { b: true } } },
        unevaluatedProperties: false,
      },
      valid: [{}],
      invalid: [{ b: 1 }, { a: 1 }, { a: 1, b: 1 }],
    },
  ])
})

describe('validateJsonSchema: property names that exist on Object.prototype', () => {
  runRows([
    {
      name: 'required looks at own properties only',
      schema: { required: ['toString', 'constructor'] },
      valid: [{ toString: 1, constructor: 2 }],
      invalid: [{}, { toString: 1 }],
    },
    {
      name: 'properties looks at own properties only',
      schema: { properties: { constructor: { type: 'string' }, valueOf: false } },
      valid: [{}, { constructor: 'x' }, { a: 1 }],
      invalid: [{ constructor: 1 }, { valueOf: 1 }],
    },
    {
      name: 'additionalProperties is not fooled by inherited names',
      schema: { properties: { a: true }, additionalProperties: false },
      valid: [{ a: 1 }],
      invalid: [{ toString: 1 }, { constructor: 1 }, { hasOwnProperty: 1 }],
    },
    {
      name: 'dependentRequired and dependentSchemas look at own properties only',
      schema: { dependentRequired: { valueOf: ['a'] }, dependentSchemas: { toString: false } },
      valid: [{}, { valueOf: 1, a: 1 }],
      invalid: [{ valueOf: 1 }, { toString: 1 }],
    },
    {
      name: 'enum and const compare own properties only',
      schema: { const: { toString: 1 } },
      valid: [{ toString: 1 }],
      invalid: [{}, { a: 1 }, { valueOf: 1 }],
    },
    {
      name: 'format "constructor" is an unknown format',
      schema: { format: 'constructor' },
      valid: ['a'],
    },
    {
      name: 'format "hasOwnProperty" is an unknown format',
      schema: { format: 'hasOwnProperty' },
      valid: ['a'],
    },
  ])

  it('handles an own __proto__ key in a parsed value or schema', () => {
    const value = JSON.parse('{"__proto__": 1}')
    expect(validateJsonSchema({ required: ['__proto__'] }, value)).toBe(true)
    expect(validateJsonSchema({ required: ['__proto__'] }, {})).toBe(false)
    expect(validateJsonSchema({ additionalProperties: false }, value)).toBe(false)
    const schema = JSON.parse('{"properties": {"__proto__": {"type": "string"}}}')
    expect(validateJsonSchema(schema, value)).toBe(false)
    expect(validateJsonSchema(schema, JSON.parse('{"__proto__": "x"}'))).toBe(true)
    expect(validateJsonSchema(schema, {})).toBe(true)
    expect(validateJsonSchema({ const: JSON.parse('{"__proto__": {}}') }, { z: {} })).toBe(false)
  })
})

describe('validateJsonSchema: formats beyond the table', () => {
  runRows([
    {
      name: 'leap seconds are rejected (ajv-formats accepts them)',
      schema: { format: 'time' },
      invalid: ['23:59:60Z', '15:59:60-08:00'],
    },
    {
      name: 'leap seconds are rejected in date-time too',
      schema: { format: 'date-time' },
      invalid: ['1998-12-31T23:59:60Z'],
    },
    {
      name: 'a fraction that rounds up to 60 as a float is fine (ajv-formats rejects it)',
      schema: { format: 'time' },
      valid: ['00:59:59.999999999999999999Z'],
    },
    {
      name: 'a bracketed host is not parsed (ajv-formats rejects a malformed one)',
      schema: { format: 'uri' },
      valid: ['http://[1:2:3]/', 'http://[v1.x]/'],
      invalid: ['http://[]/', 'http://[::1', 'http://[::1]x', 'http://[a b]/'],
    },
    {
      // Ajv agrees, but logs a warning for every unknown format it compiles
      name: 'an unknown format is ignored',
      schema: { format: 'no-such-format' },
      valid: ['anything', '', 5],
    },
    {
      name: 'format applies to strings only',
      schema: { format: 'date' },
      valid: [20240229, null, {}, [], true],
    },
  ])
})

describe('validateJsonSchema: pattern compilation', () => {
  runRows([
    {
      name: 'falls back to a non-unicode regex when the u flag rejects the pattern',
      schema: { pattern: '^\\-+\\:$' },
      valid: ['--:'],
      invalid: ['a', '--'],
    },
    {
      name: 'a pattern that does not compile at all passes',
      schema: { pattern: '(' },
      valid: ['anything', ''],
    },
    {
      name: 'a patternProperties key that does not compile matches nothing',
      schema: { patternProperties: { '(': false }, additionalProperties: { type: 'number' } },
      valid: [{ a: 1 }, {}],
      invalid: [{ a: 'x' }],
    },
    {
      name: 'patternProperties also falls back to a non-unicode regex',
      schema: { patternProperties: { '^x\\-': { type: 'number' } }, additionalProperties: false },
      valid: [{ 'x-a': 1 }],
      invalid: [{ 'x-a': 'no' }, { xa: 1 }],
    },
  ])
})

describe('validateJsonSchema: values that are not JSON', () => {
  it('undefined has no type and passes only schemas that assert nothing about it', () => {
    expect(validateJsonSchema(true, undefined)).toBe(true)
    expect(validateJsonSchema({}, undefined)).toBe(true)
    expect(validateJsonSchema({ minimum: 1, minLength: 1, required: ['a'] }, undefined)).toBe(true)
    expect(validateJsonSchema(false, undefined)).toBe(false)
    for (const type of ['null', 'boolean', 'object', 'array', 'number', 'string', 'integer']) {
      expect(validateJsonSchema({ type }, undefined), type).toBe(false)
    }
    expect(validateJsonSchema({ type: ['null', 'object', 'string'] }, undefined)).toBe(false)
    expect(validateJsonSchema({ type: 'undefined' }, undefined)).toBe(false)
    expect(validateJsonSchema({ const: null }, undefined)).toBe(false)
    expect(validateJsonSchema({ enum: [null, 0, ''] }, undefined)).toBe(false)
    expect(validateJsonSchema({ not: {} }, undefined)).toBe(false)
    expect(validateJsonSchema({ not: { type: 'null' } }, undefined)).toBe(true)
  })

  it('an object property whose value is undefined counts as absent', () => {
    const value = { a: undefined, b: 1 }
    expect(validateJsonSchema({ required: ['a'] }, value)).toBe(false)
    expect(validateJsonSchema({ required: ['b'] }, value)).toBe(true)
    expect(validateJsonSchema({ properties: { a: { type: 'string' } } }, value)).toBe(true)
    expect(validateJsonSchema({ properties: { a: false } }, value)).toBe(true)
    expect(validateJsonSchema({ maxProperties: 1 }, value)).toBe(true)
    expect(validateJsonSchema({ minProperties: 2 }, value)).toBe(false)
    expect(
      validateJsonSchema({ properties: { b: true }, additionalProperties: false }, value),
    ).toBe(true)
    expect(
      validateJsonSchema({ properties: { b: true }, unevaluatedProperties: false }, value),
    ).toBe(true)
    expect(validateJsonSchema({ patternProperties: { '^a': false } }, value)).toBe(true)
    expect(validateJsonSchema({ propertyNames: { const: 'b' } }, value)).toBe(true)
    expect(validateJsonSchema({ dependentRequired: { a: ['zzz'] } }, value)).toBe(true)
    expect(validateJsonSchema({ dependentSchemas: { a: false } }, value)).toBe(true)
    expect(validateJsonSchema({ const: { b: 1 } }, value)).toBe(true)
    expect(validateJsonSchema({ enum: [{ b: 1 }] }, value)).toBe(true)
    expect(validateJsonSchema({ const: { a: undefined, b: 1 } }, { b: 1 })).toBe(true)
    expect(validateJsonSchema({ uniqueItems: true }, [{ a: undefined }, {}])).toBe(false)
    expect(validateJsonSchema({ type: 'object' }, { a: undefined })).toBe(true)
  })

  it('an undefined array item is an item without a type', () => {
    expect(validateJsonSchema({ minItems: 1 }, [undefined])).toBe(true)
    expect(validateJsonSchema({ items: {} }, [undefined])).toBe(true)
    expect(validateJsonSchema({ items: { type: 'null' } }, [undefined])).toBe(false)
    expect(validateJsonSchema({ items: { type: 'string' } }, ['a', undefined])).toBe(false)
    expect(validateJsonSchema({ unevaluatedItems: false }, [undefined])).toBe(false)
    expect(validateJsonSchema({ uniqueItems: true }, [undefined, undefined])).toBe(false)
    expect(validateJsonSchema({ uniqueItems: true }, [undefined, null])).toBe(true)
  })

  it('NaN and infinities are not numbers or integers', () => {
    for (const value of [Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY]) {
      expect(validateJsonSchema({ type: 'number' }, value), show(value)).toBe(false)
      expect(validateJsonSchema({ type: 'integer' }, value), show(value)).toBe(false)
      expect(validateJsonSchema({ type: ['number', 'integer', 'string'] }, value)).toBe(false)
      expect(validateJsonSchema({}, value), show(value)).toBe(true)
    }
  })

  it('other non-JSON values have no type', () => {
    const values = [() => 1, Symbol('s'), 10n]
    for (const value of values) {
      for (const type of ['null', 'boolean', 'object', 'array', 'number', 'string', 'integer']) {
        expect(validateJsonSchema({ type }, value), `${show(value)} as ${type}`).toBe(false)
      }
      expect(validateJsonSchema({}, value)).toBe(true)
      expect(validateJsonSchema({ minimum: 100, minLength: 100 }, value)).toBe(true)
    }
  })
})

describe('validateJsonSchema: $ref resolution', () => {
  const calls: string[] = []
  const documents: Record<string, JSONSchemaDefinition> = {
    'https://example.com/int.json': { type: 'integer' },
    'https://example.com/never.json': false,
    'other.json#/$defs/name': { type: 'string', minLength: 1 },
    '#/$defs/local': { type: 'boolean' },
  }
  const resolve: RefResolver = (ref) => {
    calls.push(ref)
    return documents[ref]
  }

  it('asks the resolver first, with the reference as written', () => {
    calls.length = 0
    const schema = {
      properties: {
        id: { $ref: 'https://example.com/int.json' },
        name: { $ref: 'other.json#/$defs/name' },
      },
    }
    expect(validateJsonSchema(schema, { id: 1, name: 'a' }, resolve)).toBe(true)
    expect(validateJsonSchema(schema, { id: 1.5, name: 'a' }, resolve)).toBe(false)
    expect(validateJsonSchema(schema, { id: 1, name: '' }, resolve)).toBe(false)
    expect(new Set(calls)).toEqual(
      new Set(['https://example.com/int.json', 'other.json#/$defs/name']),
    )
    expect(validateJsonSchema({ $ref: 'https://example.com/never.json' }, 1, resolve)).toBe(false)
  })

  it('lets the resolver override a local pointer', () => {
    const schema = { $ref: '#/$defs/local', $defs: { local: { type: 'string' } } }
    expect(validateJsonSchema(schema, true, resolve)).toBe(true)
    expect(validateJsonSchema(schema, 'a', resolve)).toBe(false)
    expect(validateJsonSchema(schema, 'a')).toBe(true)
    expect(validateJsonSchema(schema, true)).toBe(false)
  })

  it('falls back to a pointer into the root schema when the resolver returns undefined', () => {
    const schema = { $ref: '#/$defs/n', $defs: { n: { type: 'number' } } }
    expect(validateJsonSchema(schema, 1, resolve)).toBe(true)
    expect(validateJsonSchema(schema, 'a', resolve)).toBe(false)
    expect(validateJsonSchema({ items: { $ref: '#' }, type: 'array' }, [[], [[]]], resolve)).toBe(
      true,
    )
    expect(validateJsonSchema({ items: { $ref: '#' }, type: 'array' }, [[], [1]], resolve)).toBe(
      false,
    )
  })

  it('resolves local pointers against the outermost schema, also from inside a resolved one', () => {
    const outer: RefResolver = (ref) =>
      ref === 'ext' ? { items: { $ref: '#/$defs/n' } } : undefined
    const schema = { $ref: 'ext', $defs: { n: { type: 'number' } } }
    expect(validateJsonSchema(schema, [1, 2], outer)).toBe(true)
    expect(validateJsonSchema(schema, [1, 'a'], outer)).toBe(false)
  })

  it('treats a reference it cannot resolve as satisfied', () => {
    expect(validateJsonSchema({ $ref: 'https://example.com/unknown.json' }, 1)).toBe(true)
    expect(validateJsonSchema({ $ref: 'unknown.json#/a' }, 1, resolve)).toBe(true)
    expect(validateJsonSchema({ $ref: '#anchor' }, 1)).toBe(true)
    expect(validateJsonSchema({ $ref: '#/$defs/missing' }, 1)).toBe(true)
    expect(validateJsonSchema({ $ref: '#/$defs/missing/deeper', $defs: {} }, 1)).toBe(true)
    // the keywords next to it still apply
    expect(
      validateJsonSchema({ $ref: 'https://example.com/unknown.json', type: 'string' }, 1),
    ).toBe(false)
  })

  it('reads a percent sign that is not an escape literally', () => {
    const schema = { $ref: '#/$defs/100%', $defs: { '100%': { type: 'number' } } }
    expect(validateJsonSchema(schema, 1)).toBe(true)
    expect(validateJsonSchema(schema, 'a')).toBe(false)
  })

  it('resolves "#/" segments that are empty strings', () => {
    const schema = { $ref: '#/$defs/', $defs: { '': { type: 'number' } } }
    expect(validateJsonSchema(schema, 1)).toBe(true)
    expect(validateJsonSchema(schema, 'a')).toBe(false)
  })

  it('does not follow a pointer into inherited properties', () => {
    expect(validateJsonSchema({ $ref: '#/constructor' }, 1)).toBe(true)
    expect(validateJsonSchema({ $ref: '#/$defs/toString', $defs: {} }, 1)).toBe(true)
    expect(validateJsonSchema({ $ref: '#/__proto__/x' }, 1)).toBe(true)
  })
})

describe('validateJsonSchema: cyclic references terminate', () => {
  it('a schema that is only a reference to itself is satisfied', () => {
    expect(validateJsonSchema({ $ref: '#' }, 1)).toBe(true)
    expect(validateJsonSchema({ $ref: '#' }, { a: [1] })).toBe(true)
    expect(validateJsonSchema({ $ref: '#', type: 'string' }, 1)).toBe(false)
    expect(validateJsonSchema({ $ref: '#', type: 'string' }, 'a')).toBe(true)
  })

  it('two definitions that point at each other are satisfied', () => {
    const schema = {
      $ref: '#/$defs/a',
      $defs: { a: { $ref: '#/$defs/b' }, b: { $ref: '#/$defs/a' } },
    }
    expect(validateJsonSchema(schema, 1)).toBe(true)
    const typed = {
      $ref: '#/$defs/a',
      $defs: { a: { $ref: '#/$defs/b', type: 'number' }, b: { $ref: '#/$defs/a', minimum: 0 } },
    }
    expect(validateJsonSchema(typed, 1)).toBe(true)
    expect(validateJsonSchema(typed, -1)).toBe(false)
    expect(validateJsonSchema(typed, 'a')).toBe(false)
  })

  it('a cycle through allOf, anyOf, oneOf, not and if terminates', () => {
    expect(validateJsonSchema({ allOf: [{ $ref: '#' }], type: 'number' }, 1)).toBe(true)
    expect(validateJsonSchema({ allOf: [{ $ref: '#' }], type: 'number' }, 'a')).toBe(false)
    expect(validateJsonSchema({ anyOf: [{ type: 'null' }, { $ref: '#' }] }, null)).toBe(true)
    expect(typeof validateJsonSchema({ oneOf: [{ $ref: '#' }, { type: 'null' }] }, 1)).toBe(
      'boolean',
    )
    expect(typeof validateJsonSchema({ not: { $ref: '#' } }, 1)).toBe('boolean')
    expect(typeof validateJsonSchema({ if: { $ref: '#' }, [THEN]: { $ref: '#' } }, 1)).toBe(
      'boolean',
    )
  })

  it('a resolver that builds a new schema object on every call still terminates', () => {
    const fresh: RefResolver = (ref) =>
      ref === 'loop' ? { $ref: 'loop', type: 'number' } : undefined
    expect(validateJsonSchema({ $ref: 'loop' }, 1, fresh)).toBe(true)
    expect(validateJsonSchema({ $ref: 'loop' }, 'a', fresh)).toBe(false)
  })

  it('a schema object that contains itself terminates', () => {
    const self: Record<string, unknown> = { type: 'number' }
    self.allOf = [self]
    expect(validateJsonSchema(self, 1)).toBe(true)
    expect(validateJsonSchema(self, 'a')).toBe(false)
    const nested: Record<string, unknown> = { type: 'array' }
    nested.items = nested
    expect(validateJsonSchema(nested, [[], [[]]])).toBe(true)
    expect(validateJsonSchema(nested, [[], [1]])).toBe(false)
  })

  it('a recursive schema still checks every level of an ordinary value', () => {
    const list = {
      $ref: '#/$defs/node',
      $defs: {
        node: {
          type: 'object',
          properties: {
            value: { type: 'number' },
            next: { anyOf: [{ type: 'null' }, { $ref: '#/$defs/node' }] },
          },
          required: ['value', 'next'],
        },
      },
    }
    const chain = (values: unknown[]): unknown =>
      values.reduceRight<unknown>((next, value) => ({ value, next }), null)
    expect(validateJsonSchema(list, chain([1, 2, 3, 4, 5]))).toBe(true)
    expect(validateJsonSchema(list, chain([1, 2, 3, 4, 'x']))).toBe(false)
    expect(validateJsonSchema(list, chain([1, 1, 1, 1]))).toBe(true)
    // the same schema and an equal scalar at different depths is not a cycle
    const same = { items: { $ref: '#' }, type: ['array', 'number'], maximum: 5 }
    expect(validateJsonSchema(same, [1, [1, [1, [1]]]])).toBe(true)
    expect(validateJsonSchema(same, [1, [1, [1, [9]]]])).toBe(false)
  })

  it('a value that contains itself terminates', () => {
    const value: Record<string, unknown> = { name: 'a' }
    value.self = value
    const schema = { properties: { self: { $ref: '#' }, name: { type: 'string' } } }
    expect(validateJsonSchema(schema, value)).toBe(true)
    value.name = 1
    expect(validateJsonSchema(schema, value)).toBe(false)
  })
})

// ── Never throws, never mutates ──────────────────────────────────────────────

function deepFreeze<T>(value: T, seen = new Set<unknown>()): T {
  if (typeof value === 'object' && value !== null && !seen.has(value)) {
    seen.add(value)
    for (const child of Object.values(value)) deepFreeze(child, seen)
    Object.freeze(value)
  }
  return value
}

const ALL_KEYWORDS = [
  'type',
  'enum',
  'const',
  'multipleOf',
  'minimum',
  'maximum',
  'exclusiveMinimum',
  'exclusiveMaximum',
  'minLength',
  'maxLength',
  'pattern',
  'format',
  'properties',
  'patternProperties',
  'additionalProperties',
  'required',
  'minProperties',
  'maxProperties',
  'propertyNames',
  'dependentRequired',
  'dependentSchemas',
  'unevaluatedProperties',
  'prefixItems',
  'items',
  'minItems',
  'maxItems',
  'uniqueItems',
  'contains',
  'minContains',
  'maxContains',
  'unevaluatedItems',
  'allOf',
  'anyOf',
  'oneOf',
  'not',
  'if',
  'then',
  'else',
  '$ref',
  '$defs',
]

/** Things a keyword should never hold, and a few it may. */
function junk(prng: Prng, depth = 0): unknown {
  const simple: unknown[] = [
    undefined,
    null,
    true,
    false,
    0,
    1,
    -1,
    2.5,
    Number.NaN,
    Number.POSITIVE_INFINITY,
    '',
    'a',
    'string',
    'number',
    '(',
    '[',
    '^a',
    '#',
    '#/',
    '#/a/b',
    '#/%',
    '#/$defs/x',
    'date',
    '__proto__',
    10n,
    Symbol.iterator,
    () => true,
    new Date(0),
    /x/,
    new Map([[1, 2]]),
  ]
  const roll = prng.next()
  // not prng.pick: it treats an undefined element as an empty list
  if (depth >= 3 || roll < 0.5) return simple[prng.int(0, simple.length - 1)]
  if (roll < 0.7) return Array.from({ length: prng.int(0, 3) }, () => junk(prng, depth + 1))
  if (roll < 0.85) return junkSchema(prng, depth + 1)
  const out: Record<string, unknown> = {}
  for (const key of ['a', 'b', '0', 'constructor', '(', 'length']) {
    if (prng.next() < 0.35) out[key] = junk(prng, depth + 1)
  }
  return out
}

function junkSchema(prng: Prng, depth = 0): Record<string, unknown> {
  const out: Record<string, unknown> = {}
  const count = prng.int(1, 6)
  for (let i = 0; i < count; i++) out[prng.pick(ALL_KEYWORDS)] = junk(prng, depth)
  return out
}

describe('validateJsonSchema: robustness', () => {
  /** A schema the type would not allow. */
  const as = (schema: unknown) => schema as JSONSchemaDefinition

  it('never throws, whatever the schema or the value', { timeout: SLOW }, () => {
    const prng = createPrng(20261214)
    for (let i = 0; i < 4000; i++) {
      const schema = prng.next() < 0.1 ? junk(prng) : junkSchema(prng)
      const value = junk(prng)
      let result: unknown
      try {
        result = validateJsonSchema(schema as JSONSchemaDefinition, value)
      } catch (error) {
        result = error
      }
      if (typeof result !== 'boolean') {
        expect.fail(`schema ${show(schema)} with value ${show(value)} gave ${String(result)}`)
      }
    }
  })

  it('never throws on keywords of the wrong type', { timeout: SLOW }, () => {
    const value = { a: 1, b: ['x', 2], c: 'text', d: null }
    for (const keyword of ALL_KEYWORDS) {
      for (const bad of [
        null,
        0,
        1,
        'x',
        true,
        false,
        [],
        [null],
        [1, 'a', {}],
        {},
        { a: 1 },
        { a: null },
      ]) {
        const schema = { [keyword]: bad } as JSONSchemaDefinition
        for (const v of [value, value.b, value.c, 1, null, undefined]) {
          expect(typeof validateJsonSchema(schema, v), `${keyword}: ${show(bad)}`).toBe('boolean')
        }
      }
    }
  })

  it('reads a keyword of the wrong shape as leniently as it can', () => {
    // the draft 3 `required: true`, still common on object properties
    expect(validateJsonSchema(as({ type: 'object', required: true }), { a: 1 })).toBe(true)
    expect(validateJsonSchema(as({ required: ['a', 5, null] }), { a: 1 })).toBe(true)
    expect(validateJsonSchema(as({ required: ['a', 5, null] }), {})).toBe(false)
    expect(validateJsonSchema(as({ dependentRequired: { a: [true, 'b'] } }), { a: 1, b: 2 })).toBe(
      true,
    )
    // a single value where a list belongs is a list of one
    expect(validateJsonSchema(as({ required: 'a' }), {})).toBe(false)
    expect(validateJsonSchema(as({ enum: 'a' }), 'a')).toBe(true)
    expect(validateJsonSchema(as({ allOf: { type: 'string' } }), 1)).toBe(false)
    // anything that is not a schema accepts everything
    expect(validateJsonSchema(as({ items: [{ type: 'string' }] }), [1])).toBe(true)
    expect(validateJsonSchema(as({ properties: { a: 'string' } }), { a: 1 })).toBe(true)
    expect(validateJsonSchema(as({ not: null }), 1)).toBe(true)
    expect(validateJsonSchema(as(undefined), 1)).toBe(true)
    expect(validateJsonSchema(as(null), 1)).toBe(true)
    // a numeric keyword that is not a number is no constraint, null included
    expect(validateJsonSchema(as({ maxLength: null, minLength: '5' }), 'abc')).toBe(true)
    expect(validateJsonSchema(as({ maximum: null, minimum: '9' }), 5)).toBe(true)
    expect(validateJsonSchema(as({ maxItems: null, minItems: [3] }), [1, 2])).toBe(true)
    expect(validateJsonSchema(as({ maxProperties: null, minProperties: true }), { a: 1 })).toBe(
      true,
    )
    expect(validateJsonSchema(as({ multipleOf: '2' }), 3)).toBe(true)
    expect(validateJsonSchema(as({ contains: {}, maxContains: null }), [1, 2])).toBe(true)
    expect(validateJsonSchema(as({ contains: {}, minContains: null }), [])).toBe(false)
    expect(validateJsonSchema(as({ uniqueItems: 'true' }), [1, 1])).toBe(true)
    // the boolean exclusive bounds of draft 4 are not read
    const draft4 = as({ minimum: 5, exclusiveMinimum: true, maximum: 9, exclusiveMaximum: false })
    expect(validateJsonSchema(draft4, 5)).toBe(true)
    expect(validateJsonSchema(draft4, 9)).toBe(true)
    expect(validateJsonSchema(draft4, 4)).toBe(false)
    // wrong types for the other keywords are no constraint at all
    expect(validateJsonSchema(as({ pattern: 5, format: 5, minLength: 'x' }), 'a')).toBe(true)
    expect(validateJsonSchema(as({ properties: 5, patternProperties: 'x' }), { a: 1 })).toBe(true)
    expect(validateJsonSchema(as({ prefixItems: {}, minItems: null }), [1])).toBe(true)
    expect(validateJsonSchema(as({ $ref: 5 }), 1)).toBe(true)
  })

  it('takes an empty list of schemas or values literally', () => {
    expect(validateJsonSchema(as({ allOf: [] }), 1)).toBe(true)
    expect(validateJsonSchema(as({ anyOf: [] }), 1)).toBe(false)
    expect(validateJsonSchema(as({ oneOf: [] }), 1)).toBe(false)
    expect(validateJsonSchema(as({ enum: [] }), 1)).toBe(false)
    expect(validateJsonSchema(as({ type: [] }), 1)).toBe(false)
    expect(validateJsonSchema(as({ type: 'any' }), 1)).toBe(false)
  })

  it('never throws when a resolver misbehaves', () => {
    const throwing: RefResolver = () => {
      throw new Error('boom')
    }
    expect(validateJsonSchema({ $ref: 'x' }, 1, throwing)).toBe(false)
    const odd = (() => 5) as unknown as RefResolver
    expect(typeof validateJsonSchema({ $ref: 'x' }, 1, odd)).toBe('boolean')
    const nullish = (() => null) as unknown as RefResolver
    expect(typeof validateJsonSchema({ $ref: 'x' }, 1, nullish)).toBe('boolean')
  })

  it('returns a boolean when a getter throws', () => {
    const value = {
      get a(): number {
        throw new Error('boom')
      },
    }
    expect(validateJsonSchema({ properties: { a: {} } }, value)).toBe(false)
  })

  it('returns a boolean for a value nested too deep for the stack', { timeout: SLOW }, () => {
    let deep: unknown = 1
    for (let i = 0; i < 200_000; i++) deep = [deep]
    const schema = { anyOf: [{ type: 'number' }, { type: 'array', items: { $ref: '#' } }] }
    expect(typeof validateJsonSchema(schema, deep)).toBe('boolean')
  })

  it('checks a moderately deep value in full', () => {
    let deep: unknown = 1
    for (let i = 0; i < 300; i++) deep = [deep]
    const schema = { anyOf: [{ type: 'number' }, { type: 'array', items: { $ref: '#' } }] }
    expect(validateJsonSchema(schema, deep)).toBe(true)
    let bad: unknown = 'x'
    for (let i = 0; i < 300; i++) bad = [bad]
    expect(validateJsonSchema(schema, bad)).toBe(false)
  })

  it('does not mutate the schema or the value', { timeout: SLOW }, () => {
    for (const { schema, valid = [], invalid = [] } of KEYWORD_ROWS) {
      for (const value of [...valid, ...invalid]) {
        const before = [JSON.stringify(schema), JSON.stringify(value)]
        const expected = validateJsonSchema(schema, value)
        expect([JSON.stringify(schema), JSON.stringify(value)]).toEqual(before)
        // A write to a frozen argument would throw, and be reported as false.
        const frozen = validateJsonSchema(
          deepFreeze(structuredClone(schema)),
          deepFreeze(structuredClone(value)),
        )
        expect(frozen, show(schema)).toBe(expected)
      }
    }
  })

  it('gives the same answer every time', () => {
    const schema = {
      type: 'object',
      properties: { a: { pattern: '^a', format: 'email' }, b: { $ref: '#' } },
      unevaluatedProperties: false,
    }
    const value = { a: 'a@b.co', b: { a: 'ab@c.de', b: {} } }
    const results = Array.from({ length: 5 }, () => validateJsonSchema(schema, value))
    expect(results).toEqual([true, true, true, true, true])
  })
})

// ── Differential test against Ajv ────────────────────────────────────────────
//
// Every corpus schema is checked against every pool value, and the verdict has
// to be Ajv's. The few pairs where Ajv is known to be the one that is wrong are
// listed one by one in KNOWN_DIFFERENCES, each with its reason.

interface Entry {
  name: string
  schema: JSONSchemaDefinition
  /** Values written for this schema. They join the shared pool. */
  examples: unknown[]
}

const entry = (name: string, schema: JSONSchemaDefinition, ...examples: unknown[]): Entry => ({
  name,
  schema,
  examples,
})

const USER: JSONSchemaDefinition = {
  type: 'object',
  properties: {
    id: { type: 'string', format: 'uuid' },
    email: { type: 'string', format: 'email' },
    age: { type: 'integer', minimum: 0, maximum: 150 },
    tags: { type: 'array', items: { type: 'string', minLength: 1 }, uniqueItems: true },
    address: {
      type: 'object',
      properties: { city: { type: 'string' }, zip: { type: 'string', pattern: '^\\d{5}$' } },
      required: ['city'],
      additionalProperties: false,
    },
  },
  required: ['id', 'email'],
  additionalProperties: false,
}

const PAYMENT: JSONSchemaDefinition = {
  type: 'object',
  properties: {
    kind: { enum: ['card', 'bank'] },
    number: { type: 'string', minLength: 4 },
    iban: { type: 'string', pattern: '^[A-Z]{2}\\d+$' },
  },
  required: ['kind'],
  allOf: [
    { if: { properties: { kind: { const: 'card' } } }, [THEN]: { required: ['number'] } },
    { if: { properties: { kind: { const: 'bank' } } }, [THEN]: { required: ['iban'] } },
  ],
}

const SHAPE: JSONSchemaDefinition = {
  oneOf: [
    {
      properties: { kind: { const: 'circle' }, radius: { type: 'number', exclusiveMinimum: 0 } },
      required: ['kind', 'radius'],
    },
    {
      properties: {
        kind: { const: 'rect' },
        w: { type: 'number', minimum: 0 },
        h: { type: 'number', minimum: 0 },
      },
      required: ['kind', 'w', 'h'],
    },
  ],
  unevaluatedProperties: false,
}

const TREE: JSONSchemaDefinition = {
  type: 'object',
  properties: {
    value: { type: 'number' },
    kids: { type: 'array', items: { $ref: '#' }, maxItems: 2 },
  },
  required: ['value'],
  additionalProperties: false,
}

const LINKED_LIST: JSONSchemaDefinition = {
  $ref: '#/$defs/node',
  $defs: {
    node: {
      type: 'object',
      properties: {
        value: { type: 'integer' },
        next: { anyOf: [{ type: 'null' }, { $ref: '#/$defs/node' }] },
      },
      required: ['value', 'next'],
    },
  },
}

const JSON_VALUE: JSONSchemaDefinition = {
  $ref: '#/$defs/json',
  $defs: {
    json: {
      anyOf: [
        { type: ['null', 'boolean', 'number', 'string'] },
        { type: 'array', items: { $ref: '#/$defs/json' } },
        { type: 'object', additionalProperties: { $ref: '#/$defs/json' } },
      ],
    },
  },
}

const EXPRESSION: JSONSchemaDefinition = {
  $defs: {
    expr: { oneOf: [{ type: 'number' }, { $ref: '#/$defs/sum' }, { $ref: '#/$defs/neg' }] },
    sum: {
      type: 'object',
      properties: { add: { type: 'array', items: { $ref: '#/$defs/expr' }, minItems: 2 } },
      required: ['add'],
      additionalProperties: false,
    },
    neg: {
      type: 'object',
      properties: { neg: { $ref: '#/$defs/expr' } },
      required: ['neg'],
      additionalProperties: false,
    },
  },
  $ref: '#/$defs/expr',
}

const CORPUS: Entry[] = [
  // boolean and empty schemas
  entry('true', true),
  entry('false', false),
  entry('empty', {}),
  entry('not empty', { not: {} }),
  entry('not false', { not: false }),
  entry('only annotations', {
    title: 't',
    description: 'd',
    default: 1,
    examples: [1],
    $comment: 'c',
  }),

  // type
  entry('type string', { type: 'string' }),
  entry('type number', { type: 'number' }),
  entry('type integer', { type: 'integer' }),
  entry('type boolean', { type: 'boolean' }),
  entry('type null', { type: 'null' }),
  entry('type object', { type: 'object' }),
  entry('type array', { type: 'array' }),
  entry('type string|null', { type: ['string', 'null'] }),
  entry('type integer|boolean', { type: ['integer', 'boolean'] }),
  entry('type number|array|object', { type: ['number', 'array', 'object'] }),
  entry('type list of one', { type: ['array'] }),

  // enum, const
  entry('enum scalars', { enum: [1, 'a', null] }),
  entry('enum falsy', { enum: [false, 0, ''] }),
  entry(
    'enum structures',
    { enum: [[1, 2], { a: 1, b: 2 }, [], {}] },
    [1, 2],
    { b: 2, a: 1 },
    [2, 1],
  ),
  entry(
    'enum nested',
    { enum: [{ a: [1, { b: null }] }, [[1], [2]]] },
    { a: [1, { b: null }] },
    [[1], [2]],
    [[2], [1]],
  ),
  entry('enum of one', { enum: ['abc'] }),
  entry('const string', { const: 'a' }),
  entry('const 1', { const: 1 }),
  entry('const 0', { const: 0 }),
  entry('const null', { const: null }),
  entry('const false', { const: false }),
  entry('const empty string', { const: '' }),
  entry(
    'const object',
    { const: { a: 1, b: [1, 2] } },
    { a: 1, b: [1, 2] },
    { b: [1, 2], a: 1 },
    { a: 1, b: [2, 1] },
  ),
  entry(
    'const array',
    { const: [1, { a: null }] },
    [1, { a: null }],
    [1, { a: 0 }],
    [{ a: null }, 1],
  ),
  entry('const empty array', { const: [] }),
  entry('const empty object', { const: {} }),
  entry('enum with type', { type: 'string', enum: ['a', 1, null] }),

  // numbers
  entry('minimum', { minimum: 2 }),
  entry('maximum', { maximum: 2 }),
  entry('exclusiveMinimum', { exclusiveMinimum: 2 }),
  entry('exclusiveMaximum', { exclusiveMaximum: 2 }),
  entry('minimum and maximum', { minimum: -1, maximum: 1 }),
  entry('exclusive range', { exclusiveMinimum: 0, exclusiveMaximum: 3 }),
  entry('empty range', { minimum: 3, maximum: 2 }),
  entry('fractional bounds', { minimum: 0.25, exclusiveMaximum: 1.5 }),
  entry('multipleOf 2', { multipleOf: 2 }),
  entry('multipleOf 3', { multipleOf: 3 }),
  entry('multipleOf 1', { multipleOf: 1 }),
  entry('multipleOf 0.5', { multipleOf: 0.5 }),
  entry('multipleOf 0.25', { multipleOf: 0.25 }),
  entry('multipleOf 1.5', { multipleOf: 1.5 }),
  entry('multipleOf 0.1', { multipleOf: 0.1 }),
  entry('multipleOf 0.01', { multipleOf: 0.01 }, 0.07, 19.99, 4.35, 0.005),
  entry('integer in range', { type: 'integer', minimum: 0, maximum: 10 }),
  entry('positive quarter steps', { type: 'number', multipleOf: 0.25, exclusiveMinimum: 0 }),
  entry('even and at least 4', { minimum: 4, multipleOf: 2 }),

  // strings
  entry('minLength', { minLength: 2 }),
  entry('maxLength', { maxLength: 2 }),
  entry('length range', { minLength: 1, maxLength: 3 }),
  entry('length exactly 1', { type: 'string', minLength: 1, maxLength: 1 }),
  entry('maxLength 0', { maxLength: 0 }),
  entry('pattern prefix', { pattern: '^a' }),
  entry('pattern suffix', { pattern: 'b$' }),
  entry('pattern class', { pattern: '^[a-c]+$' }),
  entry('pattern one code point', { pattern: '^.$' }),
  entry('pattern digit', { pattern: '\\d' }),
  entry('pattern uppercase property', { pattern: '^\\p{Lu}' }),
  entry('pattern alternation', { pattern: '^(foo|ab)$' }),
  entry('pattern with quantifier', { pattern: '^a{2,3}$' }, 'aa', 'aaa', 'aaaa'),
  entry('pattern astral', { pattern: '😀' }),
  entry('pattern with length', { type: 'string', minLength: 3, pattern: 'o' }),
  entry('format date', { format: 'date' }, '2024-02-29', '2023-02-29', '2024-13-01', '2024-2-29'),
  entry('format time', { format: 'time' }, '10:00:00Z', '10:00:00', '10:00:00+01:00', '25:00:00Z'),
  entry(
    'format date-time',
    { format: 'date-time' },
    '2024-02-29T10:00:00Z',
    '2024-02-29T10:00:00',
    '2023-02-29T10:00:00Z',
    '2024-02-29 10:00:00.25-08:00',
  ),
  entry('format email', { format: 'email' }, 'a@b.co', 'a.b+c@d-e.org', 'a@b', '@b.co', 'a b@c.de'),
  entry(
    'format uri',
    { format: 'uri' },
    'https://example.com/a?b#c',
    'mailto:a@b.co',
    'urn:x:y',
    'example.com',
    'http://exa mple.com',
    'http://[::1]:8080/',
    '/relative',
  ),
  entry(
    'format uuid',
    { format: 'uuid' },
    UUID,
    UUID.toUpperCase(),
    UUID.slice(2),
    `urn:uuid:${UUID}`,
  ),
  entry('format ipv4', { format: 'ipv4' }, '127.0.0.1', '256.0.0.1', '1.2.3', '01.2.3.4'),
  entry(
    'format ipv6',
    { format: 'ipv6' },
    '::1',
    '2001:db8::1',
    '1:2:3:4:5:6:7:8',
    '1::2::3',
    '::ffff:1.2.3.4',
  ),
  entry('format with type', { type: 'string', format: 'date', minLength: 10 }),
  entry(
    'format on a property',
    { properties: { a: { format: 'ipv4' } } },
    { a: '1.2.3.4' },
    { a: 'x' },
    { a: 1 },
  ),
  entry('format or null', { anyOf: [{ type: 'null' }, { type: 'string', format: 'email' }] }),

  // arrays
  entry('items', { items: { type: 'number' } }),
  entry('items false', { items: false }),
  entry('items true', { items: true }),
  entry(
    'items nested',
    { items: { items: { type: 'number' } } },
    [[1], [2, 3]],
    [[1], ['a']],
    [[]],
  ),
  entry(
    'prefixItems',
    { prefixItems: [{ type: 'string' }, { type: 'number' }] },
    ['a', 1],
    ['a', 'b'],
    ['a', 1, null],
  ),
  entry(
    'prefixItems with items',
    { prefixItems: [{ type: 'string' }], items: { type: 'number' } },
    ['a', 1, 2],
    ['a', 1, 'b'],
  ),
  entry(
    'closed tuple',
    { prefixItems: [true, { const: 1 }], items: false },
    ['x', 1],
    ['x', 1, 2],
    ['x', 2],
  ),
  entry('prefixItems with booleans', { prefixItems: [true, false] }, ['a'], ['a', 'b']),
  entry('minItems', { minItems: 2 }),
  entry('maxItems', { maxItems: 2 }),
  entry('item count range', { minItems: 1, maxItems: 3 }),
  entry('maxItems 0', { maxItems: 0 }),
  entry(
    'uniqueItems',
    { uniqueItems: true },
    [1, 1],
    [{ a: 1 }, { a: 1 }],
    [[1], [1]],
    [1, '1'],
    [0, false],
    [
      { a: 1, b: 2 },
      { b: 2, a: 1 },
    ],
  ),
  entry('uniqueItems false', { uniqueItems: false }),
  entry('contains', { contains: { type: 'number' } }),
  entry('contains at least 2', { contains: { type: 'string' }, minContains: 2 }),
  entry('contains at most 1', { contains: { type: 'number' }, maxContains: 1 }),
  entry('contains optional', { contains: { type: 'number' }, minContains: 0 }),
  entry('contains optional, at most 1', {
    contains: { type: 'number' },
    minContains: 0,
    maxContains: 1,
  }),
  entry(
    'contains 2 to 3',
    { contains: { const: 1 }, minContains: 2, maxContains: 3 },
    [1, 1],
    [1, 1, 1, 1],
    [1, 2, 1, 1],
  ),
  entry('contains impossible range', {
    contains: { type: 'number' },
    minContains: 3,
    maxContains: 2,
  }),
  entry('contains true', { contains: true }),
  entry('contains false', { contains: false }),
  entry('minContains alone', { minContains: 2 }),
  entry(
    'contains object',
    { contains: { type: 'object', required: ['a'] } },
    [{ a: 1 }],
    [{ b: 1 }, 1],
  ),
  entry(
    'contains with items',
    { items: { type: ['number', 'string'] }, contains: { type: 'number', minimum: 5 } },
    [1, 'a', 7],
    [1, 'a'],
    [7, null],
  ),
  entry(
    'contains with prefixItems',
    { prefixItems: [{ type: 'string' }], contains: { type: 'number' } },
    ['a', 1],
    ['a'],
    [1, 1],
  ),
  entry(
    'typed unique list',
    { type: 'array', items: { type: 'integer', minimum: 0 }, minItems: 1, uniqueItems: true },
    [1, 2, 3],
    [1, 2, 2],
    [1, -1],
  ),
  entry(
    'matrix',
    {
      type: 'array',
      items: { type: 'array', items: { type: 'number' }, minItems: 2, maxItems: 2 },
    },
    [
      [1, 2],
      [3, 4],
    ],
    [[1, 2], [3]],
    [[1, 'a']],
  ),

  // objects
  entry('properties', { properties: { a: { type: 'string' }, b: { type: 'number' } } }),
  entry('properties with booleans', { properties: { a: true, b: false } }),
  entry('properties empty', { properties: {} }),
  entry('required', { required: ['a'] }),
  entry('required two', { required: ['a', 'b'] }),
  entry('required none', { required: [] }),
  entry('required property', { properties: { a: { type: 'number' } }, required: ['a'] }),
  entry('additionalProperties false', { additionalProperties: false }),
  entry('additionalProperties schema', { additionalProperties: { type: 'number' } }),
  entry('closed object', { properties: { a: true }, additionalProperties: false }),
  entry('patternProperties', { patternProperties: { '^a': { type: 'number' } } }),
  entry(
    'patternProperties two',
    { patternProperties: { '^a': { type: 'number' }, b$: { type: 'string' } } },
    { ab: 1 },
    { ab: 'x' },
    { a: 1, b: 'x' },
  ),
  entry(
    'closed with patterns',
    { properties: { a: true }, patternProperties: { '^b': true }, additionalProperties: false },
    { a: 1, bb: 2 },
    { a: 1, cb: 2 },
  ),
  entry(
    'patterns then additional',
    {
      patternProperties: { '^[ab]$': { type: 'number' } },
      additionalProperties: { type: 'string' },
    },
    { a: 1, c: 'x' },
    { a: 'x' },
    { c: 1 },
  ),
  entry('patternProperties false', { patternProperties: { x: false } }),
  entry('minProperties', { minProperties: 1 }),
  entry('maxProperties', { maxProperties: 1 }),
  entry('property count range', { minProperties: 1, maxProperties: 2 }),
  entry('maxProperties 0', { maxProperties: 0 }),
  entry('propertyNames maxLength', { propertyNames: { maxLength: 1 } }),
  entry('propertyNames pattern', { propertyNames: { pattern: '^[ab]' } }),
  entry('propertyNames false', { propertyNames: false }),
  entry('propertyNames enum', { propertyNames: { enum: ['a', 'b'] } }),
  entry('propertyNames with a type that never matches', { propertyNames: { type: 'number' } }),
  entry('dependentRequired', { dependentRequired: { a: ['b'] } }),
  entry(
    'dependentRequired mutual',
    { dependentRequired: { a: ['b', 'c'], b: ['a'] } },
    { a: 1, b: 2, c: 3 },
    { b: 1 },
  ),
  entry('dependentRequired nothing', { dependentRequired: { a: [] } }),
  entry('dependentSchemas', { dependentSchemas: { a: { required: ['b'] } } }),
  entry('dependentSchemas two', {
    dependentSchemas: { a: { properties: { b: { type: 'number' } } }, b: { minProperties: 2 } },
  }),
  entry('dependentSchemas false', { dependentSchemas: { a: false } }),
  entry('dependentSchemas true', { dependentSchemas: { a: true } }),
  entry(
    'nested object',
    {
      type: 'object',
      properties: {
        a: {
          type: 'object',
          properties: { b: { type: 'array', items: { type: 'string' } } },
          required: ['b'],
        },
      },
      required: ['a'],
    },
    { a: { b: ['x'] } },
    { a: { b: [1] } },
    { a: {} },
  ),
  entry(
    'record of lists',
    { type: 'object', additionalProperties: { type: 'array', items: { type: 'integer' } } },
    { a: [1], b: [] },
    { a: [1.5] },
  ),

  // in-place applicators
  entry('allOf', { allOf: [{ type: 'number' }, { minimum: 1 }] }),
  entry('allOf strings', { allOf: [{ minLength: 1 }, { maxLength: 2 }, { pattern: '^a' }] }),
  entry('allOf with true', { allOf: [true, { type: 'string' }] }),
  entry('allOf with false', { allOf: [{ type: 'string' }, false] }),
  entry(
    'allOf objects',
    {
      allOf: [
        { properties: { a: { type: 'number' } }, required: ['a'] },
        { properties: { b: { type: 'string' } } },
      ],
    },
    { a: 1, b: 'x' },
    { a: 1, b: 2 },
  ),
  entry('anyOf', { anyOf: [{ type: 'string' }, { type: 'number' }] }),
  entry('anyOf ranges', { anyOf: [{ minimum: 5 }, { maximum: 0 }] }),
  entry('anyOf with false', { anyOf: [false, { type: 'null' }] }),
  entry('anyOf with true', { anyOf: [{ type: 'null' }, true] }),
  entry('anyOf only false', { anyOf: [false, false] }),
  entry('oneOf', { oneOf: [{ type: 'number' }, { type: 'string' }] }),
  entry('oneOf overlapping', { oneOf: [{ minimum: 0 }, { maximum: 5 }] }),
  entry('oneOf multiples', { oneOf: [{ multipleOf: 2 }, { multipleOf: 3 }] }),
  entry('oneOf both true', { oneOf: [true, true] }),
  entry('oneOf true and false', { oneOf: [true, false] }),
  entry('oneOf required', { oneOf: [{ required: ['a'] }, { required: ['b'] }] }),
  entry('oneOf three', { oneOf: [{ type: 'integer' }, { minimum: 2 }, { multipleOf: 0.5 }] }),
  entry('not type', { not: { type: 'string' } }),
  entry('not minimum', { not: { minimum: 0 } }),
  entry('not not', { not: { not: { type: 'number' } } }),
  entry('not anyOf', { not: { anyOf: [{ type: 'null' }, { type: 'boolean' }] } }),
  entry('not required', { not: { required: ['a'] } }),
  entry('not enum', { not: { enum: [1, 'a', null] } }),
  entry('not with siblings', { type: 'number', not: { multipleOf: 2 } }),
  entry('if then', { if: { type: 'number' }, [THEN]: { minimum: 0 } }),
  entry('if else', { if: { type: 'number' }, else: { type: 'string' } }),
  entry('if then else', {
    if: { type: 'number' },
    [THEN]: { minimum: 0 },
    else: { type: 'string' },
  }),
  entry('if on properties', {
    if: { required: ['a'] },
    [THEN]: { required: ['b'] },
    else: { maxProperties: 0 },
  }),
  entry(
    'if on a const',
    { if: { properties: { a: { const: 1 } }, required: ['a'] }, [THEN]: { required: ['b'] } },
    { a: 1, b: 0 },
    { a: 1 },
    { a: 2 },
  ),
  entry('if false', { if: false, [THEN]: false }),
  entry('if true else false', { if: true, else: false }),
  entry('if true then false', { if: true, [THEN]: false }),
  entry('if alone', { if: { type: 'string' } }),
  entry('then and else alone', { [THEN]: false, else: false }),
  entry('nested if', {
    if: { type: 'number' },
    [THEN]: { if: { minimum: 0 }, [THEN]: { multipleOf: 2 }, else: { multipleOf: 3 } },
  }),
  entry(
    'chained conditions',
    {
      allOf: [
        { if: { required: ['a'] }, [THEN]: { required: ['b'] } },
        { if: { required: ['b'] }, [THEN]: { required: ['c'] } },
      ],
    },
    { a: 1, b: 2, c: 3 },
    { a: 1, b: 2 },
    { c: 3 },
  ),
  entry('allOf of anyOf', {
    allOf: [
      { anyOf: [{ type: 'string' }, { type: 'number' }] },
      { anyOf: [{ minLength: 2 }, { minimum: 2 }] },
    ],
  }),
  entry('anyOf of allOf', {
    anyOf: [
      { allOf: [{ type: 'number' }, { minimum: 3 }] },
      { allOf: [{ type: 'string' }, { maxLength: 1 }] },
    ],
  }),
  entry('oneOf of not', { oneOf: [{ not: { type: 'number' } }, { not: { type: 'string' } }] }),
  entry('type with every applicator', {
    type: ['number', 'string'],
    allOf: [{ not: { const: 3 } }],
    anyOf: [{ minimum: 1 }, { minLength: 1 }],
    oneOf: [{ type: 'number' }, { pattern: '^a' }],
    if: { type: 'number' },
    [THEN]: { maximum: 10 },
    else: { maxLength: 3 },
  }),

  // keywords inside other keywords
  entry('items with exclusive bounds', { items: { exclusiveMinimum: 0, exclusiveMaximum: 5 } }),
  entry(
    'property with patternProperties',
    {
      properties: {
        a: { patternProperties: { '^x': { type: 'number' } }, additionalProperties: false },
      },
    },
    { a: { x1: 1 } },
    { a: { x1: 'no' } },
    { a: { y: 1 } },
  ),
  entry(
    'items with propertyNames',
    { items: { propertyNames: { maxLength: 1 } } },
    [{ a: 1 }, { ab: 1 }],
    [{ a: 1 }, {}],
  ),
  entry(
    'allOf of dependent keywords',
    {
      allOf: [
        { dependentRequired: { a: ['b'] } },
        { dependentSchemas: { b: { required: ['c'] } } },
      ],
    },
    { a: 1, b: 2, c: 3 },
    { a: 1, b: 2 },
    { a: 1 },
  ),
  entry(
    'items with contains bounds',
    { items: { contains: { type: 'number' }, minContains: 1, maxContains: 2 } },
    [[1], [1, 'a', 2]],
    [[1, 2, 3]],
    [['a']],
  ),
  entry(
    'additionalProperties with dependentRequired',
    { additionalProperties: { dependentRequired: { a: ['b'] }, minProperties: 1 } },
    { x: { a: 1, b: 2 } },
    { x: { a: 1 } },
    { x: {} },
  ),
  entry(
    'not with object keywords',
    {
      not: {
        patternProperties: { '^a': { type: 'number' } },
        propertyNames: { maxLength: 2 },
        required: ['a'],
      },
    },
    { a: 1 },
    { a: 'x' },
    { a: 1, abc: 2 },
  ),

  // $ref
  entry('$ref', { $ref: '#/$defs/n', $defs: { n: { type: 'number' } } }),
  entry('$ref with siblings', { $ref: '#/$defs/n', minimum: 2, $defs: { n: { type: 'number' } } }),
  entry('$ref twice', {
    properties: { a: { $ref: '#/$defs/s' }, b: { $ref: '#/$defs/s' } },
    $defs: { s: { type: 'string', minLength: 1 } },
  }),
  entry('$ref chain', {
    $ref: '#/$defs/a',
    $defs: { a: { $ref: '#/$defs/b' }, b: { $ref: '#/$defs/c' }, c: { type: 'boolean' } },
  }),
  entry('$ref to true', { $ref: '#/$defs/t', $defs: { t: true } }),
  entry('$ref to false', { properties: { a: { $ref: '#/$defs/f' } }, $defs: { f: false } }),
  entry('$ref escaped slash', { $ref: '#/$defs/a~1b', $defs: { 'a/b': { type: 'number' } } }),
  entry('$ref escaped tilde', { $ref: '#/$defs/c~0d', $defs: { 'c~d': { type: 'string' } } }),
  entry('$ref percent-encoded', { $ref: '#/$defs/e%20f', $defs: { 'e f': { type: 'null' } } }),
  entry('$ref into properties', {
    properties: { a: { type: 'number' }, b: { $ref: '#/properties/a' } },
  }),
  entry(
    '$ref into prefixItems',
    { prefixItems: [{ type: 'string' }, { $ref: '#/prefixItems/0' }] },
    ['a', 'b'],
    ['a', 1],
  ),
  entry('$ref into allOf', { allOf: [{ minimum: 0 }, { $ref: '#/allOf/0' }] }),
  entry('$ref into definitions', {
    $ref: '#/definitions/n',
    definitions: { n: { type: 'number' } },
  }),
  entry('$ref in anyOf', {
    anyOf: [{ $ref: '#/$defs/n' }, { $ref: '#/$defs/s' }],
    $defs: { n: { type: 'number' }, s: { type: 'string' } },
  }),
  entry('$ref in not', { not: { $ref: '#/$defs/n' }, $defs: { n: { type: 'number' } } }),
  entry('$ref in if', {
    if: { $ref: '#/$defs/n' },
    [THEN]: { minimum: 0 },
    else: { $ref: '#/$defs/s' },
    $defs: { n: { type: 'number' }, s: { type: 'string' } },
  }),
  entry('$ref in items', {
    items: { $ref: '#/$defs/pos' },
    $defs: { pos: { type: 'number', exclusiveMinimum: 0 } },
  }),
  entry('$ref in additionalProperties', {
    additionalProperties: { $ref: '#/$defs/flag' },
    $defs: { flag: { type: 'boolean' } },
  }),
  entry('$ref nested $defs', {
    $ref: '#/$defs/outer/$defs/inner',
    $defs: { outer: { $defs: { inner: { type: 'integer' } } } },
  }),
  entry('$ref to root in items', { type: 'array', items: { $ref: '#' } }, [[], [[]]], [[], [1]]),
  entry(
    'tree',
    TREE,
    { value: 1 },
    { value: 1, kids: [{ value: 2, kids: [{ value: 3 }] }] },
    { value: 1, kids: [{ value: 'x' }] },
    { value: 1, kids: [{ value: 2 }, { value: 3 }, { value: 4 }] },
    { value: 1, kids: [{ value: 2, extra: 0 }] },
  ),
  entry(
    'linked list',
    LINKED_LIST,
    { value: 1, next: null },
    { value: 1, next: { value: 2, next: { value: 3, next: null } } },
    { value: 1, next: { value: 2 } },
    { value: 1, next: { value: 1.5, next: null } },
  ),
  entry('json value', JSON_VALUE),
  entry(
    'expression',
    EXPRESSION,
    1,
    { add: [1, 2] },
    { add: [1, { neg: { add: [2, 3] } }] },
    { add: [1] },
    { neg: 'x' },
    { add: [1, 2], neg: 1 },
  ),
  entry(
    'mutual recursion',
    {
      $ref: '#/$defs/a',
      $defs: {
        a: { type: 'array', items: { $ref: '#/$defs/b' } },
        b: { type: 'object', properties: { a: { $ref: '#/$defs/a' } } },
      },
    },
    [{ a: [{ a: [] }] }],
    [{ a: [1] }],
    [{ a: {} }],
  ),

  // unevaluatedProperties
  entry('unevaluatedProperties false', { unevaluatedProperties: false }),
  entry('unevaluatedProperties schema', { unevaluatedProperties: { type: 'number' } }),
  entry('unevaluated after properties', { properties: { a: true }, unevaluatedProperties: false }),
  entry('unevaluated after patternProperties', {
    patternProperties: { '^a': true },
    unevaluatedProperties: false,
  }),
  entry('unevaluated after additionalProperties', {
    properties: { a: true },
    additionalProperties: true,
    unevaluatedProperties: false,
  }),
  entry('unevaluated through allOf', {
    allOf: [{ properties: { a: true } }, { properties: { b: true } }],
    unevaluatedProperties: false,
  }),
  entry(
    'unevaluated through anyOf',
    {
      anyOf: [
        { properties: { a: { type: 'number' } }, required: ['a'] },
        { properties: { b: { type: 'string' } }, required: ['b'] },
      ],
      unevaluatedProperties: false,
    },
    { a: 1 },
    { b: 'x' },
    { a: 1, b: 'x' },
    { a: 'x', b: 'x' },
    { a: 1, b: 2 },
    { a: 1, c: 0 },
  ),
  entry(
    'unevaluated through oneOf',
    {
      oneOf: [
        { properties: { a: { const: 1 } }, required: ['a'] },
        { properties: { b: { const: 2 } }, required: ['b'] },
      ],
      unevaluatedProperties: false,
    },
    { a: 1 },
    { b: 2 },
    { a: 1, b: 2 },
    { a: 1, b: 3 },
    { a: 1, c: 0 },
  ),
  entry(
    'unevaluated through if',
    {
      if: { properties: { a: { const: 1 } }, required: ['a'] },
      [THEN]: { properties: { b: true } },
      else: { properties: { c: true } },
      unevaluatedProperties: false,
    },
    { a: 1, b: 0 },
    { a: 1, c: 0 },
    { c: 0 },
    { a: 2, c: 0 },
    { b: 0 },
  ),
  entry('unevaluated through $ref', {
    $ref: '#/$defs/base',
    unevaluatedProperties: false,
    $defs: { base: { properties: { a: true } } },
  }),
  entry('unevaluated through dependentSchemas', {
    properties: { a: true },
    dependentSchemas: { a: { properties: { b: true } } },
    unevaluatedProperties: false,
  }),
  entry('unevaluated ignores not', {
    not: { required: ['x'], properties: { a: true } },
    unevaluatedProperties: false,
  }),
  entry(
    'unevaluated nested scopes',
    {
      properties: { a: { properties: { b: true }, unevaluatedProperties: false } },
      unevaluatedProperties: false,
    },
    { a: { b: 1 } },
    { a: { c: 1 } },
    { a: { b: 1 }, b: 1 },
  ),
  entry('unevaluated cannot see cousins', {
    allOf: [{ properties: { a: true } }, { unevaluatedProperties: false }],
  }),
  entry('unevaluated inside allOf', {
    allOf: [{ unevaluatedProperties: { type: 'number' } }],
    unevaluatedProperties: false,
  }),
  entry(
    'shape',
    SHAPE,
    { kind: 'circle', radius: 1 },
    { kind: 'rect', w: 1, h: 2 },
    { kind: 'circle', radius: 0 },
    { kind: 'circle', radius: 1, w: 1 },
    { kind: 'rect', w: 1 },
    { kind: 'rect', w: 1, h: 2, radius: 3 },
  ),

  // unevaluatedItems
  entry('unevaluatedItems false', { unevaluatedItems: false }),
  entry('unevaluatedItems schema', { unevaluatedItems: { type: 'number' } }),
  entry('unevaluated after prefixItems', {
    prefixItems: [{ type: 'string' }],
    unevaluatedItems: false,
  }),
  entry('unevaluated after items', { items: { type: 'number' }, unevaluatedItems: false }),
  entry('unevaluated items through allOf', {
    allOf: [{ prefixItems: [true] }, { prefixItems: [true, true] }],
    unevaluatedItems: false,
  }),
  entry('unevaluated items through $ref', {
    $ref: '#/$defs/pair',
    unevaluatedItems: false,
    $defs: { pair: { prefixItems: [true, true] } },
  }),
  entry(
    'unevaluated items schema after prefix',
    { prefixItems: [{ type: 'string' }], unevaluatedItems: { type: 'number' } },
    ['a', 1, 2],
    ['a', 'b'],
  ),
  entry('unevaluated items cannot see cousins', {
    allOf: [{ prefixItems: [true] }, { unevaluatedItems: false }],
  }),

  // realistic shapes
  entry(
    'user',
    USER,
    { id: UUID, email: 'a@b.co' },
    {
      id: UUID,
      email: 'a@b.co',
      age: 30,
      tags: ['x', 'y'],
      address: { city: 'Oslo', zip: '12345' },
    },
    { id: UUID, email: 'a@b.co', age: -1 },
    { id: UUID, email: 'a@b.co', tags: ['x', 'x'] },
    { id: UUID, email: 'a@b.co', address: { zip: '12345' } },
    { id: UUID, email: 'a@b.co', address: { city: 'Oslo', zip: '1234' } },
    { id: 'nope', email: 'a@b.co' },
    { id: UUID, email: 'a@b.co', extra: true },
    { id: UUID },
  ),
  entry(
    'payment',
    PAYMENT,
    { kind: 'card', number: '4111' },
    { kind: 'bank', iban: 'DE00' },
    { kind: 'card' },
    { kind: 'bank', number: '4111' },
    { kind: 'bank', iban: 'de00' },
    { kind: 'cash' },
  ),
  entry('nullable string', { anyOf: [{ type: 'null' }, { type: 'string', minLength: 1 }] }),
  entry(
    'point',
    {
      type: 'array',
      prefixItems: [{ type: 'number' }, { type: 'number' }],
      items: false,
      minItems: 2,
    },
    [1, 2],
    [1],
    [1, 2, 3],
    [1, 'a'],
  ),
  entry(
    'string map',
    {
      type: 'object',
      propertyNames: { pattern: '^[a-z]+$' },
      additionalProperties: { type: 'string' },
      minProperties: 1,
    },
    { a: 'x' },
    { A: 'x' },
    { a: 1 },
  ),
  entry(
    'paged result',
    {
      type: 'object',
      properties: {
        items: { type: 'array', items: { $ref: '#/$defs/item' } },
        next: { type: ['string', 'null'] },
      },
      required: ['items', 'next'],
      $defs: {
        item: {
          type: 'object',
          properties: { id: { type: 'integer', minimum: 1 } },
          required: ['id'],
        },
      },
    },
    { items: [{ id: 1 }, { id: 2 }], next: null },
    { items: [{ id: 0 }], next: 'x' },
    { items: [], next: 1 },
    { items: [{}], next: null },
  ),

  // schemas on which Ajv is known to be wrong for some values, see KNOWN_DIFFERENCES
  entry(
    'ajv: contains with unevaluatedItems',
    { prefixItems: [{ const: 'tag' }], contains: { type: 'number' }, unevaluatedItems: false },
    ['tag', 1],
    ['tag', 1, 2],
    ['tag', 1, 'x'],
    ['tag', 'x', 1, 'y'],
    ['tag', 'x'],
    ['tag'],
  ),
  entry(
    'ajv: if alone with unevaluatedProperties',
    {
      if: { properties: { kind: { const: 'solo' } }, required: ['kind'] },
      unevaluatedProperties: false,
    },
    { kind: 'solo' },
    { kind: 'solo', more: 1 },
    { kind: 'duo' },
  ),
  entry(
    'ajv: failed branch with unevaluatedItems',
    {
      oneOf: [{ const: ['solo'] }, { prefixItems: [{ const: 'pair' }, true], minItems: 2 }],
      unevaluatedItems: { type: 'number' },
    },
    ['solo'],
    ['pair', 'x'],
    ['pair', 'x', 1],
    ['pair', 'x', 'y'],
    ['pair'],
  ),
  entry(
    'ajv: nested unevaluatedItems',
    {
      properties: {
        list: {
          if: { prefixItems: [{ const: 'open' }], minItems: 1 },
          [THEN]: { unevaluatedItems: true },
          unevaluatedItems: false,
        },
      },
    },
    { list: [] },
    { list: ['open'] },
    { list: ['open', 1, 2] },
    { list: ['closed'] },
    { list: ['closed', 1] },
  ),
  entry(
    'ajv: not around prefixItems and contains',
    { not: { prefixItems: [{ type: 'string' }], contains: { type: 'number' } } },
    ['a', 1],
    [1],
    ['a'],
  ),
]

const SCALARS: unknown[] = [
  null,
  true,
  false,
  0,
  1,
  2,
  3,
  4,
  5,
  6,
  7,
  10,
  12,
  100,
  -1,
  -2,
  -3,
  0.5,
  1.5,
  2.5,
  -0.5,
  0.25,
  0.1,
  0.2,
  0.3,
  0.7,
  9.99,
  1e15,
  Number.MAX_SAFE_INTEGER,
  '',
  'a',
  'b',
  'c',
  'ab',
  'abc',
  'aa',
  'aaa',
  'foo',
  'x',
  'A',
  'Ab',
  'É',
  '😀',
  'a😀',
  '😀😀😀',
  '12',
  '1',
  'true',
  'null',
]

const HAND_VALUES: unknown[] = [
  ...SCALARS,
  [],
  [1],
  ['a'],
  [null],
  [1, 2],
  [1, 2, 3],
  [1, 2, 3, 4],
  ['a', 'b'],
  ['a', 1],
  [1, 'a'],
  ['a', 'a'],
  ['a', 'b', 'c'],
  [1, 1],
  [1, 'a', null, true],
  [[]],
  [[], []],
  [[1], [2]],
  [{}],
  [{ a: 1 }, { a: 2 }],
  [0, false, '', null],
  {},
  { a: 1 },
  { a: 'x' },
  { a: null },
  { a: true },
  { b: 1 },
  { b: 'x' },
  { c: 1 },
  { x: 1 },
  { a: 1, b: 2 },
  { a: 1, b: 'x' },
  { a: 'x', b: 1 },
  { a: 'x', b: 'y' },
  { a: 1, c: 3 },
  { b: 2, c: 3 },
  { a: 1, b: 2, c: 3 },
  { a: 1, b: 2, c: 3, x: 4 },
  { ab: 1 },
  { ab: 'x' },
  { abc: 1, A: 2 },
  { a: {} },
  { a: [] },
  { a: [1, 2] },
  { a: { b: 1 } },
  { a: { a: { a: 1 } } },
]

const POOL_KEYS = ['a', 'b', 'c', 'x', 'ab']

function randomValue(prng: Prng, depth = 0): unknown {
  const roll = prng.next()
  if (depth >= 3 || roll < 0.45) return SCALARS[prng.int(0, SCALARS.length - 1)]
  if (roll < 0.72) return Array.from({ length: prng.int(0, 4) }, () => randomValue(prng, depth + 1))
  const out: Record<string, unknown> = {}
  for (const key of POOL_KEYS) if (prng.next() < 0.35) out[key] = randomValue(prng, depth + 1)
  return out
}

/** A copy of `value` with one small random change somewhere inside it. */
function mutate(prng: Prng, value: unknown): unknown {
  if (Array.isArray(value)) {
    const copy = [...value]
    const at = prng.int(0, copy.length)
    const roll = prng.next()
    if (copy.length === 0 || roll < 0.25) copy.splice(at, 0, randomValue(prng, 2))
    else if (roll < 0.5) copy.splice(Math.min(at, copy.length - 1), 1)
    else if (roll < 0.65) copy.push(copy[Math.min(at, copy.length - 1)])
    else copy[Math.min(at, copy.length - 1)] = mutate(prng, copy[Math.min(at, copy.length - 1)])
    return copy
  }
  if (typeof value === 'object' && value !== null) {
    const copy: Record<string, unknown> = { ...value }
    const keys = Object.keys(copy)
    const key = keys.length > 0 ? prng.pick(keys) : 'a'
    const roll = prng.next()
    if (keys.length === 0 || roll < 0.2) copy[prng.pick(POOL_KEYS)] = randomValue(prng, 2)
    else if (roll < 0.45) delete copy[key]
    else copy[key] = mutate(prng, copy[key])
    return copy
  }
  return randomValue(prng, 2)
}

function buildPool(): unknown[] {
  const prng = createPrng(1213)
  const values = [...HAND_VALUES, ...CORPUS.flatMap((e) => e.examples)]
  // Near misses of the examples. Not for the "ajv:" entries: they are in the
  // corpus for a few chosen values only.
  for (const { name, examples } of CORPUS) {
    if (name.startsWith('ajv:')) continue
    for (const example of examples) {
      for (let i = 0; i < 3; i++) values.push(mutate(prng, example))
    }
  }
  for (let i = 0; i < 400; i++) values.push(randomValue(prng))
  const seen = new Set<string>()
  return values.filter((value) => {
    const key = JSON.stringify(value)
    if (seen.has(key)) return false
    seen.add(key)
    return true
  })
}

/** Keywords whose value maps names to schemas, or to lists of names. */
const NAME_MAPS = [
  'properties',
  'patternProperties',
  'dependentSchemas',
  'dependentRequired',
  '$defs',
]

interface KnownDifference {
  /** Corpus entry name. */
  schema: string
  values: unknown[]
  /** The verdict of validateJsonSchema, which is the correct one. Ajv says the opposite. */
  ours: boolean
  why: string
}

const KNOWN_DIFFERENCES: KnownDifference[] = [
  {
    schema: 'multipleOf 0.1',
    values: [0.3, 0.7],
    ours: true,
    why: 'Ajv divides floats: 0.3 / 0.1 is 2.9999999999999996 and 0.7 / 0.1 is 6.999999999999999.',
  },
  {
    schema: 'multipleOf 0.01',
    values: [0.07, 19.99, 4.35],
    ours: true,
    why: 'Ajv divides floats: 0.07 / 0.01 is 7.000000000000001, and so on.',
  },
  {
    schema: 'multipleOf 1.5',
    values: [Number.MAX_SAFE_INTEGER],
    ours: false,
    why: '2^53 - 1 is not divisible by 3, but Ajv gets 6004799503160661 from its float division.',
  },
  {
    schema: 'ajv: contains with unevaluatedItems',
    values: [
      ['tag', 1, 'x'],
      ['tag', 'x', 1, 'y'],
    ],
    ours: false,
    why: 'In 2020-12 contains evaluates only the items that match it (core 10.3.1.3). Ajv takes every item as evaluated once contains is present.',
  },
  {
    schema: 'ajv: if alone with unevaluatedProperties',
    values: [{ kind: 'solo' }],
    ours: true,
    why: 'A passing if evaluates its properties even without then or else (core 10.2.2.1). Ajv drops an if that has neither.',
  },
  {
    schema: 'ajv: failed branch with unevaluatedItems',
    values: [['solo']],
    ours: false,
    why: 'A branch that fails produces no annotations (core 7.7.1.2), and the one that passes has no item keywords, so "solo" is unevaluated and is not a number. Ajv skips unevaluatedItems when the only branch with prefixItems did not pass.',
  },
  {
    schema: 'ajv: nested unevaluatedItems',
    values: [{ list: ['open', 1, 2] }],
    ours: true,
    why: 'The unevaluatedItems in then evaluates the rest of the array, and the outer one sees that through the in-place applicators (core 11.2). Ajv does not carry it out of then.',
  },
  {
    schema: 'ajv: nested unevaluatedItems',
    values: [{ list: ['closed'] }, { list: ['closed', 1] }],
    ours: false,
    why: 'The if fails, so then is not applied (core 10.2.2.2) and nothing is evaluated. Ajv counts the then branch anyway.',
  },
  {
    schema: 'ajv: not around prefixItems and contains',
    values: [[]],
    ours: true,
    why: 'An empty array fails contains, so the not passes. Inside not, the code Ajv generates skips contains when prefixItems had no item to check.',
  },
]

/** Corpus schemas that accept every value, or none, by construction. */
const ONE_SIDED = [
  // always valid
  'true',
  'empty',
  'not false',
  'only annotations',
  'items true',
  'uniqueItems false',
  'contains optional',
  'minContains alone',
  'properties empty',
  'required none',
  'dependentRequired nothing',
  'dependentSchemas true',
  'anyOf with true',
  'oneOf true and false',
  'if alone',
  'if false',
  'if true else false',
  'then and else alone',
  '$ref to true',
  'json value',
  'unevaluated after additionalProperties',
  // always invalid
  'false',
  'not empty',
  'allOf with false',
  'anyOf only false',
  'oneOf both true',
  'if true then false',
]

describe('validateJsonSchema: differential test against Ajv', () => {
  const pool = buildPool()
  const names = CORPUS.map((e) => e.name)
  const known = new Map<string, boolean>()
  for (const { schema, values, ours } of KNOWN_DIFFERENCES) {
    for (const value of values) known.set(`${schema}\n${JSON.stringify(value)}`, ours)
  }

  it('has a corpus of at least 150 distinct, uniquely named schemas', () => {
    expect(CORPUS.length).toBeGreaterThanOrEqual(150)
    expect(new Set(names).size).toBe(names.length)
    expect(new Set(CORPUS.map((e) => JSON.stringify(e.schema))).size).toBe(CORPUS.length)
    expect(pool.length).toBeGreaterThanOrEqual(300)
  })

  it('uses every supported keyword, at the top of a schema and nested in one', () => {
    const top = new Set<string>()
    const nested = new Set<string>()
    const walk = (node: unknown, depth: number): void => {
      if (Array.isArray(node)) {
        for (const item of node) walk(item, depth)
      } else if (typeof node === 'object' && node !== null) {
        const seen = depth === 0 ? top : nested
        for (const [key, child] of Object.entries(node)) {
          seen.add(key)
          // enum and const hold data, and the keys of these maps are names
          if (key === 'enum' || key === 'const') continue
          if (NAME_MAPS.includes(key)) for (const sub of Object.values(child)) walk(sub, depth + 1)
          else walk(child, depth + 1)
        }
      }
    }
    for (const { schema } of CORPUS) walk(schema, 0)
    const keywords = ALL_KEYWORDS.filter((k) => k !== '$defs')
    expect(keywords.filter((k) => !top.has(k))).toEqual([])
    expect(keywords.filter((k) => !nested.has(k))).toEqual([])
  })

  it('agrees with Ajv on every schema and value pair', { timeout: SLOW }, () => {
    const ajv = createAjv()
    const mismatches: string[] = []
    const unused = new Set(known.keys())
    const outcomes = new Map<string, Set<boolean>>()
    let pairs = 0
    const texts = pool.map((value) => JSON.stringify(value))
    const schemas = CORPUS.map((e) => JSON.stringify(e.schema))
    for (const { name, schema } of CORPUS) {
      const check = ajv.compile(schema)
      const seen = new Set<boolean>()
      outcomes.set(name, seen)
      for (const [index, value] of pool.entries()) {
        pairs++
        const text = texts[index]
        const ours = validateJsonSchema(schema, value)
        const theirs = check(value)
        seen.add(ours)
        const key = `${name}\n${text}`
        const expected = known.get(key)
        if (expected === undefined) {
          if (ours !== theirs) mismatches.push(`${name}: ${text} is ${ours} here, ${theirs} in Ajv`)
        } else {
          unused.delete(key)
          if (ours !== expected || theirs === expected) {
            mismatches.push(
              `${name}: ${text} is listed as a known difference, but is ${ours} here, ${theirs} in Ajv`,
            )
          }
        }
      }
    }
    expect(mismatches).toEqual([])
    // every listed difference names a real corpus schema and a real pool value
    expect([...unused]).toEqual([])
    expect(pairs).toBe(CORPUS.length * pool.length)
    // and nothing was written to along the way
    expect(pool.map((value) => JSON.stringify(value))).toEqual(texts)
    expect(CORPUS.map((e) => JSON.stringify(e.schema))).toEqual(schemas)

    // The comparison only means something if the pool reaches both verdicts.
    const oneSided = [...outcomes].filter(([, seen]) => seen.size < 2).map(([name]) => name)
    expect(oneSided.sort()).toEqual([...ONE_SIDED].sort())
  })
})
