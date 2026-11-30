/**
 * The scheduling decision for publishing the renderer's control state to the
 * engine, extracted unchanged from `index.tsx` so it can be unit-tested with
 * injected timers.
 *
 * - A live-DMX action (see `controlPublishAffectsLiveDmx`) publishes in a
 *   microtask.
 * - Any other action restarts a 64 ms trailing debounce, then publishes on the
 *   next animation frame.
 */
import { controlPublishAffectsLiveDmx } from './actionRouting'

export const CONTROL_STATE_PUBLISH_DEBOUNCE_MS = 64

export interface PublishSchedulerTimers {
  setTimeout: (fn: () => void, ms: number) => ReturnType<typeof setTimeout>
  clearTimeout: (id: ReturnType<typeof setTimeout>) => void
  requestAnimationFrame: (fn: () => void) => number
  cancelAnimationFrame: (id: number) => void
  queueMicrotask: (fn: () => void) => void
}

const globalTimers: PublishSchedulerTimers = {
  setTimeout: (fn, ms) => setTimeout(fn, ms),
  clearTimeout: (id) => clearTimeout(id),
  requestAnimationFrame: (fn) => requestAnimationFrame(fn),
  cancelAnimationFrame: (id) => cancelAnimationFrame(id),
  queueMicrotask: (fn) => queueMicrotask(fn),
}

export interface PublishSchedulerDeps {
  /** Compare against the last published state and send when it changed. */
  publishIfChanged: () => void
  timers?: PublishSchedulerTimers
  debounceMs?: number
}

export function createControlStatePublishScheduler({
  publishIfChanged,
  timers = globalTimers,
  debounceMs = CONTROL_STATE_PUBLISH_DEBOUNCE_MS,
}: PublishSchedulerDeps) {
  let pendingRaf: number | null = null
  let immediateQueued = false
  let debounceTimer: ReturnType<typeof setTimeout> | null = null

  function publish() {
    pendingRaf = null
    if (debounceTimer !== null) {
      timers.clearTimeout(debounceTimer)
      debounceTimer = null
    }
    publishIfChanged()
  }

  /** Call after every store change with the type of the last dispatched action. */
  function schedule(lastActionType: string | null) {
    const immediate = controlPublishAffectsLiveDmx(lastActionType)
    if (debounceTimer !== null) {
      timers.clearTimeout(debounceTimer)
      debounceTimer = null
    }

    if (immediate) {
      if (!immediateQueued) {
        immediateQueued = true
        timers.queueMicrotask(() => {
          immediateQueued = false
          publish()
        })
      }
      return
    }

    debounceTimer = timers.setTimeout(() => {
      debounceTimer = null
      if (pendingRaf !== null) {
        return
      }
      pendingRaf = timers.requestAnimationFrame(publish)
    }, debounceMs)
  }

  /** Drop any pending frame/debounce (used before a final publish on unload). */
  function cancelPending() {
    if (pendingRaf !== null) {
      timers.cancelAnimationFrame(pendingRaf)
      pendingRaf = null
    }
    if (debounceTimer !== null) {
      timers.clearTimeout(debounceTimer)
      debounceTimer = null
    }
  }

  return { schedule, publish, cancelPending }
}
