#!/usr/bin/env bash
#
# Cross-runtime smoke test of the built package (dist/).
#
# Every runtime imports fixture-gen from a throwaway consumer project, the way a user
# would, and runs two tests against it:
#
#   import test      the package resolves and its public exports are there
#   execution test   a fixture generates and satisfies its schema, and the validator-free
#                    suites of the golden catalogue (test/golden/typebox.json,
#                    json-schema.json, openapi.json) come out exactly as committed
#
# So V8 (Node, Deno), JavaScriptCore (Bun) and the edge VM all have to produce the same
# fixtures as the machine that recorded the golden files. On top of that:
#
#   - Node repeats the tests under LC_ALL=cs_CZ.UTF-8 TZ=Asia/Tehran, and fails if that
#     locale and time zone did not take effect: output must not depend on either.
#   - Deno runs a second time importing dist/index.js by path, with no --allow-*
#     permission at all: the library touches no file system, network or environment.
#
# Usage (build first: `npm run build`):
#
#   npm run test:runtime                             every runtime that is installed
#   RUNTIME_SMOKE_TARGET=node npm run test:runtime   one of: node, bun, deno, edge
#
# Without RUNTIME_SMOKE_TARGET, Bun and Deno are skipped when they are not installed and
# the summary says so. With it, a missing runtime is an error. "edge" needs nothing
# beyond the dev dependencies (@edge-runtime/vm runs on Node).
#
# Bun and Deno do not have to be installed globally; their npm packages work too:
#
#   npm install --prefix /tmp/fg-runtimes bun deno
#   PATH="/tmp/fg-runtimes/node_modules/.bin:$PATH" npm run test:runtime
#
# A golden mismatch here means the same as in test/determinism.test.ts: a determinism bug,
# or an intended output change that needs `npm run golden:update`.

set -euo pipefail

repo_root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"

# The locale and time zone of Node's second run. The locale needs no OS locale files:
# Node's ICU reads LC_ALL itself. Czech collation sorts "ch" after "h", unlike code-unit
# order, and Tehran is UTC+03:30.
foreign_locale="cs_CZ.UTF-8"
foreign_time_zone="Asia/Tehran"

fail() {
  echo "runtime-smoke: $*" >&2
  exit 1
}

target="$(printf '%s' "${RUNTIME_SMOKE_TARGET:-}" | tr '[:upper:]' '[:lower:]')"
case "$target" in
  '' | node | bun | deno | edge) ;;
  *) fail "unknown RUNTIME_SMOKE_TARGET \"${RUNTIME_SMOKE_TARGET}\" (expected node, bun, deno or edge)" ;;
esac

has_runtime() {
  command -v "$1" >/dev/null 2>&1
}

if [[ "$target" == bun || "$target" == deno ]] && ! has_runtime "$target"; then
  fail "RUNTIME_SMOKE_TARGET=$target, but \"$target\" is not on PATH. Install it, or unset RUNTIME_SMOKE_TARGET to skip runtimes that are missing."
fi

[[ -f "$repo_root/dist/index.js" ]] || fail "dist/index.js not found. Run \`npm run build\` first."

consumer_root="$(mktemp -d -t fixture-gen-runtime-XXXXXX)"
consumer_dir="$consumer_root/consumer"
shared_dir="$consumer_root/shared"
direct_dir="$consumer_root/direct"

# What is running right now, for the message when the script dies with `set -e`.
current="the setup"

cleanup() {
  local status=$?
  rm -rf "$consumer_root"
  if [[ $status -ne 0 && -n "$current" ]]; then
    echo "runtime-smoke: FAILED in $current" >&2
  fi
}

trap cleanup EXIT

mkdir -p "$consumer_dir/node_modules" "$shared_dir" "$direct_dir"
ln -sfn "$repo_root" "$consumer_dir/node_modules/fixture-gen"

cat >"$consumer_dir/package.json" <<EOF
{
  "name": "fixture-gen-runtime-smoke",
  "private": true,
  "type": "module",
  "dependencies": {
    "fixture-gen": "file:${repo_root}"
  }
}
EOF

# The tests themselves. They receive the package namespace and never import it, so the
# same file serves every way of importing the package.
cat >"$shared_dir/checks.mjs" <<'EOF'
import { checkGolden } from './golden-check.mjs'
import goldenFiles from './golden-data.mjs'

const EXPECTED_EXPORTS = {
  generate: 'function',
  generateMany: 'function',
  generateRelational: 'function',
  generateFromJsonSchema: 'function',
  generateFromOpenApi: 'function',
  toJsonSchema: 'function',
  defineScenario: 'function',
  clearScenarios: 'function',
  mergeOverrides: 'function',
  VERSION: 'string',
}

export function describeRuntime() {
  if (typeof Deno !== 'undefined') return `deno ${Deno.version.deno}`
  if (typeof Bun !== 'undefined') return `bun ${Bun.version}`
  if (typeof EdgeRuntime !== 'undefined') return 'edge-runtime'
  if (typeof process !== 'undefined' && process.versions?.node) return `node v${process.versions.node}`
  return 'unknown runtime'
}

/** Import test: every public export is there. */
function checkExports(pkg) {
  const problems = []
  for (const [name, type] of Object.entries(EXPECTED_EXPORTS)) {
    if (typeof pkg[name] !== type) problems.push(`${name} is ${typeof pkg[name]}, expected ${type}`)
  }
  if (problems.length > 0) throw new Error(`import test failed: ${problems.join('; ')}`)
  return Object.keys(EXPECTED_EXPORTS).length
}

/** Execution test, first half: a fixture generates and satisfies its schema. */
function checkGeneration({ generate }) {
  const kind = Symbol('TypeBox.Kind')
  const optional = Symbol('TypeBox.Optional')

  const schema = {
    [kind]: 'Object',
    type: 'object',
    properties: {
      id: { type: 'string', format: 'uuid' },
      name: { type: 'string', minLength: 4, maxLength: 12 },
      score: { type: 'integer', minimum: 10, maximum: 20 },
      nickname: { [optional]: true, type: 'string', minLength: 2, maxLength: 8 },
    },
    required: ['id', 'name', 'score'],
  }

  const first = generate(schema, { seed: 42 })
  const second = generate(schema, { seed: 42 })

  if (JSON.stringify(first) !== JSON.stringify(second)) {
    throw new Error('generate() is not deterministic for a fixed seed')
  }

  if (!first || typeof first !== 'object' || Array.isArray(first)) {
    throw new Error('expected an object fixture')
  }

  const { id, name, score, nickname } = first

  if (typeof id !== 'string' || !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(id)) {
    throw new Error('expected a generated uuid')
  }

  if (typeof name !== 'string' || name.length < 4 || name.length > 12) {
    throw new Error('expected a constrained string name')
  }

  if (!Number.isInteger(score) || score < 10 || score > 20) {
    throw new Error('expected a constrained integer score')
  }

  if (typeof nickname !== 'string' || nickname.length < 2 || nickname.length > 8) {
    throw new Error('expected a generated optional string field')
  }

  return first
}

/**
 * Run the import test and the execution test against the package namespace `pkg`.
 * `how` says how the package was imported, or under which conditions. Throws on failure.
 */
export function runChecks(pkg, how) {
  const runtime = describeRuntime()
  const exportCount = checkExports(pkg)
  const fixture = checkGeneration(pkg)
  // Second half of the execution test: the golden files.
  const golden = checkGolden(pkg, goldenFiles, `${runtime}, ${how}`)
  return {
    fixture,
    golden,
    report: [
      `  ${runtime}: ${how}`,
      `    ok  import test: all ${exportCount} public exports are present`,
      `    ok  execution test: a fixture generates and satisfies its schema; ` +
        `${golden.cases} golden cases (${golden.fixtures} fixtures) match`,
    ].join('\n'),
  }
}

/**
 * Fail unless this process really runs with a Czech default locale and the given time
 * zone. A runtime that ignored them would pass the golden check without showing anything.
 */
export function requireForeignEnvironment(expectedTimeZone) {
  const { locale, timeZone } = Intl.DateTimeFormat().resolvedOptions()
  const offsetMinutes = -new Date(0).getTimezoneOffset()
  const problems = []
  if (!/^cs\b/.test(locale)) problems.push(`the default locale is ${locale}, not Czech`)
  if ('ch'.localeCompare('d') <= 0) problems.push('the default collation sorts "ch" before "d"')
  if (timeZone !== expectedTimeZone) problems.push(`the time zone is ${timeZone}, not ${expectedTimeZone}`)
  if (offsetMinutes === 0) problems.push('local time has no offset from UTC')
  if (problems.length > 0) {
    throw new Error(
      `the requested locale and time zone did not take effect (${problems.join('; ')}), ` +
        'so this run cannot show that output is independent of them',
    )
  }
  const sign = offsetMinutes < 0 ? '-' : '+'
  const hours = String(Math.floor(Math.abs(offsetMinutes) / 60)).padStart(2, '0')
  const minutes = String(Math.abs(offsetMinutes) % 60).padStart(2, '0')
  return `locale ${locale}, time zone ${timeZone}, UTC${sign}${hours}:${minutes}`
}

/** Fail unless Deno runs without any permission (query only; nothing is requested). */
export function requireNoDenoPermissions() {
  const granted = ['read', 'write', 'net', 'env', 'run', 'ffi', 'sys'].filter(
    (name) => Deno.permissions.querySync({ name }).state === 'granted',
  )
  if (granted.length > 0) {
    throw new Error(`expected no Deno permissions, but these are granted: ${granted.join(', ')}`)
  }
}
EOF

# How a user imports the package: by name, resolved through node_modules.
cat >"$consumer_dir/smoke.mjs" <<'EOF'
import * as fixtureGen from 'fixture-gen'
import { runChecks } from '../shared/checks.mjs'

const result = runChecks(fixtureGen, 'package "fixture-gen" resolved through node_modules')

// The edge VM has no stdout of its own; its host reads the result from here.
globalThis.__fixtureGenSmoke = result
if (typeof EdgeRuntime === 'undefined') console.log(result.report)
EOF

# Node only: the same tests under a non-English locale and a non-UTC time zone.
cat >"$consumer_dir/smoke-foreign-env.mjs" <<'EOF'
import * as fixtureGen from 'fixture-gen'
import { requireForeignEnvironment, runChecks } from '../shared/checks.mjs'

const [settings, timeZone] = process.argv.slice(2)
const environment = requireForeignEnvironment(timeZone)
console.log(runChecks(fixtureGen, `again under ${settings} (in effect: ${environment})`).report)
EOF

cat >"$consumer_dir/smoke.ts" <<'EOF'
import { VERSION, generate, generateMany, generateRelational } from 'fixture-gen'
import type { StandardSchemaV1 } from 'fixture-gen'

const schema: StandardSchemaV1<unknown, { id: string; name: string }> = {
  '~standard': {
    version: 1,
    vendor: 'runtime-smoke',
    validate: (value) => ({ value: value as { id: string; name: string } }),
  },
}

const single: { id: string; name: string } = generate(schema, { seed: 42 })
const batch: Array<{ id: string; name: string }> = generateMany(schema, 2, { seed: 1 })
const relational = generateRelational(
  { users: schema },
  {
    counts: { users: 1 },
  },
)

const version: string = VERSION
const users: Array<{ id: string; name: string }> = relational.users

void single
void batch
void version
void users
EOF

# Turn the golden comparison (TypeScript, test/golden/runtime-check.ts) and the golden
# files it needs into plain modules next to checks.mjs, and write the Deno entry point
# that imports dist/index.js by its file URL.
prepare_golden_check() {
  REPO_ROOT="$repo_root" SHARED_DIR="$shared_dir" DIRECT_DIR="$direct_dir" node <<'NODE'
const { readFileSync, writeFileSync } = require('node:fs')
const { join } = require('node:path')
const { pathToFileURL } = require('node:url')

const { REPO_ROOT: repoRoot, SHARED_DIR: sharedDir, DIRECT_DIR: directDir } = process.env
const { build } = require(join(repoRoot, 'node_modules', 'esbuild'))

;(async () => {
  const check = join(sharedDir, 'golden-check.mjs')
  await build({
    entryPoints: [join(repoRoot, 'test', 'golden', 'runtime-check.ts')],
    outfile: check,
    bundle: true,
    format: 'esm',
    platform: 'neutral',
    target: 'es2022',
    logLevel: 'warning',
  })

  // Each runtime parses the committed text itself, as the vitest golden test does.
  const { PORTABLE_SUITES } = await import(pathToFileURL(check).href)
  const entries = PORTABLE_SUITES.map((suite) => {
    const text = readFileSync(join(repoRoot, 'test', 'golden', `${suite}.json`), 'utf8')
    return `  ${JSON.stringify(suite)}: JSON.parse(${JSON.stringify(text)}),`
  })
  writeFileSync(
    join(sharedDir, 'golden-data.mjs'),
    ['export default {', ...entries, '}', ''].join('\n'),
  )

  const dist = pathToFileURL(join(repoRoot, 'dist', 'index.js')).href
  writeFileSync(
    join(directDir, 'smoke.mjs'),
    [
      `import * as fixtureGen from ${JSON.stringify(dist)}`,
      "import { requireNoDenoPermissions, runChecks } from '../shared/checks.mjs'",
      '',
      'requireNoDenoPermissions()',
      "console.log(runChecks(fixtureGen, 'dist/index.js imported by path, no permissions').report)",
      '',
    ].join('\n'),
  )
})().catch((error) => {
  console.error(error)
  process.exit(1)
})
NODE
}

assert_packaging() {
  node -e "
    const fs = require('node:fs')
    const pkg = JSON.parse(fs.readFileSync('$repo_root/package.json', 'utf8'))
    if (pkg.dependencies && Object.keys(pkg.dependencies).length > 0) {
      throw new Error('runtime dependencies must stay empty')
    }
  "
}

run_typecheck() {
  "$repo_root/node_modules/typescript/bin/tsc" \
    --noEmit \
    --strict \
    --noUncheckedIndexedAccess \
    --module nodenext \
    --moduleResolution nodenext \
    --target es2022 \
    --skipLibCheck \
    smoke.ts
}

cd "$consumer_dir"

run_node_smoke() {
  node smoke.mjs
  env LC_ALL="$foreign_locale" TZ="$foreign_time_zone" \
    node smoke-foreign-env.mjs "LC_ALL=$foreign_locale TZ=$foreign_time_zone" "$foreign_time_zone"
}

run_bun_smoke() {
  bun smoke.mjs
}

# Issue #7: the Deno import test (FG-FUNC-003) and runtime execution test (FG-FUNC-063),
# once with the package resolved through node_modules and once with the built file
# imported by path. Neither run gets an --allow-* flag; --no-prompt turns a permission
# request into an error instead of a question. The second run also rules out a config
# file, a lockfile, npm: specifiers and remote modules.
run_deno_smoke() {
  deno run --no-prompt --node-modules-dir=manual smoke.mjs
  (cd "$direct_dir" && deno run --no-prompt --no-config --no-lock --no-npm --no-remote smoke.mjs)
}

run_edge_smoke() {
  REPO_ROOT="$repo_root" CONSUMER_DIR="$consumer_dir" node <<'NODE'
const { join } = require('node:path')
const { build } = require(join(process.env.REPO_ROOT, 'node_modules', 'esbuild'))
const { EdgeVM } = require(join(process.env.REPO_ROOT, 'node_modules', '@edge-runtime', 'vm'))

;(async () => {
  const consumerDir = process.env.CONSUMER_DIR
  const smokePath = join(consumerDir, 'smoke.mjs')
  const bundled = await build({
    entryPoints: [smokePath],
    bundle: true,
    format: 'iife',
    platform: 'browser',
    target: 'es2022',
    write: false,
  })
  const code = bundled.outputFiles[0] && bundled.outputFiles[0].text
  if (!code) throw new Error('edge bundle did not produce output')

  const vm = new EdgeVM()
  vm.evaluate(code)
  const value = vm.context.__fixtureGenSmoke
  if (!value || typeof value !== 'object') {
    throw new Error('edge smoke did not produce an object')
  }
  console.log(`${value.report}\n    (@edge-runtime/vm, hosted by node ${process.version})`)
})().catch((error) => {
  console.error(error)
  process.exit(1)
})
NODE
}

ran=""
skipped=""

# Not called from an `if`: a failing command inside has to stop the script (`set -e`).
run_target() {
  current="the $1 tests"
  "run_${1}_smoke"
  ran="${ran:+$ran, }$1"
}

run_if_installed() {
  if has_runtime "$1"; then
    run_target "$1"
  else
    skipped="${skipped:+$skipped, }$1"
    echo "  $1: SKIPPED, \"$1\" is not on PATH (RUNTIME_SMOKE_TARGET=$1 makes that an error)"
  fi
}

echo "runtime-smoke: testing the built package in $repo_root/dist"

current="the packaging check"
assert_packaging
echo "  ok  packaging: no runtime dependencies"

current="the type check of a consumer project"
run_typecheck
echo "  ok  types: a consumer project type-checks against the published declarations"

current="the preparation of the golden comparison"
prepare_golden_check

if [[ -n "$target" ]]; then
  run_target "$target"
else
  run_target node
  run_if_installed bun
  run_if_installed deno
  run_target edge
fi

current=""
echo "runtime-smoke: passed on ${ran}${skipped:+; skipped ${skipped} (not installed)}"
