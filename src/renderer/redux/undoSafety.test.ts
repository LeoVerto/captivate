/**
 * SAFE-2: undo/redo never changes live state (master, blackout, E-STOP,
 * atmospherics armed/allowPyro, active light/visual scene), and history is capped.
 * See docs/testing/SAFETY-SPEC.md.
 */
import { describe, expect, it } from 'vitest'
import { createReduxStore, resetState, undoActionTypes } from './store'
import initState from './initState'
import {
  newScene,
  setActiveScene,
  setActiveSceneName,
  setAtmosArmed,
  setAtmosEStop,
  setAtmosPyro,
  setMaster,
} from './controlSlice'
import { setBlackout } from './guiSlice'
import { setActiveUniverse, setStageUnits } from './dmxSlice'
import { getUndoGroup, redoAction, undoAction } from '../controls/UndoRedo'

/**
 * Boot like the app (reset-state), then make one throwaway edit per undo group.
 * Quirk worth knowing: the history created by reset-state has no
 * `_latestUnfiltered`, so redux-undo does not record the first change after a
 * reset. Warming up makes the tests below independent of that.
 */
function freshStore() {
  const store = createReduxStore()
  store.dispatch(resetState(initState()))
  store.dispatch(setActiveSceneName({ sceneType: 'light', val: 'warm-up' }))
  store.dispatch(setStageUnits('m'))
  store.dispatch(setStageUnits('ft'))
  return store
}

type Store = ReturnType<typeof freshStore>

const control = (s: Store) => s.getState().control.present
const atmos = (s: Store) => control(s).device.connectionSettings.atmos
const lightName = (s: Store) => control(s).light.byId[control(s).light.active].name

/** An unrelated edit: renames the active light scene. */
function edit(s: Store, name: string) {
  s.dispatch(setActiveSceneName({ sceneType: 'light', val: name }))
}

function undo(s: Store) {
  s.dispatch({ type: undoActionTypes.control.undo })
}
function redo(s: Store) {
  s.dispatch({ type: undoActionTypes.control.redo })
}

describe('undo configuration', () => {
  it('uses stable undo/redo action types per group', () => {
    expect(undoActionTypes.control).toEqual({ undo: 'CONTROL_UNDO', redo: 'CONTROL_REDO' })
    expect(undoActionTypes.dmx).toEqual({ undo: 'DMX_UNDO', redo: 'DMX_REDO' })
  })

  it('undoAction/redoAction build the group action types', () => {
    expect(undoAction('dmx')).toEqual({ type: 'DMX_UNDO' })
    expect(redoAction('control')).toEqual({ type: 'CONTROL_REDO' })
  })

  it('getUndoGroup: Universe/Movers -> dmx; Modulation/OneShots/Video -> control; others none', () => {
    const store = freshStore()
    const group = (page: string) =>
      getUndoGroup({
        ...store.getState(),
        gui: { ...store.getState().gui, activePage: page as never },
      })
    expect(group('Universe')).toBe('dmx')
    expect(group('Movers')).toBe('dmx')
    expect(group('Modulation')).toBe('control')
    expect(group('OneShots')).toBe('control')
    expect(group('Video')).toBe('control')
    for (const page of ['Atmospherics', 'Mixer', 'Share', 'Lighting3D', 'Led', 'VideoViewport']) {
      expect(group(page)).toBeNull()
    }
  })

  it('a store has empty history after reset-state; edits are recorded and undoable', () => {
    const fresh = createReduxStore()
    fresh.dispatch(resetState(initState()))
    expect(fresh.getState().control.past).toHaveLength(0)
    expect(fresh.getState().dmx.past).toHaveLength(0)
    const s = freshStore()
    const original = lightName(s)
    const pastBefore = s.getState().control.past.length
    edit(s, 'Renamed')
    expect(s.getState().control.past).toHaveLength(pastBefore + 1)
    undo(s)
    expect(lightName(s)).toBe(original)
    redo(s)
    expect(lightName(s)).toBe('Renamed')
  })

  it('undo still reverts edits such as scene content (control) and dmx edits', () => {
    const s = freshStore()
    const before = s.getState().dmx.present.stage.unit
    expect(before).toBe('ft')
    s.dispatch(setStageUnits('m'))
    expect(s.getState().dmx.present.stage.unit).not.toBe(before)
    s.dispatch({ type: undoActionTypes.dmx.undo })
    expect(s.getState().dmx.present.stage.unit).toBe(before)
  })
})

describe('SAFE-2: history is capped', () => {
  it.fails('BUG-S1: control undo history has a bounded past length', () => {
    const s = freshStore()
    for (let i = 0; i < 3000; i++) edit(s, `n${i}`)
    expect(s.getState().control.past.length).toBeLessThanOrEqual(1000)
  })

  it.fails('BUG-S1: dmx undo history has a bounded past length', () => {
    const s = freshStore()
    for (let i = 0; i < 3000; i++) {
      s.dispatch(setStageUnits(i % 2 === 0 ? 'm' : 'ft'))
    }
    expect(s.getState().dmx.past.length).toBeLessThanOrEqual(1000)
  })

  it.fails('BUG-S1: a master-fader drag (many setMaster steps) cannot grow history without bound', () => {
    const s = freshStore()
    for (let i = 0; i < 3000; i++) s.dispatch(setMaster(((i % 99) + 1) / 100))
    expect(s.getState().control.past.length).toBeLessThanOrEqual(1000)
  })
})

describe('SAFE-2: undo never changes live state (control group)', () => {
  it('blackout lives outside the undo history and is untouched by undo/redo', () => {
    const s = freshStore()
    edit(s, 'A')
    s.dispatch(setBlackout(true))
    undo(s)
    expect(s.getState().gui.blackout).toBe(true)
    redo(s)
    expect(s.getState().gui.blackout).toBe(true)
  })

  it('DMX undo/redo leaves every live control as it is', () => {
    const s = freshStore()
    s.dispatch(setMaster(0.4))
    s.dispatch(setAtmosEStop(true))
    s.dispatch(setStageUnits('m'))
    s.dispatch({ type: undoActionTypes.dmx.undo })
    s.dispatch({ type: undoActionTypes.dmx.redo })
    expect(control(s).master).toBe(0.4)
    expect(atmos(s).emergencyStop).toBe(true)
  })

  it.fails('BUG-S1: undo after "edit, then master change" reverts the edit and keeps the master level', () => {
    const s = freshStore()
    const original = lightName(s)
    edit(s, 'Edited')
    s.dispatch(setMaster(0.2))
    undo(s)
    expect(control(s).master).toBe(0.2)
    expect(lightName(s)).toBe(original)
  })

  it('undo after "master change, then edit" keeps the master (edit undone first)', () => {
    const s = freshStore()
    s.dispatch(setMaster(0.2))
    edit(s, 'Edited')
    undo(s)
    expect(control(s).master).toBe(0.2)
  })

  it.fails('BUG-S1: a second undo does not walk back through master changes', () => {
    const s = freshStore()
    s.dispatch(setMaster(0.2))
    edit(s, 'Edited')
    undo(s)
    undo(s)
    expect(control(s).master).toBe(0.2)
  })

  it.fails('BUG-S1: undo never clears an engaged E-STOP', () => {
    const s = freshStore()
    edit(s, 'Edited')
    s.dispatch(setAtmosEStop(true))
    undo(s)
    expect(atmos(s).emergencyStop).toBe(true)
  })

  it.fails('BUG-S1: undo never re-engages a cleared E-STOP', () => {
    const s = freshStore()
    s.dispatch(setAtmosEStop(true))
    edit(s, 'Edited')
    s.dispatch(setAtmosEStop(false)) // operator clears it deliberately
    undo(s)
    undo(s)
    expect(atmos(s).emergencyStop).toBe(false)
  })

  it.fails('BUG-S1: undo never disarms atmospherics (armed stays as set; `enabled` is configuration, not live state)', () => {
    const s = freshStore()
    edit(s, 'Edited')
    s.dispatch(setAtmosArmed(true))
    undo(s)
    expect(atmos(s).armed).toBe(true)
  })

  it.fails('BUG-S1: undo never toggles allowPyro', () => {
    const s = freshStore()
    edit(s, 'Edited')
    s.dispatch(setAtmosPyro(true))
    undo(s)
    expect(atmos(s).allowPyro).toBe(true)
  })

  it.fails('BUG-S1: undo never switches the active scene (setActiveScene by id)', () => {
    const s = freshStore()
    s.dispatch(newScene('light'))
    const [a, b] = control(s).light.ids.slice(-2)
    s.dispatch(setActiveScene({ sceneType: 'light', val: a }))
    edit(s, 'Edited')
    s.dispatch(setActiveScene({ sceneType: 'light', val: b }))
    undo(s)
    expect(control(s).light.active).toBe(b)
  })

  it.fails('BUG-S1: undo never switches the active visual scene', () => {
    const s = freshStore()
    const [v0, v1] = control(s).visual.ids
    s.dispatch(setActiveScene({ sceneType: 'visual', val: v0 }))
    edit(s, 'Edited')
    s.dispatch(setActiveScene({ sceneType: 'visual', val: v1 }))
    undo(s)
    expect(control(s).visual.active).toBe(v1)
  })

  it.fails('BUG-S1: redo re-applies the edit and leaves live state alone (live changes do not clear the redo stack)', () => {
    const s = freshStore()
    const original = lightName(s)
    edit(s, 'A')
    s.dispatch(setMaster(0.5))
    undo(s) // reverts the edit only
    expect(lightName(s)).toBe(original)
    expect(control(s).master).toBe(0.5)
    s.dispatch(setMaster(0.9)) // operator moves the fader again
    redo(s)
    expect(lightName(s)).toBe('A')
    expect(control(s).master).toBe(0.9)
  })

  it.fails('BUG-S1: live-state changes are not recorded as undo steps', () => {
    const s = freshStore()
    const pastBefore = s.getState().control.past.length
    s.dispatch(setMaster(0.3))
    s.dispatch(setAtmosEStop(true))
    s.dispatch(setAtmosArmed(true))
    s.dispatch(setAtmosPyro(true))
    expect(s.getState().control.past).toHaveLength(pastBefore)
  })

  it('dmx edits do not add control history', () => {
    const s = freshStore()
    const pastBefore = s.getState().control.past.length
    s.dispatch(setActiveUniverse(2))
    expect(s.getState().control.past).toHaveLength(pastBefore)
  })
})
