import { describe, expect, it, vi } from 'vitest'
import {
  applySave,
  createReduxStore,
  getCleanReduxState,
  resetControl,
  resetRemoteState,
  resetState,
  resetUniverse,
} from './store'
import initState from './initState'
import { initControlState, setMaster } from './controlSlice'
import { fireAtmosManualTrigger, setBlackout, setActivePage } from './guiSlice'
import { initDeviceState } from './deviceState'
import { getSaveConfig, type SaveInfo, type SaveState } from '../../shared/save'
import { makeAtmosState } from 'test/helpers/atmosState'

const ARMED = { enabled: true, armed: true, allowPyro: true } as const

function deviceWithAtmos(atmos: Record<string, unknown>) {
  const device = initDeviceState()
  device.connectionSettings.atmos = {
    ...device.connectionSettings.atmos,
    ...atmos,
  } as never
  return device
}

function saveWithDevice(atmos: Record<string, unknown>): SaveInfo {
  const state: SaveState = { device: deviceWithAtmos(atmos) }
  return { state, config: getSaveConfig(state) }
}

const atmosOf = (store: ReturnType<typeof createReduxStore>) =>
  store.getState().control.present.device.connectionSettings.atmos

describe('getCleanReduxState / sanitizeGuiTransientState', () => {
  it('exposes present dmx/control, mixer and a sanitised gui', () => {
    const store = createReduxStore()
    store.dispatch(resetState(initState()))
    const clean = getCleanReduxState(store.getState())
    expect(clean.dmx).toBe(store.getState().dmx.present)
    expect(clean.control).toBe(store.getState().control.present)
    expect(clean.mixer).toBe(store.getState().mixer)
  })

  it('keeps blackout (live state) in the cleaned gui published to main', () => {
    const store = createReduxStore()
    store.dispatch(setBlackout(true))
    expect(getCleanReduxState(store.getState()).gui.blackout).toBe(true)
  })

  it('strips transient UI state before publish', () => {
    const store = createReduxStore()
    store.dispatch({
      type: 'gui/showAppDialog',
      payload: { id: 'x', title: 't', message: 'm' },
    })
    const gui = getCleanReduxState(store.getState()).gui
    expect(gui.appDialog).toBeNull()
    expect(gui.saving).toBe(false)
    expect(gui.loading).toBeNull()
    expect(gui.connectionMenu).toBe(false)
    expect(gui.statusMessages).toEqual([])
    expect(gui.settingsOpen).toBe(false)
    expect(gui.interactiveTourActive).toBe(false)
  })

  it('does not mutate the live gui state while sanitising', () => {
    const store = createReduxStore()
    store.dispatch(fireAtmosManualTrigger('fog1'))
    getCleanReduxState(store.getState())
    expect(store.getState().gui.atmosManualTriggerNonceByFixtureId.fog1).toBe(1)
  })

  it.fails('BUG-W5: the manual-trigger nonce survives getCleanReduxState (what main receives)', () => {
    const store = createReduxStore()
    store.dispatch(fireAtmosManualTrigger('fog1'))
    expect(getCleanReduxState(store.getState()).gui.atmosManualTriggerNonceByFixtureId).toEqual({
      fog1: 1,
    })
  })

  it('reset-state / apply-save also wipe the nonce map (so a load cannot replay old triggers)', () => {
    const store = createReduxStore()
    store.dispatch(fireAtmosManualTrigger('fog1'))
    store.dispatch(resetState(initState()))
    expect(store.getState().gui.atmosManualTriggerNonceByFixtureId).toEqual({})
  })

  it('reset-remote-state (detached window mirror) carries blackout across', () => {
    const store = createReduxStore()
    const clean = initState()
    clean.gui.blackout = true
    store.dispatch(resetRemoteState(clean))
    expect(store.getState().gui.blackout).toBe(true)
  })
})

describe('SAFE-1: atmospherics load disarmed through every store load path (reset-state also serves autosave restore)', () => {
  it.fails('BUG-S2: reset-state (autosave restore, boot, new project, template) drops armed and allowPyro', () => {
    const store = createReduxStore()
    store.dispatch(resetState(makeAtmosState({ atmos: ARMED })))
    expect(atmosOf(store).armed).toBe(false)
    expect(atmosOf(store).allowPyro).toBe(false)
  })

  it.fails('BUG-S2: apply-save (.cap project load incl. selective device load) drops armed and allowPyro', () => {
    const store = createReduxStore()
    store.dispatch(resetState(initState()))
    store.dispatch(applySave(saveWithDevice(ARMED)))
    expect(atmosOf(store).armed).toBe(false)
    expect(atmosOf(store).allowPyro).toBe(false)
  })

  it.fails('BUG-S2: reset-control drops armed and allowPyro', () => {
    const store = createReduxStore()
    const control = initControlState()
    control.device = deviceWithAtmos(ARMED)
    store.dispatch(resetControl(control))
    expect(atmosOf(store).armed).toBe(false)
    expect(atmosOf(store).allowPyro).toBe(false)
  })

  it('reset-remote-state is a mirror of the primary window, not a load: it preserves armed, allowPyro and E-STOP', () => {
    const store = createReduxStore()
    store.dispatch(
      resetRemoteState(makeAtmosState({ atmos: { ...ARMED, emergencyStop: true } }))
    )
    expect(atmosOf(store)).toMatchObject({ armed: true, allowPyro: true, emergencyStop: true })
  })

  it('the rest of the atmospherics configuration loads normally via apply-save', () => {
    const store = createReduxStore()
    store.dispatch(resetState(initState()))
    store.dispatch(
      applySave(saveWithDevice({ ...ARMED, globalLevelLimit: 0.35, selectedFixtureId: 'fog1' }))
    )
    expect(atmosOf(store).globalLevelLimit).toBe(0.35)
    expect(atmosOf(store).selectedFixtureId).toBe('fog1')
    expect(atmosOf(store).enabled).toBe(true)
  })

  // Note: conflicting requirements. This U5 test passes but is vacuous for the
  // live case: it starts with E-STOP *off* and loads a file that has it on. U2's
  // it.fails('BUG-U2-10 …') tests (store.test.ts, autosave.test.ts) show that a
  // load or slot restore DOES lift a live engaged E-STOP. Both kept unchanged;
  // see KNOWN-ISSUES BUG-U2-10.
  it('a load never lifts an engaged E-STOP in the incoming file, and keeps one set in the file', () => {
    const store = createReduxStore()
    store.dispatch(resetState(initState()))
    store.dispatch(applySave(saveWithDevice({ emergencyStop: true })))
    expect(atmosOf(store).emergencyStop).toBe(true)
  })

  it('a selective load that leaves the device section out keeps the live E-STOP and arming untouched', () => {
    const store = createReduxStore()
    // (no control action before the load: that would trip BUG-D5, covered elsewhere)
    store.dispatch(resetState(makeAtmosState({ atmos: { emergencyStop: true } })))
    const state: SaveState = { light: initControlState().light }
    store.dispatch(applySave({ state, config: getSaveConfig(state) }))
    expect(atmosOf(store).emergencyStop).toBe(true)
    expect(atmosOf(store).armed).toBe(false)
  })
})

describe('apply-save / reset reducers', () => {
  it('apply-save keeps this window\'s connection lists, app settings and workspace', () => {
    const store = createReduxStore()
    store.dispatch(resetState(initState()))
    const before = store.getState().gui
    store.dispatch(applySave(saveWithDevice({})))
    const after = store.getState().gui
    expect(after.dmx).toBe(before.dmx)
    expect(after.midi).toBe(before.midi)
    expect(after.osc).toBe(before.osc)
    expect(after.appSettings).toBe(before.appSettings)
    expect(after.projectWorkspace).toBe(before.projectWorkspace)
  })

  it('apply-save and reset-state clear undo history', () => {
    const store = createReduxStore()
    store.dispatch(resetState(initState()))
    store.dispatch(setMaster(0.5))
    store.dispatch(setMaster(0.6))
    expect(store.getState().control.past.length).toBeGreaterThan(0)
    store.dispatch(resetState(initState()))
    expect(store.getState().control.past).toHaveLength(0)
    expect(store.getState().control.future).toHaveLength(0)
  })

  it('reset-universe replaces only the present dmx state and keeps history', () => {
    const store = createReduxStore()
    store.dispatch(resetState(initState()))
    const next = { ...store.getState().dmx.present, activeUniverse: 3 }
    store.dispatch(resetUniverse(next))
    expect(store.getState().dmx.present.activeUniverse).toBe(3)
  })

  it('reset-remote-state keeps the window-local active page and connection lists', () => {
    const store = createReduxStore()
    store.dispatch(setActivePage('Mixer'))
    const localMidi = store.getState().gui.midi
    store.dispatch(resetRemoteState(initState()))
    expect(store.getState().gui.activePage).toBe('Mixer')
    expect(store.getState().gui.midi).toBe(localMidi)
  })

  it('apply-save redirects the legacy Streaming page to Video', () => {
    const store = createReduxStore()
    store.dispatch(resetState(initState()))
    const state: SaveState = { gui: { activePage: 'Streaming' } as never }
    store.dispatch(applySave({ state, config: getSaveConfig(state) }))
    expect(store.getState().gui.activePage).toBe('Video')
  })
})

describe('defaultState()', () => {
  it.fails('BUG-U5-03: can be called again after the store has run reducers (New project / reset to defaults)', async () => {
    // defaultState() hands the imported defaultSave.json objects to the store and fixState() mutates
    // them. Once Immer has frozen them, the next call throws "Cannot assign to read only property".
    vi.resetModules()
    const { default: freshDefaultState } = await import('./defaultState')
    const storeModule = await import('./store')
    const control = await import('./controlSlice')
    const store = storeModule.createReduxStore()
    store.dispatch(storeModule.resetState(freshDefaultState()))
    store.dispatch(control.setMaster(0.5))
    store.dispatch(control.setActiveSceneName({ sceneType: 'light', val: 'edited' }))
    expect(() => freshDefaultState()).not.toThrow()
  })
})
