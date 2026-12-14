import { mkdirSync, writeFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const outFile = resolve(root, 'docs/API.md')

const content = `# API Reference

Generated from the public TypeScript surface of \`fixture-gen\`.

## Exports

### \`generate(schema, options?)\`

Generate a single fixture from a Standard Schema or supported schema object.

\`\`\`ts
function generate<T>(schema: StandardSchemaV1<unknown, T>, options?: GenerateOptions<T>): T
\`\`\`

### \`generateMany(schema, count, options?)\`

Generate \`count\` fixtures with derived deterministic seeds.

\`\`\`ts
function generateMany<T>(
  schema: StandardSchemaV1<unknown, T>,
  count: number,
  options?: GenerateOptions<T>,
): T[]
\`\`\`

### \`generateRelational(schemas, options)\`

Generate multiple named record sets and resolve foreign-key relationships between them.

\`\`\`ts
function generateRelational<S extends Record<string, StandardSchemaV1>>(
  schemas: S,
  options: RelationalOptions<S>,
): { [K in keyof S]: InferOutput<S[K]>[] }
\`\`\`

### \`generateFromJsonSchema(schema, options?)\`

Generate a fixture from a JSON Schema object. Schemas are read as draft 2020-12; the draft-04 to draft-07 forms of \`items\`, \`additionalItems\`, \`dependencies\` and boolean \`exclusiveMinimum\` / \`exclusiveMaximum\` are read as well.

\`\`\`ts
function generateFromJsonSchema(
  schema: JSONSchemaInput,
  options?: JsonSchemaGenerateOptions,
): unknown

interface JsonSchemaGenerateOptions<T = unknown> extends GenerateOptions<T> {
  /**
   * Other schema documents that a \`$ref\` may point to: a record keyed by URI
   * (resolved against the root schema's \`$id\`), or a list of documents that
   * each have an \`$id\`.
   */
  schemas?: Record<string, JSONSchemaInput> | JSONSchemaInput[]
  /**
   * Throw instead of guessing: on a keyword the generator does not support, on a
   * \`$ref\` that cannot be resolved, and when no value that satisfies the schema
   * could be generated.
   */
  strict?: boolean
}
\`\`\`

- Without \`strict\`, the schema never makes the function throw. A \`$ref\` that cannot be resolved is reported once with \`console.warn\` and generated as if it accepted any value; an unsupported keyword is ignored; if no valid value is found, the first attempt is returned.
- With \`strict: true\`, every unsupported keyword, every \`format\` without a generator and every unresolved \`$ref\` reachable from the root is reported in one error, each with its place. After generating, a value that does not satisfy the schema throws as well. That check applies without a scenario and in \`happy-path\`, \`boundary-min\` and \`boundary-max\`; \`overrides\` and \`refine\` run after it.

### \`generateFromOpenApi(spec, schemaName, options?)\`

Generate a fixture from a schema in the \`components.schemas\` of an OpenAPI 3.x document. A \`$ref\` may point anywhere in that document. Throws when the document has no \`components.schemas\` or no schema of that name.

\`\`\`ts
function generateFromOpenApi(
  spec: OpenAPIObject,
  schemaName: string,
  options?: GenerateOptions,
): unknown

interface OpenAPIObject {
  openapi: string
  info: { title: string; version: string }
  components?: { schemas?: Record<string, JSONSchema> }
  [key: string]: unknown
}
\`\`\`

### \`toJsonSchema(schema)\`

Export a Standard Schema or TypeBox schema as a JSON Schema object.

\`\`\`ts
function toJsonSchema(schema: unknown): JSONSchema
\`\`\`

### JSON Schema types

- \`JSONSchema\` is the type that \`toJsonSchema\` returns and that \`OpenAPIObject\` holds. Every subschema in it is a schema object, so \`schema.properties?.id?.type\` reads without a type guard. Keywords that it does not list go through its index signature.
- \`JSONSchemaInput\` is the type that \`generateFromJsonSchema\` takes. It lists every keyword that is read, and allows a boolean wherever a subschema is (\`properties: { a: false }\`, \`items: false\`, \`if: true\`). A \`JSONSchema\` is assignable to it.

### Custom generation

\`\`\`ts
interface GenerateContext {
  path: readonly string[]
  pathKey: string
  node: IntrospectedNode
  seed: number
  prng: Prng
}

type CustomGenerator = (context: GenerateContext) => unknown
\`\`\`

- \`generators\` is a field-path keyed map of custom generator functions.
- \`generator\` is a schema-wide hook that runs on every node.
- \`overrides\` still applies after generation and remains the highest-priority top-level pin.

### Introspected nodes

\`GenerateContext.node\` is the introspected form of the schema at the current path:

\`\`\`ts
type IntrospectedNode =
  | { kind: 'string'; constraints?: { format?: string; minLength?: number; maxLength?: number; pattern?: RegExp } }
  | { kind: 'number' | 'integer'; constraints?: NumberConstraints }
  | { kind: 'boolean' | 'date' | 'null' | 'any' | 'unknown' }
  | { kind: 'object'; entries: Record<string, IntrospectedNode> }
  | { kind: 'array' | 'set'; element: IntrospectedNode; constraints?: { minLength?: number; maxLength?: number; uniqueItems?: boolean } }
  | { kind: 'tuple'; elements: IntrospectedNode[]; rest?: IntrospectedNode }
  | { kind: 'record'; key: IntrospectedNode; value: IntrospectedNode }
  | { kind: 'optional' | 'nullable' | 'default' | 'catch'; inner: IntrospectedNode }
  | { kind: 'union'; members: IntrospectedNode[] }
  | { kind: 'enum'; values: Array<string | number | boolean> }
  | { kind: 'literal'; value: unknown }
  | {
      kind: 'dynamic'
      generate: (context: DynamicNodeContext) => unknown
      test?: (value: unknown) => boolean
    }

interface NumberConstraints {
  min?: number
  max?: number
  minInclusive?: boolean
  maxInclusive?: boolean
  /** The value is a multiple of this number, which is greater than 0. */
  multipleOf?: number
}

interface DynamicNodeContext {
  /** The same random stream a built-in generator gets at this path. */
  prng: Prng
  /** The active scenario, if any. */
  scenario?: string
  /**
   * Generate \`node\` at the current path with the normal engine: custom generators,
   * scenarios and child paths all apply. A \`salt\` selects a different random
   * stream; the same salt always gives the same result.
   */
  generate(node: IntrospectedNode, salt?: string): unknown
}
\`\`\`

A \`dynamic\` node stands for a schema whose value depends on values generated along the way. JSON Schemas with \`if\` / \`then\`, with a \`oneOf\` whose branches overlap, with \`not\`, \`contains\` and the like become one. A custom generator is asked for such a node first; a value it returns is taken if \`test\` accepts it. Then the node decides what to generate and has the engine generate plain nodes at the same path, for which the custom generators are asked again.

### Generate options

\`\`\`ts
interface GenerateOptions<T> {
  seed?: number
  overrides?: Partial<T>
  generators?: Record<string, CustomGenerator>
  generator?: CustomGenerator
  scenario?: ScenarioName
  unique?: string[]
  refine?: (record: T) => Partial<T> | undefined
}
\`\`\`

### Relational options

\`\`\`ts
interface RelationalOptions<S> {
  seed?: number
  counts: { [K in keyof S]?: number }
  relations?: Record<string, string>
}
\`\`\`

### Supporting types

- \`InferOutput<S>\` infers the validated output type for a Standard Schema.
- \`StandardSchemaV1\` is the minimal internal declaration of the Standard Schema interface.
- \`VERSION\` tracks the package release marker.
`

mkdirSync(dirname(outFile), { recursive: true })
writeFileSync(outFile, `${content}\n`)
