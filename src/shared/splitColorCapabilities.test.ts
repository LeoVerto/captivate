import { describe, expect, it } from 'vitest'
import { getSplitColorCapabilities, splitSupportsColorWheel } from './splitColorCapabilities'
import { colorByName } from './dmxColors'
import type { ChannelColorMap, FixtureChannel } from './dmxFixtures'
import {
  axisChannel,
  colorChannel,
  fixtureType,
  masterChannel,
  patched,
  rgbChannels,
} from 'test/helpers/dmxCoreFactories'

const wheel = (...colors: ChannelColorMap['colors']): ChannelColorMap => ({
  type: 'colorMap',
  colors,
})

const WHEEL4 = wheel(
  { max: 20, hue: 0, saturation: 0, kind: 'white' },
  { max: 40, hue: 0, saturation: 1 },
  { max: 60, hue: 0.333, saturation: 1 },
  { max: 255, hue: 0.666, saturation: 1 }
)

function ctx(types: Record<string, ReturnType<typeof fixtureType>>, fixtures: ReturnType<typeof patched>[]) {
  return { universe: fixtures, fixtureTypesByID: types }
}

describe('getSplitColorCapabilities', () => {
  it('is plain HSB for RGB-only rigs', () => {
    const caps = getSplitColorCapabilities(
      ctx({ rgb: fixtureType(rgbChannels(), { id: 'rgb' }) }, [patched('rgb', 1)]),
      {},
      new Set()
    )
    expect(caps).toMatchObject({
      mode: 'hsb',
      hasColorMap: false,
      hasChromaticRgb: true,
      slotCount: 0,
      slots: [],
    })
    expect(splitSupportsColorWheel(caps)).toBe(false)
  })

  it('is wheel-only for wheel fixtures without chromatic emitters', () => {
    const types = { wheel: fixtureType([masterChannel(), WHEEL4], { id: 'wheel' }) }
    const caps = getSplitColorCapabilities(ctx(types, [patched('wheel', 1)]), {}, new Set())
    expect(caps.mode).toBe('colorWheelOnly')
    expect(caps.hasColorMap).toBe(true)
    expect(caps.hasChromaticRgb).toBe(false)
    expect(caps.slotCount).toBe(4)
    expect(splitSupportsColorWheel(caps)).toBe(true)
  })

  it('is wheel + RGB when both are present, and the richest wheel provides the slots', () => {
    const small = wheel({ max: 100, hue: 0, saturation: 1 }, { max: 255, hue: 0.5, saturation: 1 })
    const types = {
      rgb: fixtureType(rgbChannels(), { id: 'rgb' }),
      w1: fixtureType([small], { id: 'w1' }),
      w2: fixtureType([WHEEL4], { id: 'w2' }),
    }
    const caps = getSplitColorCapabilities(
      ctx(types, [patched('rgb', 1), patched('w1', 10), patched('w2', 20)]),
      {},
      new Set()
    )
    expect(caps.mode).toBe('colorWheelAndRgb')
    expect(caps.slotCount).toBe(4)
    expect(caps.slots.map((s) => s.index)).toEqual([0, 1, 2, 3])
    expect(caps.slots[0].label).toBe('White')
    expect(caps.slots[1].label).toBe('Red')
    expect(caps.slots[0].preview).toBe('#f0f0f0')
    expect(splitSupportsColorWheel(caps)).toBe(true)
  })

  it('does not treat white/amber/UV emitters as chromatic RGB', () => {
    const types = {
      aux: fixtureType(
        [colorChannel(colorByName('White')), colorChannel(colorByName('Amber'))],
        { id: 'aux' }
      ),
    }
    const caps = getSplitColorCapabilities(ctx(types, [patched('aux', 1)]), {}, new Set())
    expect(caps.hasChromaticRgb).toBe(false)
    expect(caps.mode).toBe('hsb')
  })

  it('looks inside split channels', () => {
    const split: FixtureChannel = {
      type: 'split',
      ranges: [{ id: 'r', name: 'wheel', min: 0, max: 255, channel: WHEEL4 }],
    }
    const caps = getSplitColorCapabilities(
      ctx({ s: fixtureType([split], { id: 's' }) }, [patched('s', 1)]),
      {},
      new Set()
    )
    expect(caps.hasColorMap).toBe(true)
  })

  it('only considers fixtures that match the split\'s groups', () => {
    const types = {
      rgb: fixtureType(rgbChannels(), { id: 'rgb' }),
      wheel: fixtureType([WHEEL4], { id: 'wheel', name: 'Spot' }),
    }
    const fixtures = [
      patched('rgb', 1, { groups: ['Front'] }),
      patched('wheel', 10, { groups: ['Back'] }),
    ]
    expect(getSplitColorCapabilities(ctx(types, fixtures), { Front: true }, new Set()).mode).toBe(
      'hsb'
    )
    expect(getSplitColorCapabilities(ctx(types, fixtures), { Back: true }, new Set()).mode).toBe(
      'colorWheelOnly'
    )
    expect(getSplitColorCapabilities(ctx(types, fixtures), { Back: false }, new Set()).mode).toBe(
      'hsb'
    )
    expect(getSplitColorCapabilities(ctx(types, fixtures), {}, new Set()).mode).toBe(
      'colorWheelAndRgb'
    )
  })

  it('matches the virtual Movers and Atmosphere groups by fixture kind', () => {
    const mover = fixtureType([axisChannel('x', false), axisChannel('y', false), WHEEL4], {
      id: 'mover',
    })
    const caps = getSplitColorCapabilities(
      ctx({ mover, rgb: fixtureType(rgbChannels(), { id: 'rgb' }) }, [
        patched('mover', 1),
        patched('rgb', 10),
      ]),
      { Movers: true },
      new Set()
    )
    expect(caps.mode).toBe('colorWheelOnly')

    const atmos = getSplitColorCapabilities(
      ctx({ rgb: fixtureType(rgbChannels(), { id: 'rgb' }) }, [patched('rgb', 10, { id: 'fog1' })]),
      { Atmosphere: true },
      new Set(['fog1'])
    )
    expect(atmos.hasChromaticRgb).toBe(true)
  })

  it('skips fixtures whose type is unknown', () => {
    const caps = getSplitColorCapabilities(ctx({}, [patched('ghost', 1)]), {}, new Set())
    expect(caps.mode).toBe('hsb')
    expect(caps.slotCount).toBe(0)
  })

  it('names unusual slots', () => {
    const odd = wheel(
      { max: 50, hue: 0.25, saturation: 1 },
      { max: 120, hue: 0.11, saturation: 1, kind: 'amber' },
      { max: 200, hue: 0.74, saturation: 1, kind: 'uv' },
      { max: 255, hue: 0.11, saturation: 0.2, kind: 'warmWhite' }
    )
    const caps = getSplitColorCapabilities(
      ctx({ w: fixtureType([odd], { id: 'w' }) }, [patched('w', 1)]),
      {},
      new Set()
    )
    expect(caps.slots.map((s) => s.label)).toEqual(['Color 1', 'Amber', 'UV', 'Warm White'])
  })

  it('splitSupportsColorWheel needs a wheel, slots and a non-HSB mode', () => {
    expect(
      splitSupportsColorWheel({
        mode: 'hsb',
        hasColorMap: true,
        hasChromaticRgb: false,
        slotCount: 3,
        slots: [],
      })
    ).toBe(false)
    expect(
      splitSupportsColorWheel({
        mode: 'colorWheelOnly',
        hasColorMap: true,
        hasChromaticRgb: false,
        slotCount: 0,
        slots: [],
      })
    ).toBe(false)
  })
})
