/**
 * I1 scenario 4: Art-Net broadcast targets and Port-Address range (BUG-C6).
 *
 * Broadcast on loopback: 127.255.255.255 is the broadcast address of `lo`.
 * Today ArtNetManager never calls `setBroadcast(true)`, so the kernel refuses
 * every send with EACCES and nothing leaves the socket (the suite's "never
 * broadcast" rule holds). If a fix enables SO_BROADCAST, these datagrams stay
 * on `lo` and only reach sockets bound to INADDR_ANY / the broadcast address,
 * never the per-test 127.x.y.z captures of parallel runs.
 */
import dgram from 'node:dgram'
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { keepFakesAcrossTests } from 'test/fakes'
import {
  captureProcessErrors,
  expectedStaticWire,
  mark,
  sameBytes,
  sleep,
  spyDiagnostics,
  startEngineHarness,
  waitForEngineDmx,
  withStaticScenes,
  type EngineHarness,
} from 'test/helpers/engineHarness'
import { ARTNET_PORT, startUdpCapture, uniqueLoopbackHost, decodeArtDmx } from 'test/helpers/udpCapture'
import { DEMO_FIXTURE_IDS } from 'test/fixtures/buildDemoProject'
import { ArtNetManager } from 'main/engine/connections/art-net/ArtNetManager'
import { initRealtimeState } from 'renderer/redux/realtimeStore'
import type { CleanReduxState } from 'renderer/redux/store'

keepFakesAcrossTests()

const LO_BROADCAST = '127.255.255.255'

let h: EngineHarness
let base: CleanReduxState

beforeAll(async () => {
  h = await startEngineHarness()
  base = withStaticScenes(h.demoState())
  h.push(base)
  await waitForEngineDmx(h)
})

afterAll(async () => {
  expect(await h.dispose()).toEqual([])
})

afterEach(async () => {
  vi.restoreAllMocks()
  h.push(base)
  await h.waitForFrame((f) => sameBytes(f.data, expectedStaticWire(base)[0]), {
    portAddress: 0,
    afterIndex: mark(h.capture),
  })
})

/** Universe 1 -> the broadcast address, universe 2 (the cyc) -> the capture, so liveness stays visible. */
function broadcastState() {
  const s = structuredClone(base)
  for (const f of s.dmx.universe) if (f.id === DEMO_FIXTURE_IDS.cyc) f.universe = 2
  s.control.device.connectionSettings.universeCount = 2
  s.control.device.connectionSettings.artNetIpByUniverse = { 1: LO_BROADCAST }
  return s
}

/** Record the outcome of every send to `host` without changing it. */
function recordSendsTo(host: string) {
  const original = dgram.Socket.prototype.send
  const results: (string | null)[] = []
  vi.spyOn(dgram.Socket.prototype, 'send').mockImplementation(function (
    this: dgram.Socket,
    ...args: unknown[]
  ) {
    const cb = args.at(-1)
    if (args.includes(host) && typeof cb === 'function') {
      const wrapped = (err: (Error & { code?: string }) | null) => {
        results.push(err ? (err.code ?? err.message) : null)
        cb(err)
      }
      return (original as (...a: unknown[]) => void).apply(this, [...args.slice(0, -1), wrapped])
    }
    return (original as (...a: unknown[]) => void).apply(this, args)
  } as never)
  return results
}

describe('Art-Net broadcast target', () => {
  it('keeps the other universe on the wire and raises no uncaught exception', async () => {
    const errors = captureProcessErrors()
    const diag = spyDiagnostics()
    try {
      const s = broadcastState()
      const expected = expectedStaticWire(s)[1]
      const from = mark(h.capture)
      h.push(s)
      await h.waitForFrame((f) => sameBytes(f.data, expected), { portAddress: 1, afterIndex: from })
      await sleep(300)
      expect(errors.uncaught).toEqual([])
      expect(h.frames(1).filter((f) => f.index > from).length).toBeGreaterThan(8)
    } finally {
      errors.restore()
      diag.restore()
    }
  })

  it.fails('BUG-C6: a broadcast target does not recreate the socket on every frame', async () => {
    const diag = spyDiagnostics()
    try {
      const created = vi.spyOn(dgram, 'createSocket')
      h.push(broadcastState())
      await sleep(1000)
      const stats = {
        socketsCreatedPerSecond: created.mock.calls.length,
        udpErrorLinesPerSecond: diag.count(/ArtNet UDP Error/),
      }
      console.info('[I1 C6]', JSON.stringify(stats))
      expect(stats.socketsCreatedPerSecond).toBeLessThanOrEqual(1)
    } finally {
      diag.restore()
    }
  })

  it.fails('BUG-C6: sends to a broadcast target succeed (SO_BROADCAST is enabled)', async () => {
    const diag = spyDiagnostics()
    try {
      const results = recordSendsTo(LO_BROADCAST)
      h.push(broadcastState())
      await sleep(300)
      expect(results.length).toBeGreaterThan(3)
      // Today: every result is 'EACCES'.
      expect(results.filter((r) => r !== null)).toEqual([])
    } finally {
      diag.restore()
    }
  })
})

describe('Port-Address above 255 (ArtNetManager)', () => {
  // Not reachable through a normalised project (fixState caps universes at
  // 16), only through BUG-U1-07's uncapped universe count. Tested on the
  // manager directly so it does not need 258 calculateDmx universes per frame.
  it.fails('BUG-C6: universe 257 is sent as Port-Address 256 (Net 1), not wrapped onto universe 1', async () => {
    const cap = await startUdpCapture({ port: ARTNET_PORT, host: uniqueLoopbackHost() })
    const rt = initRealtimeState()
    // Sparse: forEach skips the holes, so each tick sends just universes 1
    // and 257 (258 full packets per tick would overflow the capture's
    // receive buffer).
    const universes: number[][] = []
    universes[0] = new Array(512).fill(0)
    universes[256] = new Array(512).fill(77)
    rt.dmxOutByUniverse = universes
    const state = structuredClone(base)
    state.control.device.connectable.artNet = [cap.host]
    const manager = new ArtNetManager({ controlState: () => state, realtimeState: () => rt })
    try {
      await cap.waitForCount(6, { timeoutMs: 3000 })
      const decoded = cap.packets.map((p) => decodeArtDmx(p.data)!).filter((p) => p !== null)
      const marked = decoded.filter((p) => p.data[0] === 77)
      expect(marked.length).toBeGreaterThan(0)
      for (const p of marked) {
        // Today: subUni 0, net 0 (index & 0xff), colliding with universe 1.
        expect({ net: p.net, subUni: p.subUni, portAddress: p.portAddress }).toEqual({
          net: 1,
          subUni: 0,
          portAddress: 256,
        })
      }
    } finally {
      manager.destroy()
      await cap.close()
    }
  })
})
