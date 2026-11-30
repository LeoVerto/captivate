import { beforeEach, describe, expect, it, vi } from 'vitest'
import {
  CONTROL_STATE_PUBLISH_DEBOUNCE_MS,
  createControlStatePublishScheduler,
  type PublishSchedulerTimers,
} from './controlStatePublishScheduler'

const FRAME_MS = 16

/** Timers backed by vitest fake timers; rAF is a 16 ms timeout; microtasks run on `flushMicrotasks`. */
function makeScheduler() {
  const published: number[] = []
  let microtasks: Array<() => void> = []
  const timers: PublishSchedulerTimers = {
    setTimeout: (fn, ms) => setTimeout(fn, ms),
    clearTimeout: (id) => clearTimeout(id),
    requestAnimationFrame: (fn) => setTimeout(fn, FRAME_MS) as unknown as number,
    cancelAnimationFrame: (id) => clearTimeout(id as unknown as ReturnType<typeof setTimeout>),
    queueMicrotask: (fn) => {
      microtasks.push(fn)
    },
  }
  const scheduler = createControlStatePublishScheduler({
    publishIfChanged: () => published.push(Date.now()),
    timers,
  })
  return {
    scheduler,
    published,
    flushMicrotasks() {
      const run = microtasks
      microtasks = []
      run.forEach((fn) => fn())
    },
  }
}

beforeEach(() => {
  vi.useFakeTimers({ now: 0 })
})

describe('control state publish scheduler', () => {
  it('a single non-live action publishes after the 64 ms debounce plus one frame', () => {
    const { scheduler, published } = makeScheduler()
    scheduler.schedule('scenes/setBaseParams')
    vi.advanceTimersByTime(CONTROL_STATE_PUBLISH_DEBOUNCE_MS - 1)
    expect(published).toEqual([])
    vi.advanceTimersByTime(1 + FRAME_MS)
    expect(published).toEqual([CONTROL_STATE_PUBLISH_DEBOUNCE_MS + FRAME_MS])
  })

  it('a live-DMX action publishes in a microtask, and several coalesce into one', () => {
    const { scheduler, published, flushMicrotasks } = makeScheduler()
    scheduler.schedule('gui/setBlackout')
    scheduler.schedule('mixer/setOverwrite')
    expect(published).toEqual([])
    flushMicrotasks()
    expect(published).toHaveLength(1)
  })

  it('a live action cancels a pending debounce (no double publish)', () => {
    const { scheduler, published, flushMicrotasks } = makeScheduler()
    scheduler.schedule('scenes/setBaseParams')
    scheduler.schedule('gui/setBlackout')
    flushMicrotasks()
    vi.advanceTimersByTime(500)
    expect(published).toHaveLength(1)
  })

  it('publish() and cancelPending() clear any pending frame and debounce', () => {
    const { scheduler, published } = makeScheduler()
    scheduler.schedule('scenes/setBaseParams')
    scheduler.cancelPending()
    vi.advanceTimersByTime(500)
    expect(published).toEqual([])
    scheduler.schedule('scenes/setBaseParams')
    scheduler.publish()
    expect(published).toHaveLength(1)
    vi.advanceTimersByTime(500)
    expect(published).toHaveLength(1)
  })

  it('the trailing debounce restarts on every dispatch (characterisation of the mechanism)', () => {
    const { scheduler, published } = makeScheduler()
    for (let i = 0; i < 10; i++) {
      scheduler.schedule('scenes/setBaseParams')
      vi.advanceTimersByTime(40)
    }
    expect(published).toEqual([])
  })
})

describe('BUG-W4 (debounce): continuous streams must not starve master and E-STOP publication', () => {
  /** A fader / CC stream: one master change every 20 ms for 1 s, with an action fired at 500 ms. */
  function streamWith(action: string) {
    const h = makeScheduler()
    let firedAt = -1
    for (let t = 0; t < 1000; t += 20) {
      if (t === 500) {
        h.scheduler.schedule(action)
        firedAt = Date.now()
      } else {
        h.scheduler.schedule('scenes/setMaster')
      }
      h.flushMicrotasks()
      vi.advanceTimersByTime(20)
    }
    return { ...h, firedAt }
  }

  it.fails('BUG-W4: an E-STOP dispatched during a master stream is published within one 20 ms frame', () => {
    const { published, firedAt } = streamWith('scenes/setAtmosEStop')
    const after = published.filter((t) => t >= firedAt)
    expect(after.length).toBeGreaterThan(0)
    expect(after[0] - firedAt).toBeLessThanOrEqual(20)
  })

  it.fails('BUG-W4: the master stream itself reaches the engine while it is being dragged (at least every 100 ms)', () => {
    const { published } = streamWith('scenes/setMaster')
    expect(published.filter((t) => t < 1000).length).toBeGreaterThanOrEqual(8)
  })

  it('a live-classified action (blackout) is published immediately even in the middle of the same stream', () => {
    const { published, firedAt } = streamWith('gui/setBlackout')
    const after = published.filter((t) => t >= firedAt)
    expect(after[0] - firedAt).toBeLessThanOrEqual(20)
  })
})
