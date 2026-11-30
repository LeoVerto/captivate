import { describe, expect, it } from 'vitest'
import {
  effectiveMasterForFixture,
  getGroupIntensityLevel,
  normalizeGroupIntensityMap,
  resolveGroupIntensityMultiplier,
} from './groupIntensity'
import { mulberry32 } from 'test/helpers/determinism'

describe('normalizeGroupIntensityMap', () => {
  it('returns an empty map for non-objects', () => {
    expect(normalizeGroupIntensityMap(null)).toEqual({})
    expect(normalizeGroupIntensityMap(undefined)).toEqual({})
    expect(normalizeGroupIntensityMap(5)).toEqual({})
    expect(normalizeGroupIntensityMap('x')).toEqual({})
  })

  it('keeps sparse entries below full intensity and clamps to 0..1', () => {
    expect(
      normalizeGroupIntensityMap({ Front: 0.5, Back: -3, Side: 0 })
    ).toEqual({ Front: 0.5, Back: 0, Side: 0 })
  })

  it('drops full-intensity entries to stay sparse', () => {
    expect(normalizeGroupIntensityMap({ A: 1, B: 7, C: 0.9995 })).toEqual({})
  })

  it('drops non-finite values and blank names, coerces numeric strings', () => {
    const out = normalizeGroupIntensityMap({
      Nan: Number.NaN,
      Inf: Number.POSITIVE_INFINITY,
      Str: '0.25',
      Junk: 'abc',
      '  ': 0.3,
      '  Padded  ': 0.4,
    })
    expect(out).toEqual({ Str: 0.25, Padded: 0.4 })
  })
})

describe('getGroupIntensityLevel', () => {
  it('is 1 when the map is undefined or the group is missing', () => {
    expect(getGroupIntensityLevel(undefined, 'Front')).toBe(1)
    expect(getGroupIntensityLevel({ Back: 0.2 }, 'Front')).toBe(1)
  })

  it('matches exact names first, then case-insensitively', () => {
    expect(getGroupIntensityLevel({ Front: 0.3 }, 'Front')).toBe(0.3)
    expect(getGroupIntensityLevel({ Front: 0.3 }, 'FRONT')).toBe(0.3)
  })

  it('clamps stored out-of-range values', () => {
    expect(getGroupIntensityLevel({ Front: 9 }, 'Front')).toBe(1)
    expect(getGroupIntensityLevel({ Front: -9 }, 'Front')).toBe(0)
  })

  it('fails dark (0) for a stored NaN level rather than full', () => {
    expect(getGroupIntensityLevel({ Front: Number.NaN }, 'Front')).toBe(0)
  })
})

describe('resolveGroupIntensityMultiplier', () => {
  it('is 1 with no intensities configured', () => {
    expect(resolveGroupIntensityMultiplier(['A'], undefined)).toBe(1)
    expect(resolveGroupIntensityMultiplier(['A'], {})).toBe(1)
  })

  it("uses the strictest (minimum) ceiling across a fixture's groups", () => {
    expect(
      resolveGroupIntensityMultiplier(['A', 'B', 'C'], { A: 0.8, B: 0.3 })
    ).toBe(0.3)
  })

  it('is 1 when none of the fixture groups are configured', () => {
    expect(resolveGroupIntensityMultiplier(['X'], { A: 0.5 })).toBe(1)
    expect(resolveGroupIntensityMultiplier(undefined, { A: 0.5 })).toBe(1)
  })

  it('ignores blank group names', () => {
    expect(resolveGroupIntensityMultiplier(['  ', ''], { A: 0.5 })).toBe(1)
  })

  it('also considers the fixture type name and the virtual Movers group', () => {
    expect(
      resolveGroupIntensityMultiplier([], { 'Par 64': 0.4 }, {
        fixtureTypeName: '  Par 64 ',
      })
    ).toBe(0.4)
    expect(
      resolveGroupIntensityMultiplier([], { Movers: 0.25 }, {
        includeVirtualMovers: true,
      })
    ).toBe(0.25)
    expect(
      resolveGroupIntensityMultiplier([], { Movers: 0.25 }, {
        includeVirtualMovers: false,
      })
    ).toBe(1)
    expect(
      resolveGroupIntensityMultiplier([], { A: 0.5 }, { fixtureTypeName: null })
    ).toBe(1)
  })
})

describe('effectiveMasterForFixture', () => {
  it('multiplies master by the group ceiling', () => {
    expect(effectiveMasterForFixture(0.5, ['A'], { A: 0.5 })).toBe(0.25)
    expect(effectiveMasterForFixture(1, ['A'], undefined)).toBe(1)
    expect(effectiveMasterForFixture(0, ['A'], { A: 0.5 })).toBe(0)
  })

  it('clamps out-of-range finite masters into 0..1', () => {
    expect(effectiveMasterForFixture(7, [], undefined)).toBe(1)
    expect(effectiveMasterForFixture(-2, [], undefined)).toBe(0)
  })

  it('never exceeds master and never leaves 0..1 (randomised)', () => {
    const rng = mulberry32(2024)
    const names = ['A', 'B', 'C', 'Movers']
    for (let i = 0; i < 500; i++) {
      const master = rng() * 3 - 1
      const intensities: Record<string, number> = {}
      for (const n of names) if (rng() > 0.5) intensities[n] = rng() * 2 - 0.5
      const groups = names.filter(() => rng() > 0.5)
      const out = effectiveMasterForFixture(master, groups, intensities, {
        includeVirtualMovers: rng() > 0.5,
      })
      const clampedMaster = Math.min(1, Math.max(0, master))
      expect(Number.isFinite(out)).toBe(true)
      expect(out).toBeGreaterThanOrEqual(0)
      expect(out).toBeLessThanOrEqual(clampedMaster + 1e-12)
    }
  })

  // BUG-S5 contract for this stateless helper. SAFETY-SPEC SAFE-4 requires an
  // invalid master to hold the last valid master, but a pure function has no
  // previous value to hold: the hold belongs where a master enters state
  // (controlSlice.test.ts BUG-U5-05, handleOsc.test.ts BUG-U5-12,
  // performanceControl.test.ts and the main control-state test in
  // test/integration/engineFaults.test.ts), and the wire tests in
  // engineFaults.test.ts prove it end to end. Here an invalid master only has
  // to stay safe: a finite multiplier in 0..1 that never exceeds the group
  // ceiling.
  it('BUG-S5 contract: a non-finite or missing master never produces a non-finite or out-of-range multiplier', () => {
    for (const bad of [Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY, undefined]) {
      for (const [intensities, ceiling] of [[undefined, 1], [{ A: 0.5 }, 0.5]] as const) {
        const out = effectiveMasterForFixture(bad as unknown as number, ['A'], intensities)
        expect(Number.isFinite(out)).toBe(true)
        expect(out).toBeGreaterThanOrEqual(0)
        expect(out).toBeLessThanOrEqual(ceiling)
      }
    }
  })

  it('BUG-S5 contract: a valid master scales by the group ceiling', () => {
    expect(effectiveMasterForFixture(0.4, ['A'], undefined)).toBe(0.4)
    expect(effectiveMasterForFixture(0.4, ['A'], { A: 0.5 })).toBeCloseTo(0.2, 12)
  })
})
