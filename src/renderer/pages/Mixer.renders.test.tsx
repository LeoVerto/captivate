/**
 * Mixer render cost (BUG-U8-04).
 *
 * The Mixer shows one fader per patched channel (512 with "All channels").
 * Intended: a fader re-renders only when something it shows changes. A store
 * update that does not touch the mixer (a master move, a scene edit) re-renders
 * no fader, an override on one channel re-renders that channel's fader only,
 * and a live DMX level change re-renders only that channel's level cursor.
 *
 * How the test counts, without touching production code:
 * - `useDmxMixerChannelOutput` is called once per `LabelledSlider` render (the
 *   fader body). The mock wraps it and counts calls per channel index.
 * - `LiveDmxSliderCursor` (the live level cursor inside each fader) is replaced
 *   by a memoised stand-in that counts its own renders and still subscribes to
 *   the real output bus, so its calls are not counted as fader renders.
 * Counts are taken after mount; there are no timers involved.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { act, screen } from '@testing-library/react'
import { renderWithProviders } from 'test/helpers/renderWithProviders'
import { installDomStubs } from 'test/helpers/rendererDom'
import { storeFromProjectSave } from 'test/helpers/projectState'
import { buildDemoProject } from 'test/fixtures/buildDemoProject'

const counts = vi.hoisted(() => ({
  fader: new Map<number, number>(),
  cursor: new Map<number, number>(),
}))

vi.mock('../dmx/dmxMixerOutputBus', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../dmx/dmxMixerOutputBus')>()
  return {
    ...actual,
    useDmxMixerChannelOutput: (universe: number, channelIndex: number) => {
      const map = counts.fader
      map.set(channelIndex, (map.get(channelIndex) ?? 0) + 1)
      return actual.useDmxMixerChannelOutput(universe, channelIndex)
    },
  }
})

vi.mock('../controls/LiveDmxSliderCursor', async () => {
  const { memo } = await import('react')
  const bus = await vi.importActual<typeof import('../dmx/dmxMixerOutputBus')>(
    '../dmx/dmxMixerOutputBus'
  )
  function CursorStandIn({
    universe,
    channelIndex,
  }: {
    universe: number
    channelIndex: number
  }) {
    const map = counts.cursor
    map.set(channelIndex, (map.get(channelIndex) ?? 0) + 1)
    const level = bus.useDmxMixerChannelOutput(universe, channelIndex)
    return <div data-level={level} />
  }
  return { default: memo(CursorStandIn) }
})

import Mixer from './Mixer'
import { syncDmxMixerOutputs } from '../dmx/dmxMixerOutputBus'
import { setBaseParams, setMaster } from '../redux/controlSlice'
import { setOverwrite } from '../redux/mixerSlice'
import type { ReduxStore } from '../redux/store'

const demo = buildDemoProject()
const FIRST_PATCHED_INDEX = Math.min(...Object.values(demo.channels)) - 1

/** Re-renders per channel since the last reset, as a plain object. */
function rendersSinceReset(map: Map<number, number>): Record<number, number> {
  return Object.fromEntries(map)
}

function resetCounts() {
  counts.fader.clear()
  counts.cursor.clear()
}

function mountMixer(): { store: ReduxStore; faders: number } {
  const store = storeFromProjectSave(demo.projectSave)
  renderWithProviders(<Mixer hideStatusBar />, { store })
  const faders = screen.getAllByRole('slider').length
  resetCounts()
  return { store, faders }
}

/** A universe-1 DMX frame with one channel set; other channels at 0. */
function frameWith(channelIndex: number, value: number): number[][] {
  const universe1 = new Array<number>(512).fill(0)
  universe1[channelIndex] = value
  return [universe1]
}

beforeEach(() => {
  installDomStubs()
  // react-redux's development stability check warns once per unstable
  // selector ("returned a different result when called with the same
  // parameters"): about 200 lines per Mixer mount. That is this bug's
  // symptom, not test output worth reading.
  const warn = console.warn.bind(console)
  vi.spyOn(console, 'warn').mockImplementation((...args: unknown[]) => {
    if (String(args[0]).includes('returned a different result')) return
    warn(...args)
  })
  // The output bus keeps the last frame in module state; start from zeros.
  syncDmxMixerOutputs([new Array<number>(512).fill(0)])
  resetCounts()
})

describe('Mixer render counting (harness)', () => {
  it('mounts one fader body and one level cursor per patched channel', () => {
    const store = storeFromProjectSave(demo.projectSave)
    renderWithProviders(<Mixer hideStatusBar />, { store })
    const faders = screen.getAllByRole('slider').length
    expect(faders).toBeGreaterThan(10)
    expect(counts.fader.size).toBe(faders)
    expect(counts.cursor.size).toBe(faders)
    expect([...counts.cursor.values()].every((n) => n === 1)).toBe(true)
  })

  it('a DMX level change on one channel re-renders only that channel', () => {
    mountMixer()
    act(() => {
      syncDmxMixerOutputs(frameWith(FIRST_PATCHED_INDEX, 200))
    })
    expect(Object.keys(rendersSinceReset(counts.cursor))).toEqual([
      String(FIRST_PATCHED_INDEX),
    ])
    expect(Object.keys(rendersSinceReset(counts.fader))).toEqual([
      String(FIRST_PATCHED_INDEX),
    ])
  })
})

describe('Mixer re-renders (BUG-U8-04)', () => {
  it.fails('BUG-U8-04: a master move re-renders 0 faders', () => {
    const { store } = mountMixer()
    act(() => {
      store.dispatch(setMaster(0.4))
    })
    expect(rendersSinceReset(counts.fader)).toEqual({})
  })

  it.fails('BUG-U8-04: a scene edit re-renders 0 faders', () => {
    const { store } = mountMixer()
    act(() => {
      store.dispatch(
        setBaseParams({ params: { brightness: 0.3 }, splitIndex: 0 })
      )
    })
    expect(rendersSinceReset(counts.fader)).toEqual({})
  })

  it.fails('BUG-U8-04: an override on one channel re-renders that fader only', () => {
    const { store } = mountMixer()
    act(() => {
      store.dispatch(
        setOverwrite({ index: FIRST_PATCHED_INDEX, value: 0.5, universe: 1 })
      )
    })
    expect(rendersSinceReset(counts.fader)).toEqual({ [FIRST_PATCHED_INDEX]: 1 })
  })

  it.fails('BUG-U8-04: a DMX level change re-renders the level cursor, not the fader body', () => {
    mountMixer()
    act(() => {
      syncDmxMixerOutputs(frameWith(FIRST_PATCHED_INDEX, 200))
    })
    expect(rendersSinceReset(counts.cursor)).toEqual({ [FIRST_PATCHED_INDEX]: 1 })
    expect(rendersSinceReset(counts.fader)).toEqual({})
  })
})
