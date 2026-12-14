import type { JSONSchema, JSONSchemaDefinition } from './json-schema'

/**
 * `$ref` resolution for JSON Schema: base URIs, `$id` / `$anchor`, JSON Pointer
 * fragments, and other documents registered by URI.
 *
 * Schemas are handed out in *prepared form*: a copy in which every `$ref` is an
 * absolute URI reference, so it no longer depends on where it was written, and
 * legacy keyword forms are rewritten to their 2020-12 spelling. Schema objects
 * and the containers that hold subschemas are copied; the values of every other
 * keyword (`enum`, `const`, `default`, `required`, unknown keywords, …) are
 * shared with the input. Prepared schemas are memoised and shared between
 * callers, so treat them as read-only.
 */

export interface SchemaRegistry {
  /** The root schema in prepared form. */
  readonly root: JSONSchemaDefinition
  /**
   * The target of a `$ref`, in prepared form, or `undefined` when it cannot be
   * resolved. `ref` is normally an absolute reference taken from a prepared
   * schema; a relative one is resolved against the root schema's base URI.
   * The same reference always returns the same object.
   */
  resolve(ref: string): JSONSchemaDefinition | undefined
}

/**
 * Base URI of a root schema that has no `$id`, and the base a relative root
 * `$id` resolves against. `.invalid` is a reserved top-level domain, so it
 * cannot collide with the URI of a real schema.
 */
const SYNTHETIC_BASE = 'https://fixture-gen.invalid/'

/** Keywords whose value is a subschema or a list of subschemas. */
const SUBSCHEMA = new Set([
  'not',
  'if',
  'then',
  'else',
  'items',
  'additionalItems',
  'additionalProperties',
  'unevaluatedProperties',
  'unevaluatedItems',
  'contains',
  'propertyNames',
  'contentSchema',
  'allOf',
  'anyOf',
  'oneOf',
  'prefixItems',
])

/** Keywords whose value maps names to subschemas. */
const SUBSCHEMA_MAP = new Set([
  'properties',
  'patternProperties',
  '$defs',
  'definitions',
  'dependentSchemas',
  'dependencies',
])

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null

const isSchemaObject = (value: unknown): value is JSONSchema =>
  isObject(value) && !Array.isArray(value)

/** Percent-decodes a fragment. One that is not validly encoded is taken as written. */
const decode = (fragment: string): string => {
  try {
    return decodeURIComponent(fragment)
  } catch {
    return fragment
  }
}

const withFragment = (uri: string, fragment: string): string =>
  fragment ? `${uri}#${fragment}` : uri

/**
 * A copy of `schema` in which the value at every subschema position is replaced
 * by the result of `map`. `map` also receives the one or two JSON Pointer
 * tokens that lead from `schema` to that position, and has to leave alone what
 * is not a schema object (a boolean, or a `dependencies` list of property
 * names). Only schema positions are visited: a `$ref` inside `enum`, `const`,
 * `default` or `examples` is data, and the keys of `properties` are property
 * names, not keywords.
 */
const mapSubschemas = (
  schema: JSONSchema,
  map: (subschema: unknown, keyword: string, key?: string | number) => unknown,
): JSONSchema => {
  const out: JSONSchema = { ...schema }
  for (const keyword of Object.keys(schema)) {
    const value = schema[keyword]
    if (SUBSCHEMA.has(keyword)) {
      out[keyword] = Array.isArray(value)
        ? value.map((item, index) => map(item, keyword, index))
        : map(value, keyword)
    } else if (SUBSCHEMA_MAP.has(keyword) && isSchemaObject(value)) {
      const copy: Record<string, unknown> = { ...value }
      for (const name of Object.keys(copy)) copy[name] = map(copy[name], keyword, name)
      out[keyword] = copy
    }
  }
  return out
}

/** Rewrites the legacy keyword forms of one schema object to 2020-12. */
const modernise = (schema: JSONSchema): JSONSchema => {
  let out = schema
  if (Array.isArray(out.items)) {
    const { items, additionalItems, ...rest } = out
    out = { ...rest, prefixItems: items }
    if (additionalItems !== undefined) out.items = additionalItems as JSONSchemaDefinition
  }
  if (isSchemaObject(out.dependencies)) {
    const { dependencies, ...rest } = out
    out = rest
    for (const [name, dependency] of Object.entries(dependencies as object)) {
      const keyword = Array.isArray(dependency) ? 'dependentRequired' : 'dependentSchemas'
      out[keyword] = { ...out[keyword], [name]: dependency }
    }
  }
  for (const [flag, bound] of [
    ['exclusiveMinimum', 'minimum'],
    ['exclusiveMaximum', 'maximum'],
  ] as const) {
    // Draft-04: a boolean that says whether the bound next to it is exclusive.
    if (typeof out[flag] === 'boolean') {
      const { [flag]: exclusive, [bound]: limit, ...rest } = out
      out = rest
      if (limit !== undefined) out[exclusive ? flag : bound] = limit
    }
  }
  return out
}

/**
 * Builds the registry for `root` and the other documents it may refer to.
 *
 * The root is registered under its `$id`, resolved against a synthetic base, or
 * under that base itself when it has none. `schemas` as a record registers each
 * document under its key, resolved against the root's base URI, and under its
 * own `$id`; as a list, under its `$id` alone, and a document without one is
 * ignored. The resources embedded in any of them (a nested `$id`) and their
 * `$anchor`s are registered as well. The first registration of a URI wins, and
 * the root wins over everything.
 */
export function createRegistry(
  root: JSONSchemaDefinition,
  schemas?: Record<string, JSONSchemaDefinition> | JSONSchemaDefinition[],
): SchemaRegistry {
  /** Where each URI (or `uri#anchor`) lives: the raw schema and the base URI around it. */
  const locations = new Map<string, [raw: unknown, base: string]>()
  /** Registered documents that have not been searched for `$id`s and `$anchor`s yet. */
  const pending: [raw: unknown, base: string][] = []
  /** Prepared schemas, by raw schema object and then by the base URI around it. */
  const prepared = new Map<object, Map<string, JSONSchema>>()
  /** The base URI of the root: the synthetic base until its `$id` has been read. */
  let rootBase = SYNTHETIC_BASE

  /**
   * Resolves `ref` against `base`, a URI without a fragment. Returns the URI of
   * the resource `ref` points into and the fragment as it was written.
   *
   * The fragment is split off first and never reaches `URL`: it plays no part in
   * resolution, and runtimes disagree on a relative reference that has one when
   * the base is not hierarchical (`urn:…`). Against such a base only a reference
   * into the same document can be resolved, so any other relative reference is
   * resolved like a key of `schemas`: against the base URI of the root or, if
   * that is not hierarchical either, the synthetic base. A malformed URI is kept
   * as written, so that it still matches a schema registered under the same text.
   */
  const resolveUri = (ref: string, base: string): [uri: string, fragment: string] => {
    const [path = '', fragment = ''] = ref.trim().split(/#(.*)/s)
    if (!path) return [base, fragment]
    for (const against of [base, rootBase, SYNTHETIC_BASE]) {
      try {
        return [new URL(path, against).href, fragment]
      } catch {
        // Not resolvable against this base: try the next one.
      }
    }
    return [path, fragment]
  }

  /** The first registration of a URI wins. */
  const register = (uri: string, raw: unknown, base: string): void => {
    if (!locations.has(uri)) locations.set(uri, [raw, base])
  }

  /**
   * Registers the identifiers `schema` declares for itself and returns the base
   * URI for its contents, given the base URI around it.
   */
  const declare = (schema: Record<string, unknown>, base: string): string => {
    let inner = base
    if (typeof schema.$id === 'string') {
      // An `$id` with a fragment is how draft-06/07 declares an anchor.
      const [uri, anchor] = resolveUri(schema.$id, base)
      inner = uri
      register(withFragment(uri, anchor), schema, base)
    }
    if (typeof schema.$anchor === 'string') register(`${inner}#${schema.$anchor}`, schema, base)
    return inner
  }

  const prepare = (raw: unknown, base: string): unknown => {
    if (!isSchemaObject(raw)) return raw
    const byBase = prepared.get(raw) ?? new Map<string, JSONSchema>()
    prepared.set(raw, byBase)
    let out = byBase.get(base)
    if (!out) {
      const inner = declare(raw, base)
      out = modernise(mapSubschemas(raw, (subschema) => prepare(subschema, inner)))
      if (typeof out.$ref === 'string') out.$ref = withFragment(...resolveUri(out.$ref, inner))
      byBase.set(base, out)
    }
    return out
  }

  /**
   * Looks a URI up. Identifiers nested inside a registered document are only
   * registered when that part of it is prepared, so before giving up, prepare
   * every registered document in full.
   */
  const locate = (uri: string): [raw: unknown, base: string] | undefined => {
    if (!locations.has(uri)) for (const [raw, base] of pending.splice(0)) prepare(raw, base)
    return locations.get(uri)
  }

  if (isSchemaObject(root)) rootBase = declare(root, SYNTHETIC_BASE)
  register(rootBase, root, SYNTHETIC_BASE)
  // Preparing the root registers its embedded resources ahead of `schemas`.
  const preparedRoot = prepare(root, SYNTHETIC_BASE) as JSONSchemaDefinition

  for (const [key, document] of Object.entries(schemas ?? {})) {
    const identified = isSchemaObject(document) && typeof document.$id === 'string'
    // A document in a list has no key: it is known by its `$id` alone.
    const [uri] = resolveUri(Array.isArray(schemas) ? '' : key, rootBase)
    // Without a URI of its own, nothing inside the document can be addressed.
    if (!identified && locations.has(uri)) continue
    register(uri, document, uri)
    if (identified) declare(document, uri)
    pending.push([document, uri])
  }

  return {
    root: preparedRoot,
    resolve(ref) {
      const [uri, written] = resolveUri(String(ref), rootBase)
      const fragment = decode(written)
      const pointer = fragment.startsWith('/')
      let [node, base] = locate(pointer ? uri : withFragment(uri, fragment)) ?? []
      if (base === undefined) return undefined
      if (pointer) {
        // Evaluated on the raw document, so that any location can be addressed.
        for (const token of fragment.slice(1).split('/')) {
          const key = token.replace(/~1/g, '/').replace(/~0/g, '~')
          if (!isObject(node) || !Object.hasOwn(node, key)) return undefined
          base = declare(node, base)
          node = node[key]
        }
      }
      return isSchemaObject(node) || typeof node === 'boolean'
        ? (prepare(node, base) as JSONSchemaDefinition)
        : undefined
    },
  }
}

/**
 * Call `visit` for `schema` and for every subschema nested inside it, with a
 * JSON Pointer to its location (`''` for the schema itself). Does not follow `$ref`.
 */
export function walkSchema(
  schema: JSONSchemaDefinition,
  visit: (schema: JSONSchema, pointer: string) => void,
): void {
  const walk = (node: unknown, pointer: string): void => {
    if (!isSchemaObject(node)) return
    visit(node, pointer)
    mapSubschemas(node, (subschema, ...path) =>
      walk(
        subschema,
        pointer +
          path.map((token) => `/${`${token}`.replace(/~/g, '~0').replace(/\//g, '~1')}`).join(''),
      ),
    )
  }
  walk(schema, '')
}
