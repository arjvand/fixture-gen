import { STRING_FORMATS, generateBuiltinValue } from '../generators'
import type {
  ArrayConstraints,
  DynamicNodeContext,
  IntrospectedNode,
  NumberConstraints,
  StringConstraints,
} from './index'
import { flattenSchema, mergeSchemas } from './json-schema-merge'
import { validateJsonSchema } from './json-schema-validate'

/**
 * The JSON Schema introspector: from a schema to the node the engine generates
 * from. `generateFromJsonSchema` and `generateFromOpenApi` call it themselves,
 * so `generate` does not carry this module.
 *
 * How a schema is read, at every place where one applies:
 *
 * 1. It is flattened: its `$ref` target and `allOf` members are folded into it
 *    (`json-schema-merge.ts`). A reference that an enclosing place has expanded
 *    already ends the recursion there.
 * 2. If what is left takes no decision that depends on a generated value, it
 *    becomes the plain node that 1.4 made for it: `string`, `object`, `union`, …
 * 3. Otherwise it becomes a `dynamic` node. When the engine generates it, the
 *    node chooses a branch of every `anyOf` / `oneOf`, has the engine generate a
 *    plain node for the result, decides every `if` on the value, merges the
 *    `then` / `else` that applies and generates again, until nothing changes.
 *    Values follow from the seed and their path, so a field keeps its value when
 *    its schema does not change.
 * 4. The value is checked against the schema (`json-schema-validate.ts`). If it
 *    is not valid, further attempts follow: other branches, other random values,
 *    other ways around a `not`. Their number is bounded for each place and for
 *    the whole call, and the first attempt is what is returned when all fail.
 *
 * The first attempt generates what 1.4 generated wherever that was valid, so
 * that fixtures stay what they were: the same choice in a union, the same
 * property order, plain values before a `not` or `contains` is looked at.
 */

/**
 * A subschema position. Boolean schemas are valid wherever a schema is: `true`
 * accepts every value, `false` accepts none.
 */
export type JSONSchemaDefinition = JSONSchemaInput | boolean

/**
 * Looks up the target of a `$ref`. Returns `undefined` when the reference
 * cannot be resolved.
 */
export type RefResolver = (ref: string) => JSONSchemaDefinition | undefined

/**
 * A JSON Schema object as `generateFromJsonSchema` reads it: the keywords of
 * draft 2020-12, with a boolean allowed wherever a subschema is.
 *
 * Inside the library this is the type of every schema, and the JSON Schema
 * modules know it as `JSONSchema`. The public type of that name, in
 * `src/json-schema.ts`, is the narrower one that `toJsonSchema` returns.
 */
export interface JSONSchemaInput {
  $schema?: string
  $id?: string
  $anchor?: string
  $ref?: string
  $comment?: string
  $defs?: Record<string, JSONSchemaDefinition>
  definitions?: Record<string, JSONSchemaDefinition>
  type?: string | string[]
  format?: string
  enum?: unknown[]
  const?: unknown
  allOf?: JSONSchemaDefinition[]
  anyOf?: JSONSchemaDefinition[]
  oneOf?: JSONSchemaDefinition[]
  not?: JSONSchemaDefinition
  if?: JSONSchemaDefinition
  then?: JSONSchemaDefinition
  else?: JSONSchemaDefinition
  minLength?: number
  maxLength?: number
  pattern?: string
  minimum?: number
  maximum?: number
  /** A number. The draft-04 form, a boolean next to `minimum`, is read as well. */
  exclusiveMinimum?: number | boolean
  /** A number. The draft-04 form, a boolean next to `maximum`, is read as well. */
  exclusiveMaximum?: number | boolean
  multipleOf?: number
  properties?: Record<string, JSONSchemaDefinition>
  patternProperties?: Record<string, JSONSchemaDefinition>
  additionalProperties?: JSONSchemaDefinition
  unevaluatedProperties?: JSONSchemaDefinition
  propertyNames?: JSONSchemaDefinition
  required?: string[]
  minProperties?: number
  maxProperties?: number
  dependentRequired?: Record<string, string[]>
  dependentSchemas?: Record<string, JSONSchemaDefinition>
  items?: JSONSchemaDefinition | JSONSchemaDefinition[]
  prefixItems?: JSONSchemaDefinition[]
  unevaluatedItems?: JSONSchemaDefinition
  contains?: JSONSchemaDefinition
  minContains?: number
  maxContains?: number
  minItems?: number
  maxItems?: number
  uniqueItems?: boolean
  default?: unknown
  examples?: unknown[]
  description?: string
  title?: string
  [key: string]: unknown
}

export type { JSONSchemaInput as JSONSchema }

/** How `introspectJsonSchema` treats what it cannot generate for. */
export interface JsonSchemaMode {
  /** Throw on what would otherwise be guessed: see `JsonSchemaGenerateOptions.strict`. */
  strict?: boolean
  /**
   * The schema is a component of an OpenAPI document. Where a recursive
   * reference ends, `{}` is generated if that satisfies the target, as
   * `generateFromOpenApi` always did; otherwise such a place is left out. And
   * the warning about an unresolved `$ref` does not point to a `schemas` option.
   */
  openApi?: boolean
}

type Schema = JSONSchemaDefinition
type Node = IntrospectedNode
/**
 * Where a schema applies: `0` for a value that is there in any case (the root,
 * an array item), `1` for an optional property, `2` for a required one. An
 * optional property can be left out when nothing satisfies its schema, and a
 * required one gets a value even when its schema says nothing at all.
 */
type Position = 0 | 1 | 2
/** Makes up names for a property, the preferred one first. A `salt` gives other names. */
type NameSource = (context: DynamicNodeContext, salt?: string) => string[]
/** The keywords of a schema that take a decision while generating. */
interface Parts {
  /** The other keywords, as one schema. */
  base: Schema
  /** `anyOf` and `oneOf`: the branches, and whether exactly one may match. */
  groups: [branches: unknown[], exclusive: boolean][]
  nots: unknown[]
  /** The schemas that have an `if`. */
  conds: JSONSchemaInput[]
  /** The schemas that have a `contains`. */
  contains: JSONSchemaInput[]
  /** The patterns that did not fit into `base`, which holds one. */
  patterns: unknown[]
  /** Whether a `then` / `else` branch was left out, as it contradicts one before it. */
  skipped?: boolean
  /**
   * The reference targets expanded on the way here and by the parts taken in so
   * far: what the places below must not expand again.
   */
  expanded: Set<unknown>
}

/** The keywords the generator reads. */
const KEYWORD =
  /^(\$ref|type|enum|const|(all|any|one)Of|not|if|then|else|(min|max)(Length|imum|Properties|Contains|Items)|exclusiveM(in|ax)imum|pattern|format|multipleOf|(pattern|additional|unevaluated)?[pP]roperties|propertyNames|required|dependent(Required|Schemas)|(prefix|unevaluated)?[iI]tems|contains|uniqueItems)$/
/** The keywords that say nothing about which values are valid. */
const ANNOTATION =
  /^(title|description|default|examples|\$(comment|schema|id|anchor|defs)|definitions|deprecated|readOnly|writeOnly|content(Encoding|MediaType|Schema)|x-.*)$/
/** Keywords whose value is a list or a map of subschemas. Every other object value of a keyword is one subschema, except for these two. */
const LIST = /^((all|any|one)Of|prefixItems)$/
const MAP = /^((pattern)?[pP]roperties|dependentSchemas)$/
const DATA = /^(const|dependentRequired)$/
/** The instance type that the presence of a keyword suggests. */
const HINTS: [type: string, keyword: RegExp][] = [
  ['object', /ropert|^required|^dependent/],
  ['array', /[iI]tems|[cC]ontains/],
  ['string', /Length|^pattern|^format/],
  ['number', /imum|^multipleOf/],
]
const TYPES = ['string', 'number', 'boolean', 'null', 'object', 'array']
/** The limit that says the opposite of a limit, and its distance: not `minLength: 3` is `maxLength: 2`. */
const OPPOSITE: Record<string, [keyword: string, step: number]> = {
  minimum: ['exclusiveMaximum', 0],
  exclusiveMinimum: ['maximum', 0],
  maximum: ['exclusiveMinimum', 0],
  exclusiveMaximum: ['minimum', 0],
  minLength: ['maxLength', -1],
  maxLength: ['minLength', 1],
  minItems: ['maxItems', -1],
  maxItems: ['minItems', 1],
  minProperties: ['maxProperties', -1],
  maxProperties: ['minProperties', 1],
}
/** The scenarios in which a value has to satisfy its schema. */
const VALID = /^(happy-path|boundary-m(in|ax))$/

/** No value satisfies the schema at this place. Compared by identity. */
const NEVER: Node = { kind: 'unknown' }
const UNKNOWN: Node = { kind: 'unknown' }
const STRING: Node = { kind: 'string' }

const isObj = (v: unknown): v is JSONSchemaInput =>
  typeof v === 'object' && v !== null && !Array.isArray(v)
/** A keyword value as a list, read the way the validator reads it. */
const many = (v: unknown): unknown[] => (Array.isArray(v) ? v : v === undefined ? [] : [v])
const dict = (v: unknown): Record<string, Schema> => (isObj(v) ? (v as Record<string, Schema>) : {})
const num = (v: unknown): number | undefined => (typeof v === 'number' ? v : undefined)
const keys = Object.keys

const regex = (pattern: unknown): RegExp | undefined => {
  try {
    return typeof pattern === 'string' ? new RegExp(pattern) : undefined
  } catch {
    return undefined
  }
}

/** A copy of a JSON value, so that a fixture shares nothing with the schema. */
const clone = (v: unknown): unknown =>
  Array.isArray(v)
    ? v.map(clone)
    : isObj(v)
      ? Object.fromEntries(Object.entries(v).map(([k, item]) => [k, clone(item)]))
      : v

const literal = (value: unknown): Node =>
  typeof value === 'object' && value !== null
    ? {
        kind: 'dynamic',
        generate: () => clone(value),
        test: (v) => validateJsonSchema({ const: value }, v),
      }
    : { kind: 'literal', value }

const jsonType = (v: unknown): string =>
  v === null ? 'null' : Array.isArray(v) ? 'array' : typeof v

/** The values a schema lists with `const` or `enum`. */
const listed = (s: Schema): unknown[] | undefined =>
  isObj(s)
    ? s.const !== undefined
      ? [s.const]
      : Array.isArray(s.enum)
        ? s.enum
        : undefined
    : undefined

/** Every value of a type that has only a few: booleans, and integers between close limits. */
const few = (s: JSONSchemaInput): unknown[] | undefined => {
  if (s.type === 'boolean') return [true, false]
  const limit = (a: unknown, b: unknown, pick: (...n: number[]) => number): number =>
    pick(...[a, b].filter((n): n is number => typeof n === 'number'))
  const lo = Math.ceil(limit(s.minimum, s.exclusiveMinimum, Math.max))
  const size = Math.floor(limit(s.maximum, s.exclusiveMaximum, Math.min)) - lo + 1
  return s.type === 'integer' && size > 0 && size < 1000
    ? Array.from({ length: size }, (_, i) => lo + i)
    : undefined
}

/** The instance type a schema without a usable `type` is about, if its keywords tell. */
const hinted = (s: JSONSchemaInput): string | undefined =>
  HINTS.find(([, keyword]) => keys(s).some((k) => keyword.test(k)))?.[0]

/** The node as it is, or `NEVER` if the engine has no value for it (`minimum` above `maximum`, …). */
const viable = (node: Node): Node => {
  try {
    generateBuiltinValue(node, 0, [], () => undefined)
    return node
  } catch {
    return NEVER
  }
}

const warned = new Set<string>()
/** A reference as its author wrote it: without the base URI given to a root that has no `$id`. */
const written = (ref: unknown): string => String(ref).replace('https://fixture-gen.invalid/', '')

/**
 * Every keyword, `format` and `$ref` reachable from `root` that the generator
 * cannot do justice to, each with the place it was found at.
 */
function findProblems(root: Schema, resolve: RefResolver): string[] {
  const problems: string[] = []
  const seen = new Set<unknown>()
  const walk = (schema: unknown, at: string): void => {
    if (!isObj(schema) || seen.has(schema)) return
    seen.add(schema)
    const child = (sub: unknown, ...tokens: unknown[]): void =>
      walk(
        sub,
        at + tokens.map((t) => `/${`${t}`.replace(/~/g, '~0').replace(/\//g, '~1')}`).join(''),
      )
    for (const [keyword, value] of Object.entries(schema)) {
      if (keyword === '$ref') {
        const target = typeof value === 'string' ? resolve(value) : undefined
        const ref = written(value)
        if (target === undefined) problems.push(`${at}: cannot resolve $ref "${ref}"`)
        else walk(target, ref.includes('#') ? ref : `${ref}#`)
      } else if (!KEYWORD.test(keyword)) {
        if (!ANNOTATION.test(keyword)) problems.push(`${at}: unsupported keyword "${keyword}"`)
      } else if (keyword === 'format') {
        if (!Object.hasOwn(STRING_FORMATS, `${value}`)) {
          problems.push(`${at}: no generator for format "${value}"`)
        }
      } else if (LIST.test(keyword)) many(value).forEach((sub, i) => child(sub, keyword, i))
      else if (MAP.test(keyword)) {
        for (const [name, sub] of Object.entries(dict(value))) child(sub, keyword, name)
      } else if (!DATA.test(keyword)) child(value, keyword)
    }
  }
  walk(root, '#')
  return problems
}

/**
 * Turns a JSON Schema into the node the engine generates from.
 *
 * `root` and what `resolve` returns have to be in the prepared form of
 * `createRegistry`: 2020-12 keywords, absolute references.
 *
 * A schema that needs no decision while generating becomes the plain node it
 * always was. Any other becomes a `dynamic` node: it chooses the `anyOf` /
 * `oneOf` branches, generates, applies the `then` / `else` of every `if` that
 * the value decides, generates again until nothing changes, and checks the
 * result against the schema, making further attempts if the check fails.
 */
export function introspectJsonSchema(
  root: Schema,
  resolve: RefResolver,
  mode: JsonSchemaMode = {},
): Node {
  /** Further attempts left for this call, shared by all places so that nesting cannot multiply them. */
  let retries = 400
  /** The nodes that may generate no value: for a schema that names no type, `undefined` can do. */
  const unsure = new WeakSet<Node>([UNKNOWN])
  /** The nodes that `build` has made: by what has been expanded above, then by schema. */
  const built = new Map<string, Map<unknown, Node[]>>()
  /** A number for each reference target, which makes a set of them a text to look up by. */
  const ids = new Map<unknown, number>()
  const valid = (schema: Schema, value: unknown): boolean =>
    validateJsonSchema(schema, value, resolve)

  /** Property names in the order 1.4 listed them: those of the `allOf` members before the schema's own. */
  const legacyOrder = (schema: unknown, seen: Set<unknown>): string[] => {
    if (!isObj(schema) || seen.has(schema)) return []
    seen.add(schema)
    const target = typeof schema.$ref === 'string' ? resolve(schema.$ref) : undefined
    return target !== undefined
      ? legacyOrder(target, seen)
      : [
          ...many(schema.allOf).flatMap((member) => legacyOrder(member, seen)),
          ...keys(dict(schema.properties)),
        ]
  }

  /**
   * The node for `schema` at one place. `visited` holds the reference targets
   * that the enclosing places have expanded: meeting one of them again ends the
   * recursion.
   */
  const build = (schema: Schema, position: Position, visited: ReadonlySet<unknown>): Node => {
    // A place asks for the nodes below it again with every attempt: each one is made once.
    const above = [...visited]
      .map((target) => {
        if (!ids.has(target)) ids.set(target, ids.size)
        return ids.get(target)
      })
      .sort()
      .join()
    const known = built.get(above) ?? new Map<unknown, Node[]>()
    built.set(above, known)
    const nodes = known.get(schema) ?? []
    known.set(schema, nodes)
    nodes[position] ??= construct(schema, position, visited)
    return nodes[position] as Node
  }

  const construct = (schema: Schema, position: Position, visited: ReadonlySet<unknown>): Node => {
    /** What the places below must not expand again: `expanded` of the parts in use. */
    let here: ReadonlySet<unknown> = visited
    const flats = new Map<unknown, Schema>()
    /** The reference targets that flattening a schema expanded, by that schema. */
    const targets = new Map<unknown, unknown[]>()
    const requirements = new Map<unknown, Schema>()
    /**
     * Whether a schema that names no type gets a value all the same: for a required
     * property, and once it has turned out that no value at all is not a valid one.
     */
    let needy = position > 1
    /**
     * Count up when all combinations of branches have had their attempt, like further
     * digits of the same counter: which way is taken to fail a `not` and, more slowly,
     * where an array starts to place its `contains` matches.
     */
    let way = 0
    let shift = 0

    /**
     * A schema with its `$ref` and `allOf` folded in. The reference targets that
     * this expands are noted under `source`.
     */
    const fold = (s: Schema, source: unknown): Schema => {
      const expanded: unknown[] = []
      targets.set(source, expanded)
      return flattenSchema(s, (ref) => {
        const target = resolve(ref)
        if (target === undefined) {
          const message = `fixture-gen: cannot resolve $ref "${written(ref)}", so any value is generated in its place. ${
            mode.openApi
              ? 'References to other files are not resolved: bundle the spec first.'
              : 'Pass the schema it refers to in the `schemas` option.'
          }`
          if (!warned.has(message)) console.warn(message)
          warned.add(message)
        } else if (visited.has(target)) {
          return mode.openApi && valid(target, {}) ? { type: 'object' } : false
        } else expanded.push(target)
        return target
      })
    }

    /**
     * A schema that applies next to the one of this place (a branch, a `then`, …),
     * folded as a member of an `allOf`: what it leaves unevaluated is its own affair.
     */
    const flat = (s: unknown): Schema => {
      if (!isObj(s)) return s !== false
      const known = flats.get(s)
      if (known !== undefined) return known
      const out = fold({ allOf: [s] }, s)
      flats.set(s, out)
      return out
    }

    let full = fold(schema, schema)
    if (isObj(schema) && schema.allOf && isObj(full) && isObj(full.properties)) {
      const properties = full.properties
      const order = legacyOrder(schema, new Set()).filter((k) => Object.hasOwn(properties, k))
      full = {
        ...full,
        properties: Object.fromEntries(
          [...order, ...keys(properties)].map((k) => [k, properties[k]]),
        ),
      } as JSONSchemaInput
    }
    // A schema that accepts everything: nothing, or some string where a value is required.
    if (!isObj(full)) return full ? (position > 1 ? STRING : UNKNOWN) : NEVER
    const whole: JSONSchemaInput = full

    /** Whether nothing satisfies a schema, as far as one look tells: `false`, or no listed value fits. */
    const hopeless = (s: Schema): boolean =>
      !s || (isObj(s) && listed(s)?.some((v) => valid(s, v)) === false)

    /** Adds the keywords of a flattened schema to what is known so far. */
    const absorb = (parts: Parts, s: Schema): void => {
      if (!isObj(s)) {
        if (!s) parts.base = false
        return
      }
      const {
        $ref,
        allOf,
        anyOf,
        oneOf,
        not,
        if: _if,
        then: _then,
        else: _else,
        contains,
        minContains,
        maxContains,
        ...plain
      } = s
      const merged = mergeSchemas(parts.base, plain)
      // What one keyword cannot say twice is left to the final check, but for a second `pattern`.
      const { allOf: residue = undefined, ...rest } = isObj(merged) ? merged : {}
      parts.base = isObj(merged) ? rest : merged
      for (const unit of [s, ...many(allOf), ...many(residue)]) {
        if (!isObj(unit)) continue
        if (unit !== s && unit.pattern !== undefined) parts.patterns.push(unit.pattern)
        for (const group of [unit.anyOf, unit.oneOf]) {
          const branches = many(group)
          // With one branch there is nothing to choose: it applies like a member of `allOf`.
          if (branches.length === 1) take(parts, branches[0])
          else if (group !== undefined) parts.groups.push([branches, group === unit.oneOf])
        }
        if (unit.not !== undefined) parts.nots.push(unit.not)
        if (unit.if !== undefined) parts.conds.push(unit)
        if (unit.contains !== undefined) parts.contains.push(unit)
      }
    }

    /** Takes a schema that applies next to the one of this place into what is known so far. */
    const take = (parts: Parts, source: unknown): void => {
      absorb(parts, flat(source))
      for (const target of targets.get(source) ?? []) parts.expanded.add(target)
    }

    /**
     * The schema of this place, together with the `then` / `else` branches that apply.
     *
     * Branches can contradict each other: one was chosen for a property that another
     * one forbids. Then the branch that comes first stays, the value is generated
     * without the other, and the conditions are decided again on that value. If that
     * does not settle it, `backwards` lets the last branch come first.
     */
    const open = (applied: unknown[], backwards?: boolean): Parts => {
      const parts: Parts = {
        base: true,
        groups: [],
        nots: [],
        conds: [],
        contains: [],
        patterns: [],
        expanded: new Set([...visited, ...(targets.get(schema) ?? [])]),
      }
      absorb(parts, whole)
      for (const branch of backwards ? [...applied].reverse() : applied) {
        if (hopeless(mergeSchemas(parts.base, flat(branch)))) parts.skipped = true
        else take(parts, branch)
      }
      return parts
    }

    /** The instance type(s) a schema generates: its `type`, or what its keywords suggest. */
    const typeOf = (s: JSONSchemaInput): unknown =>
      many(s.type).some((t) => TYPES.includes(t as string) || t === 'integer')
        ? s.type
        : isObj(s.properties)
          ? 'object'
          : s.items !== undefined || s.prefixItems !== undefined
            ? 'array'
            : needy
              ? hinted(s)
              : undefined

    /**
     * `base`, changed so that what is generated from it does not satisfy `not`.
     * There can be several ways to do that: each further attempt takes the next one.
     */
    const exclude = (base: Schema, not: unknown): Schema => {
      const n = flat(not)
      // A schema that accepts everything cannot be failed.
      if (!isObj(n) || !keys(n).some((k) => KEYWORD.test(k))) return n === false && base
      if (!isObj(base)) return base
      // A type with few values: list the ones that are left.
      const all = few(base)
      if (all) {
        const rest = all.filter((v) => valid(base, v) && !valid(n, v))
        return rest.length > 0 && { ...base, enum: rest }
      }
      // None of its alternatives may hold.
      if (n.anyOf !== undefined) {
        return many(n.anyOf).reduce(exclude, base)
      }
      const own = typeOf(base)
      const banned = many(n.type)
      const left = (own === undefined ? TYPES : many(own)).filter(
        (t) => !banned.includes(t) && !(t === 'integer' && banned.includes('number')),
      )
      // It asks for a type that this schema does not have: nothing to do.
      if (banned.length && own !== undefined && left.length === many(own).length) return base
      // It asks for nothing but the type that this schema has.
      if (!left.length && keys(n).length < 2) return false
      const ways: Schema[] = []
      // Leave out a property that it requires.
      const required = many(base.required)
      for (const name of many(n.required)) {
        if (typeof name === 'string' && !required.includes(name)) {
          ways.push(mergeSchemas(base, { properties: { [name]: false } }))
        }
      }
      // Give one of its properties a value that it rejects.
      for (const [name, sub] of Object.entries(dict(n.properties))) {
        const merged = mergeSchemas(base, {
          required: [name],
          properties: { [name]: { not: sub } },
        })
        if (isObj(merged) && build(dict(merged.properties)[name] as Schema, 2, here) !== NEVER) {
          ways.push(merged)
          break
        }
      }
      // A schema without a type stays without one for as long as no value is a valid one.
      if (needy || own !== undefined) {
        // Be on the other side of one of its limits.
        for (const [keyword, [opposite, step]] of Object.entries(OPPOSITE)) {
          const limit = num(n[keyword])
          if (limit !== undefined && !(step && limit + step < 0)) {
            const type = hinted({ [keyword]: 0 })
            ways.push(mergeSchemas(base, { type, [opposite]: limit + step }))
          }
        }
        // Be of another type. A list of types is left alone: 1.4 chose from all of them,
        // and the final check sends a wrong choice back.
        if (banned.length && left.length && own === undefined) {
          ways.push({ ...base, type: left[0] } as JSONSchemaInput)
        }
      }
      // The last way is to change nothing and leave it to the final check.
      const possible = [...ways.filter((way) => way !== false), base]
      return possible[way % possible.length] as Schema
    }

    /** Whether no value can satisfy both schemas, as far as their types and required constants tell. */
    const apart = (a: Schema, b: Schema): boolean => {
      if (!isObj(a) || !isObj(b)) return !a || !b
      const kinds = (s: JSONSchemaInput): unknown[] | undefined =>
        (s.type !== undefined ? many(s.type) : listed(s)?.map(jsonType))?.map((t) =>
          t === 'integer' ? 'number' : t,
        )
      const kindsOfB = kinds(b)
      if (kindsOfB && kinds(a)?.every((t) => !kindsOfB.includes(t))) return true
      return keys(dict(a.properties)).some((k) => {
        const mine = listed(flat(dict(a.properties)[k]))
        const theirs = listed(flat(dict(b.properties)[k]))
        return (
          mine &&
          theirs &&
          many(a.required).includes(k) &&
          many(b.required).includes(k) &&
          !mine.some((v) => valid({ enum: theirs }, v))
        )
      })
    }

    const arrayNode = (
      s: JSONSchemaInput,
      contains: JSONSchemaInput[],
      ctx?: DynamicNodeContext,
    ): Node | undefined => {
      const prefix = many(s.prefixItems) as Schema[]
      const rest = (s.items ?? s.unevaluatedItems) as Schema | undefined
      const lo = num(s.minItems) ?? 0
      const hi = num(s.maxItems) ?? Number.POSITIVE_INFINITY
      const bounded =
        s.minItems !== undefined || s.maxItems !== undefined || s.uniqueItems !== undefined
      if (lo > hi) return NEVER
      if (!contains.length && !prefix.length) {
        let element = build(rest ?? true, 0, here)
        if (element === NEVER) {
          return lo ? NEVER : { kind: 'array', element: UNKNOWN, constraints: { maxLength: 0 } }
        }
        // Several items that have to differ, and nothing says what they are.
        if (element === UNKNOWN && s.uniqueItems === true && lo > 1) element = STRING
        const constraints: ArrayConstraints = {}
        if (num(s.minItems) !== undefined) constraints.minLength = s.minItems
        if (num(s.maxItems) !== undefined) constraints.maxLength = s.maxItems
        if (s.uniqueItems === true) constraints.uniqueItems = true
        return bounded ? { kind: 'array', element, constraints } : { kind: 'array', element }
      }
      if (!contains.length && !bounded) {
        const elements: Node[] = []
        for (const item of prefix) {
          const node = build(item, 0, here)
          if (node === NEVER) return { kind: 'tuple', elements }
          elements.push(node)
        }
        const more = isObj(rest) ? build(rest, 0, here) : NEVER
        return more === NEVER
          ? { kind: 'tuple', elements }
          : { kind: 'tuple', elements, rest: more }
      }
      // The length and the places of the `contains` matches take the random stream.
      if (!ctx) return undefined
      if (ctx.scenario === 'empty-state') return { kind: 'tuple', elements: [] }
      // A count that is absurd, or no count at all, must not become a loop or an array.
      const wanted = contains.flatMap((c) =>
        Array(Math.min(Math.max(Math.ceil(num(c.minContains) ?? 1), 0), 999)).fill(c.contains),
      )
      const min = num(s.minItems) ?? Math.min(1, hi)
      const max = Number.isFinite(hi) ? hi : Math.max(min, 3)
      const length = Math.min(
        Math.max(
          prefix.length
            ? prefix.length + (isObj(rest) ? ctx.prng.int(0, 2) : 0)
            : ctx.scenario === 'boundary-min'
              ? lo
              : ctx.scenario === 'boundary-max'
                ? max
                : ctx.prng.int(min, max),
          lo,
          wanted.length,
        ),
        hi,
        9999,
      )
      // Where more items than `maxContains` are to come, the others must not match.
      const capped = contains
        .filter((c) => (num(c.maxContains) ?? length) < length)
        .map((c) => c.contains)
      const elements: Node[] = []
      const plain = new Map<unknown, Node>()
      // Past the chosen length the array goes on for as long as a match is missing.
      for (let i = 0; i < hi && (i < length || wanted.length); i++) {
        const item = (i < prefix.length ? prefix[i] : rest) ?? true
        let node = NEVER
        // An item that the `contains` schemas still ask for, if this place allows it:
        // one item for as many of them as go together, but only once for each.
        let asked: Schema = item
        const met = new Set<unknown>()
        for (let w = 0; w < wanted.length; w++) {
          const both: Schema = { allOf: [asked, wanted[w]] }
          // A further way starts one place on: a match may have been put where it cannot be.
          const made = i < shift || met.has(wanted[w]) ? NEVER : build(both, 2, here)
          if (made !== NEVER) {
            node = made
            asked = both
            met.add(wanted.splice(w--, 1)[0])
          }
        }
        if (node === NEVER && i < length) {
          node =
            plain.get(item) ??
            build({ allOf: [item, ...capped.map((not) => ({ not }))] } as JSONSchemaInput, 2, here)
          plain.set(item, node)
        }
        // Nothing can stand here, so the array ends before it.
        if (node === NEVER) break
        elements.push(node)
      }
      return wanted.length || elements.length < lo ? NEVER : { kind: 'tuple', elements }
    }

    const objectNode = (s: JSONSchemaInput, ctx?: DynamicNodeContext): Node | undefined => {
      const props = dict(s.properties)
      const patterns = Object.entries(dict(s.patternProperties))
      const required = many(s.required).filter((k): k is string => typeof k === 'string')
      const extra = (s.additionalProperties ?? s.unevaluatedProperties) as Schema | undefined
      const min = num(s.minProperties) ?? 0
      const max = num(s.maxProperties) ?? Number.POSITIVE_INFINITY
      /** What a property of that name has to satisfy. */
      const governs = (name: string): Schema => {
        if (s.propertyNames !== undefined && !valid(s.propertyNames as Schema, name)) return false
        const hits = patterns.filter(([p]) => regex(p)?.test(name)).map((e) => e[1])
        if (Object.hasOwn(props, name)) hits.unshift(props[name] as Schema)
        return hits.length > 1 ? { allOf: hits } : (hits[0] ?? extra ?? true)
      }

      const entries: Record<string, Node> = {}
      const declared: [name: string, node: Node][] = []
      for (const name of new Set([...keys(props), ...required])) {
        const must = required.includes(name)
        const node = build(governs(name), must ? 2 : 1, here)
        if (node !== NEVER) declared.push([name, must ? node : { kind: 'optional', inner: node }])
        else if (must) return NEVER
      }
      // More properties than `maxProperties` allows: the last optional ones go.
      let room = max - declared.filter((e) => e[1].kind !== 'optional').length
      if (room < 0) return NEVER
      // The properties that are there for certain. An optional one whose schema names no
      // type may generate nothing, and where it says nothing, only a custom generator does.
      let count = 0
      const hollow = (node: Node): boolean => node.kind === 'optional' && unsure.has(node.inner)
      const silent = (node: Node): boolean => node.kind === 'optional' && node.inner === UNKNOWN
      for (const [name, node] of declared) {
        if (node.kind !== 'optional' || silent(node) || room > 0) {
          entries[name] = node
          // `room` is what `maxProperties` leaves for properties that may be there.
          if (node.kind === 'optional' && !silent(node)) room--
          if (!hollow(node)) count++
        }
      }
      // If `minProperties` asks for more than that, such properties get a value after all.
      for (const [name, node] of declared) {
        if (count < min && entries[name] === node && hollow(node) && (room > 0 || !silent(node))) {
          const made = build(governs(name), 2, here)
          if (made !== NEVER) {
            entries[name] = made
            if (silent(node)) room--
            count++
          }
        }
      }

      // Where the names of further properties come from, each with the schema of the value.
      const named: Node =
        s.propertyNames === undefined
          ? STRING
          : build({ allOf: [{ type: 'string' }, s.propertyNames as Schema] }, 2, here)
      const free: NameSource = (c, salt) => [`${c.generate(named, salt)}`]
      const sources: [name: NameSource, value: Schema][] = []
      for (const [source, sub] of patterns) {
        const pattern = regex(source)
        if (pattern && sub !== false) {
          sources.push([
            (c, salt) => {
              // A plain name if the pattern accepts it, which is what 1.4 generated. Else a
              // name made from the pattern, with the plain one after it where that is
              // allowed: in full, or less of it for where names have to be short.
              const name = `${c.generate(STRING, salt)}`
              const made = `${c.generate({ kind: 'string', constraints: { pattern } }, salt)}`
              return [name, made + name, made + name.slice(0, 3), made + name[0], made].filter(
                (candidate) => pattern.test(candidate),
              )
            },
            sub,
          ])
        }
      }
      const patterned = sources.length
      if (isObj(extra) && keys(extra).length) sources.push([free, extra])
      // Nothing is declared, but the values are described: a map from names to values.
      const map = !count && !required.length && sources.length > 0
      if (!map && count >= min) return { kind: 'object', entries }

      const [source] = sources
      if (
        map &&
        source &&
        sources.length < 2 &&
        s.propertyNames === undefined &&
        min < 2 &&
        max > 2
      ) {
        const value = build(source[1], 2, here)
        if (value === NEVER) return { kind: 'object', entries }
        const key: Node = patterned
          ? { kind: 'dynamic', generate: (c) => source[0](c)[0] ?? '' }
          : STRING
        return { kind: 'record', key, value }
      }

      // The names of the further properties take the random stream.
      if (!ctx) return undefined
      const target = Math.min(
        Math.max(map && ctx.scenario !== 'empty-state' ? ctx.prng.int(1, 3) : 0, min),
        max,
        count + 999,
      )
      if (!sources.length) sources.push([free, true])
      for (let i = 0; count < target && room > 0 && i < 4 * target + 4; i++) {
        const names = (sources[i % sources.length] as [NameSource, Schema])[0](ctx, `k${i}`)
        for (const name of names) {
          const node = Object.hasOwn(entries, name) ? NEVER : build(governs(name), 2, here)
          if (node !== NEVER) {
            entries[name] = node
            room--
            count++
            break
          }
        }
      }
      return { kind: 'object', entries }
    }

    /**
     * The node for a schema that has no `anyOf`, `oneOf`, `not` or `if` left.
     * `undefined` when it takes the random stream of `ctx` to decide and there is none.
     */
    const typed = (
      s: JSONSchemaInput,
      more: Pick<Parts, 'contains' | 'patterns'>,
      ctx?: DynamicNodeContext,
    ): Node | undefined => {
      const all = listed(s)
      if (all) {
        const values = all.filter((v) => valid(s, v) && valid(whole, v))
        const simple = (v: unknown) => /^(string|number|boolean)$/.test(typeof v)
        const oneOf = (list: unknown[]): Node =>
          list.every(simple)
            ? { kind: 'enum', values: list as string[] }
            : { kind: 'union', members: list.map(literal) }
        if (!values.length) return NEVER
        if (s.const !== undefined) return literal(values[0])
        // 1.4 chose among all the strings, numbers and booleans listed. When some of
        // them are not valid here, its choice stays wherever it is one of the others.
        const legacy = all.filter(simple)
        return values.every(simple) && values.length < legacy.length
          ? {
              kind: 'dynamic',
              generate: (c) => {
                const value = c.generate(oneOf(legacy))
                return values.includes(value) ? value : c.generate(oneOf(values))
              },
              test: (v) => values.includes(v),
            }
          : oneOf(values)
      }

      const types = many(typeOf(s))
      if (types.length > 1) {
        const members: Node[] = []
        for (const type of types) {
          const member = typed({ ...s, type } as JSONSchemaInput, more, ctx)
          if (!member) return undefined
          if (member !== NEVER) members.push(member)
        }
        return members.length > 1 ? { kind: 'union', members } : (members[0] ?? NEVER)
      }

      switch (types[0]) {
        case 'string': {
          const constraints: StringConstraints = {}
          if (num(s.minLength) !== undefined) constraints.minLength = s.minLength
          if (num(s.maxLength) !== undefined) constraints.maxLength = s.maxLength
          const pattern = regex(s.pattern)
          if (pattern) constraints.pattern = pattern
          if (typeof s.format === 'string') constraints.format = s.format
          if ((constraints.minLength ?? 0) > (constraints.maxLength ?? Number.POSITIVE_INFINITY)) {
            return NEVER
          }
          const node: Node = keys(constraints).length ? { kind: 'string', constraints } : STRING
          const patterns = [pattern, ...more.patterns.map(regex)].filter((p) => p !== undefined)
          const test = (v: unknown): boolean => patterns.every((p) => p.test(`${v}`)) && valid(s, v)
          if (pattern && (patterns.length > 1 || constraints.format)) {
            // The engine generates from one pattern, or from the format. To satisfy more than
            // one of these at once, texts are put together: from what each gives, with the
            // text of every pattern added before or after, or laid over the start or the end.
            const { format, ...limits } = constraints
            return {
              kind: 'dynamic',
              generate: (c) => {
                const first = c.generate(node)
                if (typeof first !== 'string' || test(first)) return first
                for (let i = 0; i < 16; i++) {
                  const text = (constraints: StringConstraints): string =>
                    `${c.generate({ kind: 'string', constraints }, i ? `s${i}` : undefined)}`
                  const parts = patterns.slice(0, 3).map((pattern) => text({ pattern }))
                  const size = Math.max((limits.minLength ?? 0) - parts.join('').length, 1)
                  let texts = [
                    text(format ? { format } : limits),
                    ...patterns.map((pattern) => text({ ...limits, pattern })),
                    text({ minLength: size, maxLength: size }),
                    '',
                  ]
                  for (const part of parts) {
                    texts = texts.flatMap((t) => [
                      t,
                      t + part,
                      part + t,
                      part + t.slice(part.length),
                      t.slice(0, -part.length) + part,
                    ])
                  }
                  const fit = texts.find(test)
                  if (fit !== undefined) return fit
                }
                return first
              },
              test,
            }
          }
          // JSON Schema's `time` has a time zone; the engine's, shared with the validators, has none.
          return s.format === 'time' && !pattern
            ? {
                kind: 'dynamic',
                generate: (c) => {
                  const time = c.generate(node)
                  return typeof time === 'string' ? `${time}Z` : time
                },
                test,
              }
            : node
        }
        case 'number':
        case 'integer': {
          const constraints: NumberConstraints = {}
          // Of an inclusive and an exclusive limit, the stricter one.
          let limit = num(s.minimum)
          if (limit !== undefined) {
            constraints.min = limit
            constraints.minInclusive = true
          }
          limit = num(s.exclusiveMinimum)
          if (limit !== undefined && !(limit < (constraints.min as number))) {
            constraints.min = limit
            constraints.minInclusive = false
          }
          limit = num(s.maximum)
          if (limit !== undefined) {
            constraints.max = limit
            constraints.maxInclusive = true
          }
          limit = num(s.exclusiveMaximum)
          if (limit !== undefined && !(limit > (constraints.max as number))) {
            constraints.max = limit
            constraints.maxInclusive = false
          }
          limit = num(s.multipleOf)
          if (limit !== undefined && limit > 0 && Number.isFinite(limit)) {
            constraints.multipleOf = limit
          }
          const kind = types[0]
          return viable(keys(constraints).length ? { kind, constraints } : { kind })
        }
        case 'boolean':
          return { kind: 'boolean' }
        case 'null':
          return { kind: 'null' }
        case 'array':
          return arrayNode(s, more.contains, ctx)
        case 'object':
          return objectNode(s, ctx)
        default:
          // Nothing tells the type. Where a value is needed, it is a string first; if
          // that is not valid, each further way takes another type.
          return needy ? typed({ ...s, type: TYPES[way % TYPES.length] }, more, ctx) : UNKNOWN
      }
    }

    /**
     * One attempt: choose the branches, generate, and apply the conditions that
     * the value decides until nothing changes or, with `check`, until the value is
     * valid. Returns the value and whether it will do.
     */
    const attempt = (
      context: DynamicNodeContext,
      first: number,
      round: number,
      check: boolean,
    ): [value: unknown, done: boolean] => {
      const ctx: DynamicNodeContext = round
        ? { ...context, generate: (node, salt = '') => context.generate(node, `${salt}~${round}`) }
        : context
      const picks = new Map<unknown, number>()
      /** The conditions that have been made to hold, or not to hold. */
      const steered = new Map<unknown, boolean>()
      let applied: unknown[] = []
      let backwards = false
      /** The schema with the chosen branches, before any `then` or `else`. */
      let plainBase: Schema = true
      let value: unknown
      needy = position > 1 || round > 0
      for (let pass = 0; pass < 6; pass++) {
        const parts = open(applied, backwards)
        // One branch of every `anyOf` and `oneOf`, also of those that a chosen branch brings.
        // The attempts go through the combinations like the digits of a counter.
        let stride = 1
        for (let g = 0; g < parts.groups.length && g < 64; g++) {
          const [branches, exclusive] = parts.groups[g] as [unknown[], boolean]
          const size = branches.length
          let index = picks.get(branches)
          const turn = Math.floor(round / stride)
          stride *= size || 1
          if (index === undefined) {
            // The first choice is the one 1.4 made: its unions, also one inside another,
            // all chose by the first number of the random stream at this path.
            index = (Math.floor(first * size) + turn) % size
            // A branch that contradicts what is known so far: the next one that does not.
            for (
              let i = 0;
              i < size && hopeless(mergeSchemas(parts.base, flat(branches[index])));
              i++
            ) {
              // 1.4 left a property out when it chose a branch that nothing satisfies.
              if (!g && !round && position === 1 && !flat(branches[index])) return [undefined, true]
              index = (index + 1) % size
            }
            picks.set(branches, index)
          }
          if (size) take(parts, branches[index])
          else parts.base = false
          if (exclusive) parts.nots.push(...branches.filter((_, i) => i !== index))
        }
        let base = parts.base
        here = parts.expanded
        if (!pass) plainBase = base
        way = Math.floor(round / stride)
        shift = way >> 2
        // 1.4 read neither `not` nor `contains`, and did not look at the other branches of
        // a `oneOf`. What it generated for the chosen branches is tried first, so that a
        // fixture stays as it was whenever it happens to satisfy all of that.
        const plain = check && !round && !pass && parts.contains.length + parts.nots.length > 0
        if (!plain) for (const not of parts.nots) base = exclude(base, not)
        const node = isObj(base)
          ? typed(base, plain ? { ...parts, contains: [] } : parts, ctx)
          : NEVER
        value = node && node !== NEVER ? ctx.generate(node) : undefined
        if (Array.isArray(value) && isObj(base) && base.uniqueItems === true) {
          const items = value
          value = items.filter((a, i) => !items.some((b, j) => j < i && valid({ const: a }, b)))
        }
        // No value at all can pass for valid, but it is no value for a required property.
        if (check && (value !== undefined || position < 2) && valid(whole, value)) {
          return [value, true]
        }

        // The branches that this value selects. Generating with them merged in keeps
        // every value whose schema they do not change, as a value follows from its path.
        const next: unknown[] = []
        for (const cond of parts.conds) {
          let holds = steered.get(cond) ?? valid(cond.if as Schema, value)
          // The branch that this selects contradicts the schema: no value can take it,
          // so the condition has to come out the other way.
          if (
            !steered.has(cond) &&
            !hopeless(plainBase) &&
            hopeless(mergeSchemas(plainBase, flat((holds ? cond.then : cond.else) ?? true)))
          ) {
            holds = !holds
            steered.set(cond, holds)
          }
          if (steered.has(cond)) {
            const requirement = requirements.get(cond.if) ?? ({ not: cond.if } as JSONSchemaInput)
            requirements.set(cond.if, requirement)
            next.push(holds ? cond.if : requirement)
          }
          const branch = holds ? cond.then : cond.else
          if (branch !== undefined) next.push(branch)
        }
        if (isObj(base) && isObj(value)) {
          for (const [name, sub] of Object.entries(dict(base.dependentSchemas))) {
            if (Object.hasOwn(value, name)) next.push(sub)
          }
          for (const [name, names] of Object.entries(dict(base.dependentRequired))) {
            if (Object.hasOwn(value, name)) {
              const requirement =
                requirements.get(names) ?? ({ required: names } as unknown as Schema)
              requirements.set(names, requirement)
              next.push(requirement)
            }
          }
        }
        if (
          !plain &&
          next.length === applied.length &&
          next.every((branch, i) => branch === applied[i])
        ) {
          // Nothing changes any more. If branches contradicted each other, the other order is left.
          if (!parts.skipped || backwards) break
          backwards = true
        }
        applied = next
      }
      return [value, !check]
    }

    const parts = open([])
    const { base, groups, nots, conds, contains } = parts
    here = parts.expanded
    if (
      !isObj(base) ||
      // No branch of an `anyOf` or `oneOf` goes together with the other keywords.
      groups.some(([branches]) => branches.every((b) => hopeless(mergeSchemas(base, flat(b))))) ||
      // Or a `not` rules out all there is.
      (!groups.length && !nots.reduce(exclude, base))
    ) {
      return NEVER
    }
    if (listed(base)) return typed(base, parts) as Node
    const [group] = groups
    if (group && groups.length + nots.length + conds.length + contains.length < 2) {
      if (!keys(base).some((k) => KEYWORD.test(k))) {
        // Nothing but one `anyOf` or `oneOf`: a union, if a value of one branch fits no other.
        const [branches, exclusive] = group
        const members = branches.map((branch) => build(branch as Schema, position, here))
        const flatBranches = branches.map(flat)
        if (
          !members.includes(NEVER) &&
          (!exclusive ||
            flatBranches.every((a, i) => flatBranches.every((b, j) => j <= i || apart(a, b))))
        ) {
          // Branches that all say nothing are one schema that says nothing.
          if (members.length && members.every((member) => member === UNKNOWN)) return UNKNOWN
          const union: Node = { kind: 'union', members }
          if (members.some((member) => unsure.has(member))) unsure.add(union)
          return members.length ? union : NEVER
        }
      }
    }
    // The node for the keywords that take no decision. If it cannot be generated, then
    // the whole schema cannot: every branch, `not` and condition only adds to them.
    const plain = typed(base, parts)
    if (
      plain === NEVER ||
      (plain &&
        !groups.length &&
        !nots.length &&
        !conds.length &&
        base.dependentSchemas === undefined &&
        base.dependentRequired === undefined)
    ) {
      return plain
    }

    const node: Node = {
      kind: 'dynamic',
      test: (value) => valid(whole, value),
      generate: (ctx) => {
        const check = !ctx.scenario || VALID.test(ctx.scenario)
        const first = ctx.prng.next()
        let fallback: unknown
        for (let round = 0; round < 12; round++) {
          const [value, done] = attempt(ctx, first, round, check)
          if (done) return value
          if (!round) fallback = value
          if (--retries < 0) break
        }
        return fallback
      },
    }
    if (!needy && typeOf(base) === undefined) unsure.add(node)
    return node
  }

  if (mode.strict) {
    const problems = findProblems(root, resolve)
    if (problems.length) {
      throw new Error(
        `fixture-gen: the JSON Schema has ${problems.length} problem(s) that strict mode does not accept:\n${problems.map((p) => `  - ${p}`).join('\n')}`,
      )
    }
  }
  const node = build(root, 0, new Set())
  if (!mode.strict) return node
  return {
    kind: 'dynamic',
    test: (value) => valid(root, value),
    generate: (ctx) => {
      const value = ctx.generate(node)
      if ((!ctx.scenario || VALID.test(ctx.scenario)) && !valid(root, value)) {
        throw new Error(
          'fixture-gen: no value that satisfies the JSON Schema could be generated (strict mode)',
        )
      }
      return value
    },
  }
}
