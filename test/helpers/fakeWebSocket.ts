/**
 * Scriptable stand-in for the browser WebSocket, for the remote client.
 *
 *   const sockets = installFakeWebSocket()        // vi.stubGlobal, undone automatically
 *   sync.connect('ws://host/', '1234')
 *   const ws = sockets.last()
 *   ws.serverOpen()                               // -> client onopen -> sends {type:'auth'}
 *   ws.serverSend({ type: 'auth_ok' })            // server -> client JSON message
 *   ws.sentMessages()                             // parsed JSON the client sent
 *   ws.serverClose()                              // server/network drops the socket
 *
 * Like the real thing: `WebSocket.OPEN` and friends are static, `readyState`
 * starts CONNECTING, `send()` on a non-OPEN socket throws, and `close()` moves
 * to CLOSING; the `close` event is delivered only when the test calls
 * `deliverClose()` (real browsers fire it asynchronously, which is exactly
 * where stale-socket races live). Incoming messages are dropped unless OPEN.
 */
import { vi } from 'vitest'

export class FakeWebSocket {
  static readonly CONNECTING = 0
  static readonly OPEN = 1
  static readonly CLOSING = 2
  static readonly CLOSED = 3
  static instances: FakeWebSocket[] = []

  readonly url: string
  readyState: number = FakeWebSocket.CONNECTING
  sent: string[] = []
  closeCalls = 0

  onopen: ((ev?: unknown) => void) | null = null
  onmessage: ((ev: { data: unknown }) => void) | null = null
  onclose: ((ev?: unknown) => void) | null = null
  onerror: ((ev?: unknown) => void) | null = null

  constructor(url: string | URL) {
    // Mirror the browser: a malformed URL is a synchronous SyntaxError.
    this.url = new URL(String(url)).toString()
    FakeWebSocket.instances.push(this)
  }

  send(data: string) {
    if (this.readyState !== FakeWebSocket.OPEN) {
      throw new Error('InvalidStateError: WebSocket is not open')
    }
    this.sent.push(data)
  }

  close() {
    this.closeCalls += 1
    if (this.readyState === FakeWebSocket.CLOSED) return
    this.readyState = FakeWebSocket.CLOSING
  }

  // ---- test controls -------------------------------------------------------

  /** Handshake completes. */
  serverOpen() {
    this.readyState = FakeWebSocket.OPEN
    this.onopen?.({})
  }

  /**
   * Server -> client message (objects are JSON-encoded, strings sent raw).
   * Like a browser, nothing is delivered unless the socket is OPEN: messages
   * for a CONNECTING, CLOSING or CLOSED socket are dropped.
   */
  serverSend(message: unknown) {
    if (this.readyState !== FakeWebSocket.OPEN) return
    this.onmessage?.({
      data: typeof message === 'string' ? message : JSON.stringify(message),
    })
  }

  /** Network drop / server close: socket is CLOSED and `close` fires. */
  serverClose() {
    this.readyState = FakeWebSocket.CLOSED
    this.onclose?.({})
  }

  /** Deliver the `close` event for a socket the client closed itself. */
  deliverClose() {
    this.readyState = FakeWebSocket.CLOSED
    this.onclose?.({})
  }

  sentMessages<T = { type: string } & Record<string, unknown>>(): T[] {
    return this.sent.map((s) => JSON.parse(s) as T)
  }
}

export interface FakeSockets {
  all(): FakeWebSocket[]
  last(): FakeWebSocket
  count(): number
}

/** Replace `WebSocket` with FakeWebSocket for the current test. */
export function installFakeWebSocket(): FakeSockets {
  FakeWebSocket.instances = []
  vi.stubGlobal('WebSocket', FakeWebSocket)
  return {
    all: () => FakeWebSocket.instances,
    last: () => {
      const ws = FakeWebSocket.instances[FakeWebSocket.instances.length - 1]
      if (!ws) throw new Error('no WebSocket was created')
      return ws
    },
    count: () => FakeWebSocket.instances.length,
  }
}
