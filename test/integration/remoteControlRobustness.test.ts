/**
 * I3: the remote-control server must survive anything a LAN peer sends, and
 * must not let one slow or dead peer degrade the show computer.
 *
 * Every test runs under guardUncaught(). In Electron's main process an
 * uncaught exception does not exit the app: Electron's default handler shows a
 * synchronous modal error box (dialog.showErrorBox), and while it is open the
 * main-process loops (Art-Net interval, realtime loop) most likely cannot run,
 * so DMX probably stalls until the box is dismissed (to be verified on a real
 * build; see docs/testing/findings/I3.md, BUG-I3-01). A normal test that lets
 * an uncaught error escape fails.
 */
import net from 'node:net'
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import WebSocket from 'ws'
import type { RealtimeState } from 'renderer/redux/realtimeStore'
import { initRealtimeState } from 'renderer/redux/realtimeStore'
import { defaultOutputParams } from 'shared/params'
import {
  encodeFrame,
  guardUncaught,
  makeStaticLayout,
  rawUpgrade,
  realDelay,
  serverClients,
  startRemoteServer,
  waitUntil,
  withinMs,
  type RemoteServerHarness,
  type StaticLayout,
} from 'test/helpers/remoteControlHarness'
import { activeResourcesAddedSince } from 'test/helpers/trackHandles'

// First, so its afterEach runs last (after dispose) and sees teardown errors.
const uncaught = guardUncaught()

let layout: StaticLayout
let h: RemoteServerHarness | undefined

beforeAll(() => {
  layout = makeStaticLayout()
})
afterAll(() => layout.cleanup())
afterEach(async () => {
  vi.useRealTimers()
  await h?.dispose()
  h = undefined
})

/** A realtime state about the size the engine sends with a mid-size rig. */
function realisticRealtimeState(): RealtimeState {
  const base = initRealtimeState()
  const universes = Array.from({ length: 4 }, (_, u) =>
    Array.from({ length: 512 }, (_, i) => (i * 37 + u * 11) % 256)
  )
  const points = (n: number, seed: number) =>
    Array.from({ length: n }, (_, i) => ({ level: ((i * 7919 + seed) % 1000) / 1000, rising: i % 2 === 0 }))
  return {
    ...base,
    dmxOut: universes[0]!,
    dmxOutByUniverse: universes,
    splitStates: Array.from({ length: 8 }, (_, s) => ({
      outputParams: defaultOutputParams(),
      randomizer: points(64, s),
      chase: { points: points(64, s + 100), head: s, bounceDir: 1 as const },
      modulatorValues: [0.1, 0.5, 0.9, 0.3],
    })),
  }
}

describe('malformed input', () => {
  it('malformed JSON closes that socket only (1003), others keep working, no crash', async () => {
    h = await startRemoteServer({ layout })
    const bystander = await h.connectAuthed()
    const bad = await h.connectAuthed()
    bad.send('{"type": "dispatch", ')
    await bad.waitClosed()
    expect(bad.closeCode).toBe(1003)
    await bystander.barrier()
    expect(bystander.closed).toBe(false)
    expect(uncaught.current.errors).toEqual([])
  })

  it.each([
    ['null', 'null', 'closed'],
    ['number', '42', 'auth_fail'],
    ['string', '"auth"', 'auth_fail'],
    ['array', '[]', 'auth_fail'],
    ['empty object', '{}', 'auth_fail'],
    ['empty text', '', 'closed'],
  ])('valid-but-odd JSON before auth (%s) does not crash', async (_label, text, expected) => {
    h = await startRemoteServer({ layout })
    const c = await h.connect()
    c.send(text)
    if (expected === 'closed') {
      await c.waitClosed()
      expect(c.closeCode).toBe(1003)
    } else {
      await c.waitForType('auth_fail')
    }
    expect(uncaught.current.errors).toEqual([])
  })

  it('binary frames: valid JSON is accepted like text (characterisation), garbage closes the socket', async () => {
    h = await startRemoteServer({ layout })
    const c = await h.connect()
    c.socket.send(Buffer.from(JSON.stringify({ type: 'auth', pin: h.pin })), { binary: true })
    await c.waitForType('auth_ok')
    c.socket.send(Buffer.from([0xff, 0x00, 0xfe, 0x80]), { binary: true })
    await c.waitClosed()
    expect(c.closeCode).toBe(1003)
    expect(uncaught.current.errors).toEqual([])
  })

  const PROTOCOL_VIOLATIONS: [string, Buffer][] = [
    ['an unmasked client frame', encodeFrame(0x1, Buffer.from('{"type":"ping"}'), { mask: false })],
    ['a reserved opcode', encodeFrame(0x3, Buffer.from('x'))],
    ['RSV1 without a negotiated extension', encodeFrame(0x1, Buffer.from('{}'), { rsv1: true })],
    ['a text frame with invalid UTF-8', encodeFrame(0x1, Buffer.from([0xc3, 0x28]))],
    ['a control frame over 125 bytes', encodeFrame(0x9, Buffer.alloc(200))],
  ]

  for (const [label, frame] of PROTOCOL_VIOLATIONS) {
    // Uncaught in main = Electron's modal error box (DMX stall while it is open: to verify on a real build).
    it.fails(`BUG-I3-01: ${label} from an unauthenticated peer raises no uncaught exception in main`, async () => {
      h = await startRemoteServer({ layout })
      const raw = await rawUpgrade(h.port)
      const closed = new Promise<void>((resolve) => raw.once('close', () => resolve()))
      raw.on('error', () => undefined)
      raw.resume()
      raw.write(frame)
      await withinMs(closed, 2000)
      raw.destroy()
      await realDelay(20)
      expect(uncaught.current.errors).toEqual([])
      // ... and the server is still usable afterwards.
      const fresh = await h.connectAuthed()
      await fresh.barrier()
    })
  }

  it('characterisation (BUG-I3-01): the uncaught error is the ws protocol error with no listener', async () => {
    h = await startRemoteServer({ layout })
    const raw = await rawUpgrade(h.port)
    raw.on('error', () => undefined)
    raw.resume()
    uncaught.current.allow()
    raw.write(encodeFrame(0x1, Buffer.from('x'), { mask: false }))
    await waitUntil(() => uncaught.current.errors.length > 0, { label: 'uncaught error' })
    raw.destroy()
    const err = uncaught.current.errors[0] as Error & { code?: string }
    expect(err).toBeInstanceOf(RangeError)
    expect(err.code).toBe('WS_ERR_EXPECTED_MASK')
  })
})

describe('connection floods', () => {
  it('200 connect/close cycles, 50 aborted handshakes and 50 abrupt resets leave no clients, handles or crashes', async () => {
    const before = process.getActiveResourcesInfo()
    h = await startRemoteServer({ layout })
    for (let i = 0; i < 200; i++) {
      const c = await h.connect()
      if (i % 2 === 0) await c.authenticate(h.pin)
      await c.close()
    }
    h.clients.length = 0
    // TCP connect, send half an upgrade request, drop.
    for (let i = 0; i < 50; i++) {
      await new Promise<void>((resolve) => {
        const s = net.connect(h!.port, '127.0.0.1', () => {
          s.write('GET / HTTP/1.1\r\nHost: x\r\nUpgrade: websocket\r\n')
          s.destroy()
        })
        s.on('error', () => undefined)
        s.on('close', () => resolve())
      })
    }
    // Upgrade completed, then the TCP connection reset without a close frame.
    for (let i = 0; i < 50; i++) {
      const raw = await rawUpgrade(h.port)
      raw.on('error', () => undefined)
      raw.resetAndDestroy()
    }
    await waitUntil(() => serverClients(h!.server).length === 0, { label: 'server-side clients to drain' })
    expect(h.server.getStatus().clientCount).toBe(0)
    const c = await h.connectAuthed()
    await c.barrier()
    await h.dispose()
    h = undefined
    expect(uncaught.current.errors).toEqual([])
    expect(await activeResourcesAddedSince(before)).toEqual([])
  })
})

describe('heartbeat and idle peers', () => {
  it('application ping is answered with pong after auth (the client never sends one: see BUG-C7)', async () => {
    h = await startRemoteServer({ layout })
    const c = await h.connectAuthed()
    const from = c.messages.length
    c.send({ type: 'ping' })
    await c.waitFor((m) => m.type === 'pong', { from })
  })

  it.fails('BUG-I3-03: the server pings idle clients so half-open connections are detected', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'setInterval', 'clearTimeout', 'clearInterval'] })
    h = await startRemoteServer({ layout })
    const c = await h.connectAuthed()
    await vi.advanceTimersByTimeAsync(60_000)
    vi.useRealTimers()
    await waitUntil(() => c.pings.length > 0 || c.closed, { timeoutMs: 1000, label: 'server ping' })
  })

  it.fails('BUG-I3-03: a socket that never authenticates is closed after a timeout', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'setInterval', 'clearTimeout', 'clearInterval'] })
    h = await startRemoteServer({ layout })
    const c = await h.connect()
    await vi.advanceTimersByTimeAsync(120_000)
    vi.useRealTimers()
    await c.waitClosed(1000)
  })
})

describe('broadcast cost and slow consumers', () => {
  it.fails('BUG-I3-04: serialisation work per time_state broadcast does not grow with the number of clients', async () => {
    // Property, not mechanism: whatever the fix (serialise once, cache, a
    // binary encoding), 5 clients must not cost more JSON.stringify work on the
    // state than 1 client.
    const state = realisticRealtimeState()
    const stringifyCallsFor = async (clients: number) => {
      h = await startRemoteServer({ layout })
      for (let i = 0; i < clients; i++) await h.connectAuthed({ countOnly: ['time_state'] })
      const stringify = vi.spyOn(JSON, 'stringify')
      h.server.broadcastTimeState(state)
      const n = stringify.mock.calls.filter(([v]) => {
        const o = v as { state?: unknown } | null
        return v === state || o?.state === state
      }).length
      stringify.mockRestore()
      await h.dispose()
      h = undefined
      return n
    }
    const one = await stringifyCallsFor(1)
    const five = await stringifyCallsFor(5)
    expect(five).toBeLessThanOrEqual(one)
  })

  it('measures main-thread cost of time_state broadcasts for 1, 5 and 20 clients', async () => {
    const state = realisticRealtimeState()
    const bytes = JSON.stringify({ type: 'time_state', state }).length
    const results: { clients: number; meanMs: number; p95Ms: number; maxMs: number; perSecondMs: number }[] = []
    for (const n of [1, 5, 20]) {
      h = await startRemoteServer({ layout })
      for (let i = 0; i < n; i++) await h.connectAuthed({ countOnly: ['time_state'] })
      // The server throttles to one broadcast per 33 ms (Date.now): step the
      // clock so every call broadcasts, and drain between calls.
      let now = Date.now()
      const dateNow = vi.spyOn(Date, 'now').mockImplementation(() => (now += 34))
      const samples: number[] = []
      for (let i = 0; i < 120; i++) {
        const t0 = performance.now()
        h.server.broadcastTimeState(state)
        samples.push(performance.now() - t0)
        if (i % 10 === 9) await realDelay(1)
      }
      dateNow.mockRestore()
      const last = h.clients.map((c) => c.count('time_state'))
      await waitUntil(() => h!.clients.every((c) => c.count('time_state') >= 120), {
        timeoutMs: 10_000,
        label: `all ${String(n)} clients to receive 120 time_states (got ${last.join(',')})`,
      })
      // Drop the first 10 calls as warm-up, then sort for percentiles.
      const steady = samples.slice(10)
      const meanMs = steady.reduce((a, b) => a + b, 0) / steady.length
      samples.sort((a, b) => a - b)
      results.push({
        clients: n,
        meanMs: +meanMs.toFixed(3),
        p95Ms: +samples[Math.floor(samples.length * 0.95)]!.toFixed(3),
        maxMs: +samples[samples.length - 1]!.toFixed(3),
        // at the server's 30 Hz cap
        perSecondMs: +(meanMs * 30).toFixed(1),
      })
      await h.dispose()
      h = undefined
    }
    console.info(`[I3] time_state payload ${String(bytes)} bytes; broadcast cost:`, JSON.stringify(results))
    // Cost grows with the client count (serialise + frame per client).
    expect(results[2]!.meanMs).toBeGreaterThan(results[0]!.meanMs)
  })

  it.fails('BUG-I3-04: a client that stops reading does not accumulate an unbounded send buffer (frames skipped or client dropped)', async () => {
    h = await startRemoteServer({ layout })
    // Count, do not retain: 1500 x 43 KB parsed messages would be hundreds of MB.
    const slow = await h.connectAuthed({ countOnly: ['time_state'] })
    const healthy = await h.connectAuthed({ countOnly: ['time_state'] })
    // The slow peer stops reading from TCP (a phone that went to sleep / out of Wi-Fi range).
    ;(slow.socket as unknown as { _socket: net.Socket })._socket.pause()
    const state = realisticRealtimeState()
    let now = Date.now()
    const dateNow = vi.spyOn(Date, 'now').mockImplementation(() => (now += 34))
    for (let i = 0; i < 1500; i++) {
      h.server.broadcastTimeState(state)
      if (i % 50 === 49) await realDelay(1)
    }
    dateNow.mockRestore()
    await waitUntil(() => healthy.count('time_state') >= 1500, { timeoutMs: 10_000 })
    const serverSide = serverClients(h.server).map((c) => c.socket)
    const buffered = Math.max(...serverSide.map((s) => s.bufferedAmount))
    console.info(`[I3] slow consumer: server-side bufferedAmount ${String(buffered)} bytes after 1500 broadcasts`)
    const slowStillQueued = serverSide.some(
      (s) => s.readyState === WebSocket.OPEN && s.bufferedAmount > 8 * 1024 * 1024
    )
    expect(slowStillQueued).toBe(false)
  })
})
