import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import Ajv from 'ajv'
import { describe, expect, it } from 'vitest'
import type { JSONSchema, JSONSchemaDefinition } from '../src/introspect/json-schema'
import type { SchemaRegistry } from '../src/introspect/json-schema-refs'
import { createRegistry, walkSchema } from '../src/introspect/json-schema-refs'
import { createAjv } from './helpers/ajv'

/** Freezes a value and everything inside it, so that any attempt to mutate it throws. */
function deepFreeze<T>(value: T): T {
  if (typeof value === 'object' && value !== null && !Object.isFrozen(value)) {
    Object.freeze(value)
    for (const item of Object.values(value)) deepFreeze(item)
  }
  return value
}

/** A deep-frozen schema: every input in this file is one, so no test can pass by mutating it. */
const schema = (value: Record<string, unknown>): JSONSchema => deepFreeze(value) as JSONSchema

/** Reads a nested value, e.g. `dig(schema, 'properties', 'id', '$ref')`. */
function dig(value: unknown, ...path: (string | number)[]): unknown {
  let current = value
  for (const key of path) {
    current = (current as Record<string | number, unknown> | undefined)?.[key]
  }
  return current
}

/** A JSON Pointer evaluator that shares no code with the module under test. */
function evaluatePointer(document: unknown, pointer: string): unknown {
  let current = document
  for (const token of pointer.split('/').slice(1)) {
    const key = token.replace(/~1/g, '/').replace(/~0/g, '~')
    current = (current as Record<string, unknown>)[key]
  }
  return current
}

const count = (text: string, part: string): number => text.split(part).length - 1

/**
 * Follows every `$ref` reachable from the root, the way a generator would:
 * a schema object that was seen before is not entered again. Returns each
 * reference with its target, and every schema object that was entered.
 */
function followReferences(registry: SchemaRegistry) {
  const targets = new Map<string, JSONSchemaDefinition | undefined>()
  const entered = new Set<JSONSchemaDefinition>()
  const queue: JSONSchemaDefinition[] = [registry.root]
  for (let next = queue.pop(); next !== undefined; next = queue.pop()) {
    if (entered.has(next)) continue
    entered.add(next)
    walkSchema(next, (node) => {
      if (typeof node.$ref !== 'string' || targets.has(node.$ref)) return
      const target = registry.resolve(node.$ref)
      targets.set(node.$ref, target)
      if (target !== undefined) queue.push(target)
    })
  }
  return { targets, entered }
}

/**
 * Replaces every `$ref` in a prepared schema by its target, so that the result
 * stands on its own. A recursive reference is unfolded `depth` levels and then
 * accepts anything, which is enough for instances that are less deep. Works on
 * plain JSON, so it is only for schemas that keep no `$ref` inside data.
 */
function inline(registry: SchemaRegistry, value: unknown, depth = 5): unknown {
  if (Array.isArray(value)) return value.map((item) => inline(registry, item, depth))
  if (typeof value !== 'object' || value === null) return value
  const out: Record<string, unknown> = {}
  let target: unknown
  for (const [key, item] of Object.entries(value)) {
    if (key === '$ref' && typeof item === 'string') {
      const resolved = registry.resolve(item)
      if (resolved === undefined) throw new Error(`cannot resolve ${item}`)
      target = depth > 0 ? inline(registry, resolved, depth - 1) : true
    } else if (!((key === '$id' || key === '$anchor') && typeof item === 'string')) {
      out[key] = inline(registry, item, depth)
    }
  }
  if (target === undefined) return out
  return { ...out, allOf: [...((out.allOf as unknown[] | undefined) ?? []), target] }
}

describe('createRegistry: the cases from issue #11', () => {
  const common = schema({
    type: 'object',
    $defs: { id: { type: 'string', format: 'uuid' } },
  })
  const root = schema({
    type: 'object',
    properties: {
      id: { $ref: 'common.schema.json#/$defs/id' },
      common: { $ref: 'common.schema.json' },
      self: { $ref: '#' },
    },
    // Same name as the definition in the other document: the old resolver picked this one.
    $defs: { id: { type: 'integer' } },
  })

  it('resolves a reference to another document inside that document', () => {
    const registry = createRegistry(root, { 'common.schema.json': common })

    expect(registry.resolve('common.schema.json#/$defs/id')).toEqual({
      type: 'string',
      format: 'uuid',
    })
    // The local definition of the same name is still there, under its own reference.
    expect(registry.resolve('#/$defs/id')).toEqual({ type: 'integer' })
  })

  it('resolves the reference as the prepared root spells it', () => {
    const registry = createRegistry(root, { 'common.schema.json': common })
    const ref = dig(registry.root, 'properties', 'id', '$ref') as string

    expect(ref).not.toBe('common.schema.json#/$defs/id')
    expect(registry.resolve(ref)).toEqual({ type: 'string', format: 'uuid' })
  })

  it('returns undefined when the other document is not registered', () => {
    const registry = createRegistry(root)

    expect(registry.resolve('common.schema.json#/$defs/id')).toBeUndefined()
    expect(registry.resolve(dig(registry.root, 'properties', 'id', '$ref') as string)).toBe(
      undefined,
    )
    expect(registry.resolve('common.schema.json')).toBeUndefined()
  })

  it('resolves a reference without a fragment to the whole document', () => {
    const registry = createRegistry(root, { 'common.schema.json': common })

    expect(registry.resolve('common.schema.json')).toEqual(common)
    expect(registry.resolve(dig(registry.root, 'properties', 'common', '$ref') as string)).toEqual(
      common,
    )
    expect(registry.resolve('common.schema.json#')).toBe(registry.resolve('common.schema.json'))
  })

  it('resolves "#" to the root', () => {
    const registry = createRegistry(root)

    expect(registry.resolve('#')).toBe(registry.root)
    expect(registry.resolve('')).toBe(registry.root)
    expect(registry.resolve(dig(registry.root, 'properties', 'self', '$ref') as string)).toBe(
      registry.root,
    )
  })
})

describe('createRegistry: registering schemas', () => {
  it('finds a document by its absolute $id', () => {
    const address = schema({ $id: 'https://example.com/schemas/address.json', type: 'object' })
    const registry = createRegistry(schema({ $ref: 'https://example.com/schemas/address.json' }), [
      address,
    ])

    expect(registry.resolve('https://example.com/schemas/address.json')).toEqual(address)
    expect(registry.resolve(dig(registry.root, '$ref') as string)).toEqual(address)
  })

  it('resolves relative references and record keys against the root $id', () => {
    const root = schema({
      $id: 'https://example.com/schemas/user.schema.json',
      properties: { id: { $ref: 'common.schema.json#/$defs/id' } },
    })
    const registry = createRegistry(root, {
      'common.schema.json': schema({ $defs: { id: { title: 'by relative key' } } }),
    })

    expect(dig(registry.root, 'properties', 'id', '$ref')).toBe(
      'https://example.com/schemas/common.schema.json#/$defs/id',
    )
    expect(registry.resolve('common.schema.json#/$defs/id')).toEqual({ title: 'by relative key' })
    expect(registry.resolve('https://example.com/schemas/common.schema.json#/$defs/id')).toBe(
      registry.resolve('common.schema.json#/$defs/id'),
    )
    expect(registry.resolve('https://example.com/common.schema.json')).toBeUndefined()
  })

  it('resolves a relative root $id against a base that real schemas cannot use', () => {
    const root = schema({
      $id: 'schemas/user.schema.json',
      properties: { id: { $ref: 'common.schema.json' } },
    })
    const registry = createRegistry(root, {
      'common.schema.json': schema({ title: 'next to the root' }),
      '../common.schema.json': schema({ title: 'one folder up' }),
    })
    const ref = dig(registry.root, 'properties', 'id', '$ref') as string

    expect(new URL(ref).hostname).toMatch(/\.invalid$/)
    expect(new URL(ref).pathname).toBe('/schemas/common.schema.json')
    expect(registry.resolve(ref)).toEqual({ title: 'next to the root' })
    expect(registry.resolve('schemas/user.schema.json')).toBeUndefined()
    expect(registry.resolve('user.schema.json')).toBe(registry.root)
  })

  it('registers a record entry under its key and under its own $id', () => {
    const document = schema({ $id: 'https://example.com/canonical.json', title: 'document' })
    const registry = createRegistry(schema({}), { 'local/copy.json': document })

    expect(registry.resolve('local/copy.json')).toEqual(document)
    expect(registry.resolve('https://example.com/canonical.json')).toBe(
      registry.resolve('local/copy.json'),
    )
  })

  it('resolves a relative $id of a record entry against its key', () => {
    const registry = createRegistry(schema({}), {
      'https://example.com/a/b.json': schema({ $id: 'c.json', title: 'c' }),
    })

    expect(registry.resolve('https://example.com/a/c.json')).toMatchObject({ title: 'c' })
    expect(registry.resolve('https://example.com/a/b.json')).toMatchObject({ title: 'c' })
    expect(registry.resolve('c.json')).toBeUndefined()
  })

  it('resolves references inside a record entry against its $id, not its key', () => {
    const registry = createRegistry(schema({}), {
      'https://mirror.example/x/document.json': schema({
        $id: 'https://example.com/y/document.json',
        $ref: 'sibling.json',
      }),
    })

    expect(dig(registry.resolve('https://mirror.example/x/document.json'), '$ref')).toBe(
      'https://example.com/y/sibling.json',
    )
  })

  it('registers the documents of an array under their $id', () => {
    const root = schema({
      $id: 'https://example.com/schemas/root.json',
      properties: { a: { $ref: 'a.json' }, b: { $ref: 'https://other.example/b.json' } },
    })
    const registry = createRegistry(root, [
      schema({ $id: 'a.json', title: 'relative $id' }),
      schema({ $id: 'https://other.example/b.json', title: 'absolute $id' }),
    ])

    expect(registry.resolve('https://example.com/schemas/a.json')).toMatchObject({
      title: 'relative $id',
    })
    expect(registry.resolve(dig(registry.root, 'properties', 'b', '$ref') as string)).toMatchObject(
      { title: 'absolute $id' },
    )
  })

  it('ignores the documents of an array that have no $id', () => {
    const anonymous = schema({
      title: 'anonymous',
      $anchor: 'stray',
      $defs: { inner: { $id: 'https://example.com/inner.json', $anchor: 'inner' } },
    })
    const registry = createRegistry(schema({ title: 'root' }), [anonymous, true])

    // Not under its index, not as part of the root, and nothing inside it either.
    expect(registry.resolve('0')).toBeUndefined()
    expect(registry.resolve('#stray')).toBeUndefined()
    expect(registry.resolve('https://example.com/inner.json')).toBeUndefined()
    expect(registry.resolve('#')).toEqual({ title: 'root' })
  })

  it('ignores a record entry whose key is the URI of another document', () => {
    const registry = createRegistry(schema({ title: 'root' }), {
      '': schema({ $anchor: 'stray', title: 'under the URI of the root' }),
      'a.json': schema({ title: 'first' }),
      './a.json': schema({ $defs: { inner: { $anchor: 'stray' } }, title: 'second' }),
    })

    expect(registry.resolve('a.json')).toEqual({ title: 'first' })
    // Its anchors would otherwise pass for anchors of the document that has the URI.
    expect(registry.resolve('a.json#stray')).toBeUndefined()
    expect(registry.resolve('#stray')).toBeUndefined()
    expect(registry.resolve('#')).toBe(registry.root)
  })

  it('lets the first registration of a URI win', () => {
    const list = createRegistry(schema({}), [
      schema({ $id: 'https://example.com/twice.json', title: 'first' }),
      schema({ $id: 'https://example.com/twice.json', title: 'second' }),
    ])
    const record = createRegistry(schema({}), {
      'first.json': schema({ $id: 'https://example.com/twice.json', title: 'first' }),
      'https://example.com/twice.json': schema({ title: 'second' }),
    })

    expect(list.resolve('https://example.com/twice.json')).toMatchObject({ title: 'first' })
    expect(record.resolve('https://example.com/twice.json')).toMatchObject({ title: 'first' })
  })

  it('lets the root win over everything', () => {
    const root = schema({
      $id: 'https://example.com/root.json',
      title: 'root',
      $defs: { part: { $id: 'part.json', title: 'part of the root' } },
    })
    const registry = createRegistry(root, {
      'https://example.com/root.json': schema({ title: 'same key' }),
      'elsewhere.json': schema({ $id: 'https://example.com/root.json', title: 'same $id' }),
      'https://example.com/part.json': schema({ title: 'same URI as a part of the root' }),
    })

    expect(registry.resolve('https://example.com/root.json')).toBe(registry.root)
    expect(registry.resolve('https://example.com/part.json')).toMatchObject({
      title: 'part of the root',
    })
    // A document that lost its `$id` to the root is still there under its key.
    expect(registry.resolve('elsewhere.json')).toMatchObject({ title: 'same $id' })
  })

  it('accepts the root itself among the schemas', () => {
    const root = schema({ $id: 'https://example.com/root.json', $ref: 'other.json' })
    const other = schema({ $id: 'https://example.com/other.json', $ref: 'root.json' })
    const registry = createRegistry(root, [root, other])

    expect(registry.resolve('https://example.com/root.json')).toBe(registry.root)
    expect(registry.resolve(dig(registry.resolve('other.json'), '$ref') as string)).toBe(
      registry.root,
    )
  })

  it('prefers a registered document to a resource embedded in another one', () => {
    const registry = createRegistry(schema({}), [
      schema({
        $id: 'https://example.com/bundle.json',
        $defs: { part: { $id: 'https://example.com/part.json', title: 'embedded' } },
      }),
      schema({ $id: 'https://example.com/part.json', title: 'registered' }),
    ])

    expect(registry.resolve('https://example.com/bundle.json#/$defs/part')).toMatchObject({
      title: 'embedded',
    })
    expect(registry.resolve('https://example.com/part.json')).toMatchObject({
      title: 'registered',
    })
  })

  it('ignores an empty fragment in a key or an $id', () => {
    const registry = createRegistry(
      schema({ $id: 'https://example.com/root.json#', title: 'root' }),
      {
        'https://example.com/keyed.json#': schema({ title: 'keyed' }),
        'other.json': schema({ $id: 'https://example.com/identified.json#', title: 'identified' }),
      },
    )

    expect(registry.resolve('https://example.com/root.json')).toBe(registry.root)
    expect(registry.resolve('https://example.com/keyed.json')).toMatchObject({ title: 'keyed' })
    expect(registry.resolve('https://example.com/identified.json#')).toMatchObject({
      title: 'identified',
    })
  })

  it('normalises URIs the way URL does', () => {
    const registry = createRegistry(schema({}), {
      'HTTPS://Example.COM/a/../schemas/./id.json': schema({ title: 'id' }),
      'with space.json': schema({ title: 'space' }),
    })

    expect(registry.resolve('https://example.com/schemas/id.json')).toMatchObject({ title: 'id' })
    expect(registry.resolve('with%20space.json')).toMatchObject({ title: 'space' })
    expect(registry.resolve('./with space.json')).toMatchObject({ title: 'space' })
  })
})

describe('createRegistry: base URIs', () => {
  it('resolves a reference against the nearest enclosing $id', () => {
    const root = schema({
      $id: 'https://example.com/root.json',
      properties: { item: { $ref: 'item.json' } },
      $defs: {
        folder: {
          $id: 'folder/',
          properties: { item: { $ref: 'item.json' } },
          $defs: {
            leaf: {
              $id: 'leaf.json',
              properties: {
                up: { $ref: '../sibling.json' },
                local: { $ref: '#/properties/up' },
                self: { $ref: '#' },
              },
            },
          },
        },
      },
    })
    const registry = createRegistry(root)
    const folder = dig(registry.root, '$defs', 'folder')
    const leaf = dig(folder, '$defs', 'leaf')

    expect(dig(registry.root, 'properties', 'item', '$ref')).toBe('https://example.com/item.json')
    expect(dig(folder, 'properties', 'item', '$ref')).toBe('https://example.com/folder/item.json')
    expect(dig(leaf, 'properties', 'up', '$ref')).toBe('https://example.com/sibling.json')
    expect(dig(leaf, 'properties', 'local', '$ref')).toBe(
      'https://example.com/folder/leaf.json#/properties/up',
    )
    expect(registry.resolve(dig(leaf, 'properties', 'local', '$ref') as string)).toBe(
      dig(leaf, 'properties', 'up'),
    )
    expect(registry.resolve(dig(leaf, 'properties', 'self', '$ref') as string)).toBe(leaf)
  })

  it('makes an embedded resource addressable by its URI', () => {
    const root = schema({
      $id: 'https://example.com/root.json',
      $defs: {
        relative: { $id: 'relative.json', title: 'relative' },
        absolute: { $id: 'https://other.example/absolute.json', title: 'absolute' },
        deep: { not: { anyOf: [{ $id: 'deep.json', title: 'deep' }] } },
      },
    })
    const registry = createRegistry(root)

    expect(registry.resolve('relative.json')).toBe(dig(registry.root, '$defs', 'relative'))
    expect(registry.resolve('https://example.com/relative.json')).toMatchObject({
      title: 'relative',
    })
    expect(registry.resolve('https://other.example/absolute.json')).toMatchObject({
      title: 'absolute',
    })
    expect(registry.resolve('https://example.com/deep.json')).toMatchObject({ title: 'deep' })
  })

  it('finds a resource embedded in a registered document', () => {
    const bundle = schema({
      $id: 'https://example.com/bundle.json',
      $defs: {
        part: {
          $id: 'part.json',
          title: 'part',
          $defs: { anchored: { $anchor: 'anchored', title: 'anchored' } },
        },
      },
    })
    const registry = createRegistry(schema({}), [bundle])

    expect(registry.resolve('https://example.com/part.json')).toMatchObject({ title: 'part' })
    expect(registry.resolve('https://example.com/part.json#anchored')).toMatchObject({
      title: 'anchored',
    })
    expect(registry.resolve('https://example.com/part.json')).toBe(
      registry.resolve('https://example.com/bundle.json#/$defs/part'),
    )
  })

  it('resolves a $ref next to an $id against that $id', () => {
    const root = schema({
      $id: 'https://example.com/base/root.json',
      $defs: { moved: { $id: 'https://example.com/moved/here.json', $ref: 'there.json' } },
    })

    expect(dig(createRegistry(root).root, '$defs', 'moved', '$ref')).toBe(
      'https://example.com/moved/there.json',
    )
  })

  // The kinds of base URI and of reference in the `id` tests of the JSON Schema Test Suite.
  it.each([
    ['http://example.com/a/b/c.json', '../d.json', 'http://example.com/a/d.json', 'target'],
    ['http://example.com/a/b/c.json', '../../d.json', 'http://example.com/d.json', 'target'],
    ['http://example.com/a/b/c.json', 'x/..', 'http://example.com/a/b/', 'target'],
    ['http://example.com/a.json', 'x/.', 'http://example.com/x/', 'target'],
    ['http://example.com/a.json?x', '?y', 'http://example.com/a.json?y', 'target'],
    [
      'http://example.com/a.json',
      '//other.example/b.json',
      'http://other.example/b.json',
      'target',
    ],
    ['http://example.com', 'foo.json', 'http://example.com/foo.json', 'target'],
    ['http://example.com/a/b.json', '/c/d.json', 'http://example.com/c/d.json', 'target'],
    ['file:///folder/file.json', '#/$defs/foo', 'file:///folder/file.json#/$defs/foo', 'foo'],
    ['file:///c:/folder/file.json', '#/$defs/foo', 'file:///c:/folder/file.json#/$defs/foo', 'foo'],
    ['urn:example:1/406/47452/2', '#/$defs/foo', 'urn:example:1/406/47452/2#/$defs/foo', 'foo'],
    [
      'urn:example:a?+CCResolve:cc=uk',
      '#/$defs/foo',
      'urn:example:a?+CCResolve:cc=uk#/$defs/foo',
      'foo',
    ],
    [
      'urn:example:a?=op=map&lat=39.56',
      '#/$defs/foo',
      'urn:example:a?=op=map&lat=39.56#/$defs/foo',
      'foo',
    ],
    [
      'tag:foo.example,2025:bar/baz',
      'tag:foo.example,2025:bar/baz',
      'tag:foo.example,2025:bar/baz',
      'root',
    ],
    ['foo:bar/baz', 'foo:bar/baz#/$defs/foo', 'foo:bar/baz#/$defs/foo', 'foo'],
  ])('resolves %s with the reference %s to %s', (id, ref, absolute, title) => {
    // What is referred to: an embedded resource with that URI, a definition, or the root.
    const $defs = title === 'target' ? { target: { $id: absolute, title } } : { foo: { title } }
    const registry = createRegistry(schema({ $id: id, title: 'root', $ref: ref, $defs }))

    expect(dig(registry.root, '$ref')).toBe(absolute)
    expect(registry.resolve(absolute)).toMatchObject({ title })
  })

  it('resolves references written inside another document within that document', () => {
    const root = schema({
      $ref: 'common.schema.json#/$defs/user',
      $defs: { id: { title: 'id of the root' }, user: { title: 'user of the root' } },
    })
    const common = schema({
      $defs: {
        id: { title: 'id of common' },
        user: { title: 'user of common', properties: { id: { $ref: '#/$defs/id' } } },
      },
    })
    const registry = createRegistry(root, { 'common.schema.json': common })
    const user = registry.resolve(dig(registry.root, '$ref') as string)
    const idRef = dig(user, 'properties', 'id', '$ref') as string

    expect(user).toMatchObject({ title: 'user of common' })
    expect(idRef).not.toBe('#/$defs/id')
    expect(registry.resolve(idRef)).toEqual({ title: 'id of common' })
  })

  it('resolves a relative reference from another document against that document', () => {
    const root = schema({ $ref: 'schemas/order.json' })
    const registry = createRegistry(root, {
      'schemas/order.json': schema({
        properties: {
          total: { $ref: 'types/money.json#/$defs/amount' },
          id: { $ref: '../shared/id.json' },
        },
      }),
      'schemas/types/money.json': schema({ $defs: { amount: { title: 'the right amount' } } }),
      'shared/id.json': schema({ title: 'the right id' }),
      // What a resolver that used the root as the base would find.
      'types/money.json': schema({ $defs: { amount: { title: 'relative to the root' } } }),
      'schemas/shared/id.json': schema({ title: 'not one folder up' }),
    })
    const order = registry.resolve(dig(registry.root, '$ref') as string)

    expect(registry.resolve(dig(order, 'properties', 'total', '$ref') as string)).toEqual({
      title: 'the right amount',
    })
    expect(registry.resolve(dig(order, 'properties', 'id', '$ref') as string)).toEqual({
      title: 'the right id',
    })
  })

  it('finds an $anchor in the resource that declares it', () => {
    const root = schema({
      $id: 'https://example.com/root.json',
      properties: { name: { $ref: '#name' }, other: { $ref: 'other.json#name' } },
      $defs: {
        name: { $anchor: 'name', title: 'name in the root' },
        embedded: {
          $id: 'embedded.json',
          $anchor: 'top',
          title: 'embedded',
          $defs: { name: { $anchor: 'name', title: 'name in embedded' } },
          properties: { name: { $ref: '#name' } },
        },
      },
    })
    const other = schema({
      $id: 'https://example.com/other.json',
      $defs: { name: { $anchor: 'name', title: 'name in other' } },
    })
    const registry = createRegistry(root, [other])
    const embedded = dig(registry.root, '$defs', 'embedded')

    expect(registry.resolve('#name')).toBe(dig(registry.root, '$defs', 'name'))
    expect(registry.resolve(dig(registry.root, 'properties', 'other', '$ref') as string)).toEqual({
      $anchor: 'name',
      title: 'name in other',
    })
    // The same name in an embedded resource belongs to that resource.
    expect(registry.resolve(dig(embedded, 'properties', 'name', '$ref') as string)).toMatchObject({
      title: 'name in embedded',
    })
    expect(registry.resolve('embedded.json#top')).toBe(embedded)
    expect(registry.resolve('#top')).toBeUndefined()
    expect(registry.resolve('#missing')).toBeUndefined()
    expect(registry.resolve('other.json#missing')).toBeUndefined()
  })

  it('accepts the draft-06/07 way to declare an anchor: an $id with a fragment', () => {
    const root = schema({
      $id: 'http://localhost:1234/root',
      properties: { a: { $ref: '#plain' }, b: { $ref: 'http://localhost:1234/bar#foo' } },
      definitions: {
        plain: { $id: '#plain', title: 'plain', properties: { c: { $ref: 'c.json' } } },
        absolute: { $id: 'http://localhost:1234/bar#foo', title: 'absolute' },
      },
    })
    const registry = createRegistry(root)

    expect(registry.resolve('#plain')).toMatchObject({ title: 'plain' })
    expect(registry.resolve('http://localhost:1234/bar#foo')).toMatchObject({ title: 'absolute' })
    // An `$id` that is only a fragment does not change the base URI.
    expect(dig(registry.resolve('#plain'), 'properties', 'c', '$ref')).toBe(
      'http://localhost:1234/c.json',
    )
  })

  it('uses the base URI of an embedded resource for a pointer that crosses into it', () => {
    const root = schema({
      $id: 'https://example.com/root.json',
      $defs: {
        embedded: {
          $id: 'nested/embedded.json',
          properties: { a: { $ref: 'a.json' }, b: { $ref: '#/properties/a' } },
        },
      },
    })
    const registry = createRegistry(root)
    const b = registry.resolve('#/$defs/embedded/properties/b')

    expect(b).toEqual({ $ref: 'https://example.com/nested/embedded.json#/properties/a' })
    expect(registry.resolve(dig(b, '$ref') as string)).toEqual({
      $ref: 'https://example.com/nested/a.json',
    })
    // A pointer starts at the resource the URI names, here the embedded one.
    expect(registry.resolve('nested/embedded.json#/properties/b')).toBe(b)
  })

  it('applies the $id of a pointer target outside the standard locations', () => {
    const root = schema({
      openapi: '3.1.0',
      components: {
        schemas: {
          Pet: {
            $id: 'https://example.com/pet',
            properties: { name: { $ref: '#/$defs/name' }, tag: { $ref: '#tag' } },
            $defs: { name: { title: 'name of the pet' }, tag: { $anchor: 'tag', title: 'tag' } },
          },
        },
      },
      $defs: { name: { title: 'name in the document' } },
    })
    const registry = createRegistry(root)
    const pet = registry.resolve('#/components/schemas/Pet')

    expect(dig(pet, 'properties', 'name', '$ref')).toBe('https://example.com/pet#/$defs/name')
    expect(registry.resolve(dig(pet, 'properties', 'name', '$ref') as string)).toEqual({
      title: 'name of the pet',
    })
    expect(registry.resolve(dig(pet, 'properties', 'tag', '$ref') as string)).toMatchObject({
      title: 'tag',
    })
  })
})

describe('createRegistry: fragments', () => {
  const root = schema({
    $defs: {
      'a/b': { title: 'slash' },
      'c~d': { title: 'tilde' },
      'e f': { title: 'space' },
      'g%h': { title: 'percent' },
      é: { title: 'non-ASCII' },
      '~1': { title: 'a tilde and a one' },
      '': { title: 'empty name', $defs: { '': { title: 'empty name twice' } } },
      '"quoted"': { title: 'quotes' },
      'h#i': { title: 'hash' },
    },
  })

  it.each([
    ['#/$defs/a~1b', 'slash'],
    ['#/$defs/c~0d', 'tilde'],
    ['#/$defs/e%20f', 'space'],
    ['#/$defs/e f', 'space'],
    ['#/$defs/g%25h', 'percent'],
    ['#/$defs/g%h', 'percent'],
    ['#/$defs/%C3%A9', 'non-ASCII'],
    ['#/$defs/é', 'non-ASCII'],
    ['#/$defs/~01', 'a tilde and a one'],
    ['#/$defs/', 'empty name'],
    ['#/$defs//$defs/', 'empty name twice'],
    ['#/$defs/%22quoted%22', 'quotes'],
    ['#/$defs/"quoted"', 'quotes'],
    ['#/$defs/h%23i', 'hash'],
    ['#/$defs/h#i', 'hash'],
    ['#/%24defs/a~1b', 'slash'],
    ['#/$defs/a%7E1b', 'slash'],
    ['#%2F$defs%2Fa~1b', 'slash'],
  ])('evaluates the pointer %s', (ref, title) => {
    const registry = createRegistry(root)

    expect(registry.resolve(ref)).toMatchObject({ title })
    expect(registry.resolve(ref)).toBe(registry.resolve(ref))
  })

  it('keeps an escaped pointer working once the reference is absolute', () => {
    const registry = createRegistry(
      schema({
        $id: 'https://example.com/root.json',
        properties: {
          slash: { $ref: '#/$defs/a~1b' },
          space: { $ref: '#/$defs/e%20f' },
          rawSpace: { $ref: '#/$defs/e f' },
          percent: { $ref: '#/$defs/g%25h' },
        },
        $defs: {
          'a/b': { title: 'slash' },
          'e f': { title: 'space' },
          'g%h': { title: 'percent' },
        },
      }),
    )
    const target = (name: string) =>
      registry.resolve(dig(registry.root, 'properties', name, '$ref') as string)

    expect(target('slash')).toEqual({ title: 'slash' })
    expect(target('space')).toEqual({ title: 'space' })
    expect(target('rawSpace')).toBe(target('space'))
    expect(target('percent')).toEqual({ title: 'percent' })
  })

  const places = schema({
    properties: {
      a: { title: 'a property' },
      $ref: { title: 'a property called $ref' },
      $id: { title: 'a property called $id' },
      flag: true,
    },
    items: [{ title: 'first item' }, { title: 'second item' }],
    additionalItems: { title: 'further items' },
    definitions: { x: { title: 'a legacy definition' } },
    dependencies: { a: { title: 'a dependency schema' }, b: ['a'] },
    allOf: [{ title: 'allOf 0' }, { anyOf: [{ title: 'anyOf inside allOf' }] }],
    not: { title: 'not' },
    additionalProperties: false,
    components: { schemas: { Pet: { title: 'Pet' } } },
    'x-extension': [{ deep: { title: 'inside an unknown keyword' } }],
    'x-nothing': null,
    required: ['a'],
  })

  it.each([
    ['#/properties/a', { title: 'a property' }],
    ['#/properties/$ref', { title: 'a property called $ref' }],
    ['#/properties/$id', { title: 'a property called $id' }],
    ['#/properties/flag', true],
    ['#/items/0', { title: 'first item' }],
    ['#/items/1', { title: 'second item' }],
    ['#/additionalItems', { title: 'further items' }],
    ['#/definitions/x', { title: 'a legacy definition' }],
    ['#/dependencies/a', { title: 'a dependency schema' }],
    ['#/allOf/1/anyOf/0', { title: 'anyOf inside allOf' }],
    ['#/not', { title: 'not' }],
    ['#/additionalProperties', false],
    ['#/components/schemas/Pet', { title: 'Pet' }],
    ['#/x-extension/0/deep', { title: 'inside an unknown keyword' }],
  ])('reaches %s', (ref, expected) => {
    expect(createRegistry(places).resolve(ref)).toEqual(expected)
  })

  it.each([
    '#/nowhere',
    '#/properties/missing',
    '#/properties/a/title',
    '#/properties/a/title/0',
    '#/properties/a/nowhere/deeper',
    '#/x-nothing',
    '#/x-nothing/deeper',
    '#/items',
    '#/items/2',
    '#/items/-1',
    '#/items/length',
    '#/dependencies/b',
    '#/required',
    '#/required/0',
    '#/__proto__',
    '#/constructor',
    '#/properties/toString',
    '#/properties/__proto__/constructor',
    '#/',
    '#/properties/a/',
  ])('returns undefined for %s, which is not a schema', (ref) => {
    expect(createRegistry(places).resolve(ref)).toBeUndefined()
  })
})

/** The keywords whose value is one subschema. */
const singleSchemaKeywords = [
  'not',
  'if',
  'then',
  'else',
  'items',
  'additionalItems',
  'additionalProperties',
  'unevaluatedProperties',
  'unevaluatedItems',
  'contains',
  'propertyNames',
  'contentSchema',
]

/** A `$ref` in every place a subschema can be, and in every place that only looks like one. */
const everywhere = schema({
  $id: 'https://example.com/schemas/everywhere.json',
  $ref: 'target.json',
  ...Object.fromEntries(singleSchemaKeywords.map((keyword) => [keyword, { $ref: 'target.json' }])),
  allOf: [{ $ref: 'target.json' }, { $ref: 'target.json' }],
  anyOf: [{ $ref: 'target.json' }],
  oneOf: [{ $ref: 'target.json' }],
  prefixItems: [{ $ref: 'target.json' }],
  properties: { a: { $ref: 'target.json' }, $ref: { $ref: 'target.json' } },
  patternProperties: { '^a/b~c$': { $ref: 'target.json' } },
  $defs: {
    d: { $ref: 'target.json' },
    tuple: {
      items: [{ $ref: 'target.json' }, { $ref: 'target.json' }],
      additionalItems: { $ref: 'target.json' },
    },
  },
  definitions: { d: { $ref: 'target.json' } },
  dependentSchemas: { a: { $ref: 'target.json' } },
  dependencies: { b: { $ref: 'target.json' }, c: ['a'] },
  enum: [{ $ref: 'data.json' }],
  const: { $ref: 'data.json' },
  default: { $ref: 'data.json' },
  examples: [{ $ref: 'data.json' }],
  'x-unknown': { $ref: 'data.json' },
})

const everywherePointers = [
  '',
  ...singleSchemaKeywords.map((keyword) => `/${keyword}`),
  '/allOf/0',
  '/allOf/1',
  '/anyOf/0',
  '/oneOf/0',
  '/prefixItems/0',
  '/properties/a',
  '/properties/$ref',
  '/patternProperties/^a~1b~0c$',
  '/$defs/d',
  '/$defs/tuple',
  '/$defs/tuple/items/0',
  '/$defs/tuple/items/1',
  '/$defs/tuple/additionalItems',
  '/definitions/d',
  '/dependentSchemas/a',
  '/dependencies/b',
]

describe('createRegistry: prepared form', () => {
  it('makes the $ref in every subschema absolute, and no $ref inside data', () => {
    const before = JSON.stringify(everywhere)
    const after = JSON.stringify(createRegistry(everywhere).root)

    expect(count(before, '"$ref":"target.json"')).toBe(28)
    expect(count(after, '"$ref":"https://example.com/schemas/target.json"')).toBe(28)
    expect(count(after, '"$ref":"target.json"')).toBe(0)
    expect(count(after, '"$ref":"data.json"')).toBe(5)
  })

  it('leaves data alone', () => {
    const registry = createRegistry(everywhere)

    for (const keyword of ['enum', 'const', 'default', 'examples', 'x-unknown']) {
      expect(dig(registry.root, keyword)).toEqual(dig(everywhere, keyword))
    }
  })

  it('does not take identifiers from data', () => {
    const registry = createRegistry(
      schema({
        default: { $id: 'https://example.com/not-a-schema.json', $anchor: 'nor-an-anchor' },
        examples: [{ $id: 'https://example.com/not-a-schema-either.json' }],
        properties: { real: { $anchor: 'real' } },
      }),
    )

    expect(registry.resolve('https://example.com/not-a-schema.json')).toBeUndefined()
    expect(registry.resolve('https://example.com/not-a-schema-either.json')).toBeUndefined()
    expect(registry.resolve('#nor-an-anchor')).toBeUndefined()
    expect(registry.resolve('#real')).toEqual({ $anchor: 'real' })
  })

  it('treats a property called $ref or $id as a property', () => {
    const root = schema({
      $id: 'https://example.com/root.json',
      properties: {
        $ref: { type: 'string', title: 'a property called $ref' },
        $id: { type: 'integer', title: 'a property called $id' },
        $anchor: { type: 'boolean', title: 'a property called $anchor' },
        link: { $ref: '#/properties/$ref' },
        nested: { properties: { $ref: { $ref: '#/properties/$id' } } },
      },
    })
    const registry = createRegistry(root)
    const properties = dig(registry.root, 'properties')

    expect(dig(properties, '$ref')).toEqual({ type: 'string', title: 'a property called $ref' })
    expect(dig(properties, '$id')).toEqual({ type: 'integer', title: 'a property called $id' })
    expect(dig(properties, '$anchor')).toEqual(dig(root, 'properties', '$anchor'))
    expect(dig(properties, 'link', '$ref')).toBe('https://example.com/root.json#/properties/$ref')
    expect(registry.resolve(dig(properties, 'link', '$ref') as string)).toBe(
      dig(properties, '$ref'),
    )
    expect(dig(properties, 'nested', 'properties', '$ref', '$ref')).toBe(
      'https://example.com/root.json#/properties/$id',
    )
  })

  it('makes references absolute even when they cannot be resolved', () => {
    const registry = createRegistry(schema({ properties: { a: { $ref: 'missing.json#/x' } } }))
    const ref = dig(registry.root, 'properties', 'a', '$ref') as string

    expect(ref).not.toBe('missing.json#/x')
    expect(new URL(ref).hash).toBe('#/x')
    expect(registry.resolve(ref)).toBeUndefined()
  })

  it('keeps a prepared schema meaningful outside the document it came from', () => {
    const registry = createRegistry(schema({ $defs: { id: { title: 'id of the root' } } }), {
      'a/one.json': schema({
        properties: { id: { $ref: '#/$defs/id' }, two: { $ref: 'two.json' } },
        $defs: { id: { title: 'id of one' } },
      }),
      'a/two.json': schema({ title: 'two' }),
    })
    // What a merge does: lift subschemas out of their document into a new object.
    const lifted = { allOf: [dig(registry.resolve('a/one.json'), 'properties')] }

    expect(registry.resolve(dig(lifted, 'allOf', 0, 'id', '$ref') as string)).toEqual({
      title: 'id of one',
    })
    expect(registry.resolve(dig(lifted, 'allOf', 0, 'two', '$ref') as string)).toEqual({
      title: 'two',
    })
  })

  it('rewrites array-form items to prefixItems, and additionalItems to items', () => {
    const registry = createRegistry(
      schema({
        type: 'array',
        items: [{ type: 'string' }, { type: 'number' }],
        additionalItems: { type: 'boolean' },
      }),
    )

    expect(registry.root).toStrictEqual({
      type: 'array',
      prefixItems: [{ type: 'string' }, { type: 'number' }],
      items: { type: 'boolean' },
    })
  })

  it('rewrites array-form items that have no additionalItems', () => {
    const open = createRegistry(schema({ items: [{ type: 'string' }] }))
    const closed = createRegistry(schema({ items: [{ type: 'string' }], additionalItems: false }))

    expect(open.root).toStrictEqual({ prefixItems: [{ type: 'string' }] })
    expect(closed.root).toStrictEqual({ prefixItems: [{ type: 'string' }], items: false })
  })

  it('leaves items alone when it is one schema', () => {
    const list = schema({ items: { type: 'string' }, additionalItems: false })
    const tuple = schema({ prefixItems: [{ type: 'string' }], items: { type: 'number' } })

    expect(createRegistry(list).root).toStrictEqual(list)
    expect(createRegistry(tuple).root).toStrictEqual(tuple)
  })

  it('splits dependencies into dependentRequired and dependentSchemas', () => {
    const registry = createRegistry(
      schema({
        dependencies: {
          card: ['billing', 'cvc'],
          billing: { required: ['postcode'], properties: { postcode: { $ref: '#/$defs/code' } } },
          never: false,
        },
      }),
    )

    expect(registry.root).toStrictEqual({
      dependentRequired: { card: ['billing', 'cvc'] },
      dependentSchemas: {
        billing: {
          required: ['postcode'],
          properties: { postcode: { $ref: expect.stringMatching(/#\/\$defs\/code$/) } },
        },
        never: false,
      },
    })
  })

  it('adds dependencies to dependentRequired and dependentSchemas that are already there', () => {
    const registry = createRegistry(
      schema({
        dependentRequired: { a: ['b'] },
        dependentSchemas: { c: { minProperties: 2 } },
        dependencies: { d: ['e'], f: { maxProperties: 3 } },
      }),
    )

    expect(registry.root).toStrictEqual({
      dependentRequired: { a: ['b'], d: ['e'] },
      dependentSchemas: { c: { minProperties: 2 }, f: { maxProperties: 3 } },
    })
  })

  it.each([
    [{ minimum: 5, exclusiveMinimum: true }, { exclusiveMinimum: 5 }],
    [{ minimum: 5, exclusiveMinimum: false }, { minimum: 5 }],
    [{ maximum: 9, exclusiveMaximum: true }, { exclusiveMaximum: 9 }],
    [{ maximum: 9, exclusiveMaximum: false }, { maximum: 9 }],
    [{ exclusiveMinimum: true, exclusiveMaximum: false }, {}],
    [
      { minimum: 0, exclusiveMinimum: true, maximum: 1, exclusiveMaximum: true },
      { exclusiveMinimum: 0, exclusiveMaximum: 1 },
    ],
    [
      { minimum: 1, exclusiveMinimum: 0, maximum: 8, exclusiveMaximum: 9 },
      { minimum: 1, exclusiveMinimum: 0, maximum: 8, exclusiveMaximum: 9 },
    ],
  ])('rewrites the draft-04 boolean exclusive bounds of %j', (legacy, modern) => {
    expect(createRegistry(schema({ type: 'number', ...legacy })).root).toStrictEqual({
      type: 'number',
      ...modern,
    })
  })

  it('rewrites legacy forms at every depth', () => {
    const registry = createRegistry(
      schema({
        properties: {
          a: { allOf: [{ items: [{ minimum: 1, exclusiveMinimum: true }] }] },
        },
        dependencies: { a: { dependencies: { b: ['c'] } } },
      }),
    )

    expect(registry.root).toStrictEqual({
      properties: { a: { allOf: [{ prefixItems: [{ exclusiveMinimum: 1 }] }] } },
      dependentSchemas: { a: { dependentRequired: { b: ['c'] } } },
    })
  })

  it('returns pointer targets rewritten and with absolute references', () => {
    const root = schema({
      $id: 'https://example.com/root.json',
      items: [{ $ref: 'first.json' }, { items: [{ $ref: '#/items/0' }], additionalItems: false }],
      definitions: { x: { dependencies: { a: ['b'], c: { $ref: 'c.json' } } } },
      components: { schemas: { Pet: { maximum: 3, exclusiveMaximum: true, $ref: 'animal.json' } } },
    })
    const registry = createRegistry(root)

    expect(registry.resolve('#/items/0')).toStrictEqual({ $ref: 'https://example.com/first.json' })
    expect(registry.resolve('#/items/1')).toStrictEqual({
      prefixItems: [{ $ref: 'https://example.com/root.json#/items/0' }],
      items: false,
    })
    expect(registry.resolve('#/definitions/x')).toStrictEqual({
      dependentRequired: { a: ['b'] },
      dependentSchemas: { c: { $ref: 'https://example.com/c.json' } },
    })
    expect(registry.resolve('#/components/schemas/Pet')).toStrictEqual({
      exclusiveMaximum: 3,
      $ref: 'https://example.com/animal.json',
    })
    // A reference keeps pointing at the place in the document as it was written.
    expect(registry.resolve('https://example.com/root.json#/items/0')).toBe(
      dig(registry.root, 'prefixItems', 0),
    )
  })

  it('keeps the meaning of the legacy forms', () => {
    const legacy = schema({
      type: 'object',
      properties: {
        tuple: {
          type: 'array',
          items: [{ type: 'string' }, { type: 'number' }],
          additionalItems: { type: 'boolean' },
        },
        closed: { type: 'array', items: [{ type: 'string' }], additionalItems: false },
        open: { type: 'array', items: [{ type: 'string' }] },
        list: { type: 'array', items: { type: 'string' }, additionalItems: false },
      },
      dependencies: { card: ['billing'], billing: { required: ['postcode'] } },
    })
    const instances = [
      {},
      { tuple: ['a', 1] },
      { tuple: ['a', 1, true, false] },
      { tuple: ['a', 1, 'x'] },
      { tuple: [1] },
      { tuple: ['a', 'b'] },
      { closed: ['a'] },
      { closed: ['a', 'b'] },
      { closed: [] },
      { closed: [1] },
      { open: ['a', 1, null] },
      { open: [1] },
      { list: ['a', 'b', 'c'] },
      { list: ['a', 1] },
      { card: 1 },
      { card: 1, billing: {} },
      { card: 1, billing: {}, postcode: 'x' },
      { billing: 1 },
      { billing: 1, postcode: 'x' },
    ]
    // Ajv's default class is draft-07, where these forms are current.
    const asWritten = new Ajv({ strict: false }).compile(legacy)
    const asPrepared = createAjv().compile(createRegistry(legacy).root as object)
    const verdicts = instances.map((instance) => asWritten(instance))

    expect(instances.map((instance) => asPrepared(instance))).toEqual(verdicts)
    expect(verdicts.filter(Boolean).length).toBe(9)
  })

  it('leaves everything else as it is', () => {
    const root = schema({
      $schema: 'http://json-schema.org/draft-07/schema#',
      $id: 'relative/root.json',
      $anchor: 'top',
      $comment: 'kept',
      title: 'kept',
      type: ['object', 'null'],
      required: ['a'],
      definitions: { a: { $id: 'a.json', format: 'made-up', 'x-vendor': { $ref: 'kept.json' } } },
      id: 'a draft-04 id is not an identifier here',
      $dynamicRef: '#kept',
      'x-vendor': [1, { two: 2 }],
    })

    expect(createRegistry(root).root).toStrictEqual(root)
  })

  it('does not mutate its inputs', () => {
    const root = schema({
      $id: 'https://example.com/root.json',
      $ref: 'a.json',
      items: [{ $ref: '#/definitions/x' }],
      additionalItems: { $ref: 'b.json#/items/0' },
      dependencies: { a: ['b'], c: { $ref: '#top' } },
      dependentRequired: { d: ['e'] },
      definitions: { x: { $anchor: 'top', minimum: 1, exclusiveMinimum: true } },
      enum: [{ $ref: 'data.json' }],
    })
    const a = schema({ $defs: { inner: { $id: 'inner.json', $ref: '#/$defs/missing' } } })
    const b = schema({ $id: 'https://example.com/b.json', items: [{ maximum: 2 }] })
    const record = deepFreeze({ 'a.json': a, 'unused.json': schema({ items: [true] }) })
    const list = deepFreeze([b, schema({ $id: 'https://example.com/c.json', items: [false] })])
    const before = JSON.stringify([root, record, list])

    for (const schemas of [record, list, undefined]) {
      const registry = createRegistry(root, schemas)
      const { targets } = followReferences(registry)
      for (const ref of [...targets.keys(), 'inner.json', 'c.json', 'unused.json', 'nowhere']) {
        registry.resolve(ref)
      }
      walkSchema(root, () => {})
    }

    expect(Object.isFrozen(dig(root, 'items'))).toBe(true)
    expect(JSON.stringify([root, record, list])).toBe(before)
  })

  it('returns the same object for the same reference', () => {
    const root = schema({
      $id: 'https://example.com/root.json',
      properties: { a: { $ref: '#/$defs/a' } },
      items: [{ title: 'first' }],
      dependencies: { a: { title: 'dependency' } },
      $defs: { a: { $anchor: 'a', title: 'a' }, 'b c': { title: 'b c' } },
    })
    const other = schema({ $id: 'https://example.com/canonical.json', $defs: { x: {} } })
    const registry = createRegistry(root, { 'alias.json': other })

    for (const ref of ['#', '#/$defs/a', '#a', 'alias.json', 'alias.json#/$defs/x', '#/items/0']) {
      expect(registry.resolve(ref)).toBeDefined()
      expect(registry.resolve(ref)).toBe(registry.resolve(ref))
    }
    // However a place is referred to, there is one prepared object for it.
    expect(registry.resolve('#')).toBe(registry.root)
    expect(registry.resolve('https://example.com/root.json#/$defs/a')).toBe(
      dig(registry.root, '$defs', 'a'),
    )
    expect(registry.resolve('#a')).toBe(dig(registry.root, '$defs', 'a'))
    expect(registry.resolve('#/$defs/b%20c')).toBe(registry.resolve('#/$defs/b c'))
    expect(registry.resolve('#/items/0')).toBe(dig(registry.root, 'prefixItems', 0))
    expect(registry.resolve('#/dependencies/a')).toBe(dig(registry.root, 'dependentSchemas', 'a'))
    expect(registry.resolve('https://example.com/canonical.json')).toBe(
      registry.resolve('alias.json'),
    )
    expect(registry.resolve('alias.json#/$defs/x')).toBe(
      dig(registry.resolve('alias.json'), '$defs', 'x'),
    )
  })

  it('keeps the registries of two calls apart', () => {
    const root = schema({ $defs: { a: { title: 'a' } } })
    const first = createRegistry(root)
    const second = createRegistry(root)

    expect(first.root).toEqual(second.root)
    expect(first.root).not.toBe(second.root)
    expect(first.resolve('#/$defs/a')).not.toBe(second.resolve('#/$defs/a'))
  })

  it('prepares one schema object apart for each base URI it is used under', () => {
    // One object, shared by two documents: its reference means something else in each.
    const shared = deepFreeze({ $ref: '#/$defs/id' })
    const registry = createRegistry(schema({}), [
      schema({
        $id: 'https://example.com/user.json',
        properties: { id: shared },
        $defs: { id: { title: 'id of a user' } },
      }),
      schema({
        $id: 'https://example.com/post.json',
        properties: { id: shared },
        $defs: { id: { title: 'id of a post' } },
      }),
    ])
    const target = (document: string) =>
      registry.resolve(dig(registry.resolve(document), 'properties', 'id', '$ref') as string)

    expect(target('https://example.com/user.json')).toEqual({ title: 'id of a user' })
    expect(target('https://example.com/post.json')).toEqual({ title: 'id of a post' })
  })

  it('reads a registered document only when a reference needs it, and prepares it once', () => {
    let reads = 0
    const big = new Proxy(
      { $id: 'https://example.com/big.json', $defs: { part: { title: 'part' } } } as JSONSchema,
      {
        ownKeys(target) {
          reads += 1
          return Reflect.ownKeys(target)
        },
      },
    )
    const small = schema({ $id: 'https://example.com/small.json', title: 'small' })
    const registry = createRegistry(schema({ $ref: 'https://example.com/small.json' }), [
      big,
      small,
    ])

    expect(registry.resolve('https://example.com/small.json')).toEqual(small)
    // A pointer target is prepared without the rest of its document.
    expect(registry.resolve('https://example.com/big.json#/$defs/part')).toEqual({ title: 'part' })
    expect(reads).toBe(0)

    const whole = registry.resolve('https://example.com/big.json')
    const readsToPrepare = reads
    expect(readsToPrepare).toBeGreaterThan(0)
    expect(dig(whole, '$defs', 'part')).toBe(
      registry.resolve('https://example.com/big.json#/$defs/part'),
    )
    expect(registry.resolve('https://example.com/big.json')).toBe(whole)
    expect(registry.resolve('https://example.com/unknown.json')).toBeUndefined()
    expect(reads).toBe(readsToPrepare)
  })
})

describe('createRegistry: robustness', () => {
  it('does not hang on a schema that refers to itself', () => {
    const tree = schema({
      $id: 'https://example.com/tree.json',
      type: 'object',
      properties: {
        children: { type: 'array', items: { $ref: '#' } },
        parent: { $ref: 'https://example.com/tree.json' },
        first: { $ref: '#/properties/children/items' },
      },
    })
    const registry = createRegistry(tree)
    const { targets, entered } = followReferences(registry)

    expect(registry.resolve(dig(registry.root, 'properties', 'parent', '$ref') as string)).toBe(
      registry.root,
    )
    expect([...targets.values()]).toEqual([
      registry.root,
      dig(registry.root, 'properties', 'children', 'items'),
    ])
    expect(entered.size).toBe(2)
  })

  it('does not hang on documents that refer to each other', () => {
    const registry = createRegistry(
      schema({ $id: 'https://example.com/a.json', properties: { b: { $ref: 'b.json' } } }),
      [
        schema({
          $id: 'https://example.com/b.json',
          properties: { c: { $ref: 'c.json#/$defs/c' } },
        }),
        schema({
          $id: 'https://example.com/c.json',
          $defs: { c: { properties: { a: { $ref: 'a.json' }, c: { $ref: '#/$defs/c' } } } },
        }),
      ],
    )
    const { targets, entered } = followReferences(registry)

    expect([...targets.keys()]).toEqual([
      'https://example.com/b.json',
      'https://example.com/c.json#/$defs/c',
      'https://example.com/a.json',
    ])
    expect([...targets.values()]).not.toContain(undefined)
    expect(entered.size).toBe(3)

    // Going round the cycle keeps returning the same three objects.
    let current = registry.root
    const seen = new Set<JSONSchemaDefinition>()
    for (let step = 0; step < 300; step++) {
      seen.add(current)
      const [ref] = Object.values(dig(current, 'properties') as Record<string, JSONSchema>).map(
        (property) => property.$ref as string,
      )
      current = registry.resolve(ref as string) as JSONSchema
    }
    expect(seen.size).toBe(3)
  })

  it('supports urn: identifiers', () => {
    const root = schema({
      $id: 'urn:example:root',
      properties: {
        local: { $ref: '#/$defs/local' },
        anchored: { $ref: '#here' },
        thing: { $ref: 'urn:example:thing' },
        part: { $ref: 'urn:example:thing#/$defs/part' },
        byUrn: { $ref: 'urn:example:root#/$defs/local' },
      },
      $defs: {
        local: { $anchor: 'here', title: 'local' },
        embedded: { $id: 'urn:example:embedded', title: 'embedded', $ref: '#/$defs/x' },
      },
    })
    const thing = schema({
      $id: 'urn:example:thing',
      title: 'thing',
      $defs: { part: { title: 'part', $ref: '#' } },
    })
    const registry = createRegistry(root, [thing])
    const target = (name: string) =>
      registry.resolve(dig(registry.root, 'properties', name, '$ref') as string)

    expect(dig(registry.root, 'properties', 'local', '$ref')).toBe('urn:example:root#/$defs/local')
    expect(target('local')).toMatchObject({ title: 'local' })
    expect(target('anchored')).toBe(target('local'))
    expect(target('byUrn')).toBe(target('local'))
    expect(target('thing')).toMatchObject({ title: 'thing' })
    expect(target('part')).toMatchObject({ title: 'part', $ref: 'urn:example:thing' })
    expect(registry.resolve('urn:example:root')).toBe(registry.root)
    expect(registry.resolve('urn:example:embedded')).toMatchObject({
      title: 'embedded',
      $ref: 'urn:example:embedded#/$defs/x',
    })
    expect(registry.resolve('urn:example:missing')).toBeUndefined()
    expect(registry.resolve('urn:example:thing#/$defs/missing')).toBeUndefined()
  })

  it('resolves a relative reference under a urn: root like a key of schemas', () => {
    // `URL` cannot resolve these against `urn:…`, with or without a fragment.
    const root = schema({
      $id: 'urn:example:root',
      properties: {
        whole: { $ref: 'common.json' },
        part: { $ref: 'common.json#/$defs/a' },
        nested: { $ref: 'folder/other.json#/$defs/a' },
      },
      $defs: { a: { title: 'a of the root' } },
    })
    const registry = createRegistry(root, {
      'common.json': schema({ $defs: { a: { title: 'a of common', $ref: '#/$defs/b' }, b: {} } }),
      'folder/other.json': schema({ $defs: { a: { title: 'a of other', $ref: 'next.json' } } }),
      'folder/next.json': schema({ title: 'next' }),
    })
    const target = (name: string) =>
      registry.resolve(dig(registry.root, 'properties', name, '$ref') as string)

    expect(target('whole')).toBe(registry.resolve('common.json'))
    expect(target('part')).toMatchObject({ title: 'a of common' })
    expect(registry.resolve(dig(target('part'), '$ref') as string)).toEqual({})
    expect(target('nested')).toMatchObject({ title: 'a of other' })
    expect(registry.resolve(dig(target('nested'), '$ref') as string)).toEqual({ title: 'next' })
    expect(registry.resolve('#/$defs/a')).toEqual({ title: 'a of the root' })
  })

  it('resolves a relative reference inside a urn: document like a key of schemas', () => {
    const root = schema({ $id: 'https://example.com/schemas/root.json' })
    const registry = createRegistry(root, {
      'urn:example:thing': schema({
        properties: { a: { $ref: 'other.json#/$defs/a' }, b: { $ref: '#/$defs/b' } },
        $defs: { b: { title: 'b of the thing' } },
      }),
      'other.json': schema({ $defs: { a: { title: 'a of other' } } }),
    })
    const thing = registry.resolve('urn:example:thing')

    expect(dig(thing, 'properties', 'a', '$ref')).toBe(
      'https://example.com/schemas/other.json#/$defs/a',
    )
    expect(registry.resolve(dig(thing, 'properties', 'a', '$ref') as string)).toEqual({
      title: 'a of other',
    })
    expect(dig(thing, 'properties', 'b', '$ref')).toBe('urn:example:thing#/$defs/b')
    expect(registry.resolve(dig(thing, 'properties', 'b', '$ref') as string)).toEqual({
      title: 'b of the thing',
    })
  })

  it('ignores white space around a reference', () => {
    const registry = createRegistry(
      schema({
        $id: 'urn:example:root',
        properties: { a: { $ref: ' #/$defs/a ' }, b: { $ref: '\n#here\t' } },
        $defs: { a: { $anchor: 'here', title: 'a' } },
      }),
    )

    expect(dig(registry.root, 'properties', 'a', '$ref')).toBe('urn:example:root#/$defs/a')
    expect(registry.resolve(' #/$defs/a ')).toBe(dig(registry.root, '$defs', 'a'))
    expect(registry.resolve(dig(registry.root, 'properties', 'b', '$ref') as string)).toBe(
      dig(registry.root, '$defs', 'a'),
    )
  })

  it('returns undefined for a reference it cannot resolve, without guessing', () => {
    const root = schema({
      $id: 'https://example.com/root.json',
      $defs: { id: { title: 'local id' } },
    })
    const registry = createRegistry(root, {
      'known.json': schema({ $defs: { other: {} } }),
    })

    for (const ref of [
      'unknown.json',
      'unknown.json#/$defs/id',
      'https://elsewhere.example/root.json#/$defs/id',
      'known.json#/$defs/id',
      'known.json#id',
      '#id',
      '#/$defs/ID',
      'http://json-schema.org/draft-07/schema#',
    ]) {
      expect(registry.resolve(ref)).toBeUndefined()
    }
  })

  it('never throws on a malformed reference, key or $id', () => {
    const malformed = [
      'http://[bad',
      'http://exa mple.com/x',
      '//[',
      'https://',
      '%',
      '#%zz',
      '\u0000',
    ]
    const root = schema({
      $id: 'http://[bad',
      allOf: malformed.map(($ref) => ({ $ref })),
      $defs: { odd: { $id: 'http://[worse', $anchor: '%zz', $ref: '#/$defs/x' } },
    })
    const registry = createRegistry(
      root,
      Object.fromEntries(malformed.map((key) => [key, schema({ $id: key, title: key })])),
    )

    for (const ref of [...malformed, ...followReferences(registry).targets.keys()]) {
      expect(() => registry.resolve(ref)).not.toThrow()
    }
    for (const ref of [undefined, null, 42, {}, Symbol('ref')]) {
      expect(registry.resolve(ref as unknown as string)).toBeUndefined()
    }
    // A malformed URI still matches the same text.
    expect(registry.resolve('http://[bad')).toBe(registry.root)
    expect(registry.resolve('http://[bad#/$defs/odd')).toMatchObject({
      $ref: 'http://[worse#/$defs/x',
    })
    expect(registry.resolve('http://exa mple.com/x')).toMatchObject({
      title: 'http://exa mple.com/x',
    })
  })

  it('leaves malformed keyword values as they are', () => {
    const root = schema({
      $id: 5,
      $ref: null,
      $anchor: {},
      not: null,
      items: 'nope',
      additionalItems: 0,
      prefixItems: null,
      allOf: { $ref: 5 },
      anyOf: [null, 3, 'nope', []],
      properties: null,
      patternProperties: [1],
      $defs: 'nope',
      dependencies: null,
      dependentSchemas: { a: null, b: ['c'] },
      exclusiveMinimum: 'nope',
    })
    const registry = createRegistry(root, { 'a.json': null, 'b.json': 7 } as never)

    expect(registry.root).toStrictEqual(root)
    expect(registry.resolve('a.json')).toBeUndefined()
    expect(registry.resolve('b.json#/x')).toBeUndefined()
    expect(registry.resolve('#/anyOf/0')).toBeUndefined()
    expect(() => createRegistry(null as never, null as never).resolve('#')).not.toThrow()
    expect(() => walkSchema(null as never, () => {})).not.toThrow()
  })

  it('keeps a keyword or a property called __proto__ as an ordinary one', () => {
    // As `JSON.parse` gives it: an own property, not the prototype.
    const root = schema(
      JSON.parse(
        '{"properties":{"__proto__":{"$ref":"#/$defs/a"},"b":{}},"$defs":{"a":{"title":"a"}},"__proto__":{"$ref":"x"}}',
      ),
    )
    const registry = createRegistry(root)
    const properties = dig(registry.root, 'properties') as object
    const property = Object.getOwnPropertyDescriptor(properties, '__proto__')?.value

    expect(Object.getPrototypeOf(registry.root)).toBe(Object.prototype)
    expect(Object.getPrototypeOf(properties)).toBe(Object.prototype)
    expect(Object.keys(properties)).toEqual(['__proto__', 'b'])
    expect(registry.resolve('#/properties/__proto__')).toBe(property)
    expect(registry.resolve(dig(property, '$ref') as string)).toEqual({ title: 'a' })
    // At the level of the schema it is an unknown keyword, and its value is data.
    expect(Object.getOwnPropertyDescriptor(registry.root, '__proto__')?.value).toEqual({
      $ref: 'x',
    })
    expect(dig(registry.root, '$ref')).toBeUndefined()
  })

  it('accepts boolean schemas', () => {
    const everything = createRegistry(true, { 'never.json': false })
    const nested = createRegistry(
      schema({ properties: { yes: true, no: false }, additionalProperties: false }),
    )

    expect(everything.root).toBe(true)
    expect(everything.resolve('#')).toBe(true)
    expect(everything.resolve('never.json')).toBe(false)
    expect(everything.resolve('never.json#/properties')).toBeUndefined()
    expect(nested.root).toStrictEqual({
      properties: { yes: true, no: false },
      additionalProperties: false,
    })
    expect(nested.resolve('#/properties/yes')).toBe(true)
    expect(nested.resolve('#/properties/no')).toBe(false)
  })

  it('works when resolve is passed around on its own', () => {
    const { resolve } = createRegistry(schema({ $defs: { a: { title: 'a' } } }))

    expect(resolve('#/$defs/a')).toEqual({ title: 'a' })
  })
})

describe('createRegistry: checked against Ajv', () => {
  it('agrees with Ajv on the target of every reference in a set of documents', () => {
    const order = schema({
      $id: 'https://example.com/schemas/order.json',
      title: 'order',
      properties: {
        id: { $ref: 'common.json#/$defs/id' },
        customer: { $ref: 'customer.json' },
        lines: { type: 'array', items: { $ref: '#/$defs/line' } },
        total: { $ref: 'types/money.json#amount' },
        note: { $ref: '#note' },
        parent: { $ref: '#' },
      },
      $defs: {
        line: {
          title: 'order line',
          properties: {
            sku: { $ref: 'common.json#/$defs/sku~1code' },
            price: { $ref: 'types/money.json' },
          },
        },
        note: { $anchor: 'note', title: 'order note' },
        id: { title: 'not this one: id of the order' },
      },
    })
    const others = [
      schema({
        $id: 'https://example.com/schemas/common.json',
        title: 'common',
        $defs: {
          id: { title: 'common id' },
          'sku/code': { title: 'sku code' },
          email: { $anchor: 'email', title: 'email' },
        },
      }),
      schema({
        $id: 'https://example.com/schemas/customer.json',
        title: 'customer',
        properties: {
          id: { $ref: 'common.json#/$defs/id' },
          email: { $ref: 'common.json#email' },
          address: { $ref: '#/$defs/address' },
          orders: { type: 'array', items: { $ref: 'order.json' } },
        },
        $defs: {
          address: {
            $id: 'address.json',
            title: 'address',
            properties: { country: { $ref: '#/$defs/country' }, owner: { $ref: 'customer.json' } },
            $defs: { country: { title: 'country' } },
          },
          id: { title: 'not this one: id of the customer' },
        },
      }),
      schema({
        $id: 'https://example.com/schemas/types/money.json',
        title: 'money',
        properties: { amount: { $ref: '#amount' }, currency: { $ref: '../common.json#/$defs/id' } },
        $defs: { amount: { $anchor: 'amount', title: 'amount' } },
      }),
    ]
    const ajv = createAjv([order, ...others])
    const { targets } = followReferences(createRegistry(order, others))
    const titles = [...targets].map(([ref, target]) => [ref, dig(target, 'title')])

    expect(titles).toEqual(
      [...targets.keys()].map((ref) => [ref, dig(ajv.getSchema(ref)?.schema, 'title')]),
    )
    expect(titles.map(([, title]) => title).sort()).toEqual([
      'address',
      'amount',
      'common id',
      'country',
      'customer',
      'email',
      'money',
      'order',
      'order line',
      'order note',
      'sku code',
    ])
  })

  interface Case {
    name: string
    root: JSONSchema
    schemas?: Record<string, JSONSchema>
    valid: unknown[]
    invalid: unknown[]
    /**
     * Ajv 8 overflows its stack when a schema with an `$id` refers to its own
     * definitions by pointer, so these are checked without it.
     */
    ajvOverflows?: true
  }

  // After the reference tests of the JSON Schema Test Suite (ref, refRemote, anchor),
  // with the verdicts given there.
  const cases: Case[] = [
    {
      name: 'a pointer to a property',
      root: schema({ properties: { foo: { type: 'integer' }, bar: { $ref: '#/properties/foo' } } }),
      valid: [{ bar: 3 }],
      invalid: [{ bar: true }],
    },
    {
      name: 'a pointer into an array',
      root: schema({ prefixItems: [{ type: 'integer' }, { $ref: '#/prefixItems/0' }] }),
      valid: [[1, 2]],
      invalid: [[1, 'foo']],
    },
    {
      name: 'escaped pointers',
      root: schema({
        $defs: {
          'tilde~field': { type: 'integer' },
          'slash/field': { type: 'integer' },
          'percent%field': { type: 'integer' },
        },
        properties: {
          tilde: { $ref: '#/$defs/tilde~0field' },
          slash: { $ref: '#/$defs/slash~1field' },
          percent: { $ref: '#/$defs/percent%25field' },
        },
      }),
      valid: [{ tilde: 1 }, { slash: 1 }, { percent: 1 }],
      invalid: [{ tilde: 'a' }, { slash: 'a' }, { percent: 'a' }],
    },
    {
      name: 'a reference to a reference',
      root: schema({
        $defs: { a: { type: 'integer' }, b: { $ref: '#/$defs/a' }, c: { $ref: '#/$defs/b' } },
        $ref: '#/$defs/c',
      }),
      valid: [5],
      invalid: ['a'],
    },
    {
      name: 'keywords next to a reference',
      root: schema({
        $defs: { reffed: { type: 'array' } },
        properties: { foo: { $ref: '#/$defs/reffed', maxItems: 2 } },
      }),
      valid: [{ foo: [] }],
      invalid: [{ foo: [1, 2, 3] }, { foo: 'string' }],
    },
    {
      name: 'a property called $ref that holds a reference',
      root: schema({
        properties: { $ref: { $ref: '#/$defs/is-string' } },
        $defs: { 'is-string': { type: 'string' } },
      }),
      valid: [{ $ref: 'a' }],
      invalid: [{ $ref: 2 }],
    },
    {
      name: 'a reference to a boolean schema',
      root: schema({
        properties: { yes: { $ref: '#/$defs/yes' }, no: { $ref: '#/$defs/no' } },
        $defs: { yes: true, no: false },
      }),
      valid: [{ yes: 1 }],
      invalid: [{ no: 1 }],
    },
    {
      name: 'relative references under a relative $id',
      root: schema({
        $id: 'http://example.com/schema-relative-uri-defs1.json',
        properties: {
          foo: {
            $id: 'schema-relative-uri-defs2.json',
            $defs: { inner: { properties: { bar: { type: 'string' } } } },
            $ref: '#/$defs/inner',
          },
        },
        $ref: 'schema-relative-uri-defs2.json',
      }),
      valid: [{ foo: { bar: 'a' }, bar: 'a' }],
      invalid: [
        { foo: { bar: 1 }, bar: 'a' },
        { foo: { bar: 'a' }, bar: 1 },
      ],
      ajvOverflows: true,
    },
    {
      name: 'an $id resolved against the nearest parent, not the root',
      root: schema({
        $id: 'http://example.com/a.json',
        $defs: {
          x: {
            $id: 'http://example.com/b/c.json',
            not: { $defs: { y: { $id: 'd.json', type: 'number' } } },
          },
        },
        allOf: [{ $ref: 'http://example.com/b/d.json' }],
      }),
      valid: [1],
      invalid: ['a'],
    },
    {
      name: 'an $id next to a $ref',
      root: schema({
        $id: 'https://example.com/draft2020-12/ref-and-id1/base.json',
        $ref: 'int.json',
        $defs: {
          bigint: { $id: 'int.json', maximum: 10 },
          smallint: { $id: '/draft2020-12/ref-and-id1-int.json', maximum: 2 },
        },
      }),
      valid: [5],
      invalid: [50],
    },
    {
      name: 'an $id and an $anchor next to a $ref',
      root: schema({
        $id: 'https://example.com/draft2020-12/ref-and-id2/base.json',
        $ref: '#bigint',
        $defs: {
          bigint: { $anchor: 'bigint', maximum: 10 },
          smallint: {
            $id: 'https://example.com/draft2020-12/ref-and-id2/',
            $anchor: 'bigint',
            maximum: 2,
          },
        },
      }),
      valid: [5],
      invalid: [50],
    },
    {
      name: 'a urn: $id that the schema refers to',
      root: schema({
        $id: 'urn:uuid:deadbeef-1234-00ff-ff00-4321feebdaed',
        minimum: 30,
        properties: { foo: { $ref: 'urn:uuid:deadbeef-1234-00ff-ff00-4321feebdaed' } },
      }),
      valid: [{ foo: 37 }],
      invalid: [{ foo: 12 }],
    },
    {
      name: 'a urn: base with a pointer',
      root: schema({
        $id: 'urn:uuid:deadbeef-1234-ffff-ffff-4321feebdaed',
        properties: {
          foo: { $ref: '#/$defs/bar' },
          baz: { $ref: 'urn:uuid:deadbeef-1234-ffff-ffff-4321feebdaed#/$defs/bar' },
        },
        $defs: { bar: { type: 'string' } },
      }),
      valid: [{ foo: 'bar', baz: 'bar' }],
      invalid: [{ foo: 12 }, { baz: 12 }],
    },
    {
      name: 'a urn: base with an anchor',
      root: schema({
        $id: 'urn:uuid:deadbeef-1234-ff00-00ff-4321feebdaed',
        properties: { foo: { $ref: 'urn:uuid:deadbeef-1234-ff00-00ff-4321feebdaed#something' } },
        $defs: { bar: { $anchor: 'something', type: 'string' } },
      }),
      valid: [{ foo: 'bar' }],
      invalid: [{ foo: 12 }],
    },
    {
      name: 'a pointer inside an embedded urn: resource',
      root: schema({
        $ref: 'urn:uuid:deadbeef-4321-ffff-ffff-1234feebdaed',
        $defs: {
          foo: {
            $id: 'urn:uuid:deadbeef-4321-ffff-ffff-1234feebdaed',
            $defs: { bar: { type: 'string' } },
            $ref: '#/$defs/bar',
          },
        },
      }),
      valid: ['bar'],
      invalid: [12],
      ajvOverflows: true,
    },
    {
      name: 'a reference to the schema in "if"',
      root: schema({
        $ref: 'http://example.com/ref/if',
        if: { $id: 'http://example.com/ref/if', type: 'integer' },
      }),
      valid: [12],
      invalid: ['foo'],
    },
    {
      name: 'a reference that is an absolute path',
      root: schema({
        $id: 'http://example.com/ref/absref.json',
        $defs: {
          a: { $id: 'http://example.com/ref/absref/foobar.json', type: 'number' },
          b: { $id: 'http://example.com/absref/foobar.json', type: 'string' },
        },
        $ref: '/absref/foobar.json',
      }),
      valid: ['foo'],
      invalid: [12],
    },
    {
      name: 'empty tokens in a pointer',
      root: schema({
        $defs: { '': { $defs: { '': { type: 'number' } } } },
        allOf: [{ $ref: '#/$defs//$defs/' }],
      }),
      valid: [1],
      invalid: ['a'],
    },
    {
      name: 'an anchor under a changed base URI',
      root: schema({
        $id: 'http://localhost:1234/draft2020-12/root',
        $ref: 'http://localhost:1234/draft2020-12/nested.json#foo',
        $defs: {
          A: { $id: 'nested.json', $defs: { B: { $anchor: 'foo', type: 'integer' } } },
        },
      }),
      valid: [1],
      invalid: ['a'],
    },
    {
      name: 'the same anchor in two resources',
      root: schema({
        $id: 'http://localhost:1234/draft2020-12/foobar',
        $defs: {
          A: {
            $id: 'child1',
            allOf: [
              { $id: 'child2', $anchor: 'my_anchor', type: 'number' },
              { $anchor: 'my_anchor', type: 'string' },
            ],
          },
        },
        $ref: 'child1#my_anchor',
      }),
      valid: ['a'],
      invalid: [1],
    },
    {
      name: 'a base URI changed to a folder',
      root: schema({
        $id: 'http://localhost:1234/draft2020-12/',
        items: { $id: 'baseUriChange/', items: { $ref: 'folderInteger.json' } },
      }),
      schemas: {
        'http://localhost:1234/draft2020-12/baseUriChange/folderInteger.json': schema({
          type: 'integer',
        }),
        'http://localhost:1234/draft2020-12/folderInteger.json': schema({ type: 'string' }),
      },
      valid: [[[1]]],
      invalid: [[['a']]],
    },
    {
      name: 'a base URI changed to a folder inside a definition',
      root: schema({
        $id: 'http://localhost:1234/draft2020-12/scope_change_defs1.json',
        type: 'object',
        properties: { list: { $ref: 'baseUriChangeFolder/' } },
        $defs: {
          baz: {
            $id: 'baseUriChangeFolder/',
            type: 'array',
            items: { $ref: 'folderInteger.json' },
          },
        },
      }),
      schemas: {
        'http://localhost:1234/draft2020-12/baseUriChangeFolder/folderInteger.json': schema({
          type: 'integer',
        }),
      },
      valid: [{ list: [1] }],
      invalid: [{ list: ['a'] }],
    },
    {
      name: '"#" inside another document',
      root: schema({
        $id: 'http://localhost:1234/draft2020-12/object',
        type: 'object',
        properties: { name: { $ref: 'name-defs.json#/$defs/orNull' } },
      }),
      schemas: {
        'http://localhost:1234/draft2020-12/name-defs.json': schema({
          $defs: { orNull: { anyOf: [{ type: 'null' }, { $ref: '#' }] } },
          type: 'string',
        }),
      },
      valid: [{ name: 'foo' }, { name: null }],
      invalid: [{ name: { name: null } }],
    },
    {
      name: 'another document that refers to its own definitions',
      root: schema({
        $id: 'http://localhost:1234/draft2020-12/schema-remote-ref-ref-defs1.json',
        $ref: 'ref-and-defs.json',
      }),
      schemas: {
        'http://localhost:1234/draft2020-12/ref-and-defs.json': schema({
          $id: 'http://localhost:1234/draft2020-12/ref-and-defs.json',
          $defs: { inner: { properties: { bar: { type: 'string' } } } },
          $ref: '#/$defs/inner',
        }),
      },
      valid: [{ bar: 'a' }],
      invalid: [{ bar: 1 }],
    },
    {
      name: 'documents without an $id, which resolve against the URI they were registered under',
      root: schema({
        $id: 'http://localhost:1234/draft2020-12/some-id',
        properties: { name: { $ref: 'nested/foo-ref-string.json' } },
      }),
      schemas: {
        'http://localhost:1234/draft2020-12/nested/foo-ref-string.json': schema({
          type: 'object',
          properties: { foo: { $ref: 'string.json' } },
        }),
        'http://localhost:1234/draft2020-12/nested/string.json': schema({ type: 'string' }),
        'http://localhost:1234/draft2020-12/string.json': schema({ type: 'number' }),
      },
      valid: [{ name: { foo: 'a' } }],
      invalid: [{ name: { foo: 1 } }],
    },
    {
      name: 'an anchor that another document refers to in itself',
      root: schema({
        $ref: 'http://localhost:1234/draft2020-12/locationIndependentIdentifier.json#/$defs/refToInteger',
      }),
      schemas: {
        'http://localhost:1234/draft2020-12/locationIndependentIdentifier.json': schema({
          $defs: { refToInteger: { $ref: '#foo' }, A: { $anchor: 'foo', type: 'integer' } },
        }),
      },
      valid: [1],
      invalid: ['foo'],
    },
  ]

  it.each(cases)('validates as the Test Suite says: $name', (testCase) => {
    const { root, schemas = {}, valid, invalid } = testCase
    const registry = createRegistry(root, schemas)
    // Every reference replaced by what the registry resolved it to: no `$ref` is left.
    const validators = [createAjv().compile(inline(registry, registry.root) as object)]
    if (!testCase.ajvOverflows) {
      // The schema as it was written, with Ajv doing the resolving.
      const ajv = createAjv()
      for (const [uri, document] of Object.entries(schemas)) ajv.addSchema(document, uri)
      validators.push(ajv.compile(root))
    }

    for (const validate of validators) {
      for (const instance of valid) expect(validate(instance)).toBe(true)
      for (const instance of invalid) expect(validate(instance)).toBe(false)
    }
  })

  /** One of the meta-schemas that Ajv ships, which it also knows by URI. */
  const metaSchema = (path: string): JSONSchema =>
    schema(
      JSON.parse(
        readFileSync(createRequire(import.meta.url).resolve(`ajv/dist/refs/${path}`), 'utf8'),
      ),
    )

  /** The reference strings differ, relative against absolute. Nothing else may. */
  const withoutRefs = (value: unknown): unknown =>
    JSON.parse(
      JSON.stringify(value, (key, item) =>
        key === '$ref' && typeof item === 'string' ? '' : item,
      ),
    )

  it('resolves every reference in the 2020-12 meta-schemas to what Ajv resolves it to', () => {
    const vocabularies = [
      'applicator',
      'content',
      'core',
      'format-annotation',
      'meta-data',
      'unevaluated',
      'validation',
    ].map((name) => metaSchema(`json-schema-2020-12/meta/${name}.json`))
    const registry = createRegistry(metaSchema('json-schema-2020-12/schema.json'), vocabularies)
    const { targets } = followReferences(registry)
    const ajv = createAjv()

    expect(targets.size).toBe(15)
    for (const [ref, found] of targets) {
      // Ajv looks through a schema that is only a `$ref` with a `default` next to it.
      let target = found
      while (typeof target === 'object' && Object.keys(target).join() === '$ref,default') {
        target = registry.resolve(target.$ref as string)
      }
      expect(withoutRefs(target), ref).toEqual(withoutRefs(ajv.getSchema(ref)?.schema))
    }
  })

  it('resolves every reference in the draft-07 meta-schema, whose $id ends in "#"', () => {
    const registry = createRegistry(metaSchema('json-schema-draft-07.json'))
    const { targets } = followReferences(registry)
    const ajv = new Ajv({ strict: false, logger: false })

    expect(registry.resolve('http://json-schema.org/draft-07/schema#')).toBe(registry.root)
    expect(targets.size).toBe(6)
    for (const [ref, target] of targets) {
      expect(withoutRefs(target), ref).toEqual(withoutRefs(ajv.getSchema(ref)?.schema))
    }
  })
})

describe('walkSchema', () => {
  it('visits every subschema once, with a JSON Pointer to it', () => {
    const visited: [JSONSchema, string][] = []
    walkSchema(everywhere, (node, pointer) => visited.push([node, pointer]))

    expect(visited.map(([, pointer]) => pointer).sort()).toEqual([...everywherePointers].sort())
    expect(visited[0]).toEqual([everywhere, ''])
    for (const [node, pointer] of visited) {
      expect(node).toBe(evaluatePointer(everywhere, pointer))
    }
  })

  it('skips data, lists of property names and boolean schemas', () => {
    const pointers: string[] = []
    walkSchema(
      schema({
        enum: [{ type: 'string' }],
        const: { properties: { a: {} } },
        default: { items: {} },
        examples: [{ not: {} }],
        required: ['a'],
        dependencies: { a: ['b'] },
        dependentRequired: { a: ['b'] },
        'x-unknown': { properties: { a: {} } },
        properties: { a: true, b: false, c: {} },
        additionalProperties: false,
        items: [true, {}],
      }),
      (_, pointer) => pointers.push(pointer),
    )

    expect(pointers).toEqual(['', '/properties/c', '/items/1'])
  })

  it('visits a schema before the schemas inside it', () => {
    const pointers: string[] = []
    walkSchema(schema({ allOf: [{ properties: { a: { not: {} } } }], not: {} }), (_, pointer) =>
      pointers.push(pointer),
    )

    expect(pointers).toEqual([
      '',
      '/allOf/0',
      '/allOf/0/properties/a',
      '/allOf/0/properties/a/not',
      '/not',
    ])
  })

  it('escapes "~" and "/" in a pointer', () => {
    const root = schema({
      properties: { 'a/b': {}, 'c~d': {}, '~1': {}, '': {}, 'e f%': {} },
      patternProperties: { '^/~$': {} },
    })
    const visited = new Map<string, JSONSchema>()
    walkSchema(root, (node, pointer) => visited.set(pointer, node))

    expect([...visited.keys()]).toEqual([
      '',
      '/properties/a~1b',
      '/properties/c~0d',
      '/properties/~01',
      '/properties/',
      '/properties/e f%',
      '/patternProperties/^~1~0$',
    ])
    for (const [pointer, node] of visited) expect(node).toBe(evaluatePointer(root, pointer))
  })

  it('treats a property named like a keyword as a property', () => {
    const pointers: string[] = []
    walkSchema(
      schema({ properties: { items: {}, enum: { not: {} }, properties: { properties: {} } } }),
      (_, pointer) => pointers.push(pointer),
    )

    expect(pointers).toEqual([
      '',
      '/properties/items',
      '/properties/enum',
      '/properties/enum/not',
      '/properties/properties',
    ])
  })

  it('does not follow $ref', () => {
    const pointers: string[] = []
    walkSchema(
      schema({ $ref: '#/$defs/a', $defs: { a: { $ref: '#' } }, items: { $ref: '#/$defs/a' } }),
      (_, pointer) => pointers.push(pointer),
    )

    expect(pointers).toEqual(['', '/$defs/a', '/items'])
  })

  it('does nothing for a boolean schema', () => {
    const pointers: string[] = []
    walkSchema(true, (_, pointer) => pointers.push(pointer))
    walkSchema(false, (_, pointer) => pointers.push(pointer))

    expect(pointers).toEqual([])
  })

  it('gives pointers that resolve to the prepared form of the same subschema', () => {
    const registry = createRegistry(everywhere)
    const prepared = new Set<JSONSchema>()
    walkSchema(registry.root, (node) => prepared.add(node))
    const resolved = new Set<JSONSchemaDefinition | undefined>()
    walkSchema(everywhere, (_, pointer) => resolved.add(registry.resolve(`#${encodeURI(pointer)}`)))

    expect(prepared.size).toBe(everywherePointers.length)
    expect(resolved).toEqual(prepared)
    for (const node of resolved) expect(prepared.has(node as JSONSchema)).toBe(true)
  })
})
