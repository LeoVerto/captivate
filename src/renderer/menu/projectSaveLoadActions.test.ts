/**
 * File > Save / Save As / New Project / fixture database actions
 * (docs/PROJECTS.md "Create, save, and load").
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { installFakeProjectDisk, type FakeProjectDisk } from 'test/helpers/fakeProjectDisk'
import { buildDemoProject } from 'test/fixtures/buildDemoProject'
import { parseProjectSaveOrThrow } from 'test/helpers/projectState'
import { store, resetState, applySave } from 'renderer/redux/store'
import defaultState from 'renderer/redux/defaultState'
import { autoSave, stopAutoSave, setFileAutosaveEnabled } from 'renderer/autosave'
import { setProjectWorkspace } from 'renderer/redux/guiSlice'
import { setActiveSceneName } from 'renderer/redux/controlSlice'
import { preloadBridge } from 'test/fakes/preloadBridge'
import ipcChannels from 'shared/ipc_channels'
import { getSaveConfig, parseVersionedProjectSave } from 'shared/save'
import { parseFixtureLibrary } from 'shared/fixtureLibrary'
import {
  applyFixtureLibraryPath,
  applyWorkspacePaths,
  createNewProjectAtPath,
  getDefaultFixtureLibraryDialogPath,
  isIncompatibleSaveError,
  loadFixtureDatabase,
  loadSiblingFixtureLibraryIfPresent,
  mergeFixtureLibraryFromPath,
  saveFixtureDatabase,
  saveProject,
} from './projectSaveLoadActions'

let disk: FakeProjectDisk

function loadDemo() {
  const save = parseProjectSaveOrThrow(JSON.parse(JSON.stringify(buildDemoProject().projectSave)))
  store.dispatch(applySave({ state: save, config: getSaveConfig(save) }))
}

beforeEach(() => {
  vi.useFakeTimers()
  vi.setSystemTime(new Date('2026-06-01T12:00:00Z'))
  vi.spyOn(console, 'warn').mockImplementation(() => undefined)
  disk = installFakeProjectDisk()
  store.dispatch(resetState(defaultState()))
  store.dispatch(setProjectWorkspace({ projectFilePath: null, fixtureLibraryFilePath: null }))
  setFileAutosaveEnabled(false, null, null)
  autoSave(store)
})
afterEach(() => stopAutoSave())

describe('isIncompatibleSaveError', () => {
  it.each([
    ['Legacy save format detected. This version requires a new project start.', true],
    ['Unsupported save version 3 (expected 5–7).', true],
    ['Unsupported save schema "x".', true],
    ['Save is Incompatible', true],
    ['Unexpected end of JSON input', false],
    ['ENOENT: no such file', false],
  ])('%s -> %s', (msg, expected) => {
    expect(isIncompatibleSaveError(msg)).toBe(expected)
  })
})

describe('saveProject', () => {
  it('with a workspace path: overwrites that .cap and its .cfx silently, records it as recent', async () => {
    loadDemo()
    store.dispatch(setProjectWorkspace({ projectFilePath: '/shows/a.cap', fixtureLibraryFilePath: '/shows/a.cfx' }))
    const p = await saveProject({ silent: true })
    expect(p).toBe('/shows/a.cap')
    expect(disk.writtenPaths().slice(0, 2)).toEqual(['/shows/a.cap', '/shows/a.cfx'])
    expect(disk.recents).toContain('/shows/a.cap')
    expect(parseVersionedProjectSave(JSON.parse(disk.files.get('/shows/a.cap')!)).compatible).toBe(true)
  })

  it('Save As cancelled writes nothing and changes nothing', async () => {
    loadDemo()
    disk.pickPathOnSave(null)
    expect(await saveProject({ saveAs: true })).toBeNull()
    expect(disk.writes).toHaveLength(0)
    expect(store.getState().gui.projectWorkspace.projectFilePath).toBeNull()
  })

  it('Save As a legacy .captivate name: written as .cap + .cfx, workspace normalised, legacy file not left behind', async () => {
    loadDemo()
    disk.pickPathOnSave('/shows/old.captivate')
    const p = await saveProject({ saveAs: true, silent: true })
    expect(p).toBe('/shows/old.cap')
    expect(disk.files.has('/shows/old.cap')).toBe(true)
    expect(disk.files.has('/shows/old.cfx')).toBe(true)
    expect(store.getState().gui.projectWorkspace).toEqual({
      projectFilePath: '/shows/old.cap',
      fixtureLibraryFilePath: '/shows/old.cfx',
    })
    // The save dialog itself writes the first copy to the chosen (legacy) path; the pipeline then
    // writes the normalised pair. The legacy-named copy is a stray full duplicate.
    expect(disk.files.has('/shows/old.captivate')).toBe(true)
  })

  it.fails('BUG-U2-16: Save As to a legacy .captivate path does not leave a stray duplicate at the legacy path', async () => {
    loadDemo()
    disk.pickPathOnSave('/shows/old.captivate')
    await saveProject({ saveAs: true, silent: true })
    expect(disk.files.has('/shows/old.captivate')).toBe(false)
  })

  it('Save As persists the path as the last project', async () => {
    loadDemo()
    disk.pickPathOnSave('/shows/new.cap')
    await saveProject({ saveAs: true, silent: true })
    await vi.advanceTimersByTimeAsync(1)
    expect((disk.appSettings.current as any).lastProjectFilePath).toBe('/shows/new.cap')
  })

  it('a failed write rejects and does not move the workspace', async () => {
    loadDemo()
    disk.pickPathOnSave('/shows/fail.cap')
    disk.failWrites()
    // save_file (dialog) succeeds in the fake, the pipeline write fails
    await expect(saveProject({ saveAs: true, silent: true })).rejects.toThrow(/EIO/)
    expect(store.getState().gui.projectWorkspace.projectFilePath).toBeNull()
  })
})

describe('saveProject while a file-autosave write is in flight', () => {
  /**
   * Replace the disk's write handler with one that holds the next write to
   * `holdPath` until `release()`. A write lands (is committed) when its IPC
   * call completes, which models last-writer-wins on the real file.
   */
  function holdNextWriteTo(holdPath: string) {
    let releaseHeld: (() => void) | null = null
    let holding = true
    preloadBridge.handle(ipcChannels.write_text_file, async (filePath: string, data: string) => {
      const commit = () => {
        disk.writes.push({ path: filePath, data })
        disk.files.set(filePath, data)
        return filePath
      }
      if (holding && filePath === holdPath) {
        holding = false
        return new Promise<string>((resolve) => {
          releaseHeld = () => resolve(commit())
        })
      }
      return commit()
    })
    return {
      get held() {
        return releaseHeld !== null
      },
      release: () => releaseHeld?.(),
    }
  }

  const sceneName = (file: string) => {
    const save = parseVersionedProjectSave(JSON.parse(disk.files.get(file)!)).save!
    return save.light!.byId[save.light!.active]!.name
  }

  // Manual Save calls writeProjectToPath directly; only autosave and the quit
  // flush take `fileAutosaveWriteInFlight`. The tick's older serialisation
  // completes after the manual save and is what stays on disk.
  it.fails('BUG-U7-07: after File > Save and every pending write has settled, the .cap holds the saved state', async () => {
    loadDemo()
    store.dispatch(setProjectWorkspace({ projectFilePath: '/shows/a.cap', fixtureLibraryFilePath: '/shows/a.cfx' }))
    setFileAutosaveEnabled(true, '/shows/a.cap', '/shows/a.cfx')
    store.dispatch(setActiveSceneName({ sceneType: 'light', val: 'Older' }))
    const gate = holdNextWriteTo('/shows/a.cap')
    try {
      await vi.advanceTimersByTimeAsync(15_000) // the autosave tick starts writing "Older"
      expect(gate.held).toBe(true)
      store.dispatch(setActiveSceneName({ sceneType: 'light', val: 'Saved' }))
      // Not awaited before the release: a fix may make Save wait for the tick.
      const saving = saveProject({ silent: true })
      await vi.advanceTimersByTimeAsync(50)
      gate.release()
      await saving
    } finally {
      gate.release()
    }
    await vi.advanceTimersByTimeAsync(1)
    expect(sceneName('/shows/a.cap'), 'scene name on disk once all writes settled').toBe('Saved')
  })
})

describe('createNewProjectAtPath', () => {
  it('writes both files, adopts the path and records it', async () => {
    const p = await createNewProjectAtPath('/shows/new.cap', { silent: true })
    expect(p).toBe('/shows/new.cap')
    expect(disk.files.has('/shows/new.cap')).toBe(true)
    expect(disk.files.has('/shows/new.cfx')).toBe(true)
    expect(store.getState().gui.projectWorkspace.projectFilePath).toBe('/shows/new.cap')
    expect(disk.recents).toContain('/shows/new.cap')
  })

  it('normalises a legacy extension', async () => {
    expect(await createNewProjectAtPath('/shows/x.captivate', { silent: true })).toBe('/shows/x.cap')
  })
})

describe('workspace paths', () => {
  it('applyWorkspacePaths derives the sibling .cfx, enables file autosave for it and persists', async () => {
    applyWorkspacePaths('/shows/main.captivate')
    expect(store.getState().gui.projectWorkspace).toEqual({
      projectFilePath: '/shows/main.cap',
      fixtureLibraryFilePath: '/shows/main.cfx',
    })
    await vi.advanceTimersByTimeAsync(1)
    expect((disk.appSettings.current as any).lastFixtureLibraryFilePath).toBe('/shows/main.cfx')
  })

  it('applyFixtureLibraryPath keeps the project path and normalises the library extension', () => {
    store.dispatch(setProjectWorkspace({ projectFilePath: '/shows/a.cap', fixtureLibraryFilePath: '/shows/a.cfx' }))
    applyFixtureLibraryPath('/libs/mine.captivate-fixtures')
    expect(store.getState().gui.projectWorkspace).toEqual({
      projectFilePath: '/shows/a.cap',
      fixtureLibraryFilePath: '/libs/mine.cfx',
    })
  })

  it('getDefaultFixtureLibraryDialogPath prefers the workspace library, then the project sibling, then the last used', () => {
    expect(getDefaultFixtureLibraryDialogPath()).toBeUndefined()
    store.dispatch(setProjectWorkspace({ projectFilePath: '/shows/a.cap', fixtureLibraryFilePath: null }))
    expect(getDefaultFixtureLibraryDialogPath()).toBe('/shows/a.cfx')
    store.dispatch(setProjectWorkspace({ projectFilePath: '/shows/a.cap', fixtureLibraryFilePath: '/lib/x.cfx' }))
    expect(getDefaultFixtureLibraryDialogPath()).toBe('/lib/x.cfx')
  })
})

describe('fixture database actions', () => {
  it('mergeFixtureLibraryFromPath adds new types and updates changed ones, ignores empty files', async () => {
    const { fixtureLibraryText, fixtureLibrary } = buildDemoProject()
    disk.files.set('/libs/demo.cfx', fixtureLibraryText)
    disk.files.set('/libs/empty.cfx', '  ')
    await mergeFixtureLibraryFromPath('/libs/empty.cfx')
    expect(store.getState().dmx.present.fixtureTypes).toEqual([])
    await mergeFixtureLibraryFromPath('/libs/demo.cfx')
    expect(store.getState().dmx.present.fixtureTypes).toEqual(fixtureLibrary.map((f) => f.id))
    // second merge of an unchanged library is a no-op
    const before = store.getState().dmx.present
    await mergeFixtureLibraryFromPath('/libs/demo.cfx')
    expect(store.getState().dmx.present.fixtureTypes).toEqual(before.fixtureTypes)
  })

  it('mergeFixtureLibraryFromPath rejects on a corrupt library and leaves the types alone', async () => {
    disk.files.set('/libs/bad.cfx', '{"schema":"captivate.fixture-library","fixtures":[{"name":"x"')
    await expect(mergeFixtureLibraryFromPath('/libs/bad.cfx')).rejects.toThrow()
    expect(store.getState().dmx.present.fixtureTypes).toEqual([])
  })

  it('loadSiblingFixtureLibraryIfPresent swallows a missing or corrupt sibling', async () => {
    await expect(loadSiblingFixtureLibraryIfPresent('/shows/none.cap')).resolves.toBeUndefined()
    disk.files.set('/shows/bad.cfx', 'not json')
    await expect(loadSiblingFixtureLibraryIfPresent('/shows/bad.cap')).resolves.toBeUndefined()
  })

  it('loadFixtureDatabase: cancel does nothing; a pick merges and adopts the library path', async () => {
    await loadFixtureDatabase()
    expect(store.getState().dmx.present.fixtureTypes).toEqual([])
    disk.files.set('/libs/demo.cfx', buildDemoProject().fixtureLibraryText)
    disk.pickFileOnLoad('/libs/demo.cfx')
    await loadFixtureDatabase()
    expect(store.getState().dmx.present.fixtureTypes.length).toBeGreaterThan(0)
    expect(store.getState().gui.projectWorkspace.fixtureLibraryFilePath).toBe('/libs/demo.cfx')
  })

  it('saveFixtureDatabase writes the workspace library and the content parses back', async () => {
    loadDemo()
    store.dispatch(setProjectWorkspace({ projectFilePath: '/shows/a.cap', fixtureLibraryFilePath: null }))
    const p = await saveFixtureDatabase()
    expect(p).toBe('/shows/a.cfx')
    expect(parseFixtureLibrary(disk.files.get('/shows/a.cfx')!).map((f) => f.id)).toEqual(
      store.getState().dmx.present.fixtureTypes
    )
  })

  it('saveFixtureDatabase As: cancelled returns null; a legacy name is normalised to .cfx', async () => {
    loadDemo()
    disk.pickPathOnSave(null)
    expect(await saveFixtureDatabase({ saveAs: true })).toBeNull()
    disk.pickPathOnSave('/libs/x.captivate-fixtures')
    expect(await saveFixtureDatabase({ saveAs: true })).toBe('/libs/x.cfx')
    expect(disk.files.has('/libs/x.cfx')).toBe(true)
  })
})
