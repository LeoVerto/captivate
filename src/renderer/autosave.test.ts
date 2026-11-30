/**
 * Renderer autosave (docs/PROJECTS.md "Autosave and recovery"):
 *  - session recovery in localStorage (`captivate.autosave` v4, min v3)
 *  - project-file autosave every 15 s when enabled + a path exists + state changed
 *  - quit flush with a 4 s timeout
 *  - BUG-D1: fallback-to-defaults at startup must never overwrite the last project
 *
 * Each test boots a fresh copy of the renderer modules (module state in
 * autosave.ts is global) against an in-memory project disk.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { installFakeProjectDisk, type FakeProjectDisk } from 'test/helpers/fakeProjectDisk'
import { parseVersionedProjectSave } from 'shared/save'

// Each test cold-imports the renderer modules (vi.resetModules); that can exceed 5 s under load.
vi.setConfig({ testTimeout: 30_000, hookTimeout: 30_000 })

const AUTOSAVE_KEY = 'state-cache-0'
const PROJECT = '/shows/last.cap'
const FIXTURES = '/shows/last.cfx'

async function boot() {
  vi.resetModules()
  const storeMod = await import('./redux/store')
  const autosave = await import('./autosave')
  const gui = await import('./redux/guiSlice')
  const control = await import('./redux/controlSlice')
  const defaults = (await import('./redux/defaultState')).default
  return { ...storeMod, autosave, gui, control, defaults }
}

type Booted = Awaited<ReturnType<typeof boot>>

function envelope(state: unknown, over: Record<string, unknown> = {}) {
  return { schema: 'captivate.autosave', version: 4, savedAt: Date.now(), state, ...over }
}

function seedAutosave(data: unknown, raw?: string) {
  localStorage.setItem(
    AUTOSAVE_KEY,
    raw ?? JSON.stringify({ dateStamp: Date.now(), data })
  )
}

/** Mirror src/renderer/index.tsx: restore, then adopt the last project path from app settings. */
function adoptLastProject(b: Booted, enabled = true) {
  b.store.dispatch(
    b.gui.setProjectWorkspace({ projectFilePath: PROJECT, fixtureLibraryFilePath: FIXTURES })
  )
  b.autosave.setFileAutosaveEnabled(enabled, PROJECT, FIXTURES)
}

/** A real user edit (so these tests do not depend on BUG-D1: "write with no change"). */
function userEdit(b: Booted, master = 0.55) {
  b.store.dispatch(b.control.setMaster(master))
}

let disk: FakeProjectDisk

beforeEach(() => {
  vi.useFakeTimers()
  vi.setSystemTime(new Date('2026-06-01T12:00:00Z'))
  vi.spyOn(console, 'warn').mockImplementation(() => undefined)
  disk = installFakeProjectDisk()
})
afterEach(() => vi.useRealTimers())

describe('autoSave(): restoring the session snapshot', () => {
  it('no snapshot: status "empty", store is the default state', async () => {
    const b = await boot()
    expect(b.autosave.autoSave(b.store)).toBe('empty')
    expect(b.autosave.getAutoSaveRestoreStatus()).toBe('empty')
    expect(b.store.getState().control.present.light.ids).toEqual(b.defaults().control.light.ids)
    b.autosave.stopAutoSave()
  })

  it('valid v4 snapshot: restored', async () => {
    const b = await boot()
    const s = b.defaults()
    s.control.master = 0.37
    seedAutosave(envelope(s))
    expect(b.autosave.autoSave(b.store)).toBe('restored')
    expect(b.store.getState().control.present.master).toBe(0.37)
    b.autosave.stopAutoSave()
  })

  it('v3 is still accepted (minimum supported)', async () => {
    const b = await boot()
    const s = b.defaults()
    s.control.master = 0.5
    seedAutosave(envelope(s, { version: 3 }))
    expect(b.autosave.autoSave(b.store)).toBe('restored')
    expect(b.store.getState().control.present.master).toBe(0.5)
    b.autosave.stopAutoSave()
  })

  it.each([
    ['version 2 (too old)', { version: 2 }],
    ['version 5 (too new)', { version: 5 }],
    ['wrong schema', { schema: 'captivate.project' }],
    ['non-numeric version', { version: 'four' }],
    ['no schema', { schema: undefined }],
  ])('%s: incompatible, falls back to defaults', async (_n, over) => {
    const b = await boot()
    const s = b.defaults()
    s.control.master = 0.11
    seedAutosave(envelope(s, over))
    expect(b.autosave.autoSave(b.store)).toBe('incompatible')
    expect(b.store.getState().control.present.master).toBe(1)
    b.autosave.stopAutoSave()
  })

  it.each([
    ['state missing', { state: undefined }],
    ['state null', { state: null }],
    ['state a string', { state: 'x' }],
  ])('%s: incompatible', async (_n, over) => {
    const b = await boot()
    seedAutosave(envelope({}, over))
    expect(b.autosave.autoSave(b.store)).toBe('incompatible')
    b.autosave.stopAutoSave()
  })

  it.each([
    ['not JSON', '{not json'],
    ['truncated', '{"dateStamp":1,"data":{"schema":"captivate.autosave","ver'],
    ['empty string', ''],
  ])('corrupt slot (%s): never throws, status incompatible, defaults loaded', async (_n, raw) => {
    const b = await boot()
    seedAutosave(null, raw)
    expect(b.autosave.autoSave(b.store)).toBe('incompatible')
    expect(b.store.getState().control.present.master).toBe(1)
    expect(b.store.getState().control.present.light.ids.length).toBeGreaterThan(0)
    b.autosave.stopAutoSave()
  })

  it('data = null / primitive in the envelope: incompatible', async () => {
    const b = await boot()
    seedAutosave(null)
    expect(b.autosave.autoSave(b.store)).toBe('empty') // loadLatest() === null => "empty"
    b.autosave.stopAutoSave()
    const c = await boot()
    seedAutosave(42)
    expect(c.autosave.autoSave(c.store)).toBe('incompatible')
    c.autosave.stopAutoSave()
  })

  it('migrates legacy fixture discriminators in dmx on restore', async () => {
    const b = await boot()
    const s = b.defaults()
    const typeId = s.dmx.fixtureTypes[0]!
    const ft = s.dmx.fixtureTypesByID[typeId]!
    const raw = JSON.parse(JSON.stringify(envelope(s)))
    raw.state.dmx.fixtureTypesByID[typeId] = {
      ...ft,
      channels: [{ type: 'fxTrigger', name: 'T', off: 0, on: 255 }],
    }
    seedAutosave(raw)
    expect(b.autosave.autoSave(b.store)).toBe('restored')
    const restored = b.store.getState().dmx.present.fixtureTypesByID[typeId]!
    expect(restored.channels[0]!.type).toBe('fxtrTrigger')
    b.autosave.stopAutoSave()
  })

  it('does not restore transient UI (dialogs, status log) from a snapshot', async () => {
    const b = await boot()
    const s = b.defaults()
    s.gui = { ...s.gui, settingsOpen: true, aboutOpen: true, statusMessages: [{ id: 1 } as any] }
    seedAutosave(envelope(s))
    b.autosave.autoSave(b.store)
    const gui = b.store.getState().gui
    expect(gui.settingsOpen).toBe(false)
    expect(gui.aboutOpen).toBe(false)
    expect(gui.statusMessages).toEqual([])
    b.autosave.stopAutoSave()
  })

  // SAFE-1: atmospherics always load disarmed, whatever was persisted.
  it.fails('BUG-S2: a snapshot saved while atmospherics were armed restores disarmed (SAFE-1)', async () => {
    const b = await boot()
    const s = b.defaults()
    const atmos = s.control.device.connectionSettings.atmos
    atmos.armed = true
    atmos.allowPyro = true
    seedAutosave(envelope(s))
    b.autosave.autoSave(b.store)
    const restored = b.store.getState().control.present.device.connectionSettings.atmos
    expect(restored.armed).toBe(false)
    expect(restored.allowPyro).toBe(false)
    b.autosave.stopAutoSave()
  })
})

describe('autoSave(): periodic localStorage snapshots', () => {
  it('writes a v4 captivate.autosave envelope every 5 s that restores to the same state', async () => {
    const b = await boot()
    b.autosave.autoSave(b.store)
    b.store.dispatch(b.control.setMaster(0.42))
    vi.advanceTimersByTime(5000)
    const slot0 = JSON.parse(localStorage.getItem(AUTOSAVE_KEY)!)
    expect(slot0.data.schema).toBe('captivate.autosave')
    expect(slot0.data.version).toBe(4)
    expect(slot0.data.state.control.master).toBe(0.42)
    b.autosave.stopAutoSave()

    const c = await boot()
    expect(c.autosave.autoSave(c.store)).toBe('restored')
    expect(c.store.getState().control.present.master).toBe(0.42)
    c.autosave.stopAutoSave()
  })

  // Two timestamps defeat AutoSavedVal's dedupe: its own `dateStamp` and the
  // envelope's `savedAt` (createVersionedAutoSaveState). An idle session (no
  // project file, so session snapshots are on) rewrites the whole state every
  // 5 s and the history slots fill with copies of the same state.
  it.fails('BUG-U7-08: an idle session does not rewrite the session snapshot every 5 s', async () => {
    const b = await boot()
    b.autosave.autoSave(b.store)
    b.store.dispatch(b.control.setMaster(0.42))
    vi.advanceTimersByTime(5000)
    const setItem = vi.spyOn(Storage.prototype, 'setItem')
    vi.advanceTimersByTime(3 * 5000)
    expect(setItem.mock.calls.filter(([k]) => k === AUTOSAVE_KEY)).toHaveLength(0)
    b.autosave.stopAutoSave()
  })
})

describe('getSaveSlots', () => {
  it('is empty before autoSave() has run', async () => {
    const b = await boot()
    expect(b.autosave.getSaveSlots()).toEqual([])
  })

  it('lists older snapshots (skipping the two newest) and applies one', async () => {
    const b = await boot()
    b.autosave.autoSave(b.store)
    for (let i = 1; i <= 6; i++) {
      b.store.dispatch(b.control.setMaster(i / 10))
      vi.advanceTimersByTime(5000)
    }
    const slots = b.autosave.getSaveSlots()
    expect(slots.length).toBeGreaterThan(0)
    expect(slots[0]!.timePassed).toMatch(/secs|mins|hours/)
    const before = b.store.getState().control.present.master
    slots[0]!.apply()
    expect(b.store.getState().control.present.master).not.toBe(before)
    b.autosave.stopAutoSave()
  })

  it('skips incompatible slots instead of failing', async () => {
    const b = await boot()
    b.autosave.autoSave(b.store)
    for (let i = 0; i < 6; i++) {
      vi.advanceTimersByTime(5000)
    }
    localStorage.setItem(
      'state-cache-3',
      JSON.stringify({ dateStamp: Date.now(), data: { schema: 'nope', version: 1, state: {} } })
    )
    expect(() => b.autosave.getSaveSlots()).not.toThrow()
    b.autosave.stopAutoSave()
  })

  // BUG-C4: the error screen's recovery list calls this; one corrupt slot kills it.
  it.fails('BUG-C4: one corrupt slot does not make getSaveSlots throw', async () => {
    const b = await boot()
    b.autosave.autoSave(b.store)
    for (let i = 0; i < 6; i++) {
      vi.advanceTimersByTime(5000)
    }
    localStorage.setItem('state-cache-3', '{corrupt')
    expect(() => b.autosave.getSaveSlots()).not.toThrow()
    b.autosave.stopAutoSave()
  })

  it.fails('BUG-C4: the intact slots are still offered next to a corrupt one', async () => {
    const b = await boot()
    b.autosave.autoSave(b.store)
    for (let i = 0; i < 12; i++) {
      vi.advanceTimersByTime(5000)
    }
    const intact = b.autosave.getSaveSlots().length
    localStorage.setItem('state-cache-3', '{corrupt')
    let after = -1
    try {
      after = b.autosave.getSaveSlots().length
    } catch {
      // throws today
    }
    expect(after).toBe(intact - 1)
    b.autosave.stopAutoSave()
  })
})

describe('restoring an autosave slot and the atmospherics E-STOP', () => {
  async function bootWithRing() {
    const b = await boot()
    b.autosave.autoSave(b.store)
    for (let i = 1; i <= 6; i++) {
      b.store.dispatch(b.control.setMaster(i / 10))
      vi.advanceTimersByTime(5000)
    }
    return b
  }

  it('control: restoring a slot restores that snapshot (master changes)', async () => {
    const b = await bootWithRing()
    const slots = b.autosave.getSaveSlots()
    expect(slots.length).toBeGreaterThan(0)
    const before = b.store.getState().control.present.master
    slots[0]!.apply()
    expect(b.store.getState().control.present.master).not.toBe(before)
    b.autosave.stopAutoSave()
  })

  // SAFETY-SPEC SAFE-1: "E-STOP is never cleared by a load". Slots are older
  // snapshots, taken before the E-STOP was engaged, so applying one lifts it.
  it.fails('BUG-U2-10: restoring an autosave slot does not clear an engaged atmospherics E-STOP', async () => {
    const b = await bootWithRing()
    b.store.dispatch(b.control.setAtmosEStop(true))
    expect(b.store.getState().control.present.device.connectionSettings.atmos.emergencyStop).toBe(true)
    b.autosave.getSaveSlots()[0]!.apply()
    expect(b.store.getState().control.present.device.connectionSettings.atmos.emergencyStop).toBe(true)
    b.autosave.stopAutoSave()
  })
})

describe('project-file autosave (every 15 s)', () => {
  async function bootRunning() {
    const b = await boot()
    b.autosave.autoSave(b.store)
    return b
  }

  it('writes the .cap and sibling .cfx after 15 s when enabled with a path and the user edited', async () => {
    const b = await bootRunning()
    adoptLastProject(b)
    userEdit(b)
    await vi.advanceTimersByTimeAsync(14_999)
    expect(disk.writes).toHaveLength(0)
    await vi.advanceTimersByTimeAsync(1)
    expect(disk.writtenPaths()).toEqual([PROJECT, FIXTURES])
    const cap = parseVersionedProjectSave(JSON.parse(disk.writesTo(PROJECT)[0]!))
    expect(cap.compatible).toBe(true)
    expect(cap.save!.light!.ids.length).toBeGreaterThan(0)
    // The default project has no fixture types, so the sibling library is a valid but empty
    // `captivate.fixture-library` (which parseFixtureLibrary rejects: BUG-U2-03).
    expect(JSON.parse(disk.writesTo(FIXTURES)[0]!)).toMatchObject({ schema: 'captivate.fixture-library', fixtures: [] })
    b.autosave.stopAutoSave()
  })

  it('never writes when file autosave is disabled', async () => {
    const b = await bootRunning()
    adoptLastProject(b, false)
    await vi.advanceTimersByTimeAsync(120_000)
    expect(disk.writes).toHaveLength(0)
    b.autosave.stopAutoSave()
  })

  it('never writes without a project path', async () => {
    const b = await bootRunning()
    b.autosave.setFileAutosaveEnabled(true, null, null)
    await vi.advanceTimersByTimeAsync(120_000)
    expect(disk.writes).toHaveLength(0)
    b.autosave.stopAutoSave()
  })

  it('skips the write while the state is unchanged, writes again after a change', async () => {
    const b = await bootRunning()
    adoptLastProject(b)
    userEdit(b)
    await vi.advanceTimersByTimeAsync(15_000)
    const first = disk.writes.length
    expect(first).toBe(2)
    await vi.advanceTimersByTimeAsync(45_000)
    expect(disk.writes.length).toBe(first)
    b.store.dispatch(b.control.setMaster(0.2))
    await vi.advanceTimersByTimeAsync(15_000)
    expect(disk.writes.length).toBe(first + 2)
    const cap = parseVersionedProjectSave(JSON.parse(disk.writesTo(PROJECT).slice(-1)[0]!))
    expect(cap.compatible).toBe(true)
    b.autosave.stopAutoSave()
  })

  it('a legacy .captivate path is written as .cap (+ .cfx sibling)', async () => {
    const b = await bootRunning()
    b.store.dispatch(
      b.gui.setProjectWorkspace({ projectFilePath: '/shows/old.captivate', fixtureLibraryFilePath: null })
    )
    b.autosave.setFileAutosaveEnabled(true, '/shows/old.captivate', null)
    userEdit(b)
    await vi.advanceTimersByTimeAsync(15_000)
    expect(disk.writtenPaths()).toEqual(['/shows/old.cap', '/shows/old.cfx'])
    expect(b.store.getState().gui.projectWorkspace).toEqual({
      projectFilePath: '/shows/old.cap',
      fixtureLibraryFilePath: '/shows/old.cfx',
    })
    b.autosave.stopAutoSave()
  })

  it('while it owns persistence, localStorage snapshots are paused', async () => {
    const b = await bootRunning()
    adoptLastProject(b)
    await vi.advanceTimersByTimeAsync(60_000)
    expect(localStorage.getItem(AUTOSAVE_KEY)).toBeNull()
    b.autosave.setFileAutosaveEnabled(false)
    await vi.advanceTimersByTimeAsync(5_000)
    expect(localStorage.getItem(AUTOSAVE_KEY)).not.toBeNull()
    b.autosave.stopAutoSave()
  })

  it('disabling stops the timer', async () => {
    const b = await bootRunning()
    adoptLastProject(b)
    b.autosave.setFileAutosaveEnabled(false)
    await vi.advanceTimersByTimeAsync(60_000)
    expect(disk.writes).toHaveLength(0)
    b.autosave.stopAutoSave()
  })

  it('a failing write is swallowed and retried on the next tick (fingerprint not advanced)', async () => {
    const b = await bootRunning()
    adoptLastProject(b)
    userEdit(b)
    disk.failWrites()
    await vi.advanceTimersByTimeAsync(15_000)
    expect(disk.writes).toHaveLength(0)
    disk.failWrites(null)
    await vi.advanceTimersByTimeAsync(15_000)
    expect(disk.writtenPaths()).toEqual([PROJECT, FIXTURES])
    b.autosave.stopAutoSave()
  })

  it('stopAutoSave() stops file writes; startAutoSave() restarts them', async () => {
    const b = await bootRunning()
    adoptLastProject(b)
    b.autosave.stopAutoSave()
    await vi.advanceTimersByTimeAsync(60_000)
    expect(disk.writes).toHaveLength(0)
    userEdit(b)
    b.autosave.startAutoSave()
    await vi.advanceTimersByTimeAsync(15_000)
    expect(disk.writes.length).toBe(2)
    b.autosave.stopAutoSave()
  })

  it('a project write is not interleaved with a second one (single in-flight)', async () => {
    const b = await bootRunning()
    adoptLastProject(b)
    disk.hangWrites()
    await vi.advanceTimersByTimeAsync(15_000)
    b.store.dispatch(b.control.setMaster(0.9))
    await vi.advanceTimersByTimeAsync(60_000)
    disk.hangWrites(false)
    expect(disk.writes).toHaveLength(0)
    b.autosave.stopAutoSave()
  })
})

describe('BUG-D1: startup fallbacks must not overwrite the last project file', () => {
  const PRECIOUS = JSON.stringify({ schema: 'captivate.project', version: 7, savedAt: 1, state: { precious: true } })

  async function startup(seed: (b: Booted) => void) {
    disk = installFakeProjectDisk({ [PROJECT]: PRECIOUS })
    const b = await boot()
    seed(b)
    const status = b.autosave.autoSave(b.store)
    adoptLastProject(b) // fetchAppSettings().then(...) in index.tsx
    return { b, status }
  }

  it.fails('BUG-D1: no autosave snapshot ("empty") + file autosave on: project file is not overwritten with defaults', async () => {
    const { b, status } = await startup(() => undefined)
    expect(status).toBe('empty')
    await vi.advanceTimersByTimeAsync(60_000)
    expect(disk.writesTo(PROJECT)).toEqual([])
    expect(disk.files.get(PROJECT)).toBe(PRECIOUS)
    b.autosave.stopAutoSave()
  })

  it.fails('BUG-D1: corrupt autosave snapshot + file autosave on: project file is not overwritten with defaults', async () => {
    const { b, status } = await startup(() => seedAutosave(null, '{truncated'))
    expect(status).toBe('incompatible')
    await vi.advanceTimersByTimeAsync(60_000)
    expect(disk.files.get(PROJECT)).toBe(PRECIOUS)
    b.autosave.stopAutoSave()
  })

  it.fails('BUG-D1: incompatible autosave snapshot + file autosave on: project file is not overwritten', async () => {
    const { b, status } = await startup(() => seedAutosave(envelope({}, { version: 99 })))
    expect(status).toBe('incompatible')
    await vi.advanceTimersByTimeAsync(60_000)
    expect(disk.files.get(PROJECT)).toBe(PRECIOUS)
    b.autosave.stopAutoSave()
  })

  it.fails('BUG-D1: quitting within 15 s of a defaults fallback does not write the defaults over the project', async () => {
    const { b } = await startup(() => undefined)
    const result = await b.autosave.flushAutoSaveForQuit()
    expect(result).toBe('ok')
    expect(disk.files.get(PROJECT)).toBe(PRECIOUS)
    b.autosave.stopAutoSave()
  })

  // The worse variant: no corruption needed. File autosave pauses the
  // localStorage ring (AutoSavedVal.pausePeriodicWrites), so after a crash
  // slot 0 is only as new as the moment file autosave took over. On the next
  // launch that stale snapshot is restored, the last project path is adopted
  // and the 15 s timer writes the stale state over the NEWER project file.
  it.fails('BUG-D1: after a crash, a stale session slot does not overwrite the newer project file', async () => {
    disk = installFakeProjectDisk()
    const activePageOnDisk = () => JSON.parse(disk.files.get(PROJECT)!).state.gui.activePage

    // --- launch 1: session recovery ring running, then the user's project takes over
    const first = await boot()
    first.autosave.autoSave(first.store)
    first.store.dispatch(first.gui.setActivePage('Universe'))
    await vi.advanceTimersByTimeAsync(5_000) // slot 0 = "Universe"
    adoptLastProject(first) // saved/loaded a project: file autosave owns persistence, ring paused
    first.store.dispatch(first.gui.setActivePage('Mixer')) // newer edit
    await vi.advanceTimersByTimeAsync(15_000)
    expect(activePageOnDisk()).toBe('Mixer')
    await vi.advanceTimersByTimeAsync(60_000)
    expect(JSON.parse(localStorage.getItem(AUTOSAVE_KEY)!).data.state.gui.activePage).toBe('Universe') // stale
    first.autosave.stopAutoSave() // crash: no quit flush

    // --- launch 2
    const second = await boot()
    expect(second.autosave.autoSave(second.store)).toBe('restored')
    adoptLastProject(second)
    await vi.advanceTimersByTimeAsync(60_000)
    second.autosave.stopAutoSave()
    expect(activePageOnDisk()).toBe('Mixer')
  })

  it('control for the crash scenario: with no restart the newer project file stays as written', async () => {
    disk = installFakeProjectDisk()
    const first = await boot()
    first.autosave.autoSave(first.store)
    adoptLastProject(first)
    first.store.dispatch(first.gui.setActivePage('Mixer'))
    await vi.advanceTimersByTimeAsync(60_000)
    first.autosave.stopAutoSave()
    expect(JSON.parse(disk.files.get(PROJECT)!).state.gui.activePage).toBe('Mixer')
  })

  it('control: after the user explicitly changes something, the project file IS written', async () => {
    const { b } = await startup(() => undefined)
    b.store.dispatch(b.control.setMaster(0.3))
    await vi.advanceTimersByTimeAsync(15_000)
    expect(disk.writesTo(PROJECT)).toHaveLength(1)
    b.autosave.stopAutoSave()
  })
})

describe('flushAutoSaveForQuit', () => {
  it('without a project path: flushes the session snapshot only', async () => {
    const b = await boot()
    b.autosave.autoSave(b.store)
    b.store.dispatch(b.control.setMaster(0.61))
    await expect(b.autosave.flushAutoSaveForQuit()).resolves.toBe('ok')
    expect(JSON.parse(localStorage.getItem(AUTOSAVE_KEY)!).data.state.control.master).toBe(0.61)
    expect(disk.writes).toHaveLength(0)
  })

  it('with a project path: writes .cap + .cfx and also flushes the session snapshot', async () => {
    const b = await boot()
    b.autosave.autoSave(b.store)
    adoptLastProject(b)
    b.store.dispatch(b.control.setMaster(0.7))
    await expect(b.autosave.flushAutoSaveForQuit()).resolves.toBe('ok')
    expect(disk.writtenPaths()).toEqual([PROJECT, FIXTURES])
    expect(JSON.parse(localStorage.getItem(AUTOSAVE_KEY)!).data.state.control.master).toBe(0.7)
    b.autosave.stopAutoSave()
  })

  it('stops the periodic file autosave so it cannot fire during shutdown', async () => {
    const b = await boot()
    b.autosave.autoSave(b.store)
    adoptLastProject(b)
    await b.autosave.flushAutoSaveForQuit()
    const n = disk.writes.length
    b.store.dispatch(b.control.setMaster(0.1))
    await vi.advanceTimersByTimeAsync(60_000)
    expect(disk.writes.length).toBe(n)
  })

  it('returns "error" when the write fails', async () => {
    const b = await boot()
    b.autosave.autoSave(b.store)
    adoptLastProject(b)
    disk.failWrites()
    await expect(b.autosave.flushAutoSaveForQuit()).resolves.toBe('error')
    b.autosave.stopAutoSave()
  })

  it('returns "timeout" after 4 s (default) when the write hangs', async () => {
    const b = await boot()
    b.autosave.autoSave(b.store)
    adoptLastProject(b)
    disk.hangWrites()
    let result: string | null = null
    void b.autosave.flushAutoSaveForQuit().then((r) => (result = r))
    await vi.advanceTimersByTimeAsync(3_999)
    expect(result).toBeNull()
    await vi.advanceTimersByTimeAsync(1)
    expect(result).toBe('timeout')
  })

  // writeWorkspaceFilesSilent waits at most 3 s for an in-flight autosave
  // write, then returns without writing and without an error, so the quit
  // flush reports 'ok' and the app quits believing the edit was saved.
  it.fails('BUG-U7-06: with an autosave write stuck in flight, the quit flush does not report "ok"', async () => {
    const b = await boot()
    b.autosave.autoSave(b.store)
    adoptLastProject(b)
    userEdit(b, 0.3)
    disk.hangWrites()
    await vi.advanceTimersByTimeAsync(15_000) // the tick's write starts and never finishes
    userEdit(b, 0.8)
    let result: string | null = null
    void b.autosave.flushAutoSaveForQuit().then((r) => (result = r))
    await vi.advanceTimersByTimeAsync(4_000)
    expect(disk.writes, 'nothing ever reached the disk').toHaveLength(0)
    expect(result).not.toBeNull()
    expect(result).not.toBe('ok')
    b.autosave.stopAutoSave()
  })

  it('control: with no autosave write in flight, a hanging quit write still reports "timeout"', async () => {
    const b = await boot()
    b.autosave.autoSave(b.store)
    adoptLastProject(b)
    userEdit(b, 0.8)
    disk.hangWrites()
    let result: string | null = null
    void b.autosave.flushAutoSaveForQuit().then((r) => (result = r))
    await vi.advanceTimersByTimeAsync(4_000)
    expect(result).toBe('timeout')
    b.autosave.stopAutoSave()
  })

  it('honours a custom timeout', async () => {
    const b = await boot()
    b.autosave.autoSave(b.store)
    adoptLastProject(b)
    disk.hangWrites()
    let result: string | null = null
    void b.autosave.flushAutoSaveForQuit(500).then((r) => (result = r))
    await vi.advanceTimersByTimeAsync(500)
    expect(result).toBe('timeout')
  })
})

describe('flushAutoSave (manual save / load)', () => {
  it('without file autosave: forces a localStorage snapshot', async () => {
    const b = await boot()
    b.autosave.autoSave(b.store)
    b.store.dispatch(b.control.setMaster(0.25))
    b.autosave.flushAutoSave()
    expect(JSON.parse(localStorage.getItem(AUTOSAVE_KEY)!).data.state.control.master).toBe(0.25)
    b.autosave.stopAutoSave()
  })

  it('with file autosave enabled in settings and a project path: writes the project files now', async () => {
    const b = await boot()
    b.autosave.autoSave(b.store)
    adoptLastProject(b)
    b.store.dispatch(b.gui.setAppSettings({ ...b.store.getState().gui.appSettings, autosaveEnabled: true }))
    b.autosave.flushAutoSave()
    await vi.advanceTimersByTimeAsync(1)
    expect(disk.writtenPaths()).toEqual([PROJECT, FIXTURES])
    b.autosave.stopAutoSave()
  })
})
