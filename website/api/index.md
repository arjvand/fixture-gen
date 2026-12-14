---
description: API reference for fixture-gen — generate, generateMany, generateRelational, scenarios, overrides, generators, refine, and utility exports.
---

# API Reference

Public surface of `fixture-gen` — generate single fixtures, batches, and related record sets from your schemas.

## Core generation

### `generate(schema, options?)`

Generate a single fixture from a Standard Schema or supported schema object.

```ts
function generate<T>(
  schema: StandardSchemaV1<unknown, T>,
  options?: GenerateOptions<T>,
): T
```

### `generateMany(schema, count, options?)`

Generate `count` fixtures with derived deterministic seeds.

```ts
function generateMany<T>(
  schema: StandardSchemaV1<unknown, T>,
  count: number,
  options?: GenerateOptions<T>,
): T[]
```

### `generateRelational(schemas, options)`

Generate multiple named record sets and resolve foreign-key relationships between them.

```ts
function generateRelational<S extends Record<string, StandardSchemaV1>>(
  schemas: S,
  options: RelationalOptions<S>,
): { [K in keyof S]: InferOutput<S[K]>[] }
```

---

## Options

### `GenerateOptions<T>`

```ts
interface GenerateOptions<T> {
  /** Seed for deterministic output. Same seed → same data. */
  seed?: number
  /** Force specific top-level field values, bypassing generation. */
  overrides?: Partial<T>
  /** Field-path keyed custom generators. `*` matches one path segment. */
  generators?: Record<string, CustomGenerator>
  /** Schema-wide hook that can override any node. */
  generator?: CustomGenerator
  /** Named scenario controlling generation behavior. */
  scenario?: BuiltinScenario | string
  /** Field paths (dot-separated) that must be unique across all generateMany records. */
  unique?: string[]
  /** Post-generation hook: return field overrides to enforce cross-field invariants. */
  refine?: (record: T) => Partial<T> | undefined
}
```

### `RelationalOptions<S>`

```ts
interface RelationalOptions<S> {
  seed?: number
  /** How many records to generate per schema key. */
  counts: { [K in keyof S]?: number }
  /** Map `"childTable.field": "parentTable.field"` to link foreign keys. */
  relations?: Record<string, string>
  /** Named scenario applied to all tables during generation. */
  scenario?: BuiltinScenario | string
  /** Post-generation hooks: each receives the full row set and may mutate records. */
  rules?: Array<(tables: Record<string, unknown[]>) => void>
}
```

### Custom generation types

```ts
interface GenerateContext {
  path: readonly string[]
  pathKey: string
  node: IntrospectedNode
  seed: number
  prng: Prng
}

type CustomGenerator = (context: GenerateContext) => unknown
```

- `generators` — field-path keyed map of custom generator functions
- `generator` — schema-wide hook that runs on every node
- `overrides` — applies after generation; highest-priority top-level pin

`node` is the introspected form of the schema at the current path. Its `kind` is one of `string`, `number`, `integer`, `boolean`, `date`, `object`, `array`, `set`, `tuple`, `record`, `optional`, `nullable`, `default`, `catch`, `union`, `enum`, `literal`, `null`, `any`, `unknown` and `dynamic`.

A `dynamic` node stands for a schema whose value depends on values generated along the way: a JSON Schema with `if` / `then`, with a `oneOf` whose branches overlap, with `not`, `contains` and the like. A custom generator is asked for such a node first, and then again for the plain nodes that it decides to generate at the same path.

```ts
type DynamicNode = {
  kind: 'dynamic'
  generate: (context: DynamicNodeContext) => unknown
  /** Whether a value from a custom generator is acceptable. */
  test?: (value: unknown) => boolean
}

interface DynamicNodeContext {
  prng: Prng
  scenario?: string
  /** Generate `node` at the current path with the normal engine. A `salt` selects another random stream. */
  generate(node: IntrospectedNode, salt?: string): unknown
}
```

---

## Scenarios

### `defineScenario(name, input)`

Register a named scenario for use with `generate({ scenario: name })`.

```ts
type BuiltinScenario =
  | 'happy-path'
  | 'empty-state'
  | 'boundary-min'
  | 'boundary-max'
  | 'invalid'
  | 'missing-subtree'

// Overrides object (may include `extends` to inherit from another scenario)
defineScenario('admin-user', { role: 'admin' })
defineScenario('empty-admin', { extends: 'empty-state', role: 'admin' })

// Factory function
defineScenario<User>('premium-user', (value) => ({ ...value, plan: 'premium' }))
```

### `clearScenarios()`

Clear all user-defined scenarios. Use in test teardown to avoid cross-test pollution:

```ts
import { clearScenarios } from 'fixture-gen'

afterEach(() => clearScenarios())
```

---

## JSON Schema / OpenAPI

### `generateFromJsonSchema(schema, options?)`

Generate a fixture from a JSON Schema object (draft 2020-12; the keyword forms of draft-04 to draft-07 are read as well).

```ts
function generateFromJsonSchema(
  schema: JSONSchemaInput,
  options?: JsonSchemaGenerateOptions,
): unknown

interface JsonSchemaGenerateOptions<T = unknown> extends GenerateOptions<T> {
  /**
   * Other schema documents that a `$ref` may point to: a record keyed by URI
   * (resolved against the root schema's `$id`), or a list of documents that
   * each have an `$id`.
   */
  schemas?: Record<string, JSONSchemaInput> | JSONSchemaInput[]
  /**
   * Throw instead of guessing: on a keyword the generator does not support, on a
   * `$ref` that cannot be resolved, and when no value that satisfies the schema
   * could be generated.
   */
  strict?: boolean
}
```

Without `strict`, the schema never makes the function throw: a `$ref` that cannot be resolved is reported once with `console.warn`, and what cannot be satisfied is generated as well as possible. See the [guide](/guide/json-schema-openapi#default-mode-and-strict).

### `generateFromOpenApi(spec, schemaName, options?)`

Extract a named component schema from an OpenAPI 3.x document and generate a fixture. Throws when the document has no `components.schemas` or no schema of that name.

```ts
function generateFromOpenApi(
  spec: OpenAPIObject,
  schemaName: string,
  options?: GenerateOptions<unknown>,
): unknown

interface OpenAPIObject {
  openapi: string
  info: { title: string; version: string }
  components?: { schemas?: Record<string, JSONSchema> }
  [key: string]: unknown
}
```

### `toJsonSchema(schema)`

Export a Standard Schema (or TypeBox schema) as a JSON Schema object.

```ts
function toJsonSchema(schema: unknown): JSONSchema
```

### `JSONSchema` and `JSONSchemaInput`

| Type | Description |
|------|-------------|
| `JSONSchema` | What `toJsonSchema` returns and `OpenAPIObject` holds. Every subschema is a schema object, so `schema.properties?.id?.type` reads without a type guard. Keywords that it does not list go through its index signature. |
| `JSONSchemaInput` | What `generateFromJsonSchema` takes. Lists every keyword that is read, and allows a boolean wherever a subschema is (`properties: { a: false }`, `items: false`). A `JSONSchema` is assignable to it. |

---

## Supporting types

| Type | Description |
|------|-------------|
| `InferOutput<S>` | Infers the validated output type for a Standard Schema |
| `StandardSchemaV1` | Minimal internal declaration of the Standard Schema interface |
| `VERSION` | Package release marker string |

---

## Guides

- [Deterministic generation](/guide/determinism)
- [Overrides & generators](/guide/overrides-generators)
- [Scenarios](/guide/scenarios)
- [Relational generation](/guide/relational)
- [Advanced constraints](/guide/advanced-constraints)
- [JSON Schema & OpenAPI](/guide/json-schema-openapi)
