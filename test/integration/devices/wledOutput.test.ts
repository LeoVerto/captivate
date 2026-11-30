/**
 * WLED output safety (U9): blackout and fault handling in WledManager, read
 * back at wire level: realtime UDP on 21324 (captured on a unique loopback
 * address) and the HTTP JSON PWM posts (port-80 requests redirected to a
 * local server by spying on http.request, as in wled.test.ts).
 *
 * Intended behaviour: blackout darkens every light output, WLED pixel and PWM
 * strips included ("Blackout all output", BlackoutButton.tsx). While
 * blackout is on, WLED keeps receiving frames, and those frames are dark: if
 * the stream simply stopped, WLED would hold the last lit frame for its 15 s
 * realtime timeout.
 *
 * wled_device.ts opens a module-level UDP socket at import and WledManager
 * starts two intervals; trackHandles() disposes them at the end of the file
 * (that leak is BUG-C9, asserted in engineArtNet.test.ts).
 */
import http from 'node:http'
import type { AddressInfo } from 'node:net'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import type { EngineContext } from 'main/engine/engineContext'
import { initRealtimeState, type RealtimeState } from 'renderer/redux/realtimeStore'
import type { CleanReduxState } from 'renderer/redux/store'
import { defaultOutputParams } from 'shared/params'
import { buildDemoProject } from 'test/fixtures/buildDemoProject'
import { cleanStateFromProjectSave } from 'test/helpers/projectState'
import { startUdpCapture, uniqueLoopbackHost, type UdpCapture } from 'test/helpers/udpCapture'
import { trackHandles, type HandleTracker } from 'test/helpers/trackHandles'
import {
  assertNoProcessErrors,
  captureProcessErrors,
  type ProcessErrorCapture,
} from 'test/helpers/processErrors'
import { realDelay } from 'test/helpers/timing'

type WledManagerCtor = typeof import('main/engine/wled/wled_manager').default

const WLED_PORT = 21324

let handles: HandleTracker
let WledManager: WledManagerCtor
let baseState: CleanReduxState
let proc: ProcessErrorCapture | undefined
const cleanup: (() => Promise<void> | void)[] = []
/** Where every redirected WLED HTTP request goes (0 until a test starts a fake). */
const httpTarget = { port: 0 }

beforeAll(async () => {
  handles = trackHandles()
  WledManager = (await import('main/engine/wled/wled_manager')).default
  baseState = cleanStateFromProjectSave(buildDemoProject().projectSave)
})

afterAll(() => {
  handles.disposeAll()
})

beforeEach(async () => {
  proc = captureProcessErrors()
  vi.spyOn(console, 'log').mockImplementation(() => {})
  vi.spyOn(console, 'error').mockImplementation(() => {})
  httpTarget.port = await closedPort()
  const realRequest = http.request.bind(http)
  vi.spyOn(http, 'request').mockImplementation(((
    options: http.RequestOptions,
    cb?: (res: http.IncomingMessage) => void
  ) =>
    realRequest(
      { ...options, hostname: '127.0.0.1', host: undefined, port: httpTarget.port },
      cb
    )) as typeof http.request)
})

afterEach(async (ctx) => {
  for (const fn of cleanup.splice(0).reverse()) await fn()
  await realDelay(10)
  assertNoProcessErrors(proc, ctx)
})

async function closedPort(): Promise<number> {
  const s = http.createServer()
  await new Promise<void>((resolve) => s.listen(0, '127.0.0.1', () => resolve()))
  const port = (s.address() as AddressInfo).port
  await new Promise<void>((resolve) => s.close(() => resolve()))
  return port
}

/** A local WLED JSON API that records the bodies of POST /json/state. */
async function fakeWledHttp(): Promise<{ posts: unknown[] }> {
  const posts: unknown[] = []
  const server = http.createServer((req, res) => {
    let raw = ''
    req.on('data', (c) => (raw += c))
    req.on('end', () => {
      if (req.method === 'POST') posts.push(raw ? JSON.parse(raw) : null)
      res.statusCode = 200
      res.end('{"success":true}')
    })
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()))
  httpTarget.port = (server.address() as AddressInfo).port
  cleanup.push(
    () =>
      new Promise<void>((resolve) => {
        server.closeAllConnections()
        server.close(() => resolve())
      })
  )
  return { posts }
}

interface Rig {
  state: CleanReduxState
  rt: RealtimeState
  /** Publish a changed copy of the control state, as the engine does. */
  update(change: (s: CleanReduxState) => void): void
}

/** The demo's 60-pixel LED string on `host`, lit full red on split 0. */
function rig(
  host: string,
  controller: Partial<CleanReduxState['dmx']['led']['ledFixtures'][number]['controller']> = {}
): Rig {
  const state: CleanReduxState = structuredClone(baseState)
  const led = state.dmx.led.ledFixtures[0]!
  led.mdns = host
  led.controller = { ...led.controller, output_mode: 'pixel', pixel_format: 'rgb', ...controller }
  const rt = initRealtimeState()
  rt.splitStates = [
    { outputParams: { ...defaultOutputParams(), hue: 0, saturation: 1, brightness: 1 } } as never,
  ]
  const r: Rig = {
    state,
    rt,
    update(change) {
      const next = structuredClone(r.state)
      change(next)
      r.state = next
    },
  }
  const ctx: EngineContext = { controlState: () => r.state, realtimeState: () => r.rt }
  const manager = new WledManager(ctx)
  cleanup.push(() => manager.release())
  return r
}

async function capture(host = uniqueLoopbackHost()): Promise<UdpCapture> {
  const cap = await startUdpCapture({ port: WLED_PORT, host })
  cleanup.push(() => cap.close())
  return cap
}

/** Pixel bytes of a realtime frame (after the type/timeout header, and the start index for DNRGB). */
function pixelBytes(packet: Buffer): number[] {
  const header = packet[0] === 4 ? 4 : 2
  return [...packet.subarray(header)]
}

const lit = (packet: Buffer) => pixelBytes(packet).some((b) => b > 0)

describe('WLED and blackout', () => {
  it.fails('BUG-U9-01: blackout sends dark realtime pixel frames to a WLED pixel strip', async () => {
    const cap = await capture()
    const r = rig(cap.host)
    // Lit before blackout (sanity: the strip is driven).
    const [before] = await cap.waitForCount(1)
    expect(lit(before!.data)).toBe(true)

    r.update((s) => {
      s.gui.blackout = true
    })
    await realDelay(50) // a few 60 Hz ticks for the change to land
    cap.clear()
    // Frames keep arriving (a silent stream would leave WLED on its last lit
    // frame for 15 s), and every one of them is dark.
    const frames = await cap.waitForCount(10, { timeoutMs: 2000 })
    expect(frames.filter((p) => lit(p.data)).length).toBe(0)
  })

  it.fails('BUG-U9-01: blackout turns a WLED PWM segment dark', async () => {
    const api = await fakeWledHttp()
    const r = rig(uniqueLoopbackHost(), { output_mode: 'pwm4', segment_id: 2 })
    const colourPosts = () =>
      api.posts.filter((b) => (b as { seg?: unknown })?.seg !== undefined) as {
        on?: boolean
        seg: { id: number; col: number[][] }[]
      }[]
    await vi.waitFor(() => expect(colourPosts().length).toBeGreaterThan(0), { timeout: 2000 })
    expect(colourPosts()[0]!.seg[0]!.col[0]).toEqual([255, 0, 0, 0])

    r.update((s) => {
      s.gui.blackout = true
    })
    // Within a few PWM periods (50 ms each) the segment is posted dark:
    // either colour 0 or `on: false`.
    await vi.waitFor(
      () => {
        const last = colourPosts().at(-1)!
        const dark = last.on === false || last.seg[0]!.col[0]!.every((v) => v === 0)
        expect(dark).toBe(true)
      },
      { timeout: 1000, interval: 10 }
    )
  })

  it('blackout off restores the lit pixel frames (control for the blackout test)', async () => {
    const cap = await capture()
    const r = rig(cap.host)
    r.update((s) => {
      s.gui.blackout = true
    })
    r.update((s) => {
      s.gui.blackout = false
    })
    await realDelay(50)
    cap.clear()
    const frames = await cap.waitForCount(5)
    expect(frames.every((p) => lit(p.data))).toBe(true)
  })
})

describe('WLED tick and a bad DMX fixture (BUG-C1 family)', () => {
  it.fails('BUG-C1: a DMX fixture with a missing type raises no uncaught exception from the WLED tick, and the LED strip keeps streaming', async () => {
    const cap = await capture()
    const r = rig(cap.host)
    await cap.waitForCount(3)

    // A DMX fixture whose type id resolves to nothing: flatten_fixtures,
    // which the WLED tick calls on every frame, throws on it (BUG-U1-06).
    r.update((s) => {
      s.dmx.universe.push({ ...structuredClone(s.dmx.universe[0]!), id: 'u9-bad', ch: 400, type: 'u9-missing-type' })
    })
    await realDelay(100)
    cap.clear()
    await realDelay(300)

    // The LED string has nothing to do with the bad DMX fixture: it keeps
    // getting its lit frames at ~60 Hz, and nothing escapes as uncaught.
    expect(proc!.uncaught).toEqual([])
    expect(cap.packets.length).toBeGreaterThanOrEqual(10)
    expect(cap.packets.every((p) => lit(p.data))).toBe(true)
  })
})
