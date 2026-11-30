import { describe, expect, it, vi } from 'vitest'
import { mulberry32 } from 'test/helpers/determinism'
import {
  PeriodTracker,
  beatsIn,
  beatsLeft,
  beatsWithPhaseOffset,
  initTimeState,
  isNewPeriod,
} from './TimeState'

describe('initTimeState', () => {
  it('starts stopped at 90 BPM with a 4-beat quantum', () => {
    const state = initTimeState()
    expect(state).toMatchObject({
      bpm: 90,
      beats: 0,
      phase: 0,
      numPeers: 0,
      isEnabled: false,
      isPlaying: false,
      isStartStopSyncEnabled: false,
      quantum: 4,
      dt: 0,
    })
  })

  it('returns a fresh object each call', () => {
    expect(initTimeState()).not.toBe(initTimeState())
  })
})

describe('isNewPeriod', () => {
  it('is true exactly when a period boundary is crossed', () => {
    expect(isNewPeriod(0.9, 1.1, 1)).toBe(true)
    expect(isNewPeriod(1.1, 1.9, 1)).toBe(false)
    expect(isNewPeriod(3.9, 4.0, 4)).toBe(true)
    expect(isNewPeriod(0, 0.01, 4)).toBe(false)
  })

  it('fires when landing exactly on the boundary, not when leaving it', () => {
    expect(isNewPeriod(0.99, 1, 1)).toBe(true)
    expect(isNewPeriod(1, 1.5, 1)).toBe(false)
  })

  it('works for fractional periods', () => {
    expect(isNewPeriod(0.2, 0.3, 0.25)).toBe(true)
    expect(isNewPeriod(0.3, 0.4, 0.25)).toBe(false)
  })

  it('crosses boundaries of a negative (phase-shifted) clock once, in the right direction', () => {
    expect(isNewPeriod(-0.5, 0.5, 1)).toBe(true)
    expect(isNewPeriod(-1.5, -0.5, 1)).toBe(true)
    expect(isNewPeriod(-0.9, -0.1, 1)).toBe(false)
  })

  it('is false for a stalled or rewinding clock', () => {
    expect(isNewPeriod(2, 2, 1)).toBe(false)
    expect(isNewPeriod(5, 1, 1)).toBe(false)
  })

  it('is false for invalid periods and non-finite beats', () => {
    for (const period of [0, -1, NaN, Infinity]) {
      expect(isNewPeriod(0, 10, period)).toBe(false)
    }
    expect(isNewPeriod(NaN, 1, 1)).toBe(false)
    expect(isNewPeriod(0, NaN, 1)).toBe(false)
    expect(isNewPeriod(-Infinity, 1, 1)).toBe(false)
  })

  it('counts every boundary when stepping in sub-period increments (property)', () => {
    const rng = mulberry32(5)
    for (let run = 0; run < 100; run++) {
      const period = [0.25, 0.5, 1, 2, 3, 4, 8][Math.floor(rng() * 7)]
      let beats = rng() * 20 - 10
      const start = beats
      let fired = 0
      for (let i = 0; i < 400; i++) {
        const next = beats + rng() * period * 0.9 // always smaller than one period
        if (isNewPeriod(beats, next, period)) fired++
        beats = next
      }
      expect(fired).toBe(Math.floor(beats / period) - Math.floor(start / period))
    }
  })
})

describe('beatsWithPhaseOffset', () => {
  it('adds the offset', () => {
    expect(beatsWithPhaseOffset(4, 1.5)).toBe(5.5)
    expect(beatsWithPhaseOffset(4, -1)).toBe(3)
  })

  it('returns the beats unchanged when the offset is missing, zero or invalid', () => {
    expect(beatsWithPhaseOffset(4, undefined)).toBe(4)
    expect(beatsWithPhaseOffset(4, 0)).toBe(4)
    expect(beatsWithPhaseOffset(4, NaN)).toBe(4)
    expect(beatsWithPhaseOffset(4, Infinity)).toBe(4)
  })

  it('passes non-finite beats straight through', () => {
    expect(beatsWithPhaseOffset(NaN, 1)).toBeNaN()
    expect(beatsWithPhaseOffset(Infinity, 1)).toBe(Infinity)
  })
})

describe('beatsIn / beatsLeft', () => {
  it('measure position within a period', () => {
    expect(beatsIn(5.5, 4)).toBeCloseTo(1.5, 12)
    expect(beatsLeft(5.5, 4)).toBeCloseTo(2.5, 12)
    expect(beatsIn(8, 4)).toBe(0)
    expect(beatsLeft(8, 4)).toBe(4)
  })

  it('beatsIn + beatsLeft always equals the period for non-negative beats (property)', () => {
    const rng = mulberry32(8)
    for (let i = 0; i < 500; i++) {
      const period = 0.25 + rng() * 15
      const beats = rng() * 500
      const into = beatsIn(beats, period)
      expect(into).toBeGreaterThanOrEqual(0)
      expect(into).toBeLessThan(period)
      expect(into + beatsLeft(beats, period)).toBeCloseTo(period, 9)
    }
  })

  it.fails('BUG-U4-04: negative beats wrap into [0, period) like positive ones', () => {
    expect(beatsIn(-1, 4)).toBeCloseTo(3, 12)
    expect(beatsLeft(-1, 4)).toBeCloseTo(1, 12)
    expect(beatsLeft(-1, 4)).toBeLessThanOrEqual(4)
  })

  it.fails('BUG-U4-05: a period of 0 does not produce NaN', () => {
    expect(Number.isFinite(beatsIn(3, 0))).toBe(true)
    expect(Number.isFinite(beatsLeft(3, 0))).toBe(true)
  })
})

describe('PeriodTracker', () => {
  it('first call returns false even when it already sits past a boundary', () => {
    const tracker = new PeriodTracker()
    expect(tracker.isNewPeriod(2.5, 1)).toBe(false)
  })

  it('then reports each boundary once', () => {
    const tracker = new PeriodTracker()
    tracker.isNewPeriod(0.1, 1)
    expect(tracker.isNewPeriod(0.6, 1)).toBe(false)
    expect(tracker.isNewPeriod(1.1, 1)).toBe(true)
    expect(tracker.isNewPeriod(1.6, 1)).toBe(false)
    expect(tracker.isNewPeriod(2.01, 1)).toBe(true)
  })

  it('tracks a different target period per call', () => {
    const tracker = new PeriodTracker()
    tracker.isNewPeriod(0, 4)
    expect(tracker.isNewPeriod(1.2, 1)).toBe(true)
    expect(tracker.isNewPeriod(2.2, 4)).toBe(false)
  })

  it('ignores a rewind (beats go backwards) and then continues', () => {
    const tracker = new PeriodTracker()
    tracker.isNewPeriod(10.2, 1)
    expect(tracker.isNewPeriod(2.0, 1)).toBe(false)
    expect(tracker.isNewPeriod(3.1, 1)).toBe(true)
  })

  it.fails('BUG-U4-06: first-call result must not depend on the wall clock (beatsLast is seeded with Date.now() ms)', () => {
    // `beatsLast` is initialised with Date.now() (milliseconds), not beats. On a
    // real clock that is ~1.7e12, so the first call is always false. With the
    // clock at 0 it behaves like beatsLast = 0 and fires.
    vi.useFakeTimers()
    vi.setSystemTime(0)
    const tracker = new PeriodTracker()
    // Intended: the first observation has no predecessor, so it cannot be a new period.
    expect(tracker.isNewPeriod(5, 4)).toBe(false)
  })

  it('is false on the first call with a realistic clock (the unit mix-up is harmless today)', () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-01-01T00:00:00Z'))
    expect(new PeriodTracker().isNewPeriod(5, 4)).toBe(false)
  })
})
