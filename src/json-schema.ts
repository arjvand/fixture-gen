import type { GenerateOptions } from './generate'
import { generate } from './generate'
import { type IntrospectedNode, NODE } from './introspect'
import { type JSONSchemaInput, introspectJsonSchema } from './introspect/json-schema'
import { createRegistry } from './introspect/json-schema-refs'
import type { StandardSchemaV1 } from './standard'

/**
 * A JSON Schema object as `toJsonSchema` returns it, and the type of the
 * component schemas of an `OpenAPIObject`. Every subschema is a schema object,
 * so that `schema.properties?.id?.type` reads without a type guard.
 *
 * `generateFromJsonSchema` takes the wider `JSONSchemaInput`, which also allows
 * a boolean wherever a subschema is and names the other keywords it reads. Here
 * those keywords go through the index signature.
 */
export interface JSONSchema {
  $schema?: string
  $ref?: string
  $defs?: Record<string, JSONSchema>
  definitions?: Record<string, JSONSchema>
  type?: string | string[]
  format?: string
  enum?: unknown[]
  const?: unknown
  allOf?: JSONSchema[]
  anyOf?: JSONSchema[]
  oneOf?: JSONSchema[]
  minLength?: number
  maxLength?: number
  pattern?: string
  minimum?: number
  maximum?: number
  exclusiveMinimum?: number
  exclusiveMaximum?: number
  properties?: Record<string, JSONSchema>
  patternProperties?: Record<string, JSONSchema>
  additionalProperties?: boolean | JSONSchema
  required?: string[]
  items?: JSONSchema | JSONSchema[]
  prefixItems?: JSONSchema[]
  minItems?: number
  maxItems?: number
  uniqueItems?: boolean
  default?: unknown
  examples?: unknown[]
  description?: string
  title?: string
  [key: string]: unknown
}

/** Options of `generateFromJsonSchema`: those of `generate`, and two for JSON Schema. */
export interface JsonSchemaGenerateOptions<T = unknown> extends GenerateOptions<T> {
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

/**
 * Runs an introspection. By default a schema never makes generation throw,
 * however malformed or deeply nested it is: if reading it fails, it is treated
 * as a schema that says nothing. In strict mode the error is the caller's.
 */
export function introspectSafely(
  strict: boolean | undefined,
  introspect: () => IntrospectedNode,
): IntrospectedNode {
  try {
    return introspect()
  } catch (error) {
    if (strict) throw error
    return { kind: 'unknown' }
  }
}

/**
 * The engine takes a schema, not a node: this wraps a node that was introspected
 * here, so that `generate` itself needs no JSON Schema code.
 */
export function generateFromNode(node: IntrospectedNode, options?: GenerateOptions): unknown {
  const wrapped = {
    '~standard': { vendor: 'json-schema', version: 1, validate: (value: unknown) => ({ value }) },
    [NODE]: node,
  }
  return generate(wrapped as unknown as StandardSchemaV1, options)
}

/**
 * Generate a fixture directly from a JSON Schema object (draft 2020-12; the
 * keyword forms of draft-04 to draft-07 are read as well).
 *
 * A `$ref` is resolved inside the schema itself and in the documents passed as
 * `schemas`. Every option of `generate` applies: `seed`, `overrides`,
 * `generators`, `generator`, `scenario` and `refine`.
 *
 * By default the schema never makes this function throw: what cannot be
 * resolved or satisfied is generated as well as possible, and a `$ref` that
 * cannot be resolved is reported once with `console.warn`. With `strict`, such a
 * schema throws instead.
 *
 * @example
 * ```ts
 * const schema = {
 *   type: 'object',
 *   properties: {
 *     id: { type: 'string', format: 'uuid' },
 *     name: { type: 'string' },
 *   },
 *   required: ['id', 'name'],
 * }
 *
 * const fixture = generateFromJsonSchema(schema, { seed: 42 })
 * ```
 */
export function generateFromJsonSchema(
  schema: JSONSchemaInput,
  options: JsonSchemaGenerateOptions = {},
): unknown {
  const { schemas, strict, ...rest } = options
  return generateFromNode(
    introspectSafely(strict, () => {
      const registry = createRegistry(schema, schemas)
      return introspectJsonSchema(registry.root, registry.resolve, { strict })
    }),
    rest,
  )
}
