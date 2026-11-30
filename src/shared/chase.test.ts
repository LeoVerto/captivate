import { describe, expect, it } from 'vitest'
import { mulberry32 } from 'test/helpers/determinism'
import {
  CHASE_DIRECTIONS,
  applyEnvelopeGates,
  initChaseOptions,
  initChaseState,
  normalizeChaseDirection,
  normalizeChaseOptions,
  resizeChase,
  updateChaseIndexes,
  type ChaseDirection,
  type ChaseOptions,
  type ChaseState,
} from './chase'
import { initTimeState, type TimeState } from './TimeState'

function ts(beats: number): TimeState {
  return { ...initTimeState(), beats }
}

function opts(overrides: Partial<ChaseOptions> = {}): ChaseOptions {
  return { ...initChaseOptions(), ...overrides }
}

function chaseOf(size: number, head = 0, bounceDir: 1 | -1 = 1): ChaseState {
  return resizeChase({ ...initChaseState(), head, bounceDir }, size)
}

function range(n: number): number[] {
  return Array.from({ length: n }, (_, i) => i)
}

/** The slots that were armed (rising) by one step across the boundary at `beat`. */
function stepOnce(state: ChaseState, beat: number, indexes: number[], options: ChaseOptions): ChaseState {
  return updateChaseIndexes(beat - 0.01, state, ts(beat + 0.01), indexes, options)
}

function armedSlots(state: ChaseState): number[] {
  return state.points.flatMap((p, i) => (p.rising ? [i] : []))
}

/** Head sequence of armed slots over successive steps (envelopes cleared between). */
function armedSequence(
  size: number,
  steps: number,
  options: ChaseOptions,
  indexes: number[] = range(size)
): number[][] {
  let state = chaseOf(size)
  const out: number[][] = []
  for (let step = 1; step <= steps; step++) {
    state = stepOnce(state, step * options.stepPeriod, indexes, options)
    out.push(armedSlots(state))
    state = { ...state, points: state.points.map((p) => ({ level: p.level, rising: false })) }
  }
  return out
}

describe('normalizeChaseDirection / normalizeChaseOptions', () => {
  it('accepts the three directions and defaults the rest to forward', () => {
    for (const direction of CHASE_DIRECTIONS) {
      expect(normalizeChaseDirection(direction)).toBe(direction)
    }
    for (const bad of ['sideways', '', null, undefined, 3, {}]) {
      expect(normalizeChaseDirection(bad)).toBe('forward')
    }
  })

  it('passes valid options through', () => {
    const good = opts({ stepPeriod: 2, stepsOn: 3, direction: 'bounce', slotAxis: 'vertical', envelopeRatio: 0.4, envelopeDuration: 3 })
    expect(normalizeChaseOptions(good)).toEqual(good)
  })

  it('clamps and repairs garbage', () => {
    expect(
      normalizeChaseOptions({
        stepPeriod: 0,
        stepsOn: 500.9,
        direction: 'nope' as ChaseDirection,
        slotAxis: 'diag' as never,
        envelopeRatio: 4,
        envelopeDuration: -1,
      })
    ).toEqual({
      stepPeriod: 0.05,
      stepsOn: 64,
      direction: 'forward',
      slotAxis: 'horizontal',
      envelopeRatio: 1,
      envelopeDuration: 0.05,
    })
    expect(normalizeChaseOptions({ stepsOn: 0.2 }).stepsOn).toBe(1)
    expect(normalizeChaseOptions({})).toEqual(initChaseOptions())
    expect(normalizeChaseOptions({ stepPeriod: NaN, stepsOn: NaN, envelopeRatio: NaN, envelopeDuration: NaN })).toEqual(
      initChaseOptions()
    )
  })
})

describe('resizeChase', () => {
  it('keeps the head inside the bank and sanitises bounceDir', () => {
    expect(resizeChase({ points: [], head: 5, bounceDir: -1 }, 0).head).toBe(0)
    expect(resizeChase({ points: [], head: 5, bounceDir: -1 }, 3).head).toBe(2)
    expect(resizeChase({ points: [], head: -4, bounceDir: -1 }, 3).head).toBe(0)
    expect(resizeChase({ points: [], head: 1.9, bounceDir: 1 }, 3).head).toBe(1)
    expect(resizeChase({ points: [], head: 0, bounceDir: 7 as 1 }, 3).bounceDir).toBe(1)
    expect(resizeChase({ points: [], head: 0, bounceDir: -1 }, 3).bounceDir).toBe(-1)
  })

  it('resizes the points like the randomizer', () => {
    const state = chaseOf(2)
    expect(resizeChase(state, 4).points).toHaveLength(4)
    expect(resizeChase(state, 1).points).toHaveLength(1)
  })
})

describe('applyEnvelopeGates', () => {
  it('amounts of 0 pass the value through', () => {
    expect(applyEnvelopeGates(0.7, 0.1, 0, 0.1, 0)).toBeCloseTo(0.7, 12)
  })

  it('applies randomizer then chase multiplicatively at full amount', () => {
    expect(applyEnvelopeGates(0.8, 0.5, 1, 0.5, 1)).toBeCloseTo(0.2, 12)
    expect(applyEnvelopeGates(0.8, 0.5, 1, 0.5, 0)).toBeCloseTo(0.4, 12)
    expect(applyEnvelopeGates(0.8, 0.5, 0, 0.5, 1)).toBeCloseTo(0.4, 12)
  })

  it('output is between value*level and value (property)', () => {
    const rng = mulberry32(2)
    for (let i = 0; i < 500; i++) {
      const value = rng()
      const out = applyEnvelopeGates(value, rng(), rng(), rng(), rng())
      expect(out).toBeGreaterThanOrEqual(-1e-12)
      expect(out).toBeLessThanOrEqual(value + 1e-12)
    }
  })
})

describe('updateChaseIndexes: head movement', () => {
  it('forward: arms slot 0, 1, 2, ... and wraps', () => {
    const seq = armedSequence(4, 9, opts({ direction: 'forward' }))
    expect(seq.flat()).toEqual([0, 1, 2, 3, 0, 1, 2, 3, 0])
  })

  it('reverse: arms slot 0 first, then walks backwards with wrap', () => {
    const seq = armedSequence(4, 9, opts({ direction: 'reverse' }))
    expect(seq.flat()).toEqual([0, 3, 2, 1, 0, 3, 2, 1, 0])
  })

  it('bounce: goes up, reverses at the end without repeating the end slot, and comes back', () => {
    const seq = armedSequence(4, 10, opts({ direction: 'bounce' }))
    expect(seq.flat()).toEqual([0, 1, 2, 3, 2, 1, 0, 1, 2, 3])
  })

  it('bounce over two slots alternates', () => {
    expect(armedSequence(2, 6, opts({ direction: 'bounce' })).flat()).toEqual([0, 1, 0, 1, 0, 1])
  })

  it('a single eligible slot always fires itself', () => {
    for (const direction of CHASE_DIRECTIONS) {
      expect(armedSequence(1, 4, opts({ direction })).flat()).toEqual([0, 0, 0, 0])
    }
  })

  it('stepsOn arms that many consecutive slots with wrap and caps at the bank size', () => {
    expect(armedSequence(5, 3, opts({ stepsOn: 3 }))).toEqual([[0, 1, 2], [1, 2, 3], [2, 3, 4]])
    expect(armedSequence(4, 4, opts({ stepsOn: 3 }))[3]).toEqual([0, 1, 3]) // head 3 -> 3, 0, 1
    expect(armedSequence(3, 1, opts({ stepsOn: 50 }))[0]).toEqual([0, 1, 2])
  })

  it('maps over a subset of eligible slots, in the given order', () => {
    const seq = armedSequence(8, 7, opts({ direction: 'forward' }), [1, 3, 5])
    expect(seq.flat()).toEqual([1, 3, 5, 1, 3, 5, 1])
  })

  it('a stored head that is no longer eligible restarts from the first eligible slot', () => {
    const state = chaseOf(6, 4)
    const next = stepOnce(state, 1, [0, 2], opts())
    expect(armedSlots(next)).toEqual([0])
  })

  it('only fires on period boundaries (stepPeriod in beats)', () => {
    const options = opts({ stepPeriod: 2 })
    let state = chaseOf(3)
    state = updateChaseIndexes(0.5, state, ts(1.5), range(3), options)
    expect(armedSlots(state)).toEqual([])
    state = updateChaseIndexes(1.5, state, ts(2.5), range(3), options)
    expect(armedSlots(state)).toEqual([0])
  })

  it('does nothing without eligible slots and leaves the head alone', () => {
    const state = chaseOf(3, 2, -1)
    const next = stepOnce(state, 1, [], opts())
    expect(next.head).toBe(2)
    expect(next.bounceDir).toBe(-1)
    expect(armedSlots(next)).toEqual([])
    expect(stepOnce(state, 1, [9, -1, 1.2], opts()).head).toBe(2)
  })

  it('does not mutate its input state', () => {
    const state = chaseOf(3)
    const before = JSON.parse(JSON.stringify(state))
    stepOnce(state, 1, range(3), opts())
    expect(state).toEqual(before)
  })

  it('is deterministic: no randomness involved', () => {
    const a = armedSequence(5, 12, opts({ direction: 'bounce', stepsOn: 2 }))
    const b = armedSequence(5, 12, opts({ direction: 'bounce', stepsOn: 2 }))
    expect(a).toEqual(b)
  })

  it('head always stays inside the bank (property)', () => {
    const rng = mulberry32(7)
    for (let run = 0; run < 100; run++) {
      const size = 1 + Math.floor(rng() * 9)
      const direction = CHASE_DIRECTIONS[Math.floor(rng() * 3)]
      const options = opts({ direction, stepPeriod: 0.25 + rng(), stepsOn: 1 + Math.floor(rng() * 4) })
      const indexes = range(size).filter(() => rng() < 0.8)
      let state = chaseOf(size)
      let beats = 0
      for (let i = 0; i < 200; i++) {
        const next = beats + rng() * 0.4
        state = updateChaseIndexes(beats, state, ts(next), indexes, options)
        beats = next
        expect(state.head).toBeGreaterThanOrEqual(0)
        expect(state.head).toBeLessThan(size)
        expect([1, -1]).toContain(state.bounceDir)
      }
    }
  })
})

describe('updateChaseIndexes: gate envelopes', () => {
  const noStep = (overrides: Partial<ChaseOptions> = {}) =>
    opts({ stepPeriod: 16, envelopeRatio: 0.1, envelopeDuration: 1, ...overrides })

  it('attack reaches full level after envelopeRatio * envelopeDuration beats', () => {
    const state: ChaseState = { points: [{ level: 0, rising: true }], head: 0, bounceDir: 1 }
    const half = updateChaseIndexes(1, state, ts(1.05), [0], noStep())
    expect(half.points[0].level).toBeCloseTo(0.5, 9)
    expect(half.points[0].rising).toBe(true)
    const top = updateChaseIndexes(1.05, half, ts(1.2), [0], noStep())
    expect(top.points[0]).toEqual({ level: 1, rising: false })
  })

  it('decay runs the remaining (1 - ratio) * duration', () => {
    const state: ChaseState = { points: [{ level: 1, rising: false }], head: 0, bounceDir: 1 }
    const mid = updateChaseIndexes(1, state, ts(1.45), [0], noStep())
    expect(mid.points[0].level).toBeCloseTo(0.5, 9)
    const done = updateChaseIndexes(1.45, mid, ts(3), [0], noStep())
    expect(done.points[0]).toEqual({ level: 0, rising: false })
  })

  it('a full trigger-to-dark cycle on the armed slot while others stay dark', () => {
    const options = opts({ stepPeriod: 16, envelopeRatio: 0.2, envelopeDuration: 1 })
    let state = chaseOf(3)
    state = updateChaseIndexes(15.99, state, ts(16.01), range(3), options)
    expect(armedSlots(state)).toEqual([0])
    let peak = 0
    let beats = 16.01
    while (beats < 17.5) {
      const next = beats + 0.01
      state = updateChaseIndexes(beats, state, ts(next), range(3), options)
      beats = next
      peak = Math.max(peak, state.points[0].level)
      expect(state.points[1].level).toBe(0)
      expect(state.points[2].level).toBe(0)
    }
    expect(peak).toBeGreaterThan(0.99)
    expect(state.points[0].level).toBe(0)
  })

  it('ratio 0 and ratio 1 are single-tick edges', () => {
    const rise: ChaseState = { points: [{ level: 0, rising: true }], head: 0, bounceDir: 1 }
    expect(updateChaseIndexes(1, rise, ts(1.01), [0], noStep({ envelopeRatio: 0 })).points[0]).toEqual({
      level: 1,
      rising: false,
    })
    const fall: ChaseState = { points: [{ level: 1, rising: false }], head: 0, bounceDir: 1 }
    expect(updateChaseIndexes(1, fall, ts(1.01), [0], noStep({ envelopeRatio: 1 })).points[0].level).toBe(0)
  })

  it('slots not in indexes are frozen', () => {
    const state: ChaseState = {
      points: [
        { level: 0.3, rising: true },
        { level: 0.3, rising: true },
      ],
      head: 0,
      bounceDir: 1,
    }
    const next = updateChaseIndexes(1, state, ts(1.05), [0], noStep())
    expect(next.points[1]).toEqual({ level: 0.3, rising: true })
  })

  it('ignores stalled, rewinding and non-finite clocks for level changes', () => {
    const state: ChaseState = { points: [{ level: 0.5, rising: true }], head: 0, bounceDir: 1 }
    for (const [last, now] of [[3, 3], [4, 2], [NaN, 2], [1, NaN]] as const) {
      expect(updateChaseIndexes(last, state, ts(now), [0], noStep()).points).toEqual(state.points)
    }
  })

  it('levels stay in [0, 1] for random runs (property)', () => {
    const rng = mulberry32(44)
    for (let run = 0; run < 25; run++) {
      const size = 1 + Math.floor(rng() * 8)
      const options = opts({
        stepPeriod: 0.1 + rng() * 2,
        stepsOn: 1 + Math.floor(rng() * 3),
        direction: CHASE_DIRECTIONS[Math.floor(rng() * 3)],
        envelopeRatio: rng(),
        envelopeDuration: 0.05 + rng() * 3,
      })
      let state = chaseOf(size)
      let beats = 0
      for (let i = 0; i < 150; i++) {
        const next = beats + rng() * 0.3
        state = updateChaseIndexes(beats, state, ts(next), range(size), options)
        beats = next
        for (const point of state.points) {
          expect(point.level).toBeGreaterThanOrEqual(0)
          expect(point.level).toBeLessThanOrEqual(1)
        }
      }
    }
  })
})
