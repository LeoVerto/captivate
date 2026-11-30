import { describe, expect, it, vi } from 'vitest'
import {
  REMOTE_CONTROL_DEFAULT_PORT,
  REMOTE_CONTROL_MAX_PORT,
  REMOTE_CONTROL_MIN_PORT,
  clampRemotePort,
  defaultRemoteControlSettings,
  generateRemotePin,
  isRemoteDispatchAllowed,
  isRemoteUserCommandAllowed,
} from './remoteControl'
import { mulberry32, seedRandom } from 'test/helpers/determinism'

describe('generateRemotePin', () => {
  it('is always exactly 6 digits (no leading zero, never 5 or 7 digits)', () => {
    const rng = mulberry32(1234)
    for (let i = 0; i < 20000; i++) {
      vi.spyOn(Math, 'random').mockReturnValueOnce(rng())
      expect(generateRemotePin()).toMatch(/^[1-9][0-9]{5}$/)
    }
  })

  it('covers the boundaries of Math.random()', () => {
    vi.spyOn(Math, 'random').mockReturnValueOnce(0)
    expect(generateRemotePin()).toBe('100000')
    vi.spyOn(Math, 'random').mockReturnValueOnce(0.9999999999999999)
    expect(generateRemotePin()).toBe('999999')
  })

  it('uses Math.random: the PIN is predictable, not cryptographically random (FINDING U5-F2)', () => {
    // Characterisation: with a seeded Math.random the PIN is reproducible, which a CSPRNG would not be.
    seedRandom(7)
    const a = generateRemotePin()
    seedRandom(7)
    expect(generateRemotePin()).toBe(a)
  })

  it('spreads PINs evenly over the 900000 values (leading digits 1-9 each about 11 %)', () => {
    const rng = mulberry32(42)
    const counts = new Array(10).fill(0)
    const N = 90000
    for (let i = 0; i < N; i++) {
      vi.spyOn(Math, 'random').mockReturnValueOnce(rng())
      counts[Number(generateRemotePin()[0])]++
    }
    expect(counts[0]).toBe(0)
    for (let d = 1; d <= 9; d++) {
      expect(counts[d] / N).toBeGreaterThan(0.1)
      expect(counts[d] / N).toBeLessThan(0.122)
    }
  })

  it('defaultRemoteControlSettings is off, on the default port, with a fresh 6-digit pin', () => {
    const s = defaultRemoteControlSettings()
    expect(s.enabled).toBe(false)
    expect(s.port).toBe(REMOTE_CONTROL_DEFAULT_PORT)
    expect(s.pin).toMatch(/^\d{6}$/)
  })
})

describe('clampRemotePort', () => {
  it('keeps valid ports and rounds fractions', () => {
    expect(clampRemotePort(8765)).toBe(8765)
    expect(clampRemotePort(8765.4)).toBe(8765)
  })

  it('clamps into 1024..65535', () => {
    expect(clampRemotePort(1)).toBe(REMOTE_CONTROL_MIN_PORT)
    expect(clampRemotePort(80)).toBe(REMOTE_CONTROL_MIN_PORT)
    expect(clampRemotePort(70000)).toBe(REMOTE_CONTROL_MAX_PORT)
    expect(clampRemotePort(-5)).toBe(REMOTE_CONTROL_MIN_PORT)
  })

  it('falls back to the default for NaN / Infinity', () => {
    expect(clampRemotePort(NaN)).toBe(REMOTE_CONTROL_DEFAULT_PORT)
    expect(clampRemotePort(Infinity)).toBe(REMOTE_CONTROL_DEFAULT_PORT)
  })
})

describe('isRemoteDispatchAllowed', () => {
  it('rejects malformed actions', () => {
    for (const a of [null, undefined, 1, 'x', [], {}, { type: '' }, { type: 7 }, { type: null }]) {
      expect(isRemoteDispatchAllowed(a)).toBe(false)
    }
  })

  it('allows scenes/*, shared gui and mixer actions', () => {
    expect(isRemoteDispatchAllowed({ type: 'scenes/setMaster', payload: 0.5 })).toBe(true)
    expect(isRemoteDispatchAllowed({ type: 'gui/setBlackout', payload: true })).toBe(true)
    expect(isRemoteDispatchAllowed({ type: 'mixer/setOverwrite', payload: {} })).toBe(true)
  })

  it('rejects dmx/, redux internals, local gui, store resets and unknown prefixes', () => {
    for (const type of [
      'dmx/removeFixture',
      '@@INIT',
      '@@redux/anything',
      'gui/setActivePage',
      'gui/toggleVideoEnabled',
      'gui/pushStatusMessage',
      'reset-state',
      'apply-save',
      'unknown/x',
      'gui/setSomethingNew',
    ]) {
      expect(isRemoteDispatchAllowed({ type }), type).toBe(false)
    }
  })

  it('does not allow a type that merely contains the allowed prefix', () => {
    expect(isRemoteDispatchAllowed({ type: 'x/scenes/setMaster' })).toBe(false)
    expect(isRemoteDispatchAllowed({ type: 'dmx/scenes/x' })).toBe(false)
  })
})

describe('isRemoteUserCommandAllowed', () => {
  it('allows tempo/transport commands only', () => {
    for (const type of ['SetLinkEnabled', 'IncrementTempo', 'EnableStartStopSync', 'SetIsPlaying', 'SetBPM', 'TapTempo']) {
      expect(isRemoteUserCommandAllowed({ type } as never), type).toBe(true)
    }
    for (const type of ['Quit', 'SetOscPort', 'Anything']) {
      expect(isRemoteUserCommandAllowed({ type } as never), type).toBe(false)
    }
  })

  it('rejects null/undefined/non-object/typeless commands', () => {
    for (const c of [null, undefined, 'SetBPM', 5, {}, { type: 3 }]) {
      expect(isRemoteUserCommandAllowed(c as never)).toBe(false)
    }
  })
})
