export interface DiffEntry {
  path: string
  from: unknown
  to: unknown
}

export interface DiffResult {
  changed: DiffEntry[]
  added: DiffEntry[]
  removed: DiffEntry[]
}

/**
 * Compare two fixtures the way a snapshot file stores them. Both sides are brought to
 * their JSON form first, so a generated `Date` equals the ISO string read back from a
 * snapshot, and `watch` (generated vs generated) and `diff` (snapshot vs generated) go
 * through the same comparison.
 */
export function computeDiff(a: unknown, b: unknown): DiffResult {
  const result: DiffResult = { changed: [], added: [], removed: [] }
  walk(toJsonForm(a), toJsonForm(b), '', result)
  return result
}

/** The value as a snapshot file holds it: what `JSON.parse` returns for its JSON text. */
function toJsonForm(value: unknown): unknown {
  // There is no JSON text for a bare `undefined`, which is what an unsupported schema generates.
  const text: string | undefined = JSON.stringify(value)
  return text === undefined ? undefined : (JSON.parse(text) as unknown)
}

function walk(a: unknown, b: unknown, path: string, result: DiffResult): void {
  if (a === b) return
  if (Array.isArray(a) && Array.isArray(b)) {
    const length = Math.max(a.length, b.length)
    for (let index = 0; index < length; index++) {
      const p = path ? `${path}.${index}` : String(index)
      if (index >= a.length) {
        result.added.push({ path: p, from: undefined, to: b[index] })
      } else if (index >= b.length) {
        result.removed.push({ path: p, from: a[index], to: undefined })
      } else {
        walk(a[index], b[index], p, result)
      }
    }
  } else if (isPlainObject(a) && isPlainObject(b)) {
    const keys = new Set([...Object.keys(a), ...Object.keys(b)])
    for (const key of keys) {
      const p = path ? `${path}.${key}` : key
      // Own keys only: `constructor` or `toString` is a field name like any other.
      if (!Object.hasOwn(a, key)) {
        result.added.push({ path: p, from: undefined, to: b[key] })
      } else if (!Object.hasOwn(b, key)) {
        result.removed.push({ path: p, from: a[key], to: undefined })
      } else {
        walk(a[key], b[key], p, result)
      }
    }
  } else {
    result.changed.push({ path, from: a, to: b })
  }
}

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v)
}

export function hasDrift(result: DiffResult): boolean {
  return result.changed.length > 0 || result.added.length > 0 || result.removed.length > 0
}

export function formatDiffHuman(result: DiffResult): string {
  const lines: string[] = []
  for (const { path, from, to } of result.changed) {
    lines.push(`~ ${path}: ${JSON.stringify(from)} → ${JSON.stringify(to)}`)
  }
  for (const { path, to } of result.added) {
    lines.push(`+ ${path}: ${JSON.stringify(to)}`)
  }
  for (const { path, from } of result.removed) {
    lines.push(`- ${path}: ${JSON.stringify(from)}`)
  }
  return lines.join('\n')
}
