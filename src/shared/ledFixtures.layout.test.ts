import { describe, expect, it } from 'vitest'
import {
  getLedPointLayout,
  getLedPointLayout3D,
  getLedPointLayoutForView,
  getLedStringPlacementStats,
  getLedStringPreviewPathForView,
  initLedFixture,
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
    draw_mode: 'line',
    segment_modes: ['line'],
    pixel_spacing: 0.1,
    led_count: 5,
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

describe('LED point layout (pixel -> stage mapping)', () => {
  it('places string pixels at the configured spacing along a straight path', () => {
    const pts = getLedPointLayout(stringFixture())
    expect(pts.map((p) => Number(p.x.toFixed(6)))).toEqual([0.1, 0.2, 0.3, 0.4, 0.5])
    expect(pts.every((p) => Math.abs(p.y - 0.5) < 1e-9)).toBe(true)
  })

  it('piles pixels that run past the end of the path onto its last point', () => {
    const pts = getLedPointLayout(stringFixture({ led_count: 20 }))
    expect(pts).toHaveLength(20)
    expect(pts[19]).toEqual({ x: 0.9, y: 0.5 })
    expect(pts[9].x).toBeCloseTo(0.9, 9)
  })

  it('stacks every pixel on a single-point or zero-length path', () => {
    const single = getLedPointLayout(stringFixture({ points: [{ x: 0.3, y: 0.4 }], led_count: 4 }))
    expect(single).toEqual(Array(4).fill({ x: 0.3, y: 0.4 }))
    const zero = getLedPointLayout(
      stringFixture({
        points: [
          { x: 0.3, y: 0.4 },
          { x: 0.3, y: 0.4 },
        ],
        led_count: 3,
      })
    )
    expect(zero).toEqual(Array(3).fill({ x: 0.3, y: 0.4 }))
  })

  it('keeps every string pixel inside the stage for each draw mode (seeded paths)', () => {
    const rng = mulberry32(40)
    for (const mode of ['freeform', 'line', 'polyline', 'curve'] as const) {
      for (let round = 0; round < 10; round++) {
        const points = Array.from({ length: 2 + Math.floor(rng() * 5) }, () => ({
          x: rng(),
          y: rng(),
        }))
        const fixture = stringFixture({
          points,
          draw_mode: mode,
          segment_modes: points.slice(1).map(() => mode),
          curve_handles: points.map(() => ({ in: rng() * 0.2, out: rng() * 0.2 })),
          pixel_spacing: 0.005 + rng() * 0.05,
          led_count: 1 + Math.floor(rng() * 200),
        })
        const pts = getLedPointLayout(fixture)
        expect(pts).toHaveLength(fixture.led_count)
        for (const p of pts) {
          expect(Number.isFinite(p.x) && Number.isFinite(p.y)).toBe(true)
          expect(p.x).toBeGreaterThanOrEqual(-1e-9)
          expect(p.x).toBeLessThanOrEqual(1 + 1e-9)
          expect(p.y).toBeGreaterThanOrEqual(-1e-9)
          expect(p.y).toBeLessThanOrEqual(1 + 1e-9)
        }
        expect(getLedStringPreviewPathForView(fixture, 'xy').length).toBeGreaterThanOrEqual(2)
      }
    }
  })

  it('lays grids out row by row downward from the anchor, optionally serpentine', () => {
    const base = { rows: 2, columns: 3, pixel_pitch: 0.1, anchor: { x: 0.2, y: 0.8 } }
    const plain = getLedPointLayout(gridFixture(base))
    expect(plain.map((p) => [Number(p.x.toFixed(6)), Number(p.y.toFixed(6))])).toEqual([
      [0.2, 0.8],
      [0.3, 0.8],
      [0.4, 0.8],
      [0.2, 0.7],
      [0.3, 0.7],
      [0.4, 0.7],
    ])
    const snake = getLedPointLayout(gridFixture({ ...base, serpentine: true }))
    expect(snake.map((p) => Number(p.x.toFixed(6)))).toEqual([0.2, 0.3, 0.4, 0.4, 0.3, 0.2])
  })

  it('the X/Z view uses its own path; 3D layout merges both in XY index order', () => {
    const fixture = stringFixture({
      points: [
        { x: 0.1, y: 0.2 },
        { x: 0.9, y: 0.2 },
      ],
      points_xz: [
        { x: 0.1, y: 0.7 },
        { x: 0.9, y: 0.7 },
      ],
      led_count: 3,
    })
    expect(getLedPointLayoutForView(fixture, 'xz')[0].y).toBeCloseTo(0.7, 9)
    const p3 = getLedPointLayout3D(fixture)
    expect(p3).toHaveLength(3)
    expect(p3[1].x).toBeCloseTo(0.2, 9)
    expect(p3[1].y).toBeCloseTo(0.2, 9)
    expect(p3[1].z).toBeCloseTo(0.7, 9)
    expect(getLedPointLayout3D(gridFixture())).toHaveLength(12)
  })

  it('without an X/Z path the X/Z view reuses the XY x positions at mid depth', () => {
    const xz = getLedPointLayoutForView(stringFixture({ points_xz: undefined }), 'xz')
    expect(xz.every((p) => p.y === 0.5)).toBe(true)
  })

  it('reports how much of the string fits on the drawn path', () => {
    const fits = getLedStringPlacementStats(stringFixture({ led_count: 5 }))
    expect(fits.pathLength).toBeCloseTo(0.8, 9)
    expect(fits).toMatchObject({ isComplete: true, ledsRemaining: 0, ledsPlaced: 5 })
    const short = getLedStringPlacementStats(stringFixture({ led_count: 20 }))
    expect(short.isComplete).toBe(false)
    expect(short.ledsPlaced).toBe(9)
    expect(short.ledsRemaining).toBe(11)
    expect(short.lengthRemaining).toBeCloseTo(1.9 - 0.8, 9)
    const single = getLedStringPlacementStats(
      stringFixture({ points: [{ x: 0.5, y: 0.5 }], led_count: 3 })
    )
    expect(single).toMatchObject({ pathLength: 0, ledsPlaced: 1, ledsRemaining: 2, isComplete: false })
    expect(getLedStringPlacementStats(stringFixture({ led_count: 1 })).isComplete).toBe(true)
  })
})
