import { beforeEach, describe, expect, it } from 'vitest'
import { mulberry32 } from 'test/helpers/determinism'
import {
  MOVER_KIN_MAX_PAN_ACCEL_DEG_PER_SEC2,
  MOVER_KIN_MAX_PAN_DEG_PER_SEC,
  MOVER_KIN_MAX_TILT_ACCEL_DEG_PER_SEC2,
  MOVER_KIN_MAX_TILT_DEG_PER_SEC,
  beamDirectionFromPanTiltDmx,
  beamDirectionFromYawPitch,
  degAccelToDmxPerSec2,
  degLimitsToDmxPerSec,
  dmxPerDegree,
  emitRawAxisOverrides,
  fixtureWorldPosition,
  floorUvToWorld,
  invertRotateVecByEulerDeg,
  localDirectionFromYawPitch,
  mapPanDmxToYawDeg,
  mapPanYawDegToDmx,
  mapRawPadToIdealDmx,
  mapTiltDmxToPitchDeg,
  mapTiltPitchDegToDmx,
  projectBeamToFloor,
  resetMoverJointMotionState,
  resolveMotionDtSeconds,
  rotateLocalToWorld,
  solveMoverAimIdealDmx,
  solvePoseIkToDmx,
  stepJointAxis,
  stepMoverJointMotion,
  worldToFloorUv,
  type Vec3,
} from './moverKinematics'
import { initMoverBounds, initMoverCalibration, type FlattenedFixture } from './dmxFixtures'
import { initStageDimensions } from './stage'
import { mapAxisPhysicalDmxToNormalized } from './dmxUtil'

// Array.prototype.at is es2022; tsconfig.json (npm run typecheck) targets es2021.
const lastOf = <T,>(xs: readonly T[]): T | undefined => xs[xs.length - 1]

const STAGE = initStageDimensions() // 24 x 12 x 18 ft

function angleBetweenDeg(a: Vec3, b: Vec3): number {
  const dot = a.x * b.x + a.y * b.y + a.z * b.z
  const la = Math.hypot(a.x, a.y, a.z)
  const lb = Math.hypot(b.x, b.y, b.z)
  return (Math.acos(Math.min(1, Math.max(-1, dot / (la * lb)))) * 180) / Math.PI
}

function fixtureAt(u: number, v: number, elev: number, extra: Partial<FlattenedFixture> = {}): FlattenedFixture {
  return {
    intensity: 0,
    channels: [],
    groups: [],
    window: { x: { pos: u, size: 0.1 } as never, y: { pos: v, size: 0.1 } as never, z: { pos: elev, size: 0.1 } as never },
    ...extra,
  } as FlattenedFixture
}

describe('constants and unit conversions', () => {
  it('uses the documented average-mover limits', () => {
    expect(MOVER_KIN_MAX_PAN_DEG_PER_SEC).toBe(210)
    expect(MOVER_KIN_MAX_TILT_DEG_PER_SEC).toBe(150)
    expect(MOVER_KIN_MAX_PAN_ACCEL_DEG_PER_SEC2).toBe(1000)
    expect(MOVER_KIN_MAX_TILT_ACCEL_DEG_PER_SEC2).toBe(800)
  })

  it('dmxPerDegree = span / rangeDeg with the supplied default', () => {
    const cal = initMoverCalibration()
    expect(dmxPerDegree(cal.pan, 540)).toBeCloseTo(255 / 540, 12)
    expect(dmxPerDegree(cal.tilt, 270)).toBeCloseTo(255 / 270, 12)
    expect(dmxPerDegree(undefined, 540)).toBeCloseTo(255 / 540, 12)
    expect(dmxPerDegree({ min: 0, max: 255, rangeDeg: NaN }, 360)).toBeCloseTo(255 / 360, 12)
  })

  it('range is clamped to 45..1440 degrees and the span to at least 1 DMX step', () => {
    expect(dmxPerDegree({ min: 0, max: 255, rangeDeg: 5 }, 540)).toBeCloseTo(255 / 45, 12)
    expect(dmxPerDegree({ min: 0, max: 255, rangeDeg: 99999 }, 540)).toBeCloseTo(255 / 1440, 12)
    expect(dmxPerDegree({ min: 10, max: 10, rangeDeg: 540 }, 540)).toBeCloseTo(1 / 540, 12)
  })

  it('converts deg limits to DMX limits for the default fixture', () => {
    const cal = initMoverCalibration()
    expect(degLimitsToDmxPerSec(210, cal.pan, 540)).toBeCloseTo(210 * (255 / 540), 9)
    expect(degLimitsToDmxPerSec(150, cal.tilt, 270)).toBeCloseTo(150 * (255 / 270), 9)
    expect(degAccelToDmxPerSec2(1000, cal.pan, 540)).toBeCloseTo(1000 * (255 / 540), 9)
    expect(degAccelToDmxPerSec2(800, cal.tilt, 270)).toBeCloseTo(800 * (255 / 270), 9)
  })

  it('limits never fall below 1 DMX/s', () => {
    expect(degLimitsToDmxPerSec(0, undefined, 540)).toBe(1)
    expect(degAccelToDmxPerSec2(-5, undefined, 540)).toBe(1)
  })

  it('resolveMotionDtSeconds clamps to [1/240, 0.12] and defaults invalid dt to 1/90', () => {
    expect(resolveMotionDtSeconds(11)).toBeCloseTo(0.011, 12)
    expect(resolveMotionDtSeconds(0.1)).toBeCloseTo(1 / 240, 12)
    expect(resolveMotionDtSeconds(5000)).toBe(0.12)
    for (const bad of [0, -3, NaN, Infinity]) {
      expect(resolveMotionDtSeconds(bad)).toBeCloseTo(bad === Infinity ? 1 / 90 : 1 / 90, 12)
    }
  })
})

describe('rotations and direction vectors', () => {
  it('invertRotateVecByEulerDeg undoes rotateLocalToWorld (property)', () => {
    const rng = mulberry32(6)
    for (let i = 0; i < 300; i++) {
      const v = { x: rng() * 2 - 1, y: rng() * 2 - 1, z: rng() * 2 - 1 }
      const rotation = { x: rng() * 360 - 180, y: rng() * 360 - 180, z: rng() * 360 - 180 }
      const back = invertRotateVecByEulerDeg(rotateLocalToWorld(v, rotation), rotation)
      expect(back.x).toBeCloseTo(v.x, 9)
      expect(back.y).toBeCloseTo(v.y, 9)
      expect(back.z).toBeCloseTo(v.z, 9)
    }
  })

  it('rotation preserves length and an undefined rotation is the identity', () => {
    const v = { x: 1, y: 2, z: 3 }
    expect(rotateLocalToWorld(v, undefined)).toEqual(v)
    const rotated = rotateLocalToWorld(v, { x: 30, y: 60, z: 90 })
    expect(Math.hypot(rotated.x, rotated.y, rotated.z)).toBeCloseTo(Math.hypot(1, 2, 3), 12)
    expect(rotateLocalToWorld(v, { x: NaN, y: undefined as never, z: 0 })).toEqual(v)
  })

  it('a 90 degree yaw turns +z into +x', () => {
    const out = rotateLocalToWorld({ x: 0, y: 0, z: 1 }, { x: 0, y: 90, z: 0 })
    expect(out.x).toBeCloseTo(1, 12)
    expect(out.z).toBeCloseTo(0, 12)
  })

  it('localDirectionFromYawPitch is a unit vector with the documented axes', () => {
    expect(localDirectionFromYawPitch(0, 0)).toEqual({ x: 0, y: 0, z: 1 })
    const up = localDirectionFromYawPitch(0, 90)
    expect(up.y).toBeCloseTo(1, 12)
    const right = localDirectionFromYawPitch(90, 0)
    expect(right.x).toBeCloseTo(1, 12)
    const rng = mulberry32(9)
    for (let i = 0; i < 100; i++) {
      const v = localDirectionFromYawPitch(rng() * 720 - 360, rng() * 180 - 90)
      expect(Math.hypot(v.x, v.y, v.z)).toBeCloseTo(1, 12)
    }
  })

  it('inverted mounting flips the local beam in y and z', () => {
    const upright = beamDirectionFromYawPitch({ yawDeg: 20, pitchDeg: 30 })
    const hung = beamDirectionFromYawPitch({ yawDeg: 20, pitchDeg: 30, mountOrientation: 'inverted' })
    expect(hung.x).toBeCloseTo(upright.x, 12)
    expect(hung.y).toBeCloseTo(-upright.y, 12)
    expect(hung.z).toBeCloseTo(-upright.z, 12)
  })
})

describe('floor projection and stage mapping', () => {
  it('projects a downward beam onto y=0', () => {
    const hit = projectBeamToFloor({ x: 1, y: 10, z: 2 }, { x: 0, y: -1, z: 0 })
    expect(hit).toEqual({ x: 1, y: 0, z: 2 })
    const slanted = projectBeamToFloor({ x: 0, y: 10, z: 0 }, { x: 1, y: -1, z: 0 })
    expect(slanted!.x).toBeCloseTo(10, 9)
  })

  it('returns null for horizontal, upward or below-floor rays', () => {
    expect(projectBeamToFloor({ x: 0, y: 10, z: 0 }, { x: 0, y: 0, z: 1 })).toBeNull()
    expect(projectBeamToFloor({ x: 0, y: 10, z: 0 }, { x: 0, y: 1, z: 0 })).toBeNull()
    expect(projectBeamToFloor({ x: 0, y: -2, z: 0 }, { x: 0, y: -1, z: 0 })).toBeNull()
  })

  it('floorUvToWorld and worldToFloorUv are inverses inside the stage (property)', () => {
    const rng = mulberry32(2)
    for (let i = 0; i < 200; i++) {
      const u = rng()
      const v = rng()
      const world = floorUvToWorld(u, v, STAGE)
      expect(world.y).toBe(0)
      const back = worldToFloorUv(world, STAGE)
      expect(back.u).toBeCloseTo(u, 9)
      expect(back.v).toBeCloseTo(v, 9)
    }
  })

  it('pad v=1 is the back wall (-z), v=0 the front; u spans left to right', () => {
    expect(floorUvToWorld(0.5, 1, STAGE).z).toBeCloseTo(-9, 12)
    expect(floorUvToWorld(0.5, 0, STAGE).z).toBeCloseTo(9, 12)
    expect(floorUvToWorld(0, 0.5, STAGE).x).toBeCloseTo(-12, 12)
    expect(floorUvToWorld(1, 0.5, STAGE).x).toBeCloseTo(12, 12)
  })

  it('clamps UV outside 0..1, uses default and minimum stage sizes for junk', () => {
    expect(floorUvToWorld(-3, 9, STAGE)).toEqual(floorUvToWorld(0, 1, STAGE))
    expect(worldToFloorUv({ x: 999, y: 0, z: -999 }, STAGE)).toEqual({ u: 1, v: 1 })
    const junk = { unit: 'ft', widthFt: NaN, heightFt: NaN, depthFt: 0 } as never
    expect(floorUvToWorld(1, 0, junk).x).toBeCloseTo(12, 12) // width 24 default
    expect(floorUvToWorld(0.5, 0, junk).z).toBeCloseTo(9, 12) // depth: 0 -> falsy -> 18 default
    const tiny = { unit: 'ft', widthFt: 1, heightFt: 1, depthFt: 1 } as never
    expect(floorUvToWorld(1, 0.5, tiny).x).toBeCloseTo(1, 12) // min width 2
  })

  it('fixtureWorldPosition maps the window to feet, defaulting to centre / 85% height', () => {
    const pos = fixtureWorldPosition(fixtureAt(0.25, 0.75, 0.5), STAGE)
    expect(pos).toEqual({ x: -6, y: 6, z: -4.5 })
    const defaults = fixtureWorldPosition({ window: {} }, STAGE)
    expect(defaults.x).toBeCloseTo(0, 12)
    expect(defaults.z).toBeCloseTo(0, 12)
    expect(defaults.y).toBeCloseTo(0.85 * 12, 12)
  })
})

describe('pan / tilt calibration mapping', () => {
  const cal = initMoverCalibration()

  it('yaw 0 is the calibrated front, pitch 0 the calibrated forward', () => {
    expect(mapPanYawDegToDmx(0, cal.pan)).toBe(cal.pan.front)
    expect(mapTiltPitchDegToDmx(0, false, cal.tilt)).toBe(cal.tilt.forward)
  })

  it('yaw steps follow the span / range ratio and head towards the back marker', () => {
    // front 128, back 0 -> positive yaw moves towards DMX 0 at 255/540 DMX per degree.
    expect(mapPanYawDegToDmx(90, cal.pan)).toBeCloseTo(128 - 90 * (255 / 540), 9)
    expect(mapPanYawDegToDmx(-90, cal.pan)).toBeCloseTo(128 + 90 * (255 / 540), 9)
  })

  it('pitch +/- half range reaches the up / down calibration points', () => {
    expect(mapTiltPitchDegToDmx(135, false, cal.tilt)).toBeCloseTo(cal.tilt.up, 9)
    expect(mapTiltPitchDegToDmx(-135, false, cal.tilt)).toBeCloseTo(cal.tilt.down, 9)
    expect(mapTiltPitchDegToDmx(900, false, cal.tilt)).toBeCloseTo(cal.tilt.up, 9)
    expect(mapTiltPitchDegToDmx(-900, false, cal.tilt)).toBeCloseTo(cal.tilt.down, 9)
  })

  it('invert does not change the anchor-based mapping (front/back/up/down are physical DMX, invert only flips the raw pad)', () => {
    const inverted = initMoverCalibration()
    inverted.pan.invert = true
    inverted.tilt.invert = true
    for (const yaw of [-120, -30, 0, 30, 120]) {
      expect(mapPanYawDegToDmx(yaw, inverted.pan)).toBeCloseTo(mapPanYawDegToDmx(yaw, cal.pan), 9)
    }
    for (const pitch of [-100, -30, 0, 30, 100]) {
      expect(mapTiltPitchDegToDmx(pitch, false, inverted.tilt)).toBeCloseTo(mapTiltPitchDegToDmx(pitch, false, cal.tilt), 9)
    }
  })

  it('output is clamped to the calibrated DMX window', () => {
    const narrow = initMoverCalibration()
    narrow.pan.min = 40
    narrow.pan.max = 200
    for (const yaw of [-1000, -300, 0, 300, 1000]) {
      const dmx = mapPanYawDegToDmx(yaw, narrow.pan)
      expect(dmx).toBeGreaterThanOrEqual(40)
      expect(dmx).toBeLessThanOrEqual(200)
    }
  })

  it('pan DMX -> yaw -> DMX returns the input within one DMX step (approximate numeric inverse)', () => {
    for (let dmx = 0; dmx <= 255; dmx += 3) {
      const yaw = mapPanDmxToYawDeg(dmx, cal.pan)
      expect(Math.abs(mapPanYawDegToDmx(yaw, cal.pan) - dmx)).toBeLessThanOrEqual(1.0001)
    }
  })

  it('tilt DMX -> pitch -> DMX returns the input within one DMX step', () => {
    for (let dmx = 0; dmx <= 255; dmx += 3) {
      const pitch = mapTiltDmxToPitchDeg(dmx, false, cal.tilt)
      expect(Math.abs(mapTiltPitchDegToDmx(pitch, false, cal.tilt) - dmx)).toBeLessThanOrEqual(1.0001)
    }
  })

  it('mapping the other way (yaw -> DMX -> yaw) is stable inside the travel range', () => {
    for (let yaw = -250; yaw <= 250; yaw += 25) {
      const dmx = mapPanYawDegToDmx(yaw, cal.pan)
      expect(Math.abs(mapPanDmxToYawDeg(dmx, cal.pan) - yaw)).toBeLessThan(2.5)
    }
  })

  it('undefined calibration falls back to the defaults', () => {
    expect(mapPanYawDegToDmx(10, undefined)).toBe(mapPanYawDegToDmx(10, cal.pan))
    expect(mapTiltPitchDegToDmx(10, false, undefined)).toBe(mapTiltPitchDegToDmx(10, false, cal.tilt))
    expect(mapPanDmxToYawDeg(100, undefined)).toBe(mapPanDmxToYawDeg(100, cal.pan))
    expect(mapTiltDmxToPitchDeg(100, false, undefined)).toBe(mapTiltDmxToPitchDeg(100, false, cal.tilt))
  })

  it('always returns a finite DMX value within 0..255 for hostile calibrations (property)', () => {
    const rng = mulberry32(33)
    for (let i = 0; i < 400; i++) {
      const calibration = initMoverCalibration()
      calibration.pan = {
        ...calibration.pan,
        min: rng() < 0.2 ? NaN : rng() * 300 - 20,
        max: rng() < 0.2 ? NaN : rng() * 300 - 20,
        front: rng() * 300,
        back: rng() * 300,
        rangeDeg: rng() < 0.2 ? NaN : rng() * 2000 - 100,
        invert: rng() < 0.5,
      }
      calibration.tilt = {
        ...calibration.tilt,
        min: rng() * 300 - 20,
        max: rng() * 300 - 20,
        up: rng() * 300,
        down: rng() * 300,
        forward: rng() * 300,
        rangeDeg: rng() * 2000,
        invert: rng() < 0.5,
      }
      const yaw = rng() * 1500 - 750
      const pitch = rng() * 1500 - 750
      for (const dmx of [mapPanYawDegToDmx(yaw, calibration.pan), mapTiltPitchDegToDmx(pitch, false, calibration.tilt)]) {
        expect(Number.isFinite(dmx)).toBe(true)
        expect(dmx).toBeGreaterThanOrEqual(0)
        expect(dmx).toBeLessThanOrEqual(255)
      }
    }
  })
})

describe('pose IK', () => {
  const origin: Vec3 = { x: 0, y: 10, z: 0 }

  it('straight down aims tilt towards the down marker with pan frozen at front', () => {
    const solved = solvePoseIkToDmx({ fixtureOrigin: origin, target: { x: 0, y: 0, z: 0 } })
    expect(solved.pitchDeg).toBeCloseTo(-90, 9)
    expect(solved.yawDeg).toBe(0)
    expect(solved.panDmx).toBe(128)
    // -90 of -135 -> 2/3 of the way from forward (128) to down (0)
    expect(solved.tiltDmx).toBeCloseTo(128 - (128 * 90) / 135, 6)
  })

  it('a level target ahead is pitch 0 / forward, and to the side is yaw +/-90', () => {
    const ahead = solvePoseIkToDmx({ fixtureOrigin: origin, target: { x: 0, y: 10, z: 5 } })
    expect(ahead.pitchDeg).toBeCloseTo(0, 9)
    expect(ahead.yawDeg).toBeCloseTo(0, 9)
    expect(ahead.tiltDmx).toBe(128)
    const side = solvePoseIkToDmx({ fixtureOrigin: origin, target: { x: 5, y: 10, z: 0 } })
    expect(side.yawDeg).toBeCloseTo(90, 9)
    const other = solvePoseIkToDmx({ fixtureOrigin: origin, target: { x: -5, y: 10, z: 0 } })
    expect(other.yawDeg).toBeCloseTo(-90, 9)
  })

  it('a zero-length aim (target = origin) is finite', () => {
    const solved = solvePoseIkToDmx({ fixtureOrigin: origin, target: origin })
    expect(Number.isFinite(solved.panDmx)).toBe(true)
    expect(Number.isFinite(solved.tiltDmx)).toBe(true)
  })

  it('the solved angles reproduce the requested world direction for any pose (property)', () => {
    const rng = mulberry32(14)
    for (let i = 0; i < 400; i++) {
      const o = { x: rng() * 20 - 10, y: 4 + rng() * 8, z: rng() * 14 - 7 }
      const target = { x: rng() * 24 - 12, y: 0, z: rng() * 18 - 9 }
      const rotation = { x: rng() * 40 - 20, y: rng() * 360 - 180, z: rng() * 40 - 20 }
      const mountOrientation = rng() < 0.5 ? ('upright' as const) : ('inverted' as const)
      const solved = solvePoseIkToDmx({ fixtureOrigin: o, target, rotation, mountOrientation })
      const wanted = { x: target.x - o.x, y: target.y - o.y, z: target.z - o.z }
      const beam = beamDirectionFromYawPitch({
        yawDeg: solved.yawDeg,
        pitchDeg: solved.pitchDeg,
        rotation,
        mountOrientation,
      })
      expect(angleBetweenDeg(beam, wanted)).toBeLessThan(1e-4)
      expect(solved.panDmx).toBeGreaterThanOrEqual(0)
      expect(solved.panDmx).toBeLessThanOrEqual(255)
      expect(solved.tiltDmx).toBeGreaterThanOrEqual(0)
      expect(solved.tiltDmx).toBeLessThanOrEqual(255)
    }
  })

  it('DMX -> beam direction lands within a few degrees of the aim (numeric inverse tolerance)', () => {
    const rng = mulberry32(15)
    for (let i = 0; i < 200; i++) {
      const o = { x: rng() * 20 - 10, y: 4 + rng() * 8, z: rng() * 14 - 7 }
      const target = { x: rng() * 24 - 12, y: 0, z: rng() * 18 - 9 }
      const solved = solvePoseIkToDmx({ fixtureOrigin: o, target })
      const beam = beamDirectionFromPanTiltDmx({ panDmx: solved.panDmx, tiltDmx: solved.tiltDmx })
      const wanted = { x: target.x - o.x, y: target.y - o.y, z: target.z - o.z }
      expect(angleBetweenDeg(beam, wanted)).toBeLessThan(3)
    }
  })
})

describe('solveMoverAimIdealDmx', () => {
  it('uses calibrated bounds when present, bilinear in pad x', () => {
    const bounds = initMoverBounds()
    bounds.topLeft = { pan: 10, tilt: 200 }
    bounds.topRight = { pan: 210, tilt: 200 }
    bounds.bottomLeft = { pan: 10, tilt: 40 }
    bounds.bottomRight = { pan: 210, tilt: 40 }
    const fixture = fixtureAt(0.5, 0.5, 0.85, { moverBounds: bounds })
    const left = solveMoverAimIdealDmx({ fixture, padX: 0, padY: 0.5, stage: STAGE })
    const right = solveMoverAimIdealDmx({ fixture, padX: 1, padY: 0.5, stage: STAGE })
    expect(left.usedBounds).toBe(true)
    expect(left.panDmx).toBe(10)
    expect(right.panDmx).toBe(210)
  })

  it.fails('BUG-U4-17: calibrated bounds send pad y=1 (top) to the top corners and y=0 to the bottom ones', () => {
    // Positive y-direction check on the real aim path. A correct fix flips only
    // interpolateBounds; solveMoverAimIdealDmx must then follow.
    const bounds = initMoverBounds()
    bounds.topLeft = { pan: 10, tilt: 200 }
    bounds.topRight = { pan: 210, tilt: 200 }
    bounds.bottomLeft = { pan: 10, tilt: 40 }
    bounds.bottomRight = { pan: 210, tilt: 40 }
    const fixture = fixtureAt(0.5, 0.5, 0.85, { moverBounds: bounds })
    expect(solveMoverAimIdealDmx({ fixture, padX: 0.5, padY: 1, stage: STAGE }).tiltDmx).toBe(200)
    expect(solveMoverAimIdealDmx({ fixture, padX: 0.5, padY: 0, stage: STAGE }).tiltDmx).toBe(40)
  })

  it('falls back to pose IK when bounds are still the defaults', () => {
    const fixture = fixtureAt(0.5, 0.5, 0.85, { moverBounds: initMoverBounds() })
    const out = solveMoverAimIdealDmx({ fixture, padX: 0.5, padY: 0.5, stage: STAGE })
    expect(out.usedBounds).toBe(false)
    expect(out.yawDeg).toBeDefined()
  })

  it('Follow Spot: an off-centre head must pan when only pad Y moves', () => {
    const fixture = fixtureAt(0.15, 0.2, 0.85)
    const near = solveMoverAimIdealDmx({ fixture, padX: 0.5, padY: 0.1, stage: STAGE })
    const far = solveMoverAimIdealDmx({ fixture, padX: 0.5, padY: 0.9, stage: STAGE })
    expect(Math.abs(near.panDmx - far.panDmx)).toBeGreaterThan(1)
    expect(Math.abs(near.tiltDmx - far.tiltDmx)).toBeGreaterThan(1)
  })

  it('a head on the pad centre line does not pan when only pad Y moves, but it tilts', () => {
    // Front-edge head (v = 0), every target is upstage of it on the same x line.
    const fixture = fixtureAt(0.5, 0, 0.85)
    const a = solveMoverAimIdealDmx({ fixture, padX: 0.5, padY: 0.2, stage: STAGE })
    const b = solveMoverAimIdealDmx({ fixture, padX: 0.5, padY: 0.9, stage: STAGE })
    expect(a.panDmx).toBeCloseTo(b.panDmx, 6)
    expect(Math.abs(a.tiltDmx - b.tiltDmx)).toBeGreaterThan(1)
  })

  it('moving pad X pans the head monotonically', () => {
    const fixture = fixtureAt(0.5, 0.5, 0.85)
    let last: number | null = null
    let direction = 0
    for (let x = 0.05; x <= 0.95; x += 0.05) {
      const pan = solveMoverAimIdealDmx({ fixture, padX: x, padY: 0.2, stage: STAGE }).panDmx
      if (last !== null) {
        const step = Math.sign(pan - last)
        if (direction === 0) direction = step
        expect(step === direction || step === 0).toBe(true)
      }
      last = pan
    }
    expect(direction).not.toBe(0)
  })

  it('clamps pad input and always yields in-range DMX (property)', () => {
    const rng = mulberry32(77)
    for (let i = 0; i < 300; i++) {
      const fixture = fixtureAt(rng(), rng(), rng(), {
        moverMountOrientation: rng() < 0.5 ? 'upright' : 'inverted',
        rotation: { x: rng() * 30 - 15, y: rng() * 360 - 180, z: 0 },
      })
      const out = solveMoverAimIdealDmx({
        fixture,
        padX: rng() * 3 - 1,
        padY: rng() * 3 - 1,
        stage: STAGE,
      })
      for (const dmx of [out.panDmx, out.tiltDmx]) {
        expect(Number.isFinite(dmx)).toBe(true)
        expect(dmx).toBeGreaterThanOrEqual(0)
        expect(dmx).toBeLessThanOrEqual(255)
      }
    }
  })
})

describe('raw pad mapping', () => {
  it('maps the pad linearly through calibration min/max', () => {
    const cal = initMoverCalibration()
    cal.pan.min = 20
    cal.pan.max = 220
    const fixture = fixtureAt(0.5, 0.5, 0.5, { moverCalibration: cal })
    expect(mapRawPadToIdealDmx(fixture, 0, 0)).toEqual({ panDmx: 20, tiltDmx: 0 })
    expect(mapRawPadToIdealDmx(fixture, 1, 1)).toEqual({ panDmx: 220, tiltDmx: 255 })
    expect(mapRawPadToIdealDmx(fixture, 0.5, 0.5).panDmx).toBe(120)
  })

  it('honours invert and falls back to the full range without calibration', () => {
    const cal = initMoverCalibration()
    cal.pan.invert = true
    const fixture = fixtureAt(0.5, 0.5, 0.5, { moverCalibration: cal })
    expect(mapRawPadToIdealDmx(fixture, 0, 0).panDmx).toBe(255)
    const uncalibrated = mapRawPadToIdealDmx(fixtureAt(0.5, 0.5, 0.5), 1, 0.5)
    expect(uncalibrated.panDmx).toBe(255)
    expect(uncalibrated.tiltDmx).toBeCloseTo(127.5, 9)
  })

  it('pad -> DMX -> pad round-trips through calibration (property)', () => {
    const rng = mulberry32(55)
    for (let i = 0; i < 200; i++) {
      const cal = initMoverCalibration()
      cal.pan.min = Math.round(rng() * 100)
      cal.pan.max = Math.round(155 + rng() * 100)
      cal.pan.invert = rng() < 0.5
      cal.tilt.min = Math.round(rng() * 100)
      cal.tilt.max = Math.round(155 + rng() * 100)
      cal.tilt.invert = rng() < 0.5
      const fixture = fixtureAt(0.5, 0.5, 0.5, { moverCalibration: cal })
      const padX = rng()
      const padY = rng()
      const dmx = mapRawPadToIdealDmx(fixture, padX, padY)
      // mapNormalizedToAxisPhysicalDmx rounds to whole DMX, so tolerance is half a step of the span.
      expect(Math.abs(mapAxisPhysicalDmxToNormalized(dmx.panDmx, cal.pan) - padX)).toBeLessThanOrEqual(0.5 / (cal.pan.max - cal.pan.min) + 1e-9)
      expect(Math.abs(mapAxisPhysicalDmxToNormalized(dmx.tiltDmx, cal.tilt) - padY)).toBeLessThanOrEqual(0.5 / (cal.tilt.max - cal.tilt.min) + 1e-9)
    }
  })
})

describe('emitRawAxisOverrides', () => {
  it('whole DMX values use the coarse channel only', () => {
    expect(emitRawAxisOverrides(100, 200)).toEqual({
      panDmx: 100,
      tiltDmx: 200,
      panFineEnabled: false,
      tiltFineEnabled: false,
    })
  })

  it('fractional residue turns the fine channel on, quantised to 1/64', () => {
    const out = emitRawAxisOverrides(100.5, 50.25)
    expect(out.panFineEnabled).toBe(true)
    expect(out.tiltFineEnabled).toBe(true)
    expect(out.panDmx).toBe(100.5)
    expect((out.tiltDmx as number) * 64 % 1).toBe(0)
  })

  it('residue within 0.02 of a whole step is treated as coarse', () => {
    const out = emitRawAxisOverrides(100.01, 99.99)
    expect(out.panFineEnabled).toBe(false)
    expect(out.tiltFineEnabled).toBe(false)
    expect(out.panDmx).toBe(100)
    expect(out.tiltDmx).toBe(100)
  })

  it('clamps and repairs non-finite input to 0..255 / 128', () => {
    expect(emitRawAxisOverrides(-20, 999)).toMatchObject({ panDmx: 0, tiltDmx: 255 })
    expect(emitRawAxisOverrides(NaN, Infinity)).toMatchObject({ panDmx: 128, tiltDmx: 128 })
  })
})

describe('stepJointAxis', () => {
  const dt = 1 / 90
  const vmax = 100
  const amax = 500

  it('moves toward the target without exceeding the velocity cap', () => {
    const out = stepJointAxis(0, 0, 200, dt, vmax, amax, 0, 255)
    expect(out.velocity).toBeGreaterThan(0)
    expect(out.velocity).toBeLessThanOrEqual(vmax)
    expect(out.value).toBeGreaterThan(0)
  })

  it('limits the velocity change per step to accel * dt', () => {
    const out = stepJointAxis(0, 0, 200, dt, vmax, amax, 0, 255)
    expect(out.velocity).toBeCloseTo(amax * dt, 9)
    const reversing = stepJointAxis(100, 80, 0, dt, vmax, amax, 0, 255)
    expect(reversing.velocity).toBeCloseTo(80 - amax * dt, 9)
  })

  it('lands exactly on the target and stops when it would overshoot', () => {
    const out = stepJointAxis(99.99, 90, 100, dt, vmax, amax, 0, 255)
    expect(out).toEqual({ value: 100, velocity: 0 })
    const down = stepJointAxis(100.01, -90, 100, dt, vmax, amax, 0, 255)
    expect(down).toEqual({ value: 100, velocity: 0 })
  })

  it('an already-arrived axis reports zero velocity', () => {
    expect(stepJointAxis(100, 5, 100.00001, dt, vmax, amax, 0, 255)).toEqual({ value: 100.00001, velocity: 0 })
  })

  it('clamps the target and the result to the allowed range', () => {
    expect(stepJointAxis(250, 0, 999, 1, 1000, 1e6, 0, 255)).toEqual({ value: 255, velocity: 0 })
    expect(stepJointAxis(5, 0, -999, 1, 1000, 1e6, 0, 255)).toEqual({ value: 0, velocity: 0 })
  })

  it('non-finite state jumps straight to the target', () => {
    expect(stepJointAxis(NaN, 0, 77, dt, vmax, amax, 0, 255)).toEqual({ value: 77, velocity: 0 })
    expect(stepJointAxis(10, Infinity, 77, dt, vmax, amax, 0, 255)).toEqual({ value: 77, velocity: 0 })
  })

  it('a zero or invalid dt does not move the axis', () => {
    for (const bad of [0, -1, NaN, 1e-9]) {
      const out = stepJointAxis(10, 3, 200, bad, vmax, amax, 0, 255)
      expect(out.value).toBe(10)
      expect(out.velocity).toBe(3)
    }
  })

  it('never exceeds the speed or acceleration caps while spinning up and cruising (property)', () => {
    const rng = mulberry32(88)
    for (let run = 0; run < 100; run++) {
      const vCap = 30 + rng() * 200
      const aCap = 100 + rng() * 2000
      const step = 1 / (30 + rng() * 120)
      let value = rng() * 255
      let velocity = 0
      const target = rng() * 255
      for (let i = 0; i < 300; i++) {
        const out = stepJointAxis(value, velocity, target, step, vCap, aCap, 0, 255)
        const arrived = out.velocity === 0 && Math.abs(out.value - target) < 1e-9
        expect(Math.abs(out.velocity)).toBeLessThanOrEqual(vCap + 1e-9)
        expect(Math.abs(out.value - value)).toBeLessThanOrEqual(vCap * step + 1e-9)
        if (!arrived) {
          expect(Math.abs(out.velocity - velocity)).toBeLessThanOrEqual(aCap * step + 1e-9)
        }
        value = out.value
        velocity = out.velocity
      }
    }
  })

  it('reaches any target in finite time and stays there (convergence)', () => {
    let value = 0
    let velocity = 0
    for (let i = 0; i < 2000; i++) {
      const out = stepJointAxis(value, velocity, 200, dt, vmax, amax, 0, 255)
      value = out.value
      velocity = out.velocity
    }
    expect(value).toBe(200)
    expect(velocity).toBe(0)
  })

  it.fails('BUG-U4-19: braking is limited by the acceleration cap (no instant stop from cruise speed)', () => {
    // The controller never plans a deceleration ramp: it cruises at vmax and then
    // snaps to the target with velocity 0 on the arrival tick, i.e. a velocity
    // change of vmax in one tick (~19x the 472 DMX/s^2 pan limit at 90 Hz).
    const cal = initMoverCalibration()
    const vCap = degLimitsToDmxPerSec(210, cal.pan, 540)
    const aCap = degAccelToDmxPerSec2(1000, cal.pan, 540)
    let value = 128
    let velocity = 0
    for (let i = 0; i < 300; i++) {
      const out = stepJointAxis(value, velocity, 220, dt, vCap, aCap, 0, 255)
      expect(Math.abs(out.velocity - velocity)).toBeLessThanOrEqual(aCap * dt + 1e-9)
      value = out.value
      velocity = out.velocity
    }
  })
})

describe('stepMoverJointMotion', () => {
  const cal = initMoverCalibration()
  const DT_MS = 1000 / 90
  let now: number

  beforeEach(() => {
    resetMoverJointMotionState()
    now = 1000
  })

  function step(
    ideal: { pan: number; tilt: number },
    over: Partial<Parameters<typeof stepMoverJointMotion>[0]> = {}
  ) {
    const out = stepMoverJointMotion({
      motionKey: 'k',
      idealPanDmx: ideal.pan,
      idealTiltDmx: ideal.tilt,
      dtMs: DT_MS,
      panCalibration: cal.pan,
      tiltCalibration: cal.tilt,
      useFixedDt: true,
      nowMs: now,
      ...over,
    })
    now += DT_MS
    return out
  }

  /** Seed at (pan,tilt), then run toward the target and record the per-tick outputs. */
  function run(from: { pan: number; tilt: number }, to: { pan: number; tilt: number }, ticks: number) {
    step(from)
    const outs = []
    for (let i = 0; i < ticks; i++) outs.push(step(to))
    return outs
  }

  it('the first sample for a key starts at the ideal position (no slew from nowhere)', () => {
    const out = step({ pan: 200, tilt: 40 })
    expect(out.panDmx).toBe(200)
    expect(out.tiltDmx).toBe(40)
  })

  it('an empty motion key bypasses smoothing: rounded ideal, fine off', () => {
    const out = stepMoverJointMotion({ motionKey: '', idealPanDmx: 100.4, idealTiltDmx: 100.6, dtMs: 11, nowMs: 1000 })
    expect(out).toEqual({ panDmx: 100, tiltDmx: 101, panFineEnabled: false, tiltFineEnabled: false })
  })

  it('clamps and repairs the ideal to 0..255', () => {
    const out = stepMoverJointMotion({ motionKey: '', idealPanDmx: -40, idealTiltDmx: NaN, dtMs: 11, nowMs: 1000 })
    expect(out.panDmx).toBe(0)
    expect(out.tiltDmx).toBe(128)
  })

  it('pan respects the 210 deg/s limit (about 99 DMX/s at the default range)', () => {
    const vmax = degLimitsToDmxPerSec(210, cal.pan, 540)
    const outs = run({ pan: 20, tilt: 128 }, { pan: 240, tilt: 128 }, 90)
    // Over any window the output cannot travel faster than vmax (+1 DMX of integer rounding at each end).
    for (let start = 0; start + 9 < outs.length; start += 3) {
      const travelled = Math.abs((outs[start + 9].panDmx as number) - (outs[start].panDmx as number))
      expect(travelled).toBeLessThanOrEqual(vmax * (9 * DT_MS / 1000) + 1.001)
    }
    expect(lastOf(outs)!.panDmx).toBeGreaterThan(100)
    expect(lastOf(outs)!.panDmx).toBeLessThan(240)
  })

  it('tilt respects the 150 deg/s limit (about 142 DMX/s at the default range)', () => {
    const vmax = degLimitsToDmxPerSec(150, cal.tilt, 270)
    const outs = run({ pan: 128, tilt: 20 }, { pan: 128, tilt: 240 }, 60)
    for (let start = 0; start + 9 < outs.length; start += 3) {
      const travelled = Math.abs((outs[start + 9].tiltDmx as number) - (outs[start].tiltDmx as number))
      expect(travelled).toBeLessThanOrEqual(vmax * (9 * DT_MS / 1000) + 1.001)
    }
  })

  it('pan accelerates no faster than 1000 deg/s^2 from rest', () => {
    const amax = degAccelToDmxPerSec2(1000, cal.pan, 540)
    const outs = run({ pan: 20, tilt: 128 }, { pan: 240, tilt: 128 }, 30)
    // After t seconds from rest the distance covered is at most a t^2 / 2.
    for (let i = 1; i <= outs.length; i++) {
      const t = (i * DT_MS) / 1000
      const travelled = (outs[i - 1].panDmx as number) - 20
      // Discrete (Euler) integration adds amax*dt*t/2; +1 DMX for output rounding.
      expect(travelled).toBeLessThanOrEqual((amax * (t * t + (DT_MS / 1000) * t)) / 2 + 1.001)
    }
  })

  it('tilt accelerates no faster than 800 deg/s^2 from rest', () => {
    const amax = degAccelToDmxPerSec2(800, cal.tilt, 270)
    const outs = run({ pan: 128, tilt: 20 }, { pan: 128, tilt: 240 }, 30)
    for (let i = 1; i <= outs.length; i++) {
      const t = (i * DT_MS) / 1000
      const travelled = (outs[i - 1].tiltDmx as number) - 20
      expect(travelled).toBeLessThanOrEqual((amax * (t * t + (DT_MS / 1000) * t)) / 2 + 1.001)
    }
  })

  it('pan and tilt move independently (a pure pan move leaves tilt alone)', () => {
    const outs = run({ pan: 20, tilt: 128 }, { pan: 240, tilt: 128 }, 40)
    for (const out of outs) expect(out.tiltDmx).toBe(128)
  })

  it('arrives at the target and then holds it', () => {
    const outs = run({ pan: 128, tilt: 128 }, { pan: 220, tilt: 60 }, 200)
    const last = lastOf(outs)!
    expect(last.panDmx).toBe(220)
    expect(last.tiltDmx).toBe(60)
    for (const out of outs.slice(-20)) {
      expect(out.panDmx).toBe(220)
      expect(out.tiltDmx).toBe(60)
    }
  })

  it('a 90-degree pan sweep takes roughly distance / vmax (about one second) to arrive', () => {
    const outs = run({ pan: 128, tilt: 128 }, { pan: 220, tilt: 128 }, 300)
    const arrival = outs.findIndex((out) => out.panDmx === 220) + 1
    const seconds = (arrival * DT_MS) / 1000
    expect(seconds).toBeGreaterThan(0.9)
    expect(seconds).toBeLessThan(1.5)
  })

  it('fine channels stay off while travelling and switch on near the target when settled', () => {
    const outs = run({ pan: 128, tilt: 128 }, { pan: 220, tilt: 128 }, 200)
    const travelling = outs.slice(10, 60)
    for (const out of travelling) expect(out.panFineEnabled).toBe(false)
    expect(lastOf(outs)!.panFineEnabled).toBe(true)
  })

  it('travelling output is whole DMX; settled fine output is a multiple of 1/64', () => {
    const outs = run({ pan: 128, tilt: 128 }, { pan: 220.3, tilt: 128 }, 220)
    for (const out of outs.slice(5, 60)) {
      if (!out.panFineEnabled) expect(Number.isInteger(out.panDmx)).toBe(true)
    }
    const settled = lastOf(outs)!
    expect(settled.panFineEnabled).toBe(true)
    expect(((settled.panDmx as number) * 64) % 1).toBeCloseTo(0, 9)
    expect(settled.panDmx as number).toBeCloseTo(220.3, 1)
  })

  it('ignores target jitter inside the 0.05 DMX deadband', () => {
    const settle = lastOf(run({ pan: 128, tilt: 128 }, { pan: 160, tilt: 128 }, 200))!
    const wobble = step({ pan: 160.04, tilt: 128 })
    expect(wobble.panDmx).toBe(settle.panDmx)
  })

  it('a new target mid-move reverses without exceeding the speed cap', () => {
    const vmax = degLimitsToDmxPerSec(210, cal.pan, 540)
    step({ pan: 20, tilt: 128 })
    const positions: number[] = []
    for (let i = 0; i < 40; i++) positions.push(step({ pan: 240, tilt: 128 }).panDmx as number)
    for (let i = 0; i < 40; i++) positions.push(step({ pan: 20, tilt: 128 }).panDmx as number)
    for (let i = 9; i < positions.length; i++) {
      expect(Math.abs(positions[i] - positions[i - 9])).toBeLessThanOrEqual(vmax * (9 * DT_MS / 1000) + 1.001)
    }
    const peakIndex = positions.indexOf(Math.max(...positions))
    expect(peakIndex).toBeGreaterThan(30)
    expect(lastOf(positions)!).toBeLessThan(Math.max(...positions))
  })

  it('motion keys are independent', () => {
    stepMoverJointMotion({ motionKey: 'a', idealPanDmx: 10, idealTiltDmx: 10, dtMs: DT_MS, useFixedDt: true, nowMs: now })
    stepMoverJointMotion({ motionKey: 'b', idealPanDmx: 240, idealTiltDmx: 240, dtMs: DT_MS, useFixedDt: true, nowMs: now })
    const a = stepMoverJointMotion({ motionKey: 'a', idealPanDmx: 11, idealTiltDmx: 10, dtMs: DT_MS, useFixedDt: true, nowMs: now + DT_MS })
    const b = stepMoverJointMotion({ motionKey: 'b', idealPanDmx: 240, idealTiltDmx: 240, dtMs: DT_MS, useFixedDt: true, nowMs: now + DT_MS })
    expect(a.panDmx).toBeLessThan(20)
    expect(b.panDmx).toBe(240)
  })

  it('resetMoverJointMotionState forgets positions so the next sample starts at the ideal', () => {
    run({ pan: 20, tilt: 128 }, { pan: 240, tilt: 128 }, 10)
    resetMoverJointMotionState()
    const out = step({ pan: 240, tilt: 128 })
    expect(out.panDmx).toBe(240)
  })

  it('without useFixedDt, wall-clock gaps are used but capped at 0.12 s per step', () => {
    const vmax = degLimitsToDmxPerSec(210, cal.pan, 540)
    stepMoverJointMotion({ motionKey: 'gap', idealPanDmx: 20, idealTiltDmx: 128, dtMs: 11, nowMs: 5000 })
    // 5 s stall before the next sample: it must not teleport.
    const out = stepMoverJointMotion({ motionKey: 'gap', idealPanDmx: 240, idealTiltDmx: 128, dtMs: 11, nowMs: 10000 })
    expect(Math.abs((out.panDmx as number) - 20)).toBeLessThanOrEqual(vmax * 0.12 + 1)
  })

  it('state not touched for more than 15 s is dropped, so a stale key re-seeds at the ideal', () => {
    // The sweep runs at most once a second on the nowMs timeline, so keep every
    // test on one injected clock (real Date.now() would park the throttle in the future).
    stepMoverJointMotion({ motionKey: 'stale', idealPanDmx: 20, idealTiltDmx: 128, dtMs: 11, nowMs: 10_000_000, useFixedDt: true })
    const out = stepMoverJointMotion({ motionKey: 'stale', idealPanDmx: 240, idealTiltDmx: 128, dtMs: 11, nowMs: 10_030_000, useFixedDt: true })
    expect(out.panDmx).toBe(240)
  })

  it('always returns in-range DMX and finite velocities for random walks (property)', () => {
    const rng = mulberry32(31)
    for (let runIndex = 0; runIndex < 20; runIndex++) {
      resetMoverJointMotionState()
      const custom = initMoverCalibration()
      custom.pan.rangeDeg = 90 + rng() * 900
      custom.tilt.rangeDeg = 90 + rng() * 400
      let target = { pan: rng() * 255, tilt: rng() * 255 }
      let t = 1000
      for (let i = 0; i < 400; i++) {
        if (rng() < 0.05) target = { pan: rng() * 300 - 20, tilt: rng() * 300 - 20 }
        const out = stepMoverJointMotion({
          motionKey: `walk-${runIndex}`,
          idealPanDmx: target.pan,
          idealTiltDmx: target.tilt,
          dtMs: 5 + rng() * 30,
          panCalibration: custom.pan,
          tiltCalibration: custom.tilt,
          useFixedDt: true,
          nowMs: t,
        })
        t += 11
        for (const dmx of [out.panDmx as number, out.tiltDmx as number]) {
          expect(Number.isFinite(dmx)).toBe(true)
          expect(dmx).toBeGreaterThanOrEqual(0)
          expect(dmx).toBeLessThanOrEqual(255)
        }
      }
    }
  })
})
