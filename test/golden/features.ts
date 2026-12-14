/**
 * Cases for the API-level features (scenarios, custom generators, `generateMany`,
 * `generateRelational`). Every validator suite supplies the same five schemas, written
 * with its own builder, so the same cases run against each validator.
 */
import type { Api, GoldenCase } from './harness'

export interface FeatureSchemas {
  /**
   * A nested object mixing most node kinds. The custom-generator case relies on these
   * paths: `active`, `age`, `status`, `tags.*`, `profile.displayName` and
   * `profile.address.geo`.
   */
  kitchenSink: object
  /** Flat record with required fields only: `id`, `email`, `name`, `age`, `active`, `role`. */
  user: object
  /** `id`, `authorId`, `title`, `views`, `rating`. */
  post: object
  /** `id`, `postId`, `authorId`, `body`. */
  comment: object
  /** `code` is an integer from 1 to 6 and `owner.tag` one of five values, so `unique` retries. */
  ticket: object
}

/** The built-in scenarios. */
export const SCENARIOS = [
  'happy-path',
  'empty-state',
  'boundary-min',
  'boundary-max',
  'invalid',
  'missing-subtree',
] as const

export function featureCases(api: Api, schemas: FeatureSchemas): GoldenCase[] {
  const blog = { users: schemas.user, posts: schemas.post, comments: schemas.comment }

  return [
    ...SCENARIOS.map(
      (scenario): GoldenCase => ({
        id: `scenario/${scenario}`,
        run: (seed) => api.generate(schemas.kitchenSink, { seed, scenario }),
      }),
    ),
    {
      // Field generators built from every method of the path-local PRNG.
      id: 'custom/field-generators',
      run: (seed) =>
        api.generate(schemas.kitchenSink, {
          seed,
          generators: {
            active: ({ prng }) => prng.bool(),
            status: ({ prng }) => prng.pick(['invited', 'suspended']),
            'tags.*': ({ prng }) => `tag-${prng.int(100, 999)}`,
            'profile.displayName': ({ prng }) => `user-${prng.string(6)}`,
            'profile.address.geo': ({ prng }) => [prng.next() * 180 - 90, prng.next() * 360 - 180],
            // Not an integer: the value is rejected and the built-in generator runs.
            age: () => 'not a number',
          },
        }),
    },
    {
      id: 'custom/schema-wide-generator',
      run: (seed) =>
        api.generate(schemas.user, {
          seed,
          generator: ({ node, pathKey, prng }) => {
            if (node.kind === 'boolean') return prng.int(0, 9) < 7
            if (node.kind === 'string' && !node.constraints?.format) {
              return `${pathKey}-${prng.string(5)}`
            }
            return undefined
          },
        }),
    },
    {
      id: 'many/three-records',
      run: (seed) => api.generateMany(schemas.user, 3, { seed }),
    },
    {
      id: 'many/unique-code',
      run: (seed) => api.generateMany(schemas.ticket, 4, { seed, unique: ['code'] }),
    },
    {
      id: 'many/unique-code-and-owner-tag',
      run: (seed) => api.generateMany(schemas.ticket, 4, { seed, unique: ['code', 'owner.tag'] }),
    },
    {
      id: 'relational/blog',
      run: (seed) =>
        api.generateRelational(blog, {
          seed,
          counts: { users: 2, posts: 3, comments: 4 },
          relations: {
            'posts.authorId': 'users.id',
            'comments.postId': 'posts.id',
            'comments.authorId': 'users.id',
          },
        }),
    },
    {
      id: 'relational/default-counts',
      run: (seed) =>
        api.generateRelational(blog, {
          seed,
          counts: { posts: 2 },
          relations: { 'posts.authorId': 'users.id' },
        }),
    },
  ]
}
