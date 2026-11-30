import { describe, expect, it } from 'vitest'
import {
  MAX_LED_COUNT,
  getLedFixturePixelCount,
  getLedValues,
  initLedFixture,
  normalizeLedFixtureForRuntime,
  type LedFixture,
  type WLedGridFixture,
  type WLedStringFixture,
} from './ledFixtures'
import { mulberry32 } from 'test/helpers/determinism'

function stringFixture(patch: Partial<WLedStringFixture> = {}): WLedStringFixture {
  return {
    ...(initLedFixture() as WLedStringFixture),
    points: [
      { x: 0.1, y: 0.5 },
      { x: 0.9, y: 0.5 },
    ],
    led_count: 10,
    draw_mode: 'line',
    segment_modes: ['line'],
    ...patch,
  }
}

function gridFixture(patch: Partial<WLedGridFixture> = {}): WLedGridFixture {
  return {
    ...(initLedFixture() as WLedStringFixture),
    kind: 'grid',
    rows: 3,
    columns: 4,
    pixel_pitch: 0.05,
    anchor: { x: 0.2, y: 0.2 },
    serpentine: false,
    ...patch,
  } as unknown as WLedGridFixture
}

describe('getLedFixturePixelCount', () => {
  it('uses led_count for strings, clamped to 1..MAX_LED_COUNT', () => {
    expect(getLedFixturePixelCount(stringFixture({ led_count: 144 }))).toBe(144)
    expect(getLedFixturePixelCount(stringFixture({ led_count: 0 }))).toBe(1)
    expect(getLedFixturePixelCount(stringFixture({ led_count: 1e9 }))).toBe(MAX_LED_COUNT)
    expect(getLedFixturePixelCount(stringFixture({ led_count: Number.NaN }))).toBe(100)
  })

  it('uses rows x columns for grids (each 1..100), capped at MAX_LED_COUNT', () => {
    expect(getLedFixturePixelCount(gridFixture({ rows: 3, columns: 4 }))).toBe(12)
    expect(getLedFixturePixelCount(gridFixture({ rows: 0, columns: -5 }))).toBe(1)
    expect(getLedFixturePixelCount(gridFixture({ rows: 1000, columns: 1000 }))).toBe(
      Math.min(MAX_LED_COUNT, 100 * 100)
    )
  })
})

describe('getLedValues', () => {
  const params = { hue: 0, saturation: 1, brightness: 1 }

  it('returns one colour per LED', () => {
    expect(getLedValues(params, stringFixture({ led_count: 25 }), 1)).toHaveLength(25)
    expect(getLedValues(params, gridFixture(), 1)).toHaveLength(12)
  })

  it('renders HSV: hue 0, full saturation and brightness is pure red', () => {
    const [px] = getLedValues(params, stringFixture(), 1)
    expect(px.red).toBeCloseTo(1, 9)
    expect(px.green).toBeCloseTo(0, 9)
    expect(px.blue).toBeCloseTo(0, 9)
  })

  it('scales with master and brightness; master 0 is black', () => {
    const half = getLedValues(params, stringFixture(), 0.5)
    expect(half[0].red).toBeCloseTo(0.5, 9)
    const dark = getLedValues(params, stringFixture(), 0)
    for (const px of dark) {
      expect(px).toEqual({ red: 0, green: 0, blue: 0 })
    }
    const dim = getLedValues({ ...params, brightness: 0.25 }, stringFixture(), 1)
    expect(dim[0].red).toBeCloseTo(0.25, 9)
  })

  it('gates pixels by the moving window (only LEDs under the window light up)', () => {
    const fixture = stringFixture({ led_count: 11 })
    const lit = getLedValues({ ...params, x: 0.1, width: 0.05 }, fixture, 1)
    const litCount = lit.filter((p) => p.red > 0.5).length
    expect(litCount).toBeGreaterThan(0)
    expect(litCount).toBeLessThan(11)
    expect(lit[0].red).toBeGreaterThan(0.5)
    expect(lit[10].red).toBe(0)
  })

  it('applies the per-fixture randomizer and chase levels to every pixel', () => {
    const fixture = stringFixture()
    const rp = { ...params, randomize: 1, chase: 1 }
    const randomizer = {
      state: [{ level: 0.5, rising: true }],
      slotIndex: 0,
    }
    expect(getLedValues(rp, fixture, 1, false, randomizer)[0].red).toBeCloseTo(0.5, 9)
    const chased = {
      ...randomizer,
      chaseState: [{ level: 0.25, rising: true }],
      chaseSlotIndex: 0,
    }
    expect(getLedValues(rp, fixture, 1, false, chased)[0].red).toBeCloseTo(0.125, 9)
    // negative slot = unmapped: full level
    expect(
      getLedValues(rp, fixture, 1, false, { state: [], slotIndex: -1 })[0].red
    ).toBeCloseTo(1, 9)
  })

  it('stays inside 0..1 per channel for in-range inputs (seeded)', () => {
    const rng = mulberry32(21)
    const fixture = stringFixture({ led_count: 30 })
    for (let i = 0; i < 200; i++) {
      const colors = getLedValues(
        {
          hue: rng(),
          saturation: rng(),
          brightness: rng(),
          x: rng(),
          width: rng(),
          positionFeather: rng(),
        },
        fixture,
        rng()
      )
      for (const c of colors) {
        for (const v of [c.red, c.green, c.blue]) {
          expect(v).toBeGreaterThanOrEqual(-1e-12)
          expect(v).toBeLessThanOrEqual(1 + 1e-12)
        }
      }
    }
  })
})

describe('normalizeLedFixtureForRuntime', () => {
  it('assigns an id when missing and keeps an existing one', () => {
    const noId = normalizeLedFixtureForRuntime(stringFixture({ id: '  ' }))
    expect(noId.id.trim().length).toBeGreaterThan(0)
    expect(normalizeLedFixtureForRuntime(stringFixture({ id: 'keep' })).id).toBe('keep')
  })

  it('clamps string geometry and keeps coordinates inside 0..1', () => {
    const out = normalizeLedFixtureForRuntime(
      stringFixture({
        led_count: 99999,
        pixel_spacing: 99,
        points: [
          { x: -2, y: 5 },
          { x: Number.NaN, y: 0.2 },
        ],
      })
    ) as WLedStringFixture
    expect(out.led_count).toBe(MAX_LED_COUNT)
    expect(out.pixel_spacing).toBeLessThanOrEqual(0.25)
    for (const p of out.points) {
      expect(p.x).toBeGreaterThanOrEqual(0)
      expect(p.x).toBeLessThanOrEqual(1)
      expect(p.y).toBeGreaterThanOrEqual(0)
      expect(p.y).toBeLessThanOrEqual(1)
    }
    expect(out.points[1].x).toBe(0.5)
  })

  it('falls back to a single centred point when there are no points', () => {
    const out = normalizeLedFixtureForRuntime(stringFixture({ points: [] })) as WLedStringFixture
    expect(out.points).toEqual([{ x: 0.5, y: 0.5 }])
    expect(out.segment_modes).toEqual([])
  })

  it('normalises grid dimensions and anchors', () => {
    const out = normalizeLedFixtureForRuntime(
      gridFixture({ rows: 500, columns: 0, anchor: { x: 4, y: -4 } })
    ) as WLedGridFixture
    expect(out.rows).toBe(100)
    expect(out.columns).toBe(1)
    expect(out.anchor).toEqual({ x: 1, y: 0 })
    expect(out.anchor_xz).toEqual({ x: 1, y: 0 })
  })

  it('normalises controller routing (pixel format, output mode, start, count)', () => {
    const out = normalizeLedFixtureForRuntime(
      stringFixture({
        controller: {
          output_mode: 'bogus' as never,
          pixel_format: 'bgr' as never,
          segment_id: -5,
          pixel_start: -7,
          pixel_count: 0,
        },
      })
    )
    expect(out.controller).toEqual({
      output_mode: 'auto',
      pixel_format: 'auto',
      segment_id: 0,
      pixel_start: 0,
      pixel_count: 1,
    })
    const kept = normalizeLedFixtureForRuntime(
      stringFixture({
        controller: {
          output_mode: 'pwm4',
          pixel_format: 'rgbw',
          segment_id: null,
          pixel_start: 12,
          pixel_count: null,
        },
      })
    )
    expect(kept.controller).toEqual({
      output_mode: 'pwm4',
      pixel_format: 'rgbw',
      segment_id: null,
      pixel_start: 12,
      pixel_count: null,
    })
  })

  it('defaults groups to LEDs, folds the Pixels alias and removes duplicates', () => {
    expect(normalizeLedFixtureForRuntime(stringFixture({ groups: [] })).groups).toEqual(['LEDs'])
    expect(
      normalizeLedFixtureForRuntime(stringFixture({ groups: ['pixels', 'Front', 'Front', ' '] }))
        .groups
    ).toEqual(['LEDs', 'Front'])
  })

  it('trims the mDNS name', () => {
    expect(normalizeLedFixtureForRuntime(stringFixture({ mdns: '  wled-1.local ' })).mdns).toBe(
      'wled-1.local'
    )
  })

  it('is idempotent', () => {
    const once = normalizeLedFixtureForRuntime(stringFixture({ id: 'x' }))
    const twice = normalizeLedFixtureForRuntime(once as LedFixture)
    expect(twice).toEqual(once)
  })
})
