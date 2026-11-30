/**
 * Determinism helpers. See docs/testing/README.md ("Determinism rules").
 *
 *   seedRandom(42)          // src/math/util random()/randomRanged()/randomBool()
 *                           // AND Math.random, both from one seeded stream
 *   const rng = mulberry32(7)  // standalone PRNG for building inputs
 *   nanoid() -> 't00000000000000000001', … (always on; one counter per test
 *                           file, never reset, so ids are unique per file)
 *
 * Restoring is automatic: test/setup/common.ts calls resetRandomSource() and
 * `restoreMocks: true` restores the Math.random spy after each test.
 * Because of that, call seedRandom() inside the test or in `beforeEach`, never
 * in `beforeAll`: a `beforeAll` seed is undone after the first test, and the
 * rest of the file silently runs on real randomness.
 */
import { vi } from 'vitest'
import { setRandomSource } from '../../src/math/util'

/** Small, fast, well-distributed 32-bit PRNG. Returns floats in [0, 1). */
export function mulberry32(seed: number): () => number {
  let a = seed >>> 0
  return () => {
    a = (a + 0x6d2b79f5) >>> 0
    let t = a
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

export interface SeedRandomOptions {
  /** Also replace Math.random (default true). Many modules call it directly. */
  mathRandom?: boolean
}

/**
 * Route every random source the app uses through one seeded PRNG.
 * Returns the generator so the test can draw from the same stream if needed.
 * Call it in the test or in `beforeEach`, not `beforeAll` (it is undone after
 * every test).
 */
export function seedRandom(seed: number, options: SeedRandomOptions = {}): () => number {
  const rng = mulberry32(seed)
  setRandomSource(rng)
  if (options.mathRandom !== false) {
    vi.spyOn(Math, 'random').mockImplementation(rng)
  }
  return rng
}

/**
 * Fake timers with the conventions used across the suite: fake Date,
 * performance, setTimeout/setInterval/setImmediate, and a fixed start time so
 * Date.now()-based code is reproducible. Pair with `vi.advanceTimersByTime()`
 * (or `await vi.advanceTimersByTimeAsync()` when promises are involved).
 * test/setup/common.ts restores real timers after every test.
 */
export function useFakeClock(startIso = '2026-01-01T00:00:00.000Z') {
  vi.useFakeTimers({
    now: new Date(startIso),
    toFake: [
      'Date',
      'performance',
      'setTimeout',
      'clearTimeout',
      'setInterval',
      'clearInterval',
      'setImmediate',
      'clearImmediate',
    ],
  })
}
