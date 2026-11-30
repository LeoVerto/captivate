/**
 * Shared timing helpers for tests (consolidated from I1's engineHarness,
 * I2's processErrors and I3's remoteControlHarness; those modules re-export
 * these under their old names).
 *
 * Two clocks:
 *
 * - `sleep(ms)` uses whatever `setTimeout` is installed **when it is called**,
 *   so under `vi.useFakeTimers()` it only resolves when the test advances
 *   time. Use it in real-time integration tests (engine loop, real sockets).
 * - `realDelay`, `waitUntil` and `withinMs` use the real `setTimeout` captured
 *   when this module is first imported, so they keep working while a test has
 *   fake timers installed (for example to wait for a real socket event).
 *
 * Prefer waiting on a condition (`waitUntil`, `vi.waitFor`, a capture's
 * `waitForCount`) over a fixed sleep; see the determinism rules in
 * docs/testing/README.md.
 */

const realSetTimeout = globalThis.setTimeout
const realClearTimeout = globalThis.clearTimeout

/** The real-clock `setTimeout`/`clearTimeout`, captured at import. */
export { realSetTimeout, realClearTimeout }

/** Sleep on the current clock (fake timers apply if installed). */
export function sleep(ms: number): Promise<void> {
  return new Promise<void>((resolve) => setTimeout(resolve, ms))
}

/** Sleep on the real clock (fake timers do not affect it). */
export function realDelay(ms: number): Promise<void> {
  return new Promise((resolve) => realSetTimeout(resolve, ms))
}

/** Resolve when `pred()` is true, polling every 5 ms on the real clock. */
export async function waitUntil(
  pred: () => boolean,
  { timeoutMs = 3000, label = 'condition' }: { timeoutMs?: number; label?: string } = {}
): Promise<void> {
  const deadline = performance.now() + timeoutMs
  while (!pred()) {
    if (performance.now() > deadline) throw new Error(`timed out waiting for ${label}`)
    await realDelay(5)
  }
}

/** Race a promise against the real clock; resolves `{ timedOut }`. */
export async function withinMs<T>(
  promise: Promise<T>,
  ms: number
): Promise<{ timedOut: false; value: T } | { timedOut: true }> {
  let timer: ReturnType<typeof setTimeout> | undefined
  const timeout = new Promise<{ timedOut: true }>((resolve) => {
    timer = realSetTimeout(() => resolve({ timedOut: true }), ms)
  })
  try {
    return await Promise.race([
      promise.then((value) => ({ timedOut: false as const, value })),
      timeout,
    ])
  } finally {
    realClearTimeout(timer)
  }
}

/** Let pending I/O callbacks, nextTicks and microtasks run (two `setImmediate` turns). */
export function flushIo(): Promise<void> {
  return new Promise((resolve) => setImmediate(() => setImmediate(resolve)))
}
