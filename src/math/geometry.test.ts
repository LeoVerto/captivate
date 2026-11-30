import { describe, expect, it } from 'vitest'
import { mulberry32 } from 'test/helpers/determinism'
import { distanceBetween, pLerp, point } from './point'
import { range, rLerp, rUnlerp } from './range'
import { ar, cover, defaultSize, fit } from './size'
import { skewPower, skewPower3, skewSymmetric, unSkewPower } from './skew'

describe('point', () => {
  it('constructs and lerps', () => {
    expect(point(1, 2)).toEqual({ x: 1, y: 2 })
    expect(pLerp(point(0, 0), point(10, 20), 0.5)).toEqual({ x: 5, y: 10 })
    expect(pLerp(point(0, 0), point(10, 20), 0)).toEqual({ x: 0, y: 0 })
    expect(pLerp(point(0, 0), point(10, 20), 1)).toEqual({ x: 10, y: 20 })
  })

  it('distanceBetween is symmetric and zero for equal points', () => {
    expect(distanceBetween(point(0, 0), point(3, 4))).toBe(5)
    expect(distanceBetween(point(3, 4), point(0, 0))).toBe(5)
    expect(distanceBetween(point(2, 2), point(2, 2))).toBe(0)
  })
})

describe('range', () => {
  it('lerps and unlerps between min and max', () => {
    const r = range(10, 20)
    expect(r).toEqual({ min: 10, max: 20 })
    expect(rLerp(r, 0.5)).toBe(15)
    expect(rUnlerp(r, 15)).toBe(0.5)
    expect(rUnlerp(r, rLerp(r, 0.3))).toBeCloseTo(0.3, 12)
  })

  it('supports inverted ranges', () => {
    const r = range(20, 10)
    expect(rLerp(r, 0.25)).toBe(17.5)
    expect(rUnlerp(r, 17.5)).toBe(0.25)
  })
})

describe('size', () => {
  it('defaultSize is empty', () => {
    expect(defaultSize()).toEqual({ width: 0, height: 0 })
  })

  it('aspect ratio', () => {
    expect(ar({ width: 200, height: 100 })).toBe(2)
  })

  it('fit letterboxes: content stays inside the container and keeps its aspect', () => {
    const wide = fit({ width: 200, height: 100 }, { width: 100, height: 100 })
    expect(wide).toEqual({ width: 100, height: 50 })
    const tall = fit({ width: 100, height: 200 }, { width: 100, height: 100 })
    expect(tall).toEqual({ height: 100, width: 50 })
    const same = fit({ width: 100, height: 50 }, { width: 200, height: 100 })
    expect(same.width / same.height).toBeCloseTo(2, 12)
  })

  it('cover fills: result is at least the container on both axes, aspect kept', () => {
    const wide = cover({ width: 200, height: 100 }, { width: 100, height: 100 })
    expect(wide).toEqual({ height: 100, width: 200 })
    const tall = cover({ width: 100, height: 200 }, { width: 100, height: 100 })
    expect(tall).toEqual({ width: 100, height: 200 })
  })

  it('fit and cover keep the content aspect ratio for random sizes (property)', () => {
    const rng = mulberry32(4)
    for (let i = 0; i < 200; i++) {
      const content = { width: 1 + rng() * 500, height: 1 + rng() * 500 }
      const container = { width: 1 + rng() * 500, height: 1 + rng() * 500 }
      const fitted = fit(content, container)
      const covered = cover(content, container)
      expect(ar(fitted)).toBeCloseTo(ar(content), 9)
      expect(ar(covered)).toBeCloseTo(ar(content), 9)
      expect(fitted.width).toBeLessThanOrEqual(container.width + 1e-9)
      expect(fitted.height).toBeLessThanOrEqual(container.height + 1e-9)
      expect(covered.width).toBeGreaterThanOrEqual(container.width - 1e-9)
      expect(covered.height).toBeGreaterThanOrEqual(container.height - 1e-9)
    }
  })
})

describe('skew', () => {
  it('skew 0.5 is the identity for the power and cubic skews', () => {
    for (let v = 0; v <= 1.0001; v += 0.05) {
      expect(skewPower(v, 0.5)).toBeCloseTo(v, 9)
      expect(skewPower3(v, 0.5)).toBeCloseTo(v, 9)
    }
  })

  it('skew < 0.5 raises and skew > 0.5 lowers mid values (per the file header: val decreases/increases)', () => {
    // Exponent grows with skew, so val^exp shrinks for skew > 0.5.
    expect(skewPower(0.5, 0.9)).toBeLessThan(0.5)
    expect(skewPower(0.5, 0.1)).toBeGreaterThan(0.5)
    expect(skewPower3(0.5, 0.9)).toBeLessThan(0.5)
    expect(skewPower3(0.5, 0.1)).toBeGreaterThan(0.5)
  })

  it('fixes the end points: 0 -> 0 and 1 -> 1 for skew in (0, 1]', () => {
    for (const skew of [0.05, 0.3, 0.5, 0.8, 1]) {
      expect(skewPower3(0, skew)).toBe(0)
      expect(skewPower3(1, skew)).toBe(1)
      expect(skewPower(1, skew)).toBe(1)
    }
  })

  it('outputs stay in [0, 1] for val and skew in [0, 1] (property)', () => {
    const rng = mulberry32(21)
    for (let i = 0; i < 2000; i++) {
      const v = rng()
      const skew = rng()
      for (const out of [skewPower(v, skew), skewPower3(v, skew), skewSymmetric(v, skew, skewPower3), skewSymmetric(v, skew, skewPower)]) {
        expect(Number.isFinite(out)).toBe(true)
        expect(out).toBeGreaterThanOrEqual(0)
        expect(out).toBeLessThanOrEqual(1)
      }
    }
  })

  it('skewPower3 is monotone in val up to 1e-6 (the cubic term makes the tail very flat)', () => {
    for (const skew of [0.2, 0.5, 0.8, 1]) {
      let last = 0
      for (let v = 0; v <= 1.0001; v += 0.01) {
        const out = skewPower3(v, skew)
        expect(out).toBeGreaterThanOrEqual(last - 1e-6)
        last = out
      }
    }
  })

  it('skewSymmetric is point symmetric about 0.5 and fixes 0.5 and the ends', () => {
    for (const skew of [0.2, 0.5, 0.8]) {
      expect(skewSymmetric(0.5, skew, skewPower3)).toBeCloseTo(0.5, 12)
      expect(skewSymmetric(0, skew, skewPower3)).toBeCloseTo(0, 12)
      expect(skewSymmetric(1, skew, skewPower3)).toBeCloseTo(1, 12)
      for (const v of [0.1, 0.3, 0.45]) {
        expect(skewSymmetric(v, skew, skewPower3) + skewSymmetric(1 - v, skew, skewPower3)).toBeCloseTo(1, 9)
      }
    }
  })

  it('unSkewPower inverts skewPower', () => {
    for (const skew of [0.1, 0.3, 0.5, 0.7, 0.95]) {
      for (let v = 0.05; v < 1; v += 0.1) {
        expect(unSkewPower(skewPower(v, skew), skew)).toBeCloseTo(v, 6)
      }
    }
  })
})
