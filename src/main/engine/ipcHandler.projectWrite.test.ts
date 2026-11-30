/**
 * Project file write path: the renderer's `write_text_file` IPC (used for the
 * .cap and .cfx on every manual save and every 15 s by file autosave) and the
 * Save As dialog write (`save_file`). These are the show files themselves.
 */
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import fs from 'fs'
import path from 'path'
import { app, dialog, ipcMain } from 'test/fakes'
import { crashFs } from 'test/helpers/crashFs'
import ipcChannels from 'shared/ipc_channels'
import { ipcSetup } from './ipcHandler'

vi.mock('fs', async (orig) =>
  (await import('test/helpers/crashFs')).makeCrashingFs(await orig<typeof import('fs')>())
)

beforeAll(() => {
  // Only the static handlers (registered on first ipcSetup) are used here.
  ipcSetup({ renderers: [] } as unknown as Parameters<typeof ipcSetup>[0])
})

beforeEach(() => crashFs.reset())

const projectPath = () => path.join(app.getPath('userData'), 'shows', 'main.cap')
const write = (p: string, data: unknown) => ipcMain.invoke(ipcChannels.write_text_file, p, data)

describe('write_text_file (project / fixture library writes)', () => {
  it('creates the folder, writes the text and returns the path', async () => {
    expect(await write(projectPath(), '{"a":1}')).toBe(projectPath())
    expect(fs.readFileSync(projectPath(), 'utf8')).toBe('{"a":1}')
  })

  it('overwrites an existing file completely', async () => {
    await write(projectPath(), 'x'.repeat(1000))
    await write(projectPath(), 'short')
    expect(fs.readFileSync(projectPath(), 'utf8')).toBe('short')
  })

  it.each([
    ['empty path', '', 'x'],
    ['blank path', '   ', 'x'],
    ['non-string path', 5, 'x'],
    ['non-string data', '/tmp/x.cap', { not: 'text' }],
  ])('rejects %s without touching the disk', async (_n, p, data) => {
    await expect(ipcMain.invoke(ipcChannels.write_text_file, p, data)).rejects.toThrow(/Invalid file/)
  })

  it('a failed write rejects (the renderer sees the error)', async () => {
    await write(projectPath(), 'good')
    crashFs.armNextWrite({ file: 'main.cap', keepFraction: 0.5 })
    await expect(write(projectPath(), 'replacement text')).rejects.toThrow(/EIO/)
  })

  // The write truncates the .cap and then streams the new bytes; a crash or
  // power loss in between leaves a truncated, unparseable project, and this
  // runs every 15 s while file autosave is on. (BUG-D3, project files.)
  it.fails('BUG-D3: a crash mid-write leaves the previous project file intact', async () => {
    const good = JSON.stringify({ schema: 'captivate.project', version: 7, state: { precious: 'x'.repeat(200) } })
    await write(projectPath(), good)
    crashFs.armNextWrite({ file: 'main.cap', keepFraction: 0.4 })
    await write(projectPath(), JSON.stringify({ schema: 'captivate.project', version: 7, state: { newer: 'y'.repeat(300) } })).catch(
      () => undefined
    )
    expect(fs.readFileSync(projectPath(), 'utf8')).toBe(good)
  })

  it.fails('BUG-D3: a crash while writing the sibling .cfx leaves the previous library intact', async () => {
    const lib = path.join(path.dirname(projectPath()), 'main.cfx')
    await write(lib, 'previous library '.repeat(20))
    crashFs.armNextWrite({ file: 'main.cfx', keepFraction: 0.3 })
    await write(lib, 'new library '.repeat(40)).catch(() => undefined)
    expect(fs.readFileSync(lib, 'utf8')).toBe('previous library '.repeat(20))
  })
})

describe('save_file (Save As dialog write)', () => {
  it('cancel writes nothing and returns null', async () => {
    expect(await ipcMain.invoke(ipcChannels.save_file, 'Save', 'data', [])).toBeNull()
  })

  it('writes to the chosen path', async () => {
    const target = path.join(app.getPath('userData'), 'chosen.cap')
    dialog.showSaveDialog.mockResolvedValueOnce({ canceled: false, filePath: target } as never)
    expect(await ipcMain.invoke(ipcChannels.save_file, 'Save', '{"x":1}', [])).toBe(target)
    expect(fs.readFileSync(target, 'utf8')).toBe('{"x":1}')
  })

  it.fails('BUG-D3: a crash mid-write on Save As over an existing project leaves the previous file intact', async () => {
    const target = path.join(app.getPath('userData'), 'existing.cap')
    fs.writeFileSync(target, 'previous project '.repeat(30))
    dialog.showSaveDialog.mockResolvedValueOnce({ canceled: false, filePath: target } as never)
    crashFs.armNextWrite({ file: 'existing.cap', keepFraction: 0.4 })
    await ipcMain.invoke(ipcChannels.save_file, 'Save', 'replacement '.repeat(50), []).catch(() => undefined)
    expect(fs.readFileSync(target, 'utf8')).toBe('previous project '.repeat(30))
  })
})
