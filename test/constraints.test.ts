import * as v from 'valibot'
import { describe, expect, it } from 'vitest'
import { z } from 'zod'
import { generate } from '../src/index'
import type { StandardSchemaV1 } from '../src/standard'

const validates = (schema: StandardSchemaV1, value: unknown): boolean => {
  const result = schema['~standard'].validate(value)
  if (result instanceof Promise) throw new Error('expected synchronous validation')
  return result.issues === undefined
}

describe('generate — string formats', () => {
  it('uuid format validates', () => {
    const schema = z.string().uuid()
    expect(validates(schema, generate(schema, { seed: 1 }))).toBe(true)
  })

  it('uuid matches uuid v4 pattern', () => {
    const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i
    expect(UUID_RE.test(generate(z.string().uuid(), { seed: 1 }) as string)).toBe(true)
  })

  it('email format validates', () => {
    const schema = z.string().email()
    expect(validates(schema, generate(schema, { seed: 1 }))).toBe(true)
  })

  it('email contains @', () => {
    const value = generate(z.string().email(), { seed: 1 }) as string
    expect(value).toContain('@')
  })

  it('url format validates', () => {
    const schema = z.string().url()
    expect(validates(schema, generate(schema, { seed: 1 }))).toBe(true)
  })

  it('datetime format validates', () => {
    const schema = z.string().datetime()
    expect(validates(schema, generate(schema, { seed: 1 }))).toBe(true)
  })

  it('ipv4 format validates', () => {
    const schema = z.string().ipv4()
    expect(validates(schema, generate(schema, { seed: 1 }))).toBe(true)
  })
})

describe('generate — string length constraints', () => {
  it('string min length is respected', () => {
    const schema = z.string().min(8)
    const value = generate(schema, { seed: 1 }) as string
    expect(value.length >= 8).toBe(true)
    expect(validates(schema, value)).toBe(true)
  })

  it('string max length is respected', () => {
    const schema = z.string().max(5)
    const value = generate(schema, { seed: 1 }) as string
    expect(value.length <= 5).toBe(true)
    expect(validates(schema, value)).toBe(true)
  })

  it('string min+max range is respected', () => {
    const schema = z.string().min(3).max(6)
    const value = generate(schema, { seed: 1 }) as string
    expect(value.length >= 3 && value.length <= 6).toBe(true)
    expect(validates(schema, value)).toBe(true)
  })
})

describe('generate — number constraints', () => {
  it('number min is respected', () => {
    const schema = z.number().min(100)
    const value = generate(schema, { seed: 1 }) as number
    expect(value >= 100).toBe(true)
    expect(validates(schema, value)).toBe(true)
  })

  it('number max is respected', () => {
    const schema = z.number().max(10)
    const value = generate(schema, { seed: 1 }) as number
    expect(value <= 10).toBe(true)
    expect(validates(schema, value)).toBe(true)
  })

  it('integer with min/max validates', () => {
    const schema = z.number().int().min(50).max(100)
    const value = generate(schema, { seed: 1 }) as number
    expect(Number.isInteger(value)).toBe(true)
    expect(value >= 50 && value <= 100).toBe(true)
    expect(validates(schema, value)).toBe(true)
  })

  it('positive integer validates', () => {
    const schema = z.number().int().positive()
    const value = generate(schema, { seed: 1 }) as number
    expect(value > 0).toBe(true)
    expect(Number.isInteger(value)).toBe(true)
    expect(validates(schema, value)).toBe(true)
  })
})

describe('generate — contradictory numeric constraints', () => {
  it('throws a descriptive error for number min > max', () => {
    const schema = z.number().min(100).max(10)
    expect(() => generate(schema, { seed: 1 })).toThrowError(/contradictory number constraints/)
  })

  it('throws a descriptive error for integer min > max', () => {
    const schema = z.number().int().min(100).max(10)
    expect(() => generate(schema, { seed: 1 })).toThrowError(/contradictory integer constraints/)
  })
})

describe('generate — regex pattern constraints', () => {
  it('phone number pattern validates', () => {
    const schema = z.object({ phone: z.string().regex(/^\d{3}-\d{3}-\d{4}$/) })
    const result = generate(schema, { seed: 1 }) as { phone: string }
    expect(/^\d{3}-\d{3}-\d{4}$/.test(result.phone)).toBe(true)
    expect(validates(schema, result)).toBe(true)
  })

  it('US zip code pattern validates', () => {
    const schema = z.string().regex(/^\d{5}(-\d{4})?$/)
    const value = generate(schema, { seed: 1 }) as string
    expect(/^\d{5}(-\d{4})?$/.test(value)).toBe(true)
    expect(validates(schema, value)).toBe(true)
  })

  it('hex color pattern validates', () => {
    const schema = z.string().regex(/^#[0-9a-fA-F]{6}$/)
    const value = generate(schema, { seed: 1 }) as string
    expect(/^#[0-9a-fA-F]{6}$/.test(value)).toBe(true)
    expect(validates(schema, value)).toBe(true)
  })

  it('word-only pattern validates', () => {
    const schema = z.string().regex(/^\w+$/)
    const value = generate(schema, { seed: 1 }) as string
    expect(/^\w+$/.test(value)).toBe(true)
    expect(validates(schema, value)).toBe(true)
  })

  it('alternation pattern validates', () => {
    const schema = z.string().regex(/^(foo|bar|baz)$/)
    const value = generate(schema, { seed: 1 }) as string
    expect(/^(foo|bar|baz)$/.test(value)).toBe(true)
    expect(validates(schema, value)).toBe(true)
  })

  it('generation is deterministic across same seed', () => {
    const schema = z.string().regex(/^\d{3}-\d{3}-\d{4}$/)
    const a = generate(schema, { seed: 42 })
    const b = generate(schema, { seed: 42 })
    expect(a).toBe(b)
  })

  it('different seeds produce different outputs', () => {
    const schema = z.string().regex(/^\d{10}$/)
    const a = generate(schema, { seed: 1 })
    const b = generate(schema, { seed: 2 })
    expect(a).not.toBe(b)
  })
})

describe('generate — one-sided and tight bounds', () => {
  const SEEDS = Array.from({ length: 25 }, (_, seed) => seed)
  const SCENARIOS = [undefined, 'boundary-min', 'boundary-max'] as const

  const expectAllValid = (schema: StandardSchemaV1, label: string) => {
    for (const scenario of SCENARIOS) {
      for (const seed of SEEDS) {
        const value = generate(schema, { seed, scenario })
        expect(validates(schema, value), `${label}, seed ${seed}, ${scenario}: ${value}`).toBe(true)
      }
    }
  }

  it('number with only an upper bound below zero', () => {
    expectAllValid(z.number().max(-5), 'max(-5)')
    expectAllValid(z.number().negative(), 'negative()')
    expectAllValid(z.number().lt(-0.5), 'lt(-0.5)')
  })

  it('integer with only an upper bound below zero', () => {
    expectAllValid(z.number().int().max(-1), 'int max(-1)')
    expectAllValid(z.number().int().negative(), 'int negative()')
    expectAllValid(z.number().int().lt(-10), 'int lt(-10)')
  })

  it('keeps starting at zero when the upper bound is not negative', () => {
    for (const seed of SEEDS) {
      const value = generate(z.number().int().max(3), { seed })
      expect(value).toBeGreaterThanOrEqual(0)
      expect(value).toBeLessThanOrEqual(3)
    }
  })

  it('string with maxLength below the default minimum length', () => {
    for (const max of [0, 1, 2, 3]) {
      const schema = z.string().max(max)
      for (const seed of SEEDS) {
        const value = generate(schema, { seed })
        expect(value.length, `max(${max}), seed ${seed}`).toBeLessThanOrEqual(max)
        expect(validates(schema, value)).toBe(true)
      }
    }
  })

  it('array with a maximum of zero or one item and no minimum', () => {
    for (const seed of SEEDS) {
      expect(generate(z.array(z.string()).max(0), { seed })).toEqual([])
      expect(generate(z.array(z.string()).max(1), { seed }).length).toBe(1)
    }
  })

  it('base64 strings are valid for every generated length', () => {
    const schema = z.string().base64()
    for (let seed = 0; seed < 200; seed++) {
      const value = generate(schema, { seed })
      expect(validates(schema, value), `seed ${seed}: ${value}`).toBe(true)
    }
  })
})

describe('generate — a pattern next to length limits', () => {
  it.each<[string, StandardSchemaV1]>([
    [
      'an open quantifier',
      z
        .string()
        .min(6)
        .max(8)
        .regex(/^[a-c]+$/),
    ],
    ['a minimum alone', z.string().min(20).regex(/^\w+$/)],
    [
      'a maximum alone',
      z
        .string()
        .max(3)
        .regex(/^[a-z]+-?[a-z]*$/),
    ],
    [
      'several quantifiers',
      z
        .string()
        .min(10)
        .max(10)
        .regex(/^[A-Z][a-z]+ [A-Z][a-z]+$/),
    ],
    [
      'a repeated group',
      z
        .string()
        .min(12)
        .max(40)
        .regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/),
    ],
    ['a pattern that is not anchored', z.string().min(10).regex(/[0-9]/)],
    [
      'a global pattern',
      z
        .string()
        .min(8)
        .max(9)
        .regex(/^[a-f0-9]+$/g),
    ],
    ['Valibot', v.pipe(v.string(), v.minLength(8), v.maxLength(10), v.regex(/^[a-f0-9]+$/))],
  ])('%s', (_name, schema) => {
    for (const scenario of [undefined, 'boundary-min', 'boundary-max']) {
      for (let seed = 0; seed < 50; seed++) {
        const value = generate(schema, { seed, scenario })
        expect(validates(schema, value), `seed ${seed}, ${scenario}: ${value}`).toBe(true)
      }
    }
  })

  it('tries again when the text does not match, as with a lookahead', () => {
    const password = z.string().regex(/^(?=.*[A-Z])(?=.*\d).{8,}$/)
    for (let seed = 0; seed < 50; seed++) {
      const value = generate(password, { seed })
      expect(validates(password, value), `seed ${seed}: ${value}`).toBe(true)
    }
  })

  it('keeps the text of the pattern alone when that fits already', () => {
    for (let seed = 0; seed < 50; seed++) {
      const free = generate(z.string().regex(/^[a-z]{2,6}$/), { seed })
      const limited = generate(
        z
          .string()
          .max(4)
          .regex(/^[a-z]{2,6}$/),
        { seed },
      )
      if (free.length <= 4) expect(limited).toBe(free)
    }
  })

  it('returns in reasonable time when the limits ask for the impossible', () => {
    const contradiction = z
      .string()
      .min(1e9)
      .regex(/^[a-z]{2}$/)
    expect(generate(contradiction, { seed: 1 })).toMatch(/^[a-z]{2}$/)
  })
})
