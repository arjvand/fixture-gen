---
description: Generate fixtures directly from JSON Schema and OpenAPI 3.x specs — no validator package required. Includes generateFromJsonSchema, generateFromOpenApi, and toJsonSchema.
---

# JSON Schema & OpenAPI

Generate fixtures directly from JSON Schema objects and OpenAPI 3.x specs — **no Zod, Valibot, or other validator package required**. Ideal for contract-first APIs and shared OpenAPI specs.

**When to use this:** the source of truth is a JSON Schema or OpenAPI document rather than a TypeScript validator.

## `generateFromJsonSchema`

Pass a JSON Schema object and get a deterministic fixture that satisfies it. Schemas are read as draft 2020-12; the draft-04 to draft-07 forms of `items`, `additionalItems`, `dependencies` and boolean `exclusiveMinimum` / `exclusiveMaximum` are read as well.

```ts
import { generateFromJsonSchema } from 'fixture-gen'

const fixture = generateFromJsonSchema(
  {
    type: 'object',
    properties: {
      id: { type: 'string', format: 'uuid' },
      name: { type: 'string', minLength: 2, maxLength: 50 },
      age: { type: 'integer', minimum: 18, maximum: 99 },
      tags: { type: 'array', items: { type: 'string' } },
    },
    required: ['id', 'name', 'age'],
  },
  { seed: 42 },
)
// { id: '...uuid...', name: '...', age: 23, tags: [...] }
```

All options of `generate` (`seed`, `overrides`, `scenario`, `generators`, `generator`, `refine`) pass through:

```ts
generateFromJsonSchema(schema, { seed: 1, scenario: 'empty-state' })
generateFromJsonSchema(schema, { seed: 1, overrides: { name: 'Ada' } })
```

### Conditional schemas

Schemas with `if` / `then` / `else` are generated in steps: the value is generated, every `if` is decided on it, the `then` or `else` that applies is merged in, and the value is generated again. A field keeps its value when its schema does not change, so the discriminator stays what it was.

```ts
const schema = {
  type: 'object',
  properties: {
    kind: { enum: ['card', 'transfer'] },
    last4: { type: 'string' },
    iban: { type: 'string' },
  },
  required: ['kind'],
  allOf: [
    {
      if: { properties: { kind: { const: 'card' } } },
      then: { required: ['last4'] },
      else: { properties: { last4: false } },
    },
    {
      if: { properties: { kind: { const: 'transfer' } } },
      then: { required: ['iban'] },
      else: { properties: { iban: false } },
    },
  ],
}

generateFromJsonSchema(schema, { seed: 1 }) // { kind: 'card', last4: '...' }
generateFromJsonSchema(schema, { seed: 3 }) // { kind: 'transfer', iban: '...' }
```

`dependentRequired` and `dependentSchemas` work the same way, with "the property is there" as the condition. A `oneOf` gets a value that matches exactly one branch, and a `not` a value that its schema rejects.

### Supported keywords

| | |
|---|---|
| Any type | `type` (also a list), `enum`, `const` (members of any JSON type; objects and arrays are copied) |
| Composition | `allOf`, `anyOf`, `oneOf`, `not`, `if` / `then` / `else` |
| Strings | `minLength`, `maxLength`, `pattern`, `format` |
| Numbers | `minimum`, `maximum`, `exclusiveMinimum`, `exclusiveMaximum`, `multipleOf` |
| Objects | `properties`, `required`, `additionalProperties`, `patternProperties`, `propertyNames`, `minProperties`, `maxProperties`, `dependentRequired`, `dependentSchemas`, `unevaluatedProperties` |
| Arrays | `items`, `prefixItems`, `minItems`, `maxItems`, `uniqueItems`, `contains`, `minContains`, `maxContains`, `unevaluatedItems` |
| References | `$ref`, `$defs`, `definitions`, `$id`, `$anchor` |
| Schemas | `true` and `false` wherever a schema is allowed |

Formats with a generator: `date-time`, `date`, `time`, `email`, `uri`, `uuid`, `ipv4` and `ipv6`. A string with any other format is generated from its length bounds only.

An object that declares no properties but describes their values (`additionalProperties` or `patternProperties` in schema form) gets one to three entries, with names that match the pattern. A property without a type is left out when it is optional, and gets a value that fits its other keywords when it is required.

### `$ref` and other documents

A `$ref` is resolved the way a validator resolves it: against the `$id` of the schema it stands in, to a JSON Pointer (`#/$defs/address`, `#/properties/name`), an `$anchor`, an embedded schema with its own `$id`, or the root (`#`). Keywords next to a `$ref` apply together with its target.

References to other documents are resolved in the `schemas` option. It takes a record keyed by URI, resolved against the `$id` of the root schema, or a list of documents that each have an `$id`:

```ts
const common = {
  $defs: {
    id: { type: 'string', format: 'uuid' },
    money: { type: 'number', minimum: 0, multipleOf: 0.25 },
  },
}

generateFromJsonSchema(
  {
    type: 'object',
    properties: {
      id: { $ref: 'common.schema.json#/$defs/id' },
      total: { $ref: 'common.schema.json#/$defs/money' },
    },
    required: ['id', 'total'],
  },
  { seed: 1, schemas: { 'common.schema.json': common } },
)
// { id: '...uuid...', total: 652.25 }
```

A recursive schema is expanded once along each path and then ended in the nearest place that stays valid: an optional property is left out, an array becomes empty, another branch of an `anyOf` / `oneOf` is taken.

### Default mode and `strict`

By default the schema never makes `generateFromJsonSchema` throw. What it cannot resolve or satisfy is generated as well as possible:

- A `$ref` that cannot be resolved is reported once with `console.warn`, which names the reference and the `schemas` option, and is generated as if it accepted any value.
- A keyword that is not supported is ignored.
- If no valid value is found within a bounded number of attempts, the first attempt is returned.

With `strict: true` these cases throw instead:

```ts
generateFromJsonSchema(
  {
    type: 'object',
    properties: {
      id: { $ref: 'missing.json#/$defs/id' },
      name: { type: 'string', nullable: true },
    },
  },
  { strict: true },
)
// Error: fixture-gen: the JSON Schema has 2 problem(s) that strict mode does not accept:
//   - #/properties/id: cannot resolve $ref "missing.json#/$defs/id"
//   - #/properties/name: unsupported keyword "nullable"
```

Before generating, strict mode reports every problem it can reach from the root, each with the place it was found at:

- a keyword that is neither supported nor an annotation (annotations are `title`, `description`, `default`, `examples`, `$comment`, `$schema`, `deprecated`, `readOnly`, `writeOnly`, the `content*` keywords and everything that starts with `x-`),
- a `format` without a generator,
- a `$ref` that cannot be resolved.

After generating, it throws if the value does not satisfy the schema. That check applies without a scenario and in `happy-path`, `boundary-min` and `boundary-max`; the other built-in scenarios produce incomplete or invalid data on purpose. `overrides` and `refine` run after it and are not checked.

::: tip When to use `strict`
Turn it on in the test suite that owns the schema: a keyword that fixture-gen does not read, or a reference that it cannot find, then fails at once instead of showing up later as a fixture that your validator rejects.
:::

### Not supported

- `$dynamicRef`, `$dynamicAnchor` and the draft 2019-09 `$recursiveRef`.
- OpenAPI 3.0 keywords that are not JSON Schema, such as `nullable` and `discriminator`.
- Formats other than the ones listed above, for example `hostname`, `uri-reference`, `json-pointer`, `regex` and `duration`.
- `default` and `examples` are not used as values, and `contentSchema` is not applied.
- Patterns are generated by the built-in pattern generator, which does not know lookarounds, backreferences and Unicode classes. A text that does not match is tried again a bounded number of times, which is enough for a simple lookahead.
- `unevaluatedProperties` / `unevaluatedItems` in a schema that is combined with others (an `allOf` member, a `$ref` target, a chosen branch) and has `anyOf`, `oneOf`, `if` or `dependentSchemas` of its own is read as if it stood in the combined schema. A property that such a schema forbids can then be generated.

::: warning A bounded search, not a solver
A schema whose valid values are rare (a `not` around a `pattern`, a `not` that only an extra property can fail, branches of a `oneOf` that overlap almost everywhere) can end in a value that is not valid. `strict` tells you when that happens.
:::

---

## `generateFromOpenApi`

Extract a named schema from the `components.schemas` of an OpenAPI 3.x spec and generate a fixture. The component is read like any JSON Schema, with the same keywords:

```ts
import { generateFromOpenApi } from 'fixture-gen'

const spec = {
  openapi: '3.0.0',
  info: { title: 'API', version: '1.0.0' },
  components: {
    schemas: {
      User: {
        type: 'object',
        properties: {
          id: { type: 'integer' },
          name: { type: 'string' },
          address: { $ref: '#/components/schemas/Address' },
        },
        required: ['id', 'name'],
      },
      Address: {
        type: 'object',
        properties: {
          city: { type: 'string' },
          zip: { type: 'string' },
        },
        required: ['city'],
      },
    },
  },
}

const user = generateFromOpenApi(spec, 'User', { seed: 42 })
// { id: 6, name: '...', address: { city: '...', zip: '...' } }
```

A `$ref` may point anywhere in the spec document (`#/components/schemas/...`, `#/components/schemas/User/properties/name`, ...), and keywords next to it apply as well. A recursive component is generated to a finite depth.

::: warning References to other files
References to other files are **not** resolved — bundle your spec first if it uses them. Such a reference is reported with `console.warn` and generated as if it accepted any value. `generateFromOpenApi` has no `strict` option.
:::

---

## `toJsonSchema`

Export any Standard Schema as a JSON Schema object. Delegates to vendor-native methods where available and falls back to a generic converter via the introspection layer:

```ts
import { z } from 'zod'
import { Type } from '@sinclair/typebox'
import { type } from 'arktype'
import { toJsonSchema } from 'fixture-gen'

// Zod v4+ → delegates to .toJSONSchema()
toJsonSchema(z.object({ name: z.string().min(3) }))

// TypeBox → cloned and returned (already JSON Schema)
toJsonSchema(Type.String({ format: 'uuid' }))

// ArkType / Valibot → inferred via introspection
toJsonSchema(type({ id: 'number', name: 'string' }))
```

---

## AI structured-output contracts

Use `generateFromJsonSchema` to test AI function-calling / tool-use response schemas before integrating with an LLM provider:

```ts
const toolSchema = {
  type: 'object',
  properties: {
    symbol: { type: 'string', pattern: '^[A-Z]{1,5}$' },
    quantity: { type: 'integer', minimum: 1, maximum: 10000 },
    orderType: { type: 'string', enum: ['market', 'limit', 'stop'] },
  },
  required: ['symbol', 'quantity', 'orderType'],
}

const fixture = generateFromJsonSchema(toolSchema, { seed: 1 })
// { symbol: 'ABC', quantity: 42, orderType: 'market' }
```
