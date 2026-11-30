/**
 * In-memory "disk" behind the renderer's file IPC (`read_text_file`,
 * `write_text_file`, `load_file`, `save_file`) for jsdom tests, installed on the
 * preload-bridge fake:
 *
 *   const disk = installFakeProjectDisk({ '/shows/a.cap': '{...}' })
 *   ...exercise renderer code...
 *   disk.writesTo('/shows/a.cap')      // every write to that path, in order
 *   disk.failWrites(new Error('EIO'))  // make later writes reject
 *   disk.hangWrites()                  // make later writes never settle
 *
 * `preloadBridge.reset()` (run before each test) clears invoke handlers, so call
 * this inside the test or a `beforeEach`.
 */
import ipcChannels from '../../src/shared/ipc_channels'
import { preloadBridge } from '../fakes/preloadBridge'

export interface FakeProjectDisk {
  files: Map<string, string>
  writes: { path: string; data: string }[]
  writesTo(path: string): string[]
  /** Paths written, in order (deduplicated consecutively not applied). */
  writtenPaths(): string[]
  failWrites(error?: Error | null): void
  hangWrites(hang?: boolean): void
  /** Answer `load_file` (open dialog) with this picked file. */
  pickFileOnLoad(filePath: string | null): void
  /** Answer `save_file` (save dialog) with this chosen path (null = cancelled). */
  pickPathOnSave(filePath: string | null): void
  /** App settings as persisted by `set_app_settings` (starts as null = defaults). */
  appSettings: { current: unknown }
  /** Paths passed to `record_recent_project`, in order. */
  recents: string[]
}

export function installFakeProjectDisk(initial: Record<string, string> = {}): FakeProjectDisk {
  const files = new Map<string, string>(Object.entries(initial))
  const writes: { path: string; data: string }[] = []
  let failure: Error | null = null
  let hang = false
  let pick: string | null = null
  let savePick: string | null = null
  const appSettings: { current: unknown } = { current: null }
  const recents: string[] = []

  preloadBridge.handle(ipcChannels.read_text_file, async (filePath: string) => {
    const text = files.get(filePath)
    if (text === undefined) {
      throw new Error(`ENOENT: no such file or directory, open '${filePath}'`)
    }
    return text
  })

  preloadBridge.handle(ipcChannels.write_text_file, async (filePath: string, data: string) => {
    if (hang) return new Promise<string>(() => undefined)
    if (failure !== null) throw failure
    writes.push({ path: filePath, data })
    files.set(filePath, data)
    return filePath
  })

  preloadBridge.handle(ipcChannels.load_file, async () => {
    if (pick === null) return null
    const content = files.get(pick)
    if (content === undefined) throw new Error(`ENOENT '${pick}'`)
    return { filePath: pick, content }
  })

  preloadBridge.handle(ipcChannels.save_file, async (_title: string, data: string) => {
    if (savePick === null) return null
    files.set(savePick, data)
    writes.push({ path: savePick, data })
    return savePick
  })
  preloadBridge.handle(ipcChannels.get_app_settings, async () => appSettings.current)
  preloadBridge.handle(ipcChannels.set_app_settings, async (settings: unknown) => {
    appSettings.current = settings
    return settings
  })
  preloadBridge.handle(ipcChannels.record_recent_project, async (p: string) => {
    recents.push(p)
  })

  return {
    appSettings,
    recents,
    pickPathOnSave: (p) => {
      savePick = p
    },
    files,
    writes,
    writesTo: (p) => writes.filter((w) => w.path === p).map((w) => w.data),
    writtenPaths: () => writes.map((w) => w.path),
    failWrites: (e = new Error('EIO: simulated write failure')) => {
      failure = e
    },
    hangWrites: (h = true) => {
      hang = h
    },
    pickFileOnLoad: (p) => {
      pick = p
    },
  }
}
