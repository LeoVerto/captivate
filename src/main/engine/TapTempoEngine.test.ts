import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mulberry32 } from 'test/helpers/determinism'
import TapTempoEngine from './TapTempoEngine'

// Array.prototype.at is es2022; tsconfig.json (npm run typecheck) targets es2021.
const lastOf = <T,>(xs: readonly T[]): T | undefined => xs[xs.length - 1]

interface Rig {
  engine: TapTempoEngine
  bpms: number[]
  phases: Array<{ phase: number; force: boolean }>
  reports: Array<{ bpm: number; wallMs: number }>
  tapAt: (ms: number) => void
}

function makeRig(): Rig {
  const engine = new TapTempoEngine()
  const bpms: number[] = []
  const phases: Rig['phases'] = []
  const reports: Rig['reports'] = []
  return {
    engine,
    bpms,
    phases,
    reports,
    tapAt(ms: number) {
      vi.setSystemTime(ms)
      engine.tap(
        (bpm) => bpms.push(bpm),
        (phase, { force }) => phases.push({ phase, force }),
        (bpm, wallMs) => reports.push({ bpm, wallMs })
      )
    },
  }
}

/** Tap n times with a constant interval; returns the last tap time. */
function tapSteady(rig: Rig, startMs: number, intervalMs: number, count: number): number {
  let t = startMs
  for (let i = 0; i < count; i++) {
    rig.tapAt(t)
    t += intervalMs
  }
  return t - intervalMs
}

describe('TapTempoEngine', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    vi.setSystemTime(0)
  })
  afterEach(() => {
    vi.useRealTimers()
  })

  it('emits nothing for the first two taps and commits on the third', () => {
    const rig = makeRig()
    rig.tapAt(1000)
    rig.tapAt(1500)
    expect(rig.bpms).toEqual([])
    rig.tapAt(2000)
    expect(rig.bpms).toHaveLength(1)
    expect(rig.bpms[0]).toBeCloseTo(120, 9)
  })

  for (const bpm of [60, 120, 174]) {
    it(`derives ${bpm} BPM from steady taps`, () => {
      const rig = makeRig()
      const interval = 60000 / bpm
      tapSteady(rig, 10_000, interval, 8)
      expect(rig.bpms.length).toBeGreaterThan(0)
      // Timestamps are whole milliseconds, so 174 BPM (344.83 ms) is off by ~0.2 BPM.
      for (const applied of rig.bpms) {
        expect(Math.abs(applied - bpm)).toBeLessThan(0.5)
      }
    })
  }

  it('reports each applied BPM with the wall clock (for the audio tap hint)', () => {
    const rig = makeRig()
    tapSteady(rig, 5000, 500, 5)
    expect(rig.reports.map((r) => r.bpm)).toEqual(rig.bpms)
    expect(lastOf(rig.reports)?.wallMs).toBe(5000 + 4 * 500)
  })

  it('works without the optional report callback', () => {
    const engine = new TapTempoEngine()
    const bpms: number[] = []
    for (const t of [0, 500, 1000, 1500]) {
      vi.setSystemTime(t)
      engine.tap((b) => bpms.push(b), () => undefined)
    }
    expect(bpms.length).toBe(2)
  })

  it('sets phase 0 (forced) on the first tap, then requests successive beats', () => {
    const rig = makeRig()
    tapSteady(rig, 0, 500, 5)
    expect(rig.phases).toEqual([
      { phase: 0, force: true },
      { phase: 1, force: false },
      { phase: 2, force: false },
      { phase: 3, force: false },
      { phase: 4, force: false },
    ])
  })

  it('smooths small jitter: applied BPM stays within 3% of the true tempo', () => {
    const rig = makeRig()
    const rng = mulberry32(21)
    const interval = 60000 / 128
    let t = 100_000
    for (let i = 0; i < 40; i++) {
      rig.tapAt(Math.round(t + (rng() - 0.5) * 20)) // +-10 ms human jitter
      t += interval
    }
    expect(rig.bpms.length).toBeGreaterThan(30)
    for (const applied of rig.bpms.slice(2)) {
      expect(Math.abs(applied - 128) / 128).toBeLessThan(0.1)
    }
    const settled = rig.bpms.slice(-10)
    const mean = settled.reduce((a, b) => a + b, 0) / settled.length
    expect(Math.abs(mean - 128) / 128).toBeLessThan(0.03)
  })

  it('a gap of 3 s or more starts a new session (forced phase, no BPM until three taps)', () => {
    const rig = makeRig()
    tapSteady(rig, 0, 500, 4)
    const bpmsBefore = rig.bpms.length
    rig.phases.length = 0
    rig.tapAt(10_000) // 6 s after the last tap
    expect(rig.phases).toEqual([{ phase: 0, force: true }])
    rig.tapAt(10_400)
    expect(rig.bpms.length).toBe(bpmsBefore)
    rig.tapAt(10_800)
    expect(rig.bpms.length).toBe(bpmsBefore + 1)
    expect(lastOf(rig.bpms)).toBeCloseTo(150, 6)
  })

  it('a slow gap in the middle of the first three taps restarts the session', () => {
    const rig = makeRig()
    rig.tapAt(0)
    rig.tapAt(3500) // too slow
    rig.tapAt(4000)
    expect(rig.bpms).toEqual([])
    expect(rig.phases.map((p) => p.force)).toEqual([true, true, false])
    rig.tapAt(4500)
    expect(rig.bpms).toHaveLength(1)
  })

  it('just under the 3 s timeout still counts as a tap (slowest accepted tempo is ~20 BPM)', () => {
    const rig = makeRig()
    tapSteady(rig, 0, 2999, 3)
    expect(rig.bpms).toHaveLength(1)
    expect(rig.bpms[0]).toBeCloseTo(60000 / 2999, 6)
  })

  it('a long pause mid-run resets instead of averaging the pause in', () => {
    const rig = makeRig()
    const last = tapSteady(rig, 0, 500, 6)
    rig.tapAt(last + 20_000)
    const count = rig.bpms.length
    rig.tapAt(last + 20_500)
    rig.tapAt(last + 21_000)
    expect(rig.bpms.length).toBe(count + 1)
    expect(lastOf(rig.bpms)).toBeCloseTo(120, 6)
  })

  it('rejects absurd tempos (>= 1000 BPM) with a warning', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    const rig = makeRig()
    rig.tapAt(0)
    rig.tapAt(20)
    rig.tapAt(40) // 3000 BPM at commit
    expect(rig.bpms).toEqual([])
    rig.tapAt(60) // push path, also 3000 BPM
    expect(rig.bpms).toEqual([])
    expect(warn).toHaveBeenCalledTimes(2)
    warn.mockRestore()
  })

  it('a missed tap makes the tempo snap to the new (halved) interval, by design of dynamicSustain', () => {
    // RESET_RATIO 0.5: any tap interval implying a >50% tempo change replaces the
    // average outright. Recorded as a design observation in docs/testing/findings/U4.md.
    const rig = makeRig()
    const last = tapSteady(rig, 0, 500, 8)
    rig.tapAt(last + 1000) // operator missed one tap
    expect(lastOf(rig.bpms)).toBeCloseTo(60, 6)
  })

  it.fails('BUG-U4-08: a double-tap bounce does not set an absurd tempo', () => {
    // A 100 ms bounce after a normal tap implies 600 BPM. Only >= 1000 BPM is
    // filtered, so 600 is applied to Link verbatim; a show would jump tempo.
    const rig = makeRig()
    const last = tapSteady(rig, 0, 500, 8)
    rig.tapAt(last + 100)
    expect(lastOf(rig.bpms)).toBeLessThanOrEqual(300)
  })

  it('applied BPM is always finite and positive for arbitrary tap streams (property)', () => {
    vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    const rng = mulberry32(99)
    for (let run = 0; run < 50; run++) {
      const rig = makeRig()
      let t = 1_000_000 * (run + 1)
      for (let i = 0; i < 60; i++) {
        t += Math.floor(rng() * rng() * 4000) + 1
        rig.tapAt(t)
      }
      for (const applied of rig.bpms) {
        expect(Number.isFinite(applied)).toBe(true)
        expect(applied).toBeGreaterThan(0)
        expect(applied).toBeLessThan(1000)
      }
    }
  })
})
