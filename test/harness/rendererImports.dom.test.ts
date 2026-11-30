/**
 * Harness self-test (unit-dom): renderer code that imports Electron or a
 * native module fails under test, as it would in the sandboxed renderer or the
 * web remote, while the `window.electron` bridge fake keeps working.
 */
import { describe, expect, it } from 'vitest'
import { preloadBridge } from 'test/fakes/preloadBridge'

const FORBIDDEN = [
  'electron',
  'node-link',
  'midi',
  '@julusian/midi',
  'serialport',
  'multicast-dns',
  'usb',
  'koffi',
]

describe('native imports in unit-dom', () => {
  it.each(FORBIDDEN)('importing %s throws a clear error', async (name) => {
    await expect(import(/* @vite-ignore */ name)).rejects.toThrow(
      `renderer code must not import '${name}'; use window.electron / ipc`
    )
  })

  it('also covers subpath imports', async () => {
    await expect(import(/* @vite-ignore */ 'electron/renderer')).rejects.toThrow(
      /must not import 'electron\/renderer'/
    )
  })

  it('still provides the window.electron preload bridge', () => {
    const bridge = (window as unknown as { electron?: { ipcRenderer: unknown } }).electron
    expect(bridge?.ipcRenderer).toBe(preloadBridge.ipcRenderer)
  })

  it('loads renderer/ipcHandler (its main/engine imports are type-only)', async () => {
    await expect(import('renderer/ipcHandler')).resolves.toBeDefined()
  })
})
