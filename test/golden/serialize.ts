/**
 * Lossless encoding and exact comparison of generated fixtures for the golden files.
 *
 * This module has no imports, on purpose: the vitest golden test uses it, and
 * `scripts/runtime-smoke.sh` bundles it to run under Node, Bun, Deno and the edge VM.
 */

/** A fixture encoded into values that survive `JSON.stringify` / `JSON.parse` unchanged. */
export type Encoded = null | boolean | number | string | Encoded[] | { [key: string]: Encoded }

/**
 * Encode a generated value so that nothing JSON would drop or blur is lost:
 *
 * | Value                       | Encoded as                              |
 * | --------------------------- | --------------------------------------- |
 * | `undefined`                 | `{ "$undefined": true }`                |
 * | `NaN`, `±Infinity`, `-0`    | `{ "$number": "NaN" }` etc.             |
 * | `bigint`                    | `{ "$bigint": "123" }`                  |
 * | `Date`                      | `{ "$date": "<ISO 8601, UTC>" }`        |
 * | `Set`                       | `{ "$set": [...] }` in insertion order  |
 * | `Map`                       | `{ "$map": [[key, value], ...] }`       |
 *
 * Arrays and plain objects are encoded recursively and keep their order. A key of a
 * plain object that starts with `$` gets a second `$`, so it can never be read as a tag.
 * Anything else (functions, symbols, class instances) throws: a golden file must not
 * silently lose part of a fixture.
 */
export function encode(value: unknown): Encoded {
  if (value === null) return null
  switch (typeof value) {
    case 'string':
    case 'boolean':
      return value
    case 'number':
      if (Number.isNaN(value)) return { $number: 'NaN' }
      if (value === Number.POSITIVE_INFINITY) return { $number: 'Infinity' }
      if (value === Number.NEGATIVE_INFINITY) return { $number: '-Infinity' }
      if (Object.is(value, -0)) return { $number: '-0' }
      return value
    case 'undefined':
      return { $undefined: true }
    case 'bigint':
      return { $bigint: value.toString() }
    case 'object':
      return encodeObject(value as object)
    default:
      throw new Error(`golden: cannot encode a value of type ${typeof value}`)
  }
}

function encodeObject(value: object): Encoded {
  if (Array.isArray(value)) return Array.from(value, encode)

  const tag = Object.prototype.toString.call(value)
  if (tag === '[object Date]') {
    const time = (value as Date).getTime()
    return { $date: Number.isNaN(time) ? 'Invalid Date' : (value as Date).toISOString() }
  }
  if (tag === '[object Set]') return { $set: Array.from(value as Set<unknown>, encode) }
  if (tag === '[object Map]') {
    return {
      $map: Array.from(value as Map<unknown, unknown>, ([key, item]) => [
        encode(key),
        encode(item),
      ]),
    }
  }

  const proto = Object.getPrototypeOf(value)
  if (tag !== '[object Object]' || (proto !== null && Object.getPrototypeOf(proto) !== null)) {
    throw new Error(`golden: cannot encode ${tag}`)
  }
  const out: { [key: string]: Encoded } = {}
  for (const key of Object.keys(value)) {
    out[key.startsWith('$') ? `$${key}` : key] = encode((value as Record<string, unknown>)[key])
  }
  return out
}

/** Where two encoded fixtures first differ. */
export interface Difference {
  /** JSONPath-like location, e.g. `$.profile.tags[2]`. */
  path: string
  expected: string
  actual: string
}

const show = (value: Encoded | undefined): string =>
  value === undefined ? '(nothing)' : JSON.stringify(value)

const kindOf = (value: Encoded): string =>
  value === null ? 'null' : Array.isArray(value) ? 'array' : typeof value

/**
 * Compare two encoded fixtures exactly and return the first difference, if any.
 *
 * Numbers are compared with `Object.is`, never approximately. Object keys must match
 * in the same order, because key order is part of what a snapshot or a `JSON.stringify`
 * of a fixture shows.
 */
export function firstDifference(
  expected: Encoded,
  actual: Encoded,
  path = '$',
): Difference | undefined {
  const kind = kindOf(expected)
  if (kind !== kindOf(actual)) return { path, expected: show(expected), actual: show(actual) }

  if (kind === 'array') {
    const a = expected as Encoded[]
    const b = actual as Encoded[]
    for (let i = 0; i < Math.max(a.length, b.length); i++) {
      const left = a[i]
      const right = b[i]
      if (left === undefined || right === undefined) {
        return { path: `${path}[${i}]`, expected: show(left), actual: show(right) }
      }
      const inner = firstDifference(left, right, `${path}[${i}]`)
      if (inner) return inner
    }
    return undefined
  }

  if (kind === 'object') {
    const a = expected as { [key: string]: Encoded }
    const b = actual as { [key: string]: Encoded }
    const aKeys = Object.keys(a)
    const bKeys = Object.keys(b)
    if (aKeys.length !== bKeys.length || aKeys.some((key, i) => key !== bKeys[i])) {
      return {
        path: `${path} (keys, in order)`,
        expected: JSON.stringify(aKeys),
        actual: JSON.stringify(bKeys),
      }
    }
    for (const key of aKeys) {
      const inner = firstDifference(a[key] as Encoded, b[key] as Encoded, `${path}.${key}`)
      if (inner) return inner
    }
    return undefined
  }

  return Object.is(expected, actual)
    ? undefined
    : { path, expected: show(expected), actual: show(actual) }
}
