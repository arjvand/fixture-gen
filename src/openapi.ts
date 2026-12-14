import type { GenerateOptions } from './generate'
import { type JSONSchemaInput, introspectJsonSchema } from './introspect/json-schema'
import { createRegistry } from './introspect/json-schema-refs'
import { type JSONSchema, generateFromNode, introspectSafely } from './json-schema'

export interface OpenAPIObject {
  openapi: string
  info: { title: string; version: string }
  components?: {
    schemas?: Record<string, JSONSchema>
  }
  [key: string]: unknown
}

/**
 * Generate a fixture from an OpenAPI 3.x spec component schema.
 *
 * A `$ref` is resolved anywhere in the spec document (`#/components/schemas/...`
 * and any other JSON Pointer), and keywords next to a `$ref` apply as well.
 * A recursive schema is generated to a finite depth.
 *
 * @example
 * ```ts
 * const spec = {
 *   openapi: '3.0.0',
 *   info: { title: 'API', version: '1.0.0' },
 *   components: {
 *     schemas: {
 *       User: {
 *         type: 'object',
 *         properties: {
 *           id: { type: 'string', format: 'uuid' },
 *           name: { type: 'string' },
 *         },
 *         required: ['id', 'name'],
 *       },
 *     },
 *   },
 * }
 *
 * const fixture = generateFromOpenApi(spec, 'User', { seed: 42 })
 * ```
 */
export function generateFromOpenApi(
  spec: OpenAPIObject,
  schemaName: string,
  options?: GenerateOptions,
): unknown {
  const schemas = spec.components?.schemas
  if (!schemas) {
    throw new Error('fixture-gen: OpenAPI spec has no components/schemas')
  }
  if (!Object.hasOwn(schemas, schemaName) || !schemas[schemaName]) {
    throw new Error(`fixture-gen: schema "${schemaName}" not found in OpenAPI components/schemas`)
  }
  return generateFromNode(
    introspectSafely(false, () => {
      // The whole document is the root, so that a pointer can lead anywhere in it.
      const registry = createRegistry(spec as JSONSchemaInput)
      const name = schemaName.replace(/~/g, '~0').replace(/\//g, '~1')
      const schema = registry.resolve(`#/components/schemas/${encodeURIComponent(name)}`)
      return introspectJsonSchema(schema ?? true, registry.resolve, { openApi: true })
    }),
    options,
  )
}
