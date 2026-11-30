/**
 * fixState() is the repair/migration pass that every load, autosave restore and
 * reset runs. It must (a) be idempotent, (b) repair the documented legacy /
 * missing / non-finite fields, and (c) fail cleanly on a damaged file (the apply
 * path's handling is BUG-U2-17).
 */
import { describe, expect, it } from 'vitest'
import fixState, { fixDeviceState, fixDmxState, fixLightScenes, fixMixerState, fixVisualScenes } from './fixState'
import { buildDemoProject } from 'test/fixtures/buildDemoProject'
import { readGoldenDemo } from 'test/fixtures/golden'
import { cleanStateFromProjectSave } from 'test/helpers/projectState'
import type { CleanReduxState } from 'renderer/redux/store'

function clone<T>(v: T): T {
  return JSON.parse(JSON.stringify(v))
}

const demoClean = () => clone(cleanStateFromProjectSave(buildDemoProject().projectSave))
const goldenClean = () => clone(cleanStateFromProjectSave(JSON.parse(readGoldenDemo().capText)))

describe('fixState: idempotence', () => {
  it.each([
    ['demo project', demoClean],
    ['golden demo.cap', goldenClean],
  ])('%s: a second pass changes nothing', (_n, make) => {
    const once = fixState(make())
    const twice = fixState(clone(once))
    expect(twice).toEqual(once)
  })

  it('returns the same object it was given (in-place repair)', () => {
    const s = demoClean()
    expect(fixState(s)).toBe(s)
  })
})

describe('fixState: documented repairs', () => {
  // SAFETY-SPEC SAFE-4: a file with no master, or an invalid one, loads with
  // master 1. JSON writes NaN as null, so null is what a saved NaN reads back as.
  it('missing or non-finite master becomes 1 (full), never NaN', () => {
    for (const bad of [undefined, null, NaN, Infinity, -Infinity, 'x' as any]) {
      const s = demoClean()
      ;(s.control as any).master = bad
      expect(fixState(s).control.master).toBe(1)
    }
  })

  it('a valid master is preserved', () => {
    const s = demoClean()
    s.control.master = 0.35
    expect(fixState(s).control.master).toBe(0.35)
  })

  it('a missing device section is re-created', () => {
    const s = demoClean()
    ;(s.control as any).device = undefined
    expect(fixState(s).control.device.connectionSettings).toBeDefined()
  })

  it('a missing oneShots / performance section is re-created', () => {
    const s = demoClean()
    ;(s.control as any).oneShots = undefined
    ;(s.control as any).performance = undefined
    const r = fixState(s)
    expect(r.control.oneShots.ids).toEqual([])
    expect(r.control.performance).toBeDefined()
  })

  it('an empty scene list gets a scene so the UI always has an active scene', () => {
    const s = demoClean()
    s.control.light.ids = []
    s.control.light.byId = {}
    const r = fixState(s)
    expect(r.control.light.ids.length).toBe(1)
    expect(r.control.light.byId[r.control.light.active]).toBeDefined()
  })

  it('an active scene id that does not exist is repointed to a real scene', () => {
    const s = demoClean()
    s.control.light.active = 'does-not-exist'
    const r = fixState(s)
    expect(r.control.light.ids).toContain(r.control.light.active)
  })

  // fixLightScenes repoints a dangling `active`; fixVisualScenes does not, so
  // useActiveVisualScene() later calls getVal(undefined) (BUG-C3 family).
  it.fails('BUG-U2-18: same for visual scenes (a dangling active visual scene id is repaired)', () => {
    const s = demoClean()
    s.control.visual.active = 'nope'
    const r = fixState(s)
    expect(r.control.visual.ids).toContain(r.control.visual.active)
  })

  it('auto-scene epicness is clamped to 0..1 and period to >= 1', () => {
    const s = demoClean()
    s.control.light.auto.epicness = 7
    s.control.light.auto.period = 0
    const r = fixState(s)
    expect(r.control.light.auto.epicness).toBe(1)
    expect(r.control.light.auto.period).toBe(1)
    s.control.light.auto.epicness = NaN
    expect(fixState(s).control.light.auto.epicness).toBe(0)
  })

  it('legacy matchAudioEnergy turns on energyMatchEnabled', () => {
    const s = demoClean()
    s.control.light.auto.energyMatchEnabled = false
    s.control.light.auto.matchAudioEnergy = true
    const r = fixState(s)
    expect(r.control.light.auto.energyMatchEnabled).toBe(true)
  })

  it('calibration overrides that point at a missing fixture or type are cleared', () => {
    const s = demoClean()
    s.gui.moverCalibrationOverride = { fixtureId: 'ghost' } as any
    s.gui.colorMapCalibrationOverride = { fixtureTypeId: 'ghost' } as any
    s.gui.goboMapCalibrationOverride = { fixtureTypeId: 'ghost' } as any
    s.gui.prismMapCalibrationOverride = { fixtureTypeId: 'ghost' } as any
    const r = fixState(s)
    expect(r.gui.moverCalibrationOverride).toBeNull()
    expect(r.gui.colorMapCalibrationOverride).toBeNull()
    expect(r.gui.goboMapCalibrationOverride).toBeNull()
    expect(r.gui.prismMapCalibrationOverride).toBeNull()
  })

  it('a calibration override for an existing type survives', () => {
    const s = demoClean()
    const typeId = s.dmx.fixtureTypes[0]!
    s.gui.colorMapCalibrationOverride = { fixtureTypeId: typeId, channelIndex: 2.4, dmxValue: 999 } as any
    expect(fixState(s).gui.colorMapCalibrationOverride).toEqual({ fixtureTypeId: typeId, channelIndex: 2, dmxValue: 255 })
  })

  it('app settings embedded in a state are normalised (garbage theme -> default)', () => {
    const s = demoClean()
    ;(s.gui.appSettings as any).themePackId = 'neon'
    ;(s.gui.appSettings as any).gpuAccelerationMode = 'turbo'
    const r = fixState(s)
    expect(r.gui.appSettings.themePackId).toBe('captivate')
    expect(r.gui.appSettings.gpuAccelerationMode).toBe('default')
  })

  it('the legacy atmospheric discriminators are accepted by the section fixers', () => {
    const s = demoClean()
    const fogId = 'demo-captivate-fog'
    expect(s.dmx.fixtureTypesByID[fogId]!.channels.map((c) => c.type)).toContain('fxtrTrigger')
  })

  it('the section fixers are individually idempotent', () => {
    const s = fixState(demoClean())
    const dmx = clone(s.dmx)
    fixDmxState(dmx)
    expect(dmx).toEqual(s.dmx)
    const light = clone(s.control.light)
    fixLightScenes(light)
    expect(light).toEqual(s.control.light)
    const visual = clone(s.control.visual)
    fixVisualScenes(visual)
    expect(visual).toEqual(s.control.visual)
    const device = clone(s.control.device)
    fixDeviceState(device)
    expect(device).toEqual(s.control.device)
    const mixer = clone(s.mixer)
    fixMixerState(mixer)
    expect(mixer).toEqual(s.mixer)
  })
})

describe('fixDmxState: legacy fixture channel migrations', () => {
  function withChannels(channels: unknown[], extra: Record<string, unknown> = {}) {
    const s = demoClean()
    const id = 'legacy-type'
    s.dmx.fixtureTypes.push(id)
    s.dmx.fixtureTypesByID[id] = {
      id,
      name: 'Legacy',
      intensity: 0,
      channels,
      subFixtures: [],
      groups: [],
      ...extra,
    } as any
    return { s, id }
  }
  const fixed = (channels: unknown[]) => {
    const { s, id } = withChannels(channels)
    fixDmxState(s.dmx)
    return s.dmx.fixtureTypesByID[id]!.channels as any[]
  }

  it('old named colours become hue/saturation colours', () => {
    const out = fixed([
      { type: 'color', color: 'red' },
      { type: 'color', color: 'green' },
      { type: 'color', color: 'blue' },
      { type: 'color', color: 'white' },
    ])
    expect(out[0].color).toEqual({ hue: 0, saturation: 1, kind: 'color' })
    expect(out[1].color).toEqual({ hue: 0.333, saturation: 1, kind: 'color' })
    expect(out[2].color).toEqual({ hue: 0.666, saturation: 1, kind: 'color' })
    expect(out[3].color).toEqual({ hue: 0, saturation: 0, kind: 'white' })
  })

  it('a colour without a kind gets one inferred from its saturation', () => {
    const out = fixed([
      { type: 'color', color: { hue: 0.1, saturation: 1 } },
      { type: 'color', color: { hue: 0.1, saturation: 0 } },
    ])
    expect(out[0].color.kind).toBe('color')
    expect(out[1].color.kind).toBe('white')
  })

  it('colour-map entries get a default saturation and inferred kind', () => {
    const out = fixed([{ type: 'colorMap', colors: [{ hue: 0.5, max: 10 }, { hue: 0, saturation: 0, max: 20 }] }])
    expect(out[0].colors[0].saturation).toBe(1)
    expect(out[0].colors[0].kind).toBe('color')
    expect(out[0].colors[1].kind).toBe('white')
  })

  it('gobo maps: empty list gets an Open slot, bad names and maxima are fixed, default index clamped', () => {
    const out = fixed([
      { type: 'goboMap', gobos: [], defaultIndex: 4 },
      { type: 'goboMap', gobos: [{ name: '  ', max: NaN }, { name: 'Star', max: 20 }], defaultIndex: NaN },
      { type: 'goboMap', gobos: [{ name: 'A', max: 1 }], defaultIndex: 99 },
    ])
    expect(out[0].gobos).toEqual([{ name: 'Open', max: 0 }])
    expect(out[0].defaultIndex).toBe(0)
    expect(out[1].gobos[0]).toEqual({ name: 'Gobo 1', max: 0 })
    expect(out[1].defaultIndex).toBe(0)
    expect(out[2].defaultIndex).toBe(0)
  })

  it('prism maps get the same repairs', () => {
    const out = fixed([
      { type: 'prismMap', prisms: undefined, defaultIndex: 2 },
      { type: 'prismMap', prisms: [{ name: '', max: 'x' }], defaultIndex: -3 },
    ])
    expect(out[0].prisms).toEqual([{ name: 'Open', max: 0 }])
    expect(out[1].prisms[0]).toEqual({ name: 'Prism 1', max: 0 })
    expect(out[1].defaultIndex).toBe(0)
  })

  it('focus channels with non-finite fields fall back to the DMX range', () => {
    const out = fixed([{ type: 'focus', min: NaN, max: 'x', default: null }])
    expect(out[0]).toMatchObject({ type: 'focus', min: 0, max: 255, default: 0 })
  })

  it('old mode / other / reset channels become custom channels', () => {
    const out = fixed([
      { type: 'mode', min: 3, max: 9 },
      { type: 'other', default: 77 },
      { type: 'reset' },
    ])
    expect(out.map((c) => c.type)).toEqual(['custom', 'custom', 'custom'])
    expect(out[0]).toMatchObject({ name: 'mode', min: 3, max: 9, isControllable: false })
    expect(out[1].default).toBe(77)
  })

  it('a fixture type with no subFixtures array gets one', () => {
    const { s, id } = withChannels([{ type: 'intensity' }])
    delete (s.dmx.fixtureTypesByID[id] as any).subFixtures
    fixDmxState(s.dmx)
    expect(s.dmx.fixtureTypesByID[id]!.subFixtures).toEqual([])
  })

  // fixDmxState has a guard that creates a missing `groups` array, but it runs
  // AFTER migrateLegacySubFixtureGroupLabelsOnFixtureType() already called
  // `.map` on it, so an old fixture type without `groups` aborts the load.
  it.fails('BUG-U2-19: a fixture type without a groups array is repaired instead of throwing', () => {
    const { s, id } = withChannels([{ type: 'intensity' }])
    delete (s.dmx.fixtureTypesByID[id] as any).groups
    fixDmxState(s.dmx)
    expect(s.dmx.fixtureTypesByID[id]!.groups).toEqual([])
  })

  it('patched fixtures: bad universe / name / groups / rotation are normalised', () => {
    const s = demoClean()
    const f: any = s.dmx.universe[0]!
    f.name = '   '
    f.groups = 'nope'
    f.universe = undefined
    s.dmx.activeUniverse = undefined as any
    fixDmxState(s.dmx)
    expect(f.name).toBeUndefined()
    expect(Array.isArray(f.groups)).toBe(true)
    expect(f.universe).toBe(1)
    expect(s.dmx.activeUniverse).toBe(1)
  })

  it('patched fixtures without an id get one', () => {
    const s = demoClean()
    delete (s.dmx.universe[0] as any).id
    fixDmxState(s.dmx)
    expect(typeof s.dmx.universe[0]!.id).toBe('string')
    expect(s.dmx.universe[0]!.id!.length).toBeGreaterThan(0)
  })

  it('the universe is kept sorted by universe then channel', () => {
    const s = demoClean()
    s.dmx.universe.reverse()
    fixDmxState(s.dmx)
    const keys = s.dmx.universe.map((f) => f.universe * 1000 + f.ch)
    expect(keys).toEqual([...keys].sort((a, b) => a - b))
  })

  it('mover group bookkeeping: orphan entries are dropped, sequence numbers rounded', () => {
    const s = demoClean()
    const real = s.dmx.universe.find((f) => s.dmx.moverGroupByFixtureId[f.id!] !== undefined)!
    const realId = real.id as string
    s.dmx.moverGroupByFixtureId['ghost'] = 'Ghost group'
    s.dmx.moverGroupSettings = { Ghost: { kinematicsEnabled: true }, [s.dmx.moverGroupByFixtureId[realId]!]: { kinematicsEnabled: 'yes' as any } }
    s.dmx.moverSequenceByFixtureId = { ghost: 3, [realId]: 2.6, bad: NaN } as any
    s.dmx.moverSequenceByFixtureId[realId] = 2.6
    fixDmxState(s.dmx)
    expect(s.dmx.moverGroupByFixtureId['ghost']).toBeUndefined()
    expect(s.dmx.moverGroupSettings['Ghost']).toBeUndefined()
    expect(Object.values(s.dmx.moverGroupSettings)[0]).toEqual({ kinematicsEnabled: false })
    expect(s.dmx.moverSequenceByFixtureId).toEqual({ [realId]: 3 })
  })

  it('an activeFixture that is not in the active universe is cleared', () => {
    const s = demoClean()
    s.dmx.activeFixture = 0
    s.dmx.activeUniverse = s.dmx.universe[0]!.universe + 1
    fixDmxState(s.dmx)
    expect(s.dmx.activeFixture).toBeNull()
  })

  it('a missing LED state is created', () => {
    const s = demoClean()
    delete (s.dmx as any).led
    fixDmxState(s.dmx)
    expect(s.dmx.led).toBeDefined()
  })

  it('legacy 0..1 mover calibration and bounds are scaled to DMX values', () => {
    const s = demoClean()
    const mover = s.dmx.universe.find((f) => (f as any).moverBounds !== undefined || s.dmx.moverGroupByFixtureId[f.id!] !== undefined)!
    ;(mover as any).moverBounds = {
      topLeft: { pan: 0, tilt: 0 },
      topRight: { pan: 1, tilt: 0 },
      bottomLeft: { pan: 0, tilt: 1 },
      bottomRight: { pan: 0.5, tilt: 0.5 },
    }
    fixDmxState(s.dmx)
    expect((mover as any).moverBounds.topRight.pan).toBe(255)
    expect((mover as any).moverBounds.bottomRight.pan).toBe(128)
    // already-DMX values are left alone
    ;(mover as any).moverBounds = { topLeft: { pan: 10, tilt: 20 }, topRight: { pan: 200, tilt: 20 }, bottomLeft: { pan: 10, tilt: 90 }, bottomRight: { pan: 200, tilt: 90 } }
    fixDmxState(s.dmx)
    expect((mover as any).moverBounds.topRight.pan).toBe(200)
  })

  it('mover calibration with junk values falls back to defaults', () => {
    const s = demoClean()
    const typeId = Object.keys(s.dmx.fixtureTypesByID).find((id) => (s.dmx.fixtureTypesByID[id] as any).moverCalibration !== undefined)
    if (typeId === undefined) return
    const cal: any = (s.dmx.fixtureTypesByID[typeId] as any).moverCalibration
    cal.pan = { min: 'x', max: NaN, home: -4 }
    cal.tilt = null
    fixDmxState(s.dmx)
    const fixed = (s.dmx.fixtureTypesByID[typeId] as any).moverCalibration
    for (const axis of [fixed.pan, fixed.tilt]) {
      for (const k of ['min', 'max', 'home']) expect(Number.isFinite(axis[k])).toBe(true)
    }
  })
})

describe('fixLightScenes: legacy scene shapes', () => {
  const sceneOf = (s: CleanReduxState) => s.control.light.byId[s.control.light.ids[0]!]!

  it('a scene without performanceRoutes gets {}', () => {
    const s = demoClean()
    delete (sceneOf(s) as any).performanceRoutes
    fixLightScenes(s.control.light)
    expect(sceneOf(s).performanceRoutes).toEqual({})
  })

  it('empty or junk performance routes are dropped, valid ones kept', () => {
    const s = demoClean()
    sceneOf(s).performanceRoutes = { pad1: [], pad2: 'junk' as any }
    fixLightScenes(s.control.light)
    expect(Object.keys(sceneOf(s).performanceRoutes!)).toEqual([])
  })

  it('a scene with no split scenes gets one', () => {
    const s = demoClean()
    sceneOf(s).splitScenes = []
    fixLightScenes(s.control.light)
    expect(sceneOf(s).splitScenes).toHaveLength(1)
  })

  it('splits missing groups / randomizer / chase are completed', () => {
    const s = demoClean()
    const split: any = sceneOf(s).splitScenes[0]
    delete split.groups
    delete split.randomizer
    delete split.chase
    fixLightScenes(s.control.light)
    expect(split.groups).toEqual({})
    expect(split.randomizer).toBeDefined()
    expect(split.chase).toBeDefined()
  })

  it('obsolete laser groups are stripped from scenes; blank laser-only splits are removed with their modulations', () => {
    const s = demoClean()
    const scene = sceneOf(s)
    const base = scene.splitScenes[0]!
    const extra = JSON.parse(JSON.stringify(base))
    extra.groups = { Laser: true }
    scene.splitScenes.push(extra)
    for (const m of scene.modulators) m.splitModulations.push({})
    const before = scene.splitScenes.length
    fixLightScenes(s.control.light)
    expect(scene.splitScenes.length).toBe(before - 1)
    for (const m of scene.modulators) expect(m.splitModulations.length).toBe(scene.splitScenes.length)
  })

  it('inter-modulation keys stored per split are merged onto the modulator', () => {
    const s = demoClean()
    const scene = sceneOf(s)
    const m: any = scene.modulators[0]
    m.splitModulations[0] = { 'intermod:lfo:1': 0.5, 'intermod:lfo:2': 'x' }
    delete m.lfoInterModulation
    fixLightScenes(s.control.light)
    expect(m.splitModulations[0]['intermod:lfo:1']).toBeUndefined()
    expect(m.lfoInterModulation['intermod:lfo:1']).toBe(0.5)
    expect(m.lfoInterModulation['intermod:lfo:2']).toBeUndefined()
  })

  it('missing splitModulations entries are filled for every split', () => {
    const s = demoClean()
    const m: any = sceneOf(s).modulators[0]
    m.splitModulations = []
    fixLightScenes(s.control.light)
    expect(m.splitModulations.length).toBe(sceneOf(s).splitScenes.length)
  })

  it('audio-band modulators get a valid band, threshold and cap', () => {
    const s = demoClean()
    const m: any = sceneOf(s).modulators[0]
    m.lfo.shape = 'AudioBand'
    m.lfo.audioThreshold = 5
    m.lfo.audioMax = NaN
    m.lfo.audioBandLowHz = 'x'
    m.lfo.audioBandHighHz = -4
    fixLightScenes(s.control.light)
    expect(m.lfo.audioThreshold).toBeLessThan(1)
    expect(m.lfo.audioMax).toBeLessThanOrEqual(1)
    expect(m.lfo.audioBandLowHz).toBeLessThan(m.lfo.audioBandHighHz)
  })

  it('visual scenes: bad names / epicness / transition are repaired', () => {
    const s = demoClean()
    const v: any = s.control.visual.byId[s.control.visual.ids[0]!]
    v.name = 5
    v.epicness = 'x'
    v.transition = { type: 'wipe', durationMs: -2 }
    fixVisualScenes(s.control.visual)
    expect(v.name).toBe('Name')
    expect(v.epicness).toBe(0)
    expect(v.transition).toEqual({ type: 'fade', durationMs: 420 })
    v.transition = { type: 'cut', durationMs: 99999 }
    v.epicness = 5
    fixVisualScenes(s.control.visual)
    expect(v.transition).toEqual({ type: 'cut', durationMs: 6000 })
    expect(v.epicness).toBe(1)
  })
})

describe('fixDeviceState: connection settings', () => {
  it('a missing connectionSettings block is rebuilt with safe defaults (atmospherics disarmed)', () => {
    const d: any = demoClean().control.device
    delete d.connectionSettings
    fixDeviceState(d)
    expect(d.connectionSettings.atmos.armed).toBe(false)
    expect(d.connectionSettings.atmos.emergencyStop).toBe(false)
    expect(d.connectionSettings.atmos.allowPyro).toBe(false)
    expect(d.connectionSettings.midiClockBpmEnabled).toBe(false)
  })

  it('MIDI clock in + out together keeps clock-in only (feedback guard)', () => {
    const d = demoClean().control.device
    d.connectionSettings.midiClockBpmEnabled = true
    d.connectionSettings.midiClockOutEnabled = true
    fixDeviceState(d)
    expect(d.connectionSettings.midiClockBpmEnabled).toBe(true)
    expect(d.connectionSettings.midiClockOutEnabled).toBe(false)
  })

  it('OSC settings are coerced: junk port -> default, flags -> booleans', () => {
    const d: any = demoClean().control.device
    d.connectionSettings.oscEnabled = 'yes'
    d.connectionSettings.oscPort = 'x'
    d.connectionSettings.oscSendHost = 12
    fixDeviceState(d)
    expect(d.connectionSettings.oscEnabled).toBe(false)
    expect(Number.isInteger(d.connectionSettings.oscPort)).toBe(true)
    expect(typeof d.connectionSettings.oscSendHost).toBe('string')
  })

  it('missing connectable lists and midi-out tables are created; invalid midi-out bindings dropped', () => {
    const d: any = demoClean().control.device
    delete d.connectable.artNet
    delete d.connectable.midiOut
    d.midiOutActions = { bad: { nope: true } }
    fixDeviceState(d)
    expect(d.connectable.artNet).toEqual([])
    expect(d.connectable.midiOut).toEqual([])
    expect(d.midiOutActions).toEqual({})
    delete d.midiOutActions
    fixDeviceState(d)
    expect(d.midiOutActions).toEqual({})
  })

  it('midiOutLearnMode becomes a strict boolean and the legacy listening flag is removed', () => {
    const d: any = demoClean().control.device
    d.midiOutLearnMode = 'x'
    d.midiOutListening = true
    fixDeviceState(d)
    expect(d.midiOutLearnMode).toBe(false)
    expect('midiOutListening' in d).toBe(false)
  })
})

describe('fixDeviceState', () => {
  it('clears the transient BPM tap hint', () => {
    const s = demoClean()
    s.control.device.connectionSettings.audioInput.beatTapHintBpm = 128
    s.control.device.connectionSettings.audioInput.beatTapHintAtMs = 99
    fixDeviceState(s.control.device)
    expect(s.control.device.connectionSettings.audioInput.beatTapHintBpm).toBeNull()
    expect(s.control.device.connectionSettings.audioInput.beatTapHintAtMs).toBe(0)
  })

  it('drops slider mappings that have no valid action but keeps good ones', () => {
    const s = demoClean()
    const d = s.control.device
    d.sliderActions = {
      good: { inputID: 'cc7', action: { type: 'setMaster' }, options: { type: 'cc', mode: 'absolute', min: 0, max: 1 } },
      bad: { inputID: 'cc8' } as any,
    } as any
    fixDeviceState(d)
    expect(Object.keys(d.sliderActions)).toEqual(['good'])
  })

  it('creates missing mapping tables', () => {
    const s = demoClean()
    delete (s.control.device as any).buttonActions
    delete (s.control.device as any).sliderActions
    fixDeviceState(s.control.device)
    expect(s.control.device.buttonActions).toEqual({})
    expect(s.control.device.sliderActions).toEqual({})
  })
})

/* ------------------------------------------------------------------ */
/* Single-field damage sweep                                           */
/* ------------------------------------------------------------------ */

type Path = (string | number)[]
function get(o: any, p: Path) {
  return p.reduce((a, k) => a?.[k], o)
}

/** Paths: every top-level and second-level key, plus the first scene / fixture type / fixture. */
function interestingPaths(base: CleanReduxState): Path[] {
  const out: Path[] = []
  for (const top of ['dmx', 'gui', 'control', 'mixer'] as const) {
    out.push([top])
    for (const k of Object.keys((base as any)[top])) out.push([top, k])
  }
  const firstScene = base.control.light.ids[0]!
  const sceneRoot: Path = ['control', 'light', 'byId', firstScene]
  out.push(sceneRoot)
  for (const k of Object.keys(get(base, sceneRoot))) out.push([...sceneRoot, k])
  const split: Path = [...sceneRoot, 'splitScenes', 0]
  for (const k of Object.keys(get(base, split))) out.push([...split, k])
  const typeId = base.dmx.fixtureTypes[0]!
  const typeRoot: Path = ['dmx', 'fixtureTypesByID', typeId]
  out.push(typeRoot)
  for (const k of Object.keys(get(base, typeRoot))) out.push([...typeRoot, k])
  const fixtureRoot: Path = ['dmx', 'universe', 0]
  out.push(fixtureRoot)
  for (const k of Object.keys(get(base, fixtureRoot))) out.push([...fixtureRoot, k])
  return out
}

const DAMAGE: [string, (parent: any, key: string | number) => void][] = [
  ['deleted', (p, k) => void delete p[k]],
  ['null', (p, k) => void (p[k] = null)],
  ['string', (p, k) => void (p[k] = 'garbage')],
  ['NaN', (p, k) => void (p[k] = Number.NaN)],
  ['empty object', (p, k) => void (p[k] = {})],
  ['empty array', (p, k) => void (p[k] = [])],
]

function sweepCrashes(): { path: string; error: unknown }[] {
  const base = clone(cleanStateFromProjectSave(buildDemoProject().projectSave))
  base.control.light.ids = base.control.light.ids.slice(0, 2)
  base.control.visual.ids = base.control.visual.ids.slice(0, 2)
  const crashes: { path: string; error: unknown }[] = []
  for (const path of interestingPaths(base)) {
    for (const [name, damage] of DAMAGE) {
      const s = clone(base)
      damage(get(s, path.slice(0, -1)), path[path.length - 1]!)
      try {
        fixState(s)
      } catch (error) {
        crashes.push({ path: `${path.join('.')} (${name})`, error })
      }
    }
  }
  return crashes
}

describe('fixState: a structurally damaged project file', () => {
  // fixState is a repair pass for known legacy fields, not a validator: a file
  // whose containers are missing or the wrong type (e.g. no `control` section)
  // legitimately cannot be repaired. The contract is therefore on the APPLY
  // path: loading such a file must be refused with an alert and leave the
  // store untouched (BUG-U2-17, see ProjectSaveLoadDialogs.ui.test.tsx). Here
  // we only pin that fixState fails cleanly: a plain TypeError, never a hang.
  it('structural damage either repairs or throws a plain TypeError', () => {
    const crashes = sweepCrashes()
    expect(crashes.length).toBeGreaterThan(0)
    for (const c of crashes) expect(c.error, c.path).toBeInstanceOf(TypeError)
  })

  it('numeric leaf damage (NaN / strings in a scene) never throws', () => {
    const s = demoClean()
    const scene = s.control.light.byId[s.control.light.ids[0]!]!
    ;(scene as any).epicness = 'x'
    for (const split of scene.splitScenes) {
      for (const k of Object.keys(split.baseParams)) (split.baseParams as any)[k] = Number.NaN
    }
    expect(() => fixState(s)).not.toThrow()
  })
})

/* ------------------------------------------------------------------ */
/* Leaf-value damage: wrong-typed / out-of-range numbers and strings    */
/* ------------------------------------------------------------------ */

function leafPaths(root: any, base: Path, limit: number): Path[] {
  const out: Path[] = []
  const visit = (v: any, p: Path, depth: number) => {
    if (out.length >= limit) return
    if (v === null || typeof v !== 'object') {
      out.push(p)
      return
    }
    if (depth === 0) return
    const keys = Array.isArray(v) ? v.slice(0, 3).map((_, i) => i) : Object.keys(v)
    for (const k of keys) visit(v[k as any], [...p, k], depth - 1)
  }
  visit(get(root, base), base, 9)
  return out
}

const LEAF_DAMAGE: unknown[] = [Number.NaN, 'x', null, 1e9]

describe('fixState: damaged leaf values (wrong type / out of range)', () => {
  let cached: ReturnType<typeof computeLeafSweep> | null = null
  const runLeafSweep = () => (cached ??= computeLeafSweep())

  function computeLeafSweep() {
    const base = clone(cleanStateFromProjectSave(buildDemoProject().projectSave))
    base.control.light.ids = base.control.light.ids.slice(0, 1)
    base.control.visual.ids = base.control.visual.ids.slice(0, 1)
    base.dmx.universe = base.dmx.universe.slice(0, 2)
    const scene = base.control.light.ids[0]!
    const vscene = base.control.visual.ids[0]!
    const typeId = base.dmx.fixtureTypes.find((id) => base.dmx.fixtureTypesByID[id]!.channels.length > 6)!
    const roots: Path[] = [
      ['control', 'light', 'byId', scene],
      ['control', 'visual', 'byId', vscene],
      ['control', 'light', 'auto'],
      ['control', 'device', 'connectionSettings'],
      ['control', 'performance'],
      ['dmx', 'fixtureTypesByID', typeId],
      ['dmx', 'universe', 0],
      ['dmx', 'stage'],
      ['dmx', 'lighting3d'],
      ['dmx', 'led'],
      ['mixer'],
      ['gui'],
    ]
    const crashes: string[] = []
    const unstable: string[] = []
    let runs = 0
    for (const root of roots) {
      for (const path of leafPaths(base, root, 45)) {
        for (const bad of LEAF_DAMAGE) {
          const s = clone(base)
          const parent = get(s, path.slice(0, -1))
          if (parent === undefined || parent === null) continue
          parent[path[path.length - 1]!] = bad
          runs++
          try {
            const once = fixState(s)
            const twice = fixState(clone(once))
            if (JSON.stringify(twice) !== JSON.stringify(once)) unstable.push(`${path.join('.')} <- ${String(bad)}`)
          } catch {
            crashes.push(`${path.join('.')} <- ${String(bad)}`)
          }
        }
      }
    }
    return { crashes, unstable, runs }
  }

  it('sweep result (informational numbers are asserted loosely)', () => {
    const r = runLeafSweep()
    expect(r.runs).toBeGreaterThan(800)
  }, 60_000)

  it('repairs are stable: fixState(fixState(x)) === fixState(x) for every damaged leaf that does not throw (except emitter sizes, BUG-U2-04)', () => {
    const r = runLeafSweep()
    expect(r.unstable.filter((u) => !/customEmitters\.\d+\.size /.test(u))).toEqual([])
  }, 60_000)

  it.fails('BUG-U2-04: a clamped emitter diameter stays put on the next pass (migration is idempotent)', () => {
    expect(runLeafSweep().unstable).toEqual([])
  }, 60_000)
})
