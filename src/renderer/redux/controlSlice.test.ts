import { afterEach, describe, expect, it, vi } from 'vitest'
import reducer, {
  addPerformanceControl,
  addPerformanceRoute,
  copyActiveScene,
  firePerformancePad,
  initControlState,
  newScene,
  patchAtmosFxtr,
  patchAtmosTrigCh,
  removePerformanceControl,
  removePerformanceRoute,
  removeScene,
  reorderScene,
  setActiveScene,
  setActiveSceneIndex,
  setAtmosArmed,
  setAtmosEStop,
  setAtmosLevelCap,
  setAtmosOn,
  setAtmosPyro,
  setGroupIntensity,
  setMaster,
  setPerformanceControlValue,
  setPerformanceEditUnlocked,
  type ControlState,
} from './controlSlice'
import type { AnyAction } from '@reduxjs/toolkit'
import type { SceneType } from '../../shared/Scenes'

function run(state: ControlState, ...actions: AnyAction[]): ControlState {
  return actions.reduce((s, a) => reducer(s, a), state)
}

function withScenes(sceneType: SceneType, n: number): ControlState {
  let s = initControlState()
  for (let i = 1; i < n; i++) s = run(s, newScene(sceneType))
  return s
}

const ids = (s: ControlState, t: SceneType = 'light') => s[t].ids
const activeValid = (s: ControlState, t: SceneType) =>
  s[t].byId[s[t].active] !== undefined && s[t].ids.includes(s[t].active)

afterEach(() => {
  vi.restoreAllMocks()
})

describe('control slice name', () => {
  it('actions are prefixed "scenes/" (not "control/")', () => {
    expect(setMaster(1).type).toBe('scenes/setMaster')
    expect(setAtmosEStop(true).type).toBe('scenes/setAtmosEStop')
    expect(setActiveSceneIndex({ sceneType: 'light', val: 0 }).type).toBe('scenes/setActiveSceneIndex')
  })
})

describe('setMaster', () => {
  it('stores in-range values', () => {
    expect(run(initControlState(), setMaster(0.25)).master).toBe(0.25)
    expect(run(initControlState(), setMaster(0)).master).toBe(0)
    expect(run(initControlState(), setMaster(1)).master).toBe(1)
  })

  it('defaults to full', () => {
    expect(initControlState().master).toBe(1)
  })

  it.fails('BUG-U5-05: clamps values above 1 to 1', () => {
    expect(run(initControlState(), setMaster(7)).master).toBe(1)
  })

  it.fails('BUG-U5-05: clamps negative values to 0', () => {
    expect(run(initControlState(), setMaster(-3)).master).toBe(0)
  })

  // SAFETY-SPEC SAFE-4: an invalid master is ignored and the master keeps its
  // last valid value (never full, never 0 because of the invalid value).
  it.fails('BUG-U5-05: a non-finite master is ignored and the store keeps the last valid master', () => {
    for (const bad of [NaN, Infinity, -Infinity]) {
      expect(run(initControlState(), setMaster(0.4), setMaster(bad)).master).toBe(0.4)
    }
  })
})

describe('setGroupIntensity', () => {
  it('clamps to 0..1, trims names and removes the entry at full', () => {
    let s = run(initControlState(), setGroupIntensity({ group: ' Wash ', intensity: 0.4 }))
    expect(s.groupIntensity).toEqual({ Wash: 0.4 })
    s = run(s, setGroupIntensity({ group: 'Wash', intensity: 9 }))
    expect(s.groupIntensity).toEqual({})
    s = run(s, setGroupIntensity({ group: 'Wash', intensity: -2 }))
    expect(s.groupIntensity).toEqual({ Wash: 0 })
  })

  it('replaces case variants of the same group', () => {
    let s = run(initControlState(), setGroupIntensity({ group: 'wash', intensity: 0.3 }))
    s = run(s, setGroupIntensity({ group: 'WASH', intensity: 0.6 }))
    expect(s.groupIntensity).toEqual({ WASH: 0.6 })
    s = run(s, setGroupIntensity({ group: 'Wash', intensity: 1 }))
    expect(s.groupIntensity).toEqual({})
  })

  it('ignores blank group names', () => {
    expect(run(initControlState(), setGroupIntensity({ group: '  ', intensity: 0.1 })).groupIntensity).toEqual({})
  })
})

describe('setActiveScene (C3: active id is never orphaned)', () => {
  it('activates an existing scene by id', () => {
    const s0 = withScenes('light', 3)
    const target = ids(s0)[0]
    expect(run(s0, setActiveScene({ sceneType: 'light', val: target })).light.active).toBe(target)
  })

  it.fails('BUG-C3: ignores an unknown scene id', () => {
    const s0 = withScenes('light', 2)
    const before = s0.light.active
    const s = run(s0, setActiveScene({ sceneType: 'light', val: 'does-not-exist' }))
    expect(s.light.active).toBe(before)
    expect(activeValid(s, 'light')).toBe(true)
  })

  it.fails('BUG-C3: ignores an unknown visual scene id', () => {
    const s0 = initControlState()
    const before = s0.visual.active
    const s = run(s0, setActiveScene({ sceneType: 'visual', val: '' }))
    expect(s.visual.active).toBe(before)
  })
})

describe('setActiveSceneIndex', () => {
  it('activates by index', () => {
    const s0 = withScenes('light', 3)
    for (let i = 0; i < 3; i++) {
      expect(run(s0, setActiveSceneIndex({ sceneType: 'light', val: i })).light.active).toBe(ids(s0)[i])
    }
  })

  it('out-of-range and negative indices are ignored and logged', () => {
    const err = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    const s0 = withScenes('light', 3)
    const before = s0.light.active
    for (const val of [-1, 3, 99, NaN, Infinity]) {
      const s = run(s0, setActiveSceneIndex({ sceneType: 'light', val }))
      expect(s.light.active).toBe(before)
    }
    expect(err).toHaveBeenCalled()
  })

  it('works for visual scenes independently of light scenes', () => {
    const s0 = initControlState()
    const lightBefore = s0.light.active
    const s = run(s0, setActiveSceneIndex({ sceneType: 'visual', val: 1 }))
    expect(s.visual.active).toBe(s0.visual.ids[1])
    expect(s.light.active).toBe(lightBefore)
  })

  it.fails('BUG-U5-06: a fractional index is not accepted (it would index ids[1.5] -> undefined active)', () => {
    const s = run(withScenes('light', 3), setActiveSceneIndex({ sceneType: 'light', val: 1.5 }))
    expect(activeValid(s, 'light')).toBe(true)
  })
})

describe('removeScene', () => {
  it('removes a non-active scene and keeps the active id', () => {
    const s0 = withScenes('light', 3)
    const active = s0.light.active // newScene activates the newest
    const victim = ids(s0).findIndex((id) => id !== active)
    const s = run(s0, removeScene({ sceneType: 'light', val: { index: victim } }))
    expect(ids(s)).toHaveLength(2)
    expect(s.light.active).toBe(active)
    expect(activeValid(s, 'light')).toBe(true)
  })

  it('removing the active scene moves active to a surviving neighbour', () => {
    const s0 = withScenes('light', 3)
    for (let i = 0; i < 3; i++) {
      const withActive = run(s0, setActiveSceneIndex({ sceneType: 'light', val: i }))
      const s = run(withActive, removeScene({ sceneType: 'light', val: { index: i } }))
      expect(ids(s)).toHaveLength(2)
      expect(activeValid(s, 'light')).toBe(true)
      expect(s.light.byId[withActive.light.active]).toBeUndefined()
    }
  })

  it('removing the last scene in the list activates the new last scene', () => {
    const s0 = run(withScenes('light', 3), setActiveSceneIndex({ sceneType: 'light', val: 2 }))
    const s = run(s0, removeScene({ sceneType: 'light', val: { index: 2 } }))
    expect(s.light.active).toBe(ids(s)[1])
  })

  it('never removes the last remaining scene', () => {
    const s0 = initControlState()
    const s = run(s0, removeScene({ sceneType: 'light', val: { index: 0 } }))
    expect(ids(s)).toHaveLength(1)
    expect(activeValid(s, 'light')).toBe(true)
  })

  it('ignores out-of-range indices', () => {
    const s0 = withScenes('light', 2)
    for (const index of [-1, 2, 100]) {
      const s = run(s0, removeScene({ sceneType: 'light', val: { index } }))
      expect(ids(s)).toHaveLength(2)
      expect(activeValid(s, 'light')).toBe(true)
    }
  })

  it.fails('BUG-U5-07: a NaN index removes nothing (today splice(NaN) deletes scene 0 from ids but not from byId)', () => {
    const s0 = withScenes('light', 2)
    const s = run(s0, removeScene({ sceneType: 'light', val: { index: NaN } }))
    expect(ids(s)).toEqual(ids(s0))
  })

  it('also protects visual scenes down to one', () => {
    let s = initControlState()
    const n = s.visual.ids.length
    for (let i = 0; i < n + 3; i++) {
      s = run(s, removeScene({ sceneType: 'visual', val: { index: 0 } }))
      expect(activeValid(s, 'visual')).toBe(true)
    }
    expect(s.visual.ids).toHaveLength(1)
  })

  it('removal keeps ids and byId in sync', () => {
    const s0 = withScenes('light', 4)
    const s = run(s0, removeScene({ sceneType: 'light', val: { index: 1 } }))
    expect(Object.keys(s.light.byId).sort()).toEqual([...ids(s)].sort())
  })
})

describe('scene creation and ordering', () => {
  it('newScene appends and activates the new scene', () => {
    const s = run(initControlState(), newScene('light'))
    expect(ids(s)).toHaveLength(2)
    expect(s.light.active).toBe(ids(s)[1])
  })

  it('copyActiveScene duplicates without changing the active scene', () => {
    const s0 = initControlState()
    const s = run(s0, copyActiveScene('light'))
    expect(ids(s)).toHaveLength(2)
    expect(s.light.active).toBe(s0.light.active)
    expect(s.light.byId[ids(s)[1]]).toEqual(s.light.byId[ids(s)[0]])
    expect(s.light.byId[ids(s)[1]]).not.toBe(s.light.byId[ids(s)[0]])
  })

  it('reorderScene keeps the active scene id valid', () => {
    const s0 = withScenes('light', 3)
    const active = s0.light.active
    const s = run(s0, reorderScene({ sceneType: 'light', val: { from: 2, to: 0 } } as never))
    expect(s.light.active).toBe(active)
    expect(activeValid(s, 'light')).toBe(true)
  })
})

describe('atmospherics interlock reducers', () => {
  const atmos = (s: ControlState) => s.device.connectionSettings.atmos

  it('start safe-off', () => {
    const a = atmos(initControlState())
    expect([a.enabled, a.armed, a.emergencyStop, a.allowPyro]).toEqual([false, false, false, false])
  })

  it('each interlock toggles independently', () => {
    let s = run(initControlState(), setAtmosOn(true))
    expect(atmos(s)).toMatchObject({ enabled: true, armed: false, emergencyStop: false, allowPyro: false })
    s = run(s, setAtmosArmed(true))
    expect(atmos(s)).toMatchObject({ enabled: true, armed: true, emergencyStop: false, allowPyro: false })
    s = run(s, setAtmosPyro(true))
    expect(atmos(s)).toMatchObject({ allowPyro: true, armed: true })
    s = run(s, setAtmosEStop(true))
    expect(atmos(s)).toMatchObject({ emergencyStop: true, enabled: true, armed: true, allowPyro: true })
  })

  it('clearing E-STOP does not change System Active (enabled/armed) or Allow Pyro', () => {
    let s = run(initControlState(), setAtmosOn(true), setAtmosArmed(true), setAtmosPyro(true), setAtmosEStop(true))
    s = run(s, setAtmosEStop(false))
    expect(atmos(s)).toMatchObject({ enabled: true, armed: true, allowPyro: true, emergencyStop: false })
  })

  it('engaging E-STOP leaves enabled/armed alone (it latches independently)', () => {
    let s = run(initControlState(), setAtmosOn(true), setAtmosArmed(true))
    s = run(s, setAtmosEStop(true))
    expect(atmos(s)).toMatchObject({ enabled: true, armed: true, emergencyStop: true })
  })

  it('global level cap clamps to 0..1 and NaN to 0', () => {
    expect(atmos(run(initControlState(), setAtmosLevelCap(5))).globalLevelLimit).toBe(1)
    expect(atmos(run(initControlState(), setAtmosLevelCap(-5))).globalLevelLimit).toBe(0)
    expect(atmos(run(initControlState(), setAtmosLevelCap(0.3))).globalLevelLimit).toBe(0.3)
    expect(atmos(run(initControlState(), setAtmosLevelCap(NaN))).globalLevelLimit).toBe(0)
  })

  it.fails('BUG-U5-04: E-STOP fails safe on a malformed payload (anything but an explicit false engages it)', () => {
    let s = run(initControlState(), setAtmosOn(true), setAtmosArmed(true))
    s = run(s, { type: setAtmosEStop.type, payload: 'true' })
    expect(atmos(s).emergencyStop).toBe(true)
    s = run(initControlState(), { type: setAtmosEStop.type })
    expect(atmos(s).emergencyStop).toBe(true)
  })

  it('arming flags accept only a literal true (malformed payloads leave them disarmed)', () => {
    for (const payload of ['true', 1, undefined, null, {}]) {
      const s = run(
        initControlState(),
        { type: setAtmosArmed.type, payload },
        { type: setAtmosPyro.type, payload },
        { type: setAtmosOn.type, payload }
      )
      expect(atmos(s)).toMatchObject({ armed: false, allowPyro: false, enabled: false })
    }
  })

  it('arming state survives later atmos reducers (withNormAtmos must not drop it)', () => {
    // Guards the fix for BUG-S2: if normAtmosSettings ever drops `armed`, every
    // atmos reducer that calls withNormAtmos would silently disarm the system.
    let s = run(initControlState(), setAtmosOn(true), setAtmosArmed(true), setAtmosPyro(true))
    s = run(s, setAtmosLevelCap(0.5))
    s = run(s, patchAtmosFxtr({ fixtureId: 'unknown', patch: { enabled: false } }))
    expect(atmos(s)).toMatchObject({ enabled: true, armed: true, allowPyro: true })
  })

  it('trigger channel patches are normalised through the documented clamps', () => {
    const s = run(
      initControlState(),
      patchAtmosTrigCh({
        fixtureId: 'fog1',
        channelNumber: 7,
        patch: { pulseMs: 1, intervalMs: 3, delayMs: -5, manualDelayMs: 1e12 },
      })
    )
    const ch = atmos(s).fixtures.fog1?.triggerChannels[7]
    expect(ch).toMatchObject({
      pulseMs: 10,
      intervalMs: 10,
      delayMs: 0,
      manualDelayMs: 600000,
      useGroupThreshold: true,
    })
  })
})

describe('performance bank reducers', () => {
  it('edit-only actions are ignored while the bank is locked', () => {
    let s = run(initControlState(), addPerformanceControl({ kind: 'pad' }))
    expect(s.performance.order).toHaveLength(0)
    s = run(initControlState(), setPerformanceEditUnlocked(true), addPerformanceControl({ kind: 'pad' }))
    expect(s.performance.order).toHaveLength(1)
    const id = s.performance.order[0]
    s = run(s, setPerformanceEditUnlocked(false), removePerformanceControl(id))
    expect(s.performance.order).toEqual([id])
  })

  it('setPerformanceControlValue clamps 0..1 and ignores unknown ids', () => {
    let s = run(initControlState(), setPerformanceEditUnlocked(true), addPerformanceControl({ kind: 'slider' }))
    const id = s.performance.order[0]
    s = run(s, setPerformanceControlValue({ id, value: 5 }))
    expect(s.performance.controls[id].value).toBe(1)
    s = run(s, setPerformanceControlValue({ id, value: -5 }))
    expect(s.performance.controls[id].value).toBe(0)
    const same = run(s, setPerformanceControlValue({ id: 'nope', value: 1 }))
    expect(same.performance.controls).toEqual(s.performance.controls)
  })

  it('firePerformancePad only affects pads (a slider id is ignored)', () => {
    let s = run(
      initControlState(),
      setPerformanceEditUnlocked(true),
      addPerformanceControl({ kind: 'slider' }),
      addPerformanceControl({ kind: 'pad' })
    )
    const [sliderId, padId] = s.performance.order
    s = run(s, firePerformancePad(sliderId))
    expect(s.performance.controls[sliderId].value).toBe(0)
    s = run(s, firePerformancePad(padId))
    expect(s.performance.controls[padId].value).toBe(1)
  })

  it('route add de-duplicates by action id, remove validates the index, control removal drops routes', () => {
    let s = run(initControlState(), setPerformanceEditUnlocked(true), addPerformanceControl({ kind: 'slider' }))
    const id = s.performance.order[0]
    const master = { type: 'setMaster' } as const
    s = run(s, addPerformanceRoute({ controlId: id, action: master }))
    s = run(s, addPerformanceRoute({ controlId: id, action: master }))
    const routes = () => s.light.byId[s.light.active].performanceRoutes?.[id] as unknown[]
    expect(routes()).toHaveLength(1)
    s = run(s, removePerformanceRoute({ controlId: id, index: 5 }))
    expect(routes()).toHaveLength(1)
    s = run(s, removePerformanceControl(id))
    expect(s.light.byId[s.light.active].performanceRoutes?.[id]).toBeUndefined()
  })
})
