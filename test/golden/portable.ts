/**
 * The validator-free part of the golden catalogue: TypeBox-shaped schemas, JSON Schema
 * documents and an OpenAPI document. Nothing here imports a validator, so the same cases
 * run in vitest (against `src/`) and, bundled by `scripts/runtime-smoke.sh`, under Node,
 * Bun, Deno and the edge VM (against the built package).
 *
 * The JSON Schema and OpenAPI inputs deliberately use plain keywords only: `type`,
 * `properties`, `required`, `items`, `enum`, `const`, `format`, numeric and length bounds,
 * `pattern`, `anyOf` and local `$ref`s without sibling keywords.
 */
import type { JSONSchema, OpenAPIObject } from '../../src/index'
import { type FeatureSchemas, SCENARIOS, featureCases } from './features'
import { type Api, type GoldenCase, type GoldenSuite, generateCases } from './harness'

// ── TypeBox ──────────────────────────────────────────────────────────────────

/** The slice of TypeBox's `Type` builder that the catalogue uses. */
export interface TypeBoxBuilder {
  String(options?: object): object
  Number(options?: object): object
  Integer(options?: object): object
  Boolean(): object
  Date(): object
  Null(): object
  Literal(value: string | number | boolean): object
  Array(items: object, options?: object): object
  Tuple(items: object[]): object
  Object(properties: Record<string, object>): object
  Record(key: object, value: object): object
  Union(members: object[]): object
  Optional(schema: object): object
  Unsafe(schema: object): object
}

// TypeBox marks its schemas with these two registered symbols.
const Kind = Symbol.for('TypeBox.Kind')
const OptionalKind = Symbol.for('TypeBox.Optional')

/**
 * Builds the plain objects that `@sinclair/typebox` would build, without importing it.
 * The golden test runs the TypeBox cases with this builder and with the real `Type`, and
 * holds both to the same golden file.
 */
export const typeboxShapes: TypeBoxBuilder = {
  String: (options) => ({ ...options, [Kind]: 'String', type: 'string' }),
  Number: (options) => ({ ...options, [Kind]: 'Number', type: 'number' }),
  Integer: (options) => ({ ...options, [Kind]: 'Integer', type: 'integer' }),
  Boolean: () => ({ [Kind]: 'Boolean', type: 'boolean' }),
  Date: () => ({ [Kind]: 'Date', type: 'Date' }),
  Null: () => ({ [Kind]: 'Null', type: 'null' }),
  Literal: (value) => ({ [Kind]: 'Literal', const: value, type: typeof value }),
  Array: (items, options) => ({ ...options, [Kind]: 'Array', type: 'array', items }),
  Tuple: (items) => ({
    [Kind]: 'Tuple',
    type: 'array',
    items,
    additionalItems: false,
    minItems: items.length,
    maxItems: items.length,
  }),
  Object: (properties) => {
    const required = Object.keys(properties).filter(
      (key) => !Object.getOwnPropertySymbols(properties[key] ?? {}).includes(OptionalKind),
    )
    return {
      [Kind]: 'Object',
      type: 'object',
      properties,
      ...(required.length > 0 ? { required } : {}),
    }
  },
  Record: (_key, value) => ({
    [Kind]: 'Record',
    type: 'object',
    patternProperties: { '^(.*)$': value },
  }),
  Union: (members) => ({ [Kind]: 'Union', anyOf: members }),
  Optional: (schema) => ({ ...schema, [OptionalKind]: 'Optional' }),
  Unsafe: (schema) => ({ ...schema, [Kind]: 'Unsafe' }),
}

/** Patterns that exercise every construct of the regex-to-string generator. */
export const PATTERNS = {
  sku: '^[A-Z]{3}-\\d{4}$',
  hex: '^[a-f0-9]{8}$',
  alternation: '^(cat|dog|bird)s?$',
  quantifiers: '^a+b*c?d{2}e{1,3}f{2,}$',
  escapes: '^\\w{4}\\s\\d{2}\\.\\d{2}$',
  negatedClass: '^[^aeiou\\d]{6}$',
  wildcard: '^v.\\..\\..$',
  nestedGroups: '^(?:(ab|cd){2}-)?[x-z]+$',
  slashes: '^\\d{2}/\\d{2}/\\d{4}$',
  phone: '^\\+1-\\d{3}-\\d{3}-\\d{4}$',
} as const

/**
 * Every string format the built-in generator knows. `date-time` is the JSON Schema
 * spelling of `datetime`; both are listed because not every introspector maps one to the
 * other.
 */
const FORMATS = [
  'uuid',
  'email',
  'url',
  'uri',
  'datetime',
  'date-time',
  'date',
  'time',
  'ip',
  'ipv4',
  'ipv6',
  'cuid',
  'cuid2',
  'nanoid',
  'base64',
  'emoji',
] as const

const formatKey = (format: string): string =>
  format.replace(/-(\w)/g, (_match, letter: string) => letter.toUpperCase())

export function mapValues<T, U>(input: Record<string, T>, map: (value: T) => U): Record<string, U> {
  const out: Record<string, U> = {}
  for (const key of Object.keys(input)) out[key] = map(input[key] as T)
  return out
}

/** TypeBox cases, written against a builder so they run with or without TypeBox itself. */
export function typeboxCases(api: Api, T: TypeBoxBuilder): GoldenCase[] {
  const uuid = () => T.String({ format: 'uuid' })
  const literals = (...values: string[]) => T.Union(values.map((value) => T.Literal(value)))

  const schemas: Record<string, object> = {
    'root/string': T.String(),
    'root/number': T.Number(),
    'root/integer': T.Integer(),
    'root/boolean': T.Boolean(),
    'root/date': T.Date(),
    'root/null': T.Null(),
    'root/literal': T.Literal('hello'),
    'root/optional-string': T.Optional(T.String()),
    'root/array': T.Array(T.Integer({ minimum: 0, maximum: 9 }), { minItems: 2, maxItems: 5 }),
    'root/tuple': T.Tuple([T.String({ minLength: 1, maxLength: 3 }), T.Integer(), T.Boolean()]),
    'root/union': T.Union([T.String(), T.Number(), T.Boolean()]),
    'string/lengths': T.Object({
      plain: T.String(),
      bounded: T.String({ minLength: 3, maxLength: 9 }),
      exact: T.String({ minLength: 5, maxLength: 5 }),
      minOnly: T.String({ minLength: 20 }),
      maxOnly: T.String({ maxLength: 8 }),
      empty: T.String({ minLength: 0, maxLength: 0 }),
    }),
    'string/formats': T.Object(
      Object.fromEntries(FORMATS.map((format) => [formatKey(format), T.String({ format })])),
    ),
    'string/unknown-format': T.String({ format: 'hostname' }),
    'string/patterns': T.Object(mapValues(PATTERNS, (pattern) => T.String({ pattern }))),
    'number/bounds': T.Object({
      plain: T.Number(),
      inclusive: T.Number({ minimum: 1.5, maximum: 2.5 }),
      exclusive: T.Number({ exclusiveMinimum: 0, exclusiveMaximum: 1 }),
      exclusiveDecimal: T.Number({ exclusiveMinimum: 0.1, exclusiveMaximum: 0.3 }),
      halfOpen: T.Number({ minimum: -1, exclusiveMaximum: 1 }),
      minOnly: T.Number({ minimum: 100 }),
      exclusiveMinOnly: T.Number({ exclusiveMinimum: 0 }),
      maxOnly: T.Number({ maximum: 50 }),
      negative: T.Number({ minimum: -10.5, maximum: -0.25 }),
      tiny: T.Number({ minimum: 1e-7, maximum: 2e-7 }),
      huge: T.Number({ minimum: -1e15, maximum: 1e15 }),
      single: T.Number({ minimum: 3.14, maximum: 3.14 }),
    }),
    'integer/bounds': T.Object({
      plain: T.Integer(),
      inclusive: T.Integer({ minimum: 10, maximum: 20 }),
      exclusive: T.Integer({ exclusiveMinimum: 10, exclusiveMaximum: 20 }),
      fractionalBounds: T.Integer({ minimum: 1.5, maximum: 9.5 }),
      minOnly: T.Integer({ minimum: 100 }),
      maxOnly: T.Integer({ maximum: 50 }),
      negative: T.Integer({ minimum: -50, maximum: -10 }),
      aroundZero: T.Integer({ minimum: -5, maximum: 5 }),
      single: T.Integer({ minimum: 7, maximum: 7 }),
      int32: T.Integer({ minimum: -2147483648, maximum: 2147483647 }),
      safe: T.Integer({ minimum: -9007199254740991, maximum: 9007199254740991 }),
    }),
    'array/lengths': T.Object({
      plain: T.Array(T.String()),
      bounded: T.Array(T.Integer({ minimum: 0, maximum: 100 }), { minItems: 2, maxItems: 4 }),
      exact: T.Array(T.Boolean(), { minItems: 3, maxItems: 3 }),
      minOnly: T.Array(T.Number({ minimum: 0, maximum: 1 }), { minItems: 5 }),
      maxOnly: T.Array(T.String({ maxLength: 6 }), { maxItems: 2 }),
      empty: T.Array(T.String(), { minItems: 0, maxItems: 0 }),
    }),
    'array/nested': T.Object({
      matrix: T.Array(
        T.Array(T.Integer({ minimum: 0, maximum: 9 }), { minItems: 2, maxItems: 3 }),
        { minItems: 2, maxItems: 2 },
      ),
      objects: T.Array(
        T.Object({
          id: T.Integer({ minimum: 1, maximum: 999 }),
          label: T.String({ minLength: 1, maxLength: 6 }),
        }),
        { minItems: 2, maxItems: 3 },
      ),
    }),
    'array/unique-items': T.Object({
      digits: T.Array(T.Integer({ minimum: 0, maximum: 9 }), {
        minItems: 4,
        maxItems: 6,
        uniqueItems: true,
      }),
      letters: T.Array(T.String({ minLength: 1, maxLength: 1 }), {
        minItems: 5,
        maxItems: 5,
        uniqueItems: true,
      }),
      objects: T.Array(
        T.Object({ on: T.Boolean(), level: T.Integer({ minimum: 0, maximum: 2 }) }),
        { minItems: 3, maxItems: 4, uniqueItems: true },
      ),
    }),
    tuple: T.Object({
      pair: T.Tuple([T.String({ maxLength: 6 }), T.Number({ minimum: 0, maximum: 1 })]),
      triple: T.Tuple([T.Integer({ minimum: 1, maximum: 6 }), T.Boolean(), T.Literal('x')]),
      nested: T.Tuple([
        T.Tuple([T.Integer({ minimum: 0, maximum: 9 }), T.Integer({ minimum: 0, maximum: 9 })]),
        T.Object({ ok: T.Boolean() }),
      ]),
    }),
    record: T.Object({
      numbers: T.Record(T.String(), T.Number({ minimum: 0, maximum: 10 })),
      objects: T.Record(T.String(), T.Object({ count: T.Integer({ minimum: 0, maximum: 99 }) })),
      arrays: T.Record(T.String(), T.Array(T.Boolean(), { minItems: 1, maxItems: 2 })),
    }),
    union: T.Object({
      primitives: T.Union([T.String(), T.Number(), T.Boolean()]),
      nullable: T.Union([T.String({ maxLength: 6 }), T.Null()]),
      literals: literals('red', 'green', 'blue'),
      objects: T.Union([
        T.Object({ kind: T.Literal('circle'), radius: T.Number({ minimum: 0, maximum: 10 }) }),
        T.Object({ kind: T.Literal('square'), side: T.Integer({ minimum: 1, maximum: 10 }) }),
      ]),
    }),
    'enum-and-literal': T.Object({
      stringEnum: T.Unsafe({ type: 'string', enum: ['north', 'east', 'south', 'west'] }),
      numberEnum: T.Unsafe({ type: 'integer', enum: [1, 2, 3, 5, 8] }),
      string: T.Literal('hello'),
      number: T.Literal(42),
      boolean: T.Literal(true),
      nothing: T.Null(),
    }),
    modifiers: T.Object({
      optional: T.Optional(T.String({ maxLength: 6 })),
      optionalObject: T.Optional(T.Object({ count: T.Integer({ minimum: 0, maximum: 9 }) })),
      nullable: T.Union([T.Integer({ minimum: 0, maximum: 9 }), T.Null()]),
      defaulted: T.String({ default: 'fallback', maxLength: 6 }),
    }),
    // JavaScript lists array-index keys ("2", "10") first, in numeric order, and every
    // other key in insertion order; a fixture has the key order of its schema.
    'object/integer-like-keys': T.Object({
      b: T.Boolean(),
      '10': T.Boolean(),
      a: T.Boolean(),
      '2': T.Boolean(),
      '4294967295': T.Boolean(),
      '-1': T.Boolean(),
      '01': T.Boolean(),
    }),
  }

  const features: FeatureSchemas = {
    kitchenSink: T.Object({
      id: uuid(),
      email: T.String({ format: 'email' }),
      age: T.Integer({ minimum: 18, maximum: 99 }),
      score: T.Number({ minimum: 0, maximum: 100 }),
      active: T.Boolean(),
      status: literals('active', 'invited', 'suspended'),
      profile: T.Object({
        displayName: T.String({ minLength: 3, maxLength: 16 }),
        bio: T.Optional(T.String({ maxLength: 40 })),
        website: T.Union([T.String({ format: 'uri' }), T.Null()]),
        address: T.Object({
          city: T.String({ minLength: 2, maxLength: 12 }),
          zip: T.String({ pattern: '^\\d{5}$' }),
          geo: T.Tuple([
            T.Number({ minimum: -90, maximum: 90 }),
            T.Number({ minimum: -180, maximum: 180 }),
          ]),
        }),
      }),
      tags: T.Array(T.String({ minLength: 2, maxLength: 8 }), { minItems: 1, maxItems: 4 }),
      ratings: T.Array(T.Integer({ minimum: 0, maximum: 100 }), { minItems: 2, maxItems: 5 }),
      settings: T.Record(T.String(), T.Boolean()),
      contact: T.Union([
        T.Object({ kind: T.Literal('email'), address: T.String({ format: 'email' }) }),
        T.Object({ kind: T.Literal('phone'), number: T.String({ pattern: PATTERNS.phone }) }),
      ]),
      createdAt: T.Date(),
      nickname: T.Optional(T.String({ minLength: 2, maxLength: 10 })),
    }),
    user: T.Object({
      id: uuid(),
      email: T.String({ format: 'email' }),
      name: T.String({ minLength: 2, maxLength: 12 }),
      age: T.Integer({ minimum: 18, maximum: 99 }),
      active: T.Boolean(),
      role: literals('admin', 'editor', 'viewer'),
    }),
    post: T.Object({
      id: uuid(),
      authorId: uuid(),
      title: T.String({ minLength: 5, maxLength: 20 }),
      views: T.Integer({ minimum: 0, maximum: 100000 }),
      rating: T.Number({ minimum: 0, maximum: 5 }),
    }),
    comment: T.Object({
      id: uuid(),
      postId: uuid(),
      authorId: uuid(),
      body: T.String({ minLength: 1, maxLength: 30 }),
    }),
    ticket: T.Object({
      code: T.Integer({ minimum: 1, maximum: 6 }),
      owner: T.Object({ tag: literals('a', 'b', 'c', 'd', 'e') }),
      note: T.String({ maxLength: 10 }),
    }),
  }

  const key = () => T.String({ minLength: 3, maxLength: 3 })

  // Relation maps in which the order of the relations shows in the output. A relation
  // that reads a column another one fills runs after it, whatever the keys are called;
  // relations that do not depend on each other run in the order of their keys by UTF-16
  // code unit, which shows when both add a key that generation left out. The keys of each
  // map sort differently by code unit than in some locale, so these cases only stay
  // stable if the order never follows the locale of the machine.
  const relationOrder: GoldenCase[] = [
    {
      // "people.chief" reads the column that "people.deputy" fills, so it runs second
      // although its key sorts first.
      id: 'relational/order/czech-digraph',
      run: (seed) =>
        api.generateRelational(
          { people: T.Object({ id: key(), chief: key(), deputy: key() }) },
          {
            seed,
            counts: { people: 3 },
            relations: { 'people.chief': 'people.deputy', 'people.deputy': 'people.id' },
          },
        ),
    },
    {
      // "I" sorts before "e" by code unit; English collation puts "orderedById" first.
      id: 'relational/order/letter-case',
      run: (seed) =>
        api.generateRelational(
          { items: T.Object({ id: key(), orderId: key(), orderedById: key() }) },
          {
            seed,
            counts: { items: 3 },
            relations: { 'items.orderedById': 'items.orderId', 'items.orderId': 'items.id' },
          },
        ),
    },
    {
      // "." sorts before "_" by code unit; English collation puts "order_items" first.
      id: 'relational/order/underscore-and-dot',
      run: (seed) =>
        api.generateRelational(
          {
            order: T.Object({ id: key(), parentId: key() }),
            order_items: T.Object({ id: key(), orderRef: key() }),
          },
          {
            seed,
            counts: { order: 3, order_items: 3 },
            relations: {
              'order_items.orderRef': 'order.parentId',
              'order.parentId': 'order.id',
            },
          },
        ),
    },
    {
      // Under `empty-state` both optional foreign keys are left out, then added by the
      // relations: the property order of each row is the order of the relations.
      id: 'relational/order/added-keys',
      run: (seed) =>
        api.generateRelational(
          {
            orders: T.Object({ id: key() }),
            items: T.Object({
              id: key(),
              orderedById: T.Optional(key()),
              orderId: T.Optional(key()),
            }),
          },
          {
            seed,
            scenario: 'empty-state',
            counts: { orders: 2, items: 2 },
            relations: { 'items.orderedById': 'orders.id', 'items.orderId': 'orders.id' },
          },
        ),
    },
    {
      // The same with a pair that only a non-English locale reorders: Czech and Slovak
      // collation sort "ch" after "h", so "people.chief" would move behind "people.deputy".
      id: 'relational/order/czech-added-keys',
      run: (seed) =>
        api.generateRelational(
          {
            teams: T.Object({ id: key() }),
            people: T.Object({
              id: key(),
              deputy: T.Optional(key()),
              chief: T.Optional(key()),
            }),
          },
          {
            seed,
            scenario: 'empty-state',
            counts: { teams: 2, people: 2 },
            relations: { 'people.deputy': 'teams.id', 'people.chief': 'teams.id' },
          },
        ),
    },
  ]

  return [
    ...generateCases(api, { ...schemas, 'nested/kitchen-sink': features.kitchenSink }),
    ...featureCases(api, features),
    ...relationOrder,
  ]
}

// ── JSON Schema ──────────────────────────────────────────────────────────────

const ADDRESS: JSONSchema = {
  type: 'object',
  properties: {
    city: { type: 'string', minLength: 2, maxLength: 12 },
    zip: { type: 'string', pattern: '^\\d{5}$' },
    geo: {
      type: 'array',
      items: { type: 'number', minimum: -180, maximum: 180 },
      minItems: 2,
      maxItems: 2,
    },
  },
  required: ['city', 'zip', 'geo'],
}

const JSON_SCHEMAS: Record<string, JSONSchema> = {
  'root/string': { type: 'string' },
  'root/number': { type: 'number' },
  'root/integer': { type: 'integer' },
  'root/boolean': { type: 'boolean' },
  'root/null': { type: 'null' },
  'root/const': { const: 'hello' },
  'root/enum': { enum: ['north', 'east', 'south', 'west'] },
  'root/array': {
    type: 'array',
    items: { type: 'integer', minimum: 0, maximum: 9 },
    minItems: 2,
    maxItems: 5,
  },
  'root/any-of': { anyOf: [{ type: 'string' }, { type: 'number' }, { type: 'boolean' }] },
  'string/lengths': {
    type: 'object',
    properties: {
      plain: { type: 'string' },
      bounded: { type: 'string', minLength: 3, maxLength: 9 },
      exact: { type: 'string', minLength: 5, maxLength: 5 },
      minOnly: { type: 'string', minLength: 20 },
      maxOnly: { type: 'string', maxLength: 8 },
      empty: { type: 'string', minLength: 0, maxLength: 0 },
    },
    required: ['plain', 'bounded', 'exact', 'minOnly', 'maxOnly', 'empty'],
  },
  'string/formats': {
    type: 'object',
    properties: Object.fromEntries(
      FORMATS.map((format) => [formatKey(format), { type: 'string', format }]),
    ),
    required: FORMATS.map(formatKey),
  },
  'string/unknown-format': { type: 'string', format: 'hostname' },
  'string/patterns': {
    type: 'object',
    properties: mapValues(PATTERNS, (pattern): JSONSchema => ({ type: 'string', pattern })),
    required: Object.keys(PATTERNS),
  },
  'number/bounds': {
    type: 'object',
    properties: {
      plain: { type: 'number' },
      inclusive: { type: 'number', minimum: 1.5, maximum: 2.5 },
      exclusive: { type: 'number', exclusiveMinimum: 0, exclusiveMaximum: 1 },
      exclusiveDecimal: { type: 'number', exclusiveMinimum: 0.1, exclusiveMaximum: 0.3 },
      halfOpen: { type: 'number', minimum: -1, exclusiveMaximum: 1 },
      minOnly: { type: 'number', minimum: 100 },
      exclusiveMinOnly: { type: 'number', exclusiveMinimum: 0 },
      maxOnly: { type: 'number', maximum: 50 },
      negative: { type: 'number', minimum: -10.5, maximum: -0.25 },
      tiny: { type: 'number', minimum: 1e-7, maximum: 2e-7 },
      huge: { type: 'number', minimum: -1e15, maximum: 1e15 },
      single: { type: 'number', minimum: 3.14, maximum: 3.14 },
    },
    required: [
      'plain',
      'inclusive',
      'exclusive',
      'exclusiveDecimal',
      'halfOpen',
      'minOnly',
      'exclusiveMinOnly',
      'maxOnly',
      'negative',
      'tiny',
      'huge',
      'single',
    ],
  },
  'integer/bounds': {
    type: 'object',
    properties: {
      plain: { type: 'integer' },
      inclusive: { type: 'integer', minimum: 10, maximum: 20 },
      exclusive: { type: 'integer', exclusiveMinimum: 10, exclusiveMaximum: 20 },
      fractionalBounds: { type: 'integer', minimum: 1.5, maximum: 9.5 },
      minOnly: { type: 'integer', minimum: 100 },
      maxOnly: { type: 'integer', maximum: 50 },
      negative: { type: 'integer', minimum: -50, maximum: -10 },
      aroundZero: { type: 'integer', minimum: -5, maximum: 5 },
      single: { type: 'integer', minimum: 7, maximum: 7 },
      int32: { type: 'integer', minimum: -2147483648, maximum: 2147483647 },
      safe: { type: 'integer', minimum: -9007199254740991, maximum: 9007199254740991 },
    },
    required: [
      'plain',
      'inclusive',
      'exclusive',
      'fractionalBounds',
      'minOnly',
      'maxOnly',
      'negative',
      'aroundZero',
      'single',
      'int32',
      'safe',
    ],
  },
  'array/lengths': {
    type: 'object',
    properties: {
      plain: { type: 'array', items: { type: 'string' } },
      bounded: {
        type: 'array',
        items: { type: 'integer', minimum: 0, maximum: 100 },
        minItems: 2,
        maxItems: 4,
      },
      exact: { type: 'array', items: { type: 'boolean' }, minItems: 3, maxItems: 3 },
      minOnly: {
        type: 'array',
        items: { type: 'number', minimum: 0, maximum: 1 },
        minItems: 5,
      },
      maxOnly: { type: 'array', items: { type: 'string', maxLength: 6 }, maxItems: 2 },
      empty: { type: 'array', items: { type: 'string' }, minItems: 0, maxItems: 0 },
    },
    required: ['plain', 'bounded', 'exact', 'minOnly', 'maxOnly', 'empty'],
  },
  'array/nested': {
    type: 'object',
    properties: {
      matrix: {
        type: 'array',
        items: {
          type: 'array',
          items: { type: 'integer', minimum: 0, maximum: 9 },
          minItems: 2,
          maxItems: 3,
        },
        minItems: 2,
        maxItems: 2,
      },
      objects: {
        type: 'array',
        items: {
          type: 'object',
          properties: {
            id: { type: 'integer', minimum: 1, maximum: 999 },
            label: { type: 'string', minLength: 1, maxLength: 6 },
          },
          required: ['id', 'label'],
        },
        minItems: 2,
        maxItems: 3,
      },
    },
    required: ['matrix', 'objects'],
  },
  'object/required-and-optional': {
    type: 'object',
    properties: {
      required: { type: 'string', maxLength: 6 },
      optional: { type: 'string', maxLength: 6 },
      optionalObject: {
        type: 'object',
        properties: { count: { type: 'integer', minimum: 0, maximum: 9 } },
        required: ['count'],
      },
    },
    required: ['required'],
  },
  'any-of': {
    type: 'object',
    properties: {
      primitives: { anyOf: [{ type: 'string' }, { type: 'number' }, { type: 'boolean' }] },
      nullable: { anyOf: [{ type: 'string', maxLength: 6 }, { type: 'null' }] },
      constants: { anyOf: [{ const: 'red' }, { const: 'green' }, { const: 'blue' }] },
      objects: {
        anyOf: [
          {
            type: 'object',
            properties: {
              kind: { const: 'circle' },
              radius: { type: 'number', minimum: 0, maximum: 10 },
            },
            required: ['kind', 'radius'],
          },
          {
            type: 'object',
            properties: {
              kind: { const: 'square' },
              side: { type: 'integer', minimum: 1, maximum: 10 },
            },
            required: ['kind', 'side'],
          },
        ],
      },
    },
    required: ['primitives', 'nullable', 'constants', 'objects'],
  },
  'enum-and-const': {
    type: 'object',
    properties: {
      stringEnum: { type: 'string', enum: ['north', 'east', 'south', 'west'] },
      numberEnum: { type: 'integer', enum: [1, 2, 3, 5, 8] },
      mixedEnum: { enum: ['one', 2, true] },
      string: { const: 'hello' },
      number: { const: 42 },
      boolean: { const: true },
      nothing: { type: 'null' },
    },
    required: ['stringEnum', 'numberEnum', 'mixedEnum', 'string', 'number', 'boolean', 'nothing'],
  },
  'ref/defs': {
    type: 'object',
    properties: {
      billing: { $ref: '#/$defs/address' },
      shipping: { $ref: '#/$defs/address' },
      customer: { $ref: '#/$defs/customer' },
      lines: { type: 'array', items: { $ref: '#/$defs/line' }, minItems: 1, maxItems: 3 },
      payment: { anyOf: [{ $ref: '#/$defs/card' }, { $ref: '#/$defs/transfer' }] },
    },
    required: ['billing', 'shipping', 'customer', 'lines', 'payment'],
    $defs: {
      address: ADDRESS,
      customer: {
        type: 'object',
        properties: {
          id: { type: 'string', format: 'uuid' },
          home: { $ref: '#/$defs/address' },
        },
        required: ['id', 'home'],
      },
      line: {
        type: 'object',
        properties: {
          sku: { type: 'string', pattern: PATTERNS.sku },
          quantity: { type: 'integer', minimum: 1, maximum: 10 },
          price: { type: 'number', exclusiveMinimum: 0, maximum: 500 },
        },
        required: ['sku', 'quantity', 'price'],
      },
      card: {
        type: 'object',
        properties: { method: { const: 'card' }, last4: { type: 'string', pattern: '^\\d{4}$' } },
        required: ['method', 'last4'],
      },
      transfer: {
        type: 'object',
        properties: {
          method: { const: 'transfer' },
          iban: { type: 'string', pattern: '^[A-Z]{2}\\d{10}$' },
        },
        required: ['method', 'iban'],
      },
    },
  },
}

const JSON_KITCHEN_SINK: JSONSchema = {
  type: 'object',
  properties: {
    id: { type: 'string', format: 'uuid' },
    email: { type: 'string', format: 'email' },
    age: { type: 'integer', minimum: 18, maximum: 99 },
    score: { type: 'number', minimum: 0, maximum: 100 },
    active: { type: 'boolean' },
    status: { type: 'string', enum: ['active', 'invited', 'suspended'] },
    profile: {
      type: 'object',
      properties: {
        displayName: { type: 'string', minLength: 3, maxLength: 16 },
        bio: { type: 'string', maxLength: 40 },
        website: { anyOf: [{ type: 'string', format: 'uri' }, { type: 'null' }] },
        address: { $ref: '#/$defs/address' },
      },
      required: ['displayName', 'website', 'address'],
    },
    tags: {
      type: 'array',
      items: { type: 'string', minLength: 2, maxLength: 8 },
      minItems: 1,
      maxItems: 4,
    },
    ratings: {
      type: 'array',
      items: { type: 'integer', minimum: 0, maximum: 100 },
      minItems: 2,
      maxItems: 5,
    },
    contact: {
      anyOf: [
        {
          type: 'object',
          properties: { kind: { const: 'email' }, address: { type: 'string', format: 'email' } },
          required: ['kind', 'address'],
        },
        {
          type: 'object',
          properties: {
            kind: { const: 'phone' },
            number: { type: 'string', pattern: PATTERNS.phone },
          },
          required: ['kind', 'number'],
        },
      ],
    },
    nickname: { type: 'string', minLength: 2, maxLength: 10 },
  },
  required: [
    'id',
    'email',
    'age',
    'score',
    'active',
    'status',
    'profile',
    'tags',
    'ratings',
    'contact',
  ],
  $defs: { address: ADDRESS },
}

/** `generateFromJsonSchema` cases. */
export function jsonSchemaCases(api: Api): GoldenCase[] {
  return [
    ...Object.entries(JSON_SCHEMAS).map(
      ([id, schema]): GoldenCase => ({
        id,
        run: (seed) => api.generateFromJsonSchema(schema, { seed }),
      }),
    ),
    {
      id: 'nested/kitchen-sink',
      run: (seed) => api.generateFromJsonSchema(JSON_KITCHEN_SINK, { seed }),
    },
    ...SCENARIOS.map(
      (scenario): GoldenCase => ({
        id: `scenario/${scenario}`,
        run: (seed) => api.generateFromJsonSchema(JSON_KITCHEN_SINK, { seed, scenario }),
      }),
    ),
    {
      id: 'custom/field-generators',
      run: (seed) =>
        api.generateFromJsonSchema(JSON_KITCHEN_SINK, {
          seed,
          generators: {
            active: ({ prng }) => prng.bool(),
            status: ({ prng }) => prng.pick(['invited', 'suspended']),
            'tags.*': ({ prng }) => `tag-${prng.int(100, 999)}`,
            'profile.displayName': ({ prng }) => `user-${prng.string(6)}`,
            'profile.address.geo': ({ prng }) => [prng.next() * 180 - 90, prng.next() * 360 - 180],
            age: () => 'not a number',
          },
        }),
    },
  ]
}

// ── OpenAPI ──────────────────────────────────────────────────────────────────

const OPENAPI: OpenAPIObject = {
  openapi: '3.1.0',
  info: { title: 'Golden fixtures', version: '1.0.0' },
  components: {
    schemas: {
      Role: { type: 'string', enum: ['admin', 'editor', 'viewer'] },
      Address: ADDRESS,
      User: {
        type: 'object',
        properties: {
          id: { type: 'integer', minimum: 1, maximum: 100000 },
          email: { type: 'string', format: 'email' },
          name: { type: 'string', minLength: 2, maxLength: 12 },
          role: { $ref: '#/components/schemas/Role' },
          address: { $ref: '#/components/schemas/Address' },
          nickname: { type: 'string', minLength: 2, maxLength: 10 },
        },
        required: ['id', 'email', 'name', 'role', 'address'],
      },
      LineItem: {
        type: 'object',
        properties: {
          sku: { type: 'string', pattern: PATTERNS.sku },
          quantity: { type: 'integer', minimum: 1, maximum: 10 },
          price: { type: 'number', exclusiveMinimum: 0, maximum: 500 },
        },
        required: ['sku', 'quantity', 'price'],
      },
      Card: {
        type: 'object',
        properties: { method: { const: 'card' }, last4: { type: 'string', pattern: '^\\d{4}$' } },
        required: ['method', 'last4'],
      },
      Transfer: {
        type: 'object',
        properties: {
          method: { const: 'transfer' },
          iban: { type: 'string', pattern: '^[A-Z]{2}\\d{10}$' },
        },
        required: ['method', 'iban'],
      },
      Order: {
        type: 'object',
        properties: {
          id: { type: 'string', format: 'uuid' },
          customer: { $ref: '#/components/schemas/User' },
          items: {
            type: 'array',
            items: { $ref: '#/components/schemas/LineItem' },
            minItems: 1,
            maxItems: 3,
          },
          payment: {
            anyOf: [
              { $ref: '#/components/schemas/Card' },
              { $ref: '#/components/schemas/Transfer' },
            ],
          },
          status: { type: 'string', enum: ['pending', 'paid', 'shipped'] },
          note: { type: 'string', maxLength: 20 },
        },
        required: ['id', 'customer', 'items', 'payment', 'status'],
      },
    },
  },
}

/** `generateFromOpenApi` cases. */
export function openApiCases(api: Api): GoldenCase[] {
  const component = (name: string): GoldenCase => ({
    id: `component/${name}`,
    run: (seed) => api.generateFromOpenApi(OPENAPI, name, { seed }),
  })

  return [
    component('Role'),
    component('Address'),
    component('User'),
    component('LineItem'),
    component('Order'),
    ...(['empty-state', 'boundary-min', 'boundary-max', 'missing-subtree'] as const).map(
      (scenario): GoldenCase => ({
        id: `scenario/${scenario}`,
        run: (seed) => api.generateFromOpenApi(OPENAPI, 'Order', { seed, scenario }),
      }),
    ),
    {
      id: 'custom/field-generators',
      run: (seed) =>
        api.generateFromOpenApi(OPENAPI, 'Order', {
          seed,
          generators: {
            status: ({ prng }) => prng.pick(['paid', 'shipped']),
            'customer.name': ({ prng }) => `user-${prng.string(6)}`,
            'items.*.quantity': ({ prng }) => prng.int(1, 3),
          },
        }),
    },
  ]
}

// ── Suites ───────────────────────────────────────────────────────────────────

/** Names of the suites that need no validator; the runtime smoke test bundles exactly these. */
export const PORTABLE_SUITES = ['typebox', 'json-schema', 'openapi'] as const

/** The validator-free suites, with the TypeBox cases built from plain objects. */
export function portableSuites(api: Api): GoldenSuite[] {
  return [
    { name: 'typebox', cases: typeboxCases(api, typeboxShapes) },
    { name: 'json-schema', cases: jsonSchemaCases(api) },
    { name: 'openapi', cases: openApiCases(api) },
  ]
}
