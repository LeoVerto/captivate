/**
 * Setup for the jsdom project (`unit-dom`).
 *   - registers @testing-library/jest-dom matchers on Vitest's `expect`
 *   - unmounts React trees after each test (RTL auto-cleanup needs globals)
 *   - guarantees a working jsdom `localStorage` / `sessionStorage`
 *   - clears storage between tests
 *   - lets user-event / RTL async helpers work under `vi.useFakeTimers()`
 */
import '@testing-library/jest-dom/vitest'
import { cleanup } from '@testing-library/react'
import { afterEach, beforeEach, vi } from 'vitest'
import { preloadBridge } from '../fakes/preloadBridge'

// Node >= 25 has a built-in Web Storage `localStorage` global. vitest.config.mts
// disables it with --no-experimental-webstorage; if that flag is ever lost (or a
// different pool ignores execArgv) make sure renderer code still sees jsdom's
// storage rather than Node's (which throws / is a no-op without a backing file).
const jsdomWindow = (globalThis as unknown as { jsdom?: { window: Window } }).jsdom
  ?.window
if (jsdomWindow) {
  for (const key of ['localStorage', 'sessionStorage'] as const) {
    const storage = jsdomWindow[key]
    if (globalThis[key] !== storage) {
      Object.defineProperty(globalThis, key, {
        configurable: true,
        enumerable: true,
        get: () => storage,
      })
    }
  }
}

// RTL's asyncWrapper (used by every `await user.click()`) drains the microtask
// queue with `setTimeout(0)` and only advances the clock when it sees a global
// `jest` with fake timers on; under Vitest fake timers that timeout never fires
// and the await hangs. RTL's check is `typeof jest !== 'undefined'` plus a
// `clock` property on setTimeout (sinon fake timers set it, so Vitest's do too),
// so a minimal `jest` that forwards to Vitest is enough.
Object.defineProperty(globalThis, 'jest', {
  configurable: true,
  writable: true,
  value: {
    advanceTimersByTime: (ms: number) => {
      if (vi.isFakeTimers()) vi.advanceTimersByTime(ms)
    },
  },
})

// window.electron (preload bridge) must exist before renderer modules load.
preloadBridge.install()

beforeEach(() => {
  preloadBridge.reset()
  localStorage.clear()
  sessionStorage.clear()
})

afterEach(() => {
  cleanup()
})
