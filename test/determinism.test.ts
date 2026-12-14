/**
 * Cross-machine determinism: generate the golden catalogue and compare it, exactly, with
 * the output that was recorded on another machine and committed under `test/golden/`.
 *
 * CI runs this file on Linux, macOS and Windows with several Node versions, and
 * `scripts/runtime-smoke.sh` runs the validator-free suites under Bun, Deno and the edge
 * VM as well. A machine that passes produces the same fixtures as the one that recorded
 * the files.
 *
 * This test never writes the golden files. After an intended change to what fixture-gen
 * generates, regenerate them with `npm run golden:update` and review the diff.
 */
import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { generate, generateMany } from '../src/index'
import { suites, typeboxFromTypeBox } from './golden/catalogue'
import {
  type GoldenFile,
  type GoldenSuite,
  describeMismatch,
  describeStaleGolden,
  goldenPath,
  recordSuite,
} from './golden/harness'
import { typeboxShapes } from './golden/portable'

const runtime = `node ${process.version} ${process.platform} ${process.arch}`

/**
 * The golden file is parsed, not compared as text, so line endings and whitespace of the
 * checkout do not matter.
 */
function readGolden(suite: GoldenSuite): GoldenFile {
  let text: string
  try {
    text = readFileSync(new URL(`./golden/${suite.name}.json`, import.meta.url), 'utf8')
  } catch (error) {
    throw new Error(
      [
        `Cannot read ${goldenPath(suite.name)} (${String(error)}).`,
        'Golden files are committed; if this suite is new, create its file with',
        '`npm run golden:update`.',
      ].join(' '),
    )
  }
  return JSON.parse(text) as GoldenFile
}

function describeGolden(title: string, suite: GoldenSuite): void {
  describe(title, () => {
    let cached: GoldenFile | undefined
    const golden = (): GoldenFile => {
      cached ??= readGolden(suite)
      return cached
    }

    it('has golden data for exactly the catalogued cases and seeds', () => {
      const problem = describeStaleGolden(suite, golden())
      if (problem) expect.fail(problem)
    })

    for (const testCase of suite.cases) {
      it(testCase.id, () => {
        const problem = describeMismatch(suite, testCase, golden(), runtime)
        if (problem) expect.fail(problem)
      })
    }
  })
}

describe('golden fixtures', () => {
  for (const suite of suites) describeGolden(suite.name, suite)

  // Same cases, same golden file, but with schemas from the real TypeBox builder: the
  // plain-object lookalikes that the runtime smoke test uses behave like TypeBox schemas.
  describeGolden('typebox, built with @sinclair/typebox', typeboxFromTypeBox)

  it('generates the same catalogue when it runs twice in one process', () => {
    for (const suite of suites) {
      expect(JSON.stringify(recordSuite(suite))).toBe(JSON.stringify(recordSuite(suite)))
    }
  })
})

describe('seeds', () => {
  const schema = typeboxShapes.Object({
    id: typeboxShapes.String({ format: 'uuid' }),
    score: typeboxShapes.Number(),
    tags: typeboxShapes.Array(typeboxShapes.String()),
  })

  it('uses seed 0 when no seed is given', () => {
    expect(generate(schema)).toEqual(generate(schema, { seed: 0 }))
    expect(generateMany(schema, 3)).toEqual(generateMany(schema, 3, { seed: 0 }))
  })

  it('reads a seed as an unsigned 32-bit integer', () => {
    // Seeds that differ by a multiple of 2^32 are the same seed, a negative seed wraps
    // around, and a fraction is dropped.
    expect(generate(schema, { seed: 2 ** 32 + 7 })).toEqual(generate(schema, { seed: 7 }))
    expect(generate(schema, { seed: -1 })).toEqual(generate(schema, { seed: 2 ** 32 - 1 }))
    expect(generate(schema, { seed: 7.9 })).toEqual(generate(schema, { seed: 7 }))
    expect(generate(schema, { seed: 7 })).not.toEqual(generate(schema, { seed: 8 }))
  })
})
