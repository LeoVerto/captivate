import { describe, expect, it } from 'vitest'
import type { FlattenedFixture } from './dmxFixtures'
import { initLedFixture, type LedFixture } from './ledFixtures'
import { initChaseState } from './chase'
import { resizeRandomizer, initRandomizerState } from './randomizer'
import {
  applyLedRandomizerToColors,
  buildChaseTriggerIndexes,
  buildLedRandomizerContext,
  buildMappedTriggerIndexes,
  buildRandomizerTriggerIndexes,
  countDmxChaseSlots,
  countDmxRandomizerSlots,
  countLedChaseSlots,
  countLedRandomizerSlots,
  countSplitChaseSlots,
  countSplitMappedDmxSlots,
  countSplitMappedLedSlots,
  countSplitMappedSlots,
  countSplitRandomizerSlots,
  dmxChaseSlotIndex,
  dmxFixtureWithinIntensityCeiling,
  dmxMappedSlotIndex,
  dmxRandomizerSlotIndex,
  getDmxChaseSlotFixtures,
  getDmxRandomizerFixtures,
  getDmxRandomizerSlotFixtures,
  getLedFixtureChaseSlotIndex,
  getLedFixtureMappedSlotIndex,
  getLedFixtureRandomizerBaseIndex,
  getLedFixturesInSceneGroups,
  getSplitMappedDmxSlotFixtures,
  pickPrimarySplitLayerForLed,
} from './splitRandomizer'

function fixture(
  id: string,
  x: number,
  y: number,
  extra: Partial<FlattenedFixture> = {}
): FlattenedFixture {
  return {
    intensity: 0,
    channels: [[1, { type: 'intensity' } as never]],
    window: { x: { pos: x, size: 0.1 } as never, y: { pos: y, size: 0.1 } as never },
    groups: [],
    fixtureId: id,
    ...extra,
  } as FlattenedFixture
}

function led(id: string, x: number, y: number, groups: string[] = ['LEDs']): LedFixture {
  const base = initLedFixture()
  return { ...base, id, groups, position: { x, y, z: 1 } }
}

const ALL = { All: true }

describe('DMX slot banks', () => {
  const left = fixture('L', 0.1, 0.5)
  const mid = fixture('M', 0.5, 0.5)
  const right = fixture('R', 0.9, 0.5)

  it('orders fixtures left to right on the horizontal axis', () => {
    const slots = getSplitMappedDmxSlotFixtures([right, left, mid], ALL)
    expect(slots.map((f) => f.fixtureId)).toEqual(['L', 'M', 'R'])
  })

  it('orders top to bottom (high y first) on the vertical axis', () => {
    const top = fixture('T', 0.5, 0.9)
    const bottom = fixture('B', 0.5, 0.1)
    expect(getSplitMappedDmxSlotFixtures([bottom, top], ALL, 'vertical').map((f) => f.fixtureId)).toEqual(['T', 'B'])
  })

  it('collapses channel-family rows of one fixture into one slot with the minimum intensity', () => {
    const a = fixture('A', 0.2, 0.5, { intensity: 0.8 })
    const aAgain = fixture('A', 0.2, 0.5, { intensity: 0.3, channels: [[5, { type: 'intensity' } as never]] })
    const slots = getSplitMappedDmxSlotFixtures([a, aAgain], ALL)
    expect(slots).toHaveLength(1)
    expect(slots[0].intensity).toBeCloseTo(0.3, 12)
  })

  it('one slot per subfixture cell, skipping the residual whole-fixture row', () => {
    const residual = fixture('BAR', 0.5, 0.5)
    const cell0 = fixture('BAR', 0.3, 0.5, { subFixtureIndex: 0 })
    const cell1 = fixture('BAR', 0.7, 0.5, { subFixtureIndex: 1 })
    const slots = getSplitMappedDmxSlotFixtures([residual, cell0, cell1], ALL)
    expect(slots.map((f) => f.subFixtureIndex)).toEqual([0, 1])
  })

  it('identifies unnamed fixtures by first channel and type', () => {
    const a = fixture('', 0.2, 0.5, { fixtureId: undefined, fixtureTypeId: 't', channels: [[10, { type: 'intensity' } as never]] })
    const b = fixture('', 0.4, 0.5, { fixtureId: undefined, fixtureTypeId: 't', channels: [[20, { type: 'intensity' } as never]] })
    expect(getSplitMappedDmxSlotFixtures([a, b], ALL)).toHaveLength(2)
    expect(getSplitMappedDmxSlotFixtures([a, { ...a }], ALL)).toHaveLength(1)
  })

  it('respects scene group filters', () => {
    const inGroup = fixture('G', 0.5, 0.5, { groups: ['Front'] })
    const out = fixture('O', 0.5, 0.5, { groups: ['Back'] })
    expect(getSplitMappedDmxSlotFixtures([inGroup, out], { Front: true }).map((f) => f.fixtureId)).toEqual(['G'])
    expect(getSplitMappedDmxSlotFixtures([inGroup, out], { All: true, Front: false }).map((f) => f.fixtureId)).toEqual(['O'])
    expect(getSplitMappedDmxSlotFixtures([inGroup, out], { Visualizer: true })).toEqual([])
  })

  it('deprecated aliases agree with the mapped bank', () => {
    const fixtures = [left, mid, right]
    const mapped = getSplitMappedDmxSlotFixtures(fixtures, ALL)
    expect(getDmxRandomizerSlotFixtures(fixtures, ALL)).toEqual(mapped)
    expect(getDmxChaseSlotFixtures(fixtures, ALL)).toEqual(mapped)
    expect(countDmxRandomizerSlots(fixtures, ALL)).toBe(3)
    expect(countDmxChaseSlots(fixtures, ALL)).toBe(3)
    expect(countSplitMappedDmxSlots(fixtures, ALL)).toBe(3)
  })

  it('getDmxRandomizerFixtures keeps only fixtures within the intensity ceiling', () => {
    const dim = fixture('D', 0.1, 0.5, { intensity: 0.2 })
    const bright = fixture('B', 0.9, 0.5, { intensity: 0.9 })
    expect(getDmxRandomizerFixtures([dim, bright], ALL, 0.5).map((f) => f.fixtureId)).toEqual(['D'])
    expect(getDmxRandomizerFixtures([dim, bright], ALL, NaN).map((f) => f.fixtureId)).toEqual(['D', 'B'])
  })

  it('slot index lookups find a fixture by identity, or -1', () => {
    const slots = getSplitMappedDmxSlotFixtures([left, mid, right], ALL)
    expect(dmxMappedSlotIndex(slots, right)).toBe(2)
    expect(dmxRandomizerSlotIndex(slots, left)).toBe(0)
    expect(dmxChaseSlotIndex(slots, mid)).toBe(1)
    expect(dmxMappedSlotIndex(slots, fixture('Z', 0, 0))).toBe(-1)
  })

  it('dmxFixtureWithinIntensityCeiling', () => {
    expect(dmxFixtureWithinIntensityCeiling(fixture('a', 0, 0, { intensity: 0.5 }), 0.5)).toBe(true)
    expect(dmxFixtureWithinIntensityCeiling(fixture('a', 0, 0, { intensity: 0.6 }), 0.5)).toBe(false)
    expect(dmxFixtureWithinIntensityCeiling(fixture('a', 0, 0, { intensity: 0.6 }), NaN)).toBe(true)
  })
})

describe('LED slot banks', () => {
  const leds = [led('c', 0.9, 0.5), led('a', 0.1, 0.5), led('b', 0.5, 0.5, ['Other'])]

  it('filters by scene groups and sorts along the axis', () => {
    expect(getLedFixturesInSceneGroups(leds, { LEDs: true }).map((f) => f.id)).toEqual(['a', 'c'])
    expect(getLedFixturesInSceneGroups(leds, ALL).map((f) => f.id)).toEqual(['a', 'b', 'c'])
    expect(getLedFixturesInSceneGroups(leds, ALL, 'vertical').map((f) => f.id)).toEqual(['a', 'b', 'c'])
  })

  it('counts', () => {
    expect(countSplitMappedLedSlots(leds, ALL)).toBe(3)
    expect(countLedRandomizerSlots(leds, ALL)).toBe(3)
    expect(countLedChaseSlots(leds, { LEDs: true })).toBe(2)
  })

  it('LED slot indexes come after the DMX bank', () => {
    expect(getLedFixtureMappedSlotIndex(leds, ALL, 4, 'c')).toBe(4 + 2)
    expect(getLedFixtureChaseSlotIndex(leds, ALL, 4, 'a')).toBe(4)
    expect(getLedFixtureMappedSlotIndex(leds, ALL, 4, 'missing')).toBe(-1)
    expect(getLedFixtureRandomizerBaseIndex(leds, ALL, 'b')).toBe(1)
    expect(getLedFixtureRandomizerBaseIndex(leds, ALL, 'nope')).toBe(-1)
  })

  it('total slot count adds DMX and LED', () => {
    const fixtures = [fixture('x', 0.1, 0.5), fixture('y', 0.6, 0.5)]
    expect(countSplitMappedSlots(fixtures, leds, ALL)).toBe(5)
    expect(countSplitRandomizerSlots(fixtures, leds, ALL)).toBe(5)
    expect(countSplitChaseSlots(fixtures, leds, ALL)).toBe(5)
  })
})

describe('trigger indexes', () => {
  it('buildMappedTriggerIndexes keeps DMX slots under the ceiling and all LED slots', () => {
    const dmx = [
      fixture('a', 0, 0, { intensity: 0.1 }),
      fixture('b', 0, 0, { intensity: 0.9 }),
      fixture('c', 0, 0, { intensity: 0.4 }),
    ]
    expect(buildMappedTriggerIndexes(dmx, 2, 0.5)).toEqual([0, 2, 3, 4])
    expect(buildRandomizerTriggerIndexes(dmx, 0, 0.5)).toEqual([0, 2])
    expect(buildChaseTriggerIndexes(dmx, 1, 1)).toEqual([0, 1, 2, 3])
    expect(buildMappedTriggerIndexes([], 0, 1)).toEqual([])
  })
})

describe('pickPrimarySplitLayerForLed', () => {
  const layers = [{ splitIndex: 0 }, { splitIndex: 1 }, { splitIndex: 2 }]

  it('is null with no layers', () => {
    expect(pickPrimarySplitLayerForLed([], [])).toBeNull()
  })

  it('prefers the first layer whose split has an explicit include', () => {
    const splits = [{ groups: { All: false } }, { groups: { Front: true } }, { groups: { Back: true } }]
    expect(pickPrimarySplitLayerForLed(layers, splits)).toBe(layers[1])
  })

  it('falls back to the first layer', () => {
    expect(pickPrimarySplitLayerForLed(layers, [{ groups: {} }, { groups: {} }, { groups: {} }])).toBe(layers[0])
    expect(pickPrimarySplitLayerForLed(layers, [])).toBe(layers[0])
  })
})

describe('LED randomizer application', () => {
  const colors = [
    { red: 1, green: 0.5, blue: 0.25 },
    { red: 0.2, green: 0.4, blue: 0.6 },
  ]
  const points = (...levels: number[]) => levels.map((level) => ({ level, rising: false }))

  it('passes colors through when both amounts are zero or colors are empty', () => {
    expect(applyLedRandomizerToColors(colors, points(0), 0, 0)).toBe(colors)
    expect(applyLedRandomizerToColors([], points(0), 0, 1)).toEqual([])
  })

  it('scales by the slot level at full amount', () => {
    const out = applyLedRandomizerToColors(colors, points(0, 0.5), 1, 1)
    expect(out[0]).toEqual({ red: 0.5, green: 0.25, blue: 0.125 })
  })

  it('treats a missing slot or state as full level (no gating)', () => {
    expect(applyLedRandomizerToColors(colors, undefined, 0, 1)).toEqual(colors)
    expect(applyLedRandomizerToColors(colors, points(0.1), 5, 1)).toEqual(colors)
    expect(applyLedRandomizerToColors(colors, points(0.1), -1, 1)).toEqual(colors)
  })

  it('applies the chase gate after the randomizer', () => {
    const out = applyLedRandomizerToColors(colors, points(0.5), 0, 1, points(0.5), 1, 0)
    expect(out[0].red).toBeCloseTo(0.25, 12)
    const chaseOnly = applyLedRandomizerToColors(colors, points(0.5), 0, 0, points(0.5), 1, 0)
    expect(chaseOnly[0].red).toBeCloseTo(0.5, 12)
  })
})

describe('buildLedRandomizerContext', () => {
  const leds = [led('a', 0.2, 0.5), led('b', 0.8, 0.5)]
  const dmx = [fixture('x', 0.1, 0.5), fixture('y', 0.9, 0.5)]
  const splitScene = { groups: ALL }
  const state = (outputParams: Record<string, number>) => ({
    randomizer: resizeRandomizer(initRandomizerState(), 4),
    chase: { ...initChaseState(), points: resizeRandomizer([], 4) },
    outputParams,
  })

  it('is null when there is no split state or scene', () => {
    expect(buildLedRandomizerContext(undefined, splitScene, leds, dmx, 'a')).toBeNull()
    expect(buildLedRandomizerContext(state({ randomize: 1 }), undefined, leds, dmx, 'a')).toBeNull()
  })

  it('is null when neither randomize nor chase is active', () => {
    expect(buildLedRandomizerContext(state({ randomize: 0, chase: 0 }), splitScene, leds, dmx, 'a')).toBeNull()
  })

  it('is null for an LED that is not in this split', () => {
    expect(buildLedRandomizerContext(state({ randomize: 1 }), { groups: { Other: true } }, leds, dmx, 'a')).toBeNull()
    expect(buildLedRandomizerContext(state({ randomize: 1 }), splitScene, leds, dmx, 'nope')).toBeNull()
  })

  it('resolves the absolute slot after the DMX bank', () => {
    const ctx = buildLedRandomizerContext(state({ randomize: 0.5, chase: 0.25 }), splitScene, leds, dmx, 'b')
    expect(ctx).not.toBeNull()
    expect(ctx!.slotIndex).toBe(3)
    expect(ctx!.chaseSlotIndex).toBe(3)
    expect(ctx!.randomize).toBe(0.5)
    expect(ctx!.chase).toBe(0.25)
    expect(ctx!.state).toHaveLength(4)
    expect(ctx!.chaseState).toHaveLength(4)
  })

  it('uses the chase slot axis for ordering', () => {
    const vertical = [led('top', 0.5, 0.9), led('bottom', 0.5, 0.1)]
    const ctx = buildLedRandomizerContext(
      state({ randomize: 1 }),
      { groups: ALL, chase: { slotAxis: 'vertical' } },
      vertical,
      [],
      'bottom'
    )
    expect(ctx!.slotIndex).toBe(1)
  })

  it('falls back to an empty chase bank when the split has none', () => {
    const noChase = { randomizer: resizeRandomizer([], 2), outputParams: { randomize: 1 } }
    expect(buildLedRandomizerContext(noChase, splitScene, leds, dmx, 'a')!.chaseState).toEqual([])
  })
})
