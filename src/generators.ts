import { deriveSeed } from './hash'
import type { IntrospectedNode } from './introspect'
import { type Prng, createPrng } from './prng'

const DATE_ANCHOR = 946684800000
const DATE_SPREAD = 315360000000

export function generateBuiltinValue(
  node: IntrospectedNode,
  seed: number,
  path: readonly string[],
  generateChild: (node: IntrospectedNode, path: readonly string[]) => unknown,
  scenario?: string,
): unknown {
  const prng = createPrng(deriveSeed(seed, path.join('.')))

  switch (node.kind) {
    case 'string': {
      if (scenario === 'boundary-min') {
        if (node.constraints?.pattern) return generateFromPattern(node.constraints.pattern, prng)
        if (node.constraints?.format) return generateString(node.constraints, prng)
        return prng.string(node.constraints?.minLength ?? 0)
      }
      if (scenario === 'boundary-max') {
        if (node.constraints?.pattern) return generateFromPattern(node.constraints.pattern, prng)
        if (node.constraints?.format) return generateString(node.constraints, prng)
        const min = node.constraints?.minLength ?? 4
        const len = node.constraints?.maxLength ?? Math.max(min, 12)
        return prng.string(len)
      }
      return generateString(node.constraints, prng)
    }
    case 'number': {
      if (scenario === 'boundary-min') return numberRange(node.constraints)[0]
      if (scenario === 'boundary-max') return numberRange(node.constraints)[1]
      return generateNumber(node.constraints, prng)
    }
    case 'integer': {
      if (scenario === 'boundary-min') return integerRange(node.constraints)[0]
      if (scenario === 'boundary-max') return integerRange(node.constraints)[1]
      return generateInteger(node.constraints, prng)
    }
    case 'boolean':
      return prng.bool()
    case 'date':
      return new Date(DATE_ANCHOR + prng.int(0, DATE_SPREAD))
    case 'object': {
      if (scenario === 'missing-subtree' && path.length > 0) return null
      const result: Record<string, unknown> = {}
      for (const key of Object.keys(node.entries)) {
        const child = node.entries[key]
        if (child) {
          const value = generateChild(child, [...path, key])
          if (value !== undefined) result[key] = value
        }
      }
      return result
    }
    case 'array': {
      if (scenario === 'empty-state') return []
      if (scenario === 'boundary-min') {
        const length = node.constraints?.minLength ?? 0
        return generateArrayItems(node, length, path, generateChild, node.constraints?.uniqueItems)
      }
      if (scenario === 'boundary-max') {
        const min = node.constraints?.minLength ?? 1
        const length = node.constraints?.maxLength ?? Math.max(min, 3)
        return generateArrayItems(node, length, path, generateChild, node.constraints?.uniqueItems)
      }
      const length = defaultLength(node.constraints, prng)
      return generateArrayItems(node, length, path, generateChild, node.constraints?.uniqueItems)
    }
    case 'set': {
      if (scenario === 'empty-state') return new Set()
      if (scenario === 'boundary-min') {
        const length = node.constraints?.minLength ?? 0
        return new Set(
          generateArrayItems(node, length, path, generateChild, node.constraints?.uniqueItems),
        )
      }
      if (scenario === 'boundary-max') {
        const min = node.constraints?.minLength ?? 1
        const length = node.constraints?.maxLength ?? Math.max(min, 3)
        return new Set(
          generateArrayItems(node, length, path, generateChild, node.constraints?.uniqueItems),
        )
      }
      const length = defaultLength(node.constraints, prng)
      return new Set(
        generateArrayItems(node, length, path, generateChild, node.constraints?.uniqueItems),
      )
    }
    case 'tuple': {
      const values = node.elements.map((el, index) => generateChild(el, [...path, String(index)]))
      if (node.rest) {
        const extra = prng.int(0, 2)
        for (let i = 0; i < extra; i++) {
          values.push(generateChild(node.rest, [...path, String(node.elements.length + i)]))
        }
      }
      return values
    }
    case 'record': {
      if (scenario === 'empty-state') return {}
      const count = prng.int(1, 3)
      const result: Record<string, unknown> = {}
      for (let i = 0; i < count; i++) {
        const key = String(generateChild(node.key, [...path, '$key', String(i)]))
        result[key] = generateChild(node.value, [...path, '$value', key])
      }
      return result
    }
    case 'optional':
      if (scenario === 'empty-state') return undefined
      return generateChild(node.inner, path)
    case 'nullable':
      if (scenario === 'empty-state') return null
      return generateChild(node.inner, path)
    case 'default':
    case 'catch':
      return generateChild(node.inner, path)
    case 'union':
      return generateChild(prng.pick(node.members), path)
    case 'enum':
      return prng.pick(node.values)
    case 'literal':
      return node.value
    case 'null':
      return null
    case 'any':
      return 'fixture'
    default:
      return undefined
  }
}

// ── String ───────────────────────────────────────────────────────────────────

type StringConstraints = NonNullable<Extract<IntrospectedNode, { kind: 'string' }>['constraints']>
type NumberConstraints = NonNullable<Extract<IntrospectedNode, { kind: 'number' }>['constraints']>

function generateString(constraints: StringConstraints | undefined, prng: Prng): string {
  if (constraints?.pattern) {
    return generateFromPattern(constraints.pattern, prng)
  }
  if (constraints?.format) {
    switch (constraints.format) {
      case 'uuid':
        return generateUuid(prng)
      case 'email':
        return generateEmail(prng)
      case 'url':
      case 'uri':
        return generateUrl(prng)
      case 'datetime':
        return generateDatetime(prng)
      case 'date':
        return generateDateOnly(prng)
      case 'time':
        return generateTime(prng)
      case 'ip':
      case 'ipv4':
        return generateIpv4(prng)
      case 'ipv6':
        return generateIpv6(prng)
      case 'cuid':
        return `c${prng.string(24)}`
      case 'cuid2':
        return prng.string(24)
      case 'nanoid':
        return prng.string(21)
      case 'base64': {
        const b64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/'
        const len = prng.int(4, 16)
        let out = ''
        // 4n + 1 characters cannot be padded to valid base64, so draw one more.
        for (let i = 0; i < len + (len % 4 === 1 ? 1 : 0); i++) {
          out += b64[prng.int(0, b64.length - 1)] ?? 'A'
        }
        const pad = (4 - (out.length % 4)) % 4
        return out + '='.repeat(pad)
      }
      case 'emoji':
        return (['😀', '🎉', '🔥', '✨', '🌟'] as const)[prng.int(0, 4)] ?? '😀'
    }
  }
  // Default to at least 4 characters, unless `maxLength` leaves room for fewer.
  const min = constraints?.minLength ?? Math.min(4, constraints?.maxLength ?? 4)
  const max = constraints?.maxLength ?? Math.max(min, 12)
  return prng.string(prng.int(min, max))
}

// ── RegExp-to-string ─────────────────────────────────────────────────────────

/**
 * A lightweight, recursive-descent regex-to-string generator.
 *
 * Supported constructs:
 *   - Literal characters and most escape sequences (\d, \w, \s, \D, \W, \S, \n, \t, …)
 *   - Character classes ([a-z], [^…], \d inside classes, ranges)
 *   - Quantifiers: *, +, ?, {n}, {n,m}, {n,} (capped at reasonable maximums)
 *   - Alternation via |
 *   - Groups: capturing (...) and non-capturing (?:...)
 *   - Anchors ^ and $ (silently consumed)
 */
function generateFromPattern(pattern: RegExp, prng: Prng): string {
  const src = pattern.source
  let pos = 0

  /** Alternation: A | B | C */
  function parseAlternation(): () => string {
    const alts: Array<() => string> = [parseConcat()]
    while (pos < src.length && src[pos] === '|') {
      pos++
      alts.push(parseConcat())
    }
    if (alts.length === 1) return alts[0] as () => string
    return () => prng.pick(alts)()
  }

  /** Concatenation: AB */
  function parseConcat(): () => string {
    const parts: Array<() => string> = []
    while (pos < src.length && src[pos] !== '|' && src[pos] !== ')') {
      parts.push(parseQuantified())
    }
    if (parts.length === 1) return parts[0] as () => string
    return () => parts.map((p) => p()).join('')
  }

  /** An atom optionally followed by a quantifier */
  function parseQuantified(): () => string {
    const base = parseAtom()
    if (pos >= src.length) return base

    let min = 1
    let max = 1
    const ch = src[pos]

    if (ch === '*') {
      pos++
      min = 0
      max = 3
    } else if (ch === '+') {
      pos++
      min = 1
      max = 4
    } else if (ch === '?') {
      pos++
      min = 0
      max = 1
    } else if (ch === '{') {
      pos++ // skip '{'
      const numStart = pos
      while (pos < src.length && src[pos] !== '}' && src[pos] !== ',') pos++
      min = Number.parseInt(src.slice(numStart, pos), 10)
      if (src[pos] === ',') {
        pos++ // skip ','
        const maxStart = pos
        while (pos < src.length && src[pos] !== '}') pos++
        max = pos === maxStart ? min + 3 : Number.parseInt(src.slice(maxStart, pos), 10)
      } else {
        max = min
      }
      pos++ // skip '}'
    } else {
      return base
    }

    // consume lazy modifier '?' (treat same as greedy for generation)
    if (src[pos] === '?') pos++

    const lo = min
    const hi = max
    return () => {
      const count = prng.int(lo, hi)
      let out = ''
      for (let i = 0; i < count; i++) out += base()
      return out
    }
  }

  /** A single atomic unit: literal, escape, class, or group */
  function parseAtom(): () => string {
    const ch = src[pos]

    // Anchors — consume silently
    if (ch === '^' || ch === '$') {
      pos++
      return () => ''
    }

    // Wildcard
    if (ch === '.') {
      pos++
      const WILDCARD = 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789'
      return () => WILDCARD[prng.int(0, WILDCARD.length - 1)] ?? 'a'
    }

    // Group: (...) or (?:...)
    if (ch === '(') {
      pos++ // skip '('
      // Non-capturing group (?:...) or other (?...) modifiers
      if (src[pos] === '?' && src[pos + 1] === ':') {
        pos += 2
      } else if (src[pos] === '?') {
        // lookahead/lookbehind/flags — skip to matching ')'
        let depth = 1
        while (pos < src.length && depth > 0) {
          if (src[pos] === '(') depth++
          else if (src[pos] === ')') depth--
          pos++
        }
        return () => ''
      }
      const inner = parseAlternation()
      if (src[pos] === ')') pos++ // skip ')'
      return inner
    }

    // Character class: [...]
    if (ch === '[') {
      return parseCharClass()
    }

    // Escape sequence: \...
    if (ch === '\\') {
      return parseEscape()
    }

    // Plain literal character
    pos++
    const literal = ch ?? ''
    return () => literal
  }

  /** Parse \X escape sequences */
  function parseEscape(): () => string {
    pos++ // skip '\'
    const esc = src[pos++] ?? ''
    switch (esc) {
      case 'd': {
        return () => String(prng.int(0, 9))
      }
      case 'D': {
        const NONDIGIT = 'abcdefghijklmnopqrstuvwxyz'
        return () => NONDIGIT[prng.int(0, NONDIGIT.length - 1)] ?? 'a'
      }
      case 'w': {
        const WORD = 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789_'
        return () => WORD[prng.int(0, WORD.length - 1)] ?? 'a'
      }
      case 'W': {
        const NONWORD = '!@#$%^&*()-+'
        return () => NONWORD[prng.int(0, NONWORD.length - 1)] ?? '-'
      }
      case 's':
        return () => ' '
      case 'S': {
        const NONSPACE = 'abcdefghijklmnopqrstuvwxyz'
        return () => NONSPACE[prng.int(0, NONSPACE.length - 1)] ?? 'a'
      }
      case 'n':
        return () => '\n'
      case 'r':
        return () => '\r'
      case 't':
        return () => '\t'
      default:
        return () => esc
    }
  }

  /** Expand a \X escape sequence into an array of possible characters */
  function escapeToChars(esc: string): string[] {
    switch (esc) {
      case 'd':
        return '0123456789'.split('')
      case 'D':
        return 'abcdefghijklmnopqrstuvwxyz'.split('')
      case 'w':
        return 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789_'.split('')
      case 'W':
        return '!@#$%^&*()-+'.split('')
      case 's':
        return [' ', '\t']
      case 'S':
        return 'abcdefghijklmnopqrstuvwxyz'.split('')
      case 'n':
        return ['\n']
      case 'r':
        return ['\r']
      case 't':
        return ['\t']
      default:
        return [esc]
    }
  }

  /** Parse a character class [...] */
  function parseCharClass(): () => string {
    pos++ // skip '['
    const negated = src[pos] === '^'
    if (negated) pos++

    const chars: string[] = []
    while (pos < src.length && src[pos] !== ']') {
      if (src[pos] === '\\') {
        pos++ // skip '\'
        const esc = src[pos++] ?? ''
        for (const c of escapeToChars(esc)) chars.push(c)
      } else if (src[pos + 1] === '-' && src[pos + 2] !== undefined && src[pos + 2] !== ']') {
        // Range: a-z
        const from = (src[pos] ?? '').charCodeAt(0)
        const to = (src[pos + 2] ?? '').charCodeAt(0)
        pos += 3
        for (let i = from; i <= to; i++) chars.push(String.fromCharCode(i))
      } else {
        chars.push(src[pos++] ?? '')
      }
    }
    if (src[pos] === ']') pos++ // skip ']'

    if (negated) {
      // For negated classes use a printable ASCII set, excluding the matched chars
      const PRINTABLE = 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789'
        .split('')
        .filter((c) => !chars.includes(c))
      const pool = PRINTABLE.length > 0 ? PRINTABLE : ['x']
      return () => pool[prng.int(0, pool.length - 1)] ?? 'x'
    }

    const pool = chars.length > 0 ? chars : ['a']
    return () => pool[prng.int(0, pool.length - 1)] ?? ''
  }

  return parseAlternation()()
}

function generateUuid(prng: Prng): string {
  const h = () => prng.int(0, 15).toString(16)
  const hn = (n: number) => Array.from({ length: n }, h).join('')
  const variant = (['8', '9', 'a', 'b'] as const)[prng.int(0, 3)] ?? '8'
  return `${hn(8)}-${hn(4)}-4${hn(3)}-${variant}${hn(3)}-${hn(12)}`
}

function generateEmail(prng: Prng): string {
  const domains = ['example.com', 'test.org', 'mail.net'] as const
  return `${prng.string(prng.int(4, 8))}@${prng.pick(domains)}`
}

function generateUrl(prng: Prng): string {
  const tlds = ['com', 'org', 'net'] as const
  return `https://${prng.string(prng.int(4, 8))}.${prng.pick(tlds)}`
}

function generateDatetime(prng: Prng): string {
  const year = prng.int(2000, 2030)
  const month = String(prng.int(1, 12)).padStart(2, '0')
  const day = String(prng.int(1, 28)).padStart(2, '0')
  const hour = String(prng.int(0, 23)).padStart(2, '0')
  const min = String(prng.int(0, 59)).padStart(2, '0')
  const sec = String(prng.int(0, 59)).padStart(2, '0')
  return `${year}-${month}-${day}T${hour}:${min}:${sec}.000Z`
}

function generateDateOnly(prng: Prng): string {
  const year = prng.int(2000, 2030)
  const month = String(prng.int(1, 12)).padStart(2, '0')
  const day = String(prng.int(1, 28)).padStart(2, '0')
  return `${year}-${month}-${day}`
}

function generateTime(prng: Prng): string {
  const hour = String(prng.int(0, 23)).padStart(2, '0')
  const min = String(prng.int(0, 59)).padStart(2, '0')
  const sec = String(prng.int(0, 59)).padStart(2, '0')
  return `${hour}:${min}:${sec}`
}

function generateIpv4(prng: Prng): string {
  return `${prng.int(1, 254)}.${prng.int(0, 255)}.${prng.int(0, 255)}.${prng.int(1, 254)}`
}

function generateIpv6(prng: Prng): string {
  const p = () => prng.int(0, 65535).toString(16).padStart(4, '0')
  return `${p()}:${p()}:${p()}:${p()}:${p()}:${p()}:${p()}:${p()}`
}

/** Item count for an array or set: at least one by default, unless `maxLength` is 0. */
function defaultLength(
  constraints: { minLength?: number; maxLength?: number } | undefined,
  prng: Prng,
): number {
  const min = constraints?.minLength ?? Math.min(1, constraints?.maxLength ?? 1)
  const max = constraints?.maxLength ?? Math.max(min, 3)
  return prng.int(min, max)
}

function generateArrayItems(
  node: Extract<IntrospectedNode, { kind: 'array' }> | Extract<IntrospectedNode, { kind: 'set' }>,
  length: number,
  path: readonly string[],
  generateChild: (node: IntrospectedNode, path: readonly string[]) => unknown,
  uniqueItems?: boolean,
): unknown[] {
  if (!uniqueItems) {
    return Array.from({ length }, (_, index) =>
      generateChild(node.element, [...path, String(index)]),
    )
  }
  const seen = new Set<string>()
  const items: unknown[] = []
  let attempt = 0
  const maxAttempts = Math.max(length * 10, 50)
  while (items.length < length && attempt < maxAttempts) {
    const item = generateChild(node.element, [...path, `_u${attempt}`])
    const key = JSON.stringify(item)
    if (!seen.has(key)) {
      seen.add(key)
      items.push(item)
    }
    attempt++
  }
  // May return fewer than `length` items if the element's value space is too small to satisfy uniqueness within maxAttempts.
  return items
}

// ── Number ───────────────────────────────────────────────────────────────────

/**
 * The lowest and highest value to generate. Without a lower bound the range starts
 * at 0, or 1000 below an upper bound that is negative; without an upper bound it
 * ends 1000 above the lower one.
 */
function rangeOf(low: number | undefined, high: number | undefined): [lo: number, hi: number] {
  const lo = low ?? (high !== undefined && high < 0 ? high - 1000 : 0)
  return [lo, high ?? lo + 1000]
}

function numberRange(c: NumberConstraints | undefined): [lo: number, hi: number] {
  return rangeOf(
    c?.min === undefined ? undefined : c.minInclusive === false ? c.min + 1e-9 : c.min,
    c?.max === undefined ? undefined : c.maxInclusive === false ? c.max - 1e-9 : c.max,
  )
}

function integerRange(c: NumberConstraints | undefined): [lo: number, hi: number] {
  return rangeOf(
    c?.min === undefined
      ? undefined
      : c.minInclusive === false
        ? Math.floor(c.min) + 1
        : Math.ceil(c.min),
    c?.max === undefined
      ? undefined
      : c.maxInclusive === false
        ? Math.ceil(c.max) - 1
        : Math.floor(c.max),
  )
}

function generateNumber(constraints: NumberConstraints | undefined, prng: Prng): number {
  const [lo, hi] = numberRange(constraints)
  if (lo > hi) {
    throw new Error(
      `fixture-gen: contradictory number constraints — min (${constraints?.min}) is greater than max (${constraints?.max}). No valid value can be generated.`,
    )
  }
  return lo + prng.next() * (hi - lo)
}

function generateInteger(constraints: NumberConstraints | undefined, prng: Prng): number {
  const [lo, hi] = integerRange(constraints)
  if (lo > hi) {
    throw new Error(
      `fixture-gen: contradictory integer constraints — min (${constraints?.min}) is greater than max (${constraints?.max}). No valid value can be generated.`,
    )
  }
  return prng.int(lo, hi)
}
