import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { loadSchema } from '../../src/cli/loader'

describe('loadSchema', () => {
  it('loads a schema from a JS file with default export', async () => {
    const schema = await loadSchema(resolve('test/cli/fixtures/simple.js'))
    expect(schema).toBeDefined()
    expect(typeof schema).toBe('object')
  })

  it('returns the default export as the schema', async () => {
    const schema = await loadSchema(resolve('test/cli/fixtures/simple.js'))
    expect((schema as Record<string, unknown>)['~standard']).toBeDefined()
  })

  it('throws if file has no default or schema export', async () => {
    await expect(loadSchema(resolve('test/cli/fixtures/no-export.js'))).rejects.toThrow()
  })

  it('cache-busts when cacheBust is true', async () => {
    const a = await loadSchema(resolve('test/cli/fixtures/simple.js'), false)
    const b = await loadSchema(resolve('test/cli/fixtures/simple.js'), true)
    expect(a).toBeDefined()
    expect(b).toBeDefined()
  })
})

describe('loadSchema with cacheBust on a file that changes', () => {
  let dir: string
  let file: string

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'fg-loader-'))
    file = join(dir, 'schema.mjs')
  })

  afterEach(() => {
    vi.restoreAllMocks()
    rmSync(dir, { recursive: true, force: true })
  })

  it('returns what the file exports now, not what it exported at the first load', async () => {
    writeFileSync(file, 'export default { version: 1 }\n')
    expect(await loadSchema(file)).toEqual({ version: 1 })

    writeFileSync(file, 'export default { version: 2 }\n')
    expect(await loadSchema(file, true)).toEqual({ version: 2 })

    writeFileSync(file, 'export const schema = { version: 3 }\n')
    expect(await loadSchema(file, true)).toEqual({ version: 3 })
  })

  it('returns fresh contents for two loads within the same millisecond', async () => {
    vi.spyOn(Date, 'now').mockReturnValue(1_700_000_000_000)

    writeFileSync(file, 'export default { version: 1 }\n')
    expect(await loadSchema(file, true)).toEqual({ version: 1 })

    writeFileSync(file, 'export default { version: 2 }\n')
    expect(await loadSchema(file, true)).toEqual({ version: 2 })
  })

  it('reports a file that has lost its schema export', async () => {
    writeFileSync(file, 'export default { version: 1 }\n')
    await loadSchema(file)

    writeFileSync(file, 'export const notASchema = 1\n')
    await expect(loadSchema(file, true)).rejects.toThrow(
      `No default or named 'schema' export found in ${file}`,
    )
  })
})
