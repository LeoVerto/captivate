/**
 * I3: the remote-control HTTP static server and the WebSocket upgrade.
 *
 * Temporary layout (test/helpers/remoteControlHarness.ts makeStaticLayout):
 *   <base>/remote/            served root (stands in for dist/remote)
 *   <base>/remote-secret/     sibling whose name starts with the root's name
 *   <base>/outside.txt        outside the root
 */
import fs from 'node:fs'
import net from 'node:net'
import path from 'node:path'
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest'
import { RemoteControlServer } from 'main/engine/remoteControl/remoteControlServer'
import {
  connectClient,
  freePort,
  guardUncaught,
  makeSpyBridge,
  makeStaticLayout,
  rawGet,
  realDelay,
  startRemoteServer,
  TEST_PIN,
  waitUntil,
  type RemoteServerHarness,
  type StaticLayout,
} from 'test/helpers/remoteControlHarness'

// First, so its afterEach runs last (after dispose) and sees teardown errors.
const uncaught = guardUncaught()

let layout: StaticLayout
let h: RemoteServerHarness | undefined

/** chmod 0o000 does not deny reads to root, and is meaningless on Windows. */
const CANNOT_MAKE_UNREADABLE = process.platform === 'win32' || process.getuid?.() === 0

beforeAll(() => {
  layout = makeStaticLayout()
})
afterAll(() => layout.cleanup())
afterEach(async () => {
  await h?.dispose()
  h = undefined
})

describe('static files', () => {
  it('serves index.html at / with an HTML content type', async () => {
    h = await startRemoteServer({ layout })
    for (const p of ['/', '/index.html', '/?pin=1']) {
      const res = await rawGet(h.port, p)
      expect(res.status, p).toBe(200)
      expect(res.headers['content-type'], p).toBe('text/html; charset=utf-8')
      expect(res.body, p).toBe(layout.indexHtml)
    }
  })

  it.each([
    ['/assets/app.js', 'application/javascript; charset=utf-8', () => layout.assetJs],
    ['/assets/app.js?v=123', 'application/javascript; charset=utf-8', () => layout.assetJs],
    ['/style.css', 'text/css; charset=utf-8', () => layout.assetCss],
    ['/data.bin', 'application/octet-stream', () => '\u0001\u0002\u0003'],
  ])('serves %s as %s with no-cache', async (p, type, body) => {
    h = await startRemoteServer({ layout })
    const res = await rawGet(h.port, p)
    expect(res.status).toBe(200)
    expect(res.headers['content-type']).toBe(type)
    expect(res.headers['cache-control']).toBe('no-cache')
    expect(res.body).toBe(body())
  })

  it('a directory request falls back to index.html', async () => {
    h = await startRemoteServer({ layout })
    const res = await rawGet(h.port, '/assets')
    expect(res.status).toBe(200)
    expect(res.body).toBe(layout.indexHtml)
  })

  it.fails('BUG-I3-08: a missing asset returns 404, not index.html with 200', async () => {
    h = await startRemoteServer({ layout })
    const res = await rawGet(h.port, '/assets/missing-chunk.js')
    expect(res.status).toBe(404)
  })

  it('characterisation (BUG-I3-08): a missing asset is answered with index.html as text/html', async () => {
    h = await startRemoteServer({ layout })
    const res = await rawGet(h.port, '/assets/missing-chunk.js')
    expect(res.status).toBe(200)
    expect(res.headers['content-type']).toBe('text/html; charset=utf-8')
    expect(res.body).toBe(layout.indexHtml)
  })

  it('with no index.html, a missing file is a 404 (not a crash)', async () => {
    const root = path.join(layout.base, 'empty-root')
    fs.mkdirSync(root, { recursive: true })
    h = await startRemoteServer({ layout, staticRoot: root })
    const res = await rawGet(h.port, '/nothing.js')
    expect(res.status).toBe(404)
    expect(uncaught.current.errors).toEqual([])
  })

  it('a missing static root does not start the server and reports why', async () => {
    const server = new RemoteControlServer(
      { enabled: true, port: await freePort(), pin: TEST_PIN },
      makeSpyBridge(),
      { host: '127.0.0.1', staticRoot: path.join(layout.base, 'does-not-exist') }
    )
    const status = await server.start()
    expect(status.running).toBe(false)
    expect(status.lastError).toMatch(/Remote UI not built/)
    await server.stop()
  })

  describe.skipIf(CANNOT_MAKE_UNREADABLE)(
    'unreadable static file (skipped when running as root or on Windows: chmod 0o000 cannot deny reads there)',
    () => {
      it.fails('BUG-I3-02: a file that exists but cannot be read is an error response, not an uncaught exception', async () => {
        h = await startRemoteServer({ layout })
        const file = path.join(layout.root, 'assets', 'app.js')
        fs.chmodSync(file, 0o000)
        try {
          await rawGet(h.port, '/assets/app.js', { timeoutMs: 500 }).catch(() => null)
          await realDelay(50)
          expect(uncaught.current.errors).toEqual([])
        } finally {
          fs.chmodSync(file, 0o644)
        }
      })

      it('characterisation (BUG-I3-02): the read-stream error escapes as an uncaught EACCES', async () => {
        h = await startRemoteServer({ layout })
        const file = path.join(layout.root, 'assets', 'app.js')
        fs.chmodSync(file, 0o000)
        try {
          await rawGet(h.port, '/assets/app.js', { timeoutMs: 500 }).catch(() => null)
          uncaught.current.allow()
          await waitUntil(() => uncaught.current.errors.length > 0, { label: 'uncaught EACCES' })
          expect((uncaught.current.errors[0] as NodeJS.ErrnoException).code).toBe('EACCES')
        } finally {
          fs.chmodSync(file, 0o644)
        }
      })
    }
  )

  it('a garbage HTTP request does not take the server down', async () => {
    h = await startRemoteServer({ layout })
    await new Promise<void>((resolve) => {
      const s = net.connect(h!.port, '127.0.0.1', () => s.end('NOT HTTP AT ALL\r\n\r\n'))
      s.on('error', () => undefined)
      s.on('close', () => resolve())
      s.resume()
    })
    expect((await rawGet(h.port, '/')).status).toBe(200)
    expect(uncaught.current.errors).toEqual([])
  })
})

describe('path traversal', () => {
  const ESCAPES = [
    '/../outside.txt',
    '/../../outside.txt',
    '/assets/../../outside.txt',
    '/assets/../../../outside.txt',
    '/%2e%2e/outside.txt',
    '/%2e%2e%2foutside.txt',
    '/..%2foutside.txt',
    '/..%2Foutside.txt',
    '/%252e%252e%252foutside.txt',
    '/..\\outside.txt',
    '//../outside.txt',
    '/./../outside.txt',
    '/../outside.txt?x=1',
    '/..;/outside.txt',
  ]

  it.each(ESCAPES)('does not serve a file outside the root: %s', async (p) => {
    h = await startRemoteServer({ layout })
    const res = await rawGet(h.port, p)
    expect(res.body).not.toContain(layout.outsideSecret)
    expect(res.status).not.toBe(500)
    expect(uncaught.current.errors).toEqual([])
  })

  it('encoded sibling-prefix paths stay blocked (they are not decoded at all)', async () => {
    h = await startRemoteServer({ layout })
    for (const p of ['/%2e%2e/remote-secret/secret.txt', '/..%2fremote-secret%2fsecret.txt']) {
      const res = await rawGet(h.port, p)
      expect(res.body, p).not.toContain(layout.siblingSecret)
    }
  })

  for (const p of ['/../remote-secret/secret.txt', '/assets/../../remote-secret/secret.txt']) {
    it.fails(`BUG-S4: does not serve a sibling directory whose name starts with the root's name: ${p}`, async () => {
      h = await startRemoteServer({ layout })
      const res = await rawGet(h.port, p)
      expect(res.body).not.toContain(layout.siblingSecret)
    })
  }

  it('characterisation (BUG-S4): the sibling file is returned verbatim with 200', async () => {
    h = await startRemoteServer({ layout })
    const res = await rawGet(h.port, '/../remote-secret/secret.txt')
    expect(res.status).toBe(200)
    expect(res.body).toBe(layout.siblingSecret)
  })
})

describe('WebSocket upgrade: Origin / Host', () => {
  it('accepts a same-origin browser upgrade', async () => {
    h = await startRemoteServer({ layout })
    const c = await connectClient(h.wsUrl, { origin: h.httpUrl })
    h.clients.push(c)
    expect((await c.authenticate(TEST_PIN)).type).toBe('auth_ok')
  })

  it('accepts an upgrade without an Origin header (non-browser client; characterisation)', async () => {
    h = await startRemoteServer({ layout })
    await h.connectAuthed()
  })

  it.fails('BUG-I3-09: refuses a WebSocket upgrade from a foreign Origin (cross-site WebSocket)', async () => {
    h = await startRemoteServer({ layout })
    const c = await connectClient(h.wsUrl, { origin: 'http://attacker.invalid' }).catch(
      (e: Error) => e
    )
    if (!(c instanceof Error)) h.clients.push(c)
    expect(c).toBeInstanceOf(Error)
  })

  it('characterisation (BUG-I3-09, S4): a foreign-Origin socket receives the status, including the PIN', async () => {
    h = await startRemoteServer({ layout })
    const c = await connectClient(h.wsUrl, { origin: 'http://attacker.invalid' })
    h.clients.push(c)
    await c.waitForType('status')
    expect(c.allText).toContain(TEST_PIN)
  })

  it('characterisation: any Host header is served (no DNS-rebinding check)', async () => {
    h = await startRemoteServer({ layout })
    const res = await rawGet(h.port, '/', { headers: { Host: 'rebind.attacker.invalid' } })
    expect(res.status).toBe(200)
    expect(res.body).toBe(layout.indexHtml)
  })
})
