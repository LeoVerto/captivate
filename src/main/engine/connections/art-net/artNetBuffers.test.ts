import { beforeEach, describe, expect, it, vi } from 'vitest'
import { mulberry32 } from 'test/helpers/determinism'

const ipState = vi.hoisted(() => ({
  ip: Buffer.from([10, 0, 0, 2]) as Buffer | null,
  mac: Buffer.from([1, 2, 3, 4, 5, 6]) as Buffer | null,
}))

vi.mock('../ipUtil', () => ({
  get thisIpBuffer() {
    return ipState.ip
  },
  get thisMacBuffer() {
    return ipState.mac
  },
  toIpBuffer: () => null,
}))

import {
  artDmxBuffer,
  artPollBuffer,
  artPollReplyBuffer,
  createArtDmxPacketBuffer,
  writeArtDmxPacket,
} from './artNetBuffers'
import { ARTNET_PORT } from './constants'

const HEADER_LEN = 18

function universeOf(value: number): number[] {
  return new Array<number>(512).fill(value)
}

describe('createArtDmxPacketBuffer (ArtDmx header)', () => {
  it('starts with the Art-Net ID "Art-Net\\0"', () => {
    const p = createArtDmxPacketBuffer(0)
    expect(p.subarray(0, 8)).toEqual(Buffer.from('Art-Net\0', 'ascii'))
    expect(p[7]).toBe(0)
  })

  it('has OpCode 0x5000 sent low byte first (little-endian)', () => {
    const p = createArtDmxPacketBuffer(0)
    expect(p[8]).toBe(0x00)
    expect(p[9]).toBe(0x50)
    expect(p.readUInt16LE(8)).toBe(0x5000)
  })

  it('has protocol version 14, high byte first', () => {
    const p = createArtDmxPacketBuffer(0)
    expect(p.readUInt16BE(10)).toBe(14)
  })

  it('declares a 512-byte payload, big-endian, even and <= 512', () => {
    const p = createArtDmxPacketBuffer(0)
    const length = p.readUInt16BE(16)
    expect(length).toBe(512)
    expect(length % 2).toBe(0)
    expect(length).toBeLessThanOrEqual(512)
    expect(p.length).toBe(HEADER_LEN + length)
  })

  it('starts with sequence 0 (disabled) and physical port 0', () => {
    const p = createArtDmxPacketBuffer(3)
    expect(p[12]).toBe(0)
    expect(p[13]).toBe(0)
  })

  it('encodes universe indexes 0..15 (the app maximum) in SubUni with Net 0', () => {
    for (let universe = 0; universe < 16; universe++) {
      const p = createArtDmxPacketBuffer(universe)
      expect(p[14]).toBe(universe)
      expect(p[15]).toBe(0)
    }
  })

  it('encodes the 15-bit port address across Net/Sub-Net/Universe up to 255', () => {
    const p = createArtDmxPacketBuffer(255)
    expect(p[14]).toBe(0xff)
    expect(p[15]).toBe(0)
  })

  // Art-Net 15-bit port address: Net (7 bits) is byte 15, SubUni (8 bits) is byte 14.
  it.fails('BUG-C6: port addresses above 255 carry into the Net byte instead of wrapping', () => {
    const p = createArtDmxPacketBuffer(256)
    expect(p[14]).toBe(0)
    expect(p[15]).toBe(1)
  })

  it.fails('BUG-C6: port address 0x1234 keeps Net=0x12 and SubUni=0x34', () => {
    const p = createArtDmxPacketBuffer(0x1234)
    expect(p[14]).toBe(0x34)
    expect(p[15]).toBe(0x12)
  })
})

describe('writeArtDmxPacket', () => {
  it('writes the sequence number to byte 12', () => {
    const p = createArtDmxPacketBuffer(0)
    for (const seq of [1, 2, 127, 254, 255]) {
      writeArtDmxPacket(p, universeOf(0), seq)
      expect(p[12]).toBe(seq)
    }
  })

  it('keeps 0 as "sequence disabled"', () => {
    const p = createArtDmxPacketBuffer(0)
    writeArtDmxPacket(p, universeOf(0), 0)
    expect(p[12]).toBe(0)
  })

  it('copies the 512 channels after the header in order', () => {
    const p = createArtDmxPacketBuffer(0)
    const u = Array.from({ length: 512 }, (_, i) => i % 256)
    writeArtDmxPacket(p, u, 1)
    for (let i = 0; i < 512; i++) expect(p[HEADER_LEN + i]).toBe(i % 256)
  })

  it('rounds, clamps and zeroes non-finite values (every byte is an integer 0..255)', () => {
    const p = createArtDmxPacketBuffer(0)
    const u = universeOf(0)
    u[0] = 127.4
    u[1] = 127.5
    u[2] = -20
    u[3] = 300
    u[4] = Number.NaN
    u[5] = Number.POSITIVE_INFINITY
    u[6] = Number.NEGATIVE_INFINITY
    u[7] = 255
    u[8] = 254.6
    u[9] = 0.4
    writeArtDmxPacket(p, u, 1)
    expect(Array.from(p.subarray(HEADER_LEN, HEADER_LEN + 10))).toEqual([
      127, 128, 0, 255, 0, 0, 0, 255, 255, 0,
    ])
  })

  it('zero-pads a short universe and clears stale data from earlier frames', () => {
    const p = createArtDmxPacketBuffer(0)
    writeArtDmxPacket(p, universeOf(200), 1)
    writeArtDmxPacket(p, [9, 8, 7], 2)
    expect(Array.from(p.subarray(HEADER_LEN, HEADER_LEN + 4))).toEqual([9, 8, 7, 0])
    expect(p.subarray(HEADER_LEN + 3).every((b) => b === 0)).toBe(true)
  })

  it('ignores channels beyond 512 and never grows the packet', () => {
    const p = createArtDmxPacketBuffer(0)
    const before = p.length
    writeArtDmxPacket(p, new Array<number>(600).fill(77), 1)
    expect(p.length).toBe(before)
    expect(p[HEADER_LEN + 511]).toBe(77)
  })

  it('does not disturb the header when writing channels', () => {
    const p = createArtDmxPacketBuffer(5)
    const header = Buffer.from(p.subarray(0, 12))
    writeArtDmxPacket(p, universeOf(255), 9)
    expect(p.subarray(0, 12)).toEqual(header)
    expect(p[14]).toBe(5)
    expect(p.readUInt16BE(16)).toBe(512)
  })

  it('produces only integer bytes 0..255 for random input (seeded)', () => {
    const rng = mulberry32(99)
    const p = createArtDmxPacketBuffer(0)
    const specials = [Number.NaN, Infinity, -Infinity, -1, 256, 1e9, -1e9]
    for (let round = 0; round < 50; round++) {
      const u = Array.from({ length: 512 }, () => {
        const r = rng()
        return r < 0.1 ? specials[Math.floor(rng() * specials.length)] : rng() * 400 - 70
      })
      writeArtDmxPacket(p, u, (round % 255) + 1)
      for (let i = 0; i < 512; i++) {
        const b = p[HEADER_LEN + i]
        expect(Number.isInteger(b)).toBe(true)
        expect(b).toBeGreaterThanOrEqual(0)
        expect(b).toBeLessThanOrEqual(255)
        const raw = u[i]
        if (Number.isFinite(raw)) {
          expect(b).toBe(Math.min(255, Math.max(0, Math.round(raw))))
        } else {
          expect(b).toBe(0)
        }
      }
    }
  })
})

describe('artDmxBuffer', () => {
  it('builds a complete packet for a universe index', () => {
    const p = artDmxBuffer([1, 2, 3], 4)
    expect(p.length).toBe(530)
    expect(p[14]).toBe(4)
    expect(p[12]).toBe(0)
    expect(Array.from(p.subarray(HEADER_LEN, HEADER_LEN + 4))).toEqual([1, 2, 3, 0])
  })
})

describe('artPollBuffer', () => {
  it('is a 14-byte ArtPoll with OpCode 0x2000 and protocol 14', () => {
    const p = artPollBuffer()
    expect(p.subarray(0, 8)).toEqual(Buffer.from('Art-Net\0', 'ascii'))
    expect(p.readUInt16LE(8)).toBe(0x2000)
    expect(p.readUInt16BE(10)).toBe(14)
    expect(p.length).toBe(14)
  })
})

describe('artPollReplyBuffer', () => {
  beforeEach(() => {
    ipState.ip = Buffer.from([10, 0, 0, 2])
    ipState.mac = Buffer.from([1, 2, 3, 4, 5, 6])
  })

  it('returns null without a local IP or MAC', () => {
    ipState.ip = null
    expect(artPollReplyBuffer()).toBeNull()
    ipState.ip = Buffer.from([10, 0, 0, 2])
    ipState.mac = null
    expect(artPollReplyBuffer()).toBeNull()
  })

  it('has the Art-Net ID, OpCode 0x2100 and our IP', () => {
    const p = artPollReplyBuffer()!
    expect(p.subarray(0, 8)).toEqual(Buffer.from('Art-Net\0', 'ascii'))
    expect(p.readUInt16LE(8)).toBe(0x2100)
    expect(Array.from(p.subarray(10, 14))).toEqual([10, 0, 0, 2])
  })

  // ArtPollReply: bytes 14-15 are the UDP port, low byte first (0x36 0x19).
  // The builder puts the 16-bit port into a one-byte array slot, so it is
  // truncated to 0x36 and every later field is shifted by one byte.
  it.fails('BUG-U1-01: ArtPollReply reports UDP port 6454 as two little-endian bytes', () => {
    const p = artPollReplyBuffer()!
    expect(p.readUInt16LE(14)).toBe(ARTNET_PORT)
  })

  it.fails('BUG-U1-01: ArtPollReply PortName field starts at byte 26', () => {
    const p = artPollReplyBuffer()!
    expect(p.subarray(26, 30).toString('ascii')).toBe('Port')
  })

  it.fails('BUG-U1-01: ArtPollReply is at least 207 bytes with Style at byte 200', () => {
    const p = artPollReplyBuffer()!
    expect(p.length).toBeGreaterThanOrEqual(207)
    expect(p[200]).toBe(0x01)
  })

  it('names the node "Captivate 2" as a controller', () => {
    const p = artPollReplyBuffer()!
    expect(p.includes(Buffer.from('Captivate 2\0', 'ascii'))).toBe(true)
    // Style = StController (0x01) is the final byte as built.
    expect(p[p.length - 1]).toBe(0x01)
  })
})
