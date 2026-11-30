/**
 * Emitter layout / model geometry in dmxFixtures.ts. These are display and
 * mapping helpers rather than DMX output, so they are covered with invariant
 * sweeps: right count, finite values, normalized coordinates, no stacking.
 */
import { describe, expect, it } from 'vitest'
import {
  fixtureModelKinds,
  fixedEmitterCountForModelKind,
  defaultMoverBeamAngleForModelKind,
  fitUniformDiscEmittersToFace,
  fixtureModelKindName,
  fixtureModelSummaryLine,
  initFixtureEmitterDefinition,
  initFixtureModelConfig,
  initSubFixture,
  layoutEmittersParBoxGrid,
  layoutEmittersParBoxLine,
  layoutEmittersParHoneycomb,
  layoutEmittersParRing,
  minParBoxHeightM,
  minParBoxWidthM,
  minParCylinderDiameterM,
  normalizeFixtureModelConfig,
  normalizedParBoxGridEmitterPositions,
  normalizedParBoxLineEmitterPositions,
  normalizedParHoneycombEmitterPositions,
  normalizedParRingEmitterPositions,
  parRingEmitterDiameterM,
  resolvedEmittersForFixtureType,
  suggestedFixtureMotionWindowWidths,
  washBarLayoutModeName,
  washBarLayoutModes,
  computeEmitterCentroid,
  clampEmitterDiameterM,
  normalizeEmitterDiameterM,
  EMITTER_DIAMETER_MAX_M,
  EMITTER_DIAMETER_MIN_M,
  type FixtureEmitterDefinition,
  type FixtureType,
} from './dmxFixtures'
import {
  axisChannel,
  colorChannel,
  fixtureType,
  fxtrLevel,
  fxtrTrigger,
  masterChannel,
  rgbChannels,
  subFixture,
} from 'test/helpers/dmxCoreFactories'
import { colorByName } from './dmxColors'

const SIZES = Array.from({ length: 64 }, (_, i) => i + 1)

function emitters(n: number): FixtureEmitterDefinition[] {
  return Array.from({ length: n }, (_, i) => ({
    ...initFixtureEmitterDefinition([i % 3]),
    id: `e${i}`,
  }))
}

function expectNormalizedDistinct(points: { x: number; y: number }[], n: number) {
  expect(points).toHaveLength(n)
  for (const p of points) {
    expect(Number.isFinite(p.x) && Number.isFinite(p.y)).toBe(true)
    expect(p.x).toBeGreaterThanOrEqual(0)
    expect(p.x).toBeLessThanOrEqual(1)
    expect(p.y).toBeGreaterThanOrEqual(0)
    expect(p.y).toBeLessThanOrEqual(1)
  }
  const keys = new Set(points.map((p) => `${p.x.toFixed(5)},${p.y.toFixed(5)}`))
  expect(keys.size).toBe(n)
}

describe('normalized emitter positions', () => {
  it('ring layouts return n distinct in-face points and a positive disc diameter (1..64)', () => {
    for (const n of SIZES) {
      expectNormalizedDistinct(normalizedParRingEmitterPositions(n), n)
      const d = parRingEmitterDiameterM(n)
      expect(Number.isFinite(d)).toBe(true)
      expect(d).toBeGreaterThan(0)
    }
  })

  it('honeycomb layouts return n distinct in-face points (1..64)', () => {
    for (const n of SIZES) expectNormalizedDistinct(normalizedParHoneycombEmitterPositions(n), n)
  })

  it('line and grid layouts return n distinct in-face points (1..64)', () => {
    for (const n of SIZES) {
      expectNormalizedDistinct(normalizedParBoxLineEmitterPositions(n), n)
      expectNormalizedDistinct(normalizedParBoxLineEmitterPositions(n, 0.6, 0.08), n)
      expectNormalizedDistinct(normalizedParBoxGridEmitterPositions(n), n)
    }
  })

  it('every layout is empty for n <= 0', () => {
    expect(normalizedParHoneycombEmitterPositions(0)).toEqual([])
    expect(normalizedParBoxLineEmitterPositions(0)).toEqual([])
    expect(normalizedParBoxGridEmitterPositions(-3)).toEqual([])
    expect(normalizedParRingEmitterPositions(0).length).toBe(0)
  })

  it('single emitters sit in the centre', () => {
    expect(normalizedParHoneycombEmitterPositions(1)).toEqual([{ x: 0.5, y: 0.5 }])
    expect(normalizedParBoxLineEmitterPositions(1)).toEqual([{ x: 0.5, y: 0.5 }])
    expect(normalizedParBoxGridEmitterPositions(1)).toEqual([{ x: 0.5, y: 0.5 }])
  })

  it('a line is ordered left to right on one row', () => {
    const line = normalizedParBoxLineEmitterPositions(5)
    for (let i = 1; i < line.length; i++) expect(line[i].x).toBeGreaterThan(line[i - 1].x)
    expect(new Set(line.map((p) => p.y)).size).toBe(1)
  })
})

describe('layoutEmittersPar*', () => {
  const layouts = {
    ring: layoutEmittersParRing,
    honeycomb: layoutEmittersParHoneycomb,
    line: layoutEmittersParBoxLine,
    grid: layoutEmittersParBoxGrid,
  }

  for (const [name, layout] of Object.entries(layouts)) {
    it(`${name}: keeps ids and channel picks, and returns finite in-face emitters`, () => {
      for (const n of [1, 2, 3, 7, 12, 31, 64]) {
        const input = emitters(n)
        for (const face of [[undefined, undefined], [0.15, 0.15], [0.6, 0.08]] as const) {
          const out = layout(input, face[0], face[1])
          expect(out).toHaveLength(n)
          out.forEach((e, i) => {
            expect(e.id).toBe(input[i].id)
            expect(e.channelIndexes).toEqual(input[i].channelIndexes)
            for (const v of [e.x, e.y, e.z, e.size]) expect(Number.isFinite(v)).toBe(true)
            expect(e.x).toBeGreaterThanOrEqual(0)
            expect(e.x).toBeLessThanOrEqual(1)
            expect(e.y).toBeGreaterThanOrEqual(0)
            expect(e.y).toBeLessThanOrEqual(1)
            expect(e.size).toBeGreaterThanOrEqual(EMITTER_DIAMETER_MIN_M)
            expect(e.size).toBeLessThanOrEqual(EMITTER_DIAMETER_MAX_M)
          })
        }
      }
    })

    it(`${name}: returns an empty input unchanged and does not mutate its input`, () => {
      const empty: FixtureEmitterDefinition[] = []
      expect(layout(empty)).toBe(empty)
      const input = emitters(5)
      const snapshot = JSON.stringify(input)
      layout(input, 0.2, 0.2)
      expect(JSON.stringify(input)).toBe(snapshot)
    })
  }

  it('fitUniformDiscEmittersToFace gives every disc the same diameter', () => {
    const src = emitters(9)
    const pts = normalizedParBoxGridEmitterPositions(9)
    const out = fitUniformDiscEmittersToFace(src, pts, 0.3, 0.3)
    expect(new Set(out.map((e) => e.size)).size).toBe(1)
    expect(out[0].size).toBeGreaterThan(0)
    // mismatched inputs are returned untouched
    expect(fitUniformDiscEmittersToFace(src, pts.slice(1), 0.3, 0.3)).toBe(src)
  })
})

describe('face size minimums grow with the emitter count', () => {
  it('are monotonic non-decreasing in n and never below the default face', () => {
    for (const layout of ['line', 'grid'] as const) {
      let lastW = 0
      let lastH = 0
      for (const n of SIZES) {
        const w = minParBoxWidthM(n, layout)
        const h = minParBoxHeightM(n, layout)
        expect(w).toBeGreaterThanOrEqual(lastW)
        expect(h).toBeGreaterThanOrEqual(lastH)
        lastW = w
        lastH = h
      }
    }
    for (const n of SIZES) {
      expect(minParCylinderDiameterM(n, 'honeycomb')).toBeGreaterThanOrEqual(
        minParCylinderDiameterM(Math.max(1, n - 1), 'honeycomb')
      )
      const ring = minParCylinderDiameterM(n, 'ring')
      expect(Number.isFinite(ring)).toBe(true)
      expect(ring).toBeGreaterThanOrEqual(minParCylinderDiameterM(1, 'ring'))
    }
  })

  // 20 emitters "need" a 0.60 m ring face while 21 fit in the 0.15 m default (same at
  // n = 12, 38, 62): the ring-diameter estimate spikes when the outer shell is thin.
  it.fails('BUG-U1-12: the ring face minimum does not spike for particular emitter counts', () => {
    for (const n of SIZES.slice(0, -1)) {
      expect(minParCylinderDiameterM(n, 'ring')).toBeLessThanOrEqual(
        minParCylinderDiameterM(n + 1, 'ring') + 1e-9
      )
    }
  })
})

describe('emitter diameters and centroids', () => {
  it('clamp and normalize diameters into the legal range', () => {
    expect(clampEmitterDiameterM(0)).toBe(EMITTER_DIAMETER_MIN_M)
    expect(clampEmitterDiameterM(99)).toBe(EMITTER_DIAMETER_MAX_M)
    for (const v of [Number.NaN, 'x', undefined, null, -1]) {
      const d = normalizeEmitterDiameterM(v)
      expect(Number.isFinite(d)).toBe(true)
      expect(d).toBeGreaterThanOrEqual(EMITTER_DIAMETER_MIN_M)
      expect(d).toBeLessThanOrEqual(EMITTER_DIAMETER_MAX_M)
    }
  })

  it('centroid is the mean of the normalized positions, null without emitters', () => {
    expect(computeEmitterCentroid([])).toBeNull()
    const a = { ...initFixtureEmitterDefinition(), x: 0, y: 1, z: 0 }
    const b = { ...initFixtureEmitterDefinition(), x: 1, y: 0, z: 1 }
    expect(computeEmitterCentroid([a, b])).toEqual({ x: 0.5, y: 0.5, z: 0.5 })
    const outOfRange = { ...a, x: 9, y: -9 }
    expect(computeEmitterCentroid([outOfRange])).toEqual({ x: 1, y: 0, z: 0 })
  })
})

describe('fixture model resolution', () => {
  const types: Record<string, FixtureType> = {
    par: fixtureType([masterChannel(), ...rgbChannels()], { id: 'par', name: 'LED Par' }),
    bar: fixtureType([...rgbChannels(), ...rgbChannels(), ...rgbChannels()], {
      id: 'bar',
      name: 'Bar',
      subFixtures: [
        subFixture([0, 1, 2], { name: 'a' }),
        subFixture([3, 4, 5], { name: 'b' }),
        subFixture([6, 7, 8], { name: 'c' }),
      ],
    }),
    mover: fixtureType(
      [axisChannel('x', false), axisChannel('y', false), masterChannel(), colorChannel(colorByName('White'))],
      { id: 'mover', name: 'Spot' }
    ),
    fog: fixtureType([fxtrTrigger('Fog'), fxtrLevel('Vol')], { id: 'fog', name: 'Fog' }),
    uplight: fixtureType(rgbChannels(), { id: 'up', name: 'Slim Uplight' }),
  }

  it('every kind resolves to emitters that are finite, normalized and reference real channels', () => {
    for (const type of Object.values(types)) {
      for (const kind of fixtureModelKinds) {
        const withKind: FixtureType = { ...type, model: { ...initFixtureModelConfig(), kind } }
        const resolved = resolvedEmittersForFixtureType(withKind)
        expect(resolved.length).toBeGreaterThan(0)
        const ids = new Set<string>()
        for (const e of resolved) {
          for (const v of [e.x, e.y, e.z, e.size]) expect(Number.isFinite(v)).toBe(true)
          expect(ids.has(e.id)).toBe(false)
          ids.add(e.id)
          for (const idx of e.channelIndexes) {
            expect(idx).toBeGreaterThanOrEqual(0)
            expect(idx).toBeLessThan(type.channels.length)
          }
        }
      }
    }
  })

  // 0.149..0.6 m is both a legal diameter in metres and the legacy "scale" range
  // (0.149..4.001): a legal 0.2 m emitter is rescaled by 0.045 on normalisation.
  it.fails('BUG-U1-13: a legal diameter of 0.15..0.6 m is not mistaken for a legacy scale', () => {
    for (const d of [0.15, 0.2, 0.3, 0.45, 0.6]) {
      expect(normalizeEmitterDiameterM(d)).toBeCloseTo(d, 9)
    }
  })

  it.fails('BUG-U1-13: auto-fitted emitter sizes survive a second normalisation pass', () => {
    const par = types.par
    const once = normalizeFixtureModelConfig(undefined, par)
    const twice = normalizeFixtureModelConfig(once, par)
    expect(twice.customEmitters.map((e) => e.size)).toEqual(once.customEmitters.map((e) => e.size))
  })

  it('normalizeFixtureModelConfig keeps kind, emitter count and positions stable when run twice, and survives hostile input', () => {
    for (const type of Object.values(types)) {
      for (const config of [
        undefined,
        null,
        42,
        'x',
        {},
        { kind: 'nonsense', width: 'wide', emittersPerSubFixture: -3, bodyHeight: Number.NaN },
        { kind: 'parCan', emittersPerSubFixture: 9999, width: 9999, bodyDiameter: 0 },
        { kind: 'washBar', washBarLayoutMode: 'multiStrip', washBarRgbCount: 1e9 },
        { customEmitters: [null, 1, {}], useCustomEmitterLayout: true },
      ]) {
        const once = normalizeFixtureModelConfig(config, type)
        const twice = normalizeFixtureModelConfig(once, type)
        const shape = (m: typeof once) => ({
          ...m,
          customEmitters: m.customEmitters.map((e) => ({ ...e, size: 0 })),
        })
        expect(shape(twice)).toEqual(shape(once))
        expect(fixtureModelKinds).toContain(once.kind)
        for (const v of [once.width, once.bodyHeight, once.bodyDepth, once.bodyDiameter, once.moverBeamAngleDeg]) {
          expect(Number.isFinite(v)).toBe(true)
        }
        expect(once.emittersPerSubFixture).toBeGreaterThanOrEqual(1)
      }
    }
  })

  it('names kinds and layouts and summarises a fixture model', () => {
    for (const kind of fixtureModelKinds) {
      expect(fixtureModelKindName(kind).length).toBeGreaterThan(0)
    }
    for (const mode of washBarLayoutModes) {
      expect(washBarLayoutModeName(mode).length).toBeGreaterThan(0)
    }
    expect(fixtureModelSummaryLine(types.par).length).toBeGreaterThan(0)
    expect(fixtureModelSummaryLine(types.bar)).toMatch(/\d/)
  })

  it('fixed counts and beam angles per kind', () => {
    expect(fixedEmitterCountForModelKind('moverSpot')).toBe(1)
    expect(fixedEmitterCountForModelKind('moverWash')).toBe(7)
    expect(fixedEmitterCountForModelKind('parCan')).toBeNull()
    expect(defaultMoverBeamAngleForModelKind('moverWash')).toBeGreaterThan(
      defaultMoverBeamAngleForModelKind('moverSpot')
    )
    expect(defaultMoverBeamAngleForModelKind('atmosphericFxtr')).toBe(16)
  })

  it('suggests motion window widths that are finite, positive and within 0..1', () => {
    const win = { x: { pos: 0.5, width: 0 }, y: { pos: 0.5, width: 0 }, z: { pos: 0.5, width: 0 } }
    for (const type of Object.values(types)) {
      const out = suggestedFixtureMotionWindowWidths(win, type, resolvedEmittersForFixtureType(type))
      for (const v of Object.values(out)) {
        expect(Number.isFinite(v)).toBe(true)
        expect(v).toBeGreaterThanOrEqual(0)
        expect(v).toBeLessThanOrEqual(1)
      }
    }
    // an axis that already has a width is left alone
    const sized = { x: { pos: 0.5, width: 0.3 } }
    expect(suggestedFixtureMotionWindowWidths(sized, types.bar, resolvedEmittersForFixtureType(types.bar)).x).toBeUndefined()
  })

  it('initSubFixture is an empty cell', () => {
    expect(initSubFixture()).toMatchObject({ channels: [], groups: [] })
  })
})
