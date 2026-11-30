/**
 * Application menu (src/main/menu.ts): the macOS Quit item.
 *
 * Closing the main window goes through the renderer: main sends
 * `app_close_prompt`, the renderer shows "Are you sure?", flushes the project
 * and session autosave (`flushAutoSaveForQuit`) and only then invokes
 * `request_app_quit`, which runs `requestAppQuit` (save fixture library, stop
 * the engine, `app.quit()`). Cmd+Q must take the same path: the operator
 * confirms, and the last edits reach the project file.
 */
import { describe, expect, it, vi } from 'vitest'
import type { MenuItemConstructorOptions } from 'electron'
import { BrowserWindow } from 'test/fakes'
import ipcChannels from 'shared/ipc_channels'
import MenuBuilder from './menu'

function findItem(
  items: MenuItemConstructorOptions[],
  label: string
): MenuItemConstructorOptions | undefined {
  for (const item of items) {
    if (item.label === label) return item
    if (Array.isArray(item.submenu)) {
      const found = findItem(item.submenu as MenuItemConstructorOptions[], label)
      if (found !== undefined) return found
    }
  }
  return undefined
}

function build() {
  const mainWindow = new BrowserWindow()
  const requestAppQuit = vi.fn()
  const ipcCallbacks = { send_main_command: vi.fn() }
  const builder = new MenuBuilder(mainWindow as never, {
    ipcCallbacks: ipcCallbacks as never,
    openPageWindow: vi.fn(),
    requestAppQuit,
  })
  return { mainWindow, requestAppQuit, builder }
}

function clickQuit(builder: MenuBuilder) {
  const quit = findItem(builder.buildDarwinTemplate(), 'Quit')
  expect(quit?.accelerator).toBe('Command+Q')
  ;(quit!.click as () => void)()
}

describe('macOS app menu: Quit (Cmd+Q)', () => {
  it('has a Quit item on Command+Q (Windows/Linux have none; closing the window is the quit path)', () => {
    const { builder } = build()
    expect(findItem(builder.buildDarwinTemplate(), 'Quit')?.accelerator).toBe('Command+Q')
    expect(findItem(builder.buildDefaultTemplate(), 'Quit')).toBeUndefined()
  })

  // menu.ts: the click calls `res.requestAppQuit()` straight away, which marks
  // the app as closing, stops the engine and destroys the window. No confirm,
  // and the renderer never runs flushAutoSaveForQuit.
  it.fails('BUG-U7-01: Cmd+Q asks the renderer to confirm (and flush) instead of quitting at once', () => {
    const { mainWindow, requestAppQuit, builder } = build()
    clickQuit(builder)
    // Either route is fine: send the prompt, or close the window (whose
    // `close` handler in main.ts sends the prompt).
    const asked =
      mainWindow.webContents.sentOn(ipcChannels.app_close_prompt).length > 0 ||
      mainWindow.close.mock.calls.length > 0
    expect(asked, 'renderer asked to confirm').toBe(true)
    expect(requestAppQuit, 'quit started before the renderer confirmed').not.toHaveBeenCalled()
  })
})
