/**
 * Harness for the LAN remote-control server (src/main/engine/remoteControl):
 *
 *   const layout = makeStaticLayout()            // fake dist/remote + sibling dirs
 *   const h = await startRemoteServer({ layout }) // 127.0.0.1, free port, spy bridge
 *   const c = await h.connect()                   // RecordingClient (real `ws`)
 *   await c.authenticate(h.pin)
 *   ...
 *   await h.dispose()                             // clients, server, nothing left open
 *
 * Waiting uses events plus a real-timer timeout captured at import, so it keeps
 * working while a test has `vi.useFakeTimers()` installed.
 */
import crypto from 'node:crypto'
import fs from 'node:fs'
import http from 'node:http'
import net from 'node:net'
import path from 'node:path'
import { vi } from 'vitest'
import WebSocket from 'ws'
import type { PayloadAction } from '@reduxjs/toolkit'
import {
  RemoteControlServer,
  type RemoteControlBridge,
} from 'main/engine/remoteControl/remoteControlServer'
import type { RemoteServerMessage } from 'shared/remoteControl'
import type { CleanReduxState } from 'renderer/redux/store'
import type { UserCommand } from 'shared/ipc_channels'
import { guardProcessErrors, captureProcessErrors, type ProcessErrorCapture } from './processErrors'
import { realClearTimeout, realSetTimeout, waitUntil } from './timing'

const REPO_ROOT = path.resolve(__dirname, '..', '..')
const TMP_BASE = path.join(REPO_ROOT, '.tmp-test')

export const TEST_PIN = '424242'

// Timing helpers live in ./timing (shared with the I1/I2 helpers); re-exported
// here under their old names.
export { realDelay, waitUntil, withinMs } from './timing'

// ---------------------------------------------------------------------------
// Static root
// ---------------------------------------------------------------------------

export interface StaticLayout {
  base: string
  /** The served root (stands in for dist/remote). */
  root: string
  /** `<base>/remote-secret`: a sibling whose name starts with the root's name. */
  siblingDir: string
  /** `<base>/outside.txt`: outside the root. */
  outsideFile: string
  indexHtml: string
  assetJs: string
  assetCss: string
  siblingSecret: string
  outsideSecret: string
  cleanup(): void
}

export function makeStaticLayout(): StaticLayout {
  fs.mkdirSync(TMP_BASE, { recursive: true })
  const base = fs.mkdtempSync(path.join(TMP_BASE, 'i3-remote-'))
  const root = path.join(base, 'remote')
  const siblingDir = path.join(base, 'remote-secret')
  fs.mkdirSync(path.join(root, 'assets'), { recursive: true })
  fs.mkdirSync(siblingDir)
  const indexHtml = '<!doctype html><title>remote</title><div id="root"></div>'
  const assetJs = 'console.log("remote bundle")'
  const assetCss = 'body{margin:0}'
  const siblingSecret = 'SIBLING-SECRET-do-not-serve'
  const outsideSecret = 'OUTSIDE-SECRET-do-not-serve'
  fs.writeFileSync(path.join(root, 'index.html'), indexHtml)
  fs.writeFileSync(path.join(root, 'assets', 'app.js'), assetJs)
  fs.writeFileSync(path.join(root, 'style.css'), assetCss)
  fs.writeFileSync(path.join(root, 'data.bin'), Buffer.from([1, 2, 3]))
  fs.writeFileSync(path.join(siblingDir, 'secret.txt'), siblingSecret)
  const outsideFile = path.join(base, 'outside.txt')
  fs.writeFileSync(outsideFile, outsideSecret)
  return {
    base,
    root,
    siblingDir,
    outsideFile,
    indexHtml,
    assetJs,
    assetCss,
    siblingSecret,
    outsideSecret,
    cleanup() {
      // Restore permissions a test may have removed before deleting.
      try {
        fs.chmodSync(path.join(root, 'assets', 'app.js'), 0o644)
      } catch {
        /* gone */
      }
      fs.rmSync(base, { recursive: true, force: true })
    },
  }
}

// ---------------------------------------------------------------------------
// Ports
// ---------------------------------------------------------------------------

/** A currently free loopback port (>= 1024, so clampRemotePort keeps it). */
export async function freePort(host = '127.0.0.1'): Promise<number> {
  const [port] = await freePorts(1, host)
  return port!
}

/**
 * `n` distinct free ports: every listener is held until all are chosen, so the
 * OS cannot hand out the same port twice.
 */
export async function freePorts(n: number, host = '127.0.0.1'): Promise<number[]> {
  const servers: net.Server[] = []
  try {
    for (let i = 0; i < n; i++) {
      const srv = net.createServer()
      servers.push(srv)
      await new Promise<void>((resolve, reject) => {
        srv.once('error', reject)
        srv.listen(0, host, () => resolve())
      })
    }
    return servers.map((srv) => (srv.address() as net.AddressInfo).port)
  } finally {
    await Promise.all(
      servers.map((srv) => new Promise<void>((resolve) => srv.close(() => resolve())))
    )
  }
}

// ---------------------------------------------------------------------------
// Bridge spy
// ---------------------------------------------------------------------------

export interface SpyBridge extends RemoteControlBridge {
  broadcastDispatch: ReturnType<typeof vi.fn<(action: PayloadAction<unknown>) => void>>
  broadcastUserCommand: ReturnType<typeof vi.fn<(command: UserCommand) => void>>
  getControlState: ReturnType<typeof vi.fn<() => CleanReduxState | null>>
}

/** A fake control-state snapshot; the server treats it as opaque. */
export function fakeControlState(): CleanReduxState {
  return { marker: 'control-state-snapshot' } as unknown as CleanReduxState
}

export function makeSpyBridge(snapshot: CleanReduxState | null = fakeControlState()): SpyBridge {
  return {
    broadcastDispatch: vi.fn<(action: PayloadAction<unknown>) => void>(),
    broadcastUserCommand: vi.fn<(command: UserCommand) => void>(),
    getControlState: vi.fn<() => CleanReduxState | null>(() => snapshot),
  }
}

// ---------------------------------------------------------------------------
// Recording client
// ---------------------------------------------------------------------------

export type Received =
  | { kind: 'json'; msg: RemoteServerMessage; raw: string }
  | { kind: 'other'; raw: string }

export interface RecordOptions {
  /**
   * Message types that are only counted (see `count()`), never parsed or kept.
   * Use for high-volume streams such as `time_state` so long runs do not
   * retain hundreds of MB.
   */
  countOnly?: readonly RemoteServerMessage['type'][]
}

const TYPE_PREFIX_RE = /^\{"type":"([a-z_]+)"/

export class RecordingClient {
  readonly received: Received[] = []
  readonly socket: WebSocket
  closeCode: number | null = null
  closeReason = ''
  closed = false
  readonly errors: Error[] = []
  readonly pings: number[] = []
  private readonly counts = new Map<string, number>()

  constructor(socket: WebSocket, { countOnly = [] }: RecordOptions = {}) {
    this.socket = socket
    const skip = new Set<string>(countOnly)
    socket.on('message', (data, isBinary) => {
      if (!isBinary && skip.size > 0) {
        const head = (data as Buffer).subarray(0, 40).toString('latin1')
        const t = TYPE_PREFIX_RE.exec(head)?.[1]
        if (t !== undefined && skip.has(t)) {
          this.counts.set(t, (this.counts.get(t) ?? 0) + 1)
          return
        }
      }
      const raw = isBinary ? `<binary ${String((data as Buffer).length)}>` : data.toString()
      try {
        const msg = JSON.parse(raw) as RemoteServerMessage
        this.received.push({ kind: 'json', msg, raw })
        const t = (msg as { type?: unknown } | null)?.type
        if (typeof t === 'string') this.counts.set(t, (this.counts.get(t) ?? 0) + 1)
      } catch {
        this.received.push({ kind: 'other', raw })
      }
    })
    socket.on('ping', () => this.pings.push(performance.now()))
    socket.on('close', (code, reason) => {
      this.closed = true
      this.closeCode = code
      this.closeReason = reason.toString()
    })
    socket.on('error', (err) => this.errors.push(err))
  }

  /** How many messages of `type` arrived (retained or count-only). */
  count(type: RemoteServerMessage['type']): number {
    return this.counts.get(type) ?? 0
  }

  get messages(): RemoteServerMessage[] {
    return this.received.flatMap((r) => (r.kind === 'json' ? [r.msg] : []))
  }

  get types(): string[] {
    return this.messages.map((m) => m.type)
  }

  ofType<T extends RemoteServerMessage['type']>(
    type: T
  ): Extract<RemoteServerMessage, { type: T }>[] {
    return this.messages.filter((m) => m.type === type) as Extract<
      RemoteServerMessage,
      { type: T }
    >[]
  }

  /** Every byte of text received so far (to search for leaked values). */
  get allText(): string {
    return this.received.map((r) => r.raw).join('\n')
  }

  send(msg: unknown): void {
    this.socket.send(typeof msg === 'string' ? msg : JSON.stringify(msg))
  }

  async waitFor(
    pred: (m: RemoteServerMessage, all: RemoteServerMessage[]) => boolean,
    { timeoutMs = 3000, from = 0, label = 'message' } = {}
  ): Promise<RemoteServerMessage> {
    let found: RemoteServerMessage | undefined
    await waitUntil(
      () => {
        const all = this.messages
        found = all.slice(from).find((m) => pred(m, all))
        return found !== undefined
      },
      { timeoutMs, label }
    )
    return found!
  }

  waitForType(type: RemoteServerMessage['type'], opts: { timeoutMs?: number; from?: number } = {}) {
    return this.waitFor((m) => m.type === type, { ...opts, label: `'${type}'` })
  }

  async waitClosed(timeoutMs = 3000): Promise<void> {
    await waitUntil(() => this.closed, { timeoutMs, label: 'socket close' })
  }

  /**
   * Ordering barrier: send a message that always gets an immediate reply
   * (`ping` -> `pong` when authenticated, `auth_fail` otherwise) and wait for
   * it. Anything the server sent to this socket before handling it has then
   * arrived.
   */
  async barrier(): Promise<void> {
    const from = this.messages.length
    this.send({ type: 'ping' })
    await this.waitFor((m) => m.type === 'pong' || m.type === 'auth_fail', {
      from,
      label: 'barrier reply',
    })
  }

  async authenticate(pin: string): Promise<RemoteServerMessage> {
    const from = this.messages.length
    this.send({ type: 'auth', pin })
    return this.waitFor((m) => m.type === 'auth_ok' || m.type === 'auth_fail', {
      from,
      label: 'auth reply',
    })
  }

  async close(): Promise<void> {
    if (this.closed) return
    if (this.socket.readyState === WebSocket.CONNECTING) {
      this.socket.terminate()
    } else {
      this.socket.close()
    }
    try {
      await this.waitClosed(2000)
    } catch {
      this.socket.terminate()
      await this.waitClosed(2000)
    }
  }
}

export async function connectClient(
  url: string,
  options: WebSocket.ClientOptions = {},
  record: RecordOptions = {}
): Promise<RecordingClient> {
  const socket = new WebSocket(url, options)
  const client = new RecordingClient(socket, record)
  await new Promise<void>((resolve, reject) => {
    socket.once('open', () => resolve())
    socket.once('error', reject)
    socket.once('unexpected-response', (_req, res) =>
      reject(new Error(`unexpected-response ${String(res.statusCode)}`))
    )
  })
  return client
}

// ---------------------------------------------------------------------------
// Raw WebSocket (for frames the `ws` client refuses to send)
// ---------------------------------------------------------------------------

/** Complete a WebSocket upgrade by hand and return the raw TCP socket. */
export function rawUpgrade(
  port: number,
  host = '127.0.0.1',
  headers: Record<string, string> = {}
): Promise<net.Socket> {
  return new Promise((resolve, reject) => {
    const req = http.request({
      host,
      port,
      path: '/',
      headers: {
        Connection: 'Upgrade',
        Upgrade: 'websocket',
        'Sec-WebSocket-Version': '13',
        'Sec-WebSocket-Key': crypto.randomBytes(16).toString('base64'),
        ...headers,
      },
    })
    req.on('upgrade', (_res, socket) => resolve(socket))
    req.on('response', (res) => reject(new Error(`no upgrade: ${String(res.statusCode)}`)))
    req.on('error', reject)
    req.end()
  })
}

/** Encode one client->server frame. `mask: false` produces a protocol violation. */
export function encodeFrame(
  opcode: number,
  payload: Buffer,
  { mask = true, fin = true, rsv1 = false }: { mask?: boolean; fin?: boolean; rsv1?: boolean } = {}
): Buffer {
  const len = payload.length
  const head: number[] = [(fin ? 0x80 : 0) | (rsv1 ? 0x40 : 0) | (opcode & 0x0f)]
  const maskBit = mask ? 0x80 : 0
  if (len < 126) head.push(maskBit | len)
  else if (len < 65536) head.push(maskBit | 126, (len >> 8) & 0xff, len & 0xff)
  else {
    head.push(maskBit | 127, 0, 0, 0, 0)
    head.push((len >>> 24) & 0xff, (len >>> 16) & 0xff, (len >>> 8) & 0xff, len & 0xff)
  }
  if (!mask) return Buffer.concat([Buffer.from(head), payload])
  const key = crypto.randomBytes(4)
  const body = Buffer.alloc(len)
  for (let i = 0; i < len; i++) body[i] = payload[i]! ^ key[i % 4]!
  return Buffer.concat([Buffer.from(head), key, body])
}

// ---------------------------------------------------------------------------
// HTTP
// ---------------------------------------------------------------------------

export interface HttpResult {
  status: number
  headers: http.IncomingHttpHeaders
  body: string
}

/**
 * GET with the path sent verbatim (no client-side normalisation). Rejects and
 * destroys the connection after `timeoutMs` (real clock), so a response the
 * server never ends cannot keep the server from closing.
 */
export function rawGet(
  port: number,
  rawPath: string,
  {
    host = '127.0.0.1',
    headers = {},
    timeoutMs = 3000,
  }: { host?: string; headers?: Record<string, string>; timeoutMs?: number } = {}
): Promise<HttpResult> {
  return new Promise((resolve, reject) => {
    const req = http.request({ host, port, path: rawPath, method: 'GET', headers, agent: false })
    const timer = realSetTimeout(() => {
      req.destroy(new Error(`GET ${rawPath}: no complete response within ${String(timeoutMs)} ms`))
    }, timeoutMs)
    req.on('close', () => realClearTimeout(timer))
    req.on('response', (res) => {
      const chunks: Buffer[] = []
      res.on('data', (c: Buffer) => chunks.push(c))
      res.on('end', () =>
        resolve({
          status: res.statusCode ?? 0,
          headers: res.headers,
          body: Buffer.concat(chunks).toString('utf8'),
        })
      )
      res.on('error', reject)
    })
    req.on('error', reject)
    req.end()
  })
}

// ---------------------------------------------------------------------------
// Uncaught-exception capture
// ---------------------------------------------------------------------------

export interface UncaughtCapture {
  readonly errors: unknown[]
  /** Mark recorded errors as expected (characterisation tests of a known bug). */
  allow(): void
  readonly allowed: boolean
  restore(): void
}

/** View a shared `ProcessErrorCapture` as I3's flat-list `UncaughtCapture`. */
function asUncaughtCapture(cap: ProcessErrorCapture): UncaughtCapture {
  return {
    get errors() {
      return cap.errors.map((e) => e.error)
    },
    allow() {
      cap.allow()
    },
    get allowed() {
      return cap.allowed
    },
    restore() {
      cap.restore()
    },
  }
}

/**
 * Thin wrapper over `captureProcessErrors()` (test/helpers/processErrors.ts):
 * replaces every `uncaughtException` / `unhandledRejection` listener
 * (including Vitest's) with a recorder, so a test can assert on what escaped.
 * `errors` lists uncaught exceptions and rejections together, in order.
 *
 * The capture itself only records: errors are NOT reported on their own. Use
 * `guardUncaught()` in a test file so a normal test that lets an error escape
 * fails; call it directly only when you assert on `errors` yourself.
 */
export function captureUncaught(): UncaughtCapture {
  return asUncaughtCapture(captureProcessErrors())
}

/**
 * `guardProcessErrors()` with I3's flat-list view: after each test the
 * listeners are restored, and a normal test (not `it.fails`) that recorded an
 * uncaught error fails, unless it called `uncaught.current.allow()`.
 * Call at the top level of a test file, before other `afterEach` hooks, so the
 * check runs last and also sees errors raised during teardown.
 */
export function guardUncaught(): { readonly current: UncaughtCapture } {
  const guard = guardProcessErrors()
  return {
    get current() {
      return asUncaughtCapture(guard.current)
    },
  }
}

// ---------------------------------------------------------------------------
// Server
// ---------------------------------------------------------------------------

interface ServerInternals {
  clients: Set<{ socket: WebSocket; authenticated: boolean }>
}

/** Server-side view of connected clients (private field, read-only use). */
export function serverClients(server: RemoteControlServer) {
  return [...(server as unknown as ServerInternals).clients]
}

export interface RemoteServerHarness {
  server: RemoteControlServer
  bridge: SpyBridge
  port: number
  pin: string
  host: string
  layout: StaticLayout
  wsUrl: string
  httpUrl: string
  clients: RecordingClient[]
  connect(options?: WebSocket.ClientOptions, record?: RecordOptions): Promise<RecordingClient>
  /** Connect and authenticate with the right PIN. */
  connectAuthed(record?: RecordOptions): Promise<RecordingClient>
  dispose(): Promise<void>
}

export async function startRemoteServer({
  layout,
  pin = TEST_PIN,
  bridge = makeSpyBridge(),
  port,
  host = '127.0.0.1',
  staticRoot,
}: {
  layout: StaticLayout
  pin?: string
  bridge?: SpyBridge
  port?: number
  host?: string
  staticRoot?: string
}): Promise<RemoteServerHarness> {
  const p = port ?? (await freePort(host))
  const server = new RemoteControlServer({ enabled: true, port: p, pin }, bridge, {
    host,
    staticRoot: staticRoot ?? layout.root,
  })
  const status = await server.start()
  if (!status.running) throw new Error(`server did not start: ${String(status.lastError)}`)
  const clients: RecordingClient[] = []
  const wsUrl = `ws://${host}:${String(p)}/`
  const h: RemoteServerHarness = {
    server,
    bridge,
    port: p,
    pin,
    host,
    layout,
    wsUrl,
    httpUrl: `http://${host}:${String(p)}`,
    clients,
    async connect(options, record) {
      const c = await connectClient(wsUrl, options, record)
      clients.push(c)
      return c
    },
    async connectAuthed(record) {
      const c = await h.connect(undefined, record)
      const reply = await c.authenticate(pin)
      if (reply.type !== 'auth_ok') throw new Error(`auth failed: ${JSON.stringify(reply)}`)
      return c
    },
    async dispose() {
      await Promise.all(clients.map((c) => c.close().catch(() => undefined)))
      await server.stop()
    },
  }
  return h
}
