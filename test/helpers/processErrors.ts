/**
 * The one uncaught-error capture for tests: record `uncaughtException` /
 * `unhandledRejection` while a test runs, so a failure that would crash (or
 * spam) the Electron main process becomes an assertion instead of a Vitest
 * "Unhandled error". (In Electron's main process an uncaught exception does
 * not exit; the default handler shows a modal error box, during which
 * main-process JS such as the Art-Net interval most likely cannot run.)
 *
 * Three ways to use it:
 *
 * 1. Guard a whole file (a normal test that leaks an uncaught error fails;
 *    `it.fails` tests are exempt; a test that expects the error calls
 *    `allow()`):
 *
 *      const proc = guardProcessErrors()
 *      it('…', () => { …; proc.current.allow() })
 *
 *    Call it at the top level, before other `afterEach` hooks, so the check
 *    runs last and also sees errors raised during teardown.
 *
 * 2. Explicit hooks (I2 style):
 *
 *      let proc: ProcessErrorCapture
 *      beforeEach(() => { proc = captureProcessErrors() })
 *      afterEach((ctx) => { assertNoProcessErrors(proc, ctx) })
 *
 * 3. Ad hoc, asserting yourself (I1 style):
 *
 *      const errors = captureProcessErrors()
 *      try { …; expect(errors.uncaught).toEqual([]) } finally { errors.restore() }
 *
 * Vitest's own listeners are detached while capturing and put back by
 * `restore()`, which is idempotent.
 *
 * Wrappers kept for existing tests: `captureUncaught()` / `guardUncaught()` in
 * `remoteControlHarness.ts` (errors as a flat list) and `captureProcessErrors`
 * re-exported from `engineHarness.ts`.
 */
import { afterEach, beforeEach, expect } from 'vitest'

export { flushIo } from './timing'

export interface CapturedProcessError {
  kind: 'uncaughtException' | 'unhandledRejection'
  error: unknown
}

export interface ProcessErrorCapture {
  /** Every captured event, in order. */
  readonly errors: CapturedProcessError[]
  /** Errors from `uncaughtException` only (a fresh array on each read). */
  readonly uncaught: unknown[]
  /** Reasons from `unhandledRejection` only (a fresh array on each read). */
  readonly rejections: unknown[]
  /** Messages only, for readable `toEqual([])` diffs. */
  messages(): string[]
  /** Mark the recorded errors as expected (a characterisation test of a known bug). */
  allow(): void
  readonly allowed: boolean
  restore(): CapturedProcessError[]
}

type Kind = CapturedProcessError['kind']
const KINDS: Kind[] = ['uncaughtException', 'unhandledRejection']

export function captureProcessErrors(): ProcessErrorCapture {
  const errors: CapturedProcessError[] = []
  const saved = new Map<Kind, ((...args: unknown[]) => void)[]>()
  const mine = new Map<Kind, (error: unknown) => void>()
  for (const kind of KINDS) {
    saved.set(kind, process.listeners(kind as 'uncaughtException') as never)
    process.removeAllListeners(kind)
    const listener = (error: unknown) => {
      errors.push({ kind, error })
    }
    mine.set(kind, listener)
    process.on(kind as 'uncaughtException', listener)
  }
  let restored = false
  let allowed = false
  return {
    errors,
    get uncaught() {
      return errors.filter((e) => e.kind === 'uncaughtException').map((e) => e.error)
    },
    get rejections() {
      return errors.filter((e) => e.kind === 'unhandledRejection').map((e) => e.error)
    },
    messages() {
      return errors.map(({ kind, error }) => {
        const message = error instanceof Error ? error.message : String(error)
        return `${kind}: ${message}`
      })
    },
    allow() {
      allowed = true
    },
    get allowed() {
      return allowed
    },
    restore() {
      if (!restored) {
        restored = true
        for (const kind of KINDS) {
          process.off(kind as 'uncaughtException', mine.get(kind)!)
          for (const listener of saved.get(kind) ?? []) {
            process.on(kind as 'uncaughtException', listener as never)
          }
        }
      }
      return errors
    },
  }
}

interface TaskContext {
  task: { fails?: boolean }
}

/**
 * For `afterEach((ctx) => assertNoProcessErrors(proc, ctx))`: restores the
 * listeners and fails a normal test that left uncaught errors behind.
 * `it.fails` tests are exempt (they may be proving exactly that), and so is a
 * test that called `allow()`.
 */
export function assertNoProcessErrors(capture: ProcessErrorCapture | undefined, ctx: TaskContext): void {
  if (capture === undefined) return
  capture.restore()
  if (ctx.task.fails === true || capture.allowed) return
  expect(capture.messages(), 'uncaught errors during the test').toEqual([])
}

/**
 * Install `captureProcessErrors()` around every test of the calling file.
 * After each test the listeners are restored, and a normal test (not
 * `it.fails`) that recorded an uncaught error fails, unless it called
 * `proc.current.allow()`. The failure message carries the first error's stack.
 */
export function guardProcessErrors(): { readonly current: ProcessErrorCapture } {
  let current: ProcessErrorCapture | null = null
  beforeEach(() => {
    current = captureProcessErrors()
  })
  afterEach((ctx) => {
    const cap = current
    current = null
    if (cap === null) return
    cap.restore()
    if (cap.errors.length > 0 && !cap.allowed && ctx.task.fails !== true) {
      const first = cap.errors[0]!.error
      throw new Error(
        `${String(cap.errors.length)} uncaught error(s) escaped during this test; first: ` +
          (first instanceof Error ? (first.stack ?? first.message) : String(first))
      )
    }
  })
  return {
    get current() {
      if (current === null) throw new Error('guardProcessErrors: no test is running')
      return current
    },
  }
}
