import type { JSONSchemaDefinition, RefResolver } from './json-schema'

/**
 * Schema merging for the JSON Schema introspector.
 *
 * `mergeSchemas` intersects two schemas keyword by keyword. `flattenSchema`
 * uses it to fold a schema's `$ref` target and `allOf` members into the schema
 * itself. What one keyword cannot hold twice (a second `anyOf`, `pattern`, …)
 * is kept in `allOf` as residue, so nothing is dropped.
 *
 * Limits that contradict each other (`minimum` above `maximum`, …) and a
 * required property that is forbidden rule out one instance type, not every
 * value: the `type` of the result is narrowed, and the result is `false` only
 * when no type is left.
 *
 * The result is a generation aid. It accepts exactly what the inputs accept
 * together, except in these cases:
 *
 * - `patternProperties`: two different patterns, one on each side, that match
 *   the same key cannot be intersected. Likewise a key that one side names in
 *   `properties`, that matches a pattern only the other side has, while the
 *   naming side has a schema (not a boolean) as `additionalProperties`.
 * - `unevaluatedProperties` / `unevaluatedItems` are merged as if they sat in
 *   the merged schema. That is exact for a schema and its own `$ref`, `allOf`
 *   or chosen `anyOf` / `oneOf` / `then` / `else` branch, because the keyword
 *   sees through those. It is too permissive for two unrelated schemas of
 *   which one closes itself. Where it is known that a schema stands on its own
 *   (a `$ref` target or `allOf` member in `flattenSchema`, a subschema in a
 *   merge), it is closed first: see `closed`.
 * - `multipleOf`: whether one fraction divides another is decided by a
 *   floating-point division, as a validator decides whether a value is a
 *   multiple. With decimal fractions such as 0.1 that can be off by a rounding
 *   error; with integers and binary fractions it is exact.
 * - Annotations, identifiers and unknown keywords keep the first value seen.
 */

type Dict = Record<string, unknown>
type Rule = (x: never, y: never) => unknown
type Zipper = (x: never, y: never, key: string) => unknown
/** The limits that can contradict each other, as numbers so that they compare. */
type Limits = Record<
  | 'minimum'
  | 'maximum'
  | 'exclusiveMinimum'
  | 'exclusiveMaximum'
  | 'minLength'
  | 'maxLength'
  | 'minItems'
  | 'maxItems'
  | 'minProperties'
  | 'maxProperties',
  number
>

const isObj = (v: unknown): v is Dict => typeof v === 'object' && v !== null
const def = (v: unknown): boolean => v !== undefined
const arr = (v: unknown): unknown[] => (Array.isArray(v) ? v : def(v) ? [v] : [])
const obj = (v: unknown): Dict => (isObj(v) ? v : {})
const keys = Object.keys
/** `true`, `{}`, and anything that is not a schema: accepts every value. */
const blank = (v: unknown): boolean => !isObj(v) || !keys(v).length
/** Own value only: the maps hold user-chosen names such as `constructor`. */
const own = (o: Dict, k: string): unknown => (Object.hasOwn(o, k) ? o[k] : undefined)
/** Both lists without duplicates, in order of first appearance. */
const union = (x: unknown, y?: unknown): unknown[] => [...new Set([...arr(x), ...arr(y)])]

const eq = (a: unknown, b: unknown): boolean =>
  a === b ||
  (isObj(a) &&
    isObj(b) &&
    Array.isArray(a) === Array.isArray(b) &&
    keys(a).length === keys(b).length &&
    keys(a).every((k) => Object.hasOwn(b, k) && eq(a[k], b[k])))

/**
 * Combine two maps key by key: `a`'s keys in `a`'s order, then `b`'s new keys.
 * `f` gets `undefined` for a side that lacks the key; a key that `f` maps to
 * `undefined` is left out.
 */
const zip = (a: Dict, b: Dict, f: Zipper): Dict =>
  Object.fromEntries(
    (union(keys(a), keys(b)) as string[])
      .map((k) => [k, f(own(a, k) as never, own(b, k) as never, k)])
      .filter((e) => def(e[1])),
  )

const matches = (pattern: string, key: string): boolean => {
  // Unicode mode is what JSON Schema asks for; a pattern it rejects gets the legacy mode.
  for (const flags of ['u', '']) {
    try {
      return new RegExp(pattern, flags).test(key)
    } catch {}
  }
  return false
}

/**
 * What `schema` demands of the property `key`: its `properties` entry and every
 * matching `patternProperties` entry, or `additionalProperties` when there is
 * neither. `additionalProperties` never reaches a key that the same schema
 * object names or matches, which is why two schemas cannot be merged map by map.
 */
const view = (schema: Dict, key: string): JSONSchemaDefinition => {
  const hits = [
    own(obj(schema.properties), key),
    ...Object.entries(obj(schema.patternProperties))
      .filter((e) => matches(e[0], key))
      .map((e) => e[1]),
  ].filter(def) as JSONSchemaDefinition[]
  return hits.length ? hits.reduce(meet) : (schema.additionalProperties as boolean)
}

/** Does the schema say anything about individual property names? */
const keyed = (s: Dict): boolean =>
  def(s.properties) || def(s.patternProperties) || def(s.additionalProperties)

/** The keyword without which `k` means nothing. */
const headOf = (k: string): string | undefined =>
  k === 'then' || k === 'else'
    ? 'if'
    : k === 'minContains' || k === 'maxContains'
      ? 'contains'
      : undefined

/** The `type` value for a list of types, `null` when the list is empty. */
const typeOf = (types: unknown[]): unknown => (types.length > 1 ? types : (types[0] ?? null))

const max = Math.max
/**
 * Applies the rule of a keyword whose value is a number. A value that is not a
 * number says nothing, and is never compared: an object can throw when it is
 * turned into a number. If only one of the two is a number, that one stays.
 *
 * The rules that use it are written out as functions, with no call at the top
 * level of the module: a bundler has to see that importing it has no effect.
 */
const numeric = (x: unknown, y: unknown, rule: (x: number, y: number) => unknown): unknown =>
  typeof y !== 'number' ? x : typeof x !== 'number' ? y : rule(x, y)
const most: Rule = (x: unknown, y: unknown) => numeric(x, y, max)
const least: Rule = (x: unknown, y: unknown) => numeric(x, y, Math.min)
/** For a keyword that cannot hold two values: the second one goes to the residue. */
const apart = (): void => {}

/** The instance types. `integer` is a kind of `number`. */
const TYPES = ['null', 'boolean', 'object', 'array', 'number', 'string']

/**
 * How to combine two different values of a keyword. A rule returns `undefined`
 * when one keyword cannot hold both (the second value becomes residue), and
 * `null` when no value can satisfy both. A keyword without a rule keeps the
 * first value.
 */
const RULES: Record<string, Rule> = {
  type: (x: unknown, y: unknown) => {
    const other = arr(y)
    const has = (t: unknown) => other.includes(t)
    return typeOf(
      union(
        arr(x).map((t) =>
          has(t) || (t === 'integer' && has('number'))
            ? t
            : t === 'number' && has('integer')
              ? 'integer'
              : undefined,
        ),
      ).filter(def),
    )
  },
  const: () => null,
  enum: (x: unknown, y: unknown) => {
    const both = arr(x).filter((v) => arr(y).some((w) => eq(v, w)))
    return both.length ? both : null
  },
  minimum: most,
  exclusiveMinimum: most,
  minLength: most,
  minItems: most,
  minProperties: most,
  minContains: most,
  maximum: least,
  exclusiveMaximum: least,
  maxLength: least,
  maxItems: least,
  maxProperties: least,
  maxContains: least,
  multipleOf: (a: unknown, b: unknown) =>
    numeric(a, b, (x, y) => {
      const int = Number.isInteger
      if (int(x) && int(y)) {
        let gcd = x
        for (let rest = y; rest; ) [gcd, rest] = [rest, gcd % rest]
        return (x / gcd) * y
      }
      return int(y / x) ? y : int(x / y) ? x : undefined
    }),
  uniqueItems: () => true,
  required: union,
  dependentRequired: (x: unknown, y: unknown) => zip(obj(x), obj(y), union),
  dependentSchemas: (x: unknown, y: unknown) => zip(obj(x), obj(y), meet),
  items: meet,
  unevaluatedItems: meet,
  additionalProperties: meet,
  unevaluatedProperties: meet,
  propertyNames: meet,
  if: apart,
  contains: apart,
  anyOf: apart,
  oneOf: apart,
  not: apart,
  pattern: apart,
  format: apart,
  $ref: apart,
}

/**
 * A schema of its own that closes itself with `unevaluated*`: a `$ref` target,
 * an `allOf` member, or a subschema. It does not see what the schema around it,
 * or the schema it is merged with, evaluates. `unevaluatedProperties` therefore
 * means what `additionalProperties` means, and `unevaluatedItems` what `items`
 * means: both look at the schema's own keywords only, which is how `combine`
 * reads them. If the plain keyword is there already, nothing is left
 * unevaluated and the keyword is dropped.
 *
 * A schema is left as it is while it has a keyword that can evaluate more than
 * its `properties` and `prefixItems` say (`anyOf`, `oneOf`, `if`,
 * `dependentSchemas`, residue; `contains` for items): the documented
 * approximation remains for those.
 */
function closed(part: unknown): unknown {
  if (
    !isObj(part) ||
    [part.allOf, part.anyOf, part.oneOf, part.if, part.dependentSchemas].some(def)
  ) {
    return part
  }
  const { unevaluatedProperties, unevaluatedItems, ...rest } = part
  if (def(unevaluatedProperties)) rest.additionalProperties ??= unevaluatedProperties
  if (def(rest.contains)) rest.unevaluatedItems = unevaluatedItems
  else if (def(unevaluatedItems)) rest.items ??= unevaluatedItems
  return rest
}

/**
 * `mergeSchemas` for the subschemas at one place of two schemas (a property, an
 * item, …). Each of them is a schema of its own, so each one is closed first.
 */
function meet(a: JSONSchemaDefinition, b: JSONSchemaDefinition): JSONSchemaDefinition {
  return blank(a) || blank(b)
    ? mergeSchemas(a, b)
    : mergeSchemas(closed(a) as boolean, closed(b) as boolean)
}

/** The keywords of `a` and `b` as one schema. `b` has no `allOf`. */
function combine(a: Dict, b: Dict): Dict | false {
  let impossible = false
  const residue = new Set<unknown>()
  const bothKeyed = keyed(a) && keyed(b)
  const out = zip(a, b, (p: unknown, q: unknown, k: string) => {
    let x = p
    let y = q
    const head = headOf(k)
    if (head) {
      // A `then` without an `if` beside it means nothing, and it must not start
      // to mean something next to the `if` of the other side.
      if (!def(a[head])) x = undefined
      // The same goes for b. And when the two heads differ, b's whole group
      // goes to the residue.
      if (!def(b[head]) || (def(a[head]) && !eq(a[head], b[head]))) y = undefined
      else if (def(a[head]) && k === 'minContains') {
        // Both sides have the same `contains`, and a side without `minContains`
        // asks for one match.
        x ??= 1
        y ??= 1
      }
    }
    if (bothKeyed && k === 'properties') {
      return zip(obj(x), obj(y), (_x: unknown, _y: unknown, key: string) =>
        meet(view(a, key), view(b, key)),
      )
    }
    if (bothKeyed && k === 'patternProperties') {
      // A pattern that one side lacks falls under that side's `additionalProperties`.
      // If that is `false`, the pattern is dropped: the keys it matched are now
      // additional, so they stay forbidden, and a key that the other side names
      // keeps its entry in `properties`.
      const patterns = zip(obj(x), obj(y), (s: unknown, t: unknown) => {
        const u = s ?? a.additionalProperties
        const v = t ?? b.additionalProperties
        return (!def(s) && u === false) || (!def(t) && v === false)
          ? undefined
          : meet(u as boolean, v as boolean)
      })
      return blank(patterns) ? undefined : patterns
    }
    if (k === 'prefixItems' && def(x ?? a.items) && def(y ?? b.items)) {
      // A position that one side lacks falls under that side's `items`.
      return Array.from({ length: max(arr(x).length, arr(y).length) }, (_, i) =>
        meet((arr(x)[i] ?? a.items) as boolean, (arr(y)[i] ?? b.items) as boolean),
      )
    }
    if (k === 'enum') {
      // `const` is an `enum` of one value: every `enum` must contain it, and then
      // the `enum` adds nothing.
      const value = def(a.const) ? a.const : b.const
      if (def(value)) {
        impossible ||= [x, y].some((list) => def(list) && !arr(list).some((v) => eq(v, value)))
        return
      }
    }
    if (!def(x)) return y
    if (!def(y) || eq(x, y)) return x
    const rule = head === 'if' ? meet : (own(RULES, k) as Rule | undefined)
    // Without a rule the first value stays, whatever it is: `default: null` is a value.
    if (!rule) return x
    const merged = rule(x as never, y as never)
    impossible ||= merged === null
    if (!def(merged)) residue.add(k)
    return merged ?? x
  })
  if (impossible) return false

  // Limits that contradict each other, and a required property that is
  // forbidden, rule out one instance type. Values of other types still pass.
  // Only numbers are compared: see `numeric`.
  const n = Object.fromEntries(
    Object.entries(out).filter((e) => typeof e[1] === 'number'),
  ) as Limits
  const dead = [
    (n.minimum > n.maximum ||
      n.exclusiveMinimum >= n.maximum ||
      n.minimum >= n.exclusiveMaximum ||
      n.exclusiveMinimum >= n.exclusiveMaximum) &&
      'number',
    n.minLength > n.maxLength && 'string',
    n.minItems > n.maxItems && 'array',
    (n.minProperties > n.maxProperties ||
      arr(out.required).some((k) => view(out, k as string) === false)) &&
      'object',
  ] as unknown[]
  if (dead.some(Boolean)) {
    const type = typeOf(
      arr(out.type ?? TYPES).filter((t) => !dead.includes(t === 'integer' ? 'number' : t)),
    )
    if (type === null) return false
    out.type = type
  }

  const rest = Object.entries(b).filter((e) => residue.has(e[0]) || residue.has(headOf(e[0])))
  const member = Object.fromEntries(rest)
  const members = arr(out.allOf)
  if (rest.length && !members.some((m) => eq(m, member))) out.allOf = [...members, member]
  return out
}

/**
 * `a` and `b` as one schema. `a`'s own `allOf` is kept as it is. With `deep`
 * (used by `flattenSchema`), a `$ref` is an ordinary keyword and every `allOf`
 * member of `b` is folded in. Without it, the members are folded in only when
 * none of them has a `$ref`.
 */
function fold(a: JSONSchemaDefinition, b: unknown, deep?: boolean): JSONSchemaDefinition {
  if (a === false || b === false) return false
  if (!isObj(b)) return a
  const { allOf, ...rest } = b
  const members = arr(allOf)
  let out: JSONSchemaDefinition = combine(obj(a), rest)
  if (deep || !members.some((m) => def(obj(m).$ref))) {
    for (const m of members) out = fold(out, m, deep)
  } else if (out) {
    out = { ...out, allOf: [...arr((out as Dict).allOf), ...members] } as JSONSchemaDefinition
  }
  return out
}

/**
 * Best-effort intersection: a schema that accepts what both `a` and `b` accept,
 * i.e. approximately `{ allOf: [a, b] }` as a single schema object.
 * Returns `false` when the two are provably incompatible.
 *
 * `true` and `{}` change nothing: the other operand comes back as it is. A
 * schema with a top-level `$ref` cannot be merged here, so such a pair comes
 * back as `{ allOf: [a, b] }` for `flattenSchema` to resolve. An operand's own
 * `allOf` is folded in first, unless one of its members has a `$ref`. The
 * result has `a`'s keys in `a`'s order, then the keys that only `b` has.
 */
export function mergeSchemas(
  a: JSONSchemaDefinition,
  b: JSONSchemaDefinition,
): JSONSchemaDefinition {
  if (a === false || b === false) return false
  if (blank(b)) return isObj(a) ? a : isObj(b) ? b : true
  if (blank(a)) return b
  if (eq(a, b)) return a
  // A `$ref` cannot be resolved here: `flattenSchema` deals with the pair.
  if (def((a as Dict).$ref) || def((b as Dict).$ref)) return { allOf: [a, b] }
  return fold(fold({}, a), b)
}

function flatten(
  schema: JSONSchemaDefinition,
  resolve: RefResolver,
  seen: string[],
): JSONSchemaDefinition {
  if (!isObj(schema)) return schema
  const { $ref: ref, allOf, ...top } = schema
  const parts: unknown[] = []
  // A reference that is already being expanded is a cycle: it adds nothing.
  if (typeof ref === 'string' && !seen.includes(ref)) {
    const target = resolve(ref)
    parts.push(def(target) ? flatten(target as boolean, resolve, [...seen, ref]) : { $ref: ref })
  }
  for (const m of arr(allOf)) parts.push(flatten(m as boolean, resolve, seen))
  let out: JSONSchemaDefinition = top
  for (const part of parts) out = fold(out, closed(part), true)
  // Each residue member was compared with the `multipleOf` of its time. If that
  // has changed since, compare again, so that flattening twice changes nothing.
  return isObj(out) && def(out.allOf) && !Object.is(out.multipleOf, top.multipleOf)
    ? flatten(out, resolve, seen)
    : out
}

/**
 * Fold a schema's own `$ref` (together with its sibling keywords) and its
 * `allOf` members into one schema. Shallow: nested subschemas are left alone.
 *
 * The schema's own keywords come first, then the `$ref` target, then the
 * `allOf` members in order; targets and members are flattened before they are
 * folded in, and a reference that is already being expanded (a cycle) is
 * skipped. In the result:
 *
 * - There is no `$ref`, except one for which `resolve` returned `undefined`.
 * - An `unevaluatedProperties` or `unevaluatedItems` of a target or member has
 *   become `additionalProperties` or `items` where that says the same: see
 *   `closed`. The schema's own one is kept.
 * - An `allOf` holds only residue: keywords that the top level had already.
 *   A residue member has nothing but `anyOf`, `oneOf`, `not`, `if` / `then` /
 *   `else`, `contains` / `minContains` / `maxContains`, `pattern`, `format`,
 *   `multipleOf` and an unresolved `$ref`.
 * - Flattening the result again gives a deeply equal schema.
 */
export function flattenSchema(
  schema: JSONSchemaDefinition,
  resolve: RefResolver,
): JSONSchemaDefinition {
  return flatten(schema, resolve, [])
}
