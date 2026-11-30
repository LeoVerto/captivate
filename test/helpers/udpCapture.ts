/**
 * UDP capture for wire-level assertions (Art-Net 6454, WLED 21324, OSC, ...).
 *
 *   const cap = await startUdpCapture({ port: 6454, host: uniqueLoopbackHost() })
 *   // point the code under test at cap.host
 *   const packets = await cap.waitForCount(3)
 *   const dmx = decodeArtDmx(packets[0].data)
 *   await cap.close()
 *
 * Port 6454 is fixed by Art-Net (ArtNetManager always sends there), so parallel
 * test processes on one machine would collide on 127.0.0.1:6454. On
 * Linux the whole 127.0.0.0/8 block is loopback, so `uniqueLoopbackHost()` picks
 * a random 127.x.y.z address per capture. (macOS only routes 127.0.0.1 by
 * default; there it returns 127.0.0.1.)
 */
import { randomInt } from 'node:crypto'
import dgram from 'node:dgram'

export interface CapturedDatagram {
  data: Buffer
  from: { address: string; port: number }
  /** performance.now() at receipt. */
  atMs: number
}

export interface UdpCapture {
  readonly host: string
  readonly port: number
  /** All datagrams received so far (live array). */
  readonly packets: CapturedDatagram[]
  /** Resolve once at least `count` packets (optionally matching) have arrived. */
  waitForCount(
    count: number,
    options?: { timeoutMs?: number; match?: (p: CapturedDatagram) => boolean }
  ): Promise<CapturedDatagram[]>
  /** Resolve with the first packet (already received or future) matching `predicate`. */
  waitFor(
    predicate: (p: CapturedDatagram) => boolean,
    options?: { timeoutMs?: number }
  ): Promise<CapturedDatagram>
  clear(): void
  close(): Promise<void>
}

export function uniqueLoopbackHost(): string {
  if (process.platform !== 'linux') return '127.0.0.1'
  // crypto, not Math.random: tests may have seeded/mocked Math.random.
  const b = () => randomInt(1, 255)
  return `127.${b()}.${b()}.${b()}`
}

export async function startUdpCapture(
  options: { port?: number; host?: string } = {}
): Promise<UdpCapture> {
  const host = options.host ?? '127.0.0.1'
  const socket = dgram.createSocket({ type: 'udp4', reuseAddr: false })
  const packets: CapturedDatagram[] = []
  const waiters = new Set<() => void>()

  socket.on('message', (data, rinfo) => {
    packets.push({
      data: Buffer.from(data),
      from: { address: rinfo.address, port: rinfo.port },
      atMs: performance.now(),
    })
    for (const w of [...waiters]) w()
  })

  await new Promise<void>((resolve, reject) => {
    socket.once('error', reject)
    socket.bind(options.port ?? 0, host, () => {
      socket.off('error', reject)
      resolve()
    })
  })
  // Keep later socket errors from becoming uncaught exceptions.
  socket.on('error', () => {})

  const boundPort = socket.address().port
  let closed = false

  function waitUntil<T>(
    check: () => T | undefined,
    timeoutMs: number,
    describe: () => string
  ): Promise<T> {
    const immediate = check()
    if (immediate !== undefined) return Promise.resolve(immediate)
    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => {
        waiters.delete(onPacket)
        reject(new Error(`udpCapture ${host}:${boundPort}: timed out after ${timeoutMs}ms ${describe()}`))
      }, timeoutMs)
      const onPacket = () => {
        const value = check()
        if (value !== undefined) {
          clearTimeout(timer)
          waiters.delete(onPacket)
          resolve(value)
        }
      }
      waiters.add(onPacket)
    })
  }

  return {
    host,
    port: boundPort,
    packets,
    waitForCount(count, opts = {}) {
      const match = opts.match ?? (() => true)
      return waitUntil(
        () => {
          const matching = packets.filter(match)
          return matching.length >= count ? matching.slice(0, count) : undefined
        },
        opts.timeoutMs ?? 2000,
        () => `waiting for ${count} packets (got ${packets.filter(match).length})`
      )
    },
    waitFor(predicate, opts = {}) {
      return waitUntil(
        () => packets.find(predicate),
        opts.timeoutMs ?? 2000,
        () => `waiting for a matching packet (got ${packets.length} non-matching)`
      )
    },
    clear() {
      packets.length = 0
    },
    close() {
      if (closed) return Promise.resolve()
      closed = true
      waiters.clear()
      return new Promise<void>((resolve) => {
        try {
          socket.close(() => resolve())
        } catch {
          resolve() // already closed elsewhere (e.g. trackHandles().disposeAll())
        }
      })
    },
  }
}

// ---------------------------------------------------------------------------
// Art-Net
// ---------------------------------------------------------------------------

export const ARTNET_PORT = 6454
export const ARTNET_OP_DMX = 0x5000
export const ARTNET_OP_POLL = 0x2000
export const ARTNET_OP_POLL_REPLY = 0x2100

export interface ArtDmxPacket {
  /** Always 'Art-Net' for a valid packet. */
  id: string
  /** OpCode (little-endian on the wire); 0x5000 for ArtDmx. */
  opcode: number
  /** Protocol version (big-endian), 14 for Art-Net 4. */
  protocolVersion: number
  sequence: number
  physical: number
  /** Low byte of the Port-Address: SubNet (high nibble) + Universe (low nibble). */
  subUni: number
  /** Net (7 bits). */
  net: number
  /** Full 15-bit Port-Address: (net << 8) | subUni. */
  portAddress: number
  /** Declared data length (big-endian). */
  length: number
  /** Channel data, `length` bytes (512 for Captivate). */
  data: Uint8Array
}

/** Read the Art-Net OpCode of any Art-Net packet, or null if it is not one. */
export function artNetOpcode(buf: Buffer): number | null {
  if (buf.length < 10) return null
  if (buf.toString('ascii', 0, 8) !== 'Art-Net\0') return null
  return buf.readUInt16LE(8)
}

/** Decode an ArtDmx packet; returns null for non-Art-Net or non-ArtDmx packets. */
export function decodeArtDmx(buf: Buffer): ArtDmxPacket | null {
  if (artNetOpcode(buf) !== ARTNET_OP_DMX || buf.length < 18) return null
  const length = buf.readUInt16BE(16)
  const subUni = buf[14]
  const net = buf[15] & 0x7f
  return {
    id: buf.toString('ascii', 0, 7),
    opcode: buf.readUInt16LE(8),
    protocolVersion: buf.readUInt16BE(10),
    sequence: buf[12],
    physical: buf[13],
    subUni,
    net,
    portAddress: (net << 8) | subUni,
    length,
    data: new Uint8Array(buf.subarray(18, 18 + length)),
  }
}

/** Convenience: decoded ArtDmx packets for a given Port-Address. */
export function artDmxForUniverse(
  packets: CapturedDatagram[],
  portAddress: number
): ArtDmxPacket[] {
  return packets
    .map((p) => decodeArtDmx(p.data))
    .filter((p): p is ArtDmxPacket => p !== null && p.portAddress === portAddress)
}
