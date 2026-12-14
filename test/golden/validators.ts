/**
 * The part of the golden catalogue that needs the validators themselves: Zod, Valibot and
 * ArkType schemas. Each suite covers what fixture-gen generates for that validator;
 * constructs that resolve to no generator (see `src/introspect/`) are left out, because
 * a golden file of placeholders would prove nothing.
 */
import { type } from 'arktype'
import * as v from 'valibot'
import { z } from 'zod'
import { type FeatureSchemas, featureCases } from './features'
import { type Api, type GoldenCase, type GoldenSuite, generateCases } from './harness'
import { PATTERNS, mapValues } from './portable'

// ── Zod ──────────────────────────────────────────────────────────────────────

function zodCases(api: Api): GoldenCase[] {
  const digit = () => z.number().int().min(0).max(9)

  const schemas: Record<string, object> = {
    'root/string': z.string(),
    'root/number': z.number(),
    'root/integer': z.number().int(),
    'root/boolean': z.boolean(),
    'root/date': z.date(),
    'root/null': z.null(),
    'root/undefined': z.undefined(),
    'root/any': z.any(),
    'root/literal': z.literal('hello'),
    'root/enum': z.enum(['north', 'east', 'south', 'west']),
    'root/optional-string': z.string().optional(),
    'root/nullable-string': z.string().nullable(),
    'root/array': z.array(digit()).min(2).max(5),
    'root/set': z.set(digit()),
    'root/tuple': z.tuple([z.string().min(1).max(3), z.number().int(), z.boolean()]),
    'root/record': z.record(z.string(), digit()),
    'root/union': z.union([z.string(), z.number(), z.boolean()]),
    'string/lengths': z.object({
      plain: z.string(),
      bounded: z.string().min(3).max(9),
      exact: z.string().min(5).max(5),
      minOnly: z.string().min(20),
      maxOnly: z.string().max(8),
      empty: z.string().min(0).max(0),
    }),
    'string/formats': z.object({
      uuid: z.string().uuid(),
      email: z.string().email(),
      url: z.string().url(),
      datetime: z.string().datetime(),
      date: z.string().date(),
      time: z.string().time(),
      ipv4: z.string().ipv4(),
      ipv6: z.string().ipv6(),
      cuid: z.string().cuid(),
      cuid2: z.string().cuid2(),
      nanoid: z.string().nanoid(),
      base64: z.string().base64(),
      emoji: z.string().emoji(),
    }),
    'string/patterns': z.object(
      mapValues(PATTERNS, (pattern) => z.string().regex(new RegExp(pattern))),
    ),
    'number/bounds': z.object({
      plain: z.number(),
      inclusive: z.number().min(1.5).max(2.5),
      exclusive: z.number().gt(0).lt(1),
      exclusiveDecimal: z.number().gt(0.1).lt(0.3),
      halfOpen: z.number().gte(-1).lt(1),
      minOnly: z.number().min(100),
      exclusiveMinOnly: z.number().positive(),
      maxOnly: z.number().max(50),
      negative: z.number().min(-10.5).max(-0.25),
      tiny: z.number().min(1e-7).max(2e-7),
      huge: z.number().min(-1e15).max(1e15),
      single: z.number().min(3.14).max(3.14),
    }),
    'integer/bounds': z.object({
      plain: z.number().int(),
      inclusive: z.number().int().min(10).max(20),
      exclusive: z.number().int().gt(10).lt(20),
      fractionalBounds: z.number().int().min(1.5).max(9.5),
      minOnly: z.number().int().min(100),
      maxOnly: z.number().int().max(50),
      negative: z.number().int().min(-50).max(-10),
      aroundZero: z.number().int().min(-5).max(5),
      single: z.number().int().min(7).max(7),
      int32: z.number().int().min(-2147483648).max(2147483647),
      safe: z.number().int().min(-9007199254740991).max(9007199254740991),
    }),
    'array/lengths': z.object({
      plain: z.array(z.string()),
      bounded: z.array(z.number().int().min(0).max(100)).min(2).max(4),
      exact: z.array(z.boolean()).min(3).max(3),
      minOnly: z.array(z.number().min(0).max(1)).min(5),
      maxOnly: z.array(z.string().max(6)).max(2),
      empty: z.array(z.string()).min(0).max(0),
    }),
    'array/nested': z.object({
      matrix: z.array(z.array(digit()).min(2).max(3)).min(2).max(2),
      objects: z
        .array(z.object({ id: z.number().int().min(1).max(999), label: z.string().min(1).max(6) }))
        .min(2)
        .max(3),
    }),
    set: z.object({
      strings: z.set(z.string().max(6)),
      digits: z.set(digit()),
      flags: z.set(z.boolean()),
      objects: z.set(z.object({ on: z.boolean(), level: z.number().int().min(0).max(2) })),
    }),
    tuple: z.object({
      pair: z.tuple([z.string().max(6), z.number().min(0).max(1)]),
      triple: z.tuple([z.number().int().min(1).max(6), z.boolean(), z.literal('x')]),
      nested: z.tuple([z.tuple([digit(), digit()]), z.object({ ok: z.boolean() })]),
      withRest: z.tuple([z.string().max(6)]).rest(digit()),
    }),
    record: z.object({
      numbers: z.record(z.string(), z.number().min(0).max(10)),
      objects: z.record(z.string(), z.object({ count: z.number().int().min(0).max(99) })),
      arrays: z.record(z.string(), z.array(z.boolean()).min(1).max(2)),
    }),
    union: z.object({
      primitives: z.union([z.string(), z.number(), z.boolean()]),
      literals: z.union([z.literal('red'), z.literal('green'), z.literal('blue')]),
      objects: z.union([
        z.object({ kind: z.literal('circle'), radius: z.number().min(0).max(10) }),
        z.object({ kind: z.literal('square'), side: z.number().int().min(1).max(10) }),
      ]),
      discriminated: z.discriminatedUnion('kind', [
        z.object({ kind: z.literal('circle'), radius: z.number().min(0).max(10) }),
        z.object({ kind: z.literal('square'), side: z.number().int().min(1).max(10) }),
      ]),
    }),
    'enum-and-literal': z.object({
      stringEnum: z.enum(['north', 'east', 'south', 'west']),
      objectEnum: z.enum({ Low: 'low', High: 'high', Level: 3 }),
      string: z.literal('hello'),
      number: z.literal(42),
      boolean: z.literal(true),
      nothing: z.null(),
    }),
    modifiers: z.object({
      optional: z.string().max(6).optional(),
      optionalObject: z.object({ count: digit() }).optional(),
      nullable: digit().nullable(),
      nullish: z.string().max(6).nullish(),
      defaulted: z.string().max(6).default('fallback'),
      caught: digit().catch(0),
    }),
  }

  const features: FeatureSchemas = {
    kitchenSink: z.object({
      id: z.string().uuid(),
      email: z.string().email(),
      age: z.number().int().min(18).max(99),
      score: z.number().min(0).max(100),
      active: z.boolean(),
      status: z.enum(['active', 'invited', 'suspended']),
      profile: z.object({
        displayName: z.string().min(3).max(16),
        bio: z.string().max(40).optional(),
        website: z.string().url().nullable(),
        address: z.object({
          city: z.string().min(2).max(12),
          zip: z.string().regex(/^\d{5}$/),
          geo: z.tuple([z.number().min(-90).max(90), z.number().min(-180).max(180)]),
        }),
      }),
      tags: z.array(z.string().min(2).max(8)).min(1).max(4),
      ratings: z.array(z.number().int().min(0).max(100)).min(2).max(5),
      settings: z.record(z.string(), z.boolean()),
      contact: z.discriminatedUnion('kind', [
        z.object({ kind: z.literal('email'), address: z.string().email() }),
        z.object({
          kind: z.literal('phone'),
          number: z.string().regex(new RegExp(PATTERNS.phone)),
        }),
      ]),
      createdAt: z.date(),
      nickname: z.string().min(2).max(10).optional(),
      theme: z.string().max(6).default('light'),
      favorites: z.set(digit()),
    }),
    user: z.object({
      id: z.string().uuid(),
      email: z.string().email(),
      name: z.string().min(2).max(12),
      age: z.number().int().min(18).max(99),
      active: z.boolean(),
      role: z.enum(['admin', 'editor', 'viewer']),
    }),
    post: z.object({
      id: z.string().uuid(),
      authorId: z.string().uuid(),
      title: z.string().min(5).max(20),
      views: z.number().int().min(0).max(100000),
      rating: z.number().min(0).max(5),
    }),
    comment: z.object({
      id: z.string().uuid(),
      postId: z.string().uuid(),
      authorId: z.string().uuid(),
      body: z.string().min(1).max(30),
    }),
    ticket: z.object({
      code: z.number().int().min(1).max(6),
      owner: z.object({ tag: z.enum(['a', 'b', 'c', 'd', 'e']) }),
      note: z.string().max(10),
    }),
  }

  return [
    ...generateCases(api, { ...schemas, 'nested/kitchen-sink': features.kitchenSink }),
    ...featureCases(api, features),
  ]
}

// ── Valibot ──────────────────────────────────────────────────────────────────

function valibotCases(api: Api): GoldenCase[] {
  const text = (min: number, max: number) => v.pipe(v.string(), v.minLength(min), v.maxLength(max))
  const short = () => v.pipe(v.string(), v.maxLength(6))
  const number = (min: number, max: number) => v.pipe(v.number(), v.minValue(min), v.maxValue(max))
  const integer = (min: number, max: number) =>
    v.pipe(v.number(), v.integer(), v.minValue(min), v.maxValue(max))
  const digit = () => integer(0, 9)
  const uuid = () => v.pipe(v.string(), v.uuid())
  const email = () => v.pipe(v.string(), v.email())

  const schemas: Record<string, object> = {
    'root/string': v.string(),
    'root/number': v.number(),
    'root/integer': v.pipe(v.number(), v.integer()),
    'root/boolean': v.boolean(),
    'root/date': v.date(),
    'root/null': v.null(),
    'root/undefined': v.undefined(),
    'root/literal': v.literal('hello'),
    'root/picklist': v.picklist(['north', 'east', 'south', 'west']),
    'root/optional-string': v.optional(v.string()),
    'root/nullable-string': v.nullable(v.string()),
    'root/array': v.pipe(v.array(digit()), v.minLength(2), v.maxLength(5)),
    'root/tuple': v.tuple([text(1, 3), v.pipe(v.number(), v.integer()), v.boolean()]),
    'root/record': v.record(v.string(), digit()),
    'root/union': v.union([v.string(), v.number(), v.boolean()]),
    'string/lengths': v.object({
      plain: v.string(),
      bounded: text(3, 9),
      exact: text(5, 5),
      minOnly: v.pipe(v.string(), v.minLength(20)),
      maxOnly: v.pipe(v.string(), v.maxLength(8)),
      empty: text(0, 0),
    }),
    'string/formats': v.object({
      uuid: uuid(),
      email: email(),
      rfcEmail: v.pipe(v.string(), v.rfcEmail()),
      url: v.pipe(v.string(), v.url()),
      isoTimestamp: v.pipe(v.string(), v.isoTimestamp()),
      isoDate: v.pipe(v.string(), v.isoDate()),
      isoTimeSecond: v.pipe(v.string(), v.isoTimeSecond()),
      ip: v.pipe(v.string(), v.ip()),
      ipv4: v.pipe(v.string(), v.ipv4()),
      ipv6: v.pipe(v.string(), v.ipv6()),
      cuid2: v.pipe(v.string(), v.cuid2()),
      nanoid: v.pipe(v.string(), v.nanoid()),
      base64: v.pipe(v.string(), v.base64()),
      emoji: v.pipe(v.string(), v.emoji()),
    }),
    'string/patterns': v.object(
      mapValues(PATTERNS, (pattern) => v.pipe(v.string(), v.regex(new RegExp(pattern)))),
    ),
    'number/bounds': v.object({
      plain: v.number(),
      inclusive: number(1.5, 2.5),
      minOnly: v.pipe(v.number(), v.minValue(100)),
      maxOnly: v.pipe(v.number(), v.maxValue(50)),
      negative: number(-10.5, -0.25),
      tiny: number(1e-7, 2e-7),
      huge: number(-1e15, 1e15),
      single: number(3.14, 3.14),
    }),
    'integer/bounds': v.object({
      plain: v.pipe(v.number(), v.integer()),
      inclusive: integer(10, 20),
      fractionalBounds: integer(1.5, 9.5),
      minOnly: v.pipe(v.number(), v.integer(), v.minValue(100)),
      maxOnly: v.pipe(v.number(), v.integer(), v.maxValue(50)),
      negative: integer(-50, -10),
      aroundZero: integer(-5, 5),
      single: integer(7, 7),
      int32: integer(-2147483648, 2147483647),
      safe: integer(-9007199254740991, 9007199254740991),
    }),
    'array/lengths': v.object({
      plain: v.array(v.string()),
      bounded: v.pipe(v.array(integer(0, 100)), v.minLength(2), v.maxLength(4)),
      exact: v.pipe(v.array(v.boolean()), v.minLength(3), v.maxLength(3)),
      minOnly: v.pipe(v.array(number(0, 1)), v.minLength(5)),
      maxOnly: v.pipe(v.array(short()), v.maxLength(2)),
      empty: v.pipe(v.array(v.string()), v.minLength(0), v.maxLength(0)),
    }),
    'array/nested': v.object({
      matrix: v.pipe(
        v.array(v.pipe(v.array(digit()), v.minLength(2), v.maxLength(3))),
        v.minLength(2),
        v.maxLength(2),
      ),
      objects: v.pipe(
        v.array(v.object({ id: integer(1, 999), label: text(1, 6) })),
        v.minLength(2),
        v.maxLength(3),
      ),
    }),
    tuple: v.object({
      pair: v.tuple([short(), number(0, 1)]),
      triple: v.tuple([integer(1, 6), v.boolean(), v.literal('x')]),
      nested: v.tuple([v.tuple([digit(), digit()]), v.object({ ok: v.boolean() })]),
    }),
    record: v.object({
      numbers: v.record(v.string(), number(0, 10)),
      objects: v.record(v.string(), v.object({ count: integer(0, 99) })),
      arrays: v.record(v.string(), v.pipe(v.array(v.boolean()), v.minLength(1), v.maxLength(2))),
    }),
    union: v.object({
      primitives: v.union([v.string(), v.number(), v.boolean()]),
      literals: v.union([v.literal('red'), v.literal('green'), v.literal('blue')]),
      objects: v.union([
        v.object({ kind: v.literal('circle'), radius: number(0, 10) }),
        v.object({ kind: v.literal('square'), side: integer(1, 10) }),
      ]),
      variant: v.variant('kind', [
        v.object({ kind: v.literal('circle'), radius: number(0, 10) }),
        v.object({ kind: v.literal('square'), side: integer(1, 10) }),
      ]),
    }),
    'enum-and-literal': v.object({
      stringPicklist: v.picklist(['north', 'east', 'south', 'west']),
      numberPicklist: v.picklist([1, 2, 3, 5, 8]),
      string: v.literal('hello'),
      number: v.literal(42),
      boolean: v.literal(true),
      nothing: v.null(),
    }),
    modifiers: v.object({
      optional: v.optional(short()),
      optionalObject: v.optional(v.object({ count: digit() })),
      optionalWithDefault: v.optional(short(), 'fallback'),
      nullable: v.nullable(digit()),
      fallback: v.fallback(short(), 'fallback'),
    }),
  }

  const features: FeatureSchemas = {
    kitchenSink: v.object({
      id: uuid(),
      email: email(),
      age: integer(18, 99),
      score: number(0, 100),
      active: v.boolean(),
      status: v.picklist(['active', 'invited', 'suspended']),
      profile: v.object({
        displayName: text(3, 16),
        bio: v.optional(v.pipe(v.string(), v.maxLength(40))),
        website: v.nullable(v.pipe(v.string(), v.url())),
        address: v.object({
          city: text(2, 12),
          zip: v.pipe(v.string(), v.regex(/^\d{5}$/)),
          geo: v.tuple([number(-90, 90), number(-180, 180)]),
        }),
      }),
      tags: v.pipe(v.array(text(2, 8)), v.minLength(1), v.maxLength(4)),
      ratings: v.pipe(v.array(integer(0, 100)), v.minLength(2), v.maxLength(5)),
      settings: v.record(v.string(), v.boolean()),
      contact: v.variant('kind', [
        v.object({ kind: v.literal('email'), address: email() }),
        v.object({
          kind: v.literal('phone'),
          number: v.pipe(v.string(), v.regex(new RegExp(PATTERNS.phone))),
        }),
      ]),
      createdAt: v.date(),
      nickname: v.optional(text(2, 10)),
      theme: v.fallback(short(), 'light'),
    }),
    user: v.object({
      id: uuid(),
      email: email(),
      name: text(2, 12),
      age: integer(18, 99),
      active: v.boolean(),
      role: v.picklist(['admin', 'editor', 'viewer']),
    }),
    post: v.object({
      id: uuid(),
      authorId: uuid(),
      title: text(5, 20),
      views: integer(0, 100000),
      rating: number(0, 5),
    }),
    comment: v.object({ id: uuid(), postId: uuid(), authorId: uuid(), body: text(1, 30) }),
    ticket: v.object({
      code: integer(1, 6),
      owner: v.object({ tag: v.picklist(['a', 'b', 'c', 'd', 'e']) }),
      note: v.pipe(v.string(), v.maxLength(10)),
    }),
  }

  return [
    ...generateCases(api, { ...schemas, 'nested/kitchen-sink': features.kitchenSink }),
    ...featureCases(api, features),
  ]
}

// ── ArkType ──────────────────────────────────────────────────────────────────

function arktypeCases(api: Api): GoldenCase[] {
  const schemas: Record<string, object> = {
    'root/string': type('string'),
    'root/number': type('number'),
    'root/integer': type('number.integer'),
    'root/boolean': type('boolean'),
    'root/null': type('null'),
    'root/literal': type("'hello'"),
    'root/literal-union': type("'north' | 'east' | 'south' | 'west'"),
    'root/array': type('2 <= string[] <= 5'),
    'root/tuple': type(['string', 'number.integer', 'boolean']),
    'root/record': type('Record<string, number>'),
    'root/union': type('string | number | boolean'),
    'string/formats': type({
      uuid: 'string.uuid',
      uuidV4: 'string.uuid.v4',
      email: 'string.email',
      url: 'string.url',
      ipV4: 'string.ip.v4',
      alpha: 'string.alpha',
      alphanumeric: 'string.alphanumeric',
      digits: 'string.digits',
      hex: 'string.hex',
      base64: 'string.base64',
      semver: 'string.semver',
      integer: 'string.integer',
    }),
    'number/bounds': type({
      plain: 'number',
      inclusive: '1.5 <= number <= 2.5',
      minOnly: 'number >= 100',
      maxOnly: 'number <= 50',
      negative: '-10.5 <= number <= -0.25',
      tiny: '0.0000001 <= number <= 0.0000002',
      huge: '-1000000000000000 <= number <= 1000000000000000',
    }),
    'integer/bounds': type({
      plain: 'number.integer',
      inclusive: '10 <= number.integer <= 20',
      minOnly: 'number.integer >= 100',
      maxOnly: 'number.integer <= 50',
      negative: '-50 <= number.integer <= -10',
      aroundZero: '-5 <= number.integer <= 5',
      int32: '-2147483648 <= number.integer <= 2147483647',
      safe: '-9007199254740991 <= number.integer <= 9007199254740991',
    }),
    'array/lengths': type({
      plain: 'string[]',
      bounded: '2 <= number[] <= 4',
      exact: 'string[] == 3',
      minOnly: 'number[] >= 5',
      maxOnly: 'string[] <= 2',
    }),
    tuple: type({
      pair: ['string', '0 <= number <= 1'],
      triple: ['1 <= number.integer <= 6', 'boolean', "'x'"],
      nested: [['0 <= number.integer <= 9', '0 <= number.integer <= 9'], { ok: 'boolean' }],
    }),
    record: type({
      numbers: 'Record<string, 0 <= number <= 10>',
      objects: { '[string]': { count: '0 <= number.integer <= 99' } },
    }),
    union: type({
      primitives: 'string | number | boolean',
      nullable: 'string | null',
      literals: "'red' | 'green' | 'blue'",
      objects: [
        { kind: "'circle'", radius: '0 <= number <= 10' },
        '|',
        { kind: "'square'", side: '1 <= number.integer <= 10' },
      ],
    }),
    'enum-and-literal': type({
      stringUnion: "'north' | 'east' | 'south' | 'west'",
      numberUnion: '1 | 2 | 3 | 5 | 8',
      string: "'hello'",
      number: '42',
      boolean: 'true',
      nothing: 'null',
    }),
    modifiers: type({
      'optional?': 'string',
      'optionalObject?': { count: '0 <= number.integer <= 9' },
      nullable: '0 <= number.integer <= 9 | null',
      defaulted: "string = 'fallback'",
    }),
  }

  const features: FeatureSchemas = {
    kitchenSink: type({
      id: 'string.uuid',
      email: 'string.email',
      age: '18 <= number.integer <= 99',
      score: '0 <= number <= 100',
      active: 'boolean',
      status: "'active' | 'invited' | 'suspended'",
      profile: {
        displayName: 'string',
        'bio?': 'string',
        website: 'string.url | null',
        address: {
          city: 'string',
          zip: 'string.digits',
          geo: ['-90 <= number <= 90', '-180 <= number <= 180'],
        },
      },
      tags: '1 <= string[] <= 4',
      ratings: '2 <= number[] <= 5',
      settings: 'Record<string, boolean>',
      contact: [
        { kind: "'email'", address: 'string.email' },
        '|',
        { kind: "'phone'", number: 'string.digits' },
      ],
      'nickname?': 'string',
    }),
    user: type({
      id: 'string.uuid',
      email: 'string.email',
      name: 'string',
      age: '18 <= number.integer <= 99',
      active: 'boolean',
      role: "'admin' | 'editor' | 'viewer'",
    }),
    post: type({
      id: 'string.uuid',
      authorId: 'string.uuid',
      title: 'string',
      views: '0 <= number.integer <= 100000',
      rating: '0 <= number <= 5',
    }),
    comment: type({
      id: 'string.uuid',
      postId: 'string.uuid',
      authorId: 'string.uuid',
      body: 'string',
    }),
    ticket: type({
      code: '1 <= number.integer <= 6',
      owner: { tag: "'a' | 'b' | 'c' | 'd' | 'e'" },
      note: 'string',
    }),
  }

  return [
    ...generateCases(api, { ...schemas, 'nested/kitchen-sink': features.kitchenSink }),
    ...featureCases(api, features),
  ]
}

// ── Suites ───────────────────────────────────────────────────────────────────

/** The suites that need a validator to build their schemas. */
export function validatorSuites(api: Api): GoldenSuite[] {
  return [
    { name: 'zod', cases: zodCases(api) },
    { name: 'valibot', cases: valibotCases(api) },
    { name: 'arktype', cases: arktypeCases(api) },
  ]
}
