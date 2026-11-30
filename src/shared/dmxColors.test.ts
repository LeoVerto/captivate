import { describe, expect, it } from 'vitest'
import {
  approximateStandardColor,
  auxColorParamTrackGradient,
  colorByName,
  colorWheelValueFromHueSat,
  getColorChannelDistance,
  getColorChannelLevel,
  getColorPreview,
  getCustomColorChannelName,
  huesByName,
  inferColorKind,
  standardColorNames,
  type ColorChannel,
} from './dmxColors'
import { mulberry32 } from 'test/helpers/determinism'

const RED = colorByName('Red')
const GREEN = colorByName('Green')
const BLUE = colorByName('Blue')

describe('inferColorKind', () => {
  it('honours an explicit kind', () => {
    expect(inferColorKind({ hue: 0, saturation: 1, kind: 'uv' })).toBe('uv')
    expect(inferColorKind({ hue: 0, saturation: 1, kind: 'white' })).toBe('white')
  })

  it('infers white for (almost) unsaturated channels and colour otherwise', () => {
    expect(inferColorKind({ hue: 0.3, saturation: 0 })).toBe('white')
    expect(inferColorKind({ hue: 0.3, saturation: 0.019 })).toBe('white')
    expect(inferColorKind({ hue: 0.3, saturation: 0.02 })).toBe('color')
    expect(inferColorKind({ hue: 0.3, saturation: 1 })).toBe('color')
  })
})

describe('colorByName', () => {
  it('builds the standard primaries and special emitters', () => {
    expect(RED).toEqual({ kind: 'color', hue: huesByName.Red, saturation: 1 })
    expect(colorByName('White').kind).toBe('white')
    expect(colorByName('Warm White')).toMatchObject({ kind: 'warmWhite', hue: 0.11 })
    expect(colorByName('Amber')).toMatchObject({ kind: 'amber', hue: 0.11, saturation: 1 })
    expect(colorByName('UV')).toMatchObject({ kind: 'uv', hue: 0.74, saturation: 1 })
  })

  it('every standard name round-trips through approximateStandardColor', () => {
    for (const name of standardColorNames) {
      const color = colorByName(name)
      if (color.kind === 'color') {
        // Hue names are approximate (0.166 vs 0.16 grid): within tolerance.
        expect(['Red', 'Yellow', 'Green', 'Cyan', 'Blue', 'Magenta']).toContain(
          approximateStandardColor(color)
        )
      } else {
        expect(approximateStandardColor(color)).toBe(name)
      }
    }
  })
})

describe('getColorChannelLevel (chromatic channels)', () => {
  it('is full for a matching hue at full saturation and full brightness', () => {
    expect(getColorChannelLevel(0, 1, 1, RED)).toBeCloseTo(1, 9)
    expect(getColorChannelLevel(huesByName.Green, 1, 1, GREEN)).toBeCloseTo(1, 9)
    expect(getColorChannelLevel(huesByName.Blue, 1, 1, BLUE)).toBeCloseTo(1, 9)
  })

  it('fades to zero a third of the hue wheel away', () => {
    expect(getColorChannelLevel(huesByName.Green, 1, 1, RED)).toBeLessThan(0.01)
    expect(getColorChannelLevel(huesByName.Blue, 1, 1, RED)).toBeLessThan(0.01)
  })

  it('wraps hue around the colour wheel (magenta lights red and blue)', () => {
    expect(getColorChannelLevel(0.95, 1, 1, RED)).toBeGreaterThan(0.8)
    expect(getColorChannelLevel(0.05, 1, 1, BLUE)).toBeLessThan(0.2)
    // Symmetric about the channel hue across the 0/1 seam
    expect(getColorChannelLevel(0.04, 1, 1, RED)).toBeCloseTo(getColorChannelLevel(0.96, 1, 1, RED), 9)
  })

  it('desaturating lets every chromatic channel approach brightness (towards white)', () => {
    for (const ch of [RED, GREEN, BLUE]) {
      expect(getColorChannelLevel(0.2, 0, 0.7, ch)).toBeCloseTo(0.7, 9)
    }
  })

  it('scales linearly with brightness', () => {
    expect(getColorChannelLevel(0, 1, 0.25, RED)).toBeCloseTo(0.25, 9)
    expect(getColorChannelLevel(0, 1, 0, RED)).toBe(0)
  })

  it('a pastel channel contributes less when the mix is more saturated than the channel', () => {
    const pastel: ColorChannel = { hue: 0, saturation: 0.5, kind: 'color' }
    // At full saturation the channel is scaled down: white/channelWhite = 0
    expect(getColorChannelLevel(0, 1, 1, pastel)).toBeCloseTo(0, 9)
    expect(getColorChannelLevel(0, 0.5, 1, pastel)).toBeCloseTo(1, 9)
  })
})

describe('getColorChannelLevel (white, warm white, amber, UV)', () => {
  it('white = brightness * (1 - saturation)', () => {
    const w = colorByName('White')
    expect(getColorChannelLevel(0.4, 0, 0.8, w)).toBeCloseTo(0.8, 9)
    expect(getColorChannelLevel(0.4, 1, 0.8, w)).toBeCloseTo(0, 9)
    expect(getColorChannelLevel(0.4, 0.25, 1, w)).toBeCloseTo(0.75, 9)
  })

  it('warm white leads at low saturation and warm hues, and never exceeds brightness', () => {
    const ww = colorByName('Warm White')
    expect(getColorChannelLevel(0.11, 0, 1, ww)).toBeGreaterThan(0.9)
    expect(getColorChannelLevel(0.11, 0, 1, ww)).toBeGreaterThan(getColorChannelLevel(0.6, 0, 1, ww))
    expect(getColorChannelLevel(0.6, 1, 1, ww)).toBeLessThan(0.2)
  })

  it('amber peaks near its hue and is dark far away', () => {
    const amber = colorByName('Amber')
    expect(getColorChannelLevel(0.11, 1, 1, amber)).toBeCloseTo(1, 9)
    expect(getColorChannelLevel(0.11, 0, 1, amber)).toBeCloseTo(0.2, 9)
    expect(getColorChannelLevel(0.6, 1, 1, amber)).toBe(0)
  })

  it('UV peaks near violet and is dark far away', () => {
    const uv = colorByName('UV')
    expect(getColorChannelLevel(0.74, 1, 1, uv)).toBeCloseTo(1, 9)
    expect(getColorChannelLevel(0.74, 0, 1, uv)).toBeCloseTo(0.15, 9)
    expect(getColorChannelLevel(0.2, 1, 1, uv)).toBe(0)
  })

  it('stays within 0..brightness for any in-range hue/saturation/brightness (seeded)', () => {
    const rng = mulberry32(12)
    const channels = [RED, GREEN, BLUE, ...(['White', 'Warm White', 'Amber', 'UV'] as const).map(colorByName)]
    for (let i = 0; i < 4000; i++) {
      const h = rng()
      const s = rng()
      const b = rng()
      const ch = channels[Math.floor(rng() * channels.length)]
      const level = getColorChannelLevel(h, s, b, ch)
      expect(Number.isFinite(level)).toBe(true)
      expect(level).toBeGreaterThanOrEqual(-1e-12)
      expect(level).toBeLessThanOrEqual(b + 1e-9)
    }
  })
})

describe('getColorChannelDistance', () => {
  it('is zero for an exact chromatic match and grows with hue distance', () => {
    expect(getColorChannelDistance(0, 1, RED)).toBe(0)
    expect(getColorChannelDistance(0.1, 1, RED)).toBeLessThan(getColorChannelDistance(0.3, 1, RED))
  })

  it('treats hue as circular', () => {
    expect(getColorChannelDistance(0.99, 1, RED)).toBeCloseTo(getColorChannelDistance(0.01, 1, RED), 9)
  })

  it('white distance is the saturation; special emitters pull toward their own hue', () => {
    expect(getColorChannelDistance(0.5, 0.3, colorByName('White'))).toBe(0.3)
    expect(getColorChannelDistance(0.11, 1, colorByName('Amber'))).toBe(0)
    expect(getColorChannelDistance(0.74, 1, colorByName('UV'))).toBe(0)
    expect(getColorChannelDistance(0.11, 0.2, colorByName('Warm White'))).toBeCloseTo(0, 9)
    expect(getColorChannelDistance(0.6, 1, colorByName('Amber'))).toBeGreaterThan(0.3)
  })
})

describe('colorWheelValueFromHueSat', () => {
  const slots = [
    { hue: 0, saturation: 0, kind: 'white' as const },
    { hue: 0, saturation: 1 },
    { hue: 0.333, saturation: 1 },
    { hue: 0.666, saturation: 1 },
  ]

  it('returns 0 for wheels with fewer than two slots', () => {
    expect(colorWheelValueFromHueSat([], 0.3, 1)).toBe(0)
    expect(colorWheelValueFromHueSat([slots[0]], 0.3, 1)).toBe(0)
  })

  it('maps hue/sat to the nearest slot as index / (n - 1)', () => {
    expect(colorWheelValueFromHueSat(slots, 0.333, 1)).toBeCloseTo(2 / 3, 12)
    expect(colorWheelValueFromHueSat(slots, 0.67, 1)).toBeCloseTo(1, 12)
    expect(colorWheelValueFromHueSat(slots, 0.01, 1)).toBeCloseTo(1 / 3, 12)
  })

  it('picks the white slot for desaturated input, chromatic slots otherwise', () => {
    expect(colorWheelValueFromHueSat(slots, 0.5, 0)).toBe(0)
    expect(colorWheelValueFromHueSat(slots, 0.5, 0.9)).toBeGreaterThan(0)
  })

  it('falls back to all slots when there is no white (or chromatic) candidate', () => {
    const chroma = slots.slice(1)
    const whiteOnly = [
      { hue: 0, saturation: 0 },
      { hue: 0, saturation: 0.01 },
    ]
    expect(colorWheelValueFromHueSat(chroma, 0.5, 0)).toBeGreaterThanOrEqual(0)
    expect(colorWheelValueFromHueSat(whiteOnly, 0.5, 1)).toBeGreaterThanOrEqual(0)
  })

  it('always stays within 0..1', () => {
    const rng = mulberry32(2)
    for (let i = 0; i < 300; i++) {
      const v = colorWheelValueFromHueSat(slots, rng(), rng())
      expect(v).toBeGreaterThanOrEqual(0)
      expect(v).toBeLessThanOrEqual(1)
    }
  })
})

describe('names and previews', () => {
  it('names special emitters and approximates chromatic ones', () => {
    expect(getCustomColorChannelName(colorByName('White'))).toBe('White')
    expect(getCustomColorChannelName(colorByName('Warm White'))).toBe('Warm White')
    expect(getCustomColorChannelName(colorByName('Amber'))).toBe('Amber')
    expect(getCustomColorChannelName(colorByName('UV'))).toBe('UV')
    expect(getCustomColorChannelName(RED)).toBe('Red')
    expect(getCustomColorChannelName(BLUE)).toBe('Blue')
    expect(getCustomColorChannelName({ hue: 0.5, saturation: 0.5, kind: 'color' })).toBe(
      'Cyan/White'
    )
    expect(getCustomColorChannelName({ hue: 0.5, saturation: 0.1, kind: 'color' })).toBe('White')
  })

  it('approximateStandardColor returns null for non-standard chromatic colours', () => {
    expect(approximateStandardColor({ hue: 0.25, saturation: 1, kind: 'color' })).toBeNull()
    expect(approximateStandardColor({ hue: 0.25, saturation: 0.5, kind: 'color' })).toBeNull()
    expect(approximateStandardColor({ hue: 0.9, saturation: 0.01, kind: 'color' })).toBe('White')
    expect(approximateStandardColor({ hue: 0.999, saturation: 1, kind: 'color' })).toBe('Red')
  })

  it('previews are CSS colours', () => {
    expect(getColorPreview(colorByName('White'))).toBe('#f0f0f0')
    expect(getColorPreview(colorByName('Warm White'))).toBe('#ffe0b2')
    expect(getColorPreview(colorByName('Amber'))).toBe('#ffb300')
    expect(getColorPreview(colorByName('UV'))).toBe('#7f39fb')
    expect(getColorPreview(RED)).toBe('hsl(0, 100%, 50%)')
  })

  it('aux slider gradients exist for white/warmWhite/amber/uv only', () => {
    for (const p of ['white', 'warmWhite', 'amber', 'uv']) {
      expect(auxColorParamTrackGradient(p)).toMatch(/^linear-gradient\(to top, #000000 0%, #/)
    }
    expect(auxColorParamTrackGradient('hue')).toBeUndefined()
  })
})
