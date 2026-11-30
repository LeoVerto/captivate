import { describe, expect, it } from 'vitest'
import { getDmxValue, getDefaultDmxValue } from './dmxUtil'
import type { ChannelColorMap, FixtureChannel } from './dmxFixtures'
import { colorByName } from './dmxColors'
import type { Params } from './params'
import { mulberry32 } from 'test/helpers/determinism'
import {
  axisChannel,
  colorChannel,
  customChannel,
  flat,
  fxtrLevel,
  fxtrTrigger,
  masterChannel,
  rgbChannels,
  strobeChannel,
  timeState,
} from 'test/helpers/dmxCoreFactories'

const TS = timeState()

function dmx(
  ch: FixtureChannel,
  params: Params,
  opts: {
    master?: number
    fixture?: ReturnType<typeof flat>
    randomizer?: number
    ts?: ReturnType<typeof timeState>
    chase?: number
    frameRate?: number
  } = {}
) {
  return getDmxValue(
    ch,
    params,
    opts.fixture ?? flat([ch]),
    opts.master ?? 1,
    opts.randomizer ?? 1,
    opts.ts ?? TS,
    opts.frameRate,
    undefined,
    false,
    opts.chase ?? 1
  )
}

const RED = rgbChannels()[0]
const GREEN = rgbChannels()[1]
const BLUE = rgbChannels()[2]

describe('getDmxValue: master / dimmer channel', () => {
  it('is master * brightness across the channel range', () => {
    const m = masterChannel()
    expect(dmx(m, { brightness: 1 }, { master: 1 })).toBe(255)
    expect(dmx(m, { brightness: 0 }, { master: 1 })).toBe(0)
    expect(dmx(m, { brightness: 1 }, { master: 0 })).toBe(0)
    expect(dmx(m, { brightness: 0.5 }, { master: 0.5 })).toBeCloseTo(63.75, 9)
  })

  it('honours a restricted min/max range', () => {
    const m = masterChannel(10, 200)
    expect(dmx(m, { brightness: 0 })).toBe(10)
    expect(dmx(m, { brightness: 1 })).toBe(200)
    expect(dmx(m, { brightness: 0.5 })).toBeCloseTo(105, 9)
  })

  it('supports an inverted range (min > max)', () => {
    const m = masterChannel(255, 0)
    expect(dmx(m, { brightness: 0 })).toBe(255)
    expect(dmx(m, { brightness: 1 })).toBe(0)
  })

  it('on/off masters switch at a level of 0.5 (strictly above)', () => {
    const m = masterChannel(0, 255, true)
    expect(dmx(m, { brightness: 1 }, { master: 0.5 })).toBe(0)
    expect(dmx(m, { brightness: 1 }, { master: 0.51 })).toBe(255)
    expect(dmx(m, { brightness: 1 }, { master: 1 })).toBe(255)
    expect(dmx(m, { brightness: 0 }, { master: 1 })).toBe(0)
  })

  it('ignores the randomizer and chase unless a colour wheel routes brightness through master', () => {
    const m = masterChannel()
    const params = { brightness: 1, randomize: 1, chase: 1 }
    expect(dmx(m, params, { randomizer: 0, chase: 0 })).toBe(255)
  })

  it('applies the randomizer/chase on master when the fixture uses a colour wheel', () => {
    const wheel: ChannelColorMap = {
      type: 'colorMap',
      colors: [{ max: 255, hue: 0, saturation: 1, kind: 'color' }],
    }
    const m = masterChannel()
    const fixture = flat([m, wheel])
    expect(dmx(m, { brightness: 1, randomize: 1 }, { fixture, randomizer: 0 })).toBe(0)
    expect(dmx(m, { brightness: 1, randomize: 1 }, { fixture, randomizer: 1 })).toBe(255)
    expect(dmx(m, { brightness: 1, randomize: 0 }, { fixture, randomizer: 0 })).toBe(255)
    expect(dmx(m, { brightness: 1, chase: 1 }, { fixture, chase: 0 })).toBe(0)
  })
})

describe('getDmxValue: colour channels (RGB, white, amber, UV)', () => {
  it('drives a single primary at full for its own hue', () => {
    expect(dmx(RED, { hue: 0, saturation: 1, brightness: 1 })).toBeCloseTo(255, 6)
    expect(dmx(GREEN, { hue: 0.333, saturation: 1, brightness: 1 })).toBeCloseTo(255, 6)
    expect(dmx(BLUE, { hue: 0.666, saturation: 1, brightness: 1 })).toBeCloseTo(255, 6)
  })

  it('keeps the other primaries (almost) dark at a pure primary hue', () => {
    const p = { hue: 0, saturation: 1, brightness: 1 }
    expect(dmx(GREEN, p)).toBeLessThan(1)
    expect(dmx(BLUE, p)).toBeLessThan(1)
  })

  it('scales linearly with brightness and with master', () => {
    const p = { hue: 0, saturation: 1 }
    expect(dmx(RED, { ...p, brightness: 0.5 })).toBeCloseTo(127.5, 6)
    expect(dmx(RED, { ...p, brightness: 1 }, { master: 0.5 })).toBeCloseTo(127.5, 6)
    expect(dmx(RED, { ...p, brightness: 0.5 }, { master: 0.5 })).toBeCloseTo(63.75, 6)
  })

  it('is fully dark at master 0 or brightness 0', () => {
    expect(dmx(RED, { hue: 0, saturation: 1, brightness: 1 }, { master: 0 })).toBe(0)
    expect(dmx(RED, { hue: 0, saturation: 1, brightness: 0 })).toBe(0)
  })

  it('white channels follow brightness * (1 - saturation)', () => {
    const white = colorChannel(colorByName('White'))
    expect(dmx(white, { hue: 0.3, saturation: 0, brightness: 1 })).toBeCloseTo(255, 6)
    expect(dmx(white, { hue: 0.3, saturation: 1, brightness: 1 })).toBeCloseTo(0, 6)
    expect(dmx(white, { hue: 0.3, saturation: 0.5, brightness: 1 })).toBeCloseTo(127.5, 6)
  })

  it('dedicated white / warm white / amber / UV params override the HSV mix', () => {
    const cases = [
      ['White', 'white'],
      ['Warm White', 'warmWhite'],
      ['Amber', 'amber'],
      ['UV', 'uv'],
    ] as const
    for (const [name, param] of cases) {
      const ch = colorChannel(colorByName(name))
      const hsv = { hue: 0.3, saturation: 0, brightness: 1 }
      expect(dmx(ch, { ...hsv, [param]: 0.5 })).toBeCloseTo(127.5, 6)
      expect(dmx(ch, { ...hsv, [param]: 1 }, { master: 0.5 })).toBeCloseTo(127.5, 6)
      expect(dmx(ch, { ...hsv, [param]: 0 })).toBe(0)
    }
  })

  it('clamps dedicated aux params above 1 and treats NaN as dark', () => {
    const amber = colorChannel(colorByName('Amber'))
    expect(dmx(amber, { amber: 5 })).toBeCloseTo(255, 6)
    expect(dmx(amber, { amber: -1 })).toBe(0)
    expect(dmx(amber, { amber: Number.NaN })).toBe(0)
  })

  it('warm white, amber and UV derive from HSV when no dedicated param is set', () => {
    const ww = colorChannel(colorByName('Warm White'))
    const amber = colorChannel(colorByName('Amber'))
    const uv = colorChannel(colorByName('UV'))
    expect(dmx(ww, { hue: 0.11, saturation: 0, brightness: 1 })).toBeGreaterThan(200)
    expect(dmx(amber, { hue: 0.11, saturation: 1, brightness: 1 })).toBeCloseTo(255, 6)
    expect(dmx(amber, { hue: 0.6, saturation: 1, brightness: 1 })).toBe(0)
    expect(dmx(uv, { hue: 0.74, saturation: 1, brightness: 1 })).toBeCloseTo(255, 6)
    expect(dmx(uv, { hue: 0.2, saturation: 1, brightness: 1 })).toBe(0)
  })

  it('uses the randomizer and chase level for colour channels', () => {
    const p = { hue: 0, saturation: 1, brightness: 1, randomize: 1 }
    expect(dmx(RED, p, { randomizer: 0 })).toBe(0)
    expect(dmx(RED, p, { randomizer: 0.5 })).toBeCloseTo(127.5, 6)
    expect(dmx(RED, { ...p, randomize: 0 }, { randomizer: 0 })).toBeCloseTo(255, 6)
    expect(dmx(RED, { ...p, randomize: 0, chase: 1 }, { chase: 0 })).toBe(0)
  })

  it('colour channels ignore the randomizer when brightness routes through a colour wheel master', () => {
    const wheel: ChannelColorMap = {
      type: 'colorMap',
      colors: [{ max: 255, hue: 0, saturation: 1, kind: 'color' }],
    }
    const fixture = flat([RED, wheel])
    const p = { hue: 0, saturation: 1, brightness: 1, randomize: 1 }
    expect(dmx(RED, p, { fixture, randomizer: 0, master: 0.25 })).toBeCloseTo(255, 6)
  })

  it('gates RGB by the spatial window: far-away moving window blacks the fixture out', () => {
    const fixture = flat([RED], {
      window: { x: { pos: 0.1, width: 0 }, y: { pos: 0.5, width: 0 } },
    })
    const p = { hue: 0, saturation: 1, brightness: 1, x: 0.9, width: 0.1 }
    expect(dmx(RED, p, { fixture })).toBe(0)
    expect(dmx(RED, { ...p, x: 0.1 }, { fixture })).toBeCloseTo(255, 6)
  })

  it('feathers the window edge instead of hard-cutting', () => {
    const fixture = flat([RED], {
      window: { x: { pos: 0.5, width: 0 }, y: { pos: 0.5, width: 0 } },
    })
    const base = { hue: 0, saturation: 1, brightness: 1, x: 0.65, width: 0.1 }
    const hard = dmx(RED, base, { fixture })
    const soft = dmx(RED, { ...base, positionFeather: 1 }, { fixture })
    expect(hard).toBe(0)
    expect(soft).toBeGreaterThan(0)
    expect(soft).toBeLessThan(255)
  })
})

describe('getDmxValue: strobe', () => {
  const SOLID = 0
  const STROBE = 200
  const strobe = strobeChannel(SOLID, STROBE)

  it('outputs the solid value when strobe is off', () => {
    expect(dmx(strobe, { strobe: 0 })).toBe(SOLID)
    expect(dmx(strobe, { strobe: 0.0005 })).toBe(SOLID)
  })

  it('outputs the solid value when every strobe mask is disabled', () => {
    expect(
      dmx(strobe, {
        strobe: 1,
        strobeRgb: 0,
        strobeWhite: 0,
        strobeWarmWhite: 0,
        strobeAmber: 0,
        strobeUv: 0,
      })
    ).toBe(SOLID)
  })

  it('alternates between strobe and solid at 50% duty, following the beat clock', () => {
    // strobe=1 -> 24 pulses per beat; 50% duty.
    const at = (beats: number) => dmx(strobe, { strobe: 1 }, { ts: timeState({ beats }) })
    const period = 1 / 24
    expect(at(0.1 * period)).toBe(STROBE)
    expect(at(0.4 * period)).toBe(STROBE)
    expect(at(0.6 * period)).toBe(SOLID)
    expect(at(0.9 * period)).toBe(SOLID)
    expect(at(1.1 * period)).toBe(STROBE)
  })

  it('synthetic colour strobe gates a masked colour channel on whole output frames', () => {
    // 60 bpm: beats == seconds. At 30 fps and strobe=0.5 the half-cycle is 2 frames.
    const p = { hue: 0, saturation: 1, brightness: 1, strobe: 0.5 }
    const frame = (n: number) =>
      dmx(RED, p, { ts: timeState({ bpm: 60, beats: (n + 0.5) / 30 }), frameRate: 30 })
    const seq = [0, 1, 2, 3, 4, 5, 6, 7].map(frame)
    expect(seq.map((v) => v > 0)).toEqual([true, true, false, false, true, true, false, false])
  })

  it('does not gate a colour channel whose strobe mask is off', () => {
    const p = { hue: 0, saturation: 1, brightness: 1, strobe: 1, strobeRgb: 0 }
    for (let n = 0; n < 8; n++) {
      expect(dmx(RED, p, { ts: timeState({ bpm: 60, beats: (n + 0.5) / 30 }) })).toBeCloseTo(255, 6)
    }
  })

  it('never divides by zero for a degenerate tempo or frame rate', () => {
    const p = { hue: 0, saturation: 1, brightness: 1, strobe: 1 }
    for (const bpm of [0, -5, Number.NaN]) {
      const v = dmx(RED, p, { ts: timeState({ bpm, beats: 3.3 }), frameRate: 0 })
      expect(Number.isNaN(v)).toBe(false)
    }
  })
})

describe('getDmxValue: colour wheel (colorMap)', () => {
  const wheel: ChannelColorMap = {
    type: 'colorMap',
    colors: [
      { max: 20, hue: 0, saturation: 0, kind: 'white' },
      { max: 40, hue: 0, saturation: 1, kind: 'color' },
      { max: 60, hue: 0.333, saturation: 1, kind: 'color' },
      { max: 255, hue: 0.666, saturation: 1, kind: 'color' },
    ],
  }
  // Mid-slot DMX: 0..20 -> 10, 21..40 -> 31, 41..60 -> 51, 61..255 -> 158.
  const MID = [10, 31, 51, 158]

  it('selects slots by the colorWheel param at the middle of each DMX band', () => {
    expect(dmx(wheel, { colorWheel: 0 })).toBe(MID[0])
    expect(dmx(wheel, { colorWheel: 1 / 3 })).toBe(MID[1])
    expect(dmx(wheel, { colorWheel: 2 / 3 })).toBe(MID[2])
    expect(dmx(wheel, { colorWheel: 1 })).toBe(MID[3])
  })

  it('clamps an out-of-range colorWheel param to the first/last slot', () => {
    expect(dmx(wheel, { colorWheel: -4 })).toBe(MID[0])
    expect(dmx(wheel, { colorWheel: 9 })).toBe(MID[3])
  })

  it('falls back to hue/saturation matching when colorWheel is missing or NaN', () => {
    expect(dmx(wheel, { hue: 0.333, saturation: 1 })).toBe(MID[2])
    expect(dmx(wheel, { hue: 0.67, saturation: 1 })).toBe(MID[3])
    expect(dmx(wheel, { hue: 0.9, saturation: 0 })).toBe(MID[0])
    expect(dmx(wheel, { colorWheel: Number.NaN, hue: 0.333, saturation: 1 })).toBe(MID[2])
  })

  it('picks a white slot for a desaturated colour and a chromatic slot otherwise', () => {
    expect(dmx(wheel, { hue: 0, saturation: 0.01 })).toBe(MID[0])
    expect(dmx(wheel, { hue: 0, saturation: 0.9 })).toBe(MID[1])
  })

  it('outputs 0 for an empty wheel', () => {
    expect(dmx({ type: 'colorMap', colors: [] }, { colorWheel: 0.5 })).toBe(0)
  })

  it('imports degree-style (0..360) hues and percent saturations as normalized values', () => {
    const degrees: ChannelColorMap = {
      type: 'colorMap',
      colors: [
        { max: 100, hue: 0, saturation: 100 },
        { max: 200, hue: 120, saturation: 100 },
        { max: 255, hue: 300, saturation: 100 },
      ],
    }
    // Slot bands: 0..100 -> 50, 101..200 -> 151, 201..255 -> 228.
    expect(dmx(degrees, { hue: 0, saturation: 1 })).toBe(50)
    expect(dmx(degrees, { hue: 120 / 360, saturation: 1 })).toBe(151)
    expect(dmx(degrees, { hue: 300 / 360, saturation: 1 })).toBe(228)
  })

  it('imports 0..255-style hues as normalized values', () => {
    const bytes: ChannelColorMap = {
      type: 'colorMap',
      colors: [
        { max: 100, hue: 0, saturation: 1 },
        { max: 200, hue: 85, saturation: 1 },
        { max: 255, hue: 170, saturation: 1 },
      ],
    }
    expect(dmx(bytes, { hue: 85 / 255, saturation: 1 })).toBe(151)
    expect(dmx(bytes, { hue: 170 / 255, saturation: 1 })).toBe(228)
  })

  it('treats non-finite slot maxima as unusable and never returns NaN', () => {
    const odd: ChannelColorMap = {
      type: 'colorMap',
      colors: [
        { max: Number.NaN, hue: 0, saturation: 1 },
        { max: 100, hue: 0.2, saturation: 1 },
      ],
    }
    const v = dmx(odd, { colorWheel: 0 })
    expect(Number.isFinite(v)).toBe(true)
  })
})

describe('getDmxValue: gobo / prism / focus', () => {
  it('goboMap picks the slot midpoint by the gobo param, defaulting to defaultIndex', () => {
    const gobo: FixtureChannel = {
      type: 'goboMap',
      defaultIndex: 1,
      gobos: [
        { name: 'Open', max: 9 },
        { name: 'A', max: 19 },
        { name: 'B', max: 255 },
      ],
    }
    expect(dmx(gobo, { gobo: 0 })).toBe(5)
    expect(dmx(gobo, { gobo: 0.5 })).toBe(15)
    expect(dmx(gobo, { gobo: 1 })).toBe(Math.round((20 + 255) / 2))
    expect(dmx(gobo, {})).toBe(15)
    expect(dmx(gobo, { gobo: Number.NaN })).toBe(15)
    expect(dmx({ type: 'goboMap', defaultIndex: 0, gobos: [] }, { gobo: 1 })).toBe(0)
  })

  it('prismMap behaves like goboMap using the prism param', () => {
    const prism: FixtureChannel = {
      type: 'prismMap',
      defaultIndex: 0,
      prisms: [
        { name: 'Open', max: 127 },
        { name: '3-facet', max: 255 },
      ],
    }
    expect(dmx(prism, { prism: 0 })).toBe(64)
    expect(dmx(prism, { prism: 1 })).toBe(192)
    expect(dmx(prism, {})).toBe(64)
  })

  it('focus maps the param across min..max and falls back to its default', () => {
    const focus: FixtureChannel = { type: 'focus', min: 20, max: 220, default: 77 }
    expect(dmx(focus, { focus: 0 })).toBe(20)
    expect(dmx(focus, { focus: 1 })).toBe(220)
    expect(dmx(focus, { focus: 0.5 })).toBe(120)
    expect(dmx(focus, {})).toBe(77)
    expect(dmx(focus, { focus: Number.NaN })).toBe(77)
    expect(dmx(focus, { focus: 7 })).toBe(220)
    expect(dmx(focus, { focus: -7 })).toBe(20)
  })
})

describe('getDmxValue: custom, fxtrLevel, fxtrTrigger', () => {
  it('custom channels read their own named param across min..max', () => {
    const c = customChannel('Speed', { default: 30, min: 10, max: 110 })
    expect(dmx(c, {})).toBe(30)
    expect(dmx(c, { Speed: 0 })).toBe(10)
    expect(dmx(c, { Speed: 1 })).toBe(110)
    expect(dmx(c, { Speed: 0.5 })).toBe(60)
    expect(dmx(c, { speed: 1 })).toBe(30) // names are case sensitive
  })

  it('fxtrLevel reads its named param, else the default', () => {
    const l = fxtrLevel('Volume', { default: 5, min: 0, max: 200 })
    expect(dmx(l, {})).toBe(5)
    expect(dmx(l, { Volume: 0.5 })).toBe(100)
  })

  it('fxtrTrigger is always off at the DMX layer (the atmospherics manager owns it)', () => {
    const t = fxtrTrigger('Fog', 3, 250)
    expect(dmx(t, {})).toBe(3)
    expect(dmx(t, { Fog: 1, atmosFxtrOnOff: 1 }, { master: 1 })).toBe(3)
  })
})

describe('getDmxValue: split channels', () => {
  const split: FixtureChannel = {
    type: 'split',
    ranges: [
      {
        id: 'a',
        name: 'Dimmer',
        min: 0,
        max: 127,
        channel: { type: 'master', min: 0, max: 127, isOnOff: false },
      },
      {
        id: 'b',
        name: 'Strobe',
        min: 128,
        max: 255,
        channel: { type: 'strobe', default_solid: 128, default_strobe: 255 },
      },
    ],
  }

  it('returns the most-active range value, clamped into that range', () => {
    // master * brightness = 1 -> dimmer range fully active at 127.
    expect(dmx(split, { brightness: 1 })).toBe(127)
    // dimmer at 0 and strobe idle (solid=128, activity 0): ties keep first range.
    expect(dmx(split, { brightness: 0 })).toBe(0)
  })

  it('returns the default of the first range for an empty split', () => {
    expect(dmx({ type: 'split', ranges: [] }, {})).toBe(0)
  })

  it('splits get a default from the most active nested default', () => {
    expect(getDefaultDmxValue(split)).toBeGreaterThanOrEqual(0)
    expect(getDefaultDmxValue(split)).toBeLessThanOrEqual(255)
    expect(getDefaultDmxValue({ type: 'split', ranges: [] })).toBe(0)
  })
})

describe('getDefaultDmxValue', () => {
  it('returns each channel type\'s resting value', () => {
    expect(getDefaultDmxValue(masterChannel(7, 200))).toBe(7)
    expect(getDefaultDmxValue(axisChannel('x', false, 0, 200))).toBe(100)
    expect(getDefaultDmxValue(fxtrTrigger('Fog', 4, 255))).toBe(4)
    expect(getDefaultDmxValue(fxtrLevel('Vol', { default: 9 }))).toBe(9)
    expect(getDefaultDmxValue(customChannel('x', { default: 42 }))).toBe(42)
    expect(getDefaultDmxValue({ type: 'focus', min: 0, max: 255, default: 33 })).toBe(33)
    expect(getDefaultDmxValue(RED)).toBe(0)
    expect(getDefaultDmxValue(strobeChannel(12, 250))).toBe(0)
    expect(getDefaultDmxValue({ type: 'colorMap', colors: [] })).toBe(0)
  })

  it('goboMap/prismMap defaults land on the default slot midpoint', () => {
    const gobo: FixtureChannel = {
      type: 'goboMap',
      defaultIndex: 1,
      gobos: [
        { name: 'a', max: 9 },
        { name: 'b', max: 19 },
      ],
    }
    expect(getDefaultDmxValue(gobo)).toBe(15)
    expect(
      getDefaultDmxValue({ type: 'prismMap', defaultIndex: 99, prisms: [{ name: 'a', max: 99 }] })
    ).toBe(50)
    expect(getDefaultDmxValue({ type: 'goboMap', defaultIndex: 0, gobos: [] })).toBe(0)
  })
})

describe('getDmxValue: output range invariants', () => {
  function randomChannel(rng: () => number): FixtureChannel {
    const pick = Math.floor(rng() * 8)
    const lo = Math.floor(rng() * 256)
    const hi = Math.floor(rng() * 256)
    switch (pick) {
      case 0:
        return masterChannel(lo, hi, rng() > 0.8)
      case 1:
        return colorChannel({ hue: rng(), saturation: rng(), kind: 'color' })
      case 2:
        return colorChannel(colorByName(['White', 'Warm White', 'Amber', 'UV'][Math.floor(rng() * 4)] as never))
      case 3:
        return customChannel('c', { default: lo, min: lo, max: hi })
      case 4:
        return fxtrLevel('c', { default: lo, min: lo, max: hi })
      case 5:
        return { type: 'focus', min: lo, max: hi, default: lo }
      case 6:
        return strobeChannel(lo, hi)
      default:
        return {
          type: 'colorMap',
          colors: [
            { max: lo, hue: rng(), saturation: rng() },
            { max: hi, hue: rng(), saturation: rng() },
          ],
        }
    }
  }

  it('stays finite and inside 0..255 for random in-range params and fixtures (seeded)', () => {
    const rng = mulberry32(1234)
    for (let i = 0; i < 3000; i++) {
      const ch = randomChannel(rng)
      const params: Params = {
        hue: rng(),
        saturation: rng(),
        brightness: rng(),
        white: rng() > 0.5 ? rng() : undefined,
        warmWhite: rng() > 0.5 ? rng() : undefined,
        amber: rng() > 0.5 ? rng() : undefined,
        uv: rng() > 0.5 ? rng() : undefined,
        strobe: rng(),
        c: rng(),
        focus: rng(),
        colorWheel: rng() > 0.5 ? rng() : undefined,
        randomize: rng(),
        chase: rng(),
        x: rng(),
        width: rng(),
        positionFeather: rng(),
      }
      const v = dmx(ch, params, {
        master: rng(),
        randomizer: rng(),
        chase: rng(),
        ts: timeState({ beats: rng() * 64, bpm: 60 + rng() * 120 }),
      })
      expect(Number.isFinite(v)).toBe(true)
      expect(v).toBeGreaterThanOrEqual(0)
      expect(v).toBeLessThanOrEqual(255 + 1e-9)
    }
  })

  // The wire layer clamps, but a channel with a restricted range (e.g. master 0..200)
  // must not be pushed beyond it by an out-of-range param, and values must not exceed 255.
  it.fails('BUG-U1-03: out-of-range brightness cannot push a master channel past its declared max', () => {
    expect(dmx(masterChannel(0, 200), { brightness: 2 })).toBeLessThanOrEqual(200)
  })

  it.fails('BUG-U1-03: out-of-range brightness cannot push a colour channel past 255', () => {
    expect(dmx(RED, { hue: 0, saturation: 1, brightness: 2 })).toBeLessThanOrEqual(255)
  })

  it.fails('BUG-U1-03: an out-of-range hue cannot push a colour channel past 255', () => {
    expect(dmx(RED, { hue: 2, saturation: 1, brightness: 1 })).toBeLessThanOrEqual(255)
  })

  it.fails('BUG-U1-03: an out-of-range custom param cannot push a custom channel past its max', () => {
    expect(dmx(customChannel('c', { min: 0, max: 100 }), { c: 3 })).toBeLessThanOrEqual(100)
  })

  it.fails('BUG-U1-04: a NaN brightness param yields a finite value (fail dark)', () => {
    const v = dmx(masterChannel(), { brightness: Number.NaN })
    expect(Number.isFinite(v)).toBe(true)
  })

  it.fails('BUG-U1-04: a NaN hue param yields a finite value on colour channels', () => {
    const v = dmx(RED, { hue: Number.NaN, saturation: 1, brightness: 1 })
    expect(Number.isFinite(v)).toBe(true)
  })
})
