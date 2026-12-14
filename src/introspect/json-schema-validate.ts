/**
 * A small JSON Schema validator for draft 2020-12, for use inside the
 * generator: it answers "does this value satisfy this schema" with a boolean
 * and nothing else. It is written for size, as one recursive function.
 *
 * Worth knowing before relying on a verdict:
 * - Only 2020-12 keyword forms are read. `$id`, `$anchor` and `$dynamicRef`
 *   are not: a `$ref` is whatever the resolver returns for it, or a JSON
 *   Pointer into the root schema.
 * - `multipleOf` is exact, see `isMultiple`.
 * - `format` asserts eight formats, see `FORMATS`.
 * - A property whose value is `undefined` is absent, and `undefined` itself
 *   has no type.
 */
import type { JSONSchemaDefinition, RefResolver } from './json-schema'

type Dict = Record<string, unknown>
type Entry = [key: unknown, value: unknown]
type Format = { test(s: string): boolean }

const isObject = (v: unknown): v is Dict => typeof v === 'object' && v !== null && !Array.isArray(v)

/**
 * A numeric keyword. A missing one, or one that is not a number, is NaN: every
 * comparison with it is false, which is exactly "no constraint".
 */
const num = (x: unknown): number => (typeof x === 'number' ? x : Number.NaN)

/** A keyword value as a list: `undefined` is empty, a non-array is one item. */
const list = (x: unknown): unknown[] => (Array.isArray(x) ? x : x === undefined ? [] : [x])

const entries = (x: unknown): [string, unknown][] => (x ? Object.entries(x) : [])

/** An own property, so that `constructor`, `__proto__` and friends are absent. */
const own = (o: unknown, k: unknown): unknown =>
  o != null && Object.hasOwn(o, k as PropertyKey) ? (o as Dict)[k as string] : undefined

/**
 * The children of a JSON value: array items by index, object properties by
 * name. A property whose value is `undefined` is absent. Scalars have none.
 */
const children = (v: unknown): Entry[] | undefined =>
  Array.isArray(v)
    ? [...v.entries()]
    : isObject(v)
      ? Object.entries(v).filter((e) => e[1] !== undefined)
      : undefined

const equal = (a: unknown, b: unknown): boolean => {
  if (a === b) return true
  const x = children(a)
  const y = children(b)
  return (
    !!x &&
    !!y &&
    Array.isArray(a) === Array.isArray(b) &&
    x.length === y.length &&
    x.every(([k, c]) => equal(c, own(b, k)))
  )
}

/** A number as `digits * 10 ** exponent`, read off its shortest decimal form. */
const decimal = (x: number): [digits: bigint, exponent: number] => {
  const [mantissa = '', exponent = 0] = String(x).split('e')
  const [int, fraction = ''] = mantissa.split('.')
  return [BigInt(int + fraction), +exponent - fraction.length]
}

/**
 * Whether `v` is a multiple of `m`: exactly so as floats, or exactly so in
 * decimal, where 0.3 is a multiple of 0.1 although 0.3 / 0.1 is not 3. There
 * is no tolerance: 0.1 + 0.2 is not a multiple of 0.1.
 */
const isMultiple = (v: number, m: number): boolean => {
  // Also true when there is no `multipleOf`: the remainder is NaN.
  if (!(v % m)) return true
  const [a, i] = decimal(v)
  const [b, j] = decimal(m)
  return !((a * 10n ** BigInt(Math.max(i - j, 0))) % (b * 10n ** BigInt(Math.max(j - i, 0))))
}

/** Compiles with the `u` flag, then without. `undefined` if neither works. */
const regex = (pattern: unknown): RegExp | undefined => {
  if (typeof pattern === 'string') {
    for (const flags of ['u', '']) {
      try {
        return new RegExp(pattern, flags)
      } catch {
        // try the next flag set
      }
    }
  }
  return undefined
}

const TIME = /^([01]\d|2[0-3]):[0-5]\d:[0-5]\d(\.\d+)?(z|[+-]([01]\d|2[0-3])(:?[0-5]\d)?)$/i
const IPV4 = /^((25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)(\.(?!$)|$)){4}$/

const isDate = (s: string): boolean =>
  /^\d{4}-\d\d-\d\d$/.test(s) &&
  // The calendar repeats every 400 years, and `Date.UTC` reads a year below
  // 100 as 19xx, so the day is checked in the matching year from 2000 on.
  new Date(Date.UTC(2000 + (+s.slice(0, 4) % 400), +s.slice(5, 7) - 1, +s.slice(8)))
    .toISOString()
    .slice(4, 10) === s.slice(4)

const isIpv6 = (s: string): boolean => {
  const i = s.lastIndexOf(':') + 1
  // A trailing dotted quad stands for the last two groups.
  const t = IPV4.test(s.slice(i)) ? `${s.slice(0, i)}0:0` : s
  const halves = t.split('::')
  const groups = t.split(':').filter(Boolean).length
  return (
    halves.length < 3 &&
    halves.every((h) => /^([\da-f]{1,4}(:(?!$)|$))*$/i.test(h)) &&
    (halves.length > 1 ? groups < 8 : groups === 8)
  )
}

/**
 * The formats that are asserted. Every other format is ignored.
 *
 * They follow `ajv-formats` v3 in its default (full) mode, where `time` and
 * `date-time` need a time zone. Known differences:
 * - `time`, `date-time`: a leap second (`23:59:60Z`) is rejected. Ajv accepts
 *   it, and with it a few times that are out of range (`24:59:00+01:00`).
 * - `time`, `date-time`: a fraction so long that the seconds round up to 60 as
 *   a float (`00:00:59.9999999999999999Z`) is accepted. Ajv rejects it.
 * - `uri`: a bracketed host (`http://[::1]/`) is checked for its characters
 *   only. Ajv parses it as an IPv6 or IPvFuture address.
 */
const FORMATS: Record<string, Format> = {
  date: { test: isDate },
  time: TIME,
  'date-time': {
    test: (s) => isDate(s.slice(0, 10)) && /^[t\s]/i.test(s.slice(10)) && TIME.test(s.slice(11)),
  },
  email:
    /^[\w!#$%&'*+/=?^`{|}~-]+(\.[\w!#$%&'*+/=?^`{|}~-]+)*@([a-z\d]([a-z\d-]*[a-z\d])?\.)+[a-z\d]([a-z\d-]*[a-z\d])?$/i,
  // scheme ":" then either "//" (or "/") userinfo "@" "[" host "]" port, or at
  // least one character; then path and query characters, then a fragment.
  uri: /^[a-z][a-z\d+.-]*:(\/\/?(([\w.~!$&'()*+,;=:-]|%[\da-f]{2})*@)?\[[\w.~!$&'()*+,;=:-]+\](:\d*)?(?![^/?#])|(?=[^?#]))([\w.~!$&'()*+,;=:@/?-]|%[\da-f]{2})*(#([\w.~!$&'()*+,;=:@/?-]|%[\da-f]{2})*)?$/i,
  uuid: /^(urn:uuid:)?[\da-f]{8}-([\da-f]{4}-){3}[\da-f]{12}$/i,
  ipv4: IPV4,
  ipv6: { test: isIpv6 },
}

/**
 * True when `value` satisfies `schema` under JSON Schema draft 2020-12
 * semantics, for the supported keywords. Unknown keywords are ignored.
 *
 * A `$ref` goes to `resolve` first. One that it does not know is read as a
 * JSON Pointer into `schema` if it starts with `#/` or is `#`, and counts as
 * satisfied otherwise. So to check a value against a part of a larger schema,
 * pass a resolver that knows the whole of it.
 */
export function validateJsonSchema(
  schema: JSONSchemaDefinition,
  value: unknown,
  resolve?: RefResolver,
): boolean {
  // Schemas and `$ref`s being checked right now, each with the values they are
  // being checked against. Meeting one again for the same value is a cycle.
  const active = new Map<unknown, Set<unknown>>()

  /** The target of a `$ref`, or `undefined` when there is none to find. */
  const deref = (ref: unknown): unknown => {
    if (typeof ref !== 'string') return undefined
    const found = resolve?.(ref)
    if (found !== undefined || !/^#(\/|$)/.test(ref)) return found
    // A JSON Pointer in a URI fragment, read against the root schema.
    let pointer = ref
    try {
      pointer = decodeURIComponent(ref)
    } catch {
      // a "%" that does not start an escape: read the pointer as written
    }
    return pointer
      .split('/')
      .slice(1)
      .reduce<unknown>(
        (at, token) => own(at, token.replace(/~1/g, '/').replace(/~0/g, '~')),
        schema,
      )
  }

  /**
   * Checks `v` against one schema. `out` collects the properties and items
   * this schema evaluated, for an `unevaluated*` keyword next to the caller.
   * `key` names the schema for cycle detection: the `$ref` string that led
   * here if there is one, as a resolver may build a new object on every call.
   */
  const check = (s: unknown, v: unknown, out?: Set<unknown>, key: unknown = s): boolean => {
    // `true`, and anything that is not a schema, accepts every value.
    if (!isObject(s)) return s !== false

    const busy = active.get(key) ?? new Set()
    if (busy.has(v)) return true
    active.set(key, busy.add(v))

    const isArray = Array.isArray(v)
    const isObj = isObject(v)
    const kids = children(v) ?? []
    const jsonType = v === null ? 'null' : isArray ? 'array' : typeof v
    // Keys of the children that some keyword of this schema has evaluated.
    const evaluated = new Set<unknown>()
    // A name that is not a string is a malformed `required`, such as the
    // `required: true` of draft 3, and asks for nothing.
    const has = (k: unknown) => typeof k !== 'string' || kids.some((e) => e[0] === k)
    // Applies a subschema to this same value, keeping what it evaluated.
    const inPlace = (sub: unknown, ref?: unknown) => check(sub, v, evaluated, ref)
    // Applies a subschema to every child nothing has evaluated so far.
    const rest = (sub: unknown) =>
      sub === undefined ||
      kids.every(([k, c]) => evaluated.has(k) || (evaluated.add(k) && check(sub, c)))
    const named = isArray ? s.prefixItems : s.properties

    // The order matters from `items` and `additionalProperties` on: each of
    // the two `rest` calls sees what the keywords before it have evaluated.
    const ok =
      // any value
      (s.type === undefined ||
        list(s.type).some((t) =>
          t === 'integer'
            ? Number.isInteger(v)
            : t === 'number'
              ? Number.isFinite(v)
              : t === jsonType && v !== undefined,
        )) &&
      (s.const === undefined || equal(s.const, v)) &&
      (s.enum === undefined || list(s.enum).some((e) => equal(e, v))) &&
      // numbers
      (typeof v !== 'number' ||
        !(
          v < num(s.minimum) ||
          v > num(s.maximum) ||
          v <= num(s.exclusiveMinimum) ||
          v >= num(s.exclusiveMaximum) ||
          !isMultiple(v, num(s.multipleOf))
        )) &&
      // strings, with their length in code points
      (typeof v !== 'string' ||
        (((n) => !(n < num(s.minLength) || n > num(s.maxLength)))([...v].length) &&
          regex(s.pattern)?.test(v) !== false &&
          (own(FORMATS, s.format) as Format | undefined)?.test(v) !== false)) &&
      // arrays
      (!isArray ||
        (!(v.length < num(s.minItems) || v.length > num(s.maxItems)) &&
          (s.uniqueItems !== true ||
            v.every((a, i) => v.every((b, j) => j >= i || !equal(a, b)))))) &&
      // objects
      (!isObj ||
        (!(kids.length < num(s.minProperties) || kids.length > num(s.maxProperties)) &&
          list(s.required).every(has) &&
          entries(s.dependentRequired).every(([k, need]) => !has(k) || list(need).every(has)) &&
          kids.every((e) => check(s.propertyNames, e[0])) &&
          entries(s.patternProperties).every(([p, sub]) => {
            const re = regex(p)
            return kids.every(
              ([k, c]) => !re?.test(k as string) || (evaluated.add(k) && check(sub, c)),
            )
          }))) &&
      // children: `prefixItems` or `properties`, then `items` or `additionalProperties`
      kids.every(([k, c]) => {
        const sub = own(named, k)
        return sub === undefined || (evaluated.add(k) && check(sub, c))
      }) &&
      rest(isArray ? s.items : s.additionalProperties) &&
      (!isArray ||
        s.contains === undefined ||
        ((n) => !(n < num(s.minContains ?? 1) || n > num(s.maxContains)))(
          kids.filter(([k, c]) => check(s.contains, c) && evaluated.add(k)).length,
        )) &&
      // in place: these hand on what they evaluated, except `not`
      inPlace(deref(s.$ref), s.$ref) &&
      list(s.allOf).every((sub) => inPlace(sub)) &&
      (s.anyOf === undefined || list(s.anyOf).filter((sub) => inPlace(sub)).length > 0) &&
      (s.oneOf === undefined || list(s.oneOf).filter((sub) => inPlace(sub)).length === 1) &&
      !check(s.not ?? false, v) &&
      (s.if === undefined || inPlace(inPlace(s.if) ? s.then : s.else)) &&
      (!isObj || entries(s.dependentSchemas).every(([k, sub]) => !has(k) || inPlace(sub))) &&
      rest(isArray ? s.unevaluatedItems : s.unevaluatedProperties)

    busy.delete(v)
    if (ok && out) evaluated.forEach(out.add, out)
    return ok
  }

  try {
    return check(schema, value)
  } catch {
    // A getter or resolver that throws, a value too deep for the stack, a
    // keyword holding a symbol: nothing that can be called valid.
    return false
  }
}
