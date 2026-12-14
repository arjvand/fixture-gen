/**
 * Regenerates the golden files in test/golden/*.json from the catalogue in
 * test/golden/catalogue.ts.
 *
 *   npm run golden:update
 *
 * Run it only after an intended change to what fixture-gen generates, review the diff
 * under test/golden/, and commit it together with that change. If test/determinism.test.ts
 * fails and you did not change generation on purpose, the mismatch is a determinism bug:
 * regenerating would hide it.
 *
 * The script refuses to run without `--write` (the npm script passes it) and in CI, so
 * the golden files are never rewritten as a side effect of something else.
 */
import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join, relative, resolve } from 'node:path'
import process from 'node:process'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { build } from 'esbuild'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const goldenDir = join(root, 'test', 'golden')

function refuse(reason) {
  console.error(`golden:update refused: ${reason}`)
  process.exit(1)
}

function fail(reason) {
  console.error(`golden:update failed: ${reason}`)
  process.exit(1)
}

if (!process.argv.includes('--write')) {
  refuse(
    'this rewrites the committed golden files. Run `npm run golden:update` (or pass --write) ' +
      'only after an intended change to generation.',
  )
}
if (process.env.CI && process.env.CI !== 'false') {
  refuse('golden files are not regenerated in CI. Run it locally and commit the result.')
}

/** Bundle the TypeScript catalogue so that plain Node can import it. */
async function loadCatalogue() {
  // Inside the repository, so the bundle resolves the validators from node_modules.
  const outDir = join(root, 'node_modules', '.cache', 'fixture-gen-golden')
  const outfile = join(outDir, `catalogue-${process.pid}.mjs`)
  mkdirSync(outDir, { recursive: true })
  try {
    await build({
      entryPoints: [join(goldenDir, 'catalogue.ts')],
      outfile,
      bundle: true,
      format: 'esm',
      platform: 'node',
      target: 'node18',
      packages: 'external',
      logLevel: 'warning',
    })
    return await import(pathToFileURL(outfile).href)
  } finally {
    rmSync(outfile, { force: true })
  }
}

const { recordAll } = await loadCatalogue()
const files = recordAll().map((golden) => ({
  golden,
  path: join(goldenDir, `${golden.suite}.json`),
}))

const before = new Map(
  files.map(({ path }) => [path, existsSync(path) ? readFileSync(path, 'utf8') : undefined]),
)

for (const { golden, path } of files) {
  writeFileSync(path, `${JSON.stringify(golden)}\n`)
}

// Golden files of suites that no longer exist.
const expected = new Set(files.map(({ path }) => path))
const stale = readdirSync(goldenDir)
  .filter((name) => name.endsWith('.json'))
  .map((name) => join(goldenDir, name))
  .filter((path) => !expected.has(path))
for (const path of stale) rmSync(path)

// The repository formats JSON with Biome (`npm run lint` checks it), so Biome lays the
// files out: one line per value where it fits, otherwise one line per property.
const biome = join(root, 'node_modules', '@biomejs', 'biome', 'bin', 'biome')
const formatted = spawnSync(
  process.execPath,
  [biome, 'format', '--write', ...files.map(({ path }) => path)],
  { cwd: root, encoding: 'utf8' },
)
if (formatted.status !== 0) {
  console.error(formatted.stdout, formatted.stderr)
  fail('Biome could not format the golden files; they were written unformatted.')
}

// Formatting must not have touched the data.
for (const { golden, path } of files) {
  if (JSON.stringify(JSON.parse(readFileSync(path, 'utf8'))) !== JSON.stringify(golden)) {
    fail(`${relative(root, path)} does not read back as it was recorded.`)
  }
}

for (const { golden, path } of files) {
  const state =
    before.get(path) === undefined
      ? 'created'
      : before.get(path) === readFileSync(path, 'utf8')
        ? 'unchanged'
        : 'CHANGED'
  const cases = Object.keys(golden.cases).length
  console.log(
    `${state.padEnd(9)} ${relative(root, path)} (${cases} cases x ${golden.seeds.length} seeds)`,
  )
}
for (const path of stale) console.log(`removed   ${relative(root, path)}`)
console.log('\nReview `git diff test/golden` before committing.')
