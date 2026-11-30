/**
 * Route CommonJS `require()` of native / Electron modules to the test fakes.
 *
 * `resolve.alias` in vitest.config.mts covers ES `import`s that Vite transforms.
 * This covers the rest:
 *   - lazy `require('koffi')` / `require('usb')` in src/main (koffiNative.ts,
 *     heliosUsbTransport.ts), which Node resolves natively;
 *   - externalized node_modules packages that `require('electron')`.
 *
 * Runs first in the `unit` and `integration` projects. The fakes are the same
 * module instances the aliases resolve to, so state set through `midiFake`,
 * `linkClock`, ... is visible to both import styles.
 */
import Module from 'node:module'
import * as electron from '../fakes/electron'
import NodeLink from '../fakes/nodeLink'
import * as midi from '../fakes/midi'
import * as serialport from '../fakes/serialport'
import makeMdns from '../fakes/multicastDns'
import * as usb from '../fakes/usb'
import * as nanoid from '../fakes/nanoid'

const KOFFI_ABSENT = new Error(
  "Cannot find module 'koffi' (test fake: native koffi is absent under Vitest)"
)

const cjsFakes: Record<string, () => unknown> = {
  electron: () => electron,
  'node-link': () => NodeLink,
  midi: () => midi,
  '@julusian/midi': () => midi,
  serialport: () => serialport,
  'multicast-dns': () => makeMdns,
  usb: () => usb,
  nanoid: () => nanoid,
  koffi: () => {
    throw KOFFI_ABSENT
  },
}

type ModuleLoad = (request: string, parent: unknown, isMain: boolean) => unknown
const ModuleWithLoad = Module as unknown as { _load: ModuleLoad }
const PATCHED = Symbol.for('captivate.test.nativeModulesPatched')

if (!(ModuleWithLoad._load as unknown as Record<symbol, boolean>)[PATCHED]) {
  const originalLoad = ModuleWithLoad._load
  const patched: ModuleLoad = function (this: unknown, request, parent, isMain) {
    const fake = cjsFakes[request]
    if (fake) return fake()
    return originalLoad.call(this, request, parent, isMain)
  }
  ;(patched as unknown as Record<symbol, boolean>)[PATCHED] = true
  ModuleWithLoad._load = patched
}
