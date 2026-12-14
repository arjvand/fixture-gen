---
description: Named test scenarios — happy-path, empty-state, boundary-min, boundary-max, invalid, missing-subtree — plus user-defined scenarios via defineScenario.
---

# Scenarios

Pass `scenario` to any generation entry point to get **named shapes for common test intents** — happy path, empty UI, boundaries, invalid input — instead of anonymous random values.

**When to use this:** you want the same test harness to cover multiple behaviors (empty list, min/max edges, validation errors) without hand-building each case.

```ts
import { generate, generateMany, generateRelational, defineScenario } from 'fixture-gen'

const fixture = generate(userSchema, { scenario: 'empty-state' })
const batch = generateMany(userSchema, 10, { scenario: 'boundary-min' })
```

---

## Built-in scenarios

### `'happy-path'`

Valid, representative data. Every field is populated — optionals included — and all values are within their stated constraints. Same as calling `generate` without a scenario.

```ts
const user = generate(UserSchema, { scenario: 'happy-path' })
```

**Use for:** positive-path unit tests, Storybook fixtures, API contract checks.

---

### `'empty-state'`

- Optional fields → `undefined` (absent)
- Nullable fields → `null`
- Arrays → `[]`
- Records → `{}`
- All other required fields generated normally

```ts
const user = generate(UserSchema, { scenario: 'empty-state' })
// { id: '3a8f…', name: 'abcd', tags: [], bio: undefined }
```

**Use for:** empty-list renders, "no data yet" UI, nullable-field handling.

---

### `'boundary-min'`

Every numeric and length constraint is set to its **minimum** value.

- Numbers/integers → `min` (or `0` if none)
- Strings → exactly `minLength` characters (or `''`); format/pattern still applied
- Arrays → exactly `minLength` elements (or `[]`)
- Optional fields are **included** (boundary tests should validate)

```ts
const user = generate(UserSchema, { scenario: 'boundary-min' })
// { age: 18, name: 'a', tags: [] }  — assuming min(18), minLength(1), minItems(0)
```

**Use for:** off-by-one tests, minimum-value edge cases.

---

### `'boundary-max'`

Every numeric and length constraint is set to its **maximum** value.

- Numbers/integers → `max` (or `min + 1000` if none)
- Strings → exactly `maxLength` characters (or `12`); format/pattern still applied
- Arrays → exactly `maxLength` elements (or `3`)

```ts
const user = generate(UserSchema, { scenario: 'boundary-max' })
```

**Use for:** overflow tests, max-length UI truncation, upper-bound validation.

---

### `'invalid'`

Returns a value of the **wrong type** for the root schema node — guaranteed to fail validation.

| Schema kind | Invalid value |
|-------------|----------------|
| object | `null` |
| string | `42` |
| number / integer | `'not-a-number'` |
| boolean | `'not-a-boolean'` |
| array | `null` |

```ts
const bad = generate(UserSchema, { scenario: 'invalid' })
const result = UserSchema['~standard'].validate(bad)
// result.issues is defined
```

**Use for:** error-path tests, validation error messages, reject-malformed middleware.

---

### `'missing-subtree'`

All **nested** required object fields are replaced with `null`. The root object is still generated.

```ts
const schema = z.object({
  id: z.string(),
  address: z.object({ street: z.string(), city: z.string() }),
})
const result = generate(schema, { scenario: 'missing-subtree' })
// { id: 'abc…', address: null }
```

**Use for:** missing nested data, null guards, optional-chaining paths.

---

## User-defined scenarios

### Overrides object

```ts
defineScenario('admin-user', { role: 'admin', active: true })

const user = generate(UserSchema, { scenario: 'admin-user' })
// role and active are pinned; all other fields generated normally
```

### Factory function

```ts
defineScenario<User>('premium-user', (value) => ({
  ...value,
  plan: 'premium',
  expiresAt: new Date('2099-12-31'),
}))
```

### Inheritance with `extends`

```ts
defineScenario('empty-admin', { extends: 'empty-state', role: 'admin' })

const user = generate(UserSchema, { scenario: 'empty-admin' })
// empty-state structure + role: 'admin'
```

### Cleanup in tests

```ts
import { clearScenarios } from 'fixture-gen'

afterEach(() => clearScenarios())
```

---

## Propagation

`scenario` propagates automatically through `generateMany` and `generateRelational`:

```ts
const users = generateMany(UserSchema, 10, { scenario: 'empty-state' })

const { users, posts } = generateRelational(
  { users: UserSchema, posts: PostSchema },
  { counts: { users: 5, posts: 20 }, scenario: 'boundary-min' },
)
```

---

## Order of operations

Every record is built in the same order, whichever entry point produces it:

1. **Generate.** Each value comes from a matching field generator (`generators`), else the schema-wide `generator`, else the built-in engine. A built-in scenario changes what the built-in engine produces, so custom generators take precedence over it.
2. **Apply `overrides`.** The fields passed at the call site are merged over the generated record.
3. **Apply scenario patches.** A scenario registered with `defineScenario` patches that record. With `extends`, the base scenario is applied first, then each scenario that extends it.
4. **Run `refine`.** The hook runs once, on the finished record, and what it returns is merged last.

Each step sees the result of the steps before it, and the later step wins when two of them set the same field. So `refine` can rely on the values a scenario set:

```ts
defineScenario('admin-user', { role: 'admin', active: true })

const user = generate(UserSchema, {
  scenario: 'admin-user',
  refine: (u) => ({
    permissions: u.role === 'admin' ? ['read', 'write', 'delete'] : ['read'],
  }),
})
// user.role === 'admin'
// user.permissions → ['read', 'write', 'delete']
```

The same rule decides between `overrides` and a scenario. A built-in scenario acts in step 1, so `overrides` win over it. A user-defined scenario is applied in step 3, after `overrides`, so when both set the same field the scenario's value is kept:

```ts
generate(UserSchema, {
  scenario: 'admin-user',
  overrides: { role: 'guest', name: 'Ada' },
})
// role: 'admin' (from the scenario), name: 'Ada' (from overrides)
```

A factory scenario receives the record with `overrides` already applied. The `'invalid'` scenario is the exception to all of this: it replaces the whole value, and no later step changes it.

`generateMany` runs these steps for each record and checks `unique` afterwards, on the finished records. `generateRelational` accepts `scenario` but not `overrides` or `refine`: it generates and patches every row, then links foreign keys, then runs `rules`. See [Advanced constraints](/guide/advanced-constraints) for `refine`, `unique` and `rules`.
