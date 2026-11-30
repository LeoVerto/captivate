import { describe, expect, it } from 'vitest'
import {
  ATMOSPHERICS_DEFAULT_GROUP,
  ATMOSPHERICS_SPLIT_LEVEL_PARAM,
  ATMOSPHERICS_SPLIT_TRIGGER_PARAM,
  initAtmosFxtrControlConfig,
  initAtmosLevelChConfig,
  initAtmosRunState,
  initAtmosSettings,
  initAtmosSrcRoute,
  initAtmosTriggerChConfig,
  normAtmosFxtrControlConfig,
  normAtmosFxtrDesc,
  normAtmosLevelChConfig,
  normAtmosSettings,
  normAtmosSrcRoute,
  normAtmosTriggerChConfig,
  type AtmosFxtrDesc,
} from './atmospherics'
import { fixDeviceState } from './fixState'
import { initDeviceState } from '../renderer/redux/deviceState'

describe('atmospherics safe-off defaults (docs/atmospherics.md)', () => {
  it('initAtmosSettings is disabled, disarmed, E-STOP clear, pyro off, limit 1', () => {
    const s = initAtmosSettings()
    expect(s.enabled).toBe(false)
    expect(s.armed).toBe(false)
    expect(s.emergencyStop).toBe(false)
    expect(s.allowPyro).toBe(false)
    expect(s.globalLevelLimit).toBe(1)
    expect(s.fixtures).toEqual({})
    expect(s.selectedFixtureId).toBeNull()
  })

  it('normAtmosSettings of nothing/garbage yields the safe-off defaults', () => {
    for (const raw of [undefined, null, 5, 'x', [], {}]) {
      expect(normAtmosSettings(raw)).toEqual(initAtmosSettings())
    }
  })

  it('only literal true enables a flag (truthy strings/numbers do not)', () => {
    const s = normAtmosSettings({
      enabled: 'true',
      armed: 1,
      emergencyStop: 'yes',
      allowPyro: {},
    })
    expect(s.enabled).toBe(false)
    expect(s.armed).toBe(false)
    expect(s.emergencyStop).toBe(false)
    expect(s.allowPyro).toBe(false)
  })

  it('initAtmosRunState reports nothing active', () => {
    const r = initAtmosRunState()
    expect(r).toMatchObject({
      enabled: false,
      armed: false,
      emergencyStop: false,
      active: false,
      messages: [],
      fixtures: [],
    })
  })

  it('exposes the documented Atmosphere group and split param keys', () => {
    expect(ATMOSPHERICS_DEFAULT_GROUP).toBe('Atmosphere')
    expect(ATMOSPHERICS_SPLIT_TRIGGER_PARAM).toBe('atmosFxtrOnOff')
    expect(ATMOSPHERICS_SPLIT_LEVEL_PARAM).toBe('atmosFxtrLevel')
  })
})

describe('SAFE-1: atmospherics always load disarmed', () => {
  const armedFile = {
    enabled: true,
    armed: true,
    allowPyro: true,
    emergencyStop: false,
    globalLevelLimit: 0.4,
    selectedFixtureId: 'fog1',
    fixtures: { fog1: { fixtureId: 'fog1', enabled: true } },
  }

  // The S2 fix belongs on the LOAD paths (fixDeviceState here; reset-state / apply-save /
  // reset-control in store.safety.test.ts), not in normAtmosSettings: every atmos reducer
  // re-normalises through it (deviceState.withNormAtmos), so disarming there would disarm the
  // operator on their next atmos action.
  it('guard: normAtmosSettings keeps armed/allowPyro (it runs inside every atmos reducer)', () => {
    const s = normAtmosSettings(armedFile)
    expect(s.armed).toBe(true)
    expect(s.allowPyro).toBe(true)
    expect(normAtmosSettings(normAtmosSettings(armedFile))).toEqual(s)
  })

  // NOT asserted on fixDeviceState: store.ts also runs it for reset-remote-state (a mirror of the
  // primary, which must keep its armed state) and for a selective load that keeps the live device.
  // The S2 expectations live on the load actions in store.safety.test.ts.
  it('guard: fixDeviceState (also used by mirror/selective paths) does not disarm', () => {
    const device = initDeviceState()
    device.connectionSettings.atmos = { ...armedFile } as never
    fixDeviceState(device)
    expect(device.connectionSettings.atmos.armed).toBe(true)
  })

  it('the rest of the configuration still loads normally', () => {
    const s = normAtmosSettings(armedFile)
    expect(s.enabled).toBe(true)
    expect(s.globalLevelLimit).toBe(0.4)
    expect(s.selectedFixtureId).toBe('fog1')
    expect(s.fixtures.fog1?.fixtureId).toBe('fog1')
  })

  it('a load never lifts an engaged E-STOP', () => {
    expect(normAtmosSettings({ emergencyStop: true }).emergencyStop).toBe(true)
    const device = initDeviceState()
    device.connectionSettings.atmos = { ...armedFile, emergencyStop: true } as never
    fixDeviceState(device)
    expect(device.connectionSettings.atmos.emergencyStop).toBe(true)
  })
})

describe('trigger channel config clamps (docs: delay 0-600000, pulse/interval >= 10)', () => {
  it('defaults: group threshold on, pulse 150 ms, interval 500 ms, momentary', () => {
    const c = initAtmosTriggerChConfig(7)
    expect(c).toMatchObject({
      channelNumber: 7,
      useGroupThreshold: true,
      threshold: 0.5,
      triggerAction: 'momentary',
      delayMs: 0,
      intervalMs: 500,
      pulseMs: 150,
      manualDelayMs: 0,
      manualIntervalMs: 500,
    })
  })

  it('normalising nothing yields the defaults', () => {
    expect(normAtmosTriggerChConfig(undefined, 3)).toEqual(initAtmosTriggerChConfig(3))
  })

  it('useGroupThreshold defaults to true and only an explicit false turns it off', () => {
    expect(normAtmosTriggerChConfig({}, 1).useGroupThreshold).toBe(true)
    expect(normAtmosTriggerChConfig({ useGroupThreshold: undefined }, 1).useGroupThreshold).toBe(true)
    expect(normAtmosTriggerChConfig({ useGroupThreshold: null }, 1).useGroupThreshold).toBe(true)
    expect(normAtmosTriggerChConfig({ useGroupThreshold: false }, 1).useGroupThreshold).toBe(false)
  })

  it('clamps delays to 0..600000 ms', () => {
    const c = normAtmosTriggerChConfig({ delayMs: -50, manualDelayMs: 9_999_999 }, 1)
    expect(c.delayMs).toBe(0)
    expect(c.manualDelayMs).toBe(600000)
  })

  it('clamps pulse and interval to at least 10 ms (and at most 600000)', () => {
    const lo = normAtmosTriggerChConfig(
      { pulseMs: 1, intervalMs: -5, manualIntervalMs: 0 },
      1
    )
    expect(lo.pulseMs).toBe(10)
    expect(lo.intervalMs).toBe(10)
    expect(lo.manualIntervalMs).toBe(10)
    const hi = normAtmosTriggerChConfig({ pulseMs: 1e9, intervalMs: 1e9 }, 1)
    expect(hi.pulseMs).toBe(600000)
    expect(hi.intervalMs).toBe(600000)
  })

  it('NaN / non-numeric timing falls back safely, never to NaN or 0 pulses', () => {
    const c = normAtmosTriggerChConfig(
      { pulseMs: NaN, intervalMs: 'abc', delayMs: NaN },
      1
    )
    expect(Number.isFinite(c.pulseMs)).toBe(true)
    expect(c.pulseMs).toBeGreaterThanOrEqual(10)
    expect(c.intervalMs).toBeGreaterThanOrEqual(10)
    expect(c.delayMs).toBe(0)
  })

  it('rounds fractional milliseconds', () => {
    expect(normAtmosTriggerChConfig({ pulseMs: 150.6 }, 1).pulseMs).toBe(151)
  })

  it('keeps known actions, falls back to momentary for unknown ones', () => {
    expect(normAtmosTriggerChConfig({ triggerAction: 'latching' }, 1).triggerAction).toBe('latching')
    expect(normAtmosTriggerChConfig({ triggerAction: 'interval' }, 1).triggerAction).toBe('interval')
    expect(normAtmosTriggerChConfig({ triggerAction: 'bogus' }, 1).triggerAction).toBe('momentary')
  })

  it('clamps the threshold to 0..1 and the channel to 1..512', () => {
    const c = normAtmosTriggerChConfig({ threshold: 7, channelNumber: 9999 }, 1)
    expect(c.threshold).toBe(1)
    expect(c.channelNumber).toBe(512)
    expect(normAtmosTriggerChConfig({ threshold: -1, channelNumber: -3 }, 5).channelNumber).toBe(1)
    expect(normAtmosTriggerChConfig({ channelNumber: NaN }, 5).channelNumber).toBe(5)
  })
})

describe('level channel config', () => {
  it('defaults to split mode with manual value 0', () => {
    expect(initAtmosLevelChConfig(4)).toEqual({
      channelNumber: 4,
      controlMode: 'split',
      manualValue: 0,
    })
  })

  it('normalises mode and clamps the manual value to 0..1', () => {
    expect(normAtmosLevelChConfig({ controlMode: 'manual', manualValue: 3 }, 1)).toMatchObject({
      controlMode: 'manual',
      manualValue: 1,
    })
    expect(normAtmosLevelChConfig({ controlMode: 'weird', manualValue: -2 }, 1)).toMatchObject({
      controlMode: 'split',
      manualValue: 0,
    })
    expect(normAtmosLevelChConfig(null, 9).channelNumber).toBe(9)
  })
})

describe('source routes', () => {
  it('initAtmosSrcRoute defaults', () => {
    expect(initAtmosSrcRoute()).toMatchObject({ mode: 'manual', param: 'intensity', gain: 1, offset: 0, invert: false })
    expect(initAtmosSrcRoute('lfo').mode).toBe('lfo')
  })

  it('normAtmosSrcRoute clamps gain/offset and trims params', () => {
    const r = normAtmosSrcRoute({
      mode: 'split',
      manualValue: 4,
      splitIndex: -2.4,
      param: '  hue  ',
      lfoIndex: 2.6,
      gain: 99,
      offset: -99,
      invert: true,
    })
    expect(r).toEqual({
      mode: 'split',
      manualValue: 1,
      splitIndex: 0,
      param: 'hue',
      lfoIndex: 3,
      gain: 4,
      offset: -1,
      invert: true,
    })
  })

  it('falls back to defaults for garbage input', () => {
    expect(normAtmosSrcRoute('nope')).toEqual(initAtmosSrcRoute())
    expect(normAtmosSrcRoute({ param: '   ', mode: 'x' })).toMatchObject({ param: 'intensity', mode: 'manual' })
  })
})

describe('fixture config', () => {
  it('defaults: enabled, Atmosphere group, momentary 150/500', () => {
    const c = initAtmosFxtrControlConfig('f1')
    expect(c).toMatchObject({
      fixtureId: 'f1',
      enabled: true,
      groupName: 'Atmosphere',
      triggerAction: 'momentary',
      pulseMs: 150,
      intervalMs: 500,
      delayMs: 0,
    })
  })

  it('normAtmosFxtrControlConfig keeps explicit enabled:false only', () => {
    expect(normAtmosFxtrControlConfig({ enabled: false }, 'f').enabled).toBe(false)
    expect(normAtmosFxtrControlConfig({}, 'f').enabled).toBe(true)
    expect(normAtmosFxtrControlConfig({ enabled: 0 }, 'f').enabled).toBe(true)
  })

  it('falls back to the supplied id and the default group when blank', () => {
    const c = normAtmosFxtrControlConfig({ fixtureId: '   ', groupName: '' }, 'fx9')
    expect(c.fixtureId).toBe('fx9')
    expect(c.groupName).toBe('Atmosphere')
    expect(normAtmosFxtrControlConfig({ fixtureId: ' a ', groupName: ' G ' }, 'x')).toMatchObject({
      fixtureId: 'a',
      groupName: 'G',
    })
  })

  it('normalises nested trigger/level/aux channel maps; non-numeric channel keys are dropped, out-of-range ones are clamped', () => {
    const c = normAtmosFxtrControlConfig(
      {
        triggerChannels: { 3: { pulseMs: 1 }, abc: {}, 0: {} },
        levelChannels: { 4: { controlMode: 'manual' } },
        auxChannels: { 5: { mode: 'lfo' }, 600: {} },
      },
      'f'
    )
    expect(Object.keys(c.triggerChannels)).toEqual(['1', '3'])
    expect(c.triggerChannels[3]?.pulseMs).toBe(10)
    expect(c.triggerChannels[3]?.channelNumber).toBe(3)
    expect(c.levelChannels[4]?.controlMode).toBe('manual')
    expect(Object.keys(c.auxChannels)).toEqual(['5', '512'])
    expect(c.auxChannels[5]?.mode).toBe('lfo')
  })

  it('timing clamps apply to the legacy per-fixture fields too', () => {
    const c = normAtmosFxtrControlConfig(
      { delayMs: -1, intervalMs: 1, pulseMs: 2, manualDelayMs: 1e12, manualIntervalMs: 3, hysteresis: 9, threshold: 4 },
      'f'
    )
    expect(c).toMatchObject({
      delayMs: 0,
      intervalMs: 10,
      pulseMs: 10,
      manualDelayMs: 600000,
      manualIntervalMs: 10,
      hysteresis: 0.5,
      threshold: 1,
    })
  })

  it('garbage maps become empty maps', () => {
    const c = normAtmosFxtrControlConfig(
      { triggerChannels: 5, levelChannels: null, auxChannels: 'x' },
      'f'
    )
    expect(c.triggerChannels).toEqual({})
    expect(c.levelChannels).toEqual({})
    expect(c.auxChannels).toEqual({})
  })
})

describe('normAtmosSettings', () => {
  it('clamps the global level limit to 0..1 and keeps the default for missing', () => {
    expect(normAtmosSettings({ globalLevelLimit: 9 }).globalLevelLimit).toBe(1)
    expect(normAtmosSettings({ globalLevelLimit: -1 }).globalLevelLimit).toBe(0)
    expect(normAtmosSettings({}).globalLevelLimit).toBe(1)
    expect(normAtmosSettings({ globalLevelLimit: 0.25 }).globalLevelLimit).toBe(0.25)
  })

  it('drops blank fixture ids and normalises every fixture entry', () => {
    const s = normAtmosSettings({
      fixtures: { ' ': { enabled: false }, f1: { enabled: false } },
    })
    expect(Object.keys(s.fixtures)).toEqual(['f1'])
    expect(s.fixtures.f1?.enabled).toBe(false)
  })

  it('selectedFixtureId must be a non-blank string', () => {
    expect(normAtmosSettings({ selectedFixtureId: '  ' }).selectedFixtureId).toBeNull()
    expect(normAtmosSettings({ selectedFixtureId: 5 }).selectedFixtureId).toBeNull()
    expect(normAtmosSettings({ selectedFixtureId: 'a' }).selectedFixtureId).toBe('a')
  })

  it('is idempotent', () => {
    const once = normAtmosSettings({
      enabled: true,
      globalLevelLimit: 0.3,
      fixtures: { a: { pulseMs: 2, triggerChannels: { 2: { delayMs: -4 } } } },
    })
    expect(normAtmosSettings(once)).toEqual(once)
  })
})

describe('normAtmosFxtrDesc', () => {
  const base: AtmosFxtrDesc = {
    fixtureId: '  f1 ',
    fixtureName: ' Fog ',
    universe: 99999,
    groups: [' Atmosphere ', 'Atmosphere', '', ' X'],
    triggerChannels: [{ channel: 0, name: '  ', off: -5, on: 999 }],
    auxChannels: [{ channel: 600, name: '', min: NaN, max: 300, defaultValue: 1.6 }],
  }

  it('trims, dedupes groups, clamps universe/channel/bytes, supplies default names', () => {
    const d = normAtmosFxtrDesc(base)
    expect(d.fixtureId).toBe('f1')
    expect(d.fixtureName).toBe('Fog')
    expect(d.universe).toBeLessThan(99999)
    expect(d.groups).toEqual(['Atmosphere', 'X'])
    expect(d.triggerChannels[0]).toEqual({ channel: 1, name: 'Trigger', off: 0, on: 255 })
    expect(d.auxChannels[0]).toEqual({
      channel: 512,
      name: 'Aux',
      min: 0,
      max: 255,
      defaultValue: 2,
    })
  })

  it('an empty group list becomes the default Atmosphere group', () => {
    expect(normAtmosFxtrDesc({ ...base, groups: [] }).groups).toEqual(['Atmosphere'])
  })
})
