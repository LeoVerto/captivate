import { describe, expect, it } from 'vitest'
import reducer, {
  clearOverwrites,
  getUniverseOverwrites,
  initMixerState,
  setActiveMixerUniverse,
  setChannelsPerPage,
  setMixerShowAllChannels,
  setOverwrite,
  setPageIndex,
  type MixerState,
} from './mixerSlice'
import { DMX_MAX_UNIVERSES, DMX_NUM_CHANNELS } from '../../shared/dmxFixtures'
import type { AnyAction } from '@reduxjs/toolkit'

const run = (s: MixerState, ...actions: AnyAction[]) =>
  actions.reduce((acc, a) => reducer(acc, a), s)

describe('mixer slice: overwrites', () => {
  it('writes to the active universe by default and to an explicit universe when given', () => {
    let s = run(initMixerState(), setOverwrite({ index: 4, value: 0.5 }))
    expect(getUniverseOverwrites(s, 1)[4]).toBe(0.5)
    s = run(s, setOverwrite({ index: 2, value: 1, universe: 3 }))
    expect(getUniverseOverwrites(s, 3)[2]).toBe(1)
    expect(getUniverseOverwrites(s, 1)[2]).toBeUndefined()
  })

  it('clamps the universe into 1..DMX_MAX_UNIVERSES (NaN -> 1)', () => {
    let s = run(initMixerState(), setOverwrite({ index: 0, value: 1, universe: 9999 }))
    expect(getUniverseOverwrites(s, DMX_MAX_UNIVERSES)[0]).toBe(1)
    s = run(initMixerState(), setOverwrite({ index: 0, value: 1, universe: -4 }))
    expect(getUniverseOverwrites(s, 1)[0]).toBe(1)
    s = run(initMixerState(), setOverwrite({ index: 0, value: 1, universe: NaN }))
    expect(getUniverseOverwrites(s, 1)[0]).toBe(1)
  })

  it('getUniverseOverwrites returns [] for a universe with no overwrites', () => {
    expect(getUniverseOverwrites(initMixerState(), 5)).toEqual([])
  })

  it('clearOverwrites empties one universe and leaves others', () => {
    let s = run(
      initMixerState(),
      setOverwrite({ index: 0, value: 1, universe: 1 }),
      setOverwrite({ index: 0, value: 1, universe: 2 })
    )
    s = run(s, clearOverwrites(1))
    expect(getUniverseOverwrites(s, 1)).toEqual([])
    expect(getUniverseOverwrites(s, 2)[0]).toBe(1)
    s = run(s, setActiveMixerUniverse(2), clearOverwrites(undefined))
    expect(getUniverseOverwrites(s, 2)).toEqual([])
  })

  it.fails('BUG-U5-08: setOverwrite ignores a channel index outside 0..511', () => {
    for (const index of [-1, 512, 100000, NaN, 1.5]) {
      const s = run(initMixerState(), setOverwrite({ index, value: 0.5 }))
      const arr = getUniverseOverwrites(s, 1)
      // no out-of-range slot, no extra property, array never grows past one universe
      expect(arr.length).toBeLessThanOrEqual(DMX_NUM_CHANNELS)
      expect(Object.keys(arr).every((k) => /^\d+$/.test(k) && Number(k) < DMX_NUM_CHANNELS)).toBe(true)
    }
  })

  it.fails('BUG-U5-08: setOverwrite clamps the value to 0..1 (it is multiplied by 255 by the engine)', () => {
    let s = run(initMixerState(), setOverwrite({ index: 0, value: 7 }))
    expect(getUniverseOverwrites(s, 1)[0]).toBe(1)
    s = run(initMixerState(), setOverwrite({ index: 0, value: -2 }))
    expect(getUniverseOverwrites(s, 1)[0]).toBe(0)
  })

  it.fails('BUG-U5-08: a NaN overwrite value is not stored', () => {
    const s = run(initMixerState(), setOverwrite({ index: 0, value: NaN }))
    expect(getUniverseOverwrites(s, 1)[0] ?? 0).not.toBeNaN()
  })
})

describe('mixer slice: paging and view state', () => {
  it('page index clamps to the last page for the current page size', () => {
    let s = run(initMixerState(), setChannelsPerPage(64))
    s = run(s, setPageIndex(99))
    expect(s.pageIndex).toBe(7) // 512 / 64 = 8 pages
    s = run(s, setPageIndex(-3))
    expect(s.pageIndex).toBe(0)
  })

  it('shrinking the page size keeps the page index valid; page size clamps to 1..512 (NaN -> 512)', () => {
    let s = run(initMixerState(), setChannelsPerPage(16), setPageIndex(31))
    expect(s.pageIndex).toBe(31)
    s = run(s, setChannelsPerPage(512))
    expect(s.pageIndex).toBe(0)
    expect(run(initMixerState(), setChannelsPerPage(0)).channelsPerPage).toBe(1)
    expect(run(initMixerState(), setChannelsPerPage(9999)).channelsPerPage).toBe(DMX_NUM_CHANNELS)
    expect(run(initMixerState(), setChannelsPerPage(NaN)).channelsPerPage).toBe(DMX_NUM_CHANNELS)
  })

  it('active universe clamps and show-all toggles', () => {
    expect(run(initMixerState(), setActiveMixerUniverse(0)).activeUniverse).toBe(1)
    expect(run(initMixerState(), setActiveMixerUniverse(10 ** 6)).activeUniverse).toBe(DMX_MAX_UNIVERSES)
    expect(run(initMixerState(), setMixerShowAllChannels(true)).showAllMixerChannels).toBe(true)
  })
})
