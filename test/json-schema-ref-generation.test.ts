/**
 * `generateFromJsonSchema` and `$ref`: inside one document, across documents,
 * in recursive schemas, and when a reference cannot be resolved.
 *
 * The resolution itself is tested in `json-schema-refs.test.ts`. Here every
 * schema is generated with 25 seeds and every fixture is checked by Ajv, which
 * resolves the references on its own.
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { type JSONSchemaInput, generateFromJsonSchema } from '../src/index'
import { SEEDS, expectValidFixtures } from './helpers/json-schema'

type Fixture = Record<string, unknown>

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/
const keysOf = (value: unknown): string[] => Object.keys(value as object)

afterEach(() => {
  vi.restoreAllMocks()
})

describe('references inside one document', () => {
  it('resolves a definition, a pointer into properties, an anchor and the root', () => {
    const values = expectValidFixtures({
      type: 'object',
      properties: {
        definition: { $ref: '#/$defs/code' },
        legacy: { $ref: '#/definitions/flag' },
        pointer: { $ref: '#/properties/long' },
        anchor: { $ref: '#amount' },
        long: { type: 'string', minLength: 30 },
        self: { $ref: '#' },
      },
      required: ['definition', 'legacy', 'pointer', 'anchor', 'long'],
      $defs: {
        code: { type: 'string', pattern: '^[A-Z]{3}-\\d{2}$' },
        amount: { $anchor: 'amount', type: 'integer', minimum: 500, maximum: 505 },
      },
      definitions: { flag: { const: 'legacy definitions' } },
    }) as Fixture[]

    for (const value of values) {
      expect(value.definition).toMatch(/^[A-Z]{3}-\d{2}$/)
      expect(value.legacy).toBe('legacy definitions')
      expect((value.pointer as string).length).toBeGreaterThanOrEqual(30)
      expect(value.anchor).toBeGreaterThanOrEqual(500)
      // The root refers to itself once, and the second time the optional property is left out.
      expect(keysOf(value.self)).toEqual(['definition', 'legacy', 'pointer', 'anchor', 'long'])
    }
  })

  it('applies the keywords next to a $ref together with its target', () => {
    const values = expectValidFixtures({
      type: 'object',
      properties: {
        required: { $ref: '#/$defs/base', required: ['x'] },
        narrowed: { $ref: '#/$defs/count', minimum: 8 },
        extended: { $ref: '#/$defs/base', properties: { z: { const: 'next to the reference' } } },
      },
      required: ['required', 'narrowed', 'extended'],
      $defs: {
        base: { type: 'object', properties: { x: { type: 'string' }, y: { type: 'integer' } } },
        count: { type: 'integer', minimum: 0, maximum: 10 },
      },
    }) as Fixture[]

    for (const value of values) {
      expect(value.required).toHaveProperty('x')
      expect([8, 9, 10]).toContain(value.narrowed)
      expect(value.extended).toMatchObject({ z: 'next to the reference' })
    }
  })

  it('expands a definition that one branch of a union uses and another branch is', () => {
    // `Reply` contains a `Text`. Looking at the branches must not count as expanding them.
    const definitions = {
      Text: {
        type: 'object',
        properties: { kind: { const: 'text' }, body: { type: 'string' } },
        required: ['kind', 'body'],
      },
      Reply: {
        type: 'object',
        properties: { kind: { const: 'reply' }, original: { $ref: '#/$defs/Text' } },
        required: ['kind', 'original'],
      },
    }
    const union = { oneOf: [{ $ref: '#/$defs/Text' }, { $ref: '#/$defs/Reply' }] }
    const plain = expectValidFixtures({ ...union, $defs: definitions }) as Fixture[]
    const withSiblings = expectValidFixtures({
      type: 'object',
      properties: { id: { type: 'integer' } },
      required: ['id'],
      ...union,
      $defs: definitions,
    }) as Fixture[]

    for (const values of [plain, withSiblings]) {
      expect(new Set(values.map((value) => value.kind))).toEqual(new Set(['text', 'reply']))
      for (const value of values) {
        if (value.kind === 'reply') expect(value.original).toMatchObject({ kind: 'text' })
      }
    }
  })

  it('follows a reference to a reference, and one to a boolean schema', () => {
    const values = expectValidFixtures({
      type: 'object',
      properties: {
        chained: { $ref: '#/$defs/c' },
        never: { $ref: '#/$defs/no' },
        anything: { $ref: '#/$defs/yes' },
      },
      required: ['chained', 'anything'],
      $defs: {
        a: { type: 'integer', minimum: 7, maximum: 7 },
        b: { $ref: '#/$defs/a' },
        c: { $ref: '#/$defs/b' },
        no: false,
        yes: true,
      },
    })

    for (const value of values) {
      expect(keysOf(value)).toEqual(['chained', 'anything'])
      expect(value).toMatchObject({ chained: 7 })
    }
  })
})

describe('references to other documents', () => {
  const common: JSONSchemaInput = {
    type: 'object',
    properties: { u: { $ref: '#/$defs/id' } },
    required: ['u'],
    $defs: { id: { type: 'string', format: 'uuid' } },
  }

  it('resolves a reference into another document there, not in the local $defs', () => {
    const schema: JSONSchemaInput = {
      type: 'object',
      properties: {
        id: { $ref: 'common.schema.json#/$defs/id' },
        local: { $ref: '#/$defs/id' },
        common: { $ref: 'common.schema.json' },
      },
      required: ['id', 'local', 'common'],
      // The same name as in the other document: 1.4 took this one for both.
      $defs: { id: { type: 'integer' } },
    }
    const values = expectValidFixtures(schema, {
      schemas: { 'common.schema.json': common },
    }) as Fixture[]

    for (const value of values) {
      expect(value.id).toMatch(UUID)
      expect(value.local).toBeTypeOf('number')
      // A reference inside the other document is resolved inside that document.
      expect((value.common as Fixture).u).toMatch(UUID)
    }
  })

  it('finds documents of a list by their $id, relative to the $id of the root', () => {
    const values = expectValidFixtures(
      {
        $id: 'https://example.com/schemas/order.json',
        type: 'object',
        properties: {
          customer: { $ref: 'customer.json' },
          total: { $ref: 'common.json#/$defs/money' },
        },
        required: ['customer', 'total'],
      },
      {
        schemas: [
          {
            $id: 'https://example.com/schemas/customer.json',
            type: 'object',
            properties: {
              id: { $ref: 'common.json#/$defs/id' },
              address: { $ref: '#/$defs/address' },
            },
            required: ['id', 'address'],
            $defs: {
              address: {
                type: 'object',
                properties: { zip: { type: 'string', pattern: '^\\d{5}$' } },
                required: ['zip'],
              },
            },
          },
          {
            $id: 'https://example.com/schemas/common.json',
            $defs: {
              id: { type: 'string', format: 'uuid' },
              money: {
                type: 'object',
                properties: {
                  amount: { type: 'number', minimum: 0, multipleOf: 0.25 },
                  currency: { $ref: '#/$defs/currency' },
                },
                required: ['amount', 'currency'],
              },
              currency: { enum: ['EUR', 'USD'] },
            },
          },
        ],
      },
    ) as Fixture[]

    for (const { customer, total } of values) {
      expect(customer).toMatchObject({ address: { zip: expect.stringMatching(/^\d{5}$/) } })
      expect(['EUR', 'USD']).toContain((total as Fixture).currency)
    }
  })

  it('resolves an embedded resource by its $id, and pointers inside it', () => {
    const schema: JSONSchemaInput = {
      $id: 'https://example.com/root.json',
      type: 'object',
      properties: {
        part: { $ref: 'part.json' },
        inner: { $ref: 'https://example.com/part.json#/$defs/inner' },
        anchored: { $ref: 'part.json#top' },
      },
      required: ['part', 'inner', 'anchored'],
      $defs: {
        part: {
          $id: 'part.json',
          $anchor: 'top',
          type: 'object',
          properties: { i: { $ref: '#/$defs/inner' } },
          required: ['i'],
          $defs: { inner: { type: 'integer', minimum: 100, maximum: 109 } },
        },
        // The pointer of the embedded resource must not land here.
        inner: { type: 'string' },
      },
    }
    // Ajv overflows its stack on a schema with an `$id` that refers to its own
    // definitions by pointer and is reached by URI, so the validator judges.
    const values = expectValidFixtures(schema, { judge: 'validator' }) as Fixture[]

    for (const { part, inner, anchored } of values) {
      expect((part as Fixture).i).toBeGreaterThanOrEqual(100)
      expect(inner).toBeGreaterThanOrEqual(100)
      expect((anchored as Fixture).i).toBeLessThanOrEqual(109)
    }
  })

  it('generates a schema that is nothing but a reference to another document', () => {
    const values = expectValidFixtures(
      { $ref: 'urn:example:point' },
      {
        schemas: [
          {
            $id: 'urn:example:point',
            type: 'array',
            prefixItems: [{ $ref: '#/$defs/n' }, { $ref: '#/$defs/n' }],
            items: false,
            $defs: { n: { type: 'number', minimum: -1, maximum: 1 } },
          },
        ],
      },
    )

    for (const value of values) expect(value).toHaveLength(2)
  })
})

describe('references that cannot be resolved', () => {
  it('warns once for each reference and generates as if it accepted anything', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const schema: JSONSchemaInput = {
      type: 'object',
      properties: {
        id: { type: 'integer' },
        optional: { $ref: 'warn-once-missing.json#/$defs/a' },
        required: { $ref: 'warn-once-missing.json#/$defs/b' },
        again: { $ref: 'warn-once-missing.json#/$defs/b' },
      },
      required: ['id', 'required'],
    }

    const values = SEEDS.map((seed) => generateFromJsonSchema(schema, { seed })) as Fixture[]
    // The same again with another schema: the message has been printed already.
    generateFromJsonSchema({ $ref: 'warn-once-missing.json#/$defs/a' }, { seed: 1 })

    const messages = warn.mock.calls.map(([message]) => String(message))
    expect(messages).toHaveLength(2)
    expect(messages[0]).toContain('"warn-once-missing.json#/$defs/a"')
    expect(messages[1]).toContain('"warn-once-missing.json#/$defs/b"')
    for (const message of messages) {
      expect(message).toMatch(/^fixture-gen: cannot resolve \$ref/)
      expect(message).toContain('`schemas` option')
    }
    for (const value of values) {
      // A required property gets a value, an optional one is left out.
      expect(keysOf(value)).toEqual(['id', 'required'])
      expect(value.required).toBeDefined()
    }
  })

  it('does not warn about a reference that the schemas option resolves', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const schema: JSONSchemaInput = { $ref: 'warn-never.json#/$defs/a' }

    expect(
      generateFromJsonSchema(schema, {
        seed: 1,
        schemas: { 'warn-never.json': { $defs: { a: { const: 'resolved' } } } },
      }),
    ).toBe('resolved')
    expect(warn).not.toHaveBeenCalled()
  })
})

describe('recursive schemas', () => {
  it('ends a linked list by leaving out the optional next', () => {
    const values = expectValidFixtures({
      type: 'object',
      properties: { value: { type: 'integer' }, next: { $ref: '#' } },
      required: ['value'],
    })

    // The schema is expanded once along a path, as a reference target always was.
    for (const value of values) {
      expect(value).toEqual({ value: expect.any(Number), next: { value: expect.any(Number) } })
    }
  })

  it('ends a tree with empty lists of children', () => {
    const values = expectValidFixtures({
      type: 'object',
      properties: { name: { type: 'string' }, children: { type: 'array', items: { $ref: '#' } } },
      required: ['name', 'children'],
    }) as { children: { children: unknown[] }[] }[]

    for (const value of values) {
      expect(value.children.length).toBeGreaterThan(0)
      for (const child of value.children) expect(child.children).toEqual([])
    }
  })

  it('ends a required next with the branch that is not recursive', () => {
    const nullable = expectValidFixtures({
      type: 'object',
      properties: {
        v: { type: 'integer' },
        next: { anyOf: [{ type: 'null' }, { $ref: '#' }] },
      },
      required: ['v', 'next'],
    })
    const exclusive = expectValidFixtures({
      $ref: '#/$defs/node',
      $defs: {
        node: {
          type: 'object',
          properties: {
            v: { type: 'integer' },
            next: { oneOf: [{ $ref: '#/$defs/node' }, { type: 'null' }] },
          },
          required: ['v', 'next'],
        },
      },
    })

    const depth = (node: unknown): number => (node === null ? 0 : 1 + depth((node as Fixture).next))
    for (const value of [...nullable, ...exclusive]) expect(depth(value)).toBeLessThanOrEqual(3)
    expect(new Set(nullable.map(depth)).size).toBeGreaterThan(1)
  })

  it('ends schemas that refer to each other', () => {
    const values = expectValidFixtures({
      $ref: '#/$defs/a',
      $defs: {
        a: { type: 'object', properties: { b: { $ref: '#/$defs/b' } }, required: ['b'] },
        b: {
          type: 'object',
          properties: { a: { $ref: '#/$defs/a' }, n: { type: 'integer' } },
          required: ['n'],
        },
      },
    })

    // The root is a reference to `a` already, so the `a` inside `b` is the second one.
    for (const value of values) expect(value).toEqual({ b: { n: expect.any(Number) } })
  })

  it('ends a recursion that goes through allOf and through another document', () => {
    const values = expectValidFixtures(
      {
        $id: 'https://example.com/folder.json',
        type: 'object',
        properties: {
          name: { type: 'string' },
          parent: { allOf: [{ $ref: 'folder.json' }, { required: ['name'] }] },
          entries: { type: 'array', items: { $ref: 'entry.json' }, maxItems: 2 },
        },
        required: ['name', 'entries'],
      },
      {
        schemas: [
          {
            $id: 'https://example.com/entry.json',
            oneOf: [
              { type: 'object', properties: { file: { type: 'string' } }, required: ['file'] },
              {
                type: 'object',
                properties: { folder: { $ref: 'folder.json' } },
                required: ['folder'],
              },
            ],
          },
        ],
      },
    )

    expect(JSON.stringify(values).length).toBeLessThan(50_000)
  })

  it('returns without a value where every instance would be infinite', () => {
    const endless: JSONSchemaInput = {
      type: 'object',
      properties: { next: { $ref: '#/$defs/endless' } },
      required: ['next'],
    }

    expect(
      generateFromJsonSchema({ $ref: '#/$defs/endless', $defs: { endless } }, { seed: 1 }),
    ).toBe(undefined)
    // In an optional place it is simply left out.
    expect(
      generateFromJsonSchema(
        {
          type: 'object',
          properties: { list: { $ref: '#/$defs/endless' }, n: { const: 1 } },
          required: ['n'],
          $defs: { endless },
        },
        { seed: 1 },
      ),
    ).toEqual({ n: 1 })
  })
})

describe('a schema of the shape that issue #9 describes', () => {
  // A common definitions file, and a document with a root `allOf` of `if` / `then`
  // blocks on a discriminator. Written for this test: no third-party schema.
  const common: JSONSchemaInput = {
    $schema: 'https://json-schema.org/draft/2020-12/schema',
    $id: 'https://example.com/schemas/common.schema.json',
    $defs: {
      id: { type: 'string', format: 'uuid' },
      timestamp: { type: 'string', format: 'date-time' },
      nonEmpty: { type: 'string', minLength: 1, maxLength: 40 },
      email: { type: 'string', format: 'email' },
      money: {
        type: 'object',
        properties: {
          amount: { type: 'number', minimum: 0, maximum: 10000, multipleOf: 0.25 },
          currency: { $ref: '#/$defs/currency' },
        },
        required: ['amount', 'currency'],
        additionalProperties: false,
      },
      currency: { enum: ['EUR', 'USD', 'GBP'] },
      tags: { type: 'array', items: { $ref: '#/$defs/nonEmpty' }, maxItems: 4, uniqueItems: true },
      address: {
        type: 'object',
        properties: {
          street: { $ref: '#/$defs/nonEmpty' },
          zip: { type: 'string', pattern: '^\\d{5}$' },
          country: { enum: ['DE', 'FR', 'NL'] },
        },
        required: ['street', 'zip', 'country'],
      },
    },
  }

  const KINDS = ['invoice', 'payment', 'refund', 'shipment', 'note', 'subscription'] as const
  const when = (kind: string) => ({ properties: { kind: { const: kind } }, required: ['kind'] })

  const document: JSONSchemaInput = {
    $schema: 'https://json-schema.org/draft/2020-12/schema',
    $id: 'https://example.com/schemas/event.schema.json',
    title: 'Event',
    type: 'object',
    properties: {
      kind: { enum: [...KINDS] },
      id: { $ref: 'common.schema.json#/$defs/id' },
      createdAt: { $ref: 'common.schema.json#/$defs/timestamp' },
      tags: { $ref: 'common.schema.json#/$defs/tags' },
      total: { $ref: 'common.schema.json#/$defs/money' },
      dueDate: { type: 'string', format: 'date' },
      method: { enum: ['card', 'transfer', 'cash'] },
      last4: { type: 'string', pattern: '^\\d{4}$' },
      iban: { type: 'string', pattern: '^[A-Z]{2}\\d{10}$' },
      reason: { $ref: 'common.schema.json#/$defs/nonEmpty' },
      refundOf: { $ref: 'common.schema.json#/$defs/id' },
      address: { $ref: 'common.schema.json#/$defs/address' },
      carrier: { enum: ['dhl', 'ups', 'post'] },
      tracking: { type: 'string', minLength: 8, maxLength: 12 },
      text: { $ref: 'common.schema.json#/$defs/nonEmpty' },
      author: { $ref: 'common.schema.json#/$defs/email' },
      interval: { enum: ['month', 'year'] },
      seats: { type: 'integer', minimum: 1, maximum: 500 },
      trial: { type: 'boolean' },
    },
    required: ['kind', 'id', 'createdAt'],
    minProperties: 5,
    unevaluatedProperties: false,
    allOf: [
      {
        if: when('invoice'),
        then: { required: ['total', 'dueDate'] },
        else: { properties: { dueDate: false } },
      },
      {
        if: when('payment'),
        then: {
          required: ['total', 'method'],
          // A condition inside `then`: which details a payment has depends on its method.
          if: { properties: { method: { const: 'card' } } },
          then: { required: ['last4'], properties: { iban: false } },
          else: {
            properties: { last4: false },
            if: { properties: { method: { const: 'transfer' } } },
            then: { required: ['iban'] },
            else: { properties: { iban: false } },
          },
        },
        else: { properties: { method: false, last4: false, iban: false } },
      },
      {
        if: when('refund'),
        then: {
          required: ['refundOf', 'reason', 'total'],
          properties: { total: { properties: { amount: { maximum: 100 } } } },
        },
        else: { properties: { refundOf: false } },
      },
      {
        if: when('shipment'),
        then: { required: ['address', 'carrier'], properties: { total: false } },
        else: { properties: { address: false, carrier: false, tracking: false } },
      },
      {
        if: when('note'),
        then: { required: ['text', 'author'], properties: { total: false, tags: { minItems: 1 } } },
        else: { properties: { text: false, author: false } },
      },
      {
        if: when('subscription'),
        then: {
          required: ['interval', 'seats', 'total'],
          // A condition on two properties at once.
          if: {
            properties: { interval: { const: 'year' }, trial: { const: true } },
            required: ['trial'],
          },
          then: { properties: { seats: { maximum: 5 } } },
        },
        else: { properties: { interval: false, seats: false, trial: false } },
      },
      // A block that does not look at the discriminator at all.
      { if: { required: ['tracking'] }, then: { required: ['carrier'] } },
    ],
  }

  const REQUIRED: Record<(typeof KINDS)[number], string[]> = {
    invoice: ['total', 'dueDate'],
    payment: ['total', 'method'],
    refund: ['refundOf', 'reason', 'total'],
    shipment: ['address', 'carrier'],
    note: ['text', 'author'],
    subscription: ['interval', 'seats', 'total'],
  }
  const ONLY: Record<string, string[]> = {
    invoice: ['dueDate'],
    payment: ['method', 'last4', 'iban'],
    refund: ['refundOf'],
    shipment: ['address', 'carrier', 'tracking'],
    note: ['text', 'author'],
    subscription: ['interval', 'seats', 'trial'],
  }

  it('validates for every one of 100 seeds', () => {
    const seeds = Array.from({ length: 100 }, (_, seed) => seed)
    const values = expectValidFixtures(document, { schemas: [common], seeds }) as Fixture[]

    // Every kind occurs, and each one with what its block asks for and nothing of the others.
    expect(new Set(values.map((value) => value.kind))).toEqual(new Set(KINDS))
    for (const value of values) {
      const kind = value.kind as (typeof KINDS)[number]
      expect(keysOf(value)).toEqual(expect.arrayContaining(REQUIRED[kind]))
      expect(keysOf(value).length).toBeGreaterThanOrEqual(5)
      for (const other of KINDS) {
        if (other !== kind)
          expect(keysOf(value)).not.toEqual(expect.arrayContaining(ONLY[other] ?? []))
      }
      expect(value.id).toMatch(UUID)
      if (kind === 'payment') {
        expect('last4' in value).toBe(value.method === 'card')
        expect('iban' in value).toBe(value.method === 'transfer')
      }
      if (kind === 'refund')
        expect((value.total as { amount: number }).amount).toBeLessThanOrEqual(100)
      if (kind === 'note') expect((value.tags as unknown[]).length).toBeGreaterThan(0)
    }
  })

  it('gives the same fixtures with the common file under a relative key', () => {
    const { $id, ...withoutId } = common
    const keyed = SEEDS.map((seed) =>
      generateFromJsonSchema(document, { seed, schemas: { 'common.schema.json': withoutId } }),
    )
    const listed = SEEDS.map((seed) =>
      generateFromJsonSchema(document, { seed, schemas: [common] }),
    )

    expect($id).toBe('https://example.com/schemas/common.schema.json')
    expect(keyed).toEqual(listed)
  })
})
