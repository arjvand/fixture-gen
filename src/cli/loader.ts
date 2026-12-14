import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'

let lastReload = 0

export async function loadSchema(filePath: string, cacheBust = false): Promise<object> {
  const absolute = resolve(filePath)
  let url = pathToFileURL(absolute).href
  if (cacheBust) {
    // The module cache is keyed by URL, so a stamp that repeats returns the module loaded
    // before. `Date.now()` repeats within a millisecond; never hand out the same value twice.
    lastReload = Math.max(Date.now(), lastReload + 1)
    // Not `?t=`: Vite-based runners (Vitest included) strip that parameter from module
    // ids, which turns every reload into a cache hit there.
    url += `?reload=${lastReload}`
  }
  const mod = (await import(url)) as Record<string, unknown>
  const schema = mod.default ?? mod.schema
  if (schema == null || typeof schema !== 'object') {
    throw new Error(`No default or named 'schema' export found in ${filePath}`)
  }
  return schema
}
