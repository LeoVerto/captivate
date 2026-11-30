/**
 * One import for every fake's control surface:
 *
 *   import { ipcMain, linkClock, midiFake, serialFake } from 'test/fakes'
 *
 * Lifecycle (node projects, see test/setup/node.ts):
 *   - before each test: `resetAllFakes()` — fresh app.getPath() tmpdir, fake
 *     windows destroyed, every fake `vi.fn()` reset to its default (queued
 *     `mock*Once` values, overrides and call counts dropped), Link session /
 *     MIDI ports / serial devices / USB devices / mDNS recordings reset.
 *     ipcMain + app listeners are kept (modules register them once per file).
 *   - after the file: everything is torn down and tmpdirs removed.
 *
 * Files that build long-lived fixtures in `beforeAll` (e.g. integration tests
 * that start the engine once) must opt out of the per-test reset:
 *
 *   keepFakesAcrossTests()   // top level of the test file
 */
import { resetElectronFake } from './electron'
import { linkClock } from './nodeLink'
import { midiFake } from './midi'
import { serialFake } from './serialport'
import { mdnsFake } from './multicastDns'
import { usbFake } from './usb'

export {
  app,
  ipcMain,
  dialog,
  shell,
  clipboard,
  screen,
  BrowserWindow,
  FakeBrowserWindow,
  FakeWebContents,
  resetElectronFake,
  getFakeElectronTmpRoot,
} from './electron'
export { linkClock } from './nodeLink'
export { midiFake } from './midi'
export { serialFake } from './serialport'
export { mdnsFake } from './multicastDns'
export { usbFake } from './usb'
export { nanoidFake } from './nanoid'

let keepAcrossTests = false

/** Disable the automatic per-test fake reset for the current test file. */
export function keepFakesAcrossTests(): void {
  keepAcrossTests = true
}

export function fakesKeptAcrossTests(): boolean {
  return keepAcrossTests
}

/**
 * Reset every node-side fake (keeps ipcMain/app listeners unless `full`).
 * Fake `vi.fn()`s go back to their defaults; mocks created by the test itself
 * are not touched.
 */
export function resetAllFakes(options: { full?: boolean } = {}): void {
  resetElectronFake({ keepListeners: options.full !== true })
  linkClock.reset()
  midiFake.reset()
  serialFake.reset()
  mdnsFake.reset()
  usbFake.reset()
}
