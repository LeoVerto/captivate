import { describe, expect, it, vi } from 'vitest'
import { mulberry32, seedRandom } from 'test/helpers/determinism'
import { setRandomSource } from '../math/util'
import { initTimeState, type TimeState } from './TimeState'
import {
  applyRandomization,
  initRandomizerOptions,
  initRandomizerState,
  normalizeRandomizerOptions,
  randomizerTriggerCount,
  resizeRandomizer,
  updateIndexes,
  type Point,
  type RandomizerOptions,
  type RandomizerState,
} from './randomizer'

function ts(beats: number): TimeState {
  return { ...initTimeState(), beats }
}

function blank(size: number): RandomizerState {
  return resizeRandomizer(initRandomizerState(), size)
}

function range(n: number): number[] {
  return Array.from({ length: n }, (_, i) => i)
}

function options(overrides: Partial<RandomizerOptions> = {}): RandomizerOptions {
  return { ...initRandomizerOptions(), ...overrides }
}

/** Advance the randomizer from beat `from` to `to` in `step` beat increments. */
function run(
  state: RandomizerState,
  from: number,
  to: number,
  step: number,
  indexes: number[],
  opts: RandomizerOptions,
  onTick?: (beats: number, state: RandomizerState) => void
): RandomizerState {
  let current = state
  let beats = from
  while (beats < to - 1e-9) {
    const next = Math.min(to, beats + step)
    current = updateIndexes(beats, current, ts(next), indexes, opts)
    beats = next
    onTick?.(beats, current)
  }
  return current
}

describe('normalizeRandomizerOptions', () => {
  it('passes valid options through', () => {
    const good = options({ triggerPeriod: 2, triggerDensity: 0.7, envelopeRatio: 0.3, envelopeDuration: 4 })
    expect(normalizeRandomizerOptions(good)).toEqual(good)
  })

  it('clamps out-of-range values', () => {
    expect(
      normalizeRandomizerOptions({
        triggerPeriod: 0,
        triggerDensity: 5,
        envelopeRatio: -1,
        envelopeDuration: -3,
      })
    ).toEqual({
      triggerPeriod: 0.05,
      triggerDensity: 1,
      envelopeRatio: 0,
      envelopeDuration: 0.05,
    })
  })

  it('falls back to defaults for NaN, undefined and garbage', () => {
    const defaults = initRandomizerOptions()
    expect(normalizeRandomizerOptions({})).toEqual(defaults)
    expect(
      normalizeRandomizerOptions({
        triggerPeriod: NaN,
        triggerDensity: 'x' as unknown as number,
        envelopeRatio: Infinity,
        envelopeDuration: undefined,
      })
    ).toEqual(defaults)
  })
})

describe('randomizerTriggerCount', () => {
  it('density 0 arms nothing, density 1 arms everything', () => {
    expect(randomizerTriggerCount(8, 0)).toBe(0)
    expect(randomizerTriggerCount(8, -2)).toBe(0)
    expect(randomizerTriggerCount(8, NaN)).toBe(0)
    expect(randomizerTriggerCount(8, 1)).toBe(8)
    expect(randomizerTriggerCount(8, 7)).toBe(8)
  })

  it('any positive density arms at least one slot', () => {
    expect(randomizerTriggerCount(8, 0.0001)).toBe(1)
    expect(randomizerTriggerCount(1, 0.0001)).toBe(1)
  })

  it('scales with ceil(n * density), is monotone and capped', () => {
    expect(randomizerTriggerCount(10, 0.3)).toBe(3)
    expect(randomizerTriggerCount(10, 0.31)).toBe(4)
    let last = 0
    for (let d = 0; d <= 1.0001; d += 0.01) {
      const count = randomizerTriggerCount(16, d)
      expect(count).toBeGreaterThanOrEqual(last)
      expect(count).toBeLessThanOrEqual(16)
      last = count
    }
  })

  it('no slots means nothing to arm', () => {
    expect(randomizerTriggerCount(0, 1)).toBe(0)
    expect(randomizerTriggerCount(-3, 1)).toBe(0)
  })
})

describe('resizeRandomizer', () => {
  it('grows with dark, idle points and keeps existing ones', () => {
    const state: RandomizerState = [{ level: 0.4, rising: true }]
    const grown = resizeRandomizer(state, 3)
    expect(grown).toEqual([
      { level: 0.4, rising: true },
      { level: 0, rising: false },
      { level: 0, rising: false },
    ])
  })

  it('shrinks by truncating', () => {
    const state: RandomizerState = [
      { level: 1, rising: false },
      { level: 0.5, rising: false },
      { level: 0.2, rising: true },
    ]
    expect(resizeRandomizer(state, 2)).toEqual(state.slice(0, 2))
  })

  it('treats invalid sizes as empty and floors fractions', () => {
    expect(resizeRandomizer([], NaN)).toEqual([])
    expect(resizeRandomizer([], -4)).toEqual([])
    expect(resizeRandomizer([], Infinity)).toEqual([]) // not finite
    expect(resizeRandomizer([], 2.9)).toHaveLength(2)
  })
})

describe('applyRandomization', () => {
  it('amount 0 is passthrough, amount 1 multiplies by the level', () => {
    expect(applyRandomization(0.8, 0.25, 0)).toBeCloseTo(0.8, 12)
    expect(applyRandomization(0.8, 0.25, 1)).toBeCloseTo(0.2, 12)
    expect(applyRandomization(0.8, 0.25, 0.5)).toBeCloseTo(0.5, 12)
  })

  it('level 1 never changes the value', () => {
    for (const amount of [0, 0.3, 1]) {
      expect(applyRandomization(0.6, 1, amount)).toBeCloseTo(0.6, 12)
    }
  })
})

describe('updateIndexes envelope timing', () => {
  const idle = (n: number) => blank(n)
  const base = options({ triggerPeriod: 1, triggerDensity: 1, envelopeRatio: 0.1, envelopeDuration: 1 })

  it('arms every slot when a period boundary is crossed at density 1, without moving the level yet', () => {
    const next = updateIndexes(0.995, idle(4), ts(1.005), range(4), base)
    for (const point of next) {
      expect(point.rising).toBe(true)
      expect(point.level).toBe(0)
    }
  })

  it('does nothing between boundaries', () => {
    const next = updateIndexes(1.1, idle(4), ts(1.2), range(4), base)
    expect(next).toEqual(idle(4))
  })

  it('attack takes envelopeRatio * duration beats to reach full level', () => {
    // Trigger at beat 1 (0.1 beat attack, 0.9 beat decay).
    const armed = updateIndexes(0.99, idle(1), ts(1.0), [0], base)
    expect(armed[0].rising).toBe(true)
    const half = updateIndexes(1.0, armed, ts(1.05), [0], base)
    expect(half[0].level).toBeCloseTo(0.5, 9)
    expect(half[0].rising).toBe(true)
    const peak = updateIndexes(1.05, half, ts(1.11), [0], base)
    expect(peak[0]).toEqual({ level: 1, rising: false })
  })

  it('decay takes the remaining (1 - ratio) * duration beats back to zero', () => {
    const noRetrigger = options({ triggerPeriod: 8, triggerDensity: 1, envelopeRatio: 0.1, envelopeDuration: 1 })
    const peaked: RandomizerState = [{ level: 1, rising: false }]
    const mid = updateIndexes(1.1, peaked, ts(1.55), [0], noRetrigger)
    expect(mid[0].level).toBeCloseTo(0.5, 9)
    const end = updateIndexes(1.55, mid, ts(2.1), [0], noRetrigger)
    expect(end[0]).toEqual({ level: 0, rising: false })
  })

  it('a full envelope run peaks at about envelopeRatio * duration after the trigger and ends dark', () => {
    // density 1, period 4 so no retrigger during the 1-beat envelope.
    const opts = options({ triggerPeriod: 4, triggerDensity: 1, envelopeRatio: 0.25, envelopeDuration: 2 })
    let peakBeat = 0
    let peakLevel = 0
    const end = run(idle(1), 3.95, 7.5, 0.01, [0], opts, (beats, state) => {
      if (state[0].level > peakLevel + 1e-12) {
        peakLevel = state[0].level
        peakBeat = beats
      }
    })
    expect(peakLevel).toBeGreaterThan(0.99)
    expect(peakBeat - 4).toBeCloseTo(0.5, 1) // 0.25 * 2 beats
    expect(end[0].level).toBe(0)
  })

  it('envelopeRatio 0 attacks within a single tick, ratio 1 falls within a single tick', () => {
    const snapUp = options({ triggerPeriod: 4, envelopeRatio: 0, envelopeDuration: 1 })
    const armed = updateIndexes(3.99, idle(1), ts(4.0), [0], { ...snapUp, triggerDensity: 1 })
    expect(updateIndexes(4.0, armed, ts(4.01), [0], snapUp)[0]).toEqual({ level: 1, rising: false })

    const snapDown = options({ triggerPeriod: 4, envelopeRatio: 1, envelopeDuration: 1 })
    const peaked: RandomizerState = [{ level: 1, rising: false }]
    expect(updateIndexes(5, peaked, ts(5.01), [0], snapDown)[0].level).toBe(0)
  })

  it('density 0 never arms a slot, however long it runs', () => {
    const opts = options({ triggerPeriod: 0.25, triggerDensity: 0 })
    const end = run(idle(6), 0, 40, 0.05, range(6), opts, (_b, state) => {
      for (const point of state) expect(point).toEqual({ level: 0, rising: false })
    })
    expect(end.every((p) => p.level === 0)).toBe(true)
  })

  it('density 1 arms every slot on every period crossing', () => {
    seedRandom(1)
    const opts = options({ triggerPeriod: 1, triggerDensity: 1 })
    let state = idle(5)
    for (let boundary = 1; boundary <= 6; boundary++) {
      state = updateIndexes(boundary - 0.01, state, ts(boundary + 0.01), range(5), opts)
      expect(state.every((p) => p.rising)).toBe(true)
      state = state.map((p) => ({ level: p.level, rising: false })) // pretend the attacks finished
    }
  })

  it('intermediate density arms exactly ceil(n * density) unique slots', () => {
    seedRandom(2)
    for (const [density, expected] of [[0.01, 1], [0.1, 2], [0.25, 4], [0.5, 8], [0.51, 9], [0.99, 16]] as const) {
      const next = updateIndexes(0.99, idle(16), ts(1.01), range(16), options({ triggerPeriod: 1, triggerDensity: density }))
      expect(next.filter((p) => p.rising)).toHaveLength(expected)
    }
  })

  it('only touches slots listed in indexes; unlisted slots stay frozen', () => {
    seedRandom(3)
    const state: RandomizerState = [
      { level: 0.5, rising: true },
      { level: 0.5, rising: true },
      { level: 0.5, rising: false },
    ]
    const next = updateIndexes(1.1, state, ts(1.15), [0], options({ triggerPeriod: 4, triggerDensity: 1 }))
    expect(next[1]).toEqual(state[1])
    expect(next[2]).toEqual(state[2])
    expect(next[0].level).not.toBe(0.5)
  })

  it('ignores indexes that are out of range, fractional or negative when triggering', () => {
    seedRandom(4)
    const next = updateIndexes(0.99, idle(3), ts(1.01), [-1, 1.5, 7, 2], base)
    expect(next.map((p) => p.rising)).toEqual([false, false, true])
  })

  it('does not move levels for a stalled, rewinding or non-finite clock', () => {
    const state: RandomizerState = [
      { level: 0.5, rising: true },
      { level: 0.5, rising: false },
    ]
    for (const [last, now] of [[2, 2], [5, 4], [NaN, 4], [1, NaN]] as const) {
      const next = updateIndexes(last, state, ts(now), [0, 1], options({ triggerDensity: 0 }))
      expect(next).toEqual(state)
    }
  })

  it('does not mutate its input state', () => {
    seedRandom(5)
    const state = idle(4)
    const snapshot = JSON.parse(JSON.stringify(state))
    updateIndexes(0.99, state, ts(1.01), range(4), base)
    expect(state).toEqual(snapshot)
  })

  it('levels stay within [0, 1] and only eligible slots arm, for random runs (property)', () => {
    const rng = mulberry32(61)
    seedRandom(61)
    for (let runIndex = 0; runIndex < 25; runIndex++) {
      const size = 1 + Math.floor(rng() * 12)
      const indexes = range(size).filter(() => rng() < 0.7)
      const opts = options({
        triggerPeriod: 0.1 + rng() * 3,
        triggerDensity: rng(),
        envelopeRatio: rng(),
        envelopeDuration: 0.05 + rng() * 4,
      })
      let state = idle(size)
      let beats = rng() * 10
      for (let i = 0; i < 150; i++) {
        const next = beats + rng() * 0.2
        state = updateIndexes(beats, state, ts(next), indexes, opts)
        beats = next
        state.forEach((point, index) => {
          expect(Number.isFinite(point.level)).toBe(true)
          expect(point.level).toBeGreaterThanOrEqual(0)
          expect(point.level).toBeLessThanOrEqual(1)
          if (!indexes.includes(index)) {
            expect(point).toEqual({ level: 0, rising: false })
          }
        })
      }
    }
  })
})

describe('randomness source', () => {
  const sample = (): Point[] =>
    updateIndexes(0.99, blank(16), ts(1.01), range(16), options({ triggerDensity: 0.25 }))

  it('is deterministic when Math.random is seeded', () => {
    seedRandom(42)
    const a = sample().map((p) => p.rising)
    seedRandom(42)
    const b = sample().map((p) => p.rising)
    expect(a).toEqual(b)
    expect(a.filter(Boolean)).toHaveLength(4)
  })

  it('picks slots via Math.random directly (documented inconsistency)', () => {
    const spy = vi.spyOn(Math, 'random').mockReturnValue(0)
    sample()
    expect(spy).toHaveBeenCalled()
  })

  it.fails('BUG-U4-11: slot picking honours setRandomSource() like every other random in the app', () => {
    // pickRandomIndexes uses Math.random, bypassing math/util's injectable source,
    // so seeding via setRandomSource alone leaves the randomizer non-deterministic.
    const source = vi.fn(() => 0.5)
    setRandomSource(source)
    sample()
    expect(source).toHaveBeenCalled()
  })
})
