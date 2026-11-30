import { describe, expect, it } from 'vitest'
import type { SplitState } from '../../renderer/redux/realtimeStore'
import {
  dmxUniverseBuffersEqual,
  reuseUnchangedDmxOutByUniverse,
  reuseUnchangedSplitStates,
} from './realtimeStateSharing'

function universe(fill = 0, length = 512): number[] {
  return new Array<number>(length).fill(fill)
}

function split(overrides: Partial<SplitState> = {}): SplitState {
  return {
    outputParams: { hue: 0.5, brightness: 1 },
    randomizer: [{ level: 0.3, rising: true }],
    chase: { points: [{ level: 1, rising: false }], head: 0, bounceDir: 1 },
    ...overrides,
  }
}

describe('dmxUniverseBuffersEqual', () => {
  it('is true for the same reference and for equal contents', () => {
    const a = universe(7)
    expect(dmxUniverseBuffersEqual(a, a)).toBe(true)
    expect(dmxUniverseBuffersEqual(universe(7), universe(7))).toBe(true)
  })

  it('is false when lengths differ or a single channel differs', () => {
    expect(dmxUniverseBuffersEqual(universe(0, 512), universe(0, 511))).toBe(false)
    const b = universe(0)
    b[511] = 1
    expect(dmxUniverseBuffersEqual(universe(0), b)).toBe(false)
    const c = universe(0)
    c[0] = 0.5
    expect(dmxUniverseBuffersEqual(universe(0), c)).toBe(false)
  })
})

describe('reuseUnchangedDmxOutByUniverse', () => {
  it('returns the previous array reference when every universe is unchanged', () => {
    const previous = [universe(1), universe(2)]
    const next = [universe(1), universe(2)]
    expect(reuseUnchangedDmxOutByUniverse(previous, next)).toBe(previous)
  })

  it('reuses unchanged universes and takes the new one for changed ones', () => {
    const previous = [universe(1), universe(2), universe(3)]
    const changed = universe(2)
    changed[10] = 99
    const next = [universe(1), changed, universe(3)]
    const merged = reuseUnchangedDmxOutByUniverse(previous, next)
    expect(merged).not.toBe(previous)
    expect(merged[0]).toBe(previous[0])
    expect(merged[1]).toBe(changed)
    expect(merged[1][10]).toBe(99)
    expect(merged[2]).toBe(previous[2])
  })

  it('returns the new array when the universe count changed', () => {
    const previous = [universe(1)]
    const next = [universe(1), universe(2)]
    expect(reuseUnchangedDmxOutByUniverse(previous, next)).toBe(next)
    expect(reuseUnchangedDmxOutByUniverse(next, previous)).toBe(previous)
  })

  it('always carries the new values, never stale ones', () => {
    const previous = [universe(5)]
    const next = [universe(6)]
    const merged = reuseUnchangedDmxOutByUniverse(previous, next)
    expect(merged[0].every((v) => v === 6)).toBe(true)
  })

  it('handles an empty frame', () => {
    const previous: number[][] = []
    expect(reuseUnchangedDmxOutByUniverse(previous, [])).toBe(previous)
  })
})

describe('reuseUnchangedSplitStates', () => {
  it('returns the previous array when every split is equal by value', () => {
    const previous = [split(), split({ outputParams: { hue: 0.1 } })]
    const next = [split(), split({ outputParams: { hue: 0.1 } })]
    expect(reuseUnchangedSplitStates(previous, next)).toBe(previous)
  })

  it('keeps unchanged split objects and replaces changed ones', () => {
    const previous = [split(), split({ outputParams: { hue: 0.1 } })]
    const changed = split({ outputParams: { hue: 0.9 } })
    const merged = reuseUnchangedSplitStates(previous, [split(), changed])
    expect(merged).not.toBe(previous)
    expect(merged[0]).toBe(previous[0])
    expect(merged[1]).toBe(changed)
  })

  it('detects a changed output param, including added and removed keys', () => {
    const prev = [split()]
    expect(
      reuseUnchangedSplitStates(prev, [split({ outputParams: { hue: 0.5, brightness: 0.99 } })])[0]
    ).not.toBe(prev[0])
    expect(
      reuseUnchangedSplitStates(prev, [
        split({ outputParams: { hue: 0.5, brightness: 1, strobe: 0.2 } }),
      ])[0]
    ).not.toBe(prev[0])
    expect(reuseUnchangedSplitStates(prev, [split({ outputParams: { hue: 0.5 } })])[0]).not.toBe(
      prev[0]
    )
  })

  it('detects changes in randomizer and chase state', () => {
    const prev = [split()]
    expect(
      reuseUnchangedSplitStates(prev, [split({ randomizer: [{ level: 0.31, rising: true }] })])[0]
    ).not.toBe(prev[0])
    expect(
      reuseUnchangedSplitStates(prev, [split({ randomizer: [{ level: 0.3, rising: false }] })])[0]
    ).not.toBe(prev[0])
    expect(
      reuseUnchangedSplitStates(prev, [split({ randomizer: [] })])[0]
    ).not.toBe(prev[0])
    expect(
      reuseUnchangedSplitStates(prev, [
        split({ chase: { points: [{ level: 1, rising: false }], head: 1, bounceDir: 1 } }),
      ])[0]
    ).not.toBe(prev[0])
    expect(
      reuseUnchangedSplitStates(prev, [
        split({ chase: { points: [{ level: 1, rising: false }], head: 0, bounceDir: -1 } }),
      ])[0]
    ).not.toBe(prev[0])
    expect(
      reuseUnchangedSplitStates(prev, [
        split({ chase: { points: [{ level: 0.5, rising: false }], head: 0, bounceDir: 1 } }),
      ])[0]
    ).not.toBe(prev[0])
  })

  it('compares modulator values: absent == absent, element-wise otherwise', () => {
    const withMod = (m?: number[]) => split({ modulatorValues: m })
    const prev = [withMod([0.1, 0.2])]
    expect(reuseUnchangedSplitStates(prev, [withMod([0.1, 0.2])])).toBe(prev)
    expect(reuseUnchangedSplitStates(prev, [withMod([0.1, 0.3])])[0]).not.toBe(prev[0])
    expect(reuseUnchangedSplitStates(prev, [withMod([0.1])])[0]).not.toBe(prev[0])
    expect(reuseUnchangedSplitStates(prev, [withMod(undefined)])[0]).not.toBe(prev[0])
    const none = [withMod(undefined)]
    expect(reuseUnchangedSplitStates(none, [withMod([0.1])])[0]).not.toBe(none[0])
    expect(reuseUnchangedSplitStates(none, [withMod(undefined)])).toBe(none)
  })

  it('returns the new array when the split count changed', () => {
    const previous = [split()]
    const next = [split(), split()]
    expect(reuseUnchangedSplitStates(previous, next)).toBe(next)
  })

  it('handles an empty list', () => {
    const previous: SplitState[] = []
    expect(reuseUnchangedSplitStates(previous, [])).toBe(previous)
  })
})
