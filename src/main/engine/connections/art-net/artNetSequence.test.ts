/**
 * ArtDmx sequence numbers and port addresses as ArtNetManager emits them.
 * dgram is faked: no sockets, no traffic.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const sent = vi.hoisted(
  () => [] as Array<{ packet: Buffer; port: number; ip: string }>
)

vi.mock('node:dgram', () => {
  const createSocket = () => ({
    send: (packet: Buffer, port: number, ip: string, cb?: (err: Error | null) => void) => {
      // copy: the manager reuses (mutates) one buffer per universe
      sent.push({ packet: Buffer.from(packet), port, ip })
      cb?.(null)
    },
    close: () => {},
  })
  return { default: { createSocket }, createSocket }
})

import { ArtNetManager } from './ArtNetManager'
import { ARTNET_PORT, DMX_PERIOD_MS } from './constants'
import type { EngineContext } from 'main/engine/engineContext'

function context(opts: { universes?: number; ip?: string; routing?: Record<number, string> } = {}) {
  const universeCount = opts.universes ?? 1
  const dmxOutByUniverse = Array.from({ length: universeCount }, (_, i) =>
    new Array<number>(512).fill(i + 1)
  )
  const ctx = {
    controlState: () => ({
      control: {
        device: {
          connectable: { artNet: [opts.ip ?? '10.0.0.5'] },
          connectionSettings: { artNetIpByUniverse: opts.routing ?? {} },
        },
      },
    }),
    realtimeState: () => ({ dmxOutByUniverse, dmxOut: dmxOutByUniverse[0] }),
  } as unknown as EngineContext
  return ctx
}

beforeEach(() => {
  vi.useFakeTimers()
  sent.length = 0
})

afterEach(() => {
  vi.useRealTimers()
})

describe('ArtNetManager framing', () => {
  it('sends ArtDmx to port 6454 about 44 times a second', () => {
    const manager = new ArtNetManager(context())
    vi.advanceTimersByTime(1000)
    manager.destroy()
    expect(sent.length).toBeGreaterThanOrEqual(43)
    expect(sent.length).toBeLessThanOrEqual(45)
    expect(sent.every((s) => s.port === ARTNET_PORT && s.ip === '10.0.0.5')).toBe(true)
    expect(sent[0].packet.subarray(0, 8)).toEqual(Buffer.from('Art-Net\0', 'ascii'))
    expect(DMX_PERIOD_MS).toBeCloseTo(1000 / 44, 9)
  })

  it('numbers frames 1..255 and wraps back to 1, never emitting 0 (which disables sequencing)', () => {
    const manager = new ArtNetManager(context())
    vi.advanceTimersByTime(Math.ceil(DMX_PERIOD_MS * 600))
    manager.destroy()
    const seq = sent.map((s) => s.packet[12])
    expect(seq.length).toBeGreaterThanOrEqual(255 + 10)
    expect(seq[0]).toBe(1)
    expect(seq[254]).toBe(255)
    expect(seq[255]).toBe(1)
    expect(seq.includes(0)).toBe(false)
    for (let i = 1; i < seq.length; i++) {
      expect(seq[i]).toBe(seq[i - 1] === 255 ? 1 : seq[i - 1] + 1)
    }
  })

  it('uses one sequence number per frame across universes and encodes each universe address', () => {
    const manager = new ArtNetManager(context({ universes: 3 }))
    vi.advanceTimersByTime(Math.ceil(DMX_PERIOD_MS) + 1)
    manager.destroy()
    expect(sent.length).toBe(3)
    expect(sent.map((s) => s.packet[14])).toEqual([0, 1, 2])
    expect(new Set(sent.map((s) => s.packet[12])).size).toBe(1)
    expect(sent.map((s) => s.packet[18])).toEqual([1, 2, 3])
    for (const s of sent) {
      expect(s.packet.length).toBe(530)
      expect(s.packet.readUInt16BE(16)).toBe(512)
    }
  })

  it('routes universes by IP, falls back to the first target, and skips invalid addresses', () => {
    const manager = new ArtNetManager(
      context({ universes: 3, ip: '10.0.0.5', routing: { 2: '10.0.0.9', 3: 'not-an-ip' } })
    )
    vi.advanceTimersByTime(Math.ceil(DMX_PERIOD_MS) + 1)
    manager.destroy()
    expect(sent.map((s) => s.ip)).toEqual(['10.0.0.5', '10.0.0.9'])
  })

  it('sends nothing without a target address', () => {
    const manager = new ArtNetManager(context({ ip: '  ' }))
    vi.advanceTimersByTime(500)
    manager.destroy()
    expect(sent).toHaveLength(0)
  })

  it('stops sending after destroy and releases its timer', () => {
    const manager = new ArtNetManager(context())
    vi.advanceTimersByTime(100)
    manager.destroy()
    const count = sent.length
    vi.advanceTimersByTime(1000)
    expect(sent.length).toBe(count)
    expect(vi.getTimerCount()).toBe(0)
    manager.destroy() // idempotent
  })
})
