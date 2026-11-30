/**
 * Shared mover-math checks (ported from the former scripts/mover-math-selftest.ts),
 * extended with ordering, bounds, pad-target and phase invariants from
 * docs/dmx-movers.md. Joint motion / IK live in moverKinematics.test.ts.
 */
import { beforeEach, describe, expect, it } from 'vitest'
import { mulberry32 } from 'test/helpers/determinism'
import {
  clampMoverBoundCorner,
  estimateSpotFromBounds,
  interpolateBounds,
  moverBoundsLookCalibrated,
} from './moverBoundsMath'
import {
  initMoverBounds,
  initMoverCalibration,
  type MoverBounds,
  type MoverCalibration,
} from './dmxFixtures'
import {
  applySequentialJointPhaseDmx,
  mapPanDmxToYawDeg,
  mapTiltDmxToPitchDeg,
  resetMoverJointMotionState,
  stepMoverJointMotion,
} from './moverKinematics'
import {
  baseMoverGroupName,
  orderMoverFixtures,
  type MoverOrderEntry,
} from './moverOrdering'
import {
  MOVER_MODE_FOLLOW_SPOT,
  MOVER_MODE_MIRROR,
  MOVER_MODE_TANDEM,
  MOVER_TANDEM_MAX_SPREAD,
  mirrorAroundCenter,
  parseMoverModeFromParams,
  resolveMoverPadTargetsForGroup,
  resolveMoverPadTargetsFromParams,
} from './moverPadTargets'
import { MOVER_PHASE_MAX_DEG } from './params'

// Array.prototype.at is es2022; tsconfig.json (npm run typecheck) targets es2021.
const lastOf = <T,>(xs: readonly T[]): T | undefined => xs[xs.length - 1]

describe('orderMoverFixtures', () => {
  it('orders row-major (top row first, then left to right)', () => {
    const ordered = orderMoverFixtures([
      { key: 'a', x: 0.2, y: 0.9 },
      { key: 'b', x: 0.8, y: 0.9 },
      { key: 'c', x: 0.5, y: 0.1 },
    ])
    expect(ordered.map((e) => e.key)).toEqual(['a', 'b', 'c'])
  })

  it('ranks by sequenceOverride when present', () => {
    const ordered = orderMoverFixtures([
      { key: 'a', x: 0.2, y: 0.9, sequenceOverride: 2 },
      { key: 'b', x: 0.8, y: 0.9, sequenceOverride: 0 },
      { key: 'c', x: 0.5, y: 0.1, sequenceOverride: 1 },
    ])
    expect(ordered.map((e) => e.key)).toEqual(['b', 'c', 'a'])
  })

  it('handles empty and single-entry lists', () => {
    expect(orderMoverFixtures([])).toEqual([])
    expect(orderMoverFixtures([{ key: 'solo', x: 0.3, y: 0.3 }])).toEqual([
      { key: 'solo', x: 0.3, y: 0.3, sequenceIndex: 0 },
    ])
  })

  it('assigns contiguous sequence indexes 0..n-1', () => {
    const ordered = orderMoverFixtures([
      { key: 'a', x: 0.9, y: 0.1 },
      { key: 'b', x: 0.1, y: 0.1 },
      { key: 'c', x: 0.5, y: 0.5 },
      { key: 'd', x: 0.5, y: 0.9 },
    ])
    expect(ordered.map((e) => e.sequenceIndex)).toEqual([0, 1, 2, 3])
    expect(ordered.map((e) => e.key)).toEqual(['d', 'c', 'b', 'a'])
  })

  it('clusters nearly level fixtures into one row (left-to-right) regardless of tiny y jitter', () => {
    const ordered = orderMoverFixtures([
      { key: 'right', x: 0.9, y: 0.502 },
      { key: 'left', x: 0.1, y: 0.498 },
      { key: 'mid', x: 0.5, y: 0.5 },
    ])
    expect(ordered.map((e) => e.key)).toEqual(['left', 'mid', 'right'])
  })

  it('does not merge clearly separate rows', () => {
    const ordered = orderMoverFixtures([
      { key: 'back-right', x: 0.9, y: 0.9 },
      { key: 'front-left', x: 0.1, y: 0.1 },
      { key: 'back-left', x: 0.1, y: 0.9 },
      { key: 'front-right', x: 0.9, y: 0.1 },
    ])
    expect(ordered.map((e) => e.key)).toEqual(['back-left', 'back-right', 'front-left', 'front-right'])
  })

  it('breaks exact ties with sortOrder, then input order stays stable', () => {
    const ordered = orderMoverFixtures([
      { key: 'second', x: 0.5, y: 0.5, sortOrder: 1 },
      { key: 'first', x: 0.5, y: 0.5, sortOrder: 0 },
    ])
    expect(ordered.map((e) => e.key)).toEqual(['first', 'second'])
  })

  it('clamps out-of-range placements instead of failing', () => {
    const ordered = orderMoverFixtures([
      { key: 'b', x: 7, y: 0.5 },
      { key: 'a', x: -3, y: 0.5 },
    ])
    expect(ordered.map((e) => e.key)).toEqual(['a', 'b'])
  })

  describe('moverSequenceByFixtureId overrides (as wired by dmxEngine)', () => {
    // dmxEngine maps `dmx.moverSequenceByFixtureId[fixtureKey]` to sequenceOverride,
    // dropping non-finite values.
    function withOverrides(
      fixtures: Array<{ id: string; x: number; y: number }>,
      sequenceById: Record<string, number>
    ): MoverOrderEntry[] {
      return fixtures.map((fixture, index) => {
        const raw = sequenceById[fixture.id]
        return {
          key: fixture.id,
          x: fixture.x,
          y: fixture.y,
          sortOrder: index,
          sequenceOverride: raw !== undefined && Number.isFinite(raw) ? Number(raw) : undefined,
        }
      })
    }
    const rig = [
      { id: 'L', x: 0.1, y: 0.5 },
      { id: 'M', x: 0.5, y: 0.5 },
      { id: 'R', x: 0.9, y: 0.5 },
    ]

    it('reverses a chain with explicit ranks', () => {
      const ordered = orderMoverFixtures(withOverrides(rig, { L: 2, M: 1, R: 0 }))
      expect(ordered.map((e) => e.key)).toEqual(['R', 'M', 'L'])
    })

    it('un-overridden fixtures follow the overridden ones, in layout order', () => {
      const ordered = orderMoverFixtures(withOverrides(rig, { R: 0 }))
      expect(ordered.map((e) => e.key)).toEqual(['R', 'L', 'M'])
      expect(ordered.map((e) => e.sequenceIndex)).toEqual([0, 1, 2])
    })

    it('equal override ranks fall back to layout order', () => {
      const ordered = orderMoverFixtures(withOverrides(rig, { L: 5, M: 5, R: 5 }))
      expect(ordered.map((e) => e.key)).toEqual(['L', 'M', 'R'])
    })

    it('non-finite overrides are ignored (treated as absent)', () => {
      const ordered = orderMoverFixtures(withOverrides(rig, { L: NaN, M: Infinity, R: 3 }))
      expect(ordered.map((e) => e.key)).toEqual(['R', 'L', 'M'])
    })

    it('negative and fractional ranks still sort numerically', () => {
      const ordered = orderMoverFixtures(withOverrides(rig, { L: 0.5, M: -2, R: 0.25 }))
      expect(ordered.map((e) => e.key)).toEqual(['M', 'R', 'L'])
    })

    it('the sequence index follows the override, so phase staggers in that order', () => {
      const ordered = orderMoverFixtures(withOverrides(rig, { L: 2, M: 1, R: 0 }))
      expect(Object.fromEntries(ordered.map((e) => [e.key, e.sequenceIndex]))).toEqual({ R: 0, M: 1, L: 2 })
    })
  })

  it('is a permutation of its input and independent of input order (property)', () => {
    const rng = mulberry32(12)
    for (let run = 0; run < 100; run++) {
      const n = 1 + Math.floor(rng() * 9)
      const entries: MoverOrderEntry[] = Array.from({ length: n }, (_, index) => ({
        key: `f${index}`,
        x: Math.round(rng() * 20) / 20 + index * 1e-4,
        y: Math.round(rng() * 6) / 6 + index * 1e-5,
      }))
      const ordered = orderMoverFixtures(entries)
      expect(ordered.map((e) => e.key).sort()).toEqual(entries.map((e) => e.key).sort())
      expect(ordered.map((e) => e.sequenceIndex)).toEqual(Array.from({ length: n }, (_, i) => i))
      const shuffled = [...entries].sort(() => rng() - 0.5)
      expect(orderMoverFixtures(shuffled).map((e) => e.key)).toEqual(ordered.map((e) => e.key))
    }
  })

  it('does not mutate its input', () => {
    const entries: MoverOrderEntry[] = [
      { key: 'b', x: 0.9, y: 0.5 },
      { key: 'a', x: 0.1, y: 0.5 },
    ]
    const copy = JSON.parse(JSON.stringify(entries))
    orderMoverFixtures(entries)
    expect(entries).toEqual(copy)
  })

  it('baseMoverGroupName strips the mount suffix only', () => {
    expect(baseMoverGroupName('Heads (Upright)')).toBe('Heads')
    expect(baseMoverGroupName('  Heads (hung) ')).toBe('Heads')
    expect(baseMoverGroupName('Heads (Left)')).toBe('Heads (Left)')
    expect(baseMoverGroupName('Heads')).toBe('Heads')
  })
})

describe('mover bounds', () => {
  function calibratedBounds(): MoverBounds {
    const bounds = initMoverBounds()
    bounds.topLeft = { pan: 10, tilt: 200 }
    bounds.topRight = { pan: 200, tilt: 200 }
    bounds.bottomLeft = { pan: 10, tilt: 40 }
    bounds.bottomRight = { pan: 200, tilt: 40 }
    return bounds
  }

  it('treats default bounds as uncalibrated and distinct corners as calibrated', () => {
    expect(moverBoundsLookCalibrated(initMoverBounds())).toBe(false)
    expect(moverBoundsLookCalibrated(calibratedBounds())).toBe(true)
  })

  it('treats missing bounds as uncalibrated and ignores sub-half-step wiggle', () => {
    expect(moverBoundsLookCalibrated(undefined)).toBe(false)
    const wiggle = initMoverBounds()
    wiggle.topLeft.pan += 0.4
    expect(moverBoundsLookCalibrated(wiggle)).toBe(false)
    wiggle.topLeft.pan += 0.2
    expect(moverBoundsLookCalibrated(wiggle)).toBe(true)
  })

  it('round-trips interpolate -> estimate at the centre', () => {
    const bounds = calibratedBounds()
    const mid = interpolateBounds(bounds, 0.5, 0.5)
    expect(Math.abs(mid.pan - 105)).toBeLessThanOrEqual(1.5)
    expect(Math.abs(mid.tilt - 120)).toBeLessThanOrEqual(1.5)

    const spot = estimateSpotFromBounds(bounds, mid.pan, mid.tilt)
    expect(spot.x).toBeCloseTo(0.5, 1)
    expect(spot.y).toBeCloseTo(0.5, 1)
  })

  it('x=0 / x=1 hit the left / right corner columns exactly', () => {
    const bounds = calibratedBounds()
    expect(interpolateBounds(bounds, 0, 0).pan).toBe(10)
    expect(interpolateBounds(bounds, 1, 0).pan).toBe(200)
    expect(interpolateBounds(bounds, 0, 1).pan).toBe(10)
    expect(interpolateBounds(bounds, 1, 1).pan).toBe(200)
  })

  it('is bilinear: a corner-skewed quad interpolates linearly along each edge', () => {
    const bounds: MoverBounds = {
      topLeft: { pan: 0, tilt: 250 },
      topRight: { pan: 100, tilt: 250 },
      bottomLeft: { pan: 20, tilt: 50 },
      bottomRight: { pan: 220, tilt: 50 },
    }
    const top = interpolateBounds(bounds, 0.25, 0)
    expect(top.pan).toBeCloseTo(25, 9)
    const bottom = interpolateBounds(bounds, 0.25, 1)
    expect(bottom.pan).toBeCloseTo(70, 9)
    const mid = interpolateBounds(bounds, 0.25, 0.5)
    expect(mid.pan).toBeCloseTo((25 + 70) / 2, 9)
  })

  it('clamps pad coordinates outside 0..1 and survives non-finite input', () => {
    const bounds = calibratedBounds()
    expect(interpolateBounds(bounds, -5, 0)).toEqual(interpolateBounds(bounds, 0, 0))
    expect(interpolateBounds(bounds, 9, 0)).toEqual(interpolateBounds(bounds, 1, 0))
    expect(interpolateBounds(bounds, NaN, NaN)).toEqual(interpolateBounds(bounds, 0, 0))
  })

  it('repairs garbage corner values to DMX range', () => {
    const bounds = calibratedBounds()
    bounds.topLeft = { pan: NaN, tilt: 9999 }
    bounds.bottomRight = { pan: -50, tilt: 300 }
    for (const [x, y] of [[0, 0], [1, 1], [0.5, 0.5]]) {
      const out = interpolateBounds(bounds, x, y)
      expect(Number.isFinite(out.pan)).toBe(true)
      expect(Number.isFinite(out.tilt)).toBe(true)
      expect(out.pan).toBeGreaterThanOrEqual(0)
      expect(out.pan).toBeLessThanOrEqual(255)
      expect(out.tilt).toBeGreaterThanOrEqual(0)
      expect(out.tilt).toBeLessThanOrEqual(255)
    }
  })

  it('interpolated pan/tilt always stay inside the DMX range (property)', () => {
    const rng = mulberry32(5)
    for (let i = 0; i < 300; i++) {
      const corner = () => ({ pan: rng() * 300 - 20, tilt: rng() * 300 - 20 })
      const bounds: MoverBounds = {
        topLeft: corner(), topRight: corner(), bottomLeft: corner(), bottomRight: corner(),
      }
      const out = interpolateBounds(bounds, rng() * 1.4 - 0.2, rng() * 1.4 - 0.2)
      expect(out.pan).toBeGreaterThanOrEqual(0)
      expect(out.pan).toBeLessThanOrEqual(255)
      expect(out.tilt).toBeGreaterThanOrEqual(0)
      expect(out.tilt).toBeLessThanOrEqual(255)
    }
  })

  it('estimateSpotFromBounds inverts interpolateBounds across the pad (property)', () => {
    const bounds = calibratedBounds()
    const rng = mulberry32(8)
    for (let i = 0; i < 40; i++) {
      const x = rng()
      const y = rng()
      const aim = interpolateBounds(bounds, x, y)
      const spot = estimateSpotFromBounds(bounds, aim.pan, aim.tilt)
      expect(spot.x).toBeCloseTo(x, 1)
      expect(spot.y).toBeCloseTo(y, 1)
      expect(spot.confidence).toBeGreaterThan(0.98)
      expect(spot.confidence).toBeLessThanOrEqual(1)
    }
  })

  it('estimate confidence drops for aims outside the calibrated quad and stays in [0, 1]', () => {
    const bounds = calibratedBounds()
    const inside = estimateSpotFromBounds(bounds, 100, 120)
    const outside = estimateSpotFromBounds(bounds, 250, 5)
    expect(outside.confidence).toBeLessThan(inside.confidence)
    expect(outside.confidence).toBeGreaterThanOrEqual(0)
    expect(outside.x).toBeGreaterThanOrEqual(0)
    expect(outside.x).toBeLessThanOrEqual(1)
  })

  it('clampMoverBoundCorner rounds and clamps into DMX range', () => {
    expect(clampMoverBoundCorner({ pan: 300, tilt: -5 })).toEqual({ pan: 255, tilt: 0 })
    expect(clampMoverBoundCorner({ pan: 10.6, tilt: 99.4 })).toEqual({ pan: 11, tilt: 99 })
    expect(clampMoverBoundCorner({ pan: NaN, tilt: NaN })).toEqual({ pan: 0, tilt: 0 })
  })

  it.fails('BUG-U4-17: pad y=1 (top / upstage) maps to the top corners, y=0 to the bottom', () => {
    // Everywhere else a higher pad y is "up": raw mapping sends y=1 to tilt max,
    // orderMoverFixtures calls high y "upstage/top", floorUvToWorld puts v=1 at the
    // back wall, and initMoverBounds() puts tilt 255 on the *top* corners. But
    // interpolateBounds treats y=0 as the top row (screen coordinates), so a
    // calibrated Follow-Spot pad at y=1 aims at the bottom corners.
    const bounds = calibratedBounds()
    expect(interpolateBounds(bounds, 0.5, 1).tilt).toBeCloseTo(200, 6)
    expect(interpolateBounds(bounds, 0.5, 0).tilt).toBeCloseTo(40, 6)
  })

  it.fails('BUG-U4-17: estimateSpotFromBounds reports an aim at the top corners as pad y=1, bottom as y=0', () => {
    // Guards against a wrong fix that flips estimateSpotFromBounds as well as
    // interpolateBounds: it calls interpolateBounds, so only the latter may flip.
    const bounds = calibratedBounds()
    expect(estimateSpotFromBounds(bounds, 10, 200).y).toBeCloseTo(1, 1)
    expect(estimateSpotFromBounds(bounds, 200, 40).y).toBeCloseTo(0, 1)
    expect(estimateSpotFromBounds(bounds, 200, 200).x).toBeCloseTo(1, 1)
  })

  it('estimateSpotFromBounds is the exact inverse of interpolateBounds in y (any y-flip must be applied to interpolateBounds only)', () => {
    const bounds = calibratedBounds()
    for (const y of [0.05, 0.2, 0.8, 0.95]) {
      const aim = interpolateBounds(bounds, 0.3, y)
      expect(estimateSpotFromBounds(bounds, aim.pan, aim.tilt).y).toBeCloseTo(y, 1)
    }
  })

  it.fails('BUG-U4-17: default (uncalibrated) bounds agree with the raw pad mapping on tilt direction', () => {
    // Raw map: pad y=1 -> tilt 255. The init corners say top = tilt 255, so y=1 must give 255.
    const bounds = initMoverBounds()
    expect(interpolateBounds(bounds, 0.5, 1).tilt).toBe(255)
    expect(interpolateBounds(bounds, 0.5, 0).tilt).toBe(0)
  })
})

describe('moverPadTargets', () => {
  const trio: MoverOrderEntry[] = [
    { key: 'L', x: 0.1, y: 0.5 },
    { key: 'M', x: 0.5, y: 0.5 },
    { key: 'R', x: 0.9, y: 0.5 },
  ]
  const baseOptions = {
    baseX: 0.5,
    baseY: 0.3,
    moverMode: MOVER_MODE_FOLLOW_SPOT,
    spread: 0,
    mirrorLeftRight: false,
    mirrorTopBottom: false,
    kinematicsEnabled: true,
  }
  const byKey = (targets: ReturnType<typeof resolveMoverPadTargetsForGroup>) =>
    Object.fromEntries(targets.map((t) => [t.key, t]))

  it('mode constants', () => {
    expect([MOVER_MODE_FOLLOW_SPOT, MOVER_MODE_TANDEM, MOVER_MODE_MIRROR]).toEqual([0, 1, 2])
    expect(MOVER_TANDEM_MAX_SPREAD).toBe(0.65)
    expect(mirrorAroundCenter(0.2, 0.5)).toBeCloseTo(0.8, 12)
  })

  it('returns nothing for an empty group', () => {
    expect(resolveMoverPadTargetsForGroup([], baseOptions)).toEqual([])
  })

  it('Follow Spot: every fixture shares the pad position', () => {
    const targets = resolveMoverPadTargetsForGroup(trio, baseOptions)
    for (const target of targets) {
      expect(target.x).toBe(0.5)
      expect(target.y).toBe(0.3)
      expect(target.mirrored).toBe(false)
    }
    expect(targets.map((t) => t.sequenceIndex)).toEqual([0, 1, 2])
  })

  it('Tandem: pan fans out by layout * spread around the pad, tilt is untouched', () => {
    const targets = byKey(
      resolveMoverPadTargetsForGroup(trio, { ...baseOptions, moverMode: MOVER_MODE_TANDEM, spread: 0.4 })
    )
    expect(targets.L.x).toBeCloseTo(0.3, 12)
    expect(targets.M.x).toBeCloseTo(0.5, 12)
    expect(targets.R.x).toBeCloseTo(0.7, 12)
    for (const key of ['L', 'M', 'R']) expect(targets[key].y).toBe(0.3)
  })

  it('Tandem: spread is capped at 0.65 (total fan width)', () => {
    const targets = resolveMoverPadTargetsForGroup(trio, {
      ...baseOptions,
      moverMode: MOVER_MODE_TANDEM,
      spread: 5,
    })
    const xs = targets.map((t) => t.x)
    expect(Math.max(...xs) - Math.min(...xs)).toBeCloseTo(MOVER_TANDEM_MAX_SPREAD, 12)
  })

  it('Tandem fan is clipped to the pad and never leaves 0..1', () => {
    const targets = resolveMoverPadTargetsForGroup(trio, {
      ...baseOptions,
      baseX: 0.95,
      moverMode: MOVER_MODE_TANDEM,
      spread: 0.65,
    })
    for (const target of targets) {
      expect(target.x).toBeGreaterThanOrEqual(0)
      expect(target.x).toBeLessThanOrEqual(1)
    }
    expect(lastOf(targets)!.x).toBe(1)
  })

  it('Tandem needs kinematics: without it the group behaves as Follow Spot', () => {
    const targets = resolveMoverPadTargetsForGroup(trio, {
      ...baseOptions,
      kinematicsEnabled: false,
      moverMode: MOVER_MODE_TANDEM,
      spread: 0.6,
    })
    for (const target of targets) expect(target.x).toBe(0.5)
  })

  it('Tandem with a single fixture does not shift it', () => {
    const [target] = resolveMoverPadTargetsForGroup([trio[1]], {
      ...baseOptions,
      moverMode: MOVER_MODE_TANDEM,
      spread: 0.65,
    })
    expect(target.x).toBeCloseTo(0.5, 12)
  })

  it('Mirror left/right: only fixtures right of centre mirror pan around 0.5', () => {
    const targets = byKey(
      resolveMoverPadTargetsForGroup(trio, {
        ...baseOptions,
        baseX: 0.2,
        moverMode: MOVER_MODE_MIRROR,
        mirrorLeftRight: true,
      })
    )
    expect(targets.L.x).toBeCloseTo(0.2, 12)
    expect(targets.M.x).toBeCloseTo(0.2, 12) // centre fixture is not "right"
    expect(targets.R.x).toBeCloseTo(0.8, 12)
    expect(targets.R.mirrored).toBe(true)
    expect(targets.L.mirrored).toBe(false)
    for (const key of ['L', 'M', 'R']) expect(targets[key].y).toBe(0.3)
  })

  it('Mirror top/bottom: fixtures below the centre mirror tilt', () => {
    const rows: MoverOrderEntry[] = [
      { key: 'top', x: 0.5, y: 0.9 },
      { key: 'bottom', x: 0.5, y: 0.1 },
    ]
    const targets = byKey(
      resolveMoverPadTargetsForGroup(rows, {
        ...baseOptions,
        baseY: 0.2,
        moverMode: MOVER_MODE_MIRROR,
        mirrorTopBottom: true,
      })
    )
    expect(targets.top.y).toBeCloseTo(0.2, 12)
    expect(targets.bottom.y).toBeCloseTo(0.8, 12)
    expect(targets.top.x).toBe(0.5)
    expect(targets.bottom.x).toBe(0.5)
  })

  it('Mirror works without kinematics (the one non-raw pad modifier)', () => {
    const targets = byKey(
      resolveMoverPadTargetsForGroup(trio, {
        ...baseOptions,
        baseX: 0.1,
        kinematicsEnabled: false,
        moverMode: MOVER_MODE_MIRROR,
        mirrorLeftRight: true,
      })
    )
    expect(targets.R.x).toBeCloseTo(0.9, 12)
  })

  it('Mirror flags do nothing outside Mirror mode', () => {
    const targets = resolveMoverPadTargetsForGroup(trio, {
      ...baseOptions,
      moverMode: MOVER_MODE_FOLLOW_SPOT,
      mirrorLeftRight: true,
      mirrorTopBottom: true,
    })
    for (const target of targets) expect(target.mirrored).toBe(false)
  })

  it('stacked fixtures (no spread) split into a left half and a mirrored right half by order', () => {
    const stack: MoverOrderEntry[] = [
      { key: 'a', x: 0.5, y: 0.5, sortOrder: 0 },
      { key: 'b', x: 0.5, y: 0.5, sortOrder: 1 },
      { key: 'c', x: 0.5, y: 0.5, sortOrder: 2 },
      { key: 'd', x: 0.5, y: 0.5, sortOrder: 3 },
    ]
    const targets = resolveMoverPadTargetsForGroup(stack, {
      ...baseOptions,
      baseX: 0.1,
      moverMode: MOVER_MODE_MIRROR,
      mirrorLeftRight: true,
    })
    expect(targets.map((t) => t.mirrored)).toEqual([false, false, true, true])
  })

  it('an unset pan or tilt target ignores that axis for tandem/mirror but still reports the base', () => {
    const targets = resolveMoverPadTargetsForGroup(trio, {
      ...baseOptions,
      moverMode: MOVER_MODE_TANDEM,
      spread: 0.6,
      hasPanTarget: false,
    })
    for (const target of targets) expect(target.x).toBe(0.5)
    const noTilt = resolveMoverPadTargetsForGroup(trio, {
      ...baseOptions,
      moverMode: MOVER_MODE_MIRROR,
      mirrorTopBottom: true,
      hasTiltTarget: false,
    })
    for (const target of noTilt) expect(target.y).toBe(0.3)
  })

  it('out-of-range base pad values are clamped', () => {
    const [target] = resolveMoverPadTargetsForGroup([trio[0]], { ...baseOptions, baseX: 9, baseY: -4 })
    expect(target.x).toBe(1)
    expect(target.y).toBe(0)
  })

  it('every target stays on the pad and indexes form a permutation (property)', () => {
    const rng = mulberry32(2)
    for (let run = 0; run < 300; run++) {
      const n = 1 + Math.floor(rng() * 8)
      const fixtures: MoverOrderEntry[] = Array.from({ length: n }, (_, i) => ({
        key: `f${i}`,
        x: rng(),
        y: rng(),
        sortOrder: i,
      }))
      const targets = resolveMoverPadTargetsForGroup(fixtures, {
        baseX: rng() * 1.4 - 0.2,
        baseY: rng() * 1.4 - 0.2,
        moverMode: Math.floor(rng() * 3),
        spread: rng() * 2,
        mirrorLeftRight: rng() < 0.5,
        mirrorTopBottom: rng() < 0.5,
        kinematicsEnabled: rng() < 0.7,
      })
      expect(targets).toHaveLength(n)
      expect(targets.map((t) => t.sequenceIndex).sort((a, b) => a - b)).toEqual(
        Array.from({ length: n }, (_, i) => i)
      )
      for (const target of targets) {
        expect(target.x).toBeGreaterThanOrEqual(0)
        expect(target.x).toBeLessThanOrEqual(1)
        expect(target.y).toBeGreaterThanOrEqual(0)
        expect(target.y).toBeLessThanOrEqual(1)
      }
    }
  })

  it('tandem never fans wider than 0.65 for any spread (property)', () => {
    const rng = mulberry32(3)
    for (let run = 0; run < 200; run++) {
      const n = 2 + Math.floor(rng() * 6)
      const fixtures: MoverOrderEntry[] = Array.from({ length: n }, (_, i) => ({
        key: `f${i}`,
        x: 0.1 + (0.8 * i) / (n - 1),
        y: 0.5,
      }))
      const targets = resolveMoverPadTargetsForGroup(fixtures, {
        ...baseOptions,
        baseX: 0.5,
        moverMode: MOVER_MODE_TANDEM,
        spread: rng() * 3,
      })
      const xs = targets.map((t) => t.x)
      expect(Math.max(...xs) - Math.min(...xs)).toBeLessThanOrEqual(MOVER_TANDEM_MAX_SPREAD + 1e-12)
    }
  })

  describe('parseMoverModeFromParams', () => {
    it('rounds and clamps into 0..2, bad values to 0', () => {
      expect(parseMoverModeFromParams({})).toBe(0)
      expect(parseMoverModeFromParams({ moverMode: 1 })).toBe(1)
      expect(parseMoverModeFromParams({ moverMode: 1.4 })).toBe(1)
      expect(parseMoverModeFromParams({ moverMode: 1.6 })).toBe(2)
      expect(parseMoverModeFromParams({ moverMode: 9 })).toBe(2)
      expect(parseMoverModeFromParams({ moverMode: -4 })).toBe(0)
      expect(parseMoverModeFromParams({ moverMode: NaN })).toBe(0)
    })
  })

  describe('resolveMoverPadTargetsFromParams', () => {
    const groups = {
      A: [
        { key: 'a1', x: 0.1, y: 0.5 },
        { key: 'a2', x: 0.9, y: 0.5 },
      ],
      B: [{ key: 'b1', x: 0.5, y: 0.5 }],
    }

    it('reads pad, mode, spread and mirror flags from params for each group', () => {
      const targets = resolveMoverPadTargetsFromParams(
        groups,
        { xAxis: 0.5, yAxis: 0.25, moverMode: 1, moverSpread: 0.4 },
        { defaultKinematics: true }
      )
      expect(targets.map((t) => t.key)).toEqual(['a1', 'a2', 'b1'])
      expect(targets[0].x).toBeCloseTo(0.3, 12)
      expect(targets[1].x).toBeCloseTo(0.7, 12)
      expect(targets[2].x).toBeCloseTo(0.5, 12)
      expect(targets[0].y).toBe(0.25)
    })

    it('kinematics is per group, falling back to the default', () => {
      const params = { xAxis: 0.5, yAxis: 0.5, moverMode: 1, moverSpread: 0.4 }
      const targets = resolveMoverPadTargetsFromParams(groups, params, {
        kinematicsByGroup: { A: false },
        defaultKinematics: true,
      })
      expect(targets[0].x).toBe(0.5) // group A: kinematics off -> tandem ignored
      expect(targets[1].x).toBe(0.5)
      const defaultOff = resolveMoverPadTargetsFromParams(groups, params)
      for (const target of defaultOff) expect(target.x).toBe(0.5)
    })

    it('mirror flags use a > 0.5 threshold and defaults put the pad at centre', () => {
      const mirrored = resolveMoverPadTargetsFromParams(
        groups,
        { xAxis: 0.2, moverMode: 2, moverMirrorX: 0.6 },
        {}
      )
      expect(mirrored[1].mirrored).toBe(true)
      const half = resolveMoverPadTargetsFromParams(groups, { xAxis: 0.2, moverMode: 2, moverMirrorX: 0.5 })
      expect(half.every((t) => !t.mirrored)).toBe(true)
      expect(resolveMoverPadTargetsFromParams(groups, {})[0]).toMatchObject({ x: 0.5, y: 0.5 })
    })
  })
})

describe('applySequentialJointPhaseDmx', () => {
  const base = { panDmx: 128, tiltDmx: 128 }

  it('pan phase moves pan only', () => {
    const out = applySequentialJointPhaseDmx({
      ...base,
      sequenceIndex: 1,
      fixtureCount: 2,
      phasePan01: 1,
      phaseTilt01: 0,
      calibration: initMoverCalibration(),
      mountOrientation: 'upright',
    })
    expect(out.tiltDmx).toBeCloseTo(base.tiltDmx, 2)
    expect(Math.abs(out.panDmx - base.panDmx)).toBeGreaterThan(0.01)
  })

  it('tilt phase moves tilt only', () => {
    const out = applySequentialJointPhaseDmx({
      ...base,
      sequenceIndex: 1,
      fixtureCount: 2,
      phasePan01: 0,
      phaseTilt01: 1,
      calibration: initMoverCalibration(),
      mountOrientation: 'upright',
    })
    expect(out.panDmx).toBeCloseTo(base.panDmx, 2)
    expect(Math.abs(out.tiltDmx - base.tiltDmx)).toBeGreaterThan(0.01)
  })

  const cal = initMoverCalibration()
  const phase = (over: Partial<Parameters<typeof applySequentialJointPhaseDmx>[0]> = {}) =>
    applySequentialJointPhaseDmx({
      panDmx: 100,
      tiltDmx: 100,
      sequenceIndex: 3,
      fixtureCount: 4,
      phasePan01: 1,
      phaseTilt01: 0,
      calibration: cal,
      mountOrientation: 'upright',
      ...over,
    })
  const yawDelta = (outPan: number, inPan = 100, c: MoverCalibration = cal) =>
    mapPanDmxToYawDeg(outPan, c.pan) - mapPanDmxToYawDeg(inPan, c.pan)
  const pitchDelta = (outTilt: number, inTilt = 100, c: MoverCalibration = cal) =>
    mapTiltDmxToPitchDeg(outTilt, false, c.tilt) - mapTiltDmxToPitchDeg(inTilt, false, c.tilt)

  it('the first fixture in the sequence is never offset', () => {
    const out = phase({ sequenceIndex: 0, phasePan01: 1, phaseTilt01: 1 })
    expect(out).toEqual({ panDmx: 100, tiltDmx: 100 })
  })

  it('a single fixture or zero phase leaves DMX untouched', () => {
    expect(phase({ fixtureCount: 1, phaseTilt01: 1 })).toEqual({ panDmx: 100, tiltDmx: 100 })
    expect(phase({ phasePan01: 0, phaseTilt01: 0 })).toEqual({ panDmx: 100, tiltDmx: 100 })
  })

  it('the last fixture at full phase is offset by about 45 degrees on that axis', () => {
    expect(MOVER_PHASE_MAX_DEG).toBe(45)
    // Both conversions use the (slightly inexact) numeric inverse, so allow ~1.5 deg.
    expect(Math.abs(Math.abs(yawDelta(phase().panDmx)) - 45)).toBeLessThan(1.5)
    expect(Math.abs(Math.abs(pitchDelta(phase({ phasePan01: 0, phaseTilt01: 1 }).tiltDmx)) - 45)).toBeLessThan(1.5)
  })

  it('offset is linear in sequence position and in the phase amount', () => {
    const half = Math.abs(yawDelta(phase({ sequenceIndex: 1, fixtureCount: 3 }).panDmx))
    const full = Math.abs(yawDelta(phase({ sequenceIndex: 2, fixtureCount: 3 }).panDmx))
    expect(full / half).toBeGreaterThan(1.8)
    expect(full / half).toBeLessThan(2.2)
    const halfPhase = Math.abs(yawDelta(phase({ phasePan01: 0.5 }).panDmx))
    const fullPhase = Math.abs(yawDelta(phase({ phasePan01: 1 }).panDmx))
    expect(fullPhase / halfPhase).toBeGreaterThan(1.8)
    expect(fullPhase / halfPhase).toBeLessThan(2.2)
  })

  it('phase never exceeds 45 degrees even for out-of-range inputs', () => {
    const out = phase({ phasePan01: 9, sequenceIndex: 99, fixtureCount: 4 })
    expect(Math.abs(yawDelta(out.panDmx))).toBeLessThan(45 + 1.5)
    const neg = phase({ phasePan01: -3 })
    expect(neg).toEqual({ panDmx: 100, tiltDmx: 100 })
  })

  it('stays inside the DMX range when the offset would run off the end', () => {
    const edge = phase({ panDmx: 250, tiltDmx: 250, phasePan01: 1, phaseTilt01: 1 })
    const edge0 = phase({ panDmx: 2, tiltDmx: 2, phasePan01: 1, phaseTilt01: 1 })
    for (const out of [edge, edge0]) {
      expect(out.panDmx).toBeGreaterThanOrEqual(0)
      expect(out.panDmx).toBeLessThanOrEqual(255)
      expect(out.tiltDmx).toBeGreaterThanOrEqual(0)
      expect(out.tiltDmx).toBeLessThanOrEqual(255)
    }
  })

  it('works with inverted calibration and inverted mounting', () => {
    const inverted = initMoverCalibration()
    inverted.pan.invert = true
    inverted.tilt.invert = true
    const out = phase({ calibration: inverted, mountOrientation: 'inverted', phaseTilt01: 1 })
    expect(Number.isFinite(out.panDmx)).toBe(true)
    expect(Number.isFinite(out.tiltDmx)).toBe(true)
    expect(Math.abs(yawDelta(out.panDmx, 100, inverted))).toBeGreaterThan(30)
    expect(Math.abs(pitchDelta(out.tiltDmx, 100, inverted))).toBeGreaterThan(30)
  })

  it('returns in-range finite values for random calibrations and inputs (property)', () => {
    const rng = mulberry32(41)
    for (let i = 0; i < 300; i++) {
      const calibration = initMoverCalibration()
      calibration.pan.invert = rng() < 0.5
      calibration.tilt.invert = rng() < 0.5
      calibration.pan.rangeDeg = 90 + rng() * 900
      calibration.tilt.rangeDeg = 90 + rng() * 300
      calibration.pan.front = Math.round(rng() * 255)
      calibration.pan.back = Math.round(rng() * 255)
      const n = 1 + Math.floor(rng() * 6)
      const out = applySequentialJointPhaseDmx({
        panDmx: rng() * 255,
        tiltDmx: rng() * 255,
        sequenceIndex: Math.floor(rng() * n),
        fixtureCount: n,
        phasePan01: rng(),
        phaseTilt01: rng(),
        calibration,
        mountOrientation: rng() < 0.5 ? 'upright' : 'inverted',
      })
      for (const value of [out.panDmx, out.tiltDmx]) {
        expect(Number.isFinite(value)).toBe(true)
        expect(value).toBeGreaterThanOrEqual(0)
        expect(value).toBeLessThanOrEqual(255)
      }
    }
  })

  it.fails('BUG-U4-18: pan-only phase leaves tilt (pad Y) exactly where it was across the tilt range', () => {
    // Applying phase goes DMX -> degrees -> DMX through an approximate numeric
    // inverse (scan + 24 refinement steps), so even the axis with 0 phase is
    // re-quantised and drifts by up to ~0.5 DMX (~1 degree).
    for (let tilt = 0; tilt <= 255; tilt += 5) {
      const out = phase({ tiltDmx: tilt, phasePan01: 1, phaseTilt01: 0 })
      expect(Math.abs(out.tiltDmx - tilt)).toBeLessThan(0.05)
    }
  })

  it.fails('BUG-U4-18: tilt-only phase leaves pan (pad X) exactly where it was across the pan range', () => {
    for (let pan = 0; pan <= 255; pan += 5) {
      const out = phase({ panDmx: pan, phasePan01: 0, phaseTilt01: 1 })
      expect(Math.abs(out.panDmx - pan)).toBeLessThan(0.05)
    }
  })

  it.fails('BUG-U4-18: the 45 degree pan offset is exact in DMX terms (45/540 of the span)', () => {
    const expected = (45 / 540) * 255
    expect(Math.abs(Math.abs(phase().panDmx - 100) - expected)).toBeLessThan(0.05)
  })
})

describe('stepMoverJointMotion (smoke; full slew checks in moverKinematics.test.ts)', () => {
  beforeEach(() => {
    resetMoverJointMotionState()
  })

  it('disables fine channels while travelling a long distance', () => {
    const cal = initMoverCalibration()
    // Seed motion at home, then jump far so travel is in progress.
    stepMoverJointMotion({
      motionKey: 'selftest',
      idealPanDmx: 32,
      idealTiltDmx: 32,
      dtMs: 16,
      panCalibration: cal.pan,
      tiltCalibration: cal.tilt,
      useFixedDt: true,
      nowMs: 1000,
    })
    const traveling = stepMoverJointMotion({
      motionKey: 'selftest',
      idealPanDmx: 220,
      idealTiltDmx: 220,
      dtMs: 16,
      panCalibration: cal.pan,
      tiltCalibration: cal.tilt,
      useFixedDt: true,
      nowMs: 1016,
    })
    expect(traveling.panFineEnabled).not.toBe(true)
    expect(traveling.tiltFineEnabled).not.toBe(true)
  })
})
