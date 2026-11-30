import { describe, expect, it } from 'vitest'
import {
  applyMirror,
  getDmxValue,
  mapAxisPhysicalDmxToNormalized,
  mapNormalizedToAxisPhysicalDmx,
  type MoverAxisOverrides,
} from './dmxUtil'
import { initMoverCalibration, type FixtureChannel } from './dmxFixtures'
import type { Params } from './params'
import { mulberry32 } from 'test/helpers/determinism'
import { axisChannel, flat, timeState } from 'test/helpers/dmxCoreFactories'

const TS = timeState()

type PanTilt = 'x' | 'y'

function axisParam(dir: PanTilt) {
  return dir === 'x' ? 'xAxis' : 'yAxis'
}

function axisValue(
  ch: FixtureChannel,
  fixture: ReturnType<typeof flat>,
  value: number | undefined,
  dir: PanTilt = 'x',
  overrides?: MoverAxisOverrides
): number {
  const params: Params = value === undefined ? {} : { [axisParam(dir)]: value }
  return getDmxValue(ch, params, fixture, 1, 1, TS, 30, overrides)
}

function pair(dir: PanTilt, coarseMin = 0, coarseMax = 255, fineMin = 0, fineMax = 255) {
  const coarse = axisChannel(dir, false, coarseMin, coarseMax)
  const fine = axisChannel(dir, true, fineMin, fineMax)
  return { coarse, fine, fixture: flat([coarse, fine]) }
}

/** 16-bit position of a coarse/fine pair at a normalized pad value. */
function position16(
  p: ReturnType<typeof pair>,
  value: number,
  dir: PanTilt = 'x'
): { coarse: number; fine: number; pos: number } {
  const coarse = axisValue(p.coarse, p.fixture, value, dir)
  const fine = axisValue(p.fine, p.fixture, value, dir)
  return { coarse, fine, pos: coarse * 256 + fine }
}

const STEPS = 2000

describe('16-bit pan/tilt: coarse + fine (increasing range)', () => {
  for (const dir of ['x', 'y'] as const) {
    it(`${dir === 'x' ? 'pan' : 'tilt'}: endpoints hit the full 16-bit scale`, () => {
      const p = pair(dir)
      expect(position16(p, 0, dir)).toMatchObject({ coarse: 0, fine: 0 })
      expect(position16(p, 1, dir)).toMatchObject({ coarse: 255, fine: 255 })
    })

    it(`${dir === 'x' ? 'pan' : 'tilt'}: position is monotonic non-decreasing and round-trips within one fine step`, () => {
      const p = pair(dir)
      let last = -1
      for (let i = 0; i <= STEPS; i++) {
        const v = i / STEPS
        const { coarse, fine, pos } = position16(p, v, dir)
        expect(Number.isInteger(coarse) && Number.isInteger(fine)).toBe(true)
        expect(coarse).toBeGreaterThanOrEqual(0)
        expect(coarse).toBeLessThanOrEqual(255)
        expect(fine).toBeGreaterThanOrEqual(0)
        expect(fine).toBeLessThanOrEqual(255)
        expect(pos).toBeGreaterThanOrEqual(last)
        expect(Math.abs(pos - v * 65535)).toBeLessThanOrEqual(1)
        last = pos
      }
    })
  }

  it('a restricted coarse range keeps coarse inside min..max and is monotonic', () => {
    const p = pair('x', 40, 200)
    let last = -1
    for (let i = 0; i <= STEPS; i++) {
      const { coarse, pos } = position16(p, i / STEPS)
      expect(coarse).toBeGreaterThanOrEqual(40)
      expect(coarse).toBeLessThanOrEqual(200)
      expect(pos).toBeGreaterThanOrEqual(last)
      last = pos
    }
    expect(position16(p, 0)).toMatchObject({ coarse: 40, fine: 0 })
    expect(position16(p, 1)).toMatchObject({ coarse: 200, fine: 255 })
  })

  it('coarse-only axes are monotonic and span the full coarse range', () => {
    const coarse = axisChannel('x', false)
    const fixture = flat([coarse])
    let last = -1
    for (let i = 0; i <= STEPS; i++) {
      const v = axisValue(coarse, fixture, i / STEPS)
      expect(Number.isInteger(v)).toBe(true)
      expect(v).toBeGreaterThanOrEqual(last)
      last = v
    }
    expect(axisValue(coarse, fixture, 0)).toBe(0)
    expect(axisValue(coarse, fixture, 1)).toBe(255)
    expect(axisValue(coarse, fixture, 0.5)).toBeGreaterThanOrEqual(127)
    expect(axisValue(coarse, fixture, 0.5)).toBeLessThanOrEqual(128)
  })

  it('a fine channel without a matching coarse channel falls back to its own range', () => {
    const fine = axisChannel('x', true, 0, 200)
    const fixture = flat([fine])
    expect(axisValue(fine, fixture, 0)).toBe(0)
    expect(axisValue(fine, fixture, 1)).toBe(200)
    expect(axisValue(fine, fixture, 0.5)).toBe(100)
  })

  it('clamps out-of-range pad values to the axis ends', () => {
    const p = pair('x')
    expect(position16(p, 3).pos).toBe(65535)
    expect(position16(p, -3).pos).toBe(0)
  })

  it('pan and tilt use separate pad params', () => {
    const pan = axisChannel('x', false)
    const tilt = axisChannel('y', false)
    const fixture = flat([pan, tilt])
    const params = { xAxis: 1, yAxis: 0 }
    expect(getDmxValue(pan, params, fixture, 1, 1, TS)).toBe(255)
    expect(getDmxValue(tilt, params, fixture, 1, 1, TS)).toBe(0)
  })

  it('defaults to centre when the pad param is missing', () => {
    const coarse = axisChannel('x', false)
    const v = axisValue(coarse, flat([coarse]), undefined)
    expect(v).toBeGreaterThanOrEqual(127)
    expect(v).toBeLessThanOrEqual(128)
  })
})

describe('16-bit pan/tilt: inverted coarse range (coarse min > max)', () => {
  it('coarse-only inverted axes are monotonic non-increasing over the pad', () => {
    const coarse = axisChannel('x', false, 255, 0)
    const fixture = flat([coarse])
    let last = 256
    for (let i = 0; i <= STEPS; i++) {
      const v = axisValue(coarse, fixture, i / STEPS)
      expect(v).toBeLessThanOrEqual(last)
      last = v
    }
    expect(axisValue(coarse, fixture, 0)).toBe(255)
    expect(axisValue(coarse, fixture, 1)).toBe(0)
  })

  it('coarse stays within the inverted range', () => {
    const p = pair('x', 200, 40)
    for (let i = 0; i <= STEPS; i++) {
      const { coarse } = position16(p, i / STEPS)
      expect(coarse).toBeGreaterThanOrEqual(40)
      expect(coarse).toBeLessThanOrEqual(200)
    }
  })

  // BUG-W3: for coarse min > max the coarse byte counts down while the fine
  // byte still counts up inside each coarse step. The 16-bit position is then
  // a sawtooth: it rises within a step, and drops at every coarse step.
  it.fails('BUG-W3: 16-bit position is monotonic (non-increasing) over the pad', () => {
    const p = pair('x', 255, 0)
    let last = Number.POSITIVE_INFINITY
    for (let i = 0; i <= STEPS; i++) {
      const { pos } = position16(p, i / STEPS)
      expect(pos).toBeLessThanOrEqual(last)
      last = pos
    }
  })

  it.fails('BUG-W3: 16-bit position tracks the pad linearly within one fine step', () => {
    const p = pair('x', 255, 0)
    for (let i = 0; i <= 200; i++) {
      const v = i / 200
      const { pos } = position16(p, v)
      expect(Math.abs(pos - (1 - v) * 65535)).toBeLessThanOrEqual(1)
    }
  })

  it.fails('BUG-W3: inverted endpoints reach the full 16-bit scale (65535 down to 0)', () => {
    const p = pair('x', 255, 0)
    expect(position16(p, 0).pos).toBe(65535)
    expect(position16(p, 1).pos).toBe(0)
  })

  it.fails('BUG-W3: a restricted inverted range is monotonic too', () => {
    const p = pair('x', 200, 40)
    let last = Number.POSITIVE_INFINITY
    for (let i = 0; i <= STEPS; i++) {
      const { pos } = position16(p, i / STEPS)
      expect(pos).toBeLessThanOrEqual(last)
      last = pos
    }
  })
})

describe('axis calibration (mover pan/tilt min/max/invert)', () => {
  function calibratedFixture(
    channels: FixtureChannel[],
    patch: (c: ReturnType<typeof initMoverCalibration>) => void
  ) {
    const cal = initMoverCalibration()
    patch(cal)
    return flat(channels, { moverCalibration: cal })
  }

  it('maps the pad across the calibrated physical min..max', () => {
    const coarse = axisChannel('x', false)
    const fixture = calibratedFixture([coarse], (c) => {
      c.pan.min = 50
      c.pan.max = 200
    })
    expect(axisValue(coarse, fixture, 0)).toBe(50)
    expect(axisValue(coarse, fixture, 1)).toBe(200)
    const mid = axisValue(coarse, fixture, 0.5)
    expect(mid).toBeGreaterThanOrEqual(124)
    expect(mid).toBeLessThanOrEqual(126)
  })

  it('invert flips the travel direction', () => {
    const coarse = axisChannel('y', false)
    const fixture = calibratedFixture([coarse], (c) => {
      c.tilt.min = 10
      c.tilt.max = 240
      c.tilt.invert = true
    })
    expect(axisValue(coarse, fixture, 0, 'y')).toBe(240)
    expect(axisValue(coarse, fixture, 1, 'y')).toBe(10)
  })

  it('stays inside the calibrated bounds for random pad values (seeded)', () => {
    const rng = mulberry32(88)
    const coarse = axisChannel('x', false)
    for (let i = 0; i < 300; i++) {
      const lo = Math.floor(rng() * 200)
      const hi = lo + Math.floor(rng() * (255 - lo))
      const fixture = calibratedFixture([coarse], (c) => {
        c.pan.min = lo
        c.pan.max = hi
        c.pan.invert = rng() > 0.5
      })
      const v = axisValue(coarse, fixture, rng() * 3 - 1)
      expect(v).toBeGreaterThanOrEqual(lo)
      expect(v).toBeLessThanOrEqual(hi)
    }
  })
})

describe('mapNormalizedToAxisPhysicalDmx / mapAxisPhysicalDmxToNormalized', () => {
  it('map 0..1 to 0..255 without calibration, clamped', () => {
    expect(mapNormalizedToAxisPhysicalDmx(0)).toBe(0)
    expect(mapNormalizedToAxisPhysicalDmx(1)).toBe(255)
    expect(mapNormalizedToAxisPhysicalDmx(0.5)).toBe(127.5)
    expect(mapNormalizedToAxisPhysicalDmx(9)).toBe(255)
    expect(mapNormalizedToAxisPhysicalDmx(-9)).toBe(0)
    expect(mapNormalizedToAxisPhysicalDmx(Number.NaN)).toBe(0)
  })

  it('apply calibration min/max/invert', () => {
    const cal = { min: 20, max: 220, invert: false }
    expect(mapNormalizedToAxisPhysicalDmx(0, cal)).toBe(20)
    expect(mapNormalizedToAxisPhysicalDmx(1, cal)).toBe(220)
    expect(mapNormalizedToAxisPhysicalDmx(0, { ...cal, invert: true })).toBe(220)
    expect(mapNormalizedToAxisPhysicalDmx(1, { ...cal, invert: true })).toBe(20)
  })

  it('sanitises non-finite or out-of-range calibration values', () => {
    const v = mapNormalizedToAxisPhysicalDmx(0.5, {
      min: Number.NaN,
      max: 9999,
      invert: false,
    })
    expect(Number.isFinite(v)).toBe(true)
    expect(v).toBeGreaterThanOrEqual(0)
    expect(v).toBeLessThanOrEqual(255)
  })

  it('round-trip within 1e-9 for in-range calibrations (seeded)', () => {
    const rng = mulberry32(3)
    for (let i = 0; i < 500; i++) {
      const min = Math.floor(rng() * 120)
      const max = 130 + Math.floor(rng() * 125)
      const cal = { min, max, invert: rng() > 0.5 }
      const n = rng()
      const dmx = mapNormalizedToAxisPhysicalDmx(n, cal)
      expect(dmx).toBeGreaterThanOrEqual(min)
      expect(dmx).toBeLessThanOrEqual(max)
      expect(mapAxisPhysicalDmxToNormalized(dmx, cal)).toBeCloseTo(n, 9)
    }
  })

  it('inverse map clamps outside the physical range and rejects non-finite input', () => {
    const cal = { min: 20, max: 220, invert: false }
    expect(mapAxisPhysicalDmxToNormalized(0, cal)).toBe(0)
    expect(mapAxisPhysicalDmxToNormalized(255, cal)).toBe(1)
    expect(mapAxisPhysicalDmxToNormalized(Number.NaN, cal)).toBe(0)
    expect(mapAxisPhysicalDmxToNormalized(127.5)).toBe(0.5)
    expect(mapAxisPhysicalDmxToNormalized(Number.NaN)).toBe(0)
  })

  it('handles an inverted physical range (min > max)', () => {
    const cal = { min: 200, max: 50, invert: false }
    expect(mapAxisPhysicalDmxToNormalized(200, cal)).toBe(0)
    expect(mapAxisPhysicalDmxToNormalized(50, cal)).toBe(1)
  })
})

describe('axis overrides (moverAxisOverrides.panDmx / tiltDmx)', () => {
  it('coarse output is the override rounded to a whole DMX step', () => {
    const p = pair('x')
    expect(axisValue(p.coarse, p.fixture, 0, 'x', { panDmx: 100 })).toBe(100)
    expect(axisValue(p.coarse, p.fixture, 0, 'x', { panDmx: 100.4 })).toBe(100)
    expect(axisValue(p.coarse, p.fixture, 0, 'x', { panDmx: 100.6 })).toBe(101)
  })

  it('overrides win over the pad param; tilt is independent from pan', () => {
    const pan = axisChannel('x', false)
    const tilt = axisChannel('y', false)
    const fixture = flat([pan, tilt])
    const overrides = { panDmx: 30, tiltDmx: 220 }
    expect(axisValue(pan, fixture, 1, 'x', overrides)).toBe(30)
    expect(axisValue(tilt, fixture, 0, 'y', overrides)).toBe(220)
    expect(axisValue(pan, fixture, 1, 'x', { tiltDmx: 5 })).toBe(255)
  })

  it('clamps overrides into the coarse range', () => {
    const p = pair('x', 40, 200)
    expect(axisValue(p.coarse, p.fixture, 0, 'x', { panDmx: 5 })).toBe(40)
    expect(axisValue(p.coarse, p.fixture, 0, 'x', { panDmx: 999 })).toBe(200)
    const inv = pair('x', 200, 40)
    expect(axisValue(inv.coarse, inv.fixture, 0, 'x', { panDmx: 5 })).toBe(40)
    expect(axisValue(inv.coarse, inv.fixture, 0, 'x', { panDmx: 999 })).toBe(200)
  })

  it('ignores non-finite overrides and uses the pad instead', () => {
    const coarse = axisChannel('x', false)
    const fixture = flat([coarse])
    expect(axisValue(coarse, fixture, 1, 'x', { panDmx: Number.NaN })).toBe(255)
    expect(axisValue(coarse, fixture, 0, 'x', { panDmx: undefined })).toBe(0)
  })

  it('parks the fine channel at mid-scale while travelling (fine not enabled)', () => {
    const p = pair('x')
    for (const dmx of [0, 10.3, 128, 255]) {
      const fine = axisValue(p.fine, p.fixture, 0, 'x', { panDmx: dmx })
      expect(Math.abs(fine - 128)).toBeLessThanOrEqual(1)
    }
  })

  it('emits sub-step residue on the fine channel when fine is enabled', () => {
    const p = pair('x')
    const o = { panDmx: 100.5, panFineEnabled: true }
    expect(axisValue(p.coarse, p.fixture, 0, 'x', o)).toBe(100)
    const fine = axisValue(p.fine, p.fixture, 0, 'x', o)
    expect(fine).toBeGreaterThanOrEqual(127)
    expect(fine).toBeLessThanOrEqual(129)
    const whole = axisValue(p.fine, p.fixture, 0, 'x', { panDmx: 100, panFineEnabled: true })
    expect(whole).toBe(0)
  })

  it('16-bit position grows with the requested fractional DMX value (increasing range)', () => {
    const p = pair('x')
    let last = -1
    for (let f = 0; f <= 3; f += 1 / 64) {
      const o = { panDmx: 50 + f, panFineEnabled: true }
      const pos =
        axisValue(p.coarse, p.fixture, 0, 'x', o) * 256 + axisValue(p.fine, p.fixture, 0, 'x', o)
      expect(pos).toBeGreaterThanOrEqual(last)
      last = pos
    }
  })

  it('snaps values within the deadband of a whole step so the fine byte does not chatter', () => {
    const p = pair('x')
    const o = { panDmx: 100.03, panFineEnabled: true }
    expect(axisValue(p.coarse, p.fixture, 0, 'x', o)).toBe(100)
    expect(axisValue(p.fine, p.fixture, 0, 'x', o)).toBe(0)
  })

  it('only emits tilt fine residue when tiltFineEnabled', () => {
    const p = pair('y')
    const base = { tiltDmx: 100.5 }
    expect(Math.abs(axisValue(p.fine, p.fixture, 0, 'y', base) - 128)).toBeLessThanOrEqual(1)
    const withFine = axisValue(p.fine, p.fixture, 0, 'y', { ...base, tiltFineEnabled: true })
    expect(withFine).toBeGreaterThanOrEqual(127)
    expect(withFine).toBeLessThanOrEqual(129)
    // panFineEnabled must not leak into tilt
    const leaked = axisValue(p.fine, p.fixture, 0, 'y', { ...base, panFineEnabled: true })
    expect(Math.abs(leaked - 128)).toBeLessThanOrEqual(1)
  })

  it('whole-step overrides on an inverted range still land on the requested coarse value', () => {
    const p = pair('x', 255, 0)
    expect(axisValue(p.coarse, p.fixture, 0, 'x', { panDmx: 200 })).toBe(200)
    expect(axisValue(p.coarse, p.fixture, 0, 'x', { panDmx: 0 })).toBe(0)
    expect(axisValue(p.coarse, p.fixture, 0, 'x', { panDmx: 255 })).toBe(255)
  })

  // The 16-bit position coarse + fine/255 must equal the requested DMX value.
  // For an inverted coarse range the override path rounds the coarse step the
  // wrong way and then adds the fine fraction, overshooting by one coarse step.
  it.fails('BUG-W3: inverted-range override with fine enabled keeps coarse + fine/255 at the request', () => {
    const p = pair('x', 255, 0)
    const o = { panDmx: 200.5, panFineEnabled: true }
    const coarse = axisValue(p.coarse, p.fixture, 0, 'x', o)
    const fine = axisValue(p.fine, p.fixture, 0, 'x', o)
    expect(Math.abs(coarse + fine / 255 - 200.5)).toBeLessThan(0.05)
  })

  it('increasing-range override with fine enabled keeps coarse + fine/255 at the request (seeded)', () => {
    const p = pair('x')
    const rng = mulberry32(17)
    for (let i = 0; i < 300; i++) {
      const req = rng() * 254
      const o = { panDmx: req, panFineEnabled: true }
      const coarse = axisValue(p.coarse, p.fixture, 0, 'x', o)
      const fine = axisValue(p.fine, p.fixture, 0, 'x', o)
      // deadband (0.06) + fine quantum (1/64) bound the error
      expect(Math.abs(coarse + fine / 255 - req)).toBeLessThan(0.08)
    }
  })
})

describe('applyMirror', () => {
  it('is the identity at mirror amount 0 / undefined', () => {
    for (const v of [0, 0.2, 0.5, 1]) {
      expect(applyMirror(v, 0)).toBeCloseTo(v, 12)
      expect(applyMirror(v, undefined)).toBeCloseTo(v, 12)
    }
  })

  it('reflects around the centre at amount 1', () => {
    expect(applyMirror(0.2, 1)).toBeCloseTo(0.8, 12)
    expect(applyMirror(0, 1)).toBeCloseTo(1, 12)
    expect(applyMirror(0.5, 1)).toBeCloseTo(0.5, 12)
  })

  it('blends linearly between the two', () => {
    expect(applyMirror(0, 0.5)).toBeCloseTo(0.5, 12)
  })
})
