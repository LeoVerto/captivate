/**
 * Root-reducer persistence actions (apply-save / reset-state / reset-remote-state /
 * reset-universe / reset-control) and mergeProjectSave: selective load, what a
 * project must NOT restore, and the BUG-D5 family.
 */
import { describe, expect, it, vi } from 'vitest'
import {
  applySave,
  createReduxStore,
  getCleanReduxState,
  mergeProjectSave,
  resetControl,
  resetRemoteState,
  resetState,
  resetUniverse,
} from './store'
import defaultState from './defaultState'
import {
  setMaster,
  setAtmosArmed,
  setAtmosEStop,
  setAudioBeatTapHint,
  midiSetButtonAction,
  midiSetSliderAction,
} from './controlSlice'
import {
  setAppSettings,
  setBlackout,
  setProjectWorkspace,
  setSettingsOpen,
} from './guiSlice'
import { saveTypes, getSaveConfig, type SaveConfig, type SaveState } from '../../shared/save'
import { createFullSaveConfig } from '../../shared/projectFiles'
import { DEFAULT_APP_SETTINGS } from '../../shared/appSettings'
import { buildDemoProject } from 'test/fixtures/buildDemoProject'
import { readGoldenDemo } from 'test/fixtures/golden'
import { parseProjectSaveOrThrow } from 'test/helpers/projectState'

// defaultState() cannot be called twice after a control action (BUG-C10, see
// defaultState.test.ts); give this file independent copies.
vi.mock('./defaultState', async (orig) =>
  (await import('test/helpers/freshDefaultState')).freshDefaultStateModule(await orig<any>())
)

function bootedStore() {
  const store = createReduxStore()
  store.dispatch(resetState(defaultState()))
  return store
}

/**
 * Tests that dispatch a control action before loading would hit BUG-D5 (see the
 * last describe block). Give the save the store's own oneShots section so the
 * load itself is not what is being tested.
 */
function withOneShotsOf(store: ReturnType<typeof bootedStore>, save: SaveState): SaveState {
  return { ...save, oneShots: JSON.parse(JSON.stringify(store.getState().control.present.oneShots)) }
}

function demoSave(): SaveState {
  return parseProjectSaveOrThrow(JSON.parse(JSON.stringify(buildDemoProject().projectSave)))
}
function goldenSave(): SaveState {
  return parseProjectSaveOrThrow(JSON.parse(readGoldenDemo().capText))
}

function config(over: Partial<SaveConfig>): SaveConfig {
  const none = {} as SaveConfig
  for (const t of saveTypes) none[t] = false
  return { ...none, ...over }
}

describe('reset-state', () => {
  it('replaces dmx/control, clears undo history and normalises the payload', () => {
    const store = bootedStore()
    store.dispatch(setMaster(0.4))
    const payload = JSON.parse(JSON.stringify(getCleanReduxState(store.getState())))
    payload.control.master = 0.9
    delete payload.control.oneShots // an old autosave without one-shots
    store.dispatch(resetState(payload))
    const s = store.getState()
    expect(s.control.present.master).toBe(0.9)
    expect(s.control.past).toEqual([])
    expect(s.control.future).toEqual([])
    expect(s.dmx.past).toEqual([])
    expect(s.control.present.oneShots).toBeDefined() // fixState restored it
  })

  // SAFETY-SPEC SAFE-4: a saved state with no master, or an invalid one, loads
  // with master 1 (fixState). JSON writes a NaN master as null.
  it('a saved state with no master or an invalid master restores with master 1', () => {
    for (const bad of ['missing', null, Number.NaN, 'x'] as const) {
      const store = bootedStore()
      store.dispatch(setMaster(0.4))
      const payload = JSON.parse(JSON.stringify(getCleanReduxState(store.getState())))
      if (bad === 'missing') delete payload.control.master
      else payload.control.master = bad
      store.dispatch(resetState(payload))
      expect(store.getState().control.present.master).toBe(1)
    }
  })

  it('clears transient GUI state', () => {
    const store = bootedStore()
    store.dispatch(setSettingsOpen(true))
    const payload = getCleanReduxState(store.getState())
    store.dispatch(resetState(JSON.parse(JSON.stringify(payload))))
    expect(store.getState().gui.settingsOpen).toBe(false)
    expect(store.getState().gui.statusMessages).toEqual([])
    expect(store.getState().gui.loading).toBeNull()
  })

  it('is idempotent: resetting with its own clean state changes nothing persistent', () => {
    const store = bootedStore()
    const a = JSON.stringify(getCleanReduxState(store.getState()))
    store.dispatch(resetState(JSON.parse(a)))
    expect(JSON.stringify(getCleanReduxState(store.getState()))).toBe(a)
  })
})

describe('reset-universe / reset-control', () => {
  it('reset-universe swaps only dmx.present and keeps history', () => {
    const store = bootedStore()
    const dmx = JSON.parse(JSON.stringify(store.getState().dmx.present))
    dmx.activeUniverse = 3
    const pastBefore = store.getState().dmx.past
    store.dispatch(resetUniverse(dmx))
    expect(store.getState().dmx.present.activeUniverse).toBe(3)
    expect(store.getState().dmx.past).toBe(pastBefore)
  })

  it('reset-control replaces control, clears its history and normalises device state', () => {
    const store = bootedStore()
    const control = JSON.parse(JSON.stringify(store.getState().control.present))
    control.master = 0.2
    control.device.connectionSettings.audioInput.beatTapHintBpm = 120
    store.dispatch(resetControl(control))
    const s = store.getState().control
    expect(s.present.master).toBe(0.2)
    expect(s.past).toEqual([])
    expect(s.present.device.connectionSettings.audioInput.beatTapHintBpm).toBeNull()
  })
})

describe('reset-remote-state', () => {
  it('keeps the local window-specific GUI state and adopts the remote scenes', () => {
    const store = bootedStore()
    store.dispatch(setAppSettings({ ...DEFAULT_APP_SETTINGS, themePackId: 'black' }))
    const remote = JSON.parse(JSON.stringify(getCleanReduxState(store.getState())))
    remote.control.master = 0.33
    remote.gui.activePage = 'Mixer'
    remote.gui.videoEnabled = !store.getState().gui.videoEnabled
    remote.gui.appSettings = { ...DEFAULT_APP_SETTINGS, themePackId: 'light' }
    const localPage = store.getState().gui.activePage
    const localVideo = store.getState().gui.videoEnabled
    store.dispatch(resetRemoteState(remote))
    const s = store.getState()
    expect(s.control.present.master).toBe(0.33)
    expect(s.gui.activePage).toBe(localPage)
    expect(s.gui.videoEnabled).toBe(localVideo)
    expect(s.gui.appSettings.themePackId).toBe('black')
  })

  it('preserves local learn-mode flags while a popout is not a video page', () => {
    const store = bootedStore()
    // controlSlice has no learn-mode action in this test's scope; mutate through reset-control
    const control = JSON.parse(JSON.stringify(store.getState().control.present))
    control.device.keyboardLearnMode = true
    store.dispatch(resetControl(control))
    const remote = JSON.parse(JSON.stringify(getCleanReduxState(store.getState())))
    remote.control.device.keyboardLearnMode = false
    store.dispatch(resetRemoteState(remote))
    expect(store.getState().control.present.device.keyboardLearnMode).toBe(true)
  })
})

describe('apply-save: selective load', () => {
  it('applies only the ticked sections', () => {
    const store = bootedStore()
    const before = getCleanReduxState(store.getState())
    const save = goldenSave() // 14 scenes vs the 37 default scenes
    expect(save.light!.ids).not.toEqual(before.control.light.ids)
    store.dispatch(applySave({ state: save, config: config({ light: true }) }))
    const after = getCleanReduxState(store.getState())
    expect(after.control.light.ids).toEqual(save.light!.ids)
    expect(after.control.light.ids).not.toEqual(before.control.light.ids)
    expect(after.dmx).toEqual(before.dmx)
    expect(after.control.visual).toEqual(before.control.visual)
    expect(after.control.device).toEqual(before.control.device)
    expect(after.mixer).toEqual(before.mixer)
  })

  it('dmx only: patches fixtures and keeps scenes', () => {
    const store = bootedStore()
    const lightBefore = store.getState().control.present.light.ids
    const save = demoSave()
    store.dispatch(applySave({ state: save, config: config({ dmx: true }) }))
    expect(store.getState().dmx.present.universe.length).toBe(save.dmx!.universe.length)
    expect(store.getState().control.present.light.ids).toEqual(lightBefore)
  })

  it('a ticked section the file does not have leaves the current state alone', () => {
    const store = bootedStore()
    const before = JSON.stringify(getCleanReduxState(store.getState()).control.device)
    const save = demoSave() // buildDemoProject has no device section
    expect(save.device).toBeUndefined()
    store.dispatch(applySave({ state: save, config: config({ device: true }) }))
    expect(JSON.stringify(getCleanReduxState(store.getState()).control.device)).toBe(before)
  })

  it('nothing ticked changes nothing persistent', () => {
    const store = bootedStore()
    const before = JSON.stringify(getCleanReduxState(store.getState()))
    store.dispatch(applySave({ state: demoSave(), config: config({}) }))
    expect(JSON.stringify(getCleanReduxState(store.getState()))).toBe(before)
  })

  it('a full load resets undo history for dmx and control', () => {
    const store = bootedStore()
    store.dispatch(setMaster(0.5))
    store.dispatch(setMaster(0.6))
    store.dispatch(setMaster(0.7))
    expect(store.getState().control.past.length).toBeGreaterThan(0)
    store.dispatch(applySave({ state: withOneShotsOf(store, demoSave()), config: createFullSaveConfig() }))
    expect(store.getState().control.past).toEqual([])
    expect(store.getState().dmx.past).toEqual([])
  })

  it('gui section: restores the profile subset only', () => {
    const store = bootedStore()
    store.dispatch(
      applySave({
        state: { gui: { activePage: 'Mixer', blackout: true, ledEnabled: false } },
        config: config({ gui: true }),
      })
    )
    const gui = store.getState().gui
    expect(gui.activePage).toBe('Mixer')
    expect(gui.blackout).toBe(true)
    expect(gui.ledEnabled).toBe(false)
  })

  it('the legacy "Streaming" page maps to Video, and an Led page without the sidebar to Universe', () => {
    const store = bootedStore()
    store.dispatch(applySave({ state: { gui: { activePage: 'Streaming' } }, config: config({ gui: true }) }))
    expect(store.getState().gui.activePage).toBe('Video')
    store.dispatch(applySave({ state: { gui: { activePage: 'Led', ledSidebarEnabled: false } }, config: config({ gui: true }) }))
    expect(store.getState().gui.activePage).toBe('Universe')
  })
})

describe('apply-save: what a project must not restore', () => {
  it('keeps theme, language, autosave preference, recent/last paths and the workspace', () => {
    const store = bootedStore()
    const prefs = {
      ...DEFAULT_APP_SETTINGS,
      themePackId: 'black' as const,
      autosaveEnabled: false,
      lastProjectFilePath: '/shows/current.cap',
    }
    store.dispatch(setAppSettings(prefs))
    store.dispatch(setProjectWorkspace({ projectFilePath: '/shows/current.cap', fixtureLibraryFilePath: '/shows/current.cfx' }))
    // A hostile / mistaken file that carries preferences inside the gui section.
    const save = {
      ...demoSave(),
      gui: {
        ...demoSave().gui,
        appSettings: { ...DEFAULT_APP_SETTINGS, themePackId: 'light', autosaveEnabled: true, lastProjectFilePath: '/evil.cap' },
        projectWorkspace: { projectFilePath: '/evil.cap', fixtureLibraryFilePath: '/evil.cfx' },
      },
    } as SaveState
    store.dispatch(applySave({ state: save, config: createFullSaveConfig() }))
    const gui = store.getState().gui
    expect(gui.appSettings).toEqual(prefs)
    expect(gui.projectWorkspace).toEqual({ projectFilePath: '/shows/current.cap', fixtureLibraryFilePath: '/shows/current.cfx' })
  })

  it('keeps live connection state owned by main (midi / osc / dmx / proDj lists)', () => {
    const store = bootedStore()
    const before = store.getState().gui
    store.dispatch(applySave({ state: demoSave(), config: createFullSaveConfig() }))
    const gui = store.getState().gui
    expect(gui.midi).toBe(before.midi)
    expect(gui.midiOut).toBe(before.midiOut)
    expect(gui.osc).toBe(before.osc)
    expect(gui.dmx).toBe(before.dmx)
  })

  it('clears transient UI (dialogs, status messages, load dialog, calibration overrides)', () => {
    const store = bootedStore()
    store.dispatch(setSettingsOpen(true))
    store.dispatch(applySave({ state: demoSave(), config: createFullSaveConfig() }))
    const gui = store.getState().gui
    expect(gui.settingsOpen).toBe(false)
    expect(gui.aboutOpen).toBe(false)
    expect(gui.loading).toBeNull()
    expect(gui.statusMessages).toEqual([])
    expect(gui.appDialog).toBeNull()
    expect(gui.moverCalibrationOverride).toBeNull()
    expect(gui.interactiveTourActive).toBe(false)
  })

  it('clears the BPM tap hint from device state, keeps MIDI/keyboard bindings', () => {
    const source = bootedStore()
    source.dispatch(midiSetButtonAction({ inputID: 'note36', action: { type: 'toggleBlackout' } } as any))
    source.dispatch(
      midiSetSliderAction({
        inputID: 'cc7',
        action: { type: 'setMaster' },
        options: { type: 'cc', mode: 'absolute', min: 0, max: 1 },
      } as any)
    )
    const store = bootedStore()
    const device = JSON.parse(JSON.stringify(source.getState().control.present.device))
    expect(Object.keys(device.buttonActions)).toEqual(['toggleBlackout'])
    expect(Object.keys(device.sliderActions)).toEqual(['setMaster'])
    device.connectionSettings.audioInput.beatTapHintBpm = 133
    device.connectionSettings.audioInput.beatTapHintAtMs = 12345
    const save: SaveState = { device }
    store.dispatch(applySave({ state: save, config: config({ device: true }) }))
    const d = store.getState().control.present.device
    expect(d.connectionSettings.audioInput.beatTapHintBpm).toBeNull()
    expect(d.connectionSettings.audioInput.beatTapHintAtMs).toBe(0)
    expect(Object.keys(d.buttonActions)).toEqual(['toggleBlackout'])
    expect(Object.keys(d.sliderActions)).toEqual(['setMaster'])
    expect(d.sliderActions.setMaster!.inputID).toBe('cc7')
  })

  it('does not feed the saved device back by reference (state is cloned)', () => {
    const store = bootedStore()
    const device = JSON.parse(JSON.stringify(store.getState().control.present.device))
    const save: SaveState = { device }
    store.dispatch(applySave({ state: save, config: config({ device: true }) }))
    expect(store.getState().control.present.device).not.toBe(device)
  })

  // SAFE-1 (SAFETY-SPEC): project load never arms atmospherics ...
  it.fails('BUG-S2: loading a project saved with atmospherics armed + allowPyro loads them disarmed', () => {
    const store = bootedStore()
    const device = JSON.parse(JSON.stringify(store.getState().control.present.device))
    device.connectionSettings.atmos.armed = true
    device.connectionSettings.atmos.allowPyro = true
    store.dispatch(applySave({ state: { device }, config: config({ device: true }) }))
    const atmos = store.getState().control.present.device.connectionSettings.atmos
    expect(atmos.armed).toBe(false)
    expect(atmos.allowPyro).toBe(false)
  })

  // ... and never lifts an engaged E-STOP.
  it.fails('BUG-U2-10: loading a project does not clear an engaged atmospherics E-STOP', () => {
    const store = bootedStore()
    store.dispatch(setAtmosEStop(true))
    expect(store.getState().control.present.device.connectionSettings.atmos.emergencyStop).toBe(true)
    const device = JSON.parse(JSON.stringify(defaultState().control.device))
    store.dispatch(
      applySave({ state: withOneShotsOf(store, { device }), config: config({ device: true, oneShots: true }) })
    )
    expect(store.getState().control.present.device.connectionSettings.atmos.emergencyStop).toBe(true)
  })

  it('a project without a device section leaves E-STOP / armed untouched', () => {
    const store = bootedStore()
    store.dispatch(setAtmosEStop(true))
    store.dispatch(applySave({ state: withOneShotsOf(store, demoSave()), config: createFullSaveConfig() }))
    expect(store.getState().control.present.device.connectionSettings.atmos.emergencyStop).toBe(true)
  })

  it('live master and blackout survive a project that has no such section', () => {
    const store = bootedStore()
    store.dispatch(setMaster(0.25))
    store.dispatch(setBlackout(true))
    store.dispatch(applySave({ state: withOneShotsOf(store, demoSave()), config: config({ light: true, dmx: true, oneShots: true }) }))
    expect(store.getState().control.present.master).toBe(0.25)
  })
})

describe('mergeProjectSave', () => {
  it('is pure with respect to the input state (never mutates the previous redux state)', () => {
    const store = bootedStore()
    store.dispatch(setMaster(0.7)) // freezes control (Immer)
    const state = store.getState()
    const snapshot = JSON.stringify(state)
    // with oneShots ticked and present nothing needs to be mutated
    const save = { ...demoSave(), oneShots: JSON.parse(JSON.stringify(state.control.present.oneShots)) }
    expect(() => mergeProjectSave(state, { state: save, config: createFullSaveConfig() })).not.toThrow()
    expect(JSON.stringify(state)).toBe(snapshot)
  })

  it('returns deep copies of saved sections', () => {
    const store = bootedStore()
    const save = demoSave()
    const merged = mergeProjectSave(store.getState(), { state: save, config: createFullSaveConfig() })
    expect(merged.control.light).not.toBe(save.light)
    expect(merged.dmx).not.toBe(save.dmx)
  })

  it('normalises performance and group intensity from the file', () => {
    const store = bootedStore()
    const merged = mergeProjectSave(store.getState(), {
      state: { gui: { groupIntensity: { Front: 5, Back: -1, Bad: NaN as unknown as number } } },
      config: config({ gui: true }),
    })
    for (const v of Object.values(merged.control.groupIntensity)) {
      expect(v).toBeGreaterThanOrEqual(0)
      expect(v).toBeLessThanOrEqual(1)
    }
  })
})

describe('BUG-D5 family: load after the control state has been frozen by an action', () => {
  function afterAction() {
    const store = bootedStore()
    store.dispatch(setMaster(0.8))
    return store
  }

  it('control: loading a file WITH a oneShots section (ticked) works', () => {
    const store = afterAction()
    const save = { ...demoSave(), oneShots: JSON.parse(JSON.stringify(store.getState().control.present.oneShots)) }
    expect(() => store.dispatch(applySave({ state: save, config: createFullSaveConfig() }))).not.toThrow()
  })

  it('control: loading before any action works (state is not frozen yet)', () => {
    const store = bootedStore()
    expect(() => store.dispatch(applySave({ state: demoSave(), config: createFullSaveConfig() }))).not.toThrow()
  })

  it.fails('BUG-D5: a file without a oneShots section loads after a control action (buildDemoProject)', () => {
    const store = afterAction()
    expect(demoSave().oneShots).toBeUndefined()
    expect(() => store.dispatch(applySave({ state: demoSave(), config: createFullSaveConfig() }))).not.toThrow()
  })

  it.fails('BUG-D5: loading with the One-shots box unticked works after a control action', () => {
    const store = afterAction()
    const save = { ...demoSave(), oneShots: JSON.parse(JSON.stringify(store.getState().control.present.oneShots)) }
    expect(() =>
      store.dispatch(applySave({ state: save, config: { ...createFullSaveConfig(), oneShots: false } }))
    ).not.toThrow()
  })

  it.fails('BUG-D5: a selective load of a single non-oneShots section works after a control action', () => {
    const store = afterAction()
    expect(() => store.dispatch(applySave({ state: demoSave(), config: config({ light: true }) }))).not.toThrow()
  })

  it.fails('BUG-D5: the old (v5/v6-style) golden demo.cap loads after a control action', () => {
    const store = afterAction()
    const save = goldenSave()
    expect(() => store.dispatch(applySave({ state: save, config: getSaveConfig(save) }))).not.toThrow()
  })

  it('a failed (throwing) load does not corrupt the store: the previous project is unchanged', () => {
    const store = afterAction()
    const before = JSON.stringify(store.getState().control.present.light)
    const dispatch = () => store.dispatch(applySave({ state: demoSave(), config: createFullSaveConfig() }))
    try {
      dispatch()
    } catch {
      /* expected while BUG-D5 exists */
    }
    expect(JSON.stringify(store.getState().control.present.light)).toBe(before)
  })

  it('arming helpers are real reducers (sanity for the atmos tests above)', () => {
    const store = bootedStore()
    store.dispatch(setAtmosArmed(true))
    store.dispatch(setAudioBeatTapHint({ bpm: 120 } as any))
    expect(store.getState().control.present.device.connectionSettings.atmos.armed).toBe(true)
  })
})
