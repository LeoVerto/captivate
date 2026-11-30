/**
 * Path scoping of the generic text-file IPC (`read_text_file`,
 * `write_text_file`, engine/ipcHandler.ts).
 *
 * The renderer uses these for the open project's `.cap` and its `.cfx`
 * fixture library (manual save, file autosave, sibling-library load). The
 * handlers accept any renderer-supplied path and any file type, and the write
 * creates missing folders (`mkdir -p`). The only gate is the preload's
 * channel allow-list, so any script that runs in a window (all windows have
 * `webSecurity: false` and there is no CSP) gets read and write access to
 * every file the user can reach. Problem class: a privileged IPC without
 * path scoping.
 *
 * Intended (conservative reading):
 * - `write_text_file` only writes project and fixture-library files (`.cap`,
 *   `.cfx`): the only files the renderer writes through it. A stricter fix
 *   (only paths a dialog returned, plus their siblings) also passes.
 * - `read_text_file` only reads paths the user chose (a file dialog result,
 *   the open workspace's `.cap`/`.cfx`, the configured theme file). An
 *   extension filter alone is not enough here: the renderer legitimately
 *   reads `.json` themes and `.txt`/`.js` generator code picked in dialogs.
 */
import { beforeAll, describe, expect, it } from 'vitest'
import fs from 'fs'
import path from 'path'
import { app, ipcMain } from 'test/fakes'
import ipcChannels from 'shared/ipc_channels'
import { ipcSetup } from './ipcHandler'

beforeAll(() => {
  ipcSetup({ renderers: [] } as unknown as Parameters<typeof ipcSetup>[0])
})

const outside = (...parts: string[]) => path.join(app.getPath('temp'), 'not-a-project', ...parts)

describe('read_text_file / write_text_file path scoping', () => {
  it.fails('BUG-U7-11: write_text_file refuses a file that is not a project or fixture library', async () => {
    const target = outside('deep', 'notes.txt')
    await ipcMain.invoke(ipcChannels.write_text_file, target, 'text').catch(() => undefined)
    expect(fs.existsSync(target), 'file created by write_text_file').toBe(false)
    expect(fs.existsSync(path.dirname(target)), 'folder created by write_text_file').toBe(false)
  })

  it.fails('BUG-U7-11: read_text_file refuses a file the user never picked', async () => {
    const target = outside('notes.txt')
    fs.mkdirSync(path.dirname(target), { recursive: true })
    fs.writeFileSync(target, 'not for the renderer')
    await expect(ipcMain.invoke(ipcChannels.read_text_file, target)).rejects.toThrow()
  })
})
