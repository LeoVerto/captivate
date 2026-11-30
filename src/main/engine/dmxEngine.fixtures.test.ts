/**
 * calculateDmx with hand-built fixture types: atmospherics-style custom
 * channels, colour/gobo/prism wheel calibration overrides, the stage light
 * map, randomizer/chase slots, split channels and strobe.
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { buildDemoProject } from 'test/fixtures/buildDemoProject'
import { cleanStateFromProjectSave } from 'test/helpers/projectState'
import {
  colorChannel,
  customChannel,
  fixtureType,
  masterChannel,
  patched,
  rgbChannels,
  strobeChannel,
} from 'test/helpers/dmxCoreFactories'
import { colorByName } from '../../shared/dmxColors'
import { calculateDmx, finalizeDmxUniverses } from './dmxEngine'
import { initTimeState, type TimeState } from '../../shared/TimeState'
import { ingestStageLightMapFrame } from './stageLightMapRuntime'
import AtmosphericsOutputManager from './AtmosphericsOutputManager'
import { initAudioEngineMetrics } from '../../shared/audioEngine'
import type {
  ChannelColorMap,
  ChannelGoboMap,
  ChannelPrismMap,
  Fixture,
  FixtureType,
} from '../../shared/dmxFixtures'
import type { CleanReduxState } from '../../renderer/redux/store'
import type { SplitState } from '../../renderer/redux/realtimeStore'
import type { Params } from '../../shared/params'

/** Demo state with its patch replaced by the given types and fixtures. */
function stateWith(types: FixtureType[], fixtures: Fixture[]): CleanReduxState {
  const state = cleanStateFromProjectSave(buildDemoProject().projectSave)
  state.dmx.fixtureTypes = types.map((t) => t.id)
  state.dmx.fixtureTypesByID = Object.fromEntries(types.map((t) => [t.id, t]))
  state.dmx.universe = fixtures
  state.dmx.moverGroupByFixtureId = {}
  return state
}

function onlySplit(state: CleanReduxState, baseParams: Params, groups: Record<string, boolean> = {}) {
  const scene = state.control.light.byId[state.control.light.active]
  scene.splitScenes = [{ ...scene.splitScenes[0], baseParams, groups }]
  return scene.splitScenes[0]
}

const blank: Pick<SplitState, 'randomizer' | 'chase'> = {
  randomizer: [],
  chase: { points: [], head: 0, bounceDir: 1 },
}

function run(
  state: CleanReduxState,
  outputParams: Params,
  extra: Partial<SplitState> = {},
  time: Partial<TimeState> = {}
) {
  const splits: SplitState[] = [{ outputParams, ...blank, ...extra }]
  const out = calculateDmx(state, splits, { ...initTimeState(), ...time })
  finalizeDmxUniverses(state, out)
  return out
}

const LIGHT: Params = { hue: 0, saturation: 1, brightness: 1, white: 0, warmWhite: 0, amber: 0, uv: 0 }

describe('atmosphere-style custom channels', () => {
  const fogType = fixtureType(
    [
      customChannel('Fog Output', { default: 0, isControllable: true }),
      customChannel('Fan', { default: 10, isControllable: true }),
      customChannel('Pan Speed', { default: 33, isControllable: true }),
      customChannel('Uncontrolled Fx', { default: 44, isControllable: false }),
    ],
    { id: 'fog' }
  )

  it('a split with only atmosphere params drives atmosphere-named controllable channels, nothing else', () => {
    const state = stateWith([fogType], [patched('fog', 1)])
    onlySplit(state, { atmosFxtrOnOff: 0.5, atmosFxtrLevel: 1 })
    const out = run(state, {
      atmosFxtrOnOff: 0.5,
      atmosFxtrLevel: 1,
      'Fog Output': 1,
      Fan: 0.5,
      'Pan Speed': 1,
    })
    // atmosphere channels follow their params; 'Pan Speed' is excluded (speed/pan), the
    // uncontrolled channel keeps its default.
    expect(out[0].slice(0, 4)).toEqual([255, 127.5, 33, 44])
  })

  it('without an atmosphere or lighting bundle, none of these channels is touched', () => {
    const state = stateWith([fogType], [patched('fog', 1)])
    onlySplit(state, {})
    const out = run(state, { 'Fog Output': 1, Fan: 1 })
    expect(out[0].slice(0, 4)).toEqual([0, 10, 33, 44])
  })

  it('a lighting bundle drives every controllable custom channel by its own param', () => {
    const state = stateWith([fogType], [patched('fog', 1)])
    onlySplit(state, { hue: 0.5 })
    const out = run(state, { ...LIGHT, 'Fog Output': 0.2, 'Pan Speed': 1 })
    expect(out[0][0]).toBeCloseTo(51, 6)
    expect(out[0][2]).toBe(255)
  })
})

describe('E-STOP and atmospherics interlocks through the full pipeline', () => {
  const hazerType = fixtureType(
    [
      { type: 'fxtrTrigger', name: 'Haze', off: 0, on: 255 },
      customChannel('Haze Output', { default: 0, isControllable: true }),
    ],
    { id: 'hazer', name: 'Hazer' }
  )

  /** calculateDmx -> AtmosphericsOutputManager.apply -> finalizeDmxUniverses, like engine.ts. */
  function pipeline(atmos: Record<string, unknown>, params: Params) {
    const state = stateWith([hazerType], [patched('hazer', 1)])
    state.control.device.connectionSettings.atmos = {
      ...state.control.device.connectionSettings.atmos,
      ...atmos,
    } as never
    onlySplit(state, { atmosFxtrOnOff: 0.5, atmosFxtrLevel: 1 })
    const splits: SplitState[] = [{ outputParams: params, ...blank }]
    const time = initTimeState()
    const out = calculateDmx(state, splits, time)
    new AtmosphericsOutputManager().apply(state, splits, time, initAudioEngineMetrics(), out)
    finalizeDmxUniverses(state, out)
    return out[0].slice(0, 2)
  }

  const sceneDrive: Params = { atmosFxtrOnOff: 0.5, atmosFxtrLevel: 1, 'Haze Output': 1 }

  it('with atmospherics armed and clear, the scene may drive the haze channel (control case)', () => {
    expect(pipeline({ enabled: true, armed: true, emergencyStop: false }, sceneDrive)[1]).toBe(255)
  })

  // SAFETY-SPEC: while E-STOP is engaged, or atmospherics are disabled, disarmed
  // or blocked, every atmos-capable channel stays at its safe default whatever the
  // scenes say. calculateDmx lets Atmosphere-split params drive these channels and
  // the atmospherics manager can only raise values, so it cannot pull them back.
  const cases: Array<[string, Record<string, unknown>]> = [
    ['E-STOP engaged', { enabled: true, armed: true, emergencyStop: true }],
    ['disarmed', { enabled: true, armed: false, emergencyStop: false }],
    ['disabled', { enabled: false, armed: true, emergencyStop: false }],
  ]
  for (const [name, atmos] of cases) {
    it.fails(`BUG-S6: ${name}: a scene param cannot drive an atmos channel`, () => {
      expect(pipeline(atmos, sceneDrive)).toEqual([0, 0])
    })
  }
})

describe('wheel calibration overrides (fixture manager tuning)', () => {
  const colorWheel: ChannelColorMap = {
    type: 'colorMap',
    colors: [
      { max: 50, hue: 0, saturation: 0, kind: 'white' },
      { max: 255, hue: 0.5, saturation: 1 },
    ],
  }
  const gobo: ChannelGoboMap = { type: 'goboMap', defaultIndex: 0, gobos: [{ name: 'Open', max: 255 }] }
  const prism: ChannelPrismMap = { type: 'prismMap', defaultIndex: 0, prisms: [{ name: 'Open', max: 255 }] }
  const wheelType = fixtureType([masterChannel(), colorWheel, gobo, prism], { id: 'wheel' })
  const other = fixtureType(rgbChannels(), { id: 'rgb' })

  function wheelState() {
    return stateWith([wheelType, other], [patched('wheel', 1), patched('rgb', 10)])
  }

  it('colour wheel override pins the channel and opens the dimmer on matching fixtures, silencing the scene', () => {
    const state = wheelState()
    state.gui.colorMapCalibrationOverride = { fixtureTypeId: 'wheel', channelIndex: 1, dmxValue: 77 } as never
    const out = run(state, LIGHT)
    // gobo/prism keep their mid-slot defaults; the scene is silent
    expect(out[0].slice(0, 4)).toEqual([255, 77, 128, 128])
    expect(out[0].slice(9, 12)).toEqual([0, 0, 0])
  })

  it('gobo and prism overrides write their own channel', () => {
    const state = wheelState()
    state.gui.goboMapCalibrationOverride = { fixtureTypeId: 'wheel', channelIndex: 2, dmxValue: 33 } as never
    expect(run(state, LIGHT)[0].slice(0, 4)).toEqual([255, 0, 33, 128])
    state.gui.goboMapCalibrationOverride = null
    state.gui.prismMapCalibrationOverride = { fixtureTypeId: 'wheel', channelIndex: 3, dmxValue: 99 } as never
    expect(run(state, LIGHT)[0].slice(0, 4)).toEqual([255, 0, 128, 99])
  })

  it('an override for another fixture type leaves matching fixtures at their defaults', () => {
    const state = wheelState()
    state.gui.colorMapCalibrationOverride = { fixtureTypeId: 'rgb', channelIndex: 0, dmxValue: 5 } as never
    const out = run(state, LIGHT)
    expect(out[0].slice(0, 4)).toEqual([0, 0, 128, 128])
  })

  it('out-of-range override values are clamped into a byte', () => {
    const state = wheelState()
    state.gui.colorMapCalibrationOverride = { fixtureTypeId: 'wheel', channelIndex: 1, dmxValue: 9999 } as never
    const out = run(state, LIGHT)
    for (const v of out[0]) expect(v).toBeLessThanOrEqual(255)
  })

  it('scene output is used when no override is active: wheel follows the colorWheel param', () => {
    const state = wheelState()
    const out = run(state, { ...LIGHT, colorWheel: 1 })
    expect(out[0][1]).toBe(Math.round((51 + 255) / 2))
    expect(out[0][0]).toBeGreaterThan(0)
  })
})

describe('stage light map (visualizer colour sampling)', () => {
  afterEach(() => {
    // flush the cached frame: a 0x0 payload is ignored, so replace it with a stale-proof
    // black frame that is never read again once Date.now() moves on in later files.
    ingestStageLightMapFrame({ width: 1, height: 1, data: [0, 0, 0, 255] })
  })

  function blueMapState() {
    const state = stateWith([fixtureType(rgbChannels(), { id: 'rgb' })], [patched('rgb', 1)])
    const visual = state.control.visual.byId[state.control.visual.active]
    visual.config.builtin.effects = [
      { enabled: true, type: 'stageLightMap', amount: 1, linkSource: 'none' },
    ] as never
    return state
  }

  it('takes fixture colour from the map when the mix is 1', () => {
    const state = blueMapState()
    ingestStageLightMapFrame({ width: 2, height: 2, data: new Uint8Array(16).map((_, i) => (i % 4 === 2 || i % 4 === 3 ? 255 : 0)) })
    const out = run(state, { ...LIGHT, visStageMapMix: 1 })
    expect(out[0][0]).toBeLessThan(3)
    expect(out[0][2]).toBeGreaterThan(245)
  })

  it('keeps scene colour when the mix is 0', () => {
    const state = blueMapState()
    ingestStageLightMapFrame({ width: 2, height: 2, data: new Uint8Array(16).map((_, i) => (i % 4 === 2 || i % 4 === 3 ? 255 : 0)) })
    const out = run(state, { ...LIGHT, visStageMapMix: 0 })
    expect(out[0][0]).toBeCloseTo(255, 0)
    expect(out[0][2]).toBeLessThan(3)
  })

  it('ignores a map older than 600 ms and keeps the scene colour', () => {
    const state = blueMapState()
    ingestStageLightMapFrame({ width: 2, height: 2, data: new Uint8Array(16).map((_, i) => (i % 4 === 2 || i % 4 === 3 ? 255 : 0)) })
    // fresh: the blue map wins
    expect(run(state, { ...LIGHT, visStageMapMix: 1 })[0][2]).toBeGreaterThan(245)
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(Date.now() + 700)
    const stale = run(state, { ...LIGHT, visStageMapMix: 1 })
    expect(stale[0][0]).toBeCloseTo(255, 0)
    expect(stale[0][2]).toBeLessThan(3)
  })
})

describe('randomizer and chase slots, strobe and split channels', () => {
  it('chase level 0 darkens a fixture only when the chase amount is 1', () => {
    const state = stateWith([fixtureType(rgbChannels(), { id: 'rgb' })], [patched('rgb', 1)])
    onlySplit(state, { hue: 0 })
    const chase = { points: [{ level: 0, rising: false }], head: 0, bounceDir: 1 as const }
    expect(run(state, { ...LIGHT, chase: 1 }, { chase })[0].slice(0, 3)).toEqual([0, 0, 0])
    expect(run(state, { ...LIGHT, chase: 0 }, { chase })[0][0]).toBeCloseTo(255, 0)
  })

  it('intensity ceiling excludes fixtures from the randomizer bank', () => {
    const state = stateWith([fixtureType(rgbChannels(), { id: 'rgb' })], [patched('rgb', 1, { id: 'a' })])
    onlySplit(state, { hue: 0 })
    const randomizer = [{ level: 0, rising: false }]
    const dark = run(state, { ...LIGHT, randomize: 1 }, { randomizer })
    expect(dark[0].slice(0, 3)).toEqual([0, 0, 0])
  })

  it('the strobe channel follows the beat clock and the strobe mask', () => {
    const type = fixtureType([strobeChannel(0, 200), colorChannel(colorByName('Red'))], { id: 'st' })
    const state = stateWith([type], [patched('st', 1)])
    onlySplit(state, { strobe: 1 })
    const params = { ...LIGHT, strobe: 1 }
    const open = run(state, params, {}, { beats: 0.1 / 24 })
    const closed = run(state, params, {}, { beats: 0.6 / 24 })
    expect(open[0][0]).toBe(200)
    expect(closed[0][0]).toBe(0)
    expect(run(state, { ...LIGHT, strobe: 0 })[0][0]).toBe(0)
  })

  it('split channels expose the nested dimmer range', () => {
    const type = fixtureType(
      [
        {
          type: 'split',
          ranges: [
            { id: 'a', name: 'dim', min: 0, max: 200, channel: { type: 'master', min: 0, max: 200, isOnOff: false } },
            { id: 'b', name: 'fx', min: 201, max: 255, channel: { type: 'custom', name: 'x', default: 201, isControllable: false, min: 201, max: 255 } },
          ],
        },
      ],
      { id: 'sp' }
    )
    const state = stateWith([type], [patched('sp', 1)])
    onlySplit(state, { hue: 0 })
    const out = run(state, { ...LIGHT, brightness: 1 })
    expect(out[0][0]).toBe(200)
  })
})

describe('controllable channels vs their default (HTP merge)', () => {
  const cases: Array<[string, FixtureType, Params, number]> = [
    [
      'focus',
      fixtureType([{ type: 'focus', min: 0, max: 255, default: 128 }], { id: 't' }),
      { ...LIGHT, focus: 0 },
      0,
    ],
    [
      'custom',
      fixtureType([customChannel('Zoom', { default: 100, min: 0, max: 255, isControllable: true })], { id: 't' }),
      { ...LIGHT, Zoom: 0 },
      0,
    ],
    [
      'gobo with a non-first default slot',
      fixtureType(
        [
          {
            type: 'goboMap',
            defaultIndex: 2,
            gobos: [
              { name: 'Open', max: 9 },
              { name: 'A', max: 19 },
              { name: 'B', max: 29 },
            ],
          },
        ],
        { id: 't' }
      ),
      { ...LIGHT, gobo: 0 },
      5,
    ],
  ]

  for (const [name, type, params, expected] of cases) {
    // The engine seeds every channel with its default and then keeps the max of
    // (default, computed). A control set below the default is therefore ignored.
    it.fails(`BUG-U1-11: ${name}: a control set below the channel default is honoured`, () => {
      const state = stateWith([type], [patched('t', 1)])
      onlySplit(state, { hue: 0 })
      const out = run(state, params)
      expect(out[0][0]).toBe(expected)
    })
  }

  it('controls above the default are honoured', () => {
    const type = fixtureType([{ type: 'focus', min: 0, max: 255, default: 64 }], { id: 't' })
    const state = stateWith([type], [patched('t', 1)])
    onlySplit(state, { hue: 0 })
    expect(run(state, { ...LIGHT, focus: 1 })[0][0]).toBe(255)
  })
})

describe('corrupt patches', () => {
  // flatten_fixtures dereferences fixtureTypesByID[fixture.type] without a guard, while
  // zeroUnpatchedDmxChannels / fixState tolerate a dangling type id.
  it.fails('BUG-U1-06: a fixture whose type id is missing does not stop DMX output', () => {
    const state = stateWith([fixtureType(rgbChannels(), { id: 'rgb' })], [patched('ghost', 1), patched('rgb', 10)])
    const frame = run(state, LIGHT)
    expect(frame[0][9]).toBeGreaterThan(200)
  })

  it.fails('BUG-U1-10: a subfixture that references a missing channel index does not stop DMX output', () => {
    const type = fixtureType(rgbChannels(), {
      id: 'bad',
      subFixtures: [{ name: 'a', channels: [0, 1, 2, 9], groups: [] }],
    })
    const state = stateWith([type], [patched('bad', 1)])
    const frame = run(state, LIGHT)
    expect(frame[0][0]).toBeGreaterThan(200)
  })
})
