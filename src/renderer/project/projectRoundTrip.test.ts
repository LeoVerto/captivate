/**
 * Golden round trips through the real write pipeline
 * (buildProjectSaveState -> createVersionedProjectSave -> disk text ->
 * parseVersionedProjectSave -> applySave/mergeProjectSave -> fixState).
 * Nothing may be lost between "save" and "load" (docs/PROJECTS.md).
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { installFakeProjectDisk, type FakeProjectDisk } from 'test/helpers/fakeProjectDisk'
import { preloadBridge } from 'test/fakes/preloadBridge'
import { buildDemoProject } from 'test/fixtures/buildDemoProject'
import { readGoldenDemo } from 'test/fixtures/golden'
import { parseProjectSaveOrThrow } from 'test/helpers/projectState'
import {
  applySave,
  getCleanReduxState,
  resetState,
  store,
  type CleanReduxState,
} from 'renderer/redux/store'
import defaultState from 'renderer/redux/defaultState'
import ipcChannels from 'shared/ipc_channels'
import { getSaveConfig, parseVersionedProjectSave, PROJECT_SAVE_VERSION } from 'shared/save'
import { parseFixtureLibrary } from 'shared/fixtureLibrary'
import { writeProjectToPath, buildProjectSaveState, serializeFixtureLibraryFromStore } from './projectFileWriter'
import { createFullSaveConfig } from 'shared/projectFiles'

vi.mock('renderer/redux/defaultState', async (orig) =>
  (await import('test/helpers/freshDefaultState')).freshDefaultStateModule(await orig<any>())
)

let disk: FakeProjectDisk

beforeEach(() => {
  disk = installFakeProjectDisk()
  preloadBridge.handle(ipcChannels.visualizer_stream_settings_get, async () => ({ ffmpegPath: 'ffmpeg' }))
})

function loadIntoStore(raw: unknown) {
  const save = parseProjectSaveOrThrow(JSON.parse(JSON.stringify(raw)))
  store.dispatch(resetState(defaultState()))
  store.dispatch(applySave({ state: save, config: getSaveConfig(save) }))
}

/** Strip the emitter diameter that BUG-U2-04 rescales, so everything else can be compared exactly. */
function persisted(state: CleanReduxState) {
  return JSON.parse(JSON.stringify(state), (key, v) => (key === 'size' ? undefined : v))
}

/** The slice of state that a project file is responsible for. */
function projectView(state: CleanReduxState) {
  return {
    dmx: state.dmx,
    light: state.control.light,
    visual: state.control.visual,
    device: state.control.device,
    performance: state.control.performance,
    oneShots: state.control.oneShots,
    groupIntensity: state.control.groupIntensity,
    mixer: state.mixer,
    gui: {
      activePage: state.gui.activePage,
      blackout: state.gui.blackout,
      ledEnabled: state.gui.ledEnabled,
      videoEnabled: state.gui.videoEnabled,
      fxtrDepthOn: state.gui.fxtrDepthOn,
      ledSidebarEnabled: state.gui.ledSidebarEnabled,
    },
  }
}

const sources = [
  ['golden demo.cap', () => JSON.parse(readGoldenDemo().capText)],
  ['buildDemoProject()', () => buildDemoProject().projectSave],
] as const

describe.each(sources)('save -> load round trip: %s', (_name, source) => {
  it('lossless apart from the emitter-size rescale (BUG-U2-04)', async () => {
    loadIntoStore(source())
    const before = projectView(getCleanReduxState(store.getState()))
    await writeProjectToPath('/shows/rt.cap')
    loadIntoStore(JSON.parse(disk.files.get('/shows/rt.cap')!))
    const after = projectView(getCleanReduxState(store.getState()))
    expect(persisted(after as any)).toEqual(persisted(before as any))
  })

  it('saving twice in a row is stable (no drift between generations)', async () => {
    loadIntoStore(source())
    await writeProjectToPath('/shows/g1.cap')
    loadIntoStore(JSON.parse(disk.files.get('/shows/g1.cap')!))
    await writeProjectToPath('/shows/g2.cap')
    loadIntoStore(JSON.parse(disk.files.get('/shows/g2.cap')!))
    await writeProjectToPath('/shows/g3.cap')
    const strip = (t: string) => JSON.stringify({ ...JSON.parse(t), savedAt: 0 })
    expect(strip(disk.files.get('/shows/g3.cap')!)).toBe(strip(disk.files.get('/shows/g2.cap')!))
  })

  it('writes a current-version envelope with every section that exists in the store', async () => {
    loadIntoStore(source())
    await writeProjectToPath('/shows/env.cap')
    const env = JSON.parse(disk.files.get('/shows/env.cap')!)
    expect(env.schema).toBe('captivate.project')
    expect(env.version).toBe(PROJECT_SAVE_VERSION)
    for (const k of ['light', 'visual', 'dmx', 'device', 'gui', 'mixer', 'performance', 'oneShots', 'visualizerStreaming']) {
      expect(env.state[k], k).toBeDefined()
    }
  })

  it('the .cfx written beside it parses and lists the store fixture types', async () => {
    loadIntoStore(source())
    await writeProjectToPath('/shows/lib.cap')
    const types = store.getState().dmx.present.fixtureTypes
    if (types.length === 0) {
      expect(JSON.parse(disk.files.get('/shows/lib.cfx')!).fixtures).toEqual([]) // BUG-U2-03 for the empty case
      return
    }
    expect(parseFixtureLibrary(disk.files.get('/shows/lib.cfx')!).map((f) => f.id)).toEqual(types)
  })
})

describe('save -> load round trip: exact (BUG-U2-04)', () => {
  it.fails('BUG-U2-04: buildDemoProject() reloads with identical emitter diameters', async () => {
    loadIntoStore(buildDemoProject().projectSave)
    const before = projectView(getCleanReduxState(store.getState()))
    await writeProjectToPath('/shows/exact.cap')
    loadIntoStore(JSON.parse(disk.files.get('/shows/exact.cap')!))
    expect(projectView(getCleanReduxState(store.getState()))).toEqual(before)
  })
})

describe('writeProjectToPath', () => {
  it('writes the .cap first, then the .cfx sibling', async () => {
    loadIntoStore(buildDemoProject().projectSave)
    const r = await writeProjectToPath('/shows/a.cap')
    expect(disk.writtenPaths()).toEqual(['/shows/a.cap', '/shows/a.cfx'])
    expect(r.normalizedPath).toBe('/shows/a.cap')
    expect(r.fixturePath).toBe('/shows/a.cfx')
  })

  it('a legacy .captivate target is normalised: only .cap and .cfx are created', async () => {
    loadIntoStore(buildDemoProject().projectSave)
    const r = await writeProjectToPath('/shows/old.captivate')
    expect(r.normalizedPath).toBe('/shows/old.cap')
    expect([...disk.files.keys()].sort()).toEqual(['/shows/old.cap', '/shows/old.cfx'])
  })

  it('honours an explicit fixture library path (normalised to .cfx)', async () => {
    loadIntoStore(buildDemoProject().projectSave)
    await writeProjectToPath('/shows/a.cap', createFullSaveConfig(), {
      fixtureLibraryFilePath: '/libs/mine.captivate-fixtures',
    })
    expect(disk.writtenPaths()).toEqual(['/shows/a.cap', '/libs/mine.cfx'])
  })

  it('reports progress monotonically up to 1', async () => {
    loadIntoStore(buildDemoProject().projectSave)
    const seen: number[] = []
    await writeProjectToPath('/shows/a.cap', createFullSaveConfig(), { onProgress: (p) => seen.push(p) })
    expect(seen[seen.length - 1]).toBe(1)
    expect([...seen].sort((a, b) => a - b)).toEqual(seen)
  })

  it('rejects when the .cap write fails and writes nothing', async () => {
    loadIntoStore(buildDemoProject().projectSave)
    disk.failWrites()
    await expect(writeProjectToPath('/shows/a.cap')).rejects.toThrow(/EIO/)
    expect(disk.writes).toHaveLength(0)
  })

  it('a partial config writes only the ticked sections', async () => {
    loadIntoStore(buildDemoProject().projectSave)
    const full = createFullSaveConfig()
    await writeProjectToPath('/shows/partial.cap', { ...full, device: false, mixer: false, performance: false, oneShots: false, visualizerStreaming: false })
    const state = JSON.parse(disk.files.get('/shows/partial.cap')!).state
    expect(state.light).toBeDefined()
    expect(state.dmx).toBeDefined()
    expect(state.device).toBeUndefined()
    expect(state.mixer).toBeUndefined()
  })

  it('survives a failing visualizer-streaming settings fetch (section omitted, save succeeds)', async () => {
    loadIntoStore(buildDemoProject().projectSave)
    preloadBridge.handle(ipcChannels.visualizer_stream_settings_get, async () => {
      throw new Error('main not ready')
    })
    vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    await writeProjectToPath('/shows/a.cap')
    expect(JSON.parse(disk.files.get('/shows/a.cap')!).state.visualizerStreaming).toBeUndefined()
  })

  // The pair is written non-transactionally: a failure between the two writes
  // leaves a new .cap next to the previous .cfx (and a failed/partial .cap write
  // is not atomic either, see BUG-D3).
  it('if the .cfx write fails after the .cap succeeded, the error surfaces and the .cap is already written', async () => {
    loadIntoStore(buildDemoProject().projectSave)
    let writes = 0
    preloadBridge.handle(ipcChannels.write_text_file, async (p: string, data: string) => {
      writes++
      if (writes === 2) throw new Error('disk full')
      disk.files.set(p, data)
      return p
    })
    await expect(writeProjectToPath('/shows/pair.cap')).rejects.toThrow('disk full')
    expect(disk.files.has('/shows/pair.cap')).toBe(true)
    expect(disk.files.has('/shows/pair.cfx')).toBe(false)
  })
})

describe('buildProjectSaveState / serializeFixtureLibraryFromStore', () => {
  it('gui profile contains only the documented subset', async () => {
    loadIntoStore(buildDemoProject().projectSave)
    const s = await buildProjectSaveState()
    expect(Object.keys(s.gui!).sort()).toEqual(
      ['activePage', 'blackout', 'fxtrDepthOn', 'groupIntensity', 'ledEnabled', 'ledSidebarEnabled', 'videoEnabled'].sort()
    )
  })

  it('never serialises app preferences (theme, language, autosave, recent projects) into a project', async () => {
    loadIntoStore(buildDemoProject().projectSave)
    const text = JSON.stringify((await buildProjectSaveState()))
    for (const forbidden of ['themePackId', 'languagePackId', 'autosaveEnabled', 'lastProjectFilePath', 'customTheme', 'recent']) {
      expect(text, forbidden).not.toContain(forbidden)
    }
  })

  it('serializeFixtureLibraryFromStore lists the fixture types in store order', () => {
    loadIntoStore(buildDemoProject().projectSave)
    const lib = JSON.parse(serializeFixtureLibraryFromStore())
    expect(lib.schema).toBe('captivate.fixture-library')
    expect(lib.fixtures.map((f: any) => f.id)).toEqual(store.getState().dmx.present.fixtureTypes)
  })

  it('what it builds parses back as a compatible save', async () => {
    loadIntoStore(buildDemoProject().projectSave)
    const state = await buildProjectSaveState()
    const r = parseVersionedProjectSave(JSON.parse(JSON.stringify({ schema: 'captivate.project', version: 7, savedAt: 1, state })))
    expect(r.compatible).toBe(true)
  })
})
