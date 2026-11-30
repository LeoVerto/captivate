import { beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('../ipcHandler', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../ipcHandler')>()),
  send_user_command: vi.fn(),
}))

import { send_user_command } from '../ipcHandler'
import { commitPerformancePad, commitPerformanceValue } from './performanceControl'
import {
  applyPerformanceRouteToControlState,
  autoLabelForRoute,
  getActivePerformanceRoute,
  getActivePerformanceRoutes,
  isContinuousPerformanceRoute,
  midiActionLabel,
  readPerformanceRoutes,
} from './performanceRouteApply'
import { inputHarness, type InputHarness } from 'test/helpers/inputHarness'
import { useFakeClock } from 'test/helpers/determinism'
import type { MidiAction } from './deviceState'

let h: InputHarness
let sliderId: string
let padId: string

function addRoute(controlId: string, action: MidiAction) {
  h.store.dispatch({ type: 'scenes/addPerformanceRoute', payload: { controlId, action } })
}

function value(id: string) {
  return h.control().performance.controls[id].value
}

function slider(v: number, setTempo?: (bpm: number) => void) {
  commitPerformanceValue(h.dispatch, h.state, sliderId, v, setTempo)
}

function pad(setTempo?: (bpm: number) => void) {
  commitPerformancePad(h.dispatch, h.state, padId, h.tapTempo, h.rt, setTempo)
}

const baseParam = (split = 0, key = 'intensity') =>
  h.control().light.byId[h.control().light.active].splitScenes[split].baseParams[key]

beforeEach(() => {
  useFakeClock()
  vi.mocked(send_user_command).mockClear()
  h = inputHarness()
  h.store.dispatch({ type: 'scenes/setPerformanceEditUnlocked', payload: true })
  h.store.dispatch({ type: 'scenes/addPerformanceControl', payload: { kind: 'slider' } })
  h.store.dispatch({ type: 'scenes/addPerformanceControl', payload: { kind: 'pad' } })
  ;[sliderId, padId] = h.control().performance.order
})

describe('performance sliders (commitPerformanceValue)', () => {
  it('writes the bank value (clamped) and every continuous destination on the active scene', () => {
    addRoute(sliderId, { type: 'setMaster' })
    addRoute(sliderId, { type: 'setBaseParam', splitIndex: 0, paramKey: 'intensity' })
    addRoute(sliderId, { type: 'setGroupIntensity', group: 'Wash' })
    addRoute(sliderId, { type: 'setAutoSceneBombacity' })
    slider(0.4)
    expect(value(sliderId)).toBe(0.4)
    expect(h.control().master).toBe(0.4)
    expect(baseParam()).toBe(0.4)
    expect(h.control().groupIntensity.Wash).toBe(0.4)
    expect(h.control().light.auto.epicness).toBe(0.4)
  })

  it('clamps out-of-range slider values before they reach any destination', () => {
    addRoute(sliderId, { type: 'setMaster' })
    slider(7)
    expect(h.control().master).toBe(1)
    slider(-3)
    expect(h.control().master).toBe(0)
    slider(NaN)
    expect(Number.isFinite(h.control().master)).toBe(true)
  })

  // SAFETY-SPEC SAFE-4: an invalid master is ignored and master keeps its last
  // valid value. A performance slider routed to master is a state-entry path for
  // the master (setPerformanceControlValue); today clampNormalized maps NaN to
  // 0, so master goes dark.
  it.fails('BUG-S5: a NaN performance slider routed to master leaves master at its last valid value', () => {
    addRoute(sliderId, { type: 'setMaster' })
    slider(0.4)
    expect(h.control().master).toBe(0.4)
    for (const bad of [NaN, Infinity, -Infinity]) {
      slider(bad)
      expect(h.control().master).toBe(0.4)
    }
  })

  it('a slider with no route only updates its own value', () => {
    slider(0.7)
    expect(value(sliderId)).toBe(0.7)
    expect(h.control().master).toBe(1)
  })

  it('does not write destinations of inactive scenes', () => {
    addRoute(sliderId, { type: 'setMaster' })
    h.store.dispatch({ type: 'scenes/newScene', payload: 'light' }) // new active scene, no routes
    slider(0.2)
    expect(h.control().master).toBe(1)
    // the original scene kept its own route list
    const [first] = h.control().light.ids
    expect(readPerformanceRoutes(h.control().light.byId[first].performanceRoutes?.[sliderId])).toHaveLength(1)
  })

  it('an unknown split index in a route is ignored without throwing', () => {
    addRoute(sliderId, { type: 'setBaseParam', splitIndex: 9, paramKey: 'intensity' })
    expect(() => slider(0.5)).not.toThrow()
  })

  it('BPM routes map 0..1 onto 60..180 and call setTempo', () => {
    addRoute(sliderId, { type: 'setBpm' })
    const setTempo = vi.fn()
    slider(0, setTempo)
    slider(0.5, setTempo)
    slider(1, setTempo)
    expect(setTempo.mock.calls.map(([b]) => b)).toEqual([60, 120, 180])
  })

  it('BPM routes fall back to the SetBPM user command when no setTempo is supplied', () => {
    addRoute(sliderId, { type: 'setBpm' })
    slider(0.25)
    expect(send_user_command).toHaveBeenCalledWith({ type: 'SetBPM', bpm: 90 })
  })

  it('without a BPM route no tempo is sent', () => {
    addRoute(sliderId, { type: 'setMaster' })
    const setTempo = vi.fn()
    slider(0.5, setTempo)
    expect(setTempo).not.toHaveBeenCalled()
    expect(send_user_command).not.toHaveBeenCalled()
  })
})

describe('performance pads (commitPerformancePad)', () => {
  it('fires: value 1, every continuous route set to 1, then button routes run', () => {
    addRoute(padId, { type: 'setMaster' })
    addRoute(padId, { type: 'setBaseParam', splitIndex: 0, paramKey: 'intensity' })
    addRoute(padId, { type: 'toggleBlackout' })
    addRoute(padId, { type: 'tapTempo' })
    h.store.dispatch({ type: 'scenes/setMaster', payload: 0.3 })
    pad()
    expect(value(padId)).toBe(1)
    expect(h.control().master).toBe(1)
    expect(baseParam()).toBe(1)
    expect(h.gui().blackout).toBe(true)
    expect(h.tapTempo).toHaveBeenCalledTimes(1)
  })

  it('RESET (76bf67a): the 120 ms release returns the pad to 0 but does not zero its destinations', () => {
    addRoute(padId, { type: 'setMaster' })
    addRoute(padId, { type: 'setBaseParam', splitIndex: 0, paramKey: 'intensity' })
    addRoute(padId, { type: 'setGroupIntensity', group: 'Wash' })
    addRoute(padId, { type: 'setAutoSceneBombacity' })
    h.store.dispatch({ type: 'scenes/setMaster', payload: 0.3 })
    pad()
    expect(value(padId)).toBe(1)
    vi.advanceTimersByTime(119)
    expect(value(padId)).toBe(1)
    vi.advanceTimersByTime(1)
    expect(value(padId)).toBe(0)
    expect(h.control().master).toBe(1)
    expect(baseParam()).toBe(1)
    expect(h.control().light.auto.epicness).toBe(1)
    expect(h.control().groupIntensity.Wash).toBeUndefined() // full (1) clears the entry; not 0
  })

  it('RESET: master stays at what the pad wrote even if the pad also has no other route', () => {
    addRoute(padId, { type: 'setMaster' })
    pad()
    vi.advanceTimersByTime(500)
    expect(h.control().master).toBe(1)
    expect(value(padId)).toBe(0)
  })

  it('re-firing within the window restarts the 120 ms release', () => {
    pad()
    vi.advanceTimersByTime(100)
    pad()
    vi.advanceTimersByTime(100)
    expect(value(padId)).toBe(1)
    vi.advanceTimersByTime(20)
    expect(value(padId)).toBe(0)
  })

  it('BPM route sends tempo at the top of the range (180) once', () => {
    addRoute(padId, { type: 'setBpm' })
    const setTempo = vi.fn()
    pad(setTempo)
    expect(setTempo).toHaveBeenCalledTimes(1)
    expect(setTempo).toHaveBeenCalledWith(180)
  })

  it('pads only touch the active scene routes', () => {
    addRoute(padId, { type: 'toggleBlackout' })
    h.store.dispatch({ type: 'scenes/newScene', payload: 'light' })
    pad()
    expect(h.gui().blackout).toBe(false)
  })

  it('a pad with no routes only pulses its own value', () => {
    pad()
    expect(value(padId)).toBe(1)
    expect(h.gui().blackout).toBe(false)
  })

  it('atmos-trigger pad routes bump the manual nonce', () => {
    addRoute(padId, { type: 'triggerAtmosFixture', fixtureId: 'fog1' })
    pad()
    expect(h.gui().atmosManualTriggerNonceByFixtureId.fog1).toBe(1)
  })
})

describe('performance route helpers', () => {
  it('classifies continuous vs button routes', () => {
    for (const type of ['setMaster', 'setBaseParam', 'setGroupIntensity', 'setAutoSceneBombacity', 'setBpm'] as const) {
      expect(isContinuousPerformanceRoute({ type } as MidiAction), type).toBe(true)
    }
    for (const type of ['toggleBlackout', 'tapTempo', 'triggerAtmosFixture', 'setActivePage', 'fireOneShot'] as const) {
      expect(isContinuousPerformanceRoute({ type } as MidiAction), type).toBe(false)
    }
  })

  it('migrates a legacy single route object to a one-element list', () => {
    const legacy = { type: 'setMaster' }
    expect(readPerformanceRoutes(legacy)).toEqual([legacy])
    expect(readPerformanceRoutes([legacy, 'junk', null, { type: '' }])).toEqual([legacy])
    expect(readPerformanceRoutes(undefined)).toEqual([])
  })

  it('applyPerformanceRouteToControlState works on a legacy single-object route', () => {
    const control = h.control()
    const draft = structuredClone(control)
    const scene = draft.light.byId[draft.light.active]
    scene.performanceRoutes = { [sliderId]: { type: 'setMaster' } }
    applyPerformanceRouteToControlState(draft, sliderId, 0.25)
    expect(draft.master).toBe(0.25)
  })

  it('getActivePerformanceRoute(s) read the active scene', () => {
    addRoute(sliderId, { type: 'setMaster' })
    addRoute(sliderId, { type: 'setBpm' })
    expect(getActivePerformanceRoutes(h.control(), sliderId)).toHaveLength(2)
    expect(getActivePerformanceRoute(h.control(), sliderId)).toEqual({ type: 'setMaster' })
    expect(getActivePerformanceRoute(h.control(), 'nope')).toBeNull()
  })

  it('labels destinations; the first route names an un-renamed control', () => {
    expect(midiActionLabel({ type: 'setMaster' })).toBe('Master')
    expect(midiActionLabel({ type: 'toggleBlackout' })).toBe('Blackout')
    expect(midiActionLabel({ type: 'setGroupIntensity', group: 'Wash' })).toBe('Group Wash')
    expect(midiActionLabel({ type: 'setActiveSceneIndex', sceneType: 'light', index: 2 })).toBe('light scene 3')
    expect(autoLabelForRoute({ type: 'setBpm' })).toBe('BPM')
    addRoute(sliderId, { type: 'setMaster' })
    expect(h.control().performance.controls[sliderId].label).toBe('Master')
    addRoute(sliderId, { type: 'setBpm' })
    expect(h.control().performance.controls[sliderId].label).toBe('Master')
  })
})
