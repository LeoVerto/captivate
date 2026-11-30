import { describe, expect, it } from 'vitest'
import { mulberry32 } from 'test/helpers/determinism'
import { msUntilNextBeatBoundary, nextBeatBoundaryStrict } from './sceneBeatQuantize'
import {
  ENGINE_REALTIME_POLL_INTERVAL_MS,
  ENGINE_REALTIME_TICK_HZ,
} from './engineRealtimeRate'

// Intended semantics (documented in the source): a quantized scene switch
// lands on the next whole-beat boundary that is STRICTLY after "now". When the
// clock already sits exactly on a beat, the switch waits one full beat rather
// than firing immediately. Only 1-beat quantisation exists in this module
// (there is no 2/4/8-beat variant).
describe('nextBeatBoundaryStrict', () => {
  it('returns the next integer beat', () => {
    expect(nextBeatBoundaryStrict(0.2)).toBe(1)
    expect(nextBeatBoundaryStrict(3.5)).toBe(4)
    expect(nextBeatBoundaryStrict(3.999)).toBe(4)
  })

  it('when already exactly on a beat, waits for the following beat', () => {
    expect(nextBeatBoundaryStrict(4)).toBe(5)
    expect(nextBeatBoundaryStrict(0)).toBe(1)
    expect(nextBeatBoundaryStrict(128)).toBe(129)
  })

  it('treats float dust just above a beat as being on the beat', () => {
    expect(nextBeatBoundaryStrict(4 + 1e-9)).toBe(5)
    expect(nextBeatBoundaryStrict(4 + 5e-8)).toBe(5)
  })

  it('a hair before a beat targets that beat', () => {
    expect(nextBeatBoundaryStrict(4 - 1e-9)).toBe(4)
  })

  it('handles negative beats', () => {
    expect(nextBeatBoundaryStrict(-0.5) + 0).toBe(0)
    expect(nextBeatBoundaryStrict(-1)).toBe(0)
    expect(nextBeatBoundaryStrict(-3.2)).toBe(-3)
  })

  it('treats non-finite input as beat 0', () => {
    expect(nextBeatBoundaryStrict(NaN)).toBe(1)
    expect(nextBeatBoundaryStrict(Infinity)).toBe(1)
    expect(nextBeatBoundaryStrict(-Infinity)).toBe(1)
  })

  it('always returns an integer strictly after the input, at most one beat away (property)', () => {
    const rng = mulberry32(3)
    for (let i = 0; i < 5000; i++) {
      const beats = (rng() - 0.3) * 2000
      const target = nextBeatBoundaryStrict(beats)
      expect(Number.isInteger(target)).toBe(true)
      expect(target).toBeGreaterThan(beats)
      expect(target - beats).toBeLessThanOrEqual(1 + 1e-6)
    }
  })

  it('every integer beat maps to the next integer (property)', () => {
    for (let n = -50; n <= 200; n++) {
      expect(nextBeatBoundaryStrict(n)).toBe(n + 1)
    }
  })
})

describe('msUntilNextBeatBoundary', () => {
  it('computes the wait from beats and bpm', () => {
    // 120 BPM: one beat = 500 ms. Half a beat to go.
    expect(msUntilNextBeatBoundary({ beats: 3.5, bpm: 120 })).toBeCloseTo(250, 9)
    expect(msUntilNextBeatBoundary({ beats: 3.75, bpm: 60 })).toBeCloseTo(250, 9)
    expect(msUntilNextBeatBoundary({ beats: 3.25, bpm: 174 })).toBeCloseTo((0.75 / 174) * 60000, 9)
  })

  it('on a beat it waits a whole beat', () => {
    expect(msUntilNextBeatBoundary({ beats: 8, bpm: 120 })).toBeCloseTo(500, 9)
    expect(msUntilNextBeatBoundary({ beats: 0, bpm: 60 })).toBeCloseTo(1000, 9)
  })

  it('falls back to 120 BPM for non-positive or non-finite tempo', () => {
    for (const bpm of [0, -90, NaN]) {
      expect(msUntilNextBeatBoundary({ beats: 3.5, bpm })).toBeCloseTo(250, 9)
    }
  })

  it('an infinite tempo also falls back to 120 BPM', () => {
    expect(msUntilNextBeatBoundary({ beats: 3.5, bpm: Infinity })).toBe(250)
  })

  it('treats non-finite beats as 0', () => {
    expect(msUntilNextBeatBoundary({ beats: NaN, bpm: 120 })).toBeCloseTo(500, 9)
  })

  it('is within (0, one beat] for sane tempos and lands on an integer beat (property)', () => {
    const rng = mulberry32(17)
    for (let i = 0; i < 2000; i++) {
      const bpm = 20 + rng() * 280
      const beats = rng() * 1000
      const ms = msUntilNextBeatBoundary({ beats, bpm })
      expect(ms).toBeGreaterThan(0)
      expect(ms).toBeLessThanOrEqual(60000 / bpm + 1e-6)
      const landing = beats + (ms / 60000) * bpm
      expect(Math.abs(landing - Math.round(landing))).toBeLessThan(1e-6)
    }
  })
})

describe('engineRealtimeRate', () => {
  it('90 Hz tick and the matching poll interval', () => {
    expect(ENGINE_REALTIME_TICK_HZ).toBe(90)
    expect(ENGINE_REALTIME_POLL_INTERVAL_MS).toBeCloseTo(11.111, 3)
    expect(ENGINE_REALTIME_POLL_INTERVAL_MS * ENGINE_REALTIME_TICK_HZ).toBeCloseTo(1000, 9)
  })
})
