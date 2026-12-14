/**
 * Shared machinery of the golden fixtures: the seeds, the shape of a case, a suite and
 * a golden file, and how a suite is recorded and compared.
 *
 * Like `serialize.ts`, this module is validator-free and runtime-agnostic, so that
 * `scripts/runtime-smoke.sh` can bundle it for Node, Bun, Deno and the edge VM.
 */
import type * as FixtureGen from '../../src/index'
import { type Encoded, encode, firstDifference } from './serialize'

/** The part of the public API that the catalogue exercises. */
export type Api = Pick<
  typeof FixtureGen,
  | 'generate'
  | 'generateMany'
  | 'generateRelational'
  | 'generateFromJsonSchema'
  | 'generateFromOpenApi'
>

/**
 * Every case is generated once per seed.
 *
 * - `0` is the default seed.
 * - `42` is an ordinary small seed.
 * - `1_700_000_000_000` (a millisecond timestamp) does not fit in 32 bits.
 * - `Number.MAX_SAFE_INTEGER` is the largest seed a number holds exactly; `generateMany`
 *   adds the record index to it, which leaves the range of exact integers.
 * - `-42` is negative.
 */
export const SEEDS: readonly number[] = [0, 42, 1_700_000_000_000, Number.MAX_SAFE_INTEGER, -42]

export interface GoldenCase {
  /** Stable identifier within the suite; the key of the case in the golden file. */
  id: string
  /** Produce the fixture for one seed. Same seed, same value. */
  run: (seed: number) => unknown
}

export interface GoldenSuite {
  /** The golden data of the suite lives in `test/golden/<name>.json`. */
  name: string
  cases: GoldenCase[]
}

/** Parsed content of `test/golden/<suite>.json`. */
export interface GoldenFile {
  /** Bumped when the encoding of this file changes. */
  format: 1
  suite: string
  seeds: number[]
  /** Case id → `seed <n>` → encoded fixture. */
  cases: Record<string, Record<string, Encoded>>
}

export const GOLDEN_FORMAT = 1

/** Key of one seed's output inside a case. Not a bare number, so JSON keeps the order. */
export const seedKey = (seed: number): string => `seed ${seed}`

/** Path of a suite's golden file, relative to the repository root. */
export const goldenPath = (suite: string): string => `test/golden/${suite}.json`

/** Generate every case of a suite for every seed. */
export function recordSuite(suite: GoldenSuite): GoldenFile {
  const cases: GoldenFile['cases'] = {}
  for (const testCase of suite.cases) {
    if (Object.prototype.hasOwnProperty.call(cases, testCase.id)) {
      throw new Error(`golden: duplicate case id "${testCase.id}" in suite "${suite.name}"`)
    }
    const outputs: Record<string, Encoded> = {}
    for (const seed of SEEDS) outputs[seedKey(seed)] = encode(testCase.run(seed))
    cases[testCase.id] = outputs
  }
  return { format: GOLDEN_FORMAT, suite: suite.name, seeds: [...SEEDS], cases }
}

const HOW_TO_READ_A_MISMATCH = [
  'The output generated here differs from the committed golden file. That means one of two things:',
  '  1. A determinism bug: this machine or runtime produces different output than the one',
  '     that recorded the golden file, for the same fixture-gen code and the same seed.',
  '     Do not regenerate the golden files; the difference is the bug.',
  '  2. An intended change to what fixture-gen generates. Run `npm run golden:update`,',
  '     review the diff under test/golden/, and commit it together with the change.',
].join('\n')

const HOW_TO_FIX_A_STALE_FILE =
  'The golden file is out of step with the catalogue in test/golden/. If the catalogue changed ' +
  'on purpose, run `npm run golden:update`, review the diff under test/golden/, and commit it.'

/**
 * Check that a golden file was recorded from this catalogue: same format, same seeds,
 * same case ids. Returns a description of the problem, or `undefined`.
 */
export function describeStaleGolden(suite: GoldenSuite, golden: GoldenFile): string | undefined {
  const problems: string[] = []
  if (golden.format !== GOLDEN_FORMAT) {
    problems.push(`format is ${JSON.stringify(golden.format)}, expected ${GOLDEN_FORMAT}`)
  }
  if (golden.suite !== suite.name) {
    problems.push(`suite is ${JSON.stringify(golden.suite)}, expected "${suite.name}"`)
  }
  if (JSON.stringify(golden.seeds) !== JSON.stringify(SEEDS)) {
    problems.push(`seeds are ${JSON.stringify(golden.seeds)}, expected ${JSON.stringify(SEEDS)}`)
  }
  const recorded = Object.keys(golden.cases ?? {})
  const catalogued = suite.cases.map((testCase) => testCase.id)
  const missing = catalogued.filter((id) => !recorded.includes(id))
  const extra = recorded.filter((id) => !catalogued.includes(id))
  if (missing.length > 0) problems.push(`cases without golden data: ${missing.join(', ')}`)
  if (extra.length > 0) problems.push(`golden data without a case: ${extra.join(', ')}`)
  if (missing.length === 0 && extra.length === 0 && recorded.join('\n') !== catalogued.join('\n')) {
    problems.push('cases are in a different order than in the catalogue')
  }
  if (problems.length === 0) return undefined
  return [
    `${goldenPath(suite.name)} does not match the catalogue:`,
    ...problems.map((problem) => `  - ${problem}`),
    '',
    HOW_TO_FIX_A_STALE_FILE,
  ].join('\n')
}

/**
 * Generate one case for every seed and compare it, exactly, with the golden file.
 * Returns a full explanation of the first mismatch, or `undefined` when all seeds match.
 *
 * `runtime` names where the comparison ran (for example `node v22.1.0 linux x64`); it
 * only appears in the message.
 */
export function describeMismatch(
  suite: GoldenSuite,
  testCase: GoldenCase,
  golden: GoldenFile,
  runtime: string,
): string | undefined {
  const recorded = golden.cases?.[testCase.id]
  if (recorded === undefined) {
    return [
      `${goldenPath(suite.name)} has no golden data for case "${testCase.id}".`,
      '',
      HOW_TO_FIX_A_STALE_FILE,
    ].join('\n')
  }
  for (const seed of SEEDS) {
    const expected = recorded[seedKey(seed)]
    if (expected === undefined) {
      return [
        `${goldenPath(suite.name)} has no golden data for case "${testCase.id}", seed ${seed}.`,
        '',
        HOW_TO_FIX_A_STALE_FILE,
      ].join('\n')
    }
    const difference = firstDifference(expected, encode(testCase.run(seed)))
    if (difference) {
      return [
        `Golden mismatch in ${suite.name} › ${testCase.id}, seed ${seed}, at ${difference.path}`,
        `  expected (${goldenPath(suite.name)}): ${difference.expected}`,
        `  actual   (${runtime}): ${difference.actual}`,
        '',
        HOW_TO_READ_A_MISMATCH,
      ].join('\n')
    }
  }
  return undefined
}

/** Helper: one `generate(schema, { seed })` case per entry of `schemas`. */
export function generateCases(api: Api, schemas: Record<string, object>): GoldenCase[] {
  return Object.entries(schemas).map(([id, schema]) => ({
    id,
    run: (seed) => api.generate(schema, { seed }),
  }))
}
