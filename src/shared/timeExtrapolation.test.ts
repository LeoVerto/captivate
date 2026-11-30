import { describe, expect, it } from 'vitest'
import { mulberry32 } from 'test/helpers/determinism'
import { initTimeState, type TimeState } from './TimeState'
import {
  createTimeExtrapolationAnchor,
  engineConnectionTimeChanged,
  extrapolateTimeState,
  mergeEngineConnectionTime,
  resyncTimeExtrapolationAnchor,
  timeStatesVisuallyEqual,
} from './timeExtrapolation'

function playing(overrides: Partial<TimeState> = {}): TimeState {
  return { ...initTimeState(), isPlaying: true, isEnabled: true, bpm: 120, ...overrides }
}

describe('createTimeExtrapolationAnchor', () => {
  it('stores the state and the supplied receive time', () => {
    const time = playing()
    expect(createTimeExtrapolationAnchor(time, 1234)).toEqual({ time, receivedAtMs: 1234 })
  })

  it('defaults the receive time to performance.now()', () => {
    const before = performance.now()
    const anchor = createTimeExtrapolationAnchor(playing())
    expect(anchor.receivedAtMs).toBeGreaterThanOrEqual(before)
  })
})

describe('extrapolateTimeState', () => {
  it('returns the same object while stopped', () => {
    const time = playing({ isPlaying: false, beats: 3 })
    expect(extrapolateTimeState(createTimeExtrapolationAnchor(time, 0), 5000)).toBe(time)
  })

  it('returns the same object when no time has elapsed', () => {
    const time = playing({ beats: 3 })
    expect(extrapolateTimeState(createTimeExtrapolationAnchor(time, 100), 100)).toBe(time)
    expect(extrapolateTimeState(createTimeExtrapolationAnchor(time, 100), 100.00001)).toBe(time)
  })

  it('advances beats = bpm * elapsed / 60000', () => {
    const anchor = createTimeExtrapolationAnchor(playing({ bpm: 120, beats: 10 }), 0)
    expect(extrapolateTimeState(anchor, 500).beats).toBeCloseTo(11, 12)
    expect(extrapolateTimeState(anchor, 500).dt).toBe(500)
    const fast = createTimeExtrapolationAnchor(playing({ bpm: 174, beats: 0 }), 0)
    expect(extrapolateTimeState(fast, 60000).beats).toBeCloseTo(174, 9)
  })

  it('never runs backwards when the clock is behind the receive time', () => {
    const anchor = createTimeExtrapolationAnchor(playing({ beats: 7 }), 1000)
    expect(extrapolateTimeState(anchor, 500).beats).toBe(7)
  })

  it('wraps phase into [0, quantum)', () => {
    const anchor = createTimeExtrapolationAnchor(playing({ beats: 3.9, quantum: 4 }), 0)
    const out = extrapolateTimeState(anchor, 500) // +1 beat -> 4.9
    expect(out.phase).toBeCloseTo(0.9, 12)
  })

  it('keeps phase non-negative for negative beat counters', () => {
    const anchor = createTimeExtrapolationAnchor(playing({ beats: -5.5, quantum: 4 }), 0)
    const out = extrapolateTimeState(anchor, 100)
    expect(out.phase).toBeGreaterThanOrEqual(0)
    expect(out.phase).toBeLessThan(4)
  })

  it('falls back to a quantum of 4 and a bpm of 120 for bad values', () => {
    const anchor = createTimeExtrapolationAnchor(
      playing({ beats: 0, quantum: 0, bpm: NaN }),
      0
    )
    const out = extrapolateTimeState(anchor, 500)
    expect(out.beats).toBeCloseTo(1, 12)
    expect(out.phase).toBeCloseTo(1, 12)
    const negative = createTimeExtrapolationAnchor(playing({ quantum: -3, beats: 0 }), 0)
    expect(extrapolateTimeState(negative, 8000).phase).toBeLessThan(4)
  })

  it('is monotone in time and stays finite (property)', () => {
    const rng = mulberry32(12)
    for (let run = 0; run < 100; run++) {
      const anchor = createTimeExtrapolationAnchor(
        playing({ bpm: 20 + rng() * 280, beats: rng() * 1000 - 100, quantum: 1 + Math.floor(rng() * 8) }),
        rng() * 10000
      )
      let last = -Infinity
      let nowMs = anchor.receivedAtMs
      for (let i = 0; i < 50; i++) {
        nowMs += rng() * 2000
        const out = extrapolateTimeState(anchor, nowMs)
        expect(Number.isFinite(out.beats)).toBe(true)
        expect(out.beats).toBeGreaterThanOrEqual(last)
        expect(out.phase).toBeGreaterThanOrEqual(0)
        expect(out.phase).toBeLessThan(anchor.time.quantum)
        last = out.beats
      }
    }
  })

  it('keeps advancing through a long stall (no cap on the extrapolation window)', () => {
    // Documented behaviour: a stalled engine feed does not freeze the UI clock.
    const anchor = createTimeExtrapolationAnchor(playing({ bpm: 120, beats: 0 }), 0)
    expect(extrapolateTimeState(anchor, 60_000).beats).toBeCloseTo(120, 9)
  })
})

describe('resyncTimeExtrapolationAnchor', () => {
  it('adopts the engine state outright while stopped', () => {
    const prev = createTimeExtrapolationAnchor(playing({ beats: 40 }), 0)
    const engine = playing({ isPlaying: false, beats: 3 })
    const next = resyncTimeExtrapolationAnchor(prev, engine, 900)
    expect(next).toEqual({ time: engine, receivedAtMs: 900 })
  })

  it('keeps the existing anchor object while drift is within tolerance', () => {
    const prev = createTimeExtrapolationAnchor(playing({ bpm: 120, beats: 10 }), 0)
    // After 500 ms the display is at 11; the engine reports 11.05 (< 0.104 threshold at 120 BPM).
    const engine = playing({ bpm: 120, beats: 11.05 })
    expect(resyncTimeExtrapolationAnchor(prev, engine, 500)).toBe(prev)
  })

  it('snaps to the engine once drift exceeds the tolerance', () => {
    const prev = createTimeExtrapolationAnchor(playing({ bpm: 120, beats: 10 }), 0)
    const engine = playing({ bpm: 120, beats: 11.5 })
    const next = resyncTimeExtrapolationAnchor(prev, engine, 500)
    expect(next).not.toBe(prev)
    expect(next.time).toBe(engine)
    expect(next.receivedAtMs).toBe(500)
  })

  it('drift tolerance scales with tempo and has a floor', () => {
    // Floor: at 20 BPM the proportional threshold is 0.0173 > 0.008, at 5 BPM it is the 0.008 floor.
    const slow = createTimeExtrapolationAnchor(playing({ bpm: 5, beats: 0 }), 0)
    const tooFar = playing({ bpm: 5, beats: 0.01 })
    expect(resyncTimeExtrapolationAnchor(slow, tooFar, 0)).not.toBe(slow)
    const fast = createTimeExtrapolationAnchor(playing({ bpm: 300, beats: 0 }), 0)
    const near = playing({ bpm: 300, beats: 0.2 }) // threshold 300*52/60000 = 0.26
    expect(resyncTimeExtrapolationAnchor(fast, near, 0)).toBe(fast)
  })

  it('BPM change: display beats stay continuous and continue at the new tempo', () => {
    const prev = createTimeExtrapolationAnchor(playing({ bpm: 120, beats: 10 }), 0)
    const displayedBefore = extrapolateTimeState(prev, 500).beats // 11
    // Engine reports the new tempo with beats that differ slightly from our display.
    const engine = playing({ bpm: 150, beats: 11.04 })
    const next = resyncTimeExtrapolationAnchor(prev, engine, 500)
    expect(extrapolateTimeState(next, 500).beats).toBeCloseTo(displayedBefore, 12)
    expect(next.time.bpm).toBe(150)
    // 400 ms later the display has moved at 150 BPM, not 120.
    expect(extrapolateTimeState(next, 900).beats).toBeCloseTo(displayedBefore + (150 * 400) / 60000, 9)
  })

  it('quantum change keeps beats continuous too', () => {
    const prev = createTimeExtrapolationAnchor(playing({ quantum: 4, beats: 10 }), 0)
    const next = resyncTimeExtrapolationAnchor(prev, playing({ quantum: 3, beats: 99 }), 500)
    expect(next.time.beats).toBeCloseTo(11, 12)
    expect(next.time.quantum).toBe(3)
  })

  it('after a BPM change the display re-converges on the engine once beats drift apart', () => {
    const prev = createTimeExtrapolationAnchor(playing({ bpm: 120, beats: 10 }), 0)
    const changed = resyncTimeExtrapolationAnchor(prev, playing({ bpm: 140, beats: 11 }), 500)
    // Next engine tick (same tempo) says the engine is half a beat ahead: resync.
    const engineLater = playing({ bpm: 140, beats: 11.6 })
    const resynced = resyncTimeExtrapolationAnchor(changed, engineLater, 511)
    expect(resynced.time).toBe(engineLater)
  })

  it('link/session fields are merged from the engine without moving beats', () => {
    const prev = createTimeExtrapolationAnchor(playing({ numPeers: 0, beats: 10 }), 0)
    const engine = playing({ numPeers: 3, beats: 11 })
    const next = resyncTimeExtrapolationAnchor(prev, engine, 500)
    expect(next.time.numPeers).toBe(3)
    expect(next.time.beats).toBeCloseTo(11, 12) // displayed 10 + 1 beat
  })

  it('a display driven by a jittery 90 Hz feed never steps backwards (simulation)', () => {
    const rng = mulberry32(31)
    const bpm = 128
    const engineBeatsAt = (ms: number) => (bpm * ms) / 60000
    let anchor = createTimeExtrapolationAnchor(playing({ bpm, beats: 0 }), 0)
    let last = -Infinity
    let clock = 0
    for (let tick = 0; tick < 2000; tick++) {
      clock += 1000 / 90
      // Engine message arrives up to 25 ms late but reports the beat at send time.
      const delay = rng() * 25
      const engine = playing({ bpm, beats: engineBeatsAt(clock - delay) })
      anchor = resyncTimeExtrapolationAnchor(anchor, engine, clock)
      const shown = extrapolateTimeState(anchor, clock).beats
      expect(shown).toBeGreaterThanOrEqual(last)
      last = shown
    }
    // And it stays close to the true engine position.
    expect(Math.abs(last - engineBeatsAt(clock))).toBeLessThan(0.2)
  })

  it('a tempo ramp mid-run keeps the display monotone and in step (simulation)', () => {
    let anchor = createTimeExtrapolationAnchor(playing({ bpm: 100, beats: 0 }), 0)
    let engineBeats = 0
    let bpm = 100
    let last = -Infinity
    for (let tick = 1; tick <= 900; tick++) {
      const clock = tick * (1000 / 90)
      bpm = 100 + tick / 15 // ramps 100 -> 160
      engineBeats += (bpm * (1000 / 90)) / 60000
      anchor = resyncTimeExtrapolationAnchor(anchor, playing({ bpm, beats: engineBeats }), clock)
      const shown = extrapolateTimeState(anchor, clock).beats
      expect(shown).toBeGreaterThanOrEqual(last)
      last = shown
    }
    expect(Math.abs(last - engineBeats)).toBeLessThan(0.2)
  })

  it.fails('BUG-U4-07: starting playback adopts the engine beat position immediately', () => {
    // Paused at beat 37 in the UI; Link start resets the engine to beat 0.
    // On the transport-start tick the anchor keeps the stale paused beats
    // (transportChanged -> displayed beats of a stopped anchor) and only
    // corrects itself one tick later.
    const prev = createTimeExtrapolationAnchor(playing({ isPlaying: false, beats: 37 }), 0)
    const engine = playing({ isPlaying: true, beats: 0 })
    const next = resyncTimeExtrapolationAnchor(prev, engine, 1000)
    expect(extrapolateTimeState(next, 1000).beats).toBeCloseTo(0, 6)
  })
})

describe('engineConnectionTimeChanged / mergeEngineConnectionTime', () => {
  it('detects enable, peers, start-stop sync and bpm changes only', () => {
    const base = playing()
    expect(engineConnectionTimeChanged(base, { ...base })).toBe(false)
    expect(engineConnectionTimeChanged(base, { ...base, beats: 99, phase: 2, dt: 4 })).toBe(false)
    expect(engineConnectionTimeChanged(base, { ...base, isEnabled: !base.isEnabled })).toBe(true)
    expect(engineConnectionTimeChanged(base, { ...base, numPeers: 2 })).toBe(true)
    expect(
      engineConnectionTimeChanged(base, { ...base, isStartStopSyncEnabled: true })
    ).toBe(true)
    expect(engineConnectionTimeChanged(base, { ...base, bpm: 121 })).toBe(true)
  })

  it('merge copies connection fields and keeps displayed beats', () => {
    const displayed = playing({ beats: 5, phase: 1, numPeers: 0 })
    const engine = playing({ beats: 50, phase: 2, numPeers: 4, bpm: 99, isEnabled: false })
    const merged = mergeEngineConnectionTime(displayed, engine)
    expect(merged).toMatchObject({ beats: 5, phase: 1, numPeers: 4, bpm: 99, isEnabled: false })
  })
})

describe('timeStatesVisuallyEqual', () => {
  it('ignores sub-epsilon differences in beats and phase', () => {
    const a = playing({ beats: 1, phase: 1 })
    expect(timeStatesVisuallyEqual(a, { ...a, beats: 1 + 5e-5, phase: 1 - 5e-5 })).toBe(true)
  })

  it('notices real differences', () => {
    const a = playing({ beats: 1, phase: 1 })
    expect(timeStatesVisuallyEqual(a, { ...a, beats: 1.001 })).toBe(false)
    expect(timeStatesVisuallyEqual(a, { ...a, phase: 1.001 })).toBe(false)
    expect(timeStatesVisuallyEqual(a, { ...a, bpm: 121 })).toBe(false)
    expect(timeStatesVisuallyEqual(a, { ...a, quantum: 8 })).toBe(false)
    expect(timeStatesVisuallyEqual(a, { ...a, isPlaying: false })).toBe(false)
  })
})
