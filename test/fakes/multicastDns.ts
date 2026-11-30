/**
 * Fake `multicast-dns`: no UDP 5353 socket is ever opened.
 *
 *   const answers = [{ name: 'wled-abc._wled._tcp.local', type: 'A', data: '127.0.0.1' }]
 *   mdnsFake.respond({ answers })        // emits 'response' on every instance
 *   mdnsFake.queries                     // every query() the app made
 *
 * Optionally auto-answer queries:
 *   mdnsFake.onQuery((q) => ({ answers: [...] }))
 */
import { EventEmitter } from 'node:events'

export interface FakeMdnsPacket {
  id?: number
  type?: 'query' | 'response'
  flags?: number
  questions?: Array<{ name: string; type?: string; class?: string }>
  answers?: Array<Record<string, unknown>>
  additionals?: Array<Record<string, unknown>>
  authorities?: Array<Record<string, unknown>>
}

export interface RecordedQuery {
  instance: FakeMdns
  query: unknown
  type?: unknown
}

type AutoResponder = (query: RecordedQuery) => FakeMdnsPacket | null | undefined

const instances: FakeMdns[] = []
const queries: RecordedQuery[] = []
let autoResponder: AutoResponder | null = null

export class FakeMdns extends EventEmitter {
  readonly options: unknown
  destroyed = false

  constructor(options?: unknown) {
    super()
    this.options = options
    instances.push(this)
  }

  query(query: unknown, type?: unknown, ..._rest: unknown[]): void {
    if (this.destroyed) return
    const recorded: RecordedQuery = { instance: this, query, type }
    queries.push(recorded)
    if (autoResponder) {
      const packet = autoResponder(recorded)
      if (packet) {
        queueMicrotask(() => {
          if (!this.destroyed) {
            this.emit('response', normalizePacket(packet), fakeRinfo())
          }
        })
      }
    }
  }

  respond(_response: unknown, ..._rest: unknown[]): void {
    /* recorded nowhere: Captivate does not answer mDNS queries */
  }

  destroy(cb?: () => void): void {
    this.destroyed = true
    this.removeAllListeners()
    if (cb) queueMicrotask(cb)
  }

  update(): void {}
}

function normalizePacket(packet: FakeMdnsPacket): FakeMdnsPacket {
  return {
    id: 0,
    type: 'response',
    flags: 0,
    questions: [],
    answers: [],
    additionals: [],
    authorities: [],
    ...packet,
  }
}

function fakeRinfo() {
  return { address: '127.0.0.1', family: 'IPv4', port: 5353, size: 0 }
}

export const mdnsFake = {
  instances,
  queries,
  /** Emit a 'response' packet on every live instance. */
  respond(packet: FakeMdnsPacket) {
    for (const i of instances) {
      if (!i.destroyed) i.emit('response', normalizePacket(packet), fakeRinfo())
    }
  },
  /** Emit an 'error' on every live instance (e.g. EADDRINUSE). */
  error(err: Error) {
    for (const i of instances) {
      if (!i.destroyed && i.listenerCount('error') > 0) i.emit('error', err)
    }
  },
  onQuery(responder: AutoResponder | null) {
    autoResponder = responder
  },
  reset() {
    // Instances created at import time (module singletons) stay alive across
    // tests; only clear recordings and responders.
    queries.length = 0
    autoResponder = null
  },
}

function makeMdns(options?: unknown): FakeMdns {
  return new FakeMdns(options)
}

export default makeMdns
