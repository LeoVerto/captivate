import { afterEach, describe, expect, it, vi } from 'vitest'
import { mulberry32 } from 'test/helpers/determinism'
import {
  clamp,
  clampMaybe,
  clampNormalized,
  findClosest,
  getBaseLog,
  lerp,
  magnitude,
  point_delta,
  random,
  randomBool,
  randomRanged,
  resetRandomSource,
  setRandomSource,
  unlerp,
} from './util'

afterEach(() => {
  resetRandomSource()
})

describe('clampNormalized', () => {
  it('clamps into [0, 1] and maps non-finite to 0', () => {
    expect(clampNormalized(0.3)).toBe(0.3)
    expect(clampNormalized(-4)).toBe(0)
    expect(clampNormalized(4)).toBe(1)
    expect(clampNormalized(NaN)).toBe(0)
    expect(clampNormalized(Infinity)).toBe(0)
    expect(clampNormalized(-Infinity)).toBe(0)
  })
})

describe('clamp / clampMaybe', () => {
  it('clamp is inclusive on both ends', () => {
    expect(clamp(5, 0, 10)).toBe(5)
    expect(clamp(-5, 0, 10)).toBe(0)
    expect(clamp(15, 0, 10)).toBe(10)
    expect(clamp(0, 0, 10)).toBe(0)
    expect(clamp(10, 0, 10)).toBe(10)
  })

  it('clampMaybe only applies the bounds that exist', () => {
    expect(clampMaybe(5, 6, undefined)).toBe(6)
    expect(clampMaybe(5, undefined, 4)).toBe(4)
    expect(clampMaybe(5, undefined, undefined)).toBe(5)
    expect(clampMaybe(5, 0, 10)).toBe(5)
    expect(clampMaybe(-1, 0, 10)).toBe(0)
  })

  it('clamp output always lies in range (property)', () => {
    const rng = mulberry32(1)
    for (let i = 0; i < 500; i++) {
      const lo = rng() * 10 - 5
      const hi = lo + rng() * 10
      const out = clamp(rng() * 40 - 20, lo, hi)
      expect(out).toBeGreaterThanOrEqual(lo)
      expect(out).toBeLessThanOrEqual(hi)
    }
  })
})

describe('getBaseLog', () => {
  it('computes log base x of y', () => {
    expect(getBaseLog(2, 8)).toBeCloseTo(3, 12)
    expect(getBaseLog(10, 1000)).toBeCloseTo(3, 12)
    expect(getBaseLog(0.5, 0.25)).toBeCloseTo(2, 12)
  })
})

describe('lerp / unlerp', () => {
  it('interpolates and extrapolates linearly', () => {
    expect(lerp(10, 20, 0)).toBe(10)
    expect(lerp(10, 20, 1)).toBe(20)
    expect(lerp(10, 20, 0.25)).toBe(12.5)
    expect(lerp(10, 20, 2)).toBe(30)
    expect(lerp(20, 10, 0.5)).toBe(15)
  })

  it('unlerp inverts lerp (property)', () => {
    const rng = mulberry32(3)
    for (let i = 0; i < 300; i++) {
      const a = rng() * 100 - 50
      const b = a + (rng() * 100 + 0.5) * (rng() < 0.5 ? 1 : -1)
      const t = rng()
      expect(unlerp(a, b, lerp(a, b, t))).toBeCloseTo(t, 9)
    }
  })

  it('unlerp on a zero-width range is not finite (callers must guard; documented in findings)', () => {
    expect(Number.isFinite(unlerp(5, 5, 5))).toBe(false)
  })
})

describe('injectable random source', () => {
  it('random/randomRanged/randomBool draw from the injected source', () => {
    setRandomSource(() => 0.25)
    expect(random(8)).toBe(2)
    expect(randomRanged(10, 20)).toBe(12.5)
    expect(randomBool()).toBe(false)
    setRandomSource(() => 0.75)
    expect(randomBool()).toBe(true)
  })

  it('randomBool is false at exactly 0.5 (strict >)', () => {
    setRandomSource(() => 0.5)
    expect(randomBool()).toBe(false)
  })

  it('reset puts Math.random back as the source', () => {
    setRandomSource(() => 0)
    expect(random(10)).toBe(0)
    resetRandomSource()
    const spy = vi.spyOn(Math, 'random').mockReturnValue(0.5)
    // The module stores the function reference, so re-reset after spying to bind the spy.
    resetRandomSource()
    expect(random(10)).toBe(5)
    spy.mockRestore()
  })

  it('a seeded stream makes draws reproducible and in range', () => {
    setRandomSource(mulberry32(9))
    const first = Array.from({ length: 5 }, () => random(100))
    setRandomSource(mulberry32(9))
    const second = Array.from({ length: 5 }, () => random(100))
    expect(first).toEqual(second)
    for (const value of first) {
      expect(value).toBeGreaterThanOrEqual(0)
      expect(value).toBeLessThan(100)
    }
  })
})

describe('vector helpers', () => {
  it('magnitude is the euclidean norm', () => {
    expect(magnitude([3, 4])).toBe(5)
    expect(magnitude([0, 0, 0])).toBe(0)
    expect(magnitude([])).toBe(0)
    expect(magnitude([1, 2, 2])).toBe(3)
  })

  it('point_delta subtracts up to the shorter length', () => {
    expect(point_delta([1, 2, 3], [4, 6])).toEqual([3, 4])
    expect(point_delta([], [1])).toEqual([])
  })

  it('findClosest returns the nearest item, the first on ties, null when empty', () => {
    const items: [string, ...number[]][] = [
      ['far', 10, 10],
      ['near', 1, 1],
      ['also-near', -1, -1],
    ]
    expect(findClosest(items, 0.9, 0.9)).toBe('near')
    expect(findClosest(items, 0, 0)).toBe('near') // tie -> first
    expect(findClosest(items, 9, 9)).toBe('far')
    expect(findClosest<string>([], 0, 0)).toBeNull()
  })
})
