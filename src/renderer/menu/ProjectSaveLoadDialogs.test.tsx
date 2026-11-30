/**
 * applyProjectLoad (decision logic after the user confirms the load dialog) and
 * reportProjectLoadError. Uses the app's store singleton, like production.
 *
 * This file deliberately runs without any control action before the final
 * test, because of BUG-D5 / BUG-C10 (frozen shared state).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { installFakeProjectDisk, type FakeProjectDisk } from 'test/helpers/fakeProjectDisk'
import { buildDemoProject } from 'test/fixtures/buildDemoProject'
import { parseProjectSaveOrThrow } from 'test/helpers/projectState'
import { getSaveConfig, type SaveConfig, type SaveInfo, saveTypes } from 'shared/save'
import { DEFAULT_APP_SETTINGS } from 'shared/appSettings'
// Not used directly: loads the module graph once while the file is collected,
// where no timeout applies. The first cold load (its UI imports pull in the
// whole @mui/material barrel, 600+ files) took 4.5-5 s alone and 27 s with the
// unit-dom project running in parallel, inside the first beforeEach.
// vi.resetModules() in bootModules re-runs src modules but keeps node_modules
// and transformed code cached, so each later boot takes tens of milliseconds.
import './ProjectSaveLoadDialogs'

let disk: FakeProjectDisk

// Fresh copies of the renderer modules for every test: the store singleton,
// autosave's module state (timers, fingerprint, project path) and defaultState's
// frozen shared JSON (BUG-C10) must not leak between tests (order independence).
let store: typeof import('renderer/redux/store').store
let resetState: typeof import('renderer/redux/store').resetState
let getCleanReduxState: typeof import('renderer/redux/store').getCleanReduxState
let defaultState: typeof import('renderer/redux/defaultState').default
let autoSave: typeof import('renderer/autosave').autoSave
let stopAutoSave: typeof import('renderer/autosave').stopAutoSave
let setFileAutosaveEnabled: typeof import('renderer/autosave').setFileAutosaveEnabled
let setProjectWorkspace: typeof import('renderer/redux/guiSlice').setProjectWorkspace
let setAppSettings: typeof import('renderer/redux/guiSlice').setAppSettings
let setActivePage: typeof import('renderer/redux/guiSlice').setActivePage
let setMaster: typeof import('renderer/redux/controlSlice').setMaster
let applyProjectLoad: typeof import('./ProjectSaveLoadDialogs').applyProjectLoad
let reportProjectLoadError: typeof import('./ProjectSaveLoadDialogs').reportProjectLoadError

async function bootModules() {
  vi.resetModules()
  ;({ store, resetState, getCleanReduxState } = await import('renderer/redux/store'))
  defaultState = (await import('renderer/redux/defaultState')).default
  ;({ autoSave, stopAutoSave, setFileAutosaveEnabled } = await import('renderer/autosave'))
  ;({ setProjectWorkspace, setAppSettings, setActivePage } = await import('renderer/redux/guiSlice'))
  ;({ setMaster } = await import('renderer/redux/controlSlice'))
  ;({ applyProjectLoad, reportProjectLoadError } = await import('./ProjectSaveLoadDialogs'))
}

function demo() {
  return buildDemoProject()
}
function demoState() {
  return parseProjectSaveOrThrow(JSON.parse(JSON.stringify(demo().projectSave)))
}
function config(over: Partial<SaveConfig>): SaveConfig {
  const none = {} as SaveConfig
  for (const t of saveTypes) none[t] = false
  return { ...none, ...over }
}

beforeEach(async () => {
  vi.useFakeTimers()
  vi.setSystemTime(new Date('2026-06-01T12:00:00Z'))
  vi.spyOn(console, 'warn').mockImplementation(() => undefined)
  disk = installFakeProjectDisk()
  await bootModules()
  store.dispatch(resetState(defaultState()))
  store.dispatch(setAppSettings({ ...DEFAULT_APP_SETTINGS, autosaveEnabled: true }))
  store.dispatch(setProjectWorkspace({ projectFilePath: null, fixtureLibraryFilePath: null }))
  setFileAutosaveEnabled(false, null, null)
})
afterEach(() => {
  stopAutoSave()
})

describe('applyProjectLoad', () => {
  it('applies the file, points the workspace at the loaded path and persists it as the last project', async () => {
    const state = demoState()
    applyProjectLoad({ state, config: getSaveConfig(state), filePath: '/shows/a.cap' })
    expect(store.getState().dmx.present.universe.length).toBe(state.dmx!.universe.length)
    expect(store.getState().gui.projectWorkspace).toEqual({
      projectFilePath: '/shows/a.cap',
      fixtureLibraryFilePath: '/shows/a.cfx',
    })
    await vi.advanceTimersByTimeAsync(1)
    expect((disk.appSettings.current as any).lastProjectFilePath).toBe('/shows/a.cap')
    expect((disk.appSettings.current as any).lastFixtureLibraryFilePath).toBe('/shows/a.cfx')
  })

  it('a legacy .captivate load keeps the workspace on the normalised .cap and never writes the legacy path', async () => {
    const state = demoState()
    applyProjectLoad({ state, config: getSaveConfig(state), filePath: '/shows/old.captivate' })
    expect(store.getState().gui.projectWorkspace.projectFilePath).toBe('/shows/old.cap')
    await vi.advanceTimersByTimeAsync(20_000)
    expect(disk.writtenPaths().every((p) => !p.endsWith('.captivate'))).toBe(true)
    expect(disk.files.has('/shows/old.captivate')).toBe(false)
  })

  it('merges the sibling .cfx fixture definitions after the load', async () => {
    const { fixtureLibrary, fixtureLibraryText } = demo()
    disk.files.set('/shows/a.cfx', fixtureLibraryText)
    const state = demoState()
    // Drop the fixture types from the dmx section so only the .cfx can supply them.
    state.dmx!.fixtureTypes = []
    state.dmx!.fixtureTypesByID = {}
    state.dmx!.universe = []
    applyProjectLoad({ state, config: getSaveConfig(state), filePath: '/shows/a.cap' })
    await vi.advanceTimersByTimeAsync(5)
    const ids = store.getState().dmx.present.fixtureTypes
    for (const f of fixtureLibrary) expect(ids).toContain(f.id)
  })

  it('a missing sibling .cfx is not an error', async () => {
    const state = demoState()
    expect(() => applyProjectLoad({ state, config: getSaveConfig(state), filePath: '/shows/nolib.cap' })).not.toThrow()
    await vi.advanceTimersByTimeAsync(5)
    expect(store.getState().gui.projectWorkspace.projectFilePath).toBe('/shows/nolib.cap')
  })

  it('without a file path (e.g. restoring a slot) the workspace is untouched', async () => {
    store.dispatch(setProjectWorkspace({ projectFilePath: '/shows/keep.cap', fixtureLibraryFilePath: '/shows/keep.cfx' }))
    const state = demoState()
    applyProjectLoad({ state, config: getSaveConfig(state) })
    expect(store.getState().gui.projectWorkspace.projectFilePath).toBe('/shows/keep.cap')
  })

  // The alert is opened BEFORE store.dispatch(applySave(...)), and applySave
  // resets gui.appDialog to null (sanitizeGuiTransientState), so the warning is
  // wiped before it can be seen (and its status-log entry is cleared too).
  it.fails('BUG-U2-15: the "Empty Project File" warning is still showing after the load completes', () => {
    const info: SaveInfo = {
      state: { light: { ids: [], byId: {}, active: '' } as any, dmx: { universe: [], fixtureTypes: [] } as any },
      config: config({ light: true, dmx: true }),
    }
    // Use the store's own sections so the load itself succeeds.
    info.state.light = { ...store.getState().control.present.light, ids: [], byId: {} } as any
    info.state.dmx = { ...store.getState().dmx.present, universe: [], fixtureTypes: [], fixtureTypesByID: {} } as any
    applyProjectLoad(info)
    expect(store.getState().gui.appDialog?.title).toBe('Empty Project File')
  })

  it('the empty-file warning is raised for an empty project (before the apply)', () => {
    const info: SaveInfo = { state: {}, config: config({ light: true, dmx: true }) }
    info.state.light = { ...store.getState().control.present.light, ids: [], byId: {} } as any
    info.state.dmx = { ...store.getState().dmx.present, universe: [], fixtureTypes: [], fixtureTypesByID: {} } as any
    const spy = vi.spyOn(store, 'dispatch')
    applyProjectLoad(info)
    const types = spy.mock.calls.map(([a]) => (a as { type?: string }).type)
    expect(types.some((t) => String(t).includes('showAppDialog'))).toBe(true)
    expect(types.indexOf('apply-save')).toBeGreaterThan(types.findIndex((t) => String(t).includes('showAppDialog')))
  })

  it('no empty-file warning for a normal project', () => {
    const state = demoState()
    applyProjectLoad({ state, config: getSaveConfig(state) })
    expect(store.getState().gui.appDialog).toBeNull()
  })

  it('selective load: only the ticked sections change', () => {
    const before = getCleanReduxState(store.getState())
    const state = demoState()
    applyProjectLoad({ state, config: config({ dmx: true }) })
    const after = getCleanReduxState(store.getState())
    expect(after.dmx.universe.length).toBe(state.dmx!.universe.length)
    expect(after.control.light).toEqual(before.control.light)
  })

  it('flushes the session snapshot (no project file autosave) so a crash right after load keeps the load', () => {
    autoSave(store)
    const state = demoState()
    applyProjectLoad({ state, config: getSaveConfig(state) })
    const slot = JSON.parse(localStorage.getItem('state-cache-0')!)
    expect(slot.data.state.dmx.universe.length).toBe(state.dmx!.universe.length)
  })

  it('control: a FULL load of a project file leaves its content equivalent after autosave rewrites it', async () => {
    disk.files.set('/shows/b.cap', JSON.stringify(demo().projectSave))
    autoSave(store)
    const state = demoState()
    applyProjectLoad({ state, config: getSaveConfig(state), filePath: '/shows/b.cap' })
    await vi.advanceTimersByTimeAsync(60_000)
    const onDisk = JSON.parse(disk.files.get('/shows/b.cap')!)
    expect(onDisk.state.dmx.universe.length).toBe(state.dmx!.universe.length)
    expect(onDisk.state.light.ids).toEqual(state.light!.ids)
  })

  // applyProjectLoad ends in flushAutoSave(), which clears the fingerprint and
  // writes the opened file at once: a v6 file is rewritten as v7 (plus
  // whatever load normalised or dropped, cf. BUG-D5) before the user changed
  // anything, and the original bytes are not kept anywhere. Either fix
  // satisfies this test: leave the file alone until there is an edit, or keep
  // a backup copy of the original first.
  it.fails('BUG-U7-09: opening an older-format project without editing it keeps the original bytes (in place or as a backup)', async () => {
    const original = JSON.stringify({ ...demo().projectSave, version: 6 }, null, 2)
    disk.files.set('/shows/old.cap', original)
    autoSave(store)
    const state = parseProjectSaveOrThrow(JSON.parse(original))
    applyProjectLoad({ state, config: getSaveConfig(state), filePath: '/shows/old.cap' })
    await vi.advanceTimersByTimeAsync(60_000)
    const keptSomewhere = [...disk.files.values()].includes(original)
    expect(keptSomewhere, 'original v6 bytes still on disk').toBe(true)
  })

  // The loaded file becomes the autosave target. After a selective load the
  // in-memory state is a mix of the file and the previous session, and the next
  // autosave (15 s, or immediately via flushAutoSave) writes that mix over the
  // file that was just opened, losing the sections that were unticked.
  it.fails('BUG-U2-12: a selective load does not rewrite the opened project file with the previous session\'s unticked sections', async () => {
    const original = JSON.stringify(demo().projectSave)
    disk.files.set('/shows/b.cap', original)
    autoSave(store)
    const state = demoState()
    applyProjectLoad({ state, config: config({ light: true }), filePath: '/shows/b.cap' })
    await vi.advanceTimersByTimeAsync(60_000)
    const onDisk = JSON.parse(disk.files.get('/shows/b.cap')!)
    expect(onDisk.state.dmx.universe.length).toBe(state.dmx!.universe.length)
  })
})

describe('reportProjectLoadError', () => {
  it('a plain error shows the Load Failed alert and leaves the project alone', () => {
    const before = JSON.stringify(getCleanReduxState(store.getState()))
    reportProjectLoadError(new SyntaxError('Unexpected end of JSON input'))
    expect(store.getState().gui.appDialog?.title).toBe('Load Failed')
    expect(store.getState().gui.appDialog?.message).toContain('Unexpected end of JSON input')
    expect(JSON.stringify(getCleanReduxState(store.getState()).control.light)).toBe(JSON.stringify(JSON.parse(before).control.light))
  })

  it('a non-Error rejection is reported generically', () => {
    reportProjectLoadError('weird')
    expect(store.getState().gui.appDialog?.message).toContain('Unknown load error')
  })

  // Intended: a file that cannot be loaded changes nothing. Today an
  // incompatible-format error resets the whole session to defaults (the user's
  // unsaved work is replaced).
  it.fails('BUG-U2-13: failing to load an incompatible/legacy file leaves the current session untouched', () => {
    const state = demoState()
    applyProjectLoad({ state, config: getSaveConfig(state) })
    const before = JSON.stringify(getCleanReduxState(store.getState()).dmx)
    reportProjectLoadError(new Error('Legacy save format detected. This version requires a new project start.'))
    expect(JSON.stringify(getCleanReduxState(store.getState()).dmx)).toBe(before)
  })

  // Project "open.cap" is open with file autosave on and a user edit already
  // saved (baseline = the bytes on disk). Then the user tries to open an old
  // Captivate 1 file. The failed load must not change the file on disk; today the
  // session is reset to defaults and the next autosave tick overwrites open.cap.
  async function openProjectWithSavedEdit() {
    autoSave(store)
    store.dispatch(setProjectWorkspace({ projectFilePath: '/shows/open.cap', fixtureLibraryFilePath: '/shows/open.cfx' }))
    setFileAutosaveEnabled(true, '/shows/open.cap', '/shows/open.cfx')
    store.dispatch(setActivePage('Mixer')) // an edit that differs from the defaults
    await vi.advanceTimersByTimeAsync(15_000) // autosave writes it
    const baseline = disk.files.get('/shows/open.cap')
    expect(JSON.parse(baseline!).state.gui.activePage).toBe('Mixer')
    return baseline!
  }
  const LEGACY_ERROR = new Error('Legacy save format detected. This version requires a new project start.')

  it('control: with no failed load, the project file stays exactly as autosave wrote it', async () => {
    const baseline = await openProjectWithSavedEdit()
    await vi.advanceTimersByTimeAsync(60_000)
    expect(disk.files.get('/shows/open.cap')).toBe(baseline)
  })

  it('control: an ordinary (non-incompatible) load error leaves the project file as it was', async () => {
    const baseline = await openProjectWithSavedEdit()
    reportProjectLoadError(new SyntaxError('Unexpected end of JSON input'))
    await vi.advanceTimersByTimeAsync(60_000)
    expect(disk.files.get('/shows/open.cap')).toBe(baseline)
  })

  it.fails('BUG-U2-13: failing to load a legacy file does not make autosave overwrite the project that is still open', async () => {
    const baseline = await openProjectWithSavedEdit()
    reportProjectLoadError(LEGACY_ERROR)
    await vi.advanceTimersByTimeAsync(60_000)
    expect(disk.files.get('/shows/open.cap')).toBe(baseline)
  })

  it.fails('BUG-C10: the Load Failed alert is still shown for an incompatible file after the user has used a control', () => {
    store.dispatch(setMaster(0.5)) // freezes the shared default scenes
    try {
      reportProjectLoadError(new Error('Unsupported save version 99 (expected 5–7).'))
    } catch {
      // defaultState() throws "Cannot assign to read only property"
    }
    expect(store.getState().gui.appDialog?.title).toBe('Load Failed')
  })
})
