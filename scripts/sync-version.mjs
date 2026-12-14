/**
 * Copies the version in package.json into the `VERSION` constant of src/index.ts.
 *
 *   npm run version-packages     # changeset version, then this script, then the formatter
 *
 * `changeset version` only rewrites package.json. Without this step a release would
 * publish a build whose `VERSION` export still names the previous version.
 * test/smoke.test.ts compares the two, so a mismatch also fails the test suite.
 */
import { readFileSync, writeFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import process from 'node:process'
import { fileURLToPath } from 'node:url'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const indexFile = resolve(root, 'src/index.ts')

const { version } = JSON.parse(readFileSync(resolve(root, 'package.json'), 'utf8'))
const source = readFileSync(indexFile, 'utf8')
const declaration = /^export const VERSION = '[^']*'$/m

if (typeof version !== 'string' || !declaration.test(source)) {
  console.error('sync-version failed: no version in package.json, or no VERSION in src/index.ts')
  process.exit(1)
}

const updated = source.replace(declaration, `export const VERSION = '${version}'`)
if (updated === source) {
  console.log(`VERSION is already ${version}`)
} else {
  writeFileSync(indexFile, updated)
  console.log(`VERSION set to ${version}`)
}
