import { describe, expect, it } from 'vitest'
import RollingAverage, { DynamicSustainRollingAverage, dynamicSustain } from './RollingAverage'

describe('RollingAverage', () => {
  it('starts at the initial value and the default weight follows the latest sample', () => {
    const avg = new RollingAverage(5)
    expect(avg.get()).toBe(5)
    avg.push(9)
    expect(avg.get()).toBe(9)
  })

  it('exponentially averages with 1/N weight', () => {
    const avg = new RollingAverage(0)
    avg.setSustainSamples(4)
    avg.push(8)
    expect(avg.get()).toBeCloseTo(2, 12)
    avg.push(8)
    expect(avg.get()).toBeCloseTo(3.5, 12)
  })

  it('converges to a constant input', () => {
    const avg = new RollingAverage(0)
    avg.setSustainSamples(10)
    for (let i = 0; i < 300; i++) avg.push(42)
    expect(avg.get()).toBeCloseTo(42, 6)
  })

  it('sustain below one sample means no smoothing', () => {
    const avg = new RollingAverage(100)
    avg.setSustainSamples(0.5)
    avg.push(3)
    expect(avg.get()).toBe(3)
    avg.setSustainSamples(-2)
    avg.push(7)
    expect(avg.get()).toBe(7)
  })

  it('setSustainSeconds is rate * seconds samples', () => {
    const a = new RollingAverage(0)
    a.setSustainSeconds(50, 0.2) // 10 samples
    a.push(10)
    expect(a.get()).toBeCloseTo(1, 12)
  })

  it('reset replaces the average', () => {
    const avg = new RollingAverage(1)
    avg.reset(77)
    expect(avg.get()).toBe(77)
  })
})

describe('dynamicSustain', () => {
  it('is 0 (no smoothing) beyond the reset ratio', () => {
    const fn = dynamicSustain(5, 0.5)
    expect(fn(0.6)).toBe(0)
    expect(fn(10)).toBe(0)
  })

  it('is max+1 samples at zero deviation and falls quadratically towards 1', () => {
    const fn = dynamicSustain(5, 0.5)
    expect(fn(0)).toBe(6)
    expect(fn(0.25)).toBeCloseTo(0.25 * 5 + 1, 12)
    expect(fn(0.5)).toBe(1)
  })
})

describe('DynamicSustainRollingAverage', () => {
  it('smooths small deviations and snaps on large ones', () => {
    const avg = new DynamicSustainRollingAverage(100, dynamicSustain(5, 0.5))
    avg.push(102) // 2% off: heavy smoothing, moves a little
    expect(avg.get()).toBeGreaterThan(100)
    expect(avg.get()).toBeLessThan(101)
    avg.push(300) // far outside the reset ratio: jumps straight to the sample
    expect(avg.get()).toBe(300)
  })

  it('reset replaces the average', () => {
    const avg = new DynamicSustainRollingAverage(1, dynamicSustain(5, 0.5))
    avg.reset(9)
    expect(avg.get()).toBe(9)
  })

  it('converges on a steady signal', () => {
    const avg = new DynamicSustainRollingAverage(60, dynamicSustain(20, 0.3))
    for (let i = 0; i < 400; i++) avg.push(59)
    expect(avg.get()).toBeCloseTo(59, 3)
  })

  it.fails('BUG-U4-10: stays finite through repeated dropouts to zero (FPS counter pausing)', () => {
    const avg = new DynamicSustainRollingAverage(60, dynamicSustain(20, 0.3))
    for (const sample of [60, 0, 0, 0, 60, 60]) {
      avg.push(sample)
      expect(Number.isFinite(avg.get())).toBe(true)
    }
  })

  it.fails('BUG-U4-10: a zero average followed by a zero sample does not poison the average with NaN', () => {
    // ratio = |0 - 0| / min(0, 0) = NaN -> dynamicSustain(NaN) = NaN
    // -> setSustainSamples(NaN) -> newWeight = 1/NaN = NaN, forever.
    const avg = new DynamicSustainRollingAverage(0, dynamicSustain(20, 0.3))
    avg.push(0)
    avg.push(60)
    expect(Number.isFinite(avg.get())).toBe(true)
  })
})
