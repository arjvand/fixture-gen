import { describe, expect, it } from 'vitest'
import { z } from 'zod'
import { generateRelational } from '../src/index'
import type { StandardSchemaV1 } from '../src/standard'

const validates = (schema: StandardSchemaV1, value: unknown): boolean => {
  const result = schema['~standard'].validate(value)
  if (result instanceof Promise) throw new Error('expected synchronous validation')
  return result.issues === undefined
}

const User = z.object({
  id: z.string().uuid(),
  name: z.string(),
})

const Post = z.object({
  id: z.string().uuid(),
  userId: z.string().uuid(),
  title: z.string(),
})

describe('generateRelational', () => {
  it('links child records to real parent keys', () => {
    const result = generateRelational(
      { users: User, posts: Post },
      {
        seed: 42,
        counts: { users: 3, posts: 10 },
        relations: {
          'posts.userId': 'users.id',
        },
      },
    )

    expect(result.users).toHaveLength(3)
    expect(result.posts).toHaveLength(10)

    const userIds = new Set(result.users.map((user) => user.id))
    for (const user of result.users) {
      expect(validates(User, user)).toBe(true)
    }
    for (const post of result.posts) {
      expect(validates(Post, post)).toBe(true)
      expect(userIds.has(post.userId)).toBe(true)
    }
  })

  it('is deterministic for a fixed seed', () => {
    const schema = {
      users: User,
      posts: Post,
    }
    const options = {
      seed: 7,
      counts: { users: 3, posts: 5 },
      relations: {
        'posts.userId': 'users.id',
      },
    }

    expect(generateRelational(schema, options)).toEqual(generateRelational(schema, options))
  })

  it('defaults omitted counts to 1', () => {
    const result = generateRelational(
      { users: User, posts: Post },
      {
        seed: 99,
        counts: { posts: 2 },
        relations: {
          'posts.userId': 'users.id',
        },
      },
    )

    expect(result.users).toHaveLength(1)
    expect(result.posts).toHaveLength(2)
    expect(result.posts.every((post) => result.users.some((user) => user.id === post.userId))).toBe(
      true,
    )
  })

  it('throws on invalid relation references', () => {
    expect(() =>
      generateRelational(
        { users: User, posts: Post },
        {
          seed: 1,
          counts: { users: 1, posts: 1 },
          relations: {
            'posts.userId': 'users.missing',
          },
        },
      ),
    ).toThrow(/unknown parent field/i)
  })

  it('throws on cyclic table dependencies', () => {
    const A = z.object({
      id: z.string().uuid(),
      bId: z.string().uuid(),
    })
    const B = z.object({
      id: z.string().uuid(),
      aId: z.string().uuid(),
    })

    expect(() =>
      generateRelational(
        { a: A, b: B },
        {
          seed: 1,
          counts: { a: 1, b: 1 },
          relations: {
            'a.bId': 'b.id',
            'b.aId': 'a.id',
          },
        },
      ),
    ).toThrow(/cycle/i)
  })

  // Relations are applied in the order of their "table.field" keys. That order has to be
  // the same on every machine, so it is a plain comparison of UTF-16 code units and not a
  // locale-aware one (String.prototype.localeCompare follows the locale of the host).
  // Each pair of keys below sorts one way by code units and the other way in English
  // collation, in a setup where the order shows in the output.
  describe('relation order', () => {
    it('sorts an uppercase letter before a lowercase one ("orderId" before "orderedById")', () => {
      const Item = z.object({
        id: z.string().uuid(),
        orderId: z.string().uuid(),
        orderedById: z.string().uuid(),
      })

      const { items } = generateRelational(
        { items: Item },
        {
          seed: 42,
          counts: { items: 4 },
          relations: {
            // Reads the column that the relation below writes, so it has to run second.
            'items.orderedById': 'items.orderId',
            'items.orderId': 'items.id',
          },
        },
      )

      const ids = new Set(items.map((item) => item.id))
      expect(items).toHaveLength(4)
      for (const item of items) {
        expect(ids.has(item.orderId)).toBe(true)
        expect(ids.has(item.orderedById)).toBe(true)
      }
    })

    it('sorts an uppercase letter before an underscore ("parentId" before "parent_ref")', () => {
      const Node = z.object({
        id: z.string().uuid(),
        parentId: z.string().uuid(),
        parent_ref: z.string().uuid(),
      })

      const { nodes } = generateRelational(
        { nodes: Node },
        {
          seed: 7,
          counts: { nodes: 4 },
          relations: {
            'nodes.parent_ref': 'nodes.parentId',
            'nodes.parentId': 'nodes.id',
          },
        },
      )

      const ids = new Set(nodes.map((node) => node.id))
      expect(nodes).toHaveLength(4)
      for (const node of nodes) {
        expect(ids.has(node.parentId)).toBe(true)
        expect(ids.has(node.parent_ref)).toBe(true)
      }
    })

    it('adds foreign keys that generation left out in code-unit order', () => {
      const Order = z.object({ id: z.string().uuid() })
      const Item = z.object({
        id: z.string().uuid(),
        orderedById: z.string().uuid().optional(),
        orderId: z.string().uuid().optional(),
      })

      const { items } = generateRelational(
        { orders: Order, items: Item },
        {
          seed: 1,
          // empty-state leaves optional fields out, so both keys are added by the relations.
          scenario: 'empty-state',
          counts: { orders: 2, items: 3 },
          relations: {
            'items.orderedById': 'orders.id',
            'items.orderId': 'orders.id',
          },
        },
      )

      expect(items).toHaveLength(3)
      for (const item of items) {
        expect(Object.keys(item)).toEqual(['id', 'orderId', 'orderedById'])
      }
    })
  })
})
