import addFormats from 'ajv-formats'
import Ajv2020 from 'ajv/dist/2020'

/**
 * Ajv configured for JSON Schema draft 2020-12 with format assertions.
 *
 * This is the test oracle for JSON Schema work: a generated value is correct
 * when `createAjv().validate(schema, value)` is true. Ajv is a devDependency
 * only and must never be imported from `src/`.
 */
export function createAjv(schemas: object[] = []) {
  const ajv = new Ajv2020({ strict: false, allErrors: true, schemas })
  addFormats(ajv)
  return ajv
}
