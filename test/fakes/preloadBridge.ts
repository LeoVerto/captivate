/**
 * Fake `window.electron` preload bridge (see src/main/preload.js) for jsdom
 * tests. Installed by test/setup/dom.ts before any test file imports renderer
 * code, because src/renderer/ipcHandler.ts captures `window.electron.ipcRenderer`
 * at import time.
 *
 *   preloadBridge.sentOn('new_control_state')            // payloads the renderer sent
 *   preloadBridge.emit('new_time_state', realtimeState)  // main -> renderer push
 *   preloadBridge.handle('load_file', async (path) => '…')  // answer invoke()
 *
 * Unanswered `invoke()` calls reject, like Electron with no handler.
 */
type Listener = (...args: any[]) => void
type InvokeHandler = (...args: any[]) => unknown

export interface BridgeSent {
  channel: string
  args: unknown[]
}

const listeners = new Map<string, Set<Listener>>()
const handlers = new Map<string, InvokeHandler>()
const sent: BridgeSent[] = []
const invoked: BridgeSent[] = []

function addListener(channel: string, fn: Listener) {
  let set = listeners.get(channel)
  if (!set) {
    set = new Set()
    listeners.set(channel, set)
  }
  set.add(fn)
}

export const fakeIpcRenderer = {
  myPing() {
    sent.push({ channel: 'ipc-example', args: ['ping'] })
  },
  send(channel: string, ...args: unknown[]) {
    sent.push({ channel, args })
  },
  on(channel: string, func: Listener) {
    addListener(channel, func)
    return () => listeners.get(channel)?.delete(func)
  },
  once(channel: string, func: Listener) {
    const wrapper: Listener = (...args) => {
      listeners.get(channel)?.delete(wrapper)
      func(...args)
    }
    addListener(channel, wrapper)
  },
  removeListener(channel: string, func: Listener) {
    listeners.get(channel)?.delete(func)
  },
  async invoke(channel: string, ...args: unknown[]) {
    invoked.push({ channel, args })
    const handler = handlers.get(channel)
    if (!handler) {
      throw new Error(`No handler registered for '${channel}' (preloadBridge fake)`)
    }
    return handler(...args)
  },
}

export const preloadBridge = {
  ipcRenderer: fakeIpcRenderer,
  sent,
  invoked,
  sentOn<T = unknown>(channel: string): T[] {
    return sent.filter((s) => s.channel === channel).map((s) => s.args[0] as T)
  },
  /** Push a main -> renderer message to every `on`/`once` listener. */
  emit(channel: string, ...args: unknown[]) {
    for (const fn of [...(listeners.get(channel) ?? [])]) fn(...args)
  },
  listenerCount(channel: string) {
    return listeners.get(channel)?.size ?? 0
  },
  handle(channel: string, handler: InvokeHandler) {
    handlers.set(channel, handler)
  },
  /** Install as `window.electron` (+ `captivateScreenshotMode = false`). */
  install(target: Record<string, unknown> = globalThis as Record<string, unknown>) {
    target.electron = { ipcRenderer: fakeIpcRenderer }
    target.captivateScreenshotMode = false
  },
  /**
   * Clear recordings and invoke handlers. Listeners registered by renderer
   * modules are kept (module cache lives per test file); pass
   * `{ listeners: true }` to drop them too.
   */
  reset(options: { listeners?: boolean } = {}) {
    sent.length = 0
    invoked.length = 0
    handlers.clear()
    if (options.listeners) listeners.clear()
  },
}
