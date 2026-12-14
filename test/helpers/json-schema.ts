import { expect } from 'vitest'
import { type JSONSchemaInput, generateFromJsonSchema } from '../../src/index'
import { createRegistry } from '../../src/introspect/json-schema-refs'
import { validateJsonSchema } from '../../src/introspect/json-schema-validate'
import { createAjv } from './ajv'

/** The seeds every schema of the JSON Schema tests is generated with. */
export const SEEDS: readonly number[] = Array.from({ length: 25 }, (_, seed) => seed)

export interface FixtureCheck {
  /** Other documents, as for `generateFromJsonSchema`. */
  schemas?: Record<string, JSONSchemaInput> | JSONSchemaInput[]
  /**
   * Who says whether a fixture is valid. Ajv by default. `validator` is for the
   * few schemas on which Ajv is known to be wrong or which it cannot compile:
   * the test that uses it says which.
   */
  judge?: 'ajv' | 'validator'
  seeds?: readonly number[]
}

export type Judge = (value: unknown) => boolean

/** A function that says whether a value satisfies `schema`, by Ajv or by the library's validator. */
export function judgeOf(schema: JSONSchemaInput, check: FixtureCheck = {}): Judge {
  if (check.judge === 'validator') {
    const registry = createRegistry(schema, check.schemas)
    return (value) => validateJsonSchema(registry.root, value, registry.resolve)
  }
  const ajv = createAjv()
  if (Array.isArray(check.schemas)) for (const document of check.schemas) ajv.addSchema(document)
  else
    for (const [uri, document] of Object.entries(check.schemas ?? {})) ajv.addSchema(document, uri)
  const validate = ajv.compile(schema)
  return (value) => validate(value) as boolean
}

/** A fixture as text, with what `JSON.stringify` would drop made visible. */
export const show = (value: unknown): string =>
  JSON.stringify(value, (_key, item) => (item === undefined ? '<undefined>' : item)) ?? 'undefined'

/** One fixture for every seed. Fails if any of them throws. */
export function fixtures(schema: JSONSchemaInput, check: FixtureCheck = {}): unknown[] {
  return (check.seeds ?? SEEDS).map((seed) =>
    generateFromJsonSchema(schema, { seed, schemas: check.schemas }),
  )
}

/**
 * Generates `schema` with every seed and expects every fixture to be valid, and
 * to be plain JSON. Returns the fixtures for further assertions.
 */
export function expectValidFixtures(schema: JSONSchemaInput, check: FixtureCheck = {}): unknown[] {
  const isValid = judgeOf(schema, check)
  const values = fixtures(schema, check)
  const seeds = check.seeds ?? SEEDS
  const invalid = values
    .map((value, index) => ({ seed: seeds[index], value }))
    .filter(({ value }) => !isValid(value))
    .map(({ seed, value }) => `seed ${seed}: ${show(value)}`)
  expect(invalid, `invalid fixtures for ${JSON.stringify(schema)}`).toEqual([])
  for (const value of values) {
    // A fixture is a JSON value: nothing is `undefined`, at the root or inside.
    expect(value, show(value)).not.toBeUndefined()
    expect(JSON.parse(JSON.stringify(value)), show(value)).toStrictEqual(value)
  }
  return values
}
