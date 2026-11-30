import { describe, expect, it } from 'vitest'
import { getSplitAuxColorGates, auxColorParamAllowed } from './splitAuxColorGates'
import { initLedFixture, type LedFixture } from './ledFixtures'
import { colorByName } from './dmxColors'
import type { ChannelColorMap, FixtureChannel } from './dmxFixtures'
import { colorChannel, fixtureType, patched, rgbChannels } from 'test/helpers/dmxCoreFactories'

const wheel = (...colors: ChannelColorMap['colors']): ChannelColorMap => ({
  type: 'colorMap',
  colors,
})

function ctx(types: Record<string, ReturnType<typeof fixtureType>>, fixtures: ReturnType<typeof patched>[]) {
  return { universe: fixtures, fixtureTypesByID: types }
}

function led(patch: Partial<LedFixture> & { pixel_format?: 'auto' | 'rgb' | 'rgbw' }): LedFixture {
  const base = initLedFixture()
  const { pixel_format, ...rest } = patch
  return {
    ...base,
    ...rest,
    controller: { ...base.controller, pixel_format: pixel_format ?? base.controller.pixel_format },
  } as LedFixture
}

describe('getSplitAuxColorGates', () => {
  const none = { white: false, warmWhite: false, amber: false, uv: false }
  const empty = { ledFixtures: [] as LedFixture[] }

  it('opens only the gates backed by an addressed emitter', () => {
    const types = {
      mix: fixtureType(
        [
          ...rgbChannels(),
          colorChannel(colorByName('White')),
          colorChannel(colorByName('Amber')),
        ],
        { id: 'mix' }
      ),
    }
    const gates = getSplitAuxColorGates({ ...ctx(types, [patched('mix', 1)]), led: empty }, {}, new Set())
    expect(gates).toEqual({ white: true, warmWhite: false, amber: true, uv: false })
  })

  it('has every gate closed on an RGB-only rig', () => {
    const types = { rgb: fixtureType(rgbChannels(), { id: 'rgb' }) }
    expect(
      getSplitAuxColorGates({ ...ctx(types, [patched('rgb', 1)]), led: empty }, {}, new Set())
    ).toEqual(none)
  })

  it('reads kinds from colour wheel slots and split ranges', () => {
    const w = wheel(
      { max: 100, hue: 0.74, saturation: 1, kind: 'uv' },
      { max: 255, hue: 0, saturation: 0 }
    )
    const types = { w: fixtureType([w], { id: 'w' }) }
    const gates = getSplitAuxColorGates({ ...ctx(types, [patched('w', 1)]), led: empty }, {}, new Set())
    expect(gates.uv).toBe(true)
    expect(gates.white).toBe(true) // saturation 0 -> inferred white
    const split: FixtureChannel = {
      type: 'split',
      ranges: [
        { id: 'a', name: 'ww', min: 0, max: 255, channel: colorChannel(colorByName('Warm White')) as never },
      ],
    }
    const gates2 = getSplitAuxColorGates(
      { ...ctx({ s: fixtureType([split], { id: 's' }) }, [patched('s', 1)]), led: empty },
      {},
      new Set()
    )
    expect(gates2.warmWhite).toBe(true)
  })

  it('only counts fixtures targeted by the split', () => {
    const types = {
      rgb: fixtureType(rgbChannels(), { id: 'rgb' }),
      uv: fixtureType([colorChannel(colorByName('UV'))], { id: 'uv' }),
    }
    const fixtures = [patched('rgb', 1, { groups: ['A'] }), patched('uv', 10, { groups: ['B'] })]
    const gatesFor = (groups: Record<string, boolean>) =>
      getSplitAuxColorGates({ ...ctx(types, fixtures), led: empty }, groups, new Set())
    expect(gatesFor({ A: true }).uv).toBe(false)
    expect(gatesFor({ B: true }).uv).toBe(true)
    expect(gatesFor({ B: false }).uv).toBe(false)
  })

  it('RGBW and auto LED strips enable white; RGB strips do not', () => {
    const rig = (fmt: 'auto' | 'rgb' | 'rgbw', groups: string[] = ['LEDs']) =>
      getSplitAuxColorGates(
        { ...ctx({}, []), led: { ledFixtures: [led({ pixel_format: fmt, groups })] } },
        {},
        new Set()
      )
    expect(rig('rgbw').white).toBe(true)
    expect(rig('auto').white).toBe(true)
    expect(rig('rgb').white).toBe(false)
    const targeted = getSplitAuxColorGates(
      { ...ctx({}, []), led: { ledFixtures: [led({ pixel_format: 'rgbw', groups: ['LEDs'] })] } },
      { Front: true },
      new Set()
    )
    expect(targeted.white).toBe(false)
  })

  it('auxColorParamAllowed gates only the aux params', () => {
    const gates = { white: true, warmWhite: false, amber: false, uv: true }
    expect(auxColorParamAllowed('white', gates)).toBe(true)
    expect(auxColorParamAllowed('warmWhite', gates)).toBe(false)
    expect(auxColorParamAllowed('amber', gates)).toBe(false)
    expect(auxColorParamAllowed('uv', gates)).toBe(true)
    expect(auxColorParamAllowed('hue', gates)).toBe(true)
  })
})
