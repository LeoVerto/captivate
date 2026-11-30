/**
 * Import -> DMX sanity checks: import a real fixture file, patch it at a DMX
 * address and ask the DMX mapper (`getDmxValue`, owned by dmxUtil) what lands on
 * which channel. Only calls dmxUtil, never changes it.
 */
import { describe, expect, it } from 'vitest'
import { parseOflFixtureDefinition } from './oflFixtureImport'
import { parseQlcFixtureDefinition } from './qlcFixtureImport'
import { flatten_fixture, getDmxValue } from './dmxUtil'
import { initParams, type Params } from './params'
import { initTimeState } from './TimeState'
import type { Fixture, FixtureType } from './dmxFixtures'
import {
  modeByName,
  readOflCorpus,
  readQlcCorpus,
} from 'test/fixtures/fixtureImportCorpus'

const ADDRESS = 17

/** DMX value per absolute channel number for one patched fixture. */
function dmxFor(
  fixtureType: FixtureType,
  paramOverrides: Params = {},
  master = 1,
  address = ADDRESS
): Map<number, number> {
  const fixture: Fixture = {
    ch: address,
    universe: 0,
    type: fixtureType.id,
    window: {
      x: { pos: 0.5, width: 0 },
      y: { pos: 0.5, width: 0 },
      z: { pos: 1, width: 0 },
    },
    groups: [],
  }
  const params: Params = {
    ...initParams(),
    // No depth gating: the test places fixtures on the XY pad only.
    z: undefined,
    depth: undefined,
    brightness: 1,
    ...paramOverrides,
  }
  const out = new Map<number, number>()
  for (const row of flatten_fixture(fixture, fixtureType, address)) {
    for (const [channelNumber, channel] of row.channels) {
      const value = getDmxValue(channel, params, row, master, 1, initTimeState())
      const previous = out.get(channelNumber) ?? 0
      out.set(channelNumber, channel.type === 'axis' ? value : Math.max(previous, value))
    }
  }
  return out
}

const at = (map: Map<number, number>, index: number) => map.get(ADDRESS + index)

function sixteenBit(map: Map<number, number>, coarseIndex: number): number {
  return (at(map, coarseIndex) ?? NaN) * 256 + (at(map, coarseIndex + 1) ?? NaN)
}

describe('imported moving head -> DMX: pan/tilt coarse and fine land on the right channels', () => {
  const sources: Array<[string, () => FixtureType]> = [
    [
      'synthetic OFL mover (16bit mode)',
      () => modeByName(parseOflFixtureDefinition(readOflCorpus('synthetic-mover-16bit.json')), '16bit'),
    ],
    [
      'Chauvet Intimidator Spot 110 (OFL, 12-channel)',
      () => modeByName(parseOflFixtureDefinition(readOflCorpus('chauvet-dj-intimidator-spot-110.json')), '12-channel'),
    ],
    [
      'synthetic QLC+ preset mover (16bit mode)',
      () => modeByName(parseQlcFixtureDefinition(readQlcCorpus('synthetic-preset-mover.qxf')), '16bit'),
    ],
  ]

  // Mode order (all three): Pan, Pan fine, Tilt, Tilt fine, Pan/Tilt speed, ...
  describe.each(sources)('%s', (_label, load) => {
    const fixtureType = load()

    it('writes the 16-bit pan position to channels address+0 (coarse) and address+1 (fine)', () => {
      for (const [pan, expected16] of [
        [0, 0],
        [0.25, 16384],
        [0.5, 32768],
        [1, 65535],
      ] as const) {
        const dmx = dmxFor(fixtureType, { xAxis: pan })
        expect(Math.abs(sixteenBit(dmx, 0) - expected16), `pan ${pan}`).toBeLessThanOrEqual(1)
        expect(at(dmx, 0)).toBeGreaterThanOrEqual(0)
        expect(at(dmx, 0)).toBeLessThanOrEqual(255)
        expect(at(dmx, 1)).toBeGreaterThanOrEqual(0)
        expect(at(dmx, 1)).toBeLessThanOrEqual(255)
      }
    })

    it('writes the 16-bit tilt position to channels address+2 (coarse) and address+3 (fine)', () => {
      for (const [tilt, expected16] of [
        [0, 0],
        [0.5, 32768],
        [1, 65535],
      ] as const) {
        const dmx = dmxFor(fixtureType, { yAxis: tilt })
        expect(Math.abs(sixteenBit(dmx, 2) - expected16), `tilt ${tilt}`).toBeLessThanOrEqual(1)
      }
    })

    it('keeps pan and tilt independent of each other', () => {
      const dmx = dmxFor(fixtureType, { xAxis: 1, yAxis: 0 })
      expect(sixteenBit(dmx, 0)).toBe(65535)
      expect(sixteenBit(dmx, 2)).toBe(0)
    })

    it('never emits NaN or out-of-range values on any channel', () => {
      for (const params of [{}, { xAxis: 0, yAxis: 1 }, { hue: 1, saturation: 0 }, { strobe: 1 }]) {
        const dmx = dmxFor(fixtureType, params)
        expect(dmx.size).toBe(fixtureType.channels.length)
        for (const [, value] of dmx) {
          expect(Number.isFinite(value)).toBe(true)
          expect(value).toBeGreaterThanOrEqual(0)
          expect(value).toBeLessThanOrEqual(255)
        }
      }
    })

    it('uses address+index for every channel, so the footprint is exactly the imported channel count', () => {
      const dmx = dmxFor(fixtureType)
      const numbers = [...dmx.keys()].sort((a, b) => a - b)
      expect(numbers[0]).toBe(ADDRESS)
      expect(numbers[numbers.length - 1]).toBe(ADDRESS + fixtureType.channels.length - 1)
    })
  })

  it('leaves the pan/tilt speed channel alone while the position moves', () => {
    const fixtureType = modeByName(
      parseQlcFixtureDefinition(readQlcCorpus('synthetic-preset-mover.qxf')),
      '16bit'
    )
    const dmx = dmxFor(fixtureType, { xAxis: 1, yAxis: 1 })
    expect(at(dmx, 4)).toBe(0)
  })

  it.fails('BUG-W1: an OFL Pan/Tilt Speed channel does not receive the pan position', () => {
    const fixtureType = modeByName(
      parseOflFixtureDefinition(readOflCorpus('synthetic-mover-16bit.json')),
      '16bit'
    )
    const dmx = dmxFor(fixtureType, { xAxis: 1, yAxis: 1 })
    expect(at(dmx, 4)).toBe(0)
  })

  it.fails('BUG-W1: the OFL Intimidator 12-channel mode sends a single pan value (no stray second pan channel)', () => {
    const fixtureType = modeByName(
      parseOflFixtureDefinition(readOflCorpus('chauvet-dj-intimidator-spot-110.json')),
      '12-channel'
    )
    const dmx = dmxFor(fixtureType, { xAxis: 1, yAxis: 0 })
    expect(at(dmx, 4)).toBe(0)
  })
})

describe('imported RGB par -> DMX: each emitter channel carries its own colour', () => {
  const RED = { hue: 0, saturation: 1, brightness: 1 }

  it('QLC+ (Preset) Eurolite PAR64 RGB: a red look drives red only, dimmer full', () => {
    const [par] = parseQlcFixtureDefinition(readQlcCorpus('eurolite-led-par64-rgb.qxf'))
    const dmx = dmxFor(par, RED)
    expect(at(dmx, 0)).toBe(255)
    expect(at(dmx, 1)).toBeLessThan(1)
    expect(at(dmx, 2)).toBeLessThan(1)
    expect(at(dmx, 3)).toBe(255)
  })

  it('QLC+ (Preset) Generic RGBW: the white parameter drives the white emitter', () => {
    const modes = parseQlcFixtureDefinition(readQlcCorpus('generic-rgbw.qxf'))
    const dmx = dmxFor(modeByName(modes, 'RGBW'), { white: 1 })
    expect(at(dmx, 3)).toBe(255)
  })

  it('master level scales the QLC+ RGB emitters', () => {
    const [par] = parseQlcFixtureDefinition(readQlcCorpus('eurolite-led-par64-rgb.qxf'))
    const dmx = dmxFor(par, RED, 0.5)
    expect(at(dmx, 0)).toBeGreaterThan(100)
    expect(at(dmx, 0)).toBeLessThan(160)
  })

  it('master 0 blacks out every emitter and the dimmer', () => {
    const [par] = parseQlcFixtureDefinition(readQlcCorpus('eurolite-led-par64-rgb.qxf'))
    const dmx = dmxFor(par, RED, 0)
    expect([at(dmx, 0), at(dmx, 1), at(dmx, 2), at(dmx, 3)]).toEqual([0, 0, 0, 0])
  })

  it.fails('BUG-W1: OFL Club Par 12/6 RGBWAUV (11ch): a red look drives red only, not green and blue', () => {
    const modes = parseOflFixtureDefinition(readOflCorpus('showtec-club-par-12-6-rgbwauv.json'))
    const dmx = dmxFor(modeByName(modes, '11-channel'), RED)
    // Dimmer and red full; green and blue dark (hue maths leaves a fraction of a DMX step).
    expect(at(dmx, 0)).toBe(255)
    expect(at(dmx, 1)).toBe(255)
    expect(at(dmx, 2)).toBeLessThan(1)
    expect(at(dmx, 3)).toBeLessThan(1)
  })

  it.fails('BUG-W1: OFL 6-channel mode (no dimmer): a blue look keeps red dark and drives blue', () => {
    const modes = parseOflFixtureDefinition(readOflCorpus('showtec-club-par-12-6-rgbwauv.json'))
    const dmx = dmxFor(modeByName(modes, '6-channel'), { hue: 0.667, saturation: 1, brightness: 1 })
    expect(at(dmx, 0)).toBeLessThan(1)
    expect(at(dmx, 2)).toBeGreaterThan(254)
  })
})

describe('imported colour wheel -> DMX: a colour request lands inside that colour\'s DMX band', () => {
  const mover = modeByName(
    parseQlcFixtureDefinition(readQlcCorpus('synthetic-preset-mover.qxf')),
    '16bit'
  )
  const WHEEL = 8
  // Bands from synthetic-preset-mover.qxf
  const bands = {
    red: [20, 39],
    blue: [80, 99],
    green: [100, 119],
  } as const

  it('selects the Red band for a red request', () => {
    const v = at(dmxFor(mover, { hue: 0, saturation: 1 }), WHEEL)!
    expect(v).toBeGreaterThanOrEqual(bands.red[0])
    expect(v).toBeLessThanOrEqual(bands.red[1])
  })

  it('selects the Green band for a green request', () => {
    const v = at(dmxFor(mover, { hue: 0.333, saturation: 1 }), WHEEL)!
    expect(v).toBeGreaterThanOrEqual(bands.green[0])
    expect(v).toBeLessThanOrEqual(bands.green[1])
  })

  it('selects an Open (0-19) or White (120-139) slot for an unsaturated request', () => {
    const v = at(dmxFor(mover, { hue: 0, saturation: 0 }), WHEEL)!
    const open = v >= 0 && v <= 19
    const white = v >= 120 && v <= 139
    expect(open || white).toBe(true)
  })

  it.fails('BUG-W2: selects the Blue band (80-99), not the Orange band (40-79) that the importer dropped', () => {
    const v = at(dmxFor(mover, { hue: 0.667, saturation: 1 }), WHEEL)!
    expect(v).toBeGreaterThanOrEqual(bands.blue[0])
    expect(v).toBeLessThanOrEqual(bands.blue[1])
  })

  it('keeps the gobo wheel selection inside the chosen slot band', () => {
    const dmx = dmxFor(mover, { gobo: 1 })
    expect(at(dmx, 9)).toBeGreaterThanOrEqual(96)
    expect(at(dmx, 9)).toBeLessThanOrEqual(127)
    const first = dmxFor(mover, { gobo: 0 })
    expect(at(first, 9)).toBeLessThanOrEqual(31)
  })
})
