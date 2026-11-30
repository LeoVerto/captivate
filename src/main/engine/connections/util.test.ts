import { describe, expect, it } from 'vitest'
import { getUniverseBuffer, nullTerminatedStringPadded } from './util'
import { mulberry32 } from 'test/helpers/determinism'

describe('getUniverseBuffer', () => {
  it('always returns exactly 512 bytes', () => {
    expect(getUniverseBuffer([]).length).toBe(512)
    expect(getUniverseBuffer([1, 2, 3]).length).toBe(512)
    expect(getUniverseBuffer(new Array<number>(700).fill(5)).length).toBe(512)
  })

  it('copies values in order and zero-pads short universes', () => {
    const b = getUniverseBuffer([10, 20, 30])
    expect(Array.from(b.subarray(0, 4))).toEqual([10, 20, 30, 0])
    expect(b.subarray(3).every((v) => v === 0)).toBe(true)
  })

  it('rounds, clamps and zeroes non-finite values', () => {
    const b = getUniverseBuffer([
      0.49, 0.5, 254.5, 255.4, 999, -1, Number.NaN, Infinity, -Infinity,
    ])
    expect(Array.from(b.subarray(0, 9))).toEqual([0, 1, 255, 255, 255, 0, 0, 0, 0])
  })

  it('maps random inputs to integer bytes in 0..255', () => {
    const rng = mulberry32(5)
    const u = Array.from({ length: 512 }, () => rng() * 1000 - 300)
    const b = getUniverseBuffer(u)
    for (let i = 0; i < 512; i++) {
      expect(b[i]).toBe(Math.min(255, Math.max(0, Math.round(u[i]))))
    }
  })
})

describe('nullTerminatedStringPadded', () => {
  it('appends a single NUL when no length is given', () => {
    expect(nullTerminatedStringPadded('abc')).toEqual(Buffer.from('abc\0', 'ascii'))
  })

  it('pads with NULs to the requested total length', () => {
    const b = nullTerminatedStringPadded('Port', 18)!
    expect(b.length).toBe(18)
    expect(b.subarray(0, 4).toString('ascii')).toBe('Port')
    expect(b.subarray(4).every((v) => v === 0)).toBe(true)
  })

  it('returns null when the string leaves no room for the terminator', () => {
    expect(nullTerminatedStringPadded('abcd', 4)).toBeNull()
    expect(nullTerminatedStringPadded('abcde', 4)).toBeNull()
    expect(nullTerminatedStringPadded('abc', 4)!.length).toBe(4)
  })
})
