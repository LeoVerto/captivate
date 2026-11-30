/**
 * The renderer preload's IPC allow-lists (src/main/preload.js, and the
 * visualizer windows' src/main/engine/visualizer_preload.js).
 *
 * The lists are hand-copied string literals. A channel that main handles but
 * the preload does not list is dead in the real app: `invoke` rejects with
 * "Tried to ipc invoke through an invalid channel" before reaching main. The
 * Vitest preload-bridge fake has no allow-list, so renderer unit tests cannot
 * see this. (Same class as BUG-E0-02, `pro_dj_link_update` on `on`.)
 */
import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import ipcChannels from 'shared/ipc_channels'

const MAIN_DIR = path.resolve(__dirname)

interface ExposedIpc {
  invoke(channel: string, ...args: unknown[]): Promise<unknown>
}

/**
 * Run a preload script with a recording `contextBridge` and an `ipcRenderer`
 * whose `invoke` resolves with the channel name, and return what it exposed
 * as `window.electron.ipcRenderer`.
 */
function loadPreload(file: string): ExposedIpc {
  const source = fs.readFileSync(path.join(MAIN_DIR, file), 'utf8')
  const exposed: Record<string, unknown> = {}
  const electron = {
    contextBridge: {
      exposeInMainWorld: (key: string, api: unknown) => {
        exposed[key] = api
      },
    },
    ipcRenderer: {
      send: () => undefined,
      on: () => undefined,
      once: () => undefined,
      removeListener: () => undefined,
      invoke: async (channel: string) => `reached main: ${channel}`,
    },
  }
  const fakeRequire = (name: string) => {
    if (name === 'electron') return electron
    throw new Error(`preload test: unexpected require('${name}')`)
  }
  // eslint-disable-next-line no-new-func
  new Function('require', 'process', source)(fakeRequire, { env: {} })
  return (exposed.electron as { ipcRenderer: ExposedIpc }).ipcRenderer
}

/** Channels main registers with `ipcMain.handle(...)` (renderer `invoke` targets). */
function channelsHandledByMain(): string[] {
  const files: string[] = []
  const walk = (dir: string) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const p = path.join(dir, entry.name)
      if (entry.isDirectory()) walk(p)
      else if (/\.ts$/.test(entry.name) && !/\.test\.ts$/.test(entry.name)) files.push(p)
    }
  }
  walk(MAIN_DIR)
  const names = new Set<string>()
  const re = /ipcMain\.handle\(\s*(?:ipcChannels\.([a-z0-9_]+)|'([a-z0-9_]+)')/g
  for (const file of files) {
    const text = fs.readFileSync(file, 'utf8')
    for (const m of text.matchAll(re)) names.add(m[1] ?? m[2]!)
  }
  return [...names].sort()
}

async function invokable(ipc: ExposedIpc, channel: string): Promise<boolean> {
  try {
    return (await ipc.invoke(channel)) === `reached main: ${channel}`
  } catch {
    return false
  }
}

const heliosChannels: string[] = Object.values(ipcChannels).filter((c) => c.startsWith('helios_'))

describe('preload invoke allow-list', () => {
  it('the source scan finds the handled channels (guards the scan itself)', () => {
    const handled = channelsHandledByMain()
    expect(handled.length).toBeGreaterThan(40)
    expect(handled).toContain('get_app_settings')
    expect(handled).toContain('read_text_file')
    expect(heliosChannels).toHaveLength(7)
  })

  it('rejects a channel that is not listed', async () => {
    const ipc = loadPreload('preload.js')
    await expect(ipc.invoke('not_a_channel')).rejects.toMatch(/invalid channel: not_a_channel/)
  })

  it('every channel main handles is invokable through the main or the visualizer preload (helios_* aside: BUG-U7-03)', async () => {
    const mainPreload = loadPreload('preload.js')
    const visualizerPreload = loadPreload(path.join('engine', 'visualizer_preload.js'))
    const blocked: string[] = []
    for (const channel of channelsHandledByMain()) {
      if (heliosChannels.includes(channel)) continue
      if (!(await invokable(mainPreload, channel)) && !(await invokable(visualizerPreload, channel))) {
        blocked.push(channel)
      }
    }
    expect(blocked).toEqual([])
  })

  // The Helios laser output panel (HeliosOutputPanel.tsx) and the visualizer's
  // trace loop (Visualizer.tsx) invoke these from the main renderer; main
  // handles all 7 (engine/ipcHandler.ts), but preload.js lists none of them.
  it.fails('BUG-U7-03: the renderer can invoke every helios_* channel through the preload', async () => {
    const ipc = loadPreload('preload.js')
    const blocked: string[] = []
    for (const channel of heliosChannels) {
      if (!(await invokable(ipc, channel))) blocked.push(channel)
    }
    expect(blocked).toEqual([])
  })
})
