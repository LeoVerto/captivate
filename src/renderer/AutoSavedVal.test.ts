/**
 * localStorage snapshot ring used for session recovery: 12 slots, slot n is
 * refreshed every 2^n saves (one save per 5 s tick).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import AutoSavedVal, { printTimePassed } from './AutoSavedVal'

const TICK = 5000
const SLOTS = 12
const key = (slot: number) => `t-cache-${slot}`

function make(getCurrent: () => unknown) {
  return new AutoSavedVal<unknown>('t', getCurrent)
}

function slotData(slot: number): unknown {
  const raw = localStorage.getItem(key(slot))
  return raw === null ? null : JSON.parse(raw).data
}

/** Advance whole save ticks. A thrown tick error is swallowed (it would be an uncaught timer error). */
function tick(n = 1) {
  const errors: unknown[] = []
  for (let i = 0; i < n; i++) {
    try {
      vi.advanceTimersByTime(TICK)
    } catch (e) {
      errors.push(e)
    }
  }
  return errors
}

beforeEach(() => {
  vi.useFakeTimers()
  vi.setSystemTime(new Date('2026-06-01T12:00:00Z'))
  vi.spyOn(console, 'warn').mockImplementation(() => undefined)
})
afterEach(() => vi.useRealTimers())

describe('AutoSavedVal basic persistence', () => {
  it('writes nothing until the first 5 s tick', () => {
    const v = make(() => ({ n: 1 }))
    expect(localStorage.length).toBe(0)
    tick()
    expect(slotData(0)).toEqual({ n: 1 })
    v.stop()
  })

  it('slot 0 always holds the latest state', () => {
    let n = 0
    const v = make(() => ({ n: ++n }))
    tick(7)
    expect(slotData(0)).toEqual({ n: 7 })
    v.stop()
  })

  it('stores a dated envelope and keeps a running save count', () => {
    const v = make(() => 'x')
    tick(3)
    const env = JSON.parse(localStorage.getItem(key(0))!)
    expect(env.data).toBe('x')
    expect(env.dateStamp).toBe(Date.now())
    expect(localStorage.getItem('t_cache_count')).toBe('3')
    v.stop()
  })

  it('stop() halts periodic writes; start() resumes them', () => {
    let n = 0
    const v = make(() => ++n)
    tick(2)
    v.stop()
    tick(5)
    expect(slotData(0)).toBe(2)
    v.start()
    tick(1)
    expect(slotData(0)).toBe(3)
    v.stop()
  })

  it('start() while running does not create a second interval', () => {
    let calls = 0
    const v = make(() => ++calls)
    v.start()
    v.start()
    tick(1)
    expect(calls).toBe(1)
    v.stop()
  })

  it('pausePeriodicWrites / resumePeriodicWrites (file autosave owns persistence)', () => {
    let n = 0
    const v = make(() => ++n)
    v.pausePeriodicWrites()
    tick(3)
    expect(localStorage.getItem(key(0))).toBeNull()
    v.resumePeriodicWrites()
    tick(1)
    expect(slotData(0)).toBe(1)
    v.stop()
  })

  it('flush() writes immediately, even while paused', () => {
    const v = make(() => ({ now: true }))
    v.pausePeriodicWrites()
    v.flush()
    expect(slotData(0)).toEqual({ now: true })
    v.stop()
  })

  it('flush() always forces a write of the current state (it clears the dedupe snapshot)', () => {
    let n = 0
    const v = make(() => ++n)
    v.flush()
    v.flush()
    expect(slotData(0)).toBe(2)
    v.stop()
  })

  // writeLatest skips the write when the serialised snapshot equals the last
  // one (`lastSerializedSnapshot`), but the string it compares embeds
  // `dateStamp: Date.now()`, so two ticks never match: an idle session
  // rewrites slot 0 every 5 s and rotates identical states through the ring.
  it.fails('BUG-U7-08: an unchanged state is not rewritten to slot 0 on every tick', () => {
    const setItem = vi.spyOn(Storage.prototype, 'setItem')
    const v = make(() => ({ unchanged: true }))
    tick(4)
    const slot0Writes = setItem.mock.calls.filter(([k]) => k === key(0)).length
    expect(slot0Writes).toBe(1)
    v.stop()
  })

  it('uses requestIdleCallback when available', () => {
    const ric = vi.fn((cb: () => void, _options?: unknown) => cb())
    vi.stubGlobal('requestIdleCallback', ric)
    const v = make(() => 1)
    tick(1)
    expect(ric).toHaveBeenCalledTimes(1)
    expect(ric.mock.calls[0]![1]).toEqual({ timeout: 2000 })
    expect(slotData(0)).toBe(1)
    v.stop()
  })
})

describe('AutoSavedVal 12-slot rotation', () => {
  it('slot n only changes on saves where count % 2^n === 0 (every 2^n saves)', () => {
    let n = 0
    const v = make(() => ++n)
    const TOTAL = 80
    const history: unknown[][] = []
    for (let i = 0; i < TOTAL; i++) {
      tick(1)
      history.push(Array.from({ length: SLOTS }, (_, s) => slotData(s)))
    }
    v.stop()
    for (let slot = 1; slot < SLOTS; slot++) {
      for (let i = 1; i < TOTAL; i++) {
        const changed = history[i]![slot] !== history[i - 1]![slot]
        if (changed) {
          // tick index i corresponds to save count i (0-based)
          expect(i % 2 ** slot, `slot ${slot} changed at save ${i}`).toBe(0)
        }
      }
    }
  })

  it('older slots hold progressively older states', () => {
    let n = 0
    const v = make(() => ++n)
    tick(70)
    v.stop()
    // 70 saves have populated slots 0..6 (slot k first fills at save 2^k - 1).
    const values = Array.from({ length: 7 }, (_, s) => slotData(s) as number)
    for (let s = 1; s < values.length; s++) {
      expect(values[s]!).toBeLessThan(values[s - 1]!)
    }
    // slot s is copied from slot s-1 every 2^s saves, so its age is below 2^(s+1) saves.
    for (let s = 1; s < 7; s++) {
      expect(values[0]! - values[s]!).toBeLessThanOrEqual(2 ** (s + 1))
    }
  })

  it('never keeps more than 12 slots', () => {
    const v = make(() => 1)
    tick(5000)
    v.stop()
    const keys = Object.keys(localStorage).filter((k) => k.startsWith('t-cache-'))
    expect(keys).toHaveLength(SLOTS)
    expect(localStorage.getItem(key(12))).toBeNull()
  })

  it('loadAll returns present slots newest-first, loadLatest the slot-0 data', () => {
    let n = 0
    const v = make(() => ++n)
    tick(4)
    expect(v.loadLatest()).toBe(4)
    const all = v.loadAll().map((d) => d.data as number)
    expect(all[0]).toBe(4)
    expect(all).toEqual([...all].sort((a, b) => b - a))
    v.stop()
  })

  it('loadLatest is null with nothing saved; load(slot) returns the dated record', () => {
    const v = make(() => 1)
    expect(v.loadLatest()).toBeNull()
    expect(v.load(3)).toBeNull()
    expect(v.loadAll()).toEqual([])
    v.stop()
  })

  it('loadLatest throws on a corrupt slot-0 (callers must catch)', () => {
    localStorage.setItem(key(0), '{not json')
    const v = make(() => 1)
    expect(() => v.loadLatest()).toThrow()
    v.stop()
  })

  it('loadAll throws if ANY slot is corrupt (BUG-C4 source)', () => {
    localStorage.setItem(key(0), JSON.stringify({ dateStamp: 1, data: 'ok' }))
    localStorage.setItem(key(2), '###')
    const v = make(() => 1)
    expect(() => v.loadAll()).toThrow()
    v.stop()
  })
})

describe('AutoSavedVal storage failures', () => {
  function quotaOn(predicate: (k: string) => boolean) {
    const real = Storage.prototype.setItem
    return vi.spyOn(Storage.prototype, 'setItem').mockImplementation(function (this: Storage, k: string, v: string) {
      if (predicate(k)) {
        const e = new Error('The quota has been exceeded.')
        e.name = 'QuotaExceededError'
        throw e
      }
      return real.call(this, k, v)
    })
  }

  it('quota error writing slot 0 is swallowed (logged) and the next tick retries', () => {
    let n = 0
    const v = make(() => ++n)
    const spy = quotaOn((k) => k === key(0))
    expect(tick(2)).toEqual([])
    expect(localStorage.getItem(key(0))).toBeNull()
    spy.mockRestore()
    tick(1)
    expect(slotData(0)).toBe(3)
    v.stop()
  })

  // The rotation copies (setItem on slots >= 1) are not guarded. When one of
  // them hits the quota, run() throws before slot 0 is written and before the
  // save count advances, so every later tick fails identically and autosave
  // stops without any visible signal (src/renderer/AutoSavedVal.ts updateSaves).
  it.fails('BUG-U2-07: a quota error while rotating older slots must not stop slot 0 from being saved', () => {
    let n = 0
    const v = make(() => ++n)
    tick(4) // seeds slots 0..2
    const spy = quotaOn((k) => /-cache-[1-9]/.test(k))
    tick(3)
    spy.mockRestore()
    v.stop()
    expect(slotData(0)).toBe(7)
  })

  it.fails('BUG-U2-07: the save counter keeps advancing when a rotation write fails', () => {
    const v = make(() => 1)
    tick(4)
    const spy = quotaOn((k) => /-cache-[1-9]/.test(k))
    tick(4)
    spy.mockRestore()
    v.stop()
    expect(Number(localStorage.getItem('t_cache_count'))).toBe(8)
  })

  // getCurrent() (which serialises the whole redux state) is evaluated as an
  // argument BEFORE writeLatest's try block, so an exception there escapes the
  // timer callback as an uncaught error instead of being logged like a quota error.
  it.fails('BUG-U2-08: an exception while snapshotting the state is contained and logged, not thrown from the timer', () => {
    let boom = false
    const v = make(() => {
      if (boom) throw new Error('state exploded')
      return 1
    })
    tick(2)
    boom = true
    const errors = tick(1)
    boom = false
    v.stop()
    expect(errors).toEqual([])
  })

  it('after a snapshot exception the next tick recovers', () => {
    let boom = false
    const v = make(() => {
      if (boom) throw new Error('state exploded')
      return 1
    })
    tick(2)
    boom = true
    tick(1)
    boom = false
    tick(1)
    expect(slotData(0)).toBe(1)
    v.stop()
  })
})

describe('printTimePassed', () => {
  const at = (msAgo: number) => ({ dateStamp: Date.now() - msAgo, data: null })
  it('formats seconds, minutes, hours', () => {
    expect(printTimePassed(at(30_000))).toBe('30 secs')
    expect(printTimePassed(at(5 * 60_000))).toBe('5 mins')
    expect(printTimePassed(at(3 * 3_600_000))).toBe('3 hours')
  })
})
