import { describe, expect, it } from 'vitest'
import type { BaseColors } from '../../../shared/baseColors'
import { buildWledUdpPackets } from './udp_buffer'
import { mulberry32 } from 'test/helpers/determinism'

const DRGB = 2
const DRGBW = 3
const DNRGB = 4
const TIMEOUT = 15

function px(red: number, green: number, blue: number): BaseColors {
  return { red, green, blue }
}

function many(n: number, color: BaseColors = px(1, 0.5, 0)): BaseColors[] {
  return Array.from({ length: n }, () => ({ ...color }))
}

describe('buildWledUdpPackets: DRGB (WLED realtime protocol 2)', () => {
  it('lays out [2, timeout, R, G, B, ...] for rgb format', () => {
    const [p, ...rest] = buildWledUdpPackets([px(1, 0, 0), px(0, 1, 0), px(0, 0, 1)], 0, 'rgb')
    expect(rest).toHaveLength(0)
    expect(Array.from(p)).toEqual([DRGB, TIMEOUT, 255, 0, 0, 0, 255, 0, 0, 0, 255])
  })

  it('keeps a generous realtime timeout (WLED leaves realtime mode on silence)', () => {
    const [p] = buildWledUdpPackets(many(1), 0, 'rgb')
    expect(p[1]).toBeGreaterThanOrEqual(5)
    expect(p[1]).toBeLessThanOrEqual(255)
  })

  it('carries up to 490 LEDs in a single packet', () => {
    const packets = buildWledUdpPackets(many(490), 0, 'rgb')
    expect(packets).toHaveLength(1)
    expect(packets[0].length).toBe(2 + 490 * 3)
    expect(packets[0][0]).toBe(DRGB)
  })

  it('returns no packets for an empty colour list', () => {
    expect(buildWledUdpPackets([], 0, 'rgb')).toEqual([])
    expect(buildWledUdpPackets([], 0, 'rgbw')).toEqual([])
    expect(buildWledUdpPackets([], 0, 'auto')).toEqual([])
  })
})

describe('buildWledUdpPackets: DNRGB (protocol 4, indexed / large strings)', () => {
  it('splits more than 490 LEDs into 489-LED packets with a 16-bit start index', () => {
    const packets = buildWledUdpPackets(many(1000), 0, 'rgb')
    expect(packets.map((p) => p.length)).toEqual([4 + 489 * 3, 4 + 489 * 3, 4 + 22 * 3])
    const starts = packets.map((p) => (p[2] << 8) | p[3])
    expect(starts).toEqual([0, 489, 978])
    for (const p of packets) {
      expect(p[0]).toBe(DNRGB)
      expect(p[1]).toBe(TIMEOUT)
    }
  })

  it('uses DNRGB with the start offset for a non-zero start index (big-endian)', () => {
    const [p] = buildWledUdpPackets([px(1, 1, 1)], 0x1234, 'rgb')
    expect(Array.from(p)).toEqual([DNRGB, TIMEOUT, 0x12, 0x34, 255, 255, 255])
  })

  it('offsets every chunk by the start index', () => {
    const packets = buildWledUdpPackets(many(600), 300, 'rgb')
    expect(packets.map((p) => (p[2] << 8) | p[3])).toEqual([300, 789])
  })

  it('preserves the pixel order across chunks', () => {
    const colors = Array.from({ length: 700 }, (_, i) => px((i % 256) / 255, 0, 0))
    const packets = buildWledUdpPackets(colors, 0, 'rgb')
    let pixel = 0
    for (const p of packets) {
      for (let off = 4; off < p.length; off += 3) {
        expect(p[off]).toBe(pixel % 256)
        pixel++
      }
    }
    expect(pixel).toBe(700)
  })

  it('clamps negative or fractional start indexes', () => {
    expect(buildWledUdpPackets(many(1), -50, 'rgb')[0][0]).toBe(DRGB)
    const [p] = buildWledUdpPackets(many(1), 7.6, 'rgb')
    expect((p[2] << 8) | p[3]).toBe(8)
  })

  // The DNRGB start index is 16 bits. A start beyond 65535 must not silently
  // wrap onto the wrong pixels (pixel_start is allowed up to 1,000,000).
  it.fails('BUG-U1-02: a start index above 65535 does not wrap to a lower pixel', () => {
    const packets = buildWledUdpPackets(many(2), 70000, 'rgb')
    // 70000 is not representable in 16 bits, so any packet would address the
    // wrong pixels; the correct output is to send nothing for that range.
    const misaddressed = packets.filter((p) => ((p[2] << 8) | p[3]) !== 70000)
    expect(misaddressed).toHaveLength(0)
  })
})

describe('buildWledUdpPackets: DRGBW (protocol 3)', () => {
  it('lays out [3, timeout, R, G, B, W, ...] and derives W from min(R,G,B)', () => {
    const [p] = buildWledUdpPackets([px(1, 0.5, 0.25), px(0, 0, 0)], 0, 'rgbw')
    expect(p[0]).toBe(DRGBW)
    expect(p[1]).toBe(TIMEOUT)
    expect(p.length).toBe(2 + 2 * 4)
    expect(Array.from(p.subarray(2, 6))).toEqual([255, 128, 64, 64])
    expect(Array.from(p.subarray(6, 10))).toEqual([0, 0, 0, 0])
  })

  it('treats "auto" as rgbw', () => {
    const auto = buildWledUdpPackets(many(3), 0, 'auto')
    const rgbw = buildWledUdpPackets(many(3), 0, 'rgbw')
    expect(auto).toEqual(rgbw)
    expect(auto[0][0]).toBe(DRGBW)
  })

  it('treats an unknown format string as rgbw', () => {
    const odd = buildWledUdpPackets(many(2), 0, 'bogus' as never)
    expect(odd[0][0]).toBe(DRGBW)
  })

  it('carries up to 367 LEDs in a single packet', () => {
    const packets = buildWledUdpPackets(many(367), 0, 'rgbw')
    expect(packets).toHaveLength(1)
    expect(packets[0].length).toBe(2 + 367 * 4)
  })

  it('falls back to plain RGB beyond 367 LEDs (no white), since DNRGBW does not exist', () => {
    const small = buildWledUdpPackets(many(368), 0, 'rgbw')
    expect(small).toHaveLength(1)
    expect(small[0][0]).toBe(DRGB)
    expect(small[0].length).toBe(2 + 368 * 3)

    const big = buildWledUdpPackets(many(1000), 0, 'rgbw')
    expect(big[0][0]).toBe(DNRGB)
    expect(big.reduce((n, p) => n + (p.length - 4) / 3, 0)).toBe(1000)
  })

  it('falls back to indexed RGB for a non-zero start index', () => {
    const [p] = buildWledUdpPackets(many(2), 10, 'rgbw')
    expect(p[0]).toBe(DNRGB)
    expect((p[2] << 8) | p[3]).toBe(10)
  })
})

describe('buildWledUdpPackets: byte conversion', () => {
  it('rounds and clamps channel levels to integer bytes 0..255', () => {
    const [p] = buildWledUdpPackets(
      [px(2, -1, 0.5), px(Number.NaN, Infinity, -Infinity)],
      0,
      'rgb'
    )
    expect(Array.from(p.subarray(2))).toEqual([255, 0, 128, 0, 0, 0])
  })

  it('never emits a non-byte value for random colours (seeded)', () => {
    const rng = mulberry32(31)
    const colors = Array.from({ length: 1200 }, () => px(rng() * 3 - 1, rng() * 3 - 1, rng() * 3 - 1))
    for (const format of ['rgb', 'rgbw', 'auto'] as const) {
      for (const start of [0, 5]) {
        for (const p of buildWledUdpPackets(colors, start, format)) {
          for (const b of p) {
            expect(Number.isInteger(b)).toBe(true)
            expect(b).toBeGreaterThanOrEqual(0)
            expect(b).toBeLessThanOrEqual(255)
          }
        }
      }
    }
  })

  it('stays within a single UDP-friendly size (< 1500 bytes) per packet', () => {
    for (const format of ['rgb', 'rgbw'] as const) {
      for (const p of buildWledUdpPackets(many(3000), 0, format)) {
        expect(p.length).toBeLessThanOrEqual(1472)
      }
    }
  })
})
