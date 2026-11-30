/**
 * WLED controller probe: how /json/info, /json/state and /json/cfg answers map
 * to supported output modes. HTTP is faked; nothing touches the network.
 */
import { EventEmitter } from 'node:events'
import { beforeEach, describe, expect, it, vi } from 'vitest'

type Route =
  | { status?: number; body: unknown; raw?: string }
  | 'error'
  | 'timeout'
  | 'badjson'

const net = vi.hoisted(() => ({
  routes: new Map<string, unknown>(),
  requests: [] as Array<{ hostname: string; path: string; port: number }>,
}))

vi.mock('node:http', () => {
  const request = (
    opts: { hostname: string; path: string; port: number },
    cb: (res: EventEmitter & { statusCode?: number; resume: () => void }) => void
  ) => {
    net.requests.push({ hostname: opts.hostname, path: opts.path, port: opts.port })
    const req = new EventEmitter() as EventEmitter & {
      end: () => void
      destroy: () => void
    }
    req.destroy = () => {}
    req.end = () => {
      const route = net.routes.get(`${opts.hostname}${opts.path}`) as Route | undefined
      setImmediate(() => {
        if (route === undefined || route === 'error') {
          req.emit('error', new Error('ECONNREFUSED'))
          return
        }
        if (route === 'timeout') {
          req.emit('timeout')
          return
        }
        const res = new EventEmitter() as EventEmitter & {
          statusCode?: number
          resume: () => void
        }
        res.resume = () => {}
        if (route === 'badjson') {
          res.statusCode = 200
          cb(res)
          res.emit('data', Buffer.from('{not json'))
          res.emit('end')
          return
        }
        res.statusCode = route.status ?? 200
        cb(res)
        if (res.statusCode < 400) {
          const text = route.raw ?? JSON.stringify(route.body)
          // split into two chunks, one a string, to cover chunk handling
          res.emit('data', Buffer.from(text.slice(0, 5)))
          res.emit('data', text.slice(5))
          res.emit('end')
        }
      })
    }
    return req
  }
  return { default: { request }, request }
})

import { probeWledControllerCapabilities } from './wled_capabilities'

const HOST = '10.0.0.7'

function serve(host: string, endpoint: 'info' | 'state' | 'cfg', route: Route) {
  net.routes.set(`${host}/json/${endpoint}`, route)
}

beforeEach(() => {
  net.routes.clear()
  net.requests.length = 0
})

describe('probeWledControllerCapabilities', () => {
  it('reports an empty host without probing', async () => {
    const caps = await probeWledControllerCapabilities('   ')
    expect(caps.reachable).toBe(false)
    expect(caps.warnings[0]).toMatch(/Missing host/)
    expect(net.requests).toHaveLength(0)
  })

  it('reports an unreachable controller when nothing answers', async () => {
    const caps = await probeWledControllerCapabilities(HOST)
    expect(caps).toMatchObject({
      host: HOST,
      reachable: false,
      ledCount: 0,
      supportsPixel: false,
      defaultOutputMode: 'auto',
    })
    expect(caps.warnings[0]).toMatch(/unreachable/)
    expect(net.requests.every((r) => r.port === 80)).toBe(true)
  })

  it('strips a URL scheme from the host', async () => {
    serve('wled.local', 'info', { body: { leds: { count: 10 }, ver: ' 0.14 ' } })
    const caps = await probeWledControllerCapabilities('http://wled.local/')
    expect(caps.host).toBe('wled.local')
    expect(caps.reachable).toBe(true)
    expect(caps.firmware).toBe('0.14')
  })

  it('treats HTTP errors, timeouts and bad JSON as "no answer"', async () => {
    serve(HOST, 'info', { status: 500, body: {} })
    serve(HOST, 'state', 'timeout')
    serve(HOST, 'cfg', 'badjson')
    const caps = await probeWledControllerCapabilities(HOST)
    expect(caps.reachable).toBe(false)
  })

  it('detects a pixel strip and RGBW support from /json/info', async () => {
    serve(HOST, 'info', { body: { leds: { count: 150, rgbw: true, maxseg: 32 }, ver: '0.15.0', ip: HOST } })
    serve(HOST, 'state', { body: { seg: [{ id: 0, start: 0, stop: 150, on: true, n: 'Roof' }] } })
    serve(HOST, 'cfg', { body: { hw: { led: { ins: [{ start: 0, len: 150, type: 22, pin: [2] }] } } } })
    const caps = await probeWledControllerCapabilities(HOST)
    expect(caps).toMatchObject({
      reachable: true,
      ledCount: 150,
      maxSegments: 32,
      supportsPixel: true,
      supportsPixelRgb: true,
      supportsPixelRgbw: true,
      supportsRealtimeUdp: true,
      supportsPwm3: false,
      supportsPwm4: false,
      defaultOutputMode: 'pixel',
      firmware: '0.15.0',
      ip: HOST,
    })
    expect(caps.segments).toEqual([
      { id: 0, name: 'Roof', start: 0, stop: 150, length: 150, active: true },
    ])
    expect(caps.buses[0]).toMatchObject({ isPixel: true, length: 150, isAnalogPwm: false })
    expect(caps.warnings).toEqual([])
  })

  it('RGB-only strips report no RGBW support', async () => {
    serve(HOST, 'info', { body: { leds: { count: 30, rgbw: false } } })
    const caps = await probeWledControllerCapabilities(HOST)
    expect(caps.supportsPixel).toBe(true)
    expect(caps.supportsPixelRgbw).toBe(false)
  })

  it('accepts "w"/string flags for RGBW', async () => {
    serve(HOST, 'info', { body: { leds: { count: 30, w: 'true' } } })
    expect((await probeWledControllerCapabilities(HOST)).supportsPixelRgbw).toBe(true)
    serve(HOST, 'info', { body: { leds: { count: 30, rgbw: 'no' } } })
    expect((await probeWledControllerCapabilities(HOST)).supportsPixelRgbw).toBe(false)
    serve(HOST, 'info', { body: { leds: { count: 30, rgbw: 1 } } })
    expect((await probeWledControllerCapabilities(HOST)).supportsPixelRgbw).toBe(true)
  })

  it('detects analog PWM controllers: 3-channel RGB and 4-channel RGBW', async () => {
    serve(HOST, 'info', { body: { leds: { count: 1 } } })
    serve(HOST, 'cfg', {
      body: { hw: { led: { ins: [{ start: 0, len: 1, type: 40, pin: [12, 13, 14] }] } } },
    })
    serve(HOST, 'state', { body: { seg: [] } })
    const rgb = await probeWledControllerCapabilities(HOST)
    expect(rgb.supportsPwm3).toBe(true)
    expect(rgb.buses[0]).toMatchObject({ channels: 3, isAnalogPwm: true, isPixel: false })

    serve(HOST, 'cfg', {
      body: { hw: { led: { ins: [{ start: 0, len: 1, type: 41, pin: [12, 13, 14, 15] }] } } },
    })
    const rgbw = await probeWledControllerCapabilities(HOST)
    expect(rgbw.supportsPwm4).toBe(true)
    expect(rgbw.buses[0].channels).toBe(4)
  })

  it('prefers pixel > pwm4 > pwm3 for the default output mode', async () => {
    serve(HOST, 'info', { body: { leds: { count: 0 } } })
    serve(HOST, 'state', { body: {} })
    serve(HOST, 'cfg', {
      body: {
        hw: {
          led: {
            ins: [
              { start: 0, len: 1, type: 40, pin: [1, 2, 3] },
              { start: 1, len: 1, type: 41, pin: [4, 5, 6, 7] },
            ],
          },
        },
      },
    })
    const caps = await probeWledControllerCapabilities(HOST)
    expect(caps.defaultOutputMode).toBe('pwm4')
  })

  it('infers pixel output from the bus config alone and warns about it', async () => {
    serve(HOST, 'info', { body: { leds: { count: 0 } } })
    serve(HOST, 'state', { body: { seg: [] } })
    serve(HOST, 'cfg', { body: { hw: { led: { ins: [{ start: 0, len: 60, type: 22, pin: [2] }] } } } })
    const caps = await probeWledControllerCapabilities(HOST)
    expect(caps.supportsPixel).toBe(true)
    expect(caps.ledCount).toBe(60)
    expect(caps.warnings.join(' ')).toMatch(/inferred from bus config/)
  })

  it('warns when the output type cannot be identified', async () => {
    serve(HOST, 'info', { body: { leds: { count: 0 } } })
    serve(HOST, 'state', { body: {} })
    serve(HOST, 'cfg', { body: {} })
    const caps = await probeWledControllerCapabilities(HOST)
    expect(caps.reachable).toBe(true)
    expect(caps.supportsPixel).toBe(false)
    expect(caps.defaultOutputMode).toBe('auto')
    expect(caps.warnings.join(' ')).toMatch(/could not be identified/)
  })

  it('falls back to the IP from /json/info when /json/cfg fails on the given host', async () => {
    serve('wled.local', 'info', { body: { leds: { count: 5 }, ip: '10.9.9.9' } })
    serve('10.9.9.9', 'cfg', { body: { led: { ins: [{ start: 0, len: 5, type: 22, pin: [2] }] } } })
    const caps = await probeWledControllerCapabilities('wled.local')
    expect(caps.ip).toBe('10.9.9.9')
    expect(caps.buses).toHaveLength(1)
    expect(net.requests.some((r) => r.hostname === '10.9.9.9' && r.path === '/json/cfg')).toBe(true)
  })

  it('computes segment extents from len/stop and sorts by id', async () => {
    serve(HOST, 'info', { body: { leds: { count: 100 } } })
    serve(HOST, 'state', {
      body: {
        seg: [
          { id: 2, start: 50, len: 30 },
          { id: 0, start: 0, stop: 20, on: false },
          { id: 3, start: 20, stop: 20 },
          'junk',
          { id: 5, start: 90, stop: 90, n: '  ' },
        ],
      },
    })
    const caps = await probeWledControllerCapabilities(HOST)
    expect(caps.segments.map((s) => s.id)).toEqual([0, 2, 3, 5])
    const byId = Object.fromEntries(caps.segments.map((s) => [s.id, s]))
    expect(byId[0]).toMatchObject({ start: 0, stop: 20, length: 20, active: false })
    expect(byId[2]).toMatchObject({ start: 50, stop: 80, length: 30, name: 'Segment 3' })
    expect(byId[3]).toMatchObject({ start: 20, stop: 20, length: 0 })
    expect(byId[5]).toMatchObject({ length: 0, name: 'Segment 6' })
    expect(caps.ledCount).toBeGreaterThanOrEqual(100)
    expect(caps.maxSegments).toBeGreaterThanOrEqual(4)
  })

  it('never reports negative or non-finite counts for hostile input', async () => {
    serve(HOST, 'info', { body: { leds: { count: -50, maxseg: 'x' } } })
    serve(HOST, 'state', { body: { seg: [{ id: -3, start: -10, len: -5 }] } })
    serve(HOST, 'cfg', { body: { hw: { led: { ins: [{ start: 'a', len: -1, type: 'z' }, null] } } } })
    const caps = await probeWledControllerCapabilities(HOST)
    expect(caps.ledCount).toBeGreaterThanOrEqual(0)
    expect(caps.maxSegments).toBeGreaterThanOrEqual(0)
    for (const s of caps.segments) {
      expect(s.start).toBeGreaterThanOrEqual(0)
      expect(s.stop).toBeGreaterThanOrEqual(s.start)
      expect(s.length).toBeGreaterThanOrEqual(0)
    }
    for (const b of caps.buses) expect(b.length).toBeGreaterThanOrEqual(0)
  })
})
