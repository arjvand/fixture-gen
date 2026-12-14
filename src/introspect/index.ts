import type { Prng } from '../prng'
import { introspectArkType } from './arktype'
import { introspectTypeBox } from './typebox'
import { introspectValibot } from './valibot'
import { introspectZod } from './zod'

export interface StringConstraints {
  format?: string
  minLength?: number
  maxLength?: number
  pattern?: RegExp
}

export interface NumberConstraints {
  min?: number
  max?: number
  minInclusive?: boolean
  maxInclusive?: boolean
  /** The value is a multiple of this number, which is greater than 0. */
  multipleOf?: number
}

export interface ArrayConstraints {
  minLength?: number
  maxLength?: number
  uniqueItems?: boolean
}

/** What the engine hands to the `generate` function of a `dynamic` node. */
export interface DynamicNodeContext {
  /** The same random stream a built-in generator gets at this path. */
  readonly prng: Prng
  /** The active scenario, if any. */
  readonly scenario?: string
  /**
   * Generate `node` at the current path with the normal engine: custom generators,
   * scenarios and child paths all apply. A `salt` selects a different random
   * stream; the same salt always gives the same result.
   */
  generate(node: IntrospectedNode, salt?: string): unknown
}

export type IntrospectedNode =
  | { kind: 'string'; constraints?: StringConstraints }
  | { kind: 'number'; constraints?: NumberConstraints }
  | { kind: 'integer'; constraints?: NumberConstraints }
  | { kind: 'boolean' }
  | { kind: 'date' }
  | { kind: 'object'; entries: Record<string, IntrospectedNode> }
  | { kind: 'array'; element: IntrospectedNode; constraints?: ArrayConstraints }
  | { kind: 'set'; element: IntrospectedNode; constraints?: ArrayConstraints }
  | { kind: 'tuple'; elements: IntrospectedNode[]; rest?: IntrospectedNode }
  | { kind: 'record'; key: IntrospectedNode; value: IntrospectedNode }
  | { kind: 'optional'; inner: IntrospectedNode }
  | { kind: 'nullable'; inner: IntrospectedNode }
  | { kind: 'default'; inner: IntrospectedNode }
  | { kind: 'catch'; inner: IntrospectedNode }
  | { kind: 'union'; members: IntrospectedNode[] }
  | { kind: 'enum'; values: Array<string | number | boolean> }
  | { kind: 'literal'; value: unknown }
  | { kind: 'null' }
  | { kind: 'any' }
  | { kind: 'unknown' }
  /**
   * A node whose value depends on values generated along the way, such as a
   * JSON Schema with `if` / `then`. `generate` decides what to generate and has
   * the engine generate it; `test` says whether a value from a custom generator
   * is acceptable (every value is, when it is absent).
   */
  | {
      kind: 'dynamic'
      generate: (context: DynamicNodeContext) => unknown
      test?: (value: unknown) => boolean
    }

const isObject = (value: unknown): value is Record<string, unknown> =>
  (typeof value === 'object' || typeof value === 'function') && value !== null

const isTypeBoxSchema = (value: unknown): boolean =>
  isObject(value) &&
  Object.getOwnPropertySymbols(value).some((symbol) => symbol.toString() === 'Symbol(TypeBox.Kind)')

/**
 * The key under which `generateFromJsonSchema` and `generateFromOpenApi` hand a
 * node they have introspected themselves to the engine. This module imports no
 * JSON Schema code, so `generate` does not pull it into a bundle.
 */
export const NODE = '__node'

export function introspect(schema: unknown): IntrospectedNode {
  const standard = isObject(schema)
    ? (schema['~standard'] as { vendor?: string } | undefined)
    : undefined
  const vendor = standard?.vendor
  switch (vendor) {
    case 'zod':
      return introspectZod(schema)
    case 'valibot':
      return introspectValibot(schema)
    case 'arktype':
      return introspectArkType(schema)
    case 'json-schema':
      return ((schema as Record<string, unknown>)[NODE] as IntrospectedNode) ?? { kind: 'unknown' }
    default:
      return isTypeBoxSchema(schema) ? introspectTypeBox(schema) : { kind: 'unknown' }
  }
}
