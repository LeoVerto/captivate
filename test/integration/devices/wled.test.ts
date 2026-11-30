/**
 * WLED output in the main process: WledManager -> WledDevice -> UDP 21324
 * (captured on a unique loopback address) and HTTP JSON (a local server; the
 * port-80 requests are redirected to it by spying on http.request, so no
 * production seam is needed). Discovery/IP resolution go through the
 * multicast-dns fake.
 *
 * wled_device.ts opens a module-level UDP socket at import, and WledManager
 * starts two intervals; trackHandles() disposes them at the end of the file.
 * That leak is BUG-C9 and is asserted once, in test/integration/engineArtNet.test.ts.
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
import { mdnsFake } from 'test/fakes'

type WledManagerCtor = typeof import('main/engine/wled/wled_manager').default
type Telemetry = typeof import('main/telemetry')

const WLED_PORT = 21324

let handles: HandleTracker
let WledManager: WledManagerCtor
let telemetry: Telemetry
let baseState: CleanReduxState
let proc: ProcessErrorCapture | undefined
const cleanup: (() => Promise<void> | void)[] = []

beforeAll(async () => {
  handles = trackHandles()
  WledManager = (await import('main/engine/wled/wled_manager')).default
  telemetry = await import('main/telemetry')
  baseState = cleanStateFromProjectSave(buildDemoProject().projectSave)
})

afterAll(() => {
  handles.disposeAll()
})

/**
 * Every WLED HTTP request (always port 80 in production) goes to 127.0.0.1 on
 * `httpTarget.port`: a fake WLED API when a test starts one, otherwise a
 * closed port (connection refused). This also keeps requests off any
 * HTTP(S)_PROXY (NODE_USE_ENV_PROXY only bypasses 127.0.0.1 itself).
 */
const httpTarget = { port: 0 }

async function closedPort(): Promise<number> {
  const s = http.createServer()
  await new Promise<void>((resolve) => s.listen(0, '127.0.0.1', () => resolve()))
  const port = (s.address() as AddressInfo).port
  await new Promise<void>((resolve) => s.close(() => resolve()))
  return port
}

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
      { ...options, hostname: '127.0.0.1', host: undefined, port: httpTarget.port, headers: { ...options.headers, 'x-wled-host': String(options.hostname) } },
      cb
    )) as typeof http.request)
})

afterEach(async (ctx) => {
  for (const fn of cleanup.splice(0).reverse()) await fn()
  vi.useRealTimers()
  await new Promise((resolve) => setTimeout(resolve, 10))
  assertNoProcessErrors(proc, ctx)
})

const waitFor = (fn: () => void, timeout = 2000) => vi.waitFor(fn, { timeout, interval: 5 })

function counter(name: string): number {
  const counters = telemetry.getTelemetrySnapshot().counters as Record<string, { value: number }>
  return Object.entries(counters)
    .filter(([key]) => key.endsWith(name))
    .reduce((sum, [, c]) => sum + c.value, 0)
}

interface FakeWledHttp {
  host: string
  port: number
  /** `host` is the hostname the app asked for (before the redirect). */
  requests: { method: string; path: string; body: unknown; host: string }[]
  json: Record<string, unknown>
  close(): Promise<void>
}

/** A local WLED JSON API; http.request to port 80 is redirected to it. */
async function fakeWledHttp(host: string, json: Record<string, unknown> = {}): Promise<FakeWledHttp> {
  const requests: FakeWledHttp['requests'] = []
  const server = http.createServer((req, res) => {
    let raw = ''
    req.on('data', (c) => (raw += c))
    req.on('end', () => {
      requests.push({
        method: req.method ?? '',
        path: req.url ?? '',
        body: raw ? JSON.parse(raw) : null,
        host: String(req.headers['x-wled-host']),
      })
      const body = fake.json[req.url ?? '']
      if (body === undefined) {
        res.statusCode = req.method === 'POST' ? 200 : 404
        res.end(req.method === 'POST' ? '{"success":true}' : '')
        return
      }
      res.setHeader('content-type', 'application/json')
      res.end(JSON.stringify(body))
    })
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()))
  const port = (server.address() as AddressInfo).port
  httpTarget.port = port
  const fake: FakeWledHttp = {
    host,
    port,
    requests,
    json,
    close: () =>
      new Promise<void>((resolve) => {
        server.closeAllConnections()
        server.close(() => resolve())
      }),
  }
  cleanup.push(() => fake.close().catch(() => {}))
  return fake
}

interface Rig {
  state: CleanReduxState
  rt: RealtimeState
  manager: InstanceType<WledManagerCtor>
}

function rig(
  host: string,
  controller: Partial<CleanReduxState['dmx']['led']['ledFixtures'][number]['controller']> = {}
): Rig {
  const state: CleanReduxState = structuredClone(baseState)
  const led = state.dmx.led.ledFixtures[0]!
  led.mdns = host
  led.controller = { ...led.controller, output_mode: 'pixel', pixel_format: 'auto', ...controller }
  const rt = initRealtimeState()
  // Full-brightness red on split 0 (what the realtime loop would compute).
  rt.splitStates = [
    { outputParams: { ...defaultOutputParams(), hue: 0, saturation: 1, brightness: 1 } } as never,
  ]
  const r = { state, rt } as Rig
  // Read through `r` so a test can publish a new state object, as the engine does.
  const ctx: EngineContext = { controlState: () => r.state, realtimeState: () => r.rt }
  r.manager = new WledManager(ctx)
  cleanup.push(() => r.manager.release())
  return r
}

async function capture(host = uniqueLoopbackHost()): Promise<UdpCapture> {
  const cap = await startUdpCapture({ port: WLED_PORT, host })
  cleanup.push(() => cap.close())
  return cap
}

describe('WLED realtime UDP', () => {
  it('streams realtime frames (DRGBW by default: type 3, 15 s timeout byte) at ~60 Hz', async () => {
    const cap = await capture()
    rig(cap.host, { pixel_format: 'auto' })
    await cap.waitForCount(5)
    const first = cap.packets[0]!.data
    expect(first[0]).toBe(3) // DRGBW
    expect(first[1]).toBe(15) // seconds WLED holds the last frame if the stream stops
    expect(first.length).toBe(2 + 60 * 4) // 60-pixel demo string
    // Red at full brightness on (at least) the lit pixels; no green/blue/white.
    const px = [...first.subarray(2)]
    expect(px.some((_, i) => i % 4 === 0 && px[i] === 255)).toBe(true)
    expect(px.filter((_, i) => i % 4 !== 0).every((b) => b === 0)).toBe(true)

    // Rate from the receive timestamps of 60 consecutive frames (one per
    // 1000/60 ms interval tick), not from a fixed wall-clock window.
    cap.clear()
    const frames = await cap.waitForCount(61, { timeoutMs: 3000 })
    const hz = ((frames.length - 1) * 1000) / (frames.at(-1)!.atMs - frames[0]!.atMs)
    expect(hz).toBeGreaterThanOrEqual(50)
    expect(hz).toBeLessThanOrEqual(66)
  })

  // wled_manager starts each host bundle as format 'rgbw' and only adopts a
  // requested format when the bundle is *not* already 'rgbw', so 'rgb' can
  // never win: RGB strips always get DRGBW (and the 367-pixel DRGBW limit).
  it.fails('BUG-I2-12: pixel format RGB sends DRGB (type 2, 3 bytes per pixel)', async () => {
    const cap = await capture()
    rig(cap.host, { pixel_format: 'rgb' })
    const [pkt] = await cap.waitForCount(1)
    expect(pkt!.data[0]).toBe(2)
    expect(pkt!.data.length).toBe(2 + 60 * 3)
  })

  it('RGBW pixel format sends DRGBW (type 3, 4 bytes per pixel, W = min(R, G, B))', async () => {
    const cap = await capture()
    const r = rig(cap.host, { pixel_format: 'rgbw' })
    r.rt.splitStates = [{ outputParams: { ...defaultOutputParams(), saturation: 0, brightness: 1 } } as never]
    const [pkt] = await cap.waitForCount(1)
    expect(pkt!.data[0]).toBe(3)
    expect(pkt!.data[1]).toBe(15)
    expect(pkt!.data.length).toBe(2 + 60 * 4)
    const lit = [...pkt!.data.subarray(2)].findIndex((b) => b > 0)
    const i = 2 + Math.floor(lit / 4) * 4
    const [red, green, blue, white] = [...pkt!.data.subarray(i, i + 4)]
    expect(white).toBe(Math.min(red!, green!, blue!))
  })

  it('a start offset uses DNRGB (type 4) with the big-endian start index', async () => {
    const cap = await capture()
    rig(cap.host, { pixel_start: 300, pixel_count: 60 })
    const [pkt] = await cap.waitForCount(1)
    expect([pkt!.data[0], pkt!.data[1], pkt!.data[2], pkt!.data[3]]).toEqual([4, 15, 0x01, 0x2c])
    expect(pkt!.data.length).toBe(4 + 60 * 3)
  })

  it('an mDNS name streams to the IP from the A record, and follows an IP change', async () => {
    const capA = await capture()
    const capB = await capture()
    const sock = handles.udp.open.find((s) => /wled_device/.test(s.stack))!.socket
    const send = vi.spyOn(sock, 'send')
    rig('wled-bar')
    expect(mdnsFake.queries.some((q) => q.query === 'wled-bar.local' && q.type === 'A')).toBe(true)
    mdnsFake.respond({ answers: [{ name: 'wled-bar.local', type: 'A', data: capA.host }] })
    await capA.waitForCount(3)
    mdnsFake.respond({ answers: [{ name: 'wled-bar.local', type: 'A', data: capB.host }] })
    await capB.waitForCount(3)
    capA.clear()
    await new Promise((resolve) => setTimeout(resolve, 100))
    expect(capA.packets).toEqual([])
    expect(send.mock.calls.every((c) => c[1] === WLED_PORT)).toBe(true)
  })

  // Until the A record arrives, getUdpDestination() falls back to the
  // ".local" name, so every 60 Hz frame is a dgram send by hostname: one
  // getaddrinfo per frame on the libuv threadpool (and a send error each).
  it.fails('BUG-I2-11: an unresolved mDNS host is not sent to by name on every frame', async () => {
    const sock = handles.udp.open.find((s) => /wled_device/.test(s.stack))!.socket
    const byName: string[] = []
    vi.spyOn(sock, 'send').mockImplementation(((...args: unknown[]) => {
      const dest = args.find((a, i) => i >= 2 && typeof a === 'string') as string | undefined
      if (dest !== undefined && !/^\d+\.\d+\.\d+\.\d+$/.test(dest)) byName.push(dest)
    }) as never)
    rig('wled-offline')
    await new Promise((resolve) => setTimeout(resolve, 500))
    expect(byName).toEqual([])
  })

  it('the device going away (no listener, HTTP refused) is reported, never thrown', async () => {
    const host = uniqueLoopbackHost()
    const cap = await capture(host)
    const httpBefore = counter('http_send_errors')
    rig(host, { output_mode: 'pwm3' }) // PWM posts colour changes over HTTP; nothing listens on :80
    await cap.close() // and nothing receives UDP any more either
    await waitFor(() => expect(counter('http_send_errors')).toBeGreaterThan(httpBefore))
    await new Promise((resolve) => setTimeout(resolve, 300))
    expect(proc!.messages()).toEqual([])
  })

  it('removing the fixture stops its stream; release stops everything', async () => {
    const cap = await capture()
    const r = rig(cap.host)
    await cap.waitForCount(3)
    const next = structuredClone(r.state)
    next.dmx.led.ledFixtures = []
    r.state = next
    await new Promise((resolve) => setTimeout(resolve, 1100)) // next 1 s poke drops the host
    cap.clear()
    await new Promise((resolve) => setTimeout(resolve, 100))
    expect(cap.packets).toEqual([])
  })
})

describe('WLED HTTP JSON', () => {
  it('enables live override once per tracked host: POST /json/state {on, lor: 1}', async () => {
    const host = uniqueLoopbackHost()
    const api = await fakeWledHttp(host)
    await capture(host)
    rig(host)
    await waitFor(() => expect(api.requests).toHaveLength(1))
    expect(api.requests[0]).toEqual({ method: 'POST', path: '/json/state', body: { on: true, lor: 1 }, host })
    await new Promise((resolve) => setTimeout(resolve, 1100)) // a poke later: not re-sent
    expect(api.requests.filter((r) => (r.body as { lor?: number })?.lor === 1)).toHaveLength(1)
  })

  it('PWM mode posts the peak colour on change, at most every 50 ms', async () => {
    const host = uniqueLoopbackHost()
    const api = await fakeWledHttp(host)
    const r = rig(host, { output_mode: 'pwm4', segment_id: 2 })
    await waitFor(() => expect(api.requests.some((q) => (q.body as { seg?: unknown })?.seg)).toBe(true))
    const colourPosts = () => api.requests.filter((q) => (q.body as { seg?: unknown })?.seg)
    expect(colourPosts()[0]!.body).toEqual({ on: true, seg: [{ id: 2, col: [[255, 0, 0, 0]] }] })
    // Unchanged colour: no more posts.
    await new Promise((resolve) => setTimeout(resolve, 200))
    expect(colourPosts()).toHaveLength(1)
    // A colour that changes every frame is rate limited.
    const t0 = performance.now()
    let hue = 0
    const spin = setInterval(() => {
      hue = (hue + 0.01) % 1
      r.rt.splitStates = [{ outputParams: { ...defaultOutputParams(), hue, saturation: 1, brightness: 1 } } as never]
    }, 5)
    cleanup.push(() => clearInterval(spin))
    await new Promise((resolve) => setTimeout(resolve, 500))
    clearInterval(spin)
    const n = colourPosts().length - 1
    expect(n).toBeGreaterThan(3)
    expect(n).toBeLessThanOrEqual(Math.ceil((performance.now() - t0) / 50) + 1)
  })

  it('capability probe reads /json/info, /json/state and /json/cfg', async () => {
    const host = uniqueLoopbackHost()
    await fakeWledHttp(host, {
      '/json/info': { ver: '0.14.4', ip: host, leds: { count: 120, rgbw: true, maxseg: 16 } },
      '/json/state': { seg: [{ id: 0, start: 0, stop: 60, n: 'Left' }, { id: 1, start: 60, stop: 120 }] },
      '/json/cfg': { hw: { led: { ins: [{ start: 0, len: 120, type: 30, pin: [2] }] } } },
    })
    const { probeWledControllerCapabilities } = await import('main/engine/wled/wled_capabilities')
    const caps = await probeWledControllerCapabilities(`http://${host}/`)
    expect(caps).toMatchObject({
      host,
      reachable: true,
      ledCount: 120,
      supportsPixel: true,
      supportsPixelRgbw: true,
      defaultOutputMode: 'pixel',
      maxSegments: 16,
    })
    expect(caps.segments.map((s) => [s.id, s.start, s.length, s.name])).toEqual([
      [0, 0, 60, 'Left'],
      [1, 60, 60, 'Segment 2'],
    ])
  })

  it('capability probe of an unreachable controller resolves unreachable (no throw)', async () => {
    const { probeWledControllerCapabilities } = await import('main/engine/wled/wled_capabilities')
    const caps = await probeWledControllerCapabilities(uniqueLoopbackHost()) // nothing on :80
    expect(caps).toMatchObject({ reachable: false, ledCount: 0 })
    expect(caps.warnings[0]).toMatch(/unreachable/)
  })

  it('a controller that accepts the connection but never answers one endpoint times out (no hang)', async () => {
    const host = uniqueLoopbackHost()
    // Answers /json/info and /json/cfg, never answers /json/state.
    const silent = http.createServer((req, res) => {
      if (req.url === '/json/state') return
      res.setHeader('content-type', 'application/json')
      res.end(JSON.stringify({ leds: { count: 30 } }))
    })
    await new Promise<void>((resolve) => silent.listen(0, '127.0.0.1', () => resolve()))
    httpTarget.port = (silent.address() as AddressInfo).port
    cleanup.push(
      () =>
        new Promise<void>((resolve) => {
          silent.closeAllConnections()
          silent.close(() => resolve())
        })
    )
    const { probeWledControllerCapabilities } = await import('main/engine/wled/wled_capabilities')
    const started = performance.now()
    const caps = await probeWledControllerCapabilities(host)
    expect(caps).toMatchObject({ reachable: true, ledCount: 30, segments: [] })
    // The stalled request gives up after its 2 s timeout.
    expect(performance.now() - started).toBeGreaterThanOrEqual(1900)
    expect(performance.now() - started).toBeLessThan(4000)
  })
})

describe('WLED discovery (mDNS)', () => {
  it('collects PTR/SRV/A answers into host + ip + name, and ignores unrelated records', async () => {
    const ip = uniqueLoopbackHost()
    mdnsFake.onQuery((q) =>
      q.query === '_wled._tcp.local'
        ? {
            answers: [{ name: '_wled._tcp.local', type: 'PTR', data: 'Bar Left._wled._tcp.local' }],
            additionals: [
              { name: 'Bar Left._wled._tcp.local', type: 'SRV', data: { target: 'wled-bar-left.local', port: 80 } },
              { name: 'wled-bar-left.local', type: 'A', data: ip },
              { name: 'printer.local', type: 'A', data: '10.0.0.9' },
            ],
          }
        : null
    )
    const { discoverWledControllers } = await import('main/engine/wled/wled_discovery')
    vi.useFakeTimers()
    const found = discoverWledControllers(300)
    await vi.advanceTimersByTimeAsync(300)
    expect(await found).toEqual([{ host: 'wled-bar-left.local', ip, name: 'Bar Left' }])
  })

  it('an empty network resolves to [] after the scan window', async () => {
    const { discoverWledControllers } = await import('main/engine/wled/wled_discovery')
    vi.useFakeTimers()
    const found = discoverWledControllers(300)
    await vi.advanceTimersByTimeAsync(300)
    expect(await found).toEqual([])
  })
})

// Note: the 15 s timeout byte (asserted above) means WLED holds the last frame
// for up to 15 s after Captivate stops sending (crash, quit, cable pulled).
// Recorded as a finding, not a bug, in docs/testing/findings/I2.md.
