/**
 * Setup shared by every project: determinism defaults.
 *   - nanoid is deterministic; its counter is NOT reset between tests (it
 *     starts at 1 per test file, because Vitest isolates module state per
 *     file). Resetting per test re-issued ids minted at import time or in
 *     `beforeAll` and silently overwrote `byId` entries.
 *   - src/math/util random source is restored to Math.random after each test
 *   - real timers are restored after each test (a test that forgets
 *     `vi.useRealTimers()` cannot leak fake timers into the next one)
 */
import { afterEach, vi } from 'vitest'
import { resetRandomSource } from '../../src/math/util'

afterEach(() => {
  vi.useRealTimers()
  resetRandomSource()
})
