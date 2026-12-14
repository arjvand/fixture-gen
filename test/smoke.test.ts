import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { VERSION } from '../src/index'

describe('package skeleton', () => {
  it('exposes a VERSION export that matches package.json', () => {
    // The release bumps package.json; this fails when src/index.ts is not bumped with it.
    const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')) as {
      version: string
    }
    expect(VERSION).toBe(pkg.version)
  })
})
