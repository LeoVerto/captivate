import { describe, expect, it } from 'vitest'
import {
  compareSlotPositions,
  normalizeSlotAxis,
  sortFlattenedBySlotAxis,
  sortLedBySlotAxis,
  sortUniverseBySlotAxis,
  universeFixtureToChaseSlot,
  windowCenterPos,
} from './slotOrder'
import type { Fixture } from './dmxFixtures'
import type { LedFixture } from './ledFixtures'
import type { Window2D_t } from './window'

const win = (x: number, y: number): Window2D_t =>
  ({ x: { pos: x, width: 0 }, y: { pos: y, width: 0 }, z: { pos: 0, width: 0 } }) as Window2D_t

const fx = (name: string, x: number, y: number): Fixture =>
  ({ name, ch: 1, universe: 1, type: 't', window: win(x, y), groups: [] }) as unknown as Fixture

describe('normalizeSlotAxis', () => {
  it('only "vertical" is vertical', () => {
    expect(normalizeSlotAxis('vertical')).toBe('vertical')
    for (const v of ['horizontal', '', null, undefined, 3, 'VERTICAL']) expect(normalizeSlotAxis(v)).toBe('horizontal')
  })
})

describe('windowCenterPos', () => {
  it('reads x/y positions and defaults to the centre for missing or non-finite values', () => {
    expect(windowCenterPos(win(0.2, 0.8))).toEqual({ x: 0.2, y: 0.8 })
    expect(windowCenterPos(undefined)).toEqual({ x: 0.5, y: 0.5 })
    expect(windowCenterPos(win(NaN, Infinity))).toEqual({ x: 0.5, y: 0.5 })
  })
})

describe('compareSlotPositions', () => {
  const p = (x: number, y: number, index: number) => ({ x, y, index })

  it('horizontal: left to right, then top (high y) to bottom, then input order', () => {
    expect(compareSlotPositions(p(0.1, 0, 0), p(0.2, 0, 1), 'horizontal')).toBeLessThan(0)
    expect(compareSlotPositions(p(0.1, 0.9, 0), p(0.1, 0.1, 1), 'horizontal')).toBeLessThan(0)
    expect(compareSlotPositions(p(0.1, 0.1, 0), p(0.1, 0.1, 1), 'horizontal')).toBeLessThan(0)
  })

  it('vertical: top to bottom, then left to right, then input order', () => {
    expect(compareSlotPositions(p(0, 0.9, 0), p(0, 0.1, 1), 'vertical')).toBeLessThan(0)
    expect(compareSlotPositions(p(0.1, 0.5, 0), p(0.9, 0.5, 1), 'vertical')).toBeLessThan(0)
    expect(compareSlotPositions(p(0.1, 0.5, 5), p(0.1, 0.5, 2), 'vertical')).toBeGreaterThan(0)
  })
})

describe('sorting', () => {
  const grid = [fx('BR', 0.9, 0.1), fx('TL', 0.1, 0.9), fx('BL', 0.1, 0.1), fx('TR', 0.9, 0.9)]

  it('universe fixtures sort in sweep order for each axis without mutating the input', () => {
    const copy = [...grid]
    expect(sortUniverseBySlotAxis(grid, 'horizontal').map((f) => f.name)).toEqual(['TL', 'BL', 'TR', 'BR'])
    expect(sortUniverseBySlotAxis(grid, 'vertical').map((f) => f.name)).toEqual(['TL', 'TR', 'BL', 'BR'])
    expect(grid).toEqual(copy)
  })

  it('flattened fixtures sort the same way', () => {
    const items = grid.map((f) => ({ name: f.name, window: f.window }))
    expect(sortFlattenedBySlotAxis(items, 'horizontal').map((f) => f.name)).toEqual(['TL', 'BL', 'TR', 'BR'])
  })

  it('LED fixtures sort by position, with a centre default for missing positions', () => {
    const leds = [
      { id: 'b', position: { x: 0.9, y: 0.5 } },
      { id: 'a', position: { x: 0.1, y: 0.5 } },
      { id: 'c', position: undefined },
    ] as unknown as LedFixture[]
    expect(sortLedBySlotAxis(leds, 'horizontal').map((f) => f.id)).toEqual(['a', 'c', 'b'])
  })

  it('sorting is stable for identical positions', () => {
    const same = [fx('1', 0.5, 0.5), fx('2', 0.5, 0.5), fx('3', 0.5, 0.5)]
    expect(sortUniverseBySlotAxis(same, 'vertical').map((f) => f.name)).toEqual(['1', '2', '3'])
  })
})

describe('universeFixtureToChaseSlot', () => {
  it('copies identity, groups and window; trims the fixture id; blank ids become undefined', () => {
    const f = { ...fx('A', 0.3, 0.4), id: ' id-1 ', groups: ['G'] } as Fixture
    const slot = universeFixtureToChaseSlot(f, 0.5)
    expect(slot).toMatchObject({ fixtureId: 'id-1', fixtureTypeId: 't', intensity: 0.5, groups: ['G'], channels: [] })
    expect(slot.groups).not.toBe(f.groups)
    expect(universeFixtureToChaseSlot({ ...f, id: '  ' } as Fixture).fixtureId).toBeUndefined()
    expect(universeFixtureToChaseSlot(f).intensity).toBe(0)
  })
})
