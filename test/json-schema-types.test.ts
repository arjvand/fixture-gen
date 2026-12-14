/**
 * The public JSON Schema types. Most of what this file checks is checked by the
 * compiler: `npm run typecheck` covers it, and a statement here that stops
 * compiling is a break of source compatibility.
 *
 * - `JSONSchema` is the type `toJsonSchema` returns and `OpenAPIObject` holds. It
 *   is as narrow as it was in 1.4.1: every subschema is a schema object, so a
 *   result can be read without type guards.
 * - `JSONSchemaInput` is what `generateFromJsonSchema` takes: a boolean is allowed
 *   wherever a subschema is.
 */
import { describe, expect, it } from 'vitest'
import { z } from 'zod'
import {
  type JSONSchema,
  type JSONSchemaInput,
  type JsonSchemaGenerateOptions,
  type OpenAPIObject,
  generateFromJsonSchema,
  generateFromOpenApi,
  toJsonSchema,
} from '../src/index'

describe('the public JSON Schema types', () => {
  it('reads the result of toJsonSchema without a type guard, as in 1.4.1', () => {
    const js = toJsonSchema(z.object({ id: z.string() }))
    // Both statements compiled against 1.4.1.
    const t = js.properties?.id?.type
    const defs: Record<string, JSONSchema> | undefined = js.$defs

    expect(t).toBe('string')
    expect(defs).toBeUndefined()
  })

  it('reads every subschema position of a JSONSchema as a schema object', () => {
    const schema: JSONSchema = {
      type: 'object',
      properties: { list: { type: 'array', items: { type: 'string' } } },
      patternProperties: { '^x-': { type: 'integer' } },
      additionalProperties: false,
      allOf: [{ required: ['list'] }],
      anyOf: [{ minProperties: 1 }],
      oneOf: [{ title: 'only' }],
      prefixItems: [{ const: 1 }],
      definitions: { id: { type: 'integer' } },
    }

    const types: (string | string[] | undefined)[] = [
      schema.properties?.list?.type,
      schema.patternProperties?.['^x-']?.type,
      schema.allOf?.[0]?.type,
      schema.anyOf?.[0]?.type,
      schema.oneOf?.[0]?.type,
      schema.prefixItems?.[0]?.type,
      schema.definitions?.id?.type,
    ]
    // `additionalProperties` was the one place that held a boolean.
    const closed: boolean | JSONSchema | undefined = schema.additionalProperties

    expect(types).toEqual([
      'array',
      'integer',
      undefined,
      undefined,
      undefined,
      undefined,
      'integer',
    ])
    expect(closed).toBe(false)
  })

  it('rejects a boolean subschema in a JSONSchema', () => {
    // @ts-expect-error a subschema of the narrow type is a schema object
    const schema: JSONSchema = { properties: { a: false } }

    expect(schema.properties).toEqual({ a: false })
  })

  it('keeps the keywords that are not listed in JSONSchema assignable', () => {
    // These go through the index signature, as they did in 1.4.1.
    const schema: JSONSchema = {
      unevaluatedProperties: false,
      not: { type: 'null' },
      if: true,
      multipleOf: 2,
      'x-vendor': [1, 2],
    }

    expect(schema.multipleOf).toBe(2)
  })

  it('passes a JSONSchema to generateFromJsonSchema', () => {
    const fromZod: JSONSchema = toJsonSchema(z.object({ id: z.string().min(3) }))
    const written: JSONSchema = { type: 'object', properties: { n: { type: 'integer' } } }
    const wide: JSONSchemaInput = written
    const options: JsonSchemaGenerateOptions = { seed: 1, schemas: { 'other.json': written } }

    expect(generateFromJsonSchema(fromZod, { seed: 1 })).toEqual({ id: expect.any(String) })
    expect(generateFromJsonSchema(wide, options)).toEqual({ n: expect.any(Number) })
  })

  it('passes a schema with boolean subschemas to generateFromJsonSchema', () => {
    const value = generateFromJsonSchema(
      {
        type: 'object',
        properties: { a: false, b: true, list: { type: 'array', items: false } },
        required: ['list'],
        additionalProperties: false,
        unevaluatedProperties: false,
        propertyNames: true,
        if: true,
        then: { required: ['list'] },
        else: false,
        not: false,
        $defs: { never: false },
      },
      { seed: 1 },
    )

    expect(value).toEqual({ list: [] })
  })

  it('holds the component schemas of an OpenAPIObject as JSONSchema', () => {
    const user: JSONSchema = { type: 'object', properties: { id: { type: 'integer' } } }
    const spec: OpenAPIObject = {
      openapi: '3.1.0',
      info: { title: 'API', version: '1.0.0' },
      components: { schemas: { User: user } },
    }
    const component: JSONSchema | undefined = spec.components?.schemas?.User

    expect(component?.properties?.id?.type).toBe('integer')
    expect(generateFromOpenApi(spec, 'User', { seed: 1 })).toEqual({ id: expect.any(Number) })
  })
})
