import { Type } from '@sinclair/typebox'
import { type } from 'arktype'
import * as v from 'valibot'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { z } from 'zod'
import {
  clearScenarios,
  defineScenario,
  generate,
  generateFromJsonSchema,
  generateFromOpenApi,
  generateMany,
  generateRelational,
} from '../src/index'
import type { GenerateOptions, RelationalOptions } from '../src/index'

// The order in which every record is built (GitHub issue #6):
//
//   1. generation        a field generator (`generators`), else the schema-wide `generator`,
//                        else the built-in engine, which a built-in scenario shapes
//   2. `overrides`       call-site pins, merged over the generated record
//   3. scenario patches  `defineScenario` scenarios, base first along an `extends` chain;
//                        `overrides` are merged again afterwards, so they stay on top
//   4. `refine`          once, on the finished record
//
// `generateMany` runs these steps for each record and then checks `unique`.
// `generateRelational` runs steps 1 and 3 for each row, then links foreign keys, then runs `rules`.

const AccountSchema = z.object({
  id: z.string().uuid(),
  role: z.string(),
  permissions: z.array(z.string()),
})
type Account = z.infer<typeof AccountSchema>

const accountJsonSchema = {
  type: 'object',
  properties: {
    id: { type: 'string', format: 'uuid' },
    role: { type: 'string' },
    permissions: { type: 'array', items: { type: 'string' } },
  },
  required: ['id', 'role', 'permissions'],
}

const accountOpenApi = {
  openapi: '3.0.0',
  info: { title: 'Accounts', version: '1.0.0' },
  components: { schemas: { Account: accountJsonSchema } },
}

const ADMIN_PERMISSIONS = ['read', 'write', 'delete']

/** The hook from the issue: derives `permissions` from `role`. Keeps every record it was given. */
function permissionsFromRole() {
  const received: Account[] = []
  const refine = (account: Account) => {
    received.push({ ...account })
    return { permissions: account.role === 'admin' ? ADMIN_PERMISSIONS : ['read'] }
  }
  return { refine, received }
}

type Run = (options: GenerateOptions<Account>) => Account[]

const entryPoints: Array<[name: string, run: Run]> = [
  ['generate', (options) => [generate(AccountSchema, options)]],
  ['generateMany', (options) => generateMany(AccountSchema, 3, options)],
  [
    'generateMany with unique',
    (options) => generateMany(AccountSchema, 3, { ...options, unique: ['id'] }),
  ],
  [
    'generateFromJsonSchema',
    (options) => [generateFromJsonSchema(accountJsonSchema, options as GenerateOptions) as Account],
  ],
  [
    'generateFromOpenApi',
    (options) => [
      generateFromOpenApi(accountOpenApi, 'Account', options as GenerateOptions) as Account,
    ],
  ],
]

/** Each entry registers a scenario named `admin` that leaves the record with `role: 'admin'`. */
const adminScenarios: Array<[kind: string, define: () => void]> = [
  ['an overrides object', () => defineScenario('admin', { role: 'admin' })],
  [
    'a factory',
    () => defineScenario<Account>('admin', (account) => ({ ...account, role: 'admin' })),
  ],
  [
    'the base of an extends chain',
    () => {
      defineScenario('staff', { role: 'admin' })
      defineScenario('admin', { extends: 'staff' })
    },
  ],
  [
    'a scenario that replaces the value of its base',
    () => {
      defineScenario('member', { role: 'member' })
      defineScenario('admin', { extends: 'member', role: 'admin' })
    },
  ],
  [
    'a factory that another scenario extends',
    () => {
      defineScenario<Account>('promoted', (account) => ({ ...account, role: 'admin' }))
      defineScenario('admin', { extends: 'promoted' })
    },
  ],
  [
    'a scenario that extends a built-in scenario',
    () => defineScenario('admin', { extends: 'empty-state', role: 'admin' }),
  ],
]

describe.each(entryPoints)('%s — scenario, overrides and refine', (_name, run) => {
  afterEach(() => clearScenarios())

  it('without the scenario, the refine hook derives read-only permissions', () => {
    const { refine } = permissionsFromRole()
    for (const account of run({ seed: 1, refine })) {
      expect(account.role).not.toBe('admin')
      expect(account.permissions).toEqual(['read'])
    }
  })

  it.each(adminScenarios)('refine sees the role set by %s (issue #6)', (_kind, define) => {
    define()
    const patched = run({ seed: 1, scenario: 'admin' })
    const { refine, received } = permissionsFromRole()
    const refined = run({ seed: 1, scenario: 'admin', refine })

    for (const account of patched) expect(account.role).toBe('admin')
    // refine was called once per record, with the record the scenario had already patched…
    expect(received).toEqual(patched)
    // …so the field it derives agrees with the field the scenario set
    expect(refined).toEqual(
      patched.map((account) => ({ ...account, permissions: ADMIN_PERMISSIONS })),
    )
    for (const account of refined) expect(AccountSchema.parse(account)).toEqual(account)
  })

  it('call-site overrides win over the scenario, and refine sees them', () => {
    defineScenario('admin', { role: 'admin' })
    const { refine, received } = permissionsFromRole()
    const accounts = run({ seed: 1, scenario: 'admin', overrides: { role: 'guest' }, refine })

    expect(received).toHaveLength(accounts.length)
    for (const account of received) expect(account.role).toBe('guest')
    for (const account of accounts) {
      expect(account.role).toBe('guest')
      expect(account.permissions).toEqual(['read'])
    }
  })
})

describe('every validator goes through the same steps', () => {
  afterEach(() => clearScenarios())

  const schemas: Array<[vendor: string, schema: object]> = [
    ['Zod', z.object({ role: z.string(), badge: z.string() })],
    ['Valibot', v.object({ role: v.string(), badge: v.string() })],
    ['ArkType', type({ role: 'string', badge: 'string' })],
    ['TypeBox', Type.Object({ role: Type.String(), badge: Type.String() })],
  ]

  it.each(schemas)('%s: refine sees what the scenario set', (_vendor, schema) => {
    defineScenario('admin', { role: 'admin' })
    const result = generate(schema, {
      seed: 1,
      scenario: 'admin',
      refine: (record) => ({ badge: `is-${(record as { role: string }).role}` }),
    })
    expect(result).toEqual({ role: 'admin', badge: 'is-admin' })
  })
})

describe('order of operations for one record', () => {
  afterEach(() => clearScenarios())

  it('lets each step replace what the steps before it wrote', () => {
    // Each step writes its own name into its own field and into the field of every
    // later step, so every field ends up naming the last step that wrote to it.
    // `overrides` come after the scenarios here: they are merged again once the
    // scenario patches are in.
    //
    //   field       written by                                  last writer
    //   engine      engine                                      engine
    //   schemaWide  engine, generator                           generator
    //   perField    engine, generator, generators               generators
    //   base        …, generators, base scenario                base scenario
    //   derived     …, base scenario, derived scenario          derived scenario
    //   pinned      …, derived scenario, overrides              overrides
    //   refined     …, overrides, refine                        refine
    const Steps = z.object({
      engine: z.string(),
      schemaWide: z.string(),
      perField: z.string(),
      base: z.string(),
      derived: z.string(),
      pinned: z.string(),
      refined: z.string(),
    })
    const fromGenerators = () => 'generators'
    defineScenario('base', {
      base: 'base scenario',
      derived: 'base scenario',
      pinned: 'base scenario',
      refined: 'base scenario',
    })
    defineScenario('derived', {
      extends: 'base',
      derived: 'derived scenario',
      pinned: 'derived scenario',
      refined: 'derived scenario',
    })

    const result = generate(Steps, {
      seed: 1,
      scenario: 'derived',
      generator: ({ pathKey }) =>
        pathKey === '' || pathKey === 'engine' ? undefined : 'generator',
      generators: {
        perField: fromGenerators,
        base: fromGenerators,
        derived: fromGenerators,
        pinned: fromGenerators,
        refined: fromGenerators,
      },
      overrides: { pinned: 'overrides', refined: 'overrides' },
      refine: () => ({ refined: 'refine' }),
    })

    expect(result).toEqual({
      engine: generate(Steps, { seed: 1 }).engine,
      schemaWide: 'generator',
      perField: 'generators',
      base: 'base scenario',
      derived: 'derived scenario',
      pinned: 'overrides',
      refined: 'refine',
    })
  })

  it('patches the record generate() returns without the scenario', () => {
    const PlanSchema = z.object({
      plan: z.string(),
      seats: z.number().int().min(1).max(50),
      owner: z.string(),
    })
    type Plan = z.infer<typeof PlanSchema>
    const options = {
      seed: 4,
      generators: { seats: () => 5 },
      overrides: { owner: 'Ada' },
    } satisfies GenerateOptions<Plan>
    const received: Plan[] = []
    defineScenario<Plan>('team', (plan) => {
      received.push({ ...plan })
      return { ...plan, plan: 'team' }
    })

    const withoutScenario = generate(PlanSchema, options)
    const result = generate(PlanSchema, { ...options, scenario: 'team' })

    // the factory saw the custom generator's value and the call-site override
    expect(withoutScenario).toMatchObject({ seats: 5, owner: 'Ada' })
    expect(received).toEqual([withoutScenario])
    expect(result).toEqual({ ...withoutScenario, plan: 'team' })
  })

  it('applies an extends chain from the base scenario to the one that was asked for', () => {
    const DocSchema = z.object({ status: z.string(), reviewer: z.string(), title: z.string() })
    type Doc = z.infer<typeof DocSchema>
    const received: Doc[] = []
    defineScenario<Doc>('draft', (doc) => {
      received.push({ ...doc })
      return { ...doc, status: 'draft', reviewer: 'nobody' }
    })
    defineScenario('in-review', { extends: 'draft', status: 'in-review', reviewer: 'Grace' })
    defineScenario('approved', { extends: 'in-review', status: 'approved' })

    const generated = generate(DocSchema, { seed: 2 })
    const result = generate(DocSchema, { seed: 2, scenario: 'approved' })

    // the base ran first: it saw none of the values the scenarios extending it set
    expect(received).toEqual([generated])
    // each scenario then patched the result of the one it extends
    expect(result).toEqual({ ...generated, status: 'approved', reviewer: 'Grace' })
  })

  describe('call-site overrides stay on top of scenario patches', () => {
    const UserSchema = z.object({ role: z.string(), active: z.boolean(), name: z.string() })
    type User = z.infer<typeof UserSchema>

    it('they win over an overrides-object scenario that sets the same field', () => {
      defineScenario('admin-user', { role: 'admin', active: true })

      const result = generate(UserSchema, {
        seed: 1,
        scenario: 'admin-user',
        overrides: { role: 'guest', name: 'Ada' },
      })

      expect(result).toEqual({ role: 'guest', active: true, name: 'Ada' })
    })

    it('they win over a factory scenario, which still receives them', () => {
      const received: User[] = []
      defineScenario<User>('admin-user', (user) => {
        received.push({ ...user })
        return { ...user, role: 'admin', active: true }
      })

      const result = generate(UserSchema, {
        seed: 1,
        scenario: 'admin-user',
        overrides: { role: 'guest', name: 'Ada' },
      })

      expect(received).toEqual([{ role: 'guest', active: expect.any(Boolean), name: 'Ada' }])
      expect(result).toEqual({ role: 'guest', active: true, name: 'Ada' })
    })

    it('they survive a factory that builds a new record', () => {
      defineScenario<User>('placeholder', () => ({ role: 'none', active: false, name: 'nobody' }))

      const result = generate(UserSchema, {
        seed: 1,
        scenario: 'placeholder',
        overrides: { name: 'Ada' },
      })

      expect(result).toEqual({ role: 'none', active: false, name: 'Ada' })
    })

    it('they win over every scenario of an extends chain', () => {
      defineScenario<User>('member', (user) => ({ ...user, role: 'member' }))
      defineScenario('admin-user', { extends: 'member', role: 'admin', active: true })
      defineScenario('super-admin', { extends: 'admin-user', role: 'super-admin' })

      const result = generate(UserSchema, {
        seed: 1,
        scenario: 'super-admin',
        overrides: { role: 'guest', name: 'Ada' },
      })

      expect(result).toEqual({ role: 'guest', active: true, name: 'Ada' })
    })

    it('an undefined override leaves the scenario value in place', () => {
      defineScenario('admin-user', { role: 'admin', active: true })

      const result = generate(UserSchema, {
        seed: 1,
        scenario: 'admin-user',
        overrides: { role: undefined, name: 'Ada' },
      })

      expect(result).toEqual({ role: 'admin', active: true, name: 'Ada' })
    })
  })

  describe('refine runs once, last, on the finished record', () => {
    const ProfileSchema = z.object({
      role: z.string(),
      level: z.number().int().min(1).max(9),
      tags: z.array(z.string()),
      label: z.string(),
    })
    type Profile = z.infer<typeof ProfileSchema>

    beforeEach(() => {
      defineScenario('admin', { role: 'admin' })
      defineScenario('senior-admin', { extends: 'admin', level: 8 })
    })

    const optionSets: Array<[label: string, options: GenerateOptions<Profile>]> = [
      ['no other option', {}],
      ['overrides', { overrides: { role: 'pinned' } }],
      [
        'custom generators',
        {
          generators: { role: () => 'from-generators' },
          generator: ({ node }) => (node.kind === 'integer' ? 5 : undefined),
        },
      ],
      ['a built-in scenario', { scenario: 'boundary-max' }],
      ['a built-in scenario and overrides', { scenario: 'empty-state', overrides: { level: 3 } }],
      ['a scenario and overrides', { scenario: 'senior-admin', overrides: { tags: ['pinned'] } }],
      [
        'a scenario, overrides and custom generators',
        {
          scenario: 'senior-admin',
          overrides: { tags: ['pinned'] },
          generators: { label: () => 'from-generators' },
        },
      ],
    ]

    it.each(optionSets)('with %s', (_label, options) => {
      const finished = generate(ProfileSchema, { seed: 7, ...options })
      const received: Profile[] = []
      const refined = generate(ProfileSchema, {
        seed: 7,
        ...options,
        refine: (profile) => {
          received.push({ ...profile })
          return { label: `${profile.role}/${profile.level}/${profile.tags.length}` }
        },
      })

      expect(received).toEqual([finished])
      expect(refined).toEqual({
        ...finished,
        label: `${finished.role}/${finished.level}/${finished.tags.length}`,
      })
    })
  })

  it('a built-in scenario shapes generation, and every later step still applies', () => {
    const FeedSchema = z.object({
      items: z.array(z.string()),
      featured: z.array(z.string()),
      drafts: z.array(z.string()),
      tags: z.array(z.string()),
      authors: z.array(z.string()),
      total: z.number().int(),
    })
    type Feed = z.infer<typeof FeedSchema>
    const options = {
      seed: 1,
      generators: { featured: () => ['from-generators'] },
      generator: ({ pathKey }) => (pathKey === 'drafts' ? ['from-generator'] : undefined),
      overrides: { tags: ['from-overrides'] },
      refine: (feed) => ({
        total: [feed.items, feed.featured, feed.drafts, feed.tags, feed.authors].flat().length,
      }),
    } satisfies GenerateOptions<Feed>
    const emptied = {
      items: [], // the built-in engine, shaped by empty-state
      featured: ['from-generators'],
      drafts: ['from-generator'],
      tags: ['from-overrides'],
    }

    // used directly…
    const direct = generate(FeedSchema, { ...options, scenario: 'empty-state' })
    expect(direct).toEqual({ ...emptied, authors: [], total: 3 })

    // …and as the base of a user-defined scenario
    defineScenario('empty-feed', { extends: 'empty-state', authors: ['Ada'] })
    const extended = generate(FeedSchema, { ...options, scenario: 'empty-feed' })
    expect(extended).toEqual({ ...emptied, authors: ['Ada'], total: 4 })
  })

  it("'invalid' stays invalid: overrides, scenario patches and refine do not repair it", () => {
    const valid: Account = {
      id: '00000000-0000-4000-8000-000000000000',
      role: 'x',
      permissions: [],
    }
    defineScenario('broken-admin', { extends: 'invalid', ...valid })

    for (const scenario of ['invalid', 'broken-admin']) {
      const result = generate(AccountSchema, { scenario, overrides: valid, refine: () => valid })
      expect(AccountSchema.safeParse(result).success).toBe(false)
    }
  })
})

describe('generateMany', () => {
  afterEach(() => clearScenarios())

  it('builds the same records whichever internal route it takes', () => {
    defineScenario('admin', { role: 'admin' })
    const options = {
      seed: 3,
      scenario: 'admin',
      overrides: { permissions: ['pinned'] },
    } satisfies GenerateOptions<Account>

    const plain = generateMany(AccountSchema, 5, options)

    // `refine` and `unique` both switch generateMany to its retrying loop
    expect(generateMany(AccountSchema, 5, { ...options, refine: () => undefined })).toEqual(plain)
    expect(generateMany(AccountSchema, 5, { ...options, unique: ['id'] })).toEqual(plain)
  })

  it('checks unique on finished records, after scenario patches and refine', () => {
    defineScenario('admin', { role: 'admin' })

    // the scenario gives every record the same role, so the role cannot be unique…
    expect(() =>
      generateMany(AccountSchema, 3, { seed: 1, scenario: 'admin', unique: ['role'] }),
    ).toThrow('could not generate 3 unique records')

    // …until refine makes it distinct again
    const accounts = generateMany(AccountSchema, 3, {
      seed: 1,
      scenario: 'admin',
      unique: ['role'],
      refine: (account) => ({ role: `${account.role}:${account.id}` }),
    })
    expect(new Set(accounts.map((account) => account.role)).size).toBe(3)
    for (const account of accounts) expect(account.role).toBe(`admin:${account.id}`)
  })
})

describe('generateRelational', () => {
  afterEach(() => clearScenarios())

  it('patches every row with the scenario, then links foreign keys, then runs rules in order', () => {
    const UserSchema = z.object({ id: z.string(), status: z.string() })
    const PostSchema = z.object({ id: z.string(), userId: z.string(), status: z.string() })
    type Row = { id: string; userId?: string; status: string }
    defineScenario<Row>('archived', (row) =>
      'userId' in row
        ? { ...row, status: 'archived', userId: 'set-by-scenario' }
        : { ...row, status: 'archived', id: `archived-${row.id}` },
    )
    const seenByRules: Array<{ users: Row[]; posts: Row[] }> = []
    const snapshot = (tables: Record<string, unknown[]>) => {
      seenByRules.push(structuredClone(tables) as { users: Row[]; posts: Row[] })
    }

    const { users, posts } = generateRelational(
      { users: UserSchema, posts: PostSchema },
      {
        seed: 1,
        counts: { users: 2, posts: 4 },
        relations: { 'posts.userId': 'users.id' },
        scenario: 'archived',
        rules: [
          (tables) => {
            snapshot(tables)
            for (const post of tables.posts as Row[]) post.status = 'restored'
          },
          snapshot,
        ],
      },
    )

    const [firstRule, secondRule] = seenByRules
    if (!firstRule || !secondRule) throw new Error('expected both rules to run')

    // the first rule saw rows the scenario had patched…
    for (const row of [...firstRule.users, ...firstRule.posts]) expect(row.status).toBe('archived')
    // …with foreign keys linked afterwards: to the patched parent keys, over the scenario's value
    const userIds = firstRule.users.map((user) => user.id)
    for (const id of userIds) expect(id).toMatch(/^archived-/)
    for (const post of firstRule.posts) expect(userIds).toContain(post.userId)
    // the second rule saw what the first one changed
    for (const post of secondRule.posts) expect(post.status).toBe('restored')

    expect({ users, posts }).toEqual(secondRule)
  })

  it('takes a scenario, but neither overrides nor refine', () => {
    const schemas = { users: z.object({ id: z.string(), role: z.string() }) }
    const options: RelationalOptions = {
      seed: 1,
      counts: { users: 2 },
      // @ts-expect-error -- `overrides` and `refine` are not generateRelational options
      overrides: { role: 'pinned' },
      refine: () => ({ role: 'refined' }),
    }

    expect(generateRelational(schemas, options)).toEqual(
      generateRelational(schemas, { seed: 1, counts: { users: 2 } }),
    )
  })
})
