/**
 * `generate` stays lean: a bundle that imports only `generate` must not carry
 * the JSON Schema code (the reference registry, the validator, the merging and
 * the introspector), which only `generateFromJsonSchema` and
 * `generateFromOpenApi` need.
 *
 * The check runs on the built package, as a user's bundler would: one file, in
 * which a statement is dropped only if it provably has no effect. A call at the
 * top level of a JSON Schema module would be enough to keep that module, and
 * what it refers to, in every bundle. Without a fresh build the test is skipped.
 */
import { existsSync, readdirSync, statSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { build } from 'esbuild'
import { describe, expect, it } from 'vitest'

/** `dist/index.js`, or `undefined` when there is none or it is older than the sources. */
function builtIndex(): string | undefined {
  const index = resolve('dist/index.js')
  if (!existsSync(index)) return undefined
  const newestIn = (directory: string): number =>
    Math.max(
      ...readdirSync(directory, { withFileTypes: true }).map((entry) => {
        const path = join(directory, entry.name)
        return entry.isDirectory() ? newestIn(path) : statSync(path).mtimeMs
      }),
    )
  return statSync(index).mtimeMs >= newestIn(resolve('src')) ? index : undefined
}

/** The bundle of a module that imports `names` from the built package. */
async function bundle(index: string, names: string[]): Promise<string> {
  const result = await build({
    stdin: {
      contents: `import { ${names.join(', ')} } from ${JSON.stringify(index)}\nconsole.log(${names.join(', ')})\n`,
      resolveDir: resolve('.'),
    },
    bundle: true,
    format: 'esm',
    minify: true,
    write: false,
    logLevel: 'silent',
  })
  return result.outputFiles[0]?.text ?? ''
}

/** Text that only the JSON Schema modules contain: keywords, messages and the synthetic base URI. */
const JSON_SCHEMA_ONLY = [
  'unevaluatedProperties',
  'unevaluatedItems',
  'dependentSchemas',
  'dependentRequired',
  'minContains',
  'propertyNames',
  'prefixItems',
  'fixture-gen.invalid',
  'cannot resolve $ref',
  'strict mode',
]

const index = builtIndex()

describe.skipIf(index === undefined)('the built package', () => {
  it('keeps the JSON Schema code out of a bundle that imports only generate', async () => {
    const lean = await bundle(index as string, ['generate', 'generateMany', 'generateRelational'])

    for (const text of JSON_SCHEMA_ONLY) expect(lean, text).not.toContain(text)
  })

  it('has that code in a bundle that imports generateFromJsonSchema', async () => {
    // The texts above are the right ones to look for: here they are all present.
    const full = await bundle(index as string, ['generateFromJsonSchema'])
    const lean = await bundle(index as string, ['generate'])

    for (const text of JSON_SCHEMA_ONLY) expect(full, text).toContain(text)
    expect(lean.length).toBeLessThan(full.length * 0.7)
  })
})
