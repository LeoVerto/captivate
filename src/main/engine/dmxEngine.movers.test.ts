/**
 * calculateDmx mover (pan/tilt) behaviour per docs/dmx-movers.md: raw pad map,
 * advanced mode, mirror, home position, kinematics smoothing, calibration
 * overrides, and 16-bit fine-channel emission.
 */
import { beforeEach, describe, expect, it } from 'vitest'
import { buildDemoProject, DEMO_FIXTURE_IDS } from 'test/fixtures/buildDemoProject'
import { cleanStateFromProjectSave } from 'test/helpers/projectState'
import { mulberry32 } from 'test/helpers/determinism'
import { calculateDmx, finalizeDmxUniverses } from './dmxEngine'
import { initTimeState, type TimeState } from '../../shared/TimeState'
import { DMX_NUM_CHANNELS, type FixtureType } from '../../shared/dmxFixtures'
import { resetMoverJointMotionState } from '../../shared/moverKinematics'
import { getOutputParams } from '../../shared/modulation'
import { getAllParamKeys } from '../../renderer/redux/dmxSlice'
import type { CleanReduxState } from '../../renderer/redux/store'
import type { SplitState } from '../../renderer/redux/realtimeStore'
import type { Params } from '../../shared/params'

type MoverId = 'moverBarrel' | 'moverBeam' | 'moverWash'

function demo() {
  return cleanStateFromProjectSave(buildDemoProject().projectSave)
}

function fixtureOf(state: CleanReduxState, id: MoverId) {
  return state.dmx.universe.find((f) => f.id === DEMO_FIXTURE_IDS[id])!
}

function typeOf(state: CleanReduxState, id: MoverId): FixtureType {
  return state.dmx.fixtureTypesByID[fixtureOf(state, id).type]
}

/** DMX index (0-based) of pan/tilt coarse/fine for a mover. */
function axisIndexes(state: CleanReduxState, id: MoverId) {
  const base = fixtureOf(state, id).ch - 1
  const out: { panC?: number; panF?: number; tiltC?: number; tiltF?: number } = {}
  typeOf(state, id).channels.forEach((c, i) => {
    if (c.type !== 'axis') return
    const key = `${c.dir === 'x' ? 'pan' : 'tilt'}${c.isFine ? 'F' : 'C'}` as keyof typeof out
    out[key] = base + i
  })
  return out
}

const blank: Pick<SplitState, 'randomizer' | 'chase'> = {
  randomizer: [],
  chase: { points: [], head: 0, bounceDir: 1 },
}

function splitsFor(state: CleanReduxState, moverParams: Params): SplitState[] {
  const scene = state.control.light.byId[state.control.light.active]
  const keys = getAllParamKeys(state.dmx)
  return scene.splitScenes.map((_, i) => ({
    outputParams: {
      ...getOutputParams(0, scene, i, keys),
      ...(i === 0
        ? { hue: 0, saturation: 1, brightness: 1 }
        : moverParams),
    },
    ...blank,
  }))
}

/** Remove every pad/axis param from the scene's base params so only our output params drive movers. */
function clearAxisBase(state: CleanReduxState) {
  const scene = state.control.light.byId[state.control.light.active]
  for (const split of scene.splitScenes) {
    for (const key of ['xAxis', 'yAxis', 'moverSpread', 'moverPhase', 'moverPhasePan', 'moverPhaseTilt', 'moverMirrorX', 'moverMirrorY', 'moverMode']) {
      delete split.baseParams[key]
    }
  }
}

function time(over: Partial<TimeState> = {}): TimeState {
  return { ...initTimeState(), ...over }
}

function frame(state: CleanReduxState, splits: SplitState[], t = time()) {
  const out = calculateDmx(state, splits, t)
  finalizeDmxUniverses(state, out)
  return out
}

function setCalibration(
  state: CleanReduxState,
  id: MoverId,
  patch: { pan?: Partial<{ min: number; max: number; invert: boolean; home: number }>; tilt?: Partial<{ min: number; max: number; invert: boolean; home: number }> }
) {
  const type = typeOf(state, id)
  type.moverCalibration = {
    ...type.moverCalibration!,
    pan: { ...type.moverCalibration!.pan, ...patch.pan },
    tilt: { ...type.moverCalibration!.tilt, ...patch.tilt },
  }
}

beforeEach(() => {
  resetMoverJointMotionState()
})

describe('basic (non-advanced) pad: raw linear map through calibration', () => {
  it('maps the pad ends to the calibrated min/max on coarse channels', () => {
    const state = demo()
    setCalibration(state, 'moverBarrel', { pan: { min: 20, max: 200 }, tilt: { min: 10, max: 240 } })
    const idx = axisIndexes(state, 'moverBarrel')
    const lo = frame(state, splitsFor(state, { xAxis: 0, yAxis: 0 }))[0]
    const hi = frame(state, splitsFor(state, { xAxis: 1, yAxis: 1 }))[0]
    expect([lo[idx.panC!], lo[idx.tiltC!]]).toEqual([20, 10])
    expect([hi[idx.panC!], hi[idx.tiltC!]]).toEqual([200, 240])
  })

  it('honours the invert flags', () => {
    const state = demo()
    setCalibration(state, 'moverBarrel', {
      pan: { min: 20, max: 200, invert: true },
      tilt: { min: 10, max: 240, invert: true },
    })
    const idx = axisIndexes(state, 'moverBarrel')
    const lo = frame(state, splitsFor(state, { xAxis: 0, yAxis: 0 }))[0]
    expect([lo[idx.panC!], lo[idx.tiltC!]]).toEqual([200, 240])
  })

  it('always stays inside the calibrated range for random pad values (seeded)', () => {
    const rng = mulberry32(55)
    const state = demo()
    setCalibration(state, 'moverBarrel', { pan: { min: 30, max: 180 }, tilt: { min: 60, max: 220 } })
    const idx = axisIndexes(state, 'moverBarrel')
    for (let i = 0; i < 100; i++) {
      const f = frame(
        state,
        splitsFor(state, { xAxis: rng() * 3 - 1, yAxis: rng() * 3 - 1 })
      )[0]
      expect(f[idx.panC!]).toBeGreaterThanOrEqual(30)
      expect(f[idx.panC!]).toBeLessThanOrEqual(180)
      expect(f[idx.tiltC!]).toBeGreaterThanOrEqual(60)
      expect(f[idx.tiltC!]).toBeLessThanOrEqual(220)
    }
  })

  it('applies the same pad to every mover; each uses its own calibration', () => {
    const state = demo()
    setCalibration(state, 'moverWash', { pan: { min: 100, max: 200 } })
    const barrel = axisIndexes(state, 'moverBarrel')
    const wash = axisIndexes(state, 'moverWash')
    const f = frame(state, splitsFor(state, { xAxis: 1, yAxis: 0.5 }))[0]
    expect(f[barrel.panC!]).toBe(255)
    expect(f[wash.panC!]).toBe(200)
  })

  it('emits 16-bit fine residue so coarse + fine/255 equals the requested DMX value', () => {
    const state = demo()
    const idx = axisIndexes(state, 'moverBeam')
    const rng = mulberry32(9)
    let residue = 0
    for (let i = 0; i < 80; i++) {
      const x = rng()
      const target = x * 255
      const f = frame(state, splitsFor(state, { xAxis: x, yAxis: 0.5 }))[0]
      const coarse = f[idx.panC!]
      const fine = f[idx.panF!]
      const exact = Math.abs(coarse + fine / 255 - target) < 0.08
      if (Math.abs(target - Math.round(target)) <= 0.02) {
        // whole step: coarse is exact, the fine byte is parked at mid-scale
        expect(coarse).toBe(Math.round(target))
        expect(Math.abs(fine - 128)).toBeLessThanOrEqual(1)
      } else {
        // fractional position: the fine byte carries the fraction
        residue++
        expect(exact).toBe(true)
      }
    }
    expect(residue).toBeGreaterThan(40)
  })

  // Coarse-only movers (no fine channel) should land on the nearest DMX step.
  // Fractional targets switch the override into "fine" mode, which floors the
  // coarse byte even though there is no fine channel to carry the remainder.
  it.fails('BUG-U1-09: a coarse-only mover rounds to the nearest DMX step instead of flooring', () => {
    const state = demo()
    const idx = axisIndexes(state, 'moverBarrel')
    const f = frame(state, splitsFor(state, { xAxis: 76.6 / 255, yAxis: 0.5 }))[0]
    expect(Math.abs(f[idx.panC!] - 76.6)).toBeLessThanOrEqual(0.5)
  })

  it('parks the fine channel at mid-scale while the coarse target is a whole step', () => {
    const state = demo()
    const idx = axisIndexes(state, 'moverBeam')
    const f = frame(state, splitsFor(state, { xAxis: 1, yAxis: 0 }))[0]
    expect(f[idx.panC!]).toBe(255)
    expect(Math.abs(f[idx.panF!] - 128)).toBeLessThanOrEqual(1)
    expect(f[idx.tiltC!]).toBe(0)
    expect(Math.abs(f[idx.tiltF!] - 128)).toBeLessThanOrEqual(1)
  })

  it('leaves pan/tilt at the channel default when the scene has no axis bundle', () => {
    const state = demo()
    clearAxisBase(state)
    const idx = axisIndexes(state, 'moverBarrel')
    const f = frame(state, splitsFor(state, {}).map((s) => ({ ...s, outputParams: { hue: 0, saturation: 1, brightness: 1 } })))[0]
    expect(Math.abs(f[idx.panC!] - 127.5)).toBeLessThanOrEqual(0.5)
    expect(Math.abs(f[idx.tiltC!] - 127.5)).toBeLessThanOrEqual(0.5)
  })
})

describe('advanced mover control', () => {
  it('without kinematics the pad is the same raw map; spread and phase are ignored', () => {
    const state = demo()
    state.gui.moverAdvancedControlEnabled = true
    const idx = axisIndexes(state, 'moverBarrel')
    const raw = frame(state, splitsFor(state, { xAxis: 0.4, yAxis: 0.6 }))[0]
    const withExtras = frame(
      state,
      splitsFor(state, {
        xAxis: 0.4,
        yAxis: 0.6,
        moverMode: 1, // tandem needs kinematics
        moverSpread: 0.6,
        moverPhasePan: 1,
        moverPhaseTilt: 1,
      })
    )[0]
    expect(withExtras[idx.panC!]).toBe(raw[idx.panC!])
    expect(withExtras[idx.tiltC!]).toBe(raw[idx.tiltC!])
    expect(raw[idx.panC!]).toBe(102)
    expect(raw[idx.tiltC!]).toBe(153)
  })

  it('mirror mode flips pan for the movers on the right half of the group', () => {
    const state = demo()
    state.gui.moverAdvancedControlEnabled = true
    const barrel = axisIndexes(state, 'moverBarrel') // x = 0.25 (left)
    const wash = axisIndexes(state, 'moverWash') // x = 0.75 (right)
    const f = frame(state, splitsFor(state, { xAxis: 0.2, yAxis: 0.5, moverMode: 2, moverMirrorX: 1 }))[0]
    expect(f[barrel.panC!]).toBe(Math.round(0.2 * 255))
    expect(f[wash.panC!]).toBe(Math.round(0.8 * 255))
    // tilt unaffected by the left/right mirror
    expect(f[barrel.tiltC!]).toBe(f[wash.tiltC!])
  })

  it('mirror top/bottom flips tilt instead', () => {
    const state = demo()
    state.gui.moverAdvancedControlEnabled = true
    // Put one mover lower on the stage so the group has vertical spread.
    fixtureOf(state, 'moverWash').window.y = { pos: 0.7, width: 0 }
    const barrel = axisIndexes(state, 'moverBarrel')
    const wash = axisIndexes(state, 'moverWash')
    const f = frame(state, splitsFor(state, { xAxis: 0.5, yAxis: 0.2, moverMode: 2, moverMirrorY: 1 }))[0]
    const tilts = [f[barrel.tiltC!], f[wash.tiltC!]].sort((a, b) => a - b)
    expect(tilts).toEqual([Math.round(0.2 * 255), Math.round(0.8 * 255)])
    expect(f[barrel.panC!]).toBe(f[wash.panC!])
  })

  it('goes to the calibrated home position when the pad has no target', () => {
    const state = demo()
    state.gui.moverAdvancedControlEnabled = true
    clearAxisBase(state)
    setCalibration(state, 'moverBarrel', { pan: { home: 90 }, tilt: { home: 40 } })
    const idx = axisIndexes(state, 'moverBarrel')
    // an axis bundle exists (phase) but no xAxis / yAxis target
    const f = frame(state, splitsFor(state, { moverPhasePan: 0 }))[0]
    expect(f[idx.panC!]).toBe(90)
    expect(f[idx.tiltC!]).toBe(40)
  })

  it('kinematics on: output is bounded, finite and moves towards the target at a limited speed', () => {
    const state = demo()
    state.gui.moverAdvancedControlEnabled = true
    state.dmx.moverGroupSettings = { Movers: { kinematicsEnabled: true } } as never
    const idx = axisIndexes(state, 'moverBarrel')
    let last: number | null = null
    let maxStep = 0
    for (let n = 0; n < 400; n++) {
      const f = frame(
        state,
        splitsFor(state, { xAxis: 0.9, yAxis: 0.9 }),
        time({ dt: 1000 / 90, beats: n / 90 })
      )[0]
      const pan = f[idx.panC!]
      expect(Number.isFinite(pan)).toBe(true)
      expect(pan).toBeGreaterThanOrEqual(0)
      expect(pan).toBeLessThanOrEqual(255)
      if (last !== null) maxStep = Math.max(maxStep, Math.abs(pan - last))
      last = pan
    }
    // average-mover limits: ~210 deg/s over 540 deg of pan -> about 100 DMX/s -> ~1.1 per frame
    expect(maxStep).toBeLessThan(5)
  })

  it('kinematics on with phase, spread and tandem still yields valid bytes on every frame', () => {
    const state = demo()
    state.gui.moverAdvancedControlEnabled = true
    state.dmx.moverGroupSettings = { Movers: { kinematicsEnabled: true } } as never
    for (let n = 0; n < 40; n++) {
      const out = frame(
        state,
        splitsFor(state, {
          xAxis: (n % 10) / 10,
          yAxis: 0.4,
          moverMode: n % 3,
          moverSpread: 0.5,
          moverPhasePan: 0.7,
          moverPhaseTilt: 0.3,
          moverMirrorX: 1,
        }),
        time({ dt: 1000 / 90 })
      )
      for (const v of out[0]) {
        expect(Number.isFinite(v)).toBe(true)
        expect(v).toBeGreaterThanOrEqual(0)
        expect(v).toBeLessThanOrEqual(255)
      }
    }
  })

  it('respects explicit sequence overrides without crashing', () => {
    const state = demo()
    state.gui.moverAdvancedControlEnabled = true
    state.dmx.moverGroupSettings = { Movers: { kinematicsEnabled: true } } as never
    state.dmx.moverSequenceByFixtureId = {
      [DEMO_FIXTURE_IDS.moverWash]: 0,
      [DEMO_FIXTURE_IDS.moverBarrel]: 2,
    }
    const out = frame(state, splitsFor(state, { xAxis: 0.5, yAxis: 0.5, moverPhasePan: 1 }))
    expect(out[0]).toHaveLength(DMX_NUM_CHANNELS)
  })
})

describe('calibration override while editing a mover', () => {
  it('while stopped, writes the override to the selected mover and nothing from the scene', () => {
    const state = demo()
    state.gui.moverAdvancedControlEnabled = true
    state.gui.moverCalibrationOverride = {
      fixtureId: DEMO_FIXTURE_IDS.moverBeam,
      panDmx: 33,
      tiltDmx: 222,
    } as never
    const idx = axisIndexes(state, 'moverBeam')
    const f = frame(state, splitsFor(state, { xAxis: 0.5, yAxis: 0.5 }))[0]
    expect(f[idx.panC!]).toBe(33)
    expect(f[idx.tiltC!]).toBe(222)
    // fine channels sit at their minimum; colour output is not driven in this mode
    expect(f[idx.panF!]).toBe(0)
    expect(f[idx.tiltF!]).toBe(0)
    const wash = state.dmx.universe.find((x) => x.id === DEMO_FIXTURE_IDS.washL)!
    expect(f.slice(wash.ch - 1, wash.ch + 2)).toEqual([0, 0, 0])
  })

  it('while playing, the override still pins the selected mover (with scene output live)', () => {
    const state = demo()
    state.gui.moverAdvancedControlEnabled = true
    state.gui.moverCalibrationOverride = {
      fixtureId: DEMO_FIXTURE_IDS.moverBeam,
      panDmx: 33,
      tiltDmx: 222,
    } as never
    const idx = axisIndexes(state, 'moverBeam')
    const f = frame(state, splitsFor(state, { xAxis: 0.8, yAxis: 0.8 }), time({ isPlaying: true }))[0]
    expect(f[idx.panC!]).toBe(33)
    expect(f[idx.tiltC!]).toBe(222)
    expect(f[idx.panF!]).toBe(0)
    // other movers follow the scene
    const barrel = axisIndexes(state, 'moverBarrel')
    expect(f[barrel.panC!]).toBe(204)
    const wash = state.dmx.universe.find((x) => x.id === DEMO_FIXTURE_IDS.washL)!
    expect(f[wash.ch - 1]).toBeGreaterThan(200)
  })

  it('ignores an override that targets a different fixture', () => {
    const state = demo()
    state.gui.moverAdvancedControlEnabled = true
    state.gui.moverCalibrationOverride = { fixtureId: 'nope', panDmx: 1, tiltDmx: 2 } as never
    const idx = axisIndexes(state, 'moverBarrel')
    const f = frame(state, splitsFor(state, { xAxis: 0.8, yAxis: 0.8 }), time({ isPlaying: true }))[0]
    expect(f[idx.panC!]).toBe(204)
  })
})
