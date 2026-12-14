/**
 * The golden comparison for runtimes other than the one vitest runs in.
 *
 * `scripts/runtime-smoke.sh` bundles this module into plain JavaScript and calls it
 * under Node, Bun, Deno and the edge VM with the built package (`dist/`), so that every
 * runtime has to reproduce the committed golden files of the validator-free suites.
 */
import { type Api, type GoldenFile, SEEDS, describeMismatch, describeStaleGolden } from './harness'
import { PORTABLE_SUITES, portableSuites } from './portable'

export { PORTABLE_SUITES }

export interface GoldenCheckSummary {
  suites: number
  cases: number
  fixtures: number
}

/**
 * Generate the validator-free suites with `api` and compare them with `goldenFiles`
 * (parsed golden files by suite name). Throws an error describing the mismatches; returns
 * what was compared when there are none.
 */
export function checkGolden(
  api: Api,
  goldenFiles: Record<string, GoldenFile | undefined>,
  runtime: string,
): GoldenCheckSummary {
  const suites = portableSuites(api)
  const problems: string[] = []
  let cases = 0

  for (const suite of suites) {
    const golden = goldenFiles[suite.name]
    if (golden === undefined) {
      problems.push(`No golden data was bundled for suite "${suite.name}".`)
      continue
    }
    const stale = describeStaleGolden(suite, golden)
    if (stale) {
      problems.push(stale)
      continue
    }
    for (const testCase of suite.cases) {
      cases++
      const mismatch = describeMismatch(suite, testCase, golden, runtime)
      if (mismatch) problems.push(mismatch)
    }
  }

  if (problems.length > 0) {
    const shown = problems.slice(0, 5)
    const more = problems.length - shown.length
    throw new Error(
      [
        `${problems.length} golden check(s) failed on ${runtime}.`,
        ...shown,
        ...(more > 0 ? [`… and ${more} more.`] : []),
      ].join('\n\n'),
    )
  }

  return { suites: suites.length, cases, fixtures: cases * SEEDS.length }
}
