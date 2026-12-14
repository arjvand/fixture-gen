import { realpathSync } from 'node:fs'
import { createRequire } from 'node:module'
import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'

let lastReload = 0

// CommonJS modules are cached by file name. A query on the import URL does not reach
// that cache, so a reload has to drop the entry itself.
const commonJsCache = createRequire(import.meta.url).cache

function forgetCommonJsModule(file: string): void {
  delete commonJsCache[file]
  try {
    // The cache key is the real path when the schema file is reached through a symlink.
    delete commonJsCache[realpathSync(file)]
  } catch {
    // The file is gone: there is nothing to reload, and the import reports that.
  }
}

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
    forgetCommonJsModule(absolute)
  }
  const mod = (await import(url)) as Record<string, unknown>
  const schema = mod.default ?? mod.schema
  if (schema == null || typeof schema !== 'object') {
    throw new Error(`No default or named 'schema' export found in ${filePath}`)
  }
  return schema
}
