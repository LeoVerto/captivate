/**
 * calculateDmx / finalizeDmxUniverses: universe composition, blackout, group
 * intensity, scene changes and output invariants, on the demo project.
 */
import { describe, expect, it } from 'vitest'
import { buildDemoProject, DEMO_FIXTURE_IDS } from 'test/fixtures/buildDemoProject'
import { cleanStateFromProjectSave } from 'test/helpers/projectState'
import { mulberry32 } from 'test/helpers/determinism'
import {
  calculateDmx,
  finalizeDmxUniverses,
  getConfiguredDmxOutputRateHz,
  getDmxComputeIntervalMs,
} from './dmxEngine'
import { initTimeState, type TimeState } from '../../shared/TimeState'
import {
  DMX_MAX_UNIVERSES,
  DMX_NUM_CHANNELS,
  fixtureDmxFootprintChannelCount,
  type Fixture,
} from '../../shared/dmxFixtures'
import { getOutputParams } from '../../shared/modulation'
import { getAllParamKeys } from '../../renderer/redux/dmxSlice'
import type { CleanReduxState } from '../../renderer/redux/store'
import type { SplitState } from '../../renderer/redux/realtimeStore'
import type { Params } from '../../shared/params'

type Ids = keyof typeof DEMO_FIXTURE_IDS

function demo() {
  const { projectSave, channels } = buildDemoProject()
  const state = cleanStateFromProjectSave(projectSave)
  return { state, channels }
}

function footprint(state: CleanReduxState, id: Ids): { start: number; count: number } {
  const fixture = state.dmx.universe.find((f) => f.id === DEMO_FIXTURE_IDS[id])!
  const type = state.dmx.fixtureTypesByID[fixture.type]
  return { start: fixture.ch - 1, count: fixtureDmxFootprintChannelCount(type) }
}

function fixtureSlice(frame: number[][], state: CleanReduxState, id: Ids, universe = 0) {
  const { start, count } = footprint(state, id)
  return frame[universe].slice(start, start + count)
}

const emptyState = (): Pick<SplitState, 'randomizer' | 'chase'> => ({
  randomizer: [],
  chase: { points: [], head: 0, bounceDir: 1 },
})

/** Split states like the engine builds them (output params at beat 0), with overrides. */
function splitStatesFor(
  state: CleanReduxState,
  override: (index: number) => Params = () => ({})
): SplitState[] {
  const scenes = state.control.light
  const scene = scenes.byId[scenes.active]
  const keys = getAllParamKeys(state.dmx)
  return scene.splitScenes.map((_, i) => ({
    outputParams: { ...getOutputParams(0, scene, i, keys), ...override(i) },
    ...emptyState(),
  }))
}

const RED: Params = {
  hue: 0,
  saturation: 1,
  brightness: 1,
  white: 0,
  warmWhite: 0,
  amber: 0,
  uv: 0,
  x: 0.5,
  y: 0.5,
  width: 1,
  height: 1,
}

const TS: TimeState = initTimeState()

function render(
  state: CleanReduxState,
  splits: SplitState[] = splitStatesFor(state, () => RED),
  time: TimeState = TS
) {
  const frame = calculateDmx(state, splits, time)
  finalizeDmxUniverses(state, frame)
  return frame
}

function expectBytes(frame: number[][]) {
  for (const universe of frame) {
    expect(universe).toHaveLength(DMX_NUM_CHANNELS)
    for (const v of universe) {
      expect(Number.isFinite(v)).toBe(true)
      expect(v).toBeGreaterThanOrEqual(0)
      expect(v).toBeLessThanOrEqual(255)
    }
  }
}

describe('calculateDmx on the demo project', () => {
  it('paints every colour fixture red for a pure-red scene', () => {
    const { state } = demo()
    const frame = render(state)
    expectBytes(frame)
    for (const id of ['washL', 'washR'] as const) {
      const [r, g, b] = fixtureSlice(frame, state, id)
      expect(r).toBeCloseTo(255, 0)
      expect(g).toBeLessThan(3)
      expect(b).toBeLessThan(3)
    }
    // Dimmer + RGB front fixture: master dimmer at full, then RGB.
    const front = fixtureSlice(frame, state, 'front')
    expect(front[0]).toBeCloseTo(255, 0)
    expect(front[1]).toBeCloseTo(255, 0)
    expect(front[2]).toBeLessThan(3)
    const bar = fixtureSlice(frame, state, 'bar')
    expect(bar[0]).toBeCloseTo(255, 0)
    expect(bar[1]).toBeLessThan(3)
  })

  it('scales every dimmable channel with the master', () => {
    const { state } = demo()
    state.control.master = 0.5
    const frame = render(state)
    expect(fixtureSlice(frame, state, 'washL')[0]).toBeCloseTo(127.5, 0)
    expect(fixtureSlice(frame, state, 'front')[0]).toBeCloseTo(127.5, 0)
  })

  it('is dark at master 0 on colour and dimmer channels, while mover positions hold', () => {
    const { state } = demo()
    state.control.master = 0
    const frame = render(state)
    for (const id of ['washL', 'washR', 'front', 'bar', 'cyc'] as const) {
      expect(fixtureSlice(frame, state, id).every((v) => v === 0)).toBe(true)
    }
    const barrel = state.dmx.fixtureTypesByID[
      state.dmx.universe.find((f) => f.id === DEMO_FIXTURE_IDS.moverBarrel)!.type
    ]
    const dimmerIndex = barrel.channels.findIndex((c) => c.type === 'master')
    expect(fixtureSlice(frame, state, 'moverBarrel')[dimmerIndex]).toBe(0)
  })

  it('applies the group intensity ceiling by fixture type name, leaving other fixtures alone', () => {
    const { state } = demo()
    const typeName = (id: Ids) =>
      state.dmx.fixtureTypesByID[state.dmx.universe.find((f) => f.id === DEMO_FIXTURE_IDS[id])!.type].name
    state.control.groupIntensity = { [typeName('washL')]: 0.5 }
    const frame = render(state)
    expect(fixtureSlice(frame, state, 'washL')[0]).toBeCloseTo(127.5, 0)
    expect(fixtureSlice(frame, state, 'washR')[0]).toBeCloseTo(127.5, 0)
    expect(fixtureSlice(frame, state, 'bar')[0]).toBeCloseTo(255, 0)
  })

  it('the Movers group intensity dims mover dimmers', () => {
    const { state } = demo()
    const splits = splitStatesFor(state, (i) => (i === 0 ? RED : { xAxis: 0.5, yAxis: 0.5 }))
    const full = render(state, splits)
    state.control.groupIntensity = { Movers: 0.5 }
    const half = render(state, splits)
    const fixture = state.dmx.universe.find((f) => f.id === DEMO_FIXTURE_IDS.moverWash)!
    const type = state.dmx.fixtureTypesByID[fixture.type]
    const dimmer = type.channels.findIndex((c) => c.type === 'master')
    const a = fixtureSlice(full, state, 'moverWash')[dimmer]
    const b = fixtureSlice(half, state, 'moverWash')[dimmer]
    expect(a).toBeGreaterThan(0)
    expect(b).toBeCloseTo(a / 2, 0)
  })

  it('moves only pan/tilt channels when only the mover pad changes', () => {
    const { state } = demo()
    const at = (x: number, y: number) =>
      render(
        state,
        splitStatesFor(state, (i) => (i === 0 ? RED : { xAxis: x, yAxis: y })),
        TS
      )
    const a = at(0.1, 0.1)
    const b = at(0.9, 0.9)
    const axisChannels = new Set<number>()
    for (const id of ['moverBarrel', 'moverBeam', 'moverWash'] as const) {
      const fixture = state.dmx.universe.find((f) => f.id === DEMO_FIXTURE_IDS[id])!
      state.dmx.fixtureTypesByID[fixture.type].channels.forEach((c, i) => {
        if (c.type === 'axis') axisChannels.add(fixture.ch - 1 + i)
      })
    }
    const changed: number[] = []
    for (let i = 0; i < DMX_NUM_CHANNELS; i++) if (a[0][i] !== b[0][i]) changed.push(i)
    expect(changed.length).toBeGreaterThan(0)
    for (const i of changed) expect(axisChannels.has(i)).toBe(true)
  })

  it('changing only the hue changes only colour-emitting channels', () => {
    const { state } = demo()
    const red = render(state, splitStatesFor(state, () => RED))
    const blue = render(state, splitStatesFor(state, () => ({ ...RED, hue: 0.666 })))
    const colourChannels = new Set<number>()
    for (const f of state.dmx.universe) {
      state.dmx.fixtureTypesByID[f.type].channels.forEach((c, i) => {
        if (c.type === 'color' || c.type === 'colorMap') colourChannels.add(f.ch - 1 + i)
      })
    }
    let changed = 0
    for (let i = 0; i < DMX_NUM_CHANNELS; i++) {
      if (red[0][i] !== blue[0][i]) {
        changed++
        expect(colourChannels.has(i)).toBe(true)
      }
    }
    expect(changed).toBeGreaterThan(0)
    // wash: red -> blue
    // (library emitters sit a hair off the nominal hue, so allow a few DMX steps)
    expect(fixtureSlice(blue, state, 'washL')[2]).toBeGreaterThan(245)
    expect(fixtureSlice(blue, state, 'washL')[0]).toBeLessThan(3)
  })

  it('switching the active scene changes output and leaves unpatched channels and the demo fog machine at 0', () => {
    const { state } = demo()
    const before = render(state, splitStatesFor(state))
    state.control.light.active = 'ex_strobe_color'
    const after = render(state, splitStatesFor(state))
    expect(after).not.toEqual(before)
    const fog = footprint(state, 'fog')
    for (const frame of [before, after]) {
      expect(frame[0].slice(fog.start, fog.start + fog.count).every((v) => v === 0)).toBe(true)
      const last = Math.max(
        ...state.dmx.universe.map(
          (f) => f.ch - 1 + fixtureDmxFootprintChannelCount(state.dmx.fixtureTypesByID[f.type])
        )
      )
      expect(frame[0].slice(last).every((v) => v === 0)).toBe(true)
    }
  })

  it('atmos split params alone do not move the demo fog machine', () => {
    const { state } = demo()
    const frame = render(
      state,
      splitStatesFor(state, () => ({ ...RED, atmosFxtrOnOff: 1, atmosFxtrLevel: 1 }))
    )
    expect(fixtureSlice(frame, state, 'fog')).toEqual([0, 0])
  })

  // docs/atmospherics.md: while atmospherics are inactive, levels fall back to
  // the channel default. A scene param that happens to share the fxtrLevel
  // channel's name currently drives it straight from calculateDmx.
  it.fails('BUG-U1-08: a scene param named like an fxtrLevel channel does not drive the fog level', () => {
    const { state } = demo()
    const frame = render(state, splitStatesFor(state, () => ({ ...RED, atmosFxtrLevel: 1, Volume: 1 })))
    expect(fixtureSlice(frame, state, 'fog')).toEqual([0, 0])
  })

  it('a randomizer level of 0 blacks out colour output when randomize is 1', () => {
    const { state } = demo()
    const slots = Array.from({ length: 16 }, () => ({ level: 0, rising: false }))
    const splits = splitStatesFor(state, () => ({ ...RED, randomize: 1 })).map((s) => ({
      ...s,
      randomizer: slots,
    }))
    const frame = render(state, splits)
    expect(fixtureSlice(frame, state, 'washL')).toEqual([0, 0, 0])
  })

  it('mixer overwrites replace scene output on patched channels only', () => {
    const { state } = demo()
    const { start } = footprint(state, 'washL')
    state.mixer.overwritesByUniverse = { 1: [] }
    state.mixer.overwritesByUniverse[1][start] = 0.5
    state.mixer.overwritesByUniverse[1][400] = 1 // unpatched
    const frame = render(state)
    expect(frame[0][start]).toBeCloseTo(127.5, 9)
    expect(frame[0][400]).toBe(0)
    expect(frame[0][start + 1]).toBeLessThan(3)
  })

  it('a NaN mixer overwrite never reaches the output as NaN', () => {
    const { state } = demo()
    const { start } = footprint(state, 'washL')
    state.mixer.overwritesByUniverse = { 1: [] }
    state.mixer.overwritesByUniverse[1][start] = Number.NaN
    const frame = render(state)
    expect(frame[0][start]).toBe(0)
  })

  // Same root cause as BUG-U1-05: normalizeDmxUniverseChannels passes a full,
  // finite buffer through without clamping, so an out-of-range overwrite leaves
  // the engine as 510.
  it.fails('BUG-U1-05: an out-of-range mixer overwrite is clamped to 0..255 in the engine output', () => {
    const { state } = demo()
    const { start } = footprint(state, 'washL')
    state.mixer.overwritesByUniverse = { 1: [] }
    state.mixer.overwritesByUniverse[1][start] = 2
    state.mixer.overwritesByUniverse[1][start + 1] = -1
    const frame = render(state)
    expect(frame[0][start]).toBeLessThanOrEqual(255)
    expect(frame[0][start + 1]).toBeGreaterThanOrEqual(0)
  })

  // BUG-S5 contract for calculateDmx, which is stateless per frame. SAFETY-SPEC
  // SAFE-4 requires an invalid master to hold the last valid master; that hold
  // belongs where a master enters state (controlSlice.test.ts BUG-U5-05,
  // handleOsc.test.ts BUG-U5-12, performanceControl.test.ts and the main
  // control-state test in test/integration/engineFaults.test.ts), and the wire
  // tests in engineFaults.test.ts prove it end to end. Here an invalid master
  // only has to give a valid frame.
  it('BUG-S5 contract: a non-finite or missing master never produces a non-finite or out-of-range byte', () => {
    const { state } = demo()
    for (const bad of [Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY, undefined]) {
      state.control.master = bad as unknown as number
      expectBytes(render(state))
    }
  })

  it('BUG-S5 contract: a valid master scales the output', () => {
    const { state } = demo()
    state.control.master = 0.4
    const frame = render(state)
    expectBytes(frame)
    expect(fixtureSlice(frame, state, 'washL')[0]).toBeCloseTo(0.4 * 255, 0)
  })

  it('clamps an out-of-range master into 0..1', () => {
    const { state } = demo()
    state.control.master = 9
    const frame = render(state)
    expectBytes(frame)
    expect(fixtureSlice(frame, state, 'washL')[0]).toBeCloseTo(255, 0)
    state.control.master = -3
    const dark = render(state)
    expect(fixtureSlice(dark, state, 'washL')[0]).toBe(0)
  })
})

describe('universe composition', () => {
  it('builds one 512-channel buffer per configured universe, at least one', () => {
    const { state } = demo()
    state.control.device.connectionSettings.universeCount = 3
    const frame = render(state)
    expect(frame).toHaveLength(3)
    expectBytes(frame)
    // Universes 2 and 3 have no fixtures: everything is zero.
    expect(frame[1].every((v) => v === 0)).toBe(true)
    expect(frame[2].every((v) => v === 0)).toBe(true)
  })

  it('grows to cover the highest fixture universe', () => {
    const { state } = demo()
    state.dmx.universe[0].universe = 4
    const frame = render(state)
    expect(frame).toHaveLength(4)
  })

  it('routes each fixture to the universe it is patched in', () => {
    const { state } = demo()
    const washL = state.dmx.universe.find((f) => f.id === DEMO_FIXTURE_IDS.washL)!
    washL.universe = 2
    const frame = render(state)
    expect(fixtureSlice(frame, state, 'washL', 0).every((v) => v === 0)).toBe(true)
    expect(fixtureSlice(frame, state, 'washL', 1)[0]).toBeCloseTo(255, 0)
    // everything else stays in universe 1
    expect(fixtureSlice(frame, state, 'washR', 0)[0]).toBeCloseTo(255, 0)
  })

  it('keeps unpatched addresses at zero, including gaps between fixtures', () => {
    const { state } = demo()
    const frame = render(state)
    const patched = new Uint8Array(DMX_NUM_CHANNELS)
    for (const f of state.dmx.universe) {
      const n = fixtureDmxFootprintChannelCount(state.dmx.fixtureTypesByID[f.type])
      for (let i = 0; i < n; i++) patched[f.ch - 1 + i] = 1
    }
    for (let i = 0; i < DMX_NUM_CHANNELS; i++) {
      if (!patched[i]) expect(frame[0][i]).toBe(0)
    }
    expect(patched.some((p) => p === 0)).toBe(true)
  })

  it('a fixture starting at channel 510 only writes 510..512 and never wraps to channel 1', () => {
    const { state } = demo()
    const front = state.dmx.universe.find((f) => f.id === DEMO_FIXTURE_IDS.front)!
    front.ch = 510 // 4 channels: dimmer + RGB; only 3 fit
    // A blue scene: the fixture's blue channel (the one that does not fit) would be 255,
    // while washL's red at channel 1 is ~0, so a wrapped byte could not hide behind HTP.
    const frame = render(state, splitStatesFor(state, () => ({ ...RED, hue: 0.666 })))
    expect(frame[0]).toHaveLength(512)
    expect(frame[0][509]).toBeCloseTo(255, 0) // dimmer
    expect(frame[0][510]).toBeLessThan(3) // red
    expect(frame[0][511]).toBeLessThan(3) // green
    // channel 1 is washL's red: no spilled blue byte
    expect(frame[0][0]).toBeLessThan(3)
    expect(fixtureSlice(frame, state, 'washL')[2]).toBeGreaterThan(245)
    // nothing else beyond the three fitting channels leaked into the first channels
    expect(frame[0].slice(0, 9).filter((v) => v > 3)).toEqual([frame[0][2], frame[0][5]])
  })

  it('a fixture starting at channel 512 writes just its first channel', () => {
    const { state } = demo()
    const front = state.dmx.universe.find((f) => f.id === DEMO_FIXTURE_IDS.front)!
    front.ch = 512
    const frame = render(state)
    expect(frame[0]).toHaveLength(512)
    expect(frame[0][511]).toBeCloseTo(255, 0)
  })

  it('a fixture patched entirely past 512 produces no output and no error', () => {
    const { state } = demo()
    const front = state.dmx.universe.find((f) => f.id === DEMO_FIXTURE_IDS.front)!
    front.ch = 600
    const frame = render(state)
    expect(frame[0]).toHaveLength(512)
    expectBytes(frame)
  })

  it('handles overlapping patches deterministically, independent of patch order', () => {
    const a = demo().state
    const b = demo().state
    const overlap = (s: CleanReduxState) => {
      const washR = s.dmx.universe.find((f) => f.id === DEMO_FIXTURE_IDS.washR)!
      washR.ch = 2 // overlaps washL (1..3)
    }
    overlap(a)
    overlap(b)
    b.dmx.universe = [...b.dmx.universe].reverse()
    const fa = render(a)
    const fb = render(b)
    expect(fb).toEqual(fa)
    expect(render(a)).toEqual(fa)
    expectBytes(fa)
  })

  it('uses the HTP (max) of overlapping fixtures on shared channels', () => {
    const { state } = demo()
    const washR = state.dmx.universe.find((f) => f.id === DEMO_FIXTURE_IDS.washR)!
    washR.ch = 2
    const frame = render(state)
    // washL: R,G,B = 255,~0,~0 at 1..3; washR (R,G,B) at 2..4 => channel 2 = max(g_L, r_R) = 255
    expect(frame[0][1]).toBeCloseTo(255, 0)
  })
})

describe('universe count limits', () => {
  it.fails(`BUG-U1-07: the engine never builds more than ${DMX_MAX_UNIVERSES} universes (fixture universe 1000)`, () => {
    const { state } = demo()
    state.dmx.universe[0].universe = 1000
    const frame = calculateDmx(state, [], TS)
    expect(frame.length).toBeLessThanOrEqual(DMX_MAX_UNIVERSES)
  })

  it.fails(`BUG-U1-07: the engine never builds more than ${DMX_MAX_UNIVERSES} universes (universeCount 99)`, () => {
    const { state } = demo()
    state.control.device.connectionSettings.universeCount = 99
    const frame = calculateDmx(state, [], TS)
    expect(frame.length).toBeLessThanOrEqual(DMX_MAX_UNIVERSES)
  })

  it('builds exactly 16 universes at the maximum', () => {
    const { state } = demo()
    state.control.device.connectionSettings.universeCount = DMX_MAX_UNIVERSES
    const frame = render(state)
    expect(frame).toHaveLength(16)
    expectBytes(frame)
  })
})

describe('finalizeDmxUniverses', () => {
  it('blackout zeroes every byte of every universe, including atmospherics channels', () => {
    const { state } = demo()
    state.control.device.connectionSettings.universeCount = 3
    const frame = render(state)
    // Simulate AtmosphericsOutputManager writing the fog channels at full.
    const fog = footprint(state, 'fog')
    frame[0][fog.start] = 255
    frame[0][fog.start + 1] = 255
    frame[1][5] = 200
    state.gui.blackout = true
    finalizeDmxUniverses(state, frame)
    expect(frame).toHaveLength(3)
    for (const universe of frame) {
      expect(universe).toHaveLength(512)
      expect(universe.every((v) => v === 0)).toBe(true)
    }
  })

  it('blackout also zeroes buffers it has to create and corrupted ones', () => {
    const { state } = demo()
    state.control.device.connectionSettings.universeCount = 2
    state.gui.blackout = true
    const frame: number[][] = [[1, 2, 3]]
    finalizeDmxUniverses(state, frame)
    expect(frame).toHaveLength(2)
    for (const universe of frame) {
      expect(universe).toHaveLength(512)
      expect(universe.every((v) => v === 0)).toBe(true)
    }
    const empty: number[][] = []
    finalizeDmxUniverses(state, empty)
    expect(empty.length).toBe(2)
  })

  it('blackout wins over a live scene, a mixer overwrite and a full master', () => {
    const { state } = demo()
    state.gui.blackout = true
    state.control.master = 1
    state.mixer.overwritesByUniverse = { 1: [1, 1, 1] }
    const frame = render(state)
    expect(frame.every((u) => u.every((v) => v === 0))).toBe(true)
  })

  it('releasing blackout restores output on the next frame', () => {
    const { state } = demo()
    state.gui.blackout = true
    expect(render(state)[0].every((v) => v === 0)).toBe(true)
    state.gui.blackout = false
    expect(fixtureSlice(render(state), state, 'washL')[0]).toBeCloseTo(255, 0)
  })

  it('re-zeroes unpatched addresses that post-processing wrote', () => {
    const { state } = demo()
    const frame = calculateDmx(state, splitStatesFor(state, () => RED), TS)
    frame[0][450] = 255 // unpatched
    const fog = footprint(state, 'fog')
    frame[0][fog.start] = 255 // patched fog trigger
    finalizeDmxUniverses(state, frame)
    expect(frame[0][450]).toBe(0)
    expect(frame[0][fog.start]).toBe(255)
  })

  it('repairs short buffers and NaN values', () => {
    const { state } = demo()
    const frame: number[][] = [[Number.NaN, 5]]
    finalizeDmxUniverses(state, frame)
    expect(frame[0]).toHaveLength(512)
    for (const v of frame[0]) expect(Number.isFinite(v)).toBe(true)
  })

  it('is idempotent', () => {
    const { state } = demo()
    const frame = render(state)
    const copy = frame.map((u) => [...u])
    finalizeDmxUniverses(state, frame)
    expect(frame).toEqual(copy)
  })
})

describe('mover calibration override (fixture manager aim)', () => {
  it('drives only the selected mover\'s axes when the calibration override is active', () => {
    const { state } = demo()
    state.gui.moverAdvancedControlEnabled = true
    state.gui.moverCalibrationOverride = {
      fixtureId: DEMO_FIXTURE_IDS.moverBarrel,
      panDmx: 77,
      tiltDmx: 201,
    } as never
    const frame = render(state, splitStatesFor(state), TS)
    const fixture = state.dmx.universe.find((f) => f.id === DEMO_FIXTURE_IDS.moverBarrel)!
    const type = state.dmx.fixtureTypesByID[fixture.type]
    const axes = type.channels
      .map((c, i) => [c, i] as const)
      .filter(([c]) => c.type === 'axis')
    const pan = axes.find(([c]) => c.type === 'axis' && c.dir === 'x' && !c.isFine)!
    const tilt = axes.find(([c]) => c.type === 'axis' && c.dir === 'y' && !c.isFine)!
    expect(frame[0][fixture.ch - 1 + pan[1]]).toBe(77)
    expect(frame[0][fixture.ch - 1 + tilt[1]]).toBe(201)
    // Colour fixtures are left at their defaults (dark) in this mode.
    expect(fixtureSlice(frame, state, 'washL').every((v) => v === 0)).toBe(true)
  })

  it('clamps an out-of-range override to a valid byte', () => {
    const { state } = demo()
    state.gui.moverAdvancedControlEnabled = true
    state.gui.moverCalibrationOverride = {
      fixtureId: DEMO_FIXTURE_IDS.moverBarrel,
      panDmx: 9000,
      tiltDmx: -50,
    } as never
    expectBytes(render(state, splitStatesFor(state), TS))
  })
})

describe('output rate selection from state', () => {
  it('defaults to the 30 Hz Open DMX rate (about 33.3 ms)', () => {
    const { state } = demo()
    state.control.device.connectable.artNet = []
    state.control.device.connectable.dmx = []
    expect(getConfiguredDmxOutputRateHz(state)).toBe(30)
    expect(getDmxComputeIntervalMs(state)).toBeCloseTo(1000 / 30, 9)
  })

  it('uses 40 Hz for USB DMX and 44 Hz when an Art-Net target is set', () => {
    const { state } = demo()
    state.control.device.connectable.dmx = ['usb']
    state.control.device.connectable.artNet = []
    expect(getConfiguredDmxOutputRateHz(state)).toBe(40)
    state.control.device.connectable.artNet = ['10.0.0.5']
    expect(getConfiguredDmxOutputRateHz(state)).toBeCloseTo(44, 9)
    expect(getDmxComputeIntervalMs(state)).toBeCloseTo(1000 / 44, 9)
  })
})

describe('output invariants (randomised, seeded)', () => {
  it('every output byte is finite, within 0..255, and unpatched channels are 0', () => {
    const rng = mulberry32(777)
    const base = demo()
    const typeIds = Object.keys(base.state.dmx.fixtureTypesByID)
    for (let round = 0; round < 25; round++) {
      const { state } = demo()
      // Random patch: 1..12 fixtures anywhere in 1..3 universes, including the end of the universe.
      const universe: Fixture[] = []
      const count = 1 + Math.floor(rng() * 12)
      for (let i = 0; i < count; i++) {
        const type = typeIds[Math.floor(rng() * typeIds.length)]
        universe.push({
          id: `rnd-${round}-${i}`,
          ch: rng() < 0.2 ? 500 + Math.floor(rng() * 13) : 1 + Math.floor(rng() * 512),
          universe: 1 + Math.floor(rng() * 3),
          type,
          window: { x: { pos: rng(), width: rng() * 0.2 }, y: { pos: rng(), width: rng() * 0.2 } },
          groups: rng() < 0.5 ? ['Front'] : [],
        })
      }
      state.dmx.universe = universe
      state.control.master = rng()
      state.control.groupIntensity = rng() < 0.5 ? { Front: rng() } : {}
      state.gui.blackout = rng() < 0.1
      if (rng() < 0.5) {
        state.mixer.overwritesByUniverse = {
          1: Array.from({ length: 512 }, () => (rng() < 0.1 ? rng() : undefined)) as number[],
        }
      }
      const params: Params = {
        hue: rng(),
        saturation: rng(),
        brightness: rng(),
        white: rng(),
        warmWhite: rng(),
        amber: rng(),
        uv: rng(),
        x: rng(),
        y: rng(),
        width: rng(),
        height: rng(),
        strobe: rng() < 0.3 ? rng() : 0,
        randomize: rng(),
        xAxis: rng(),
        yAxis: rng(),
        colorWheel: rng(),
        gobo: rng(),
        focus: rng(),
      }
      const splits = splitStatesFor(state, () => params)
      const time = { ...TS, beats: rng() * 100 }
      const frame = render(state, splits, time)
      expectBytes(frame)

      const patchedByUniverse = new Map<number, Uint8Array>()
      for (const f of state.dmx.universe) {
        const mask = patchedByUniverse.get(f.universe) ?? new Uint8Array(DMX_NUM_CHANNELS)
        patchedByUniverse.set(f.universe, mask)
        const n = fixtureDmxFootprintChannelCount(state.dmx.fixtureTypesByID[f.type])
        for (let i = 0; i < n; i++) if (f.ch - 1 + i < DMX_NUM_CHANNELS) mask[f.ch - 1 + i] = 1
      }
      frame.forEach((buffer, idx) => {
        const mask = patchedByUniverse.get(idx + 1)
        for (let i = 0; i < DMX_NUM_CHANNELS; i++) {
          if (mask === undefined || !mask[i]) expect(buffer[i]).toBe(0)
        }
        if (state.gui.blackout) expect(buffer.every((v) => v === 0)).toBe(true)
      })
    }
  })
})
