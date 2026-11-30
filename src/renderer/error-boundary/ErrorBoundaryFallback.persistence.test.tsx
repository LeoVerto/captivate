/**
 * Persistence side of the error screen (the rendering / recovery-list tests
 * live in ErrorBoundaryFallback.test.tsx): it must never lead to the open
 * project file being overwritten (BUG-D2).
 *
 * Each test boots fresh copies of the renderer modules, because autosave.ts
 * keeps its fingerprint / timers / project path in module state.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act } from '@testing-library/react'
import { renderWithProviders } from 'test/helpers/renderWithProviders'
import { installFakeProjectDisk, type FakeProjectDisk } from 'test/helpers/fakeProjectDisk'

// Each test cold-imports the renderer modules (vi.resetModules); that can exceed 5 s under load.
vi.setConfig({ testTimeout: 30_000, hookTimeout: 30_000 })

const PROJECT = '/shows/last.cap'
const FIXTURES = '/shows/last.cfx'

let disk: FakeProjectDisk

async function boot() {
  vi.resetModules()
  const storeMod = await import('renderer/redux/store')
  const autosave = await import('renderer/autosave')
  const gui = await import('renderer/redux/guiSlice')
  const Fallback = (await import('./ErrorBoundaryFallback')).default
  return { ...storeMod, autosave, gui, Fallback }
}
type Booted = Awaited<ReturnType<typeof boot>>

beforeEach(() => {
  vi.useFakeTimers()
  vi.setSystemTime(new Date('2026-06-01T12:00:00Z'))
  vi.spyOn(console, 'error').mockImplementation(() => undefined)
  disk = installFakeProjectDisk()
})

/**
 * A project that is open with file autosave on, with a user edit already
 * saved. Returns the exact bytes on disk (the baseline the tests protect).
 */
async function openProjectWithSavedEdit(b: Booted): Promise<string> {
  b.autosave.autoSave(b.store)
  b.store.dispatch(b.gui.setProjectWorkspace({ projectFilePath: PROJECT, fixtureLibraryFilePath: FIXTURES }))
  b.autosave.setFileAutosaveEnabled(true, PROJECT, FIXTURES)
  b.store.dispatch(b.gui.setActivePage('Mixer')) // an edit that differs from the defaults
  await vi.advanceTimersByTimeAsync(15_000) // autosave writes it
  const baseline = disk.files.get(PROJECT)
  expect(baseline).toBeDefined()
  expect(JSON.parse(baseline!).state.gui.activePage).toBe('Mixer')
  return baseline!
}

function mountFallback(b: Booted) {
  return renderWithProviders(<b.Fallback error={new Error('x')} resetErrorBoundary={() => undefined} />)
}

describe('ErrorBoundaryFallback persistence', () => {
  afterEach(() => vi.useRealTimers())

  it('pauses file autosave while the error screen is up and resumes after it unmounts', async () => {
    const b = await boot()
    await openProjectWithSavedEdit(b)
    const writesBefore = disk.writes.length
    const view = mountFallback(b)
    b.store.dispatch(b.gui.setActivePage('Universe')) // state changes while the error screen is showing
    await vi.advanceTimersByTimeAsync(60_000)
    expect(disk.writes.length).toBe(writesBefore) // nothing written while broken
    view.unmount()
    await vi.advanceTimersByTimeAsync(15_000)
    expect(disk.writes.length).toBeGreaterThan(writesBefore) // and autosave is back afterwards
    b.autosave.stopAutoSave()
  })

  it('control: showing and dismissing the error screen without clicking anything leaves the project file as it was', async () => {
    const b = await boot()
    const baseline = await openProjectWithSavedEdit(b)
    const view = mountFallback(b)
    view.unmount()
    await vi.advanceTimersByTimeAsync(60_000)
    expect(disk.files.get(PROJECT)).toBe(baseline)
    b.autosave.stopAutoSave()
  })

  // BUG-D2: "Restart from defaults" dispatches resetState(initState()) and the
  // fallback's unmount cleanup restarts file autosave, so the next 15 s tick
  // writes the empty project over the project that was open when it crashed.
  it.fails('BUG-D2: "Restart from defaults" does not overwrite the open project file', async () => {
    const b = await boot()
    const baseline = await openProjectWithSavedEdit(b)
    const view = mountFallback(b)
    act(() => {
      view.getByText('Restart from defaults').click()
    })
    view.unmount() // the boundary re-renders its children
    await vi.advanceTimersByTimeAsync(60_000)
    expect(disk.files.get(PROJECT)).toBe(baseline)
    b.autosave.stopAutoSave()
  })

  it.fails('BUG-D2: after "Restart from defaults" no write at all reaches the project path', async () => {
    const b = await boot()
    await openProjectWithSavedEdit(b)
    const writesToProject = disk.writesTo(PROJECT).length
    const view = mountFallback(b)
    act(() => {
      view.getByText('Restart from defaults').click()
    })
    view.unmount()
    await vi.advanceTimersByTimeAsync(60_000)
    expect(disk.writesTo(PROJECT).length).toBe(writesToProject)
    b.autosave.stopAutoSave()
  })
})
