/**
 * I3: LAN remote-control server, authentication and pre-auth exposure.
 *
 * Real RemoteControlServer on 127.0.0.1 + a free port, real `ws` clients, a spy
 * bridge standing in for the main-process dispatch path (ipcHandler's bridge
 * forwards `broadcastDispatch` to every renderer and `broadcastUserCommand` to
 * the engine). See docs/testing/findings/I3.md.
 */
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest'
import type { RealtimeState } from 'renderer/redux/realtimeStore'
import { initRealtimeState } from 'renderer/redux/realtimeStore'
import type { DmxConnectionInfo, MidiConnections } from 'shared/connection'
import {
  makeStaticLayout,
  serverClients,
  startRemoteServer,
  TEST_PIN,
  type RecordingClient,
  type RemoteServerHarness,
  type StaticLayout,
} from 'test/helpers/remoteControlHarness'

let layout: StaticLayout
let h: RemoteServerHarness

beforeAll(() => {
  layout = makeStaticLayout()
})
afterAll(() => layout.cleanup())
afterEach(async () => {
  await h?.dispose()
})

/** Wait out the 33 ms time-state throttle so the next broadcast is not dropped. */
async function broadcastEverything(harness: RemoteServerHarness) {
  harness.server.broadcastControlState({ marker: 'broadcast-control' } as never)
  await new Promise((r) => setTimeout(r, 40))
  harness.server.broadcastTimeState(initRealtimeState() as RealtimeState)
  harness.server.broadcastDmxConnection({ marker: 'dmx' } as unknown as DmxConnectionInfo)
  harness.server.broadcastMidiConnection({ marker: 'midi' } as unknown as MidiConnections)
  harness.server.broadcastDispatch({ type: 'scenes/setMaster', payload: 0.25 })
}

const STATE_TYPES = [
  'control_state',
  'time_state',
  'dmx_connection_update',
  'midi_connection_update',
  'dispatch',
]

describe('pre-auth exposure (S4)', () => {
  it('records what an unauthenticated socket receives on connect', async () => {
    h = await startRemoteServer({ layout })
    const c = await h.connect()
    await c.barrier()
    // Characterisation: one `status` on connect, then the barrier's auth_fail.
    expect(c.types).toEqual(['status', 'auth_fail'])
    const status = c.ofType('status')[0]!.status
    expect(Object.keys(status).sort()).toEqual(
      ['clientCount', 'enabled', 'pin', 'port', 'running', 'urls'].sort()
    )
  })

  it.fails('BUG-S4: the PIN is not sent to a socket that has not authenticated (on connect)', async () => {
    h = await startRemoteServer({ layout })
    const c = await h.connect()
    await c.barrier()
    expect(c.allText).not.toContain(TEST_PIN)
  })

  it.fails('BUG-S4: the PIN is not sent to unauthenticated sockets when another client authenticates or leaves', async () => {
    h = await startRemoteServer({ layout })
    const watcher = await h.connect()
    await watcher.barrier()
    const before = watcher.received.length
    const other = await h.connectAuthed()
    await other.close()
    await watcher.barrier()
    const later = watcher.received.slice(before).map((r) => r.raw).join('\n')
    expect(watcher.ofType('status').length).toBeGreaterThan(1) // status broadcasts did arrive
    expect(later).not.toContain(TEST_PIN)
  })

  it('never sends control/time/connection state or dispatches to unauthenticated sockets', async () => {
    h = await startRemoteServer({ layout })
    const unauth = await h.connect()
    const authed = await h.connectAuthed()
    await broadcastEverything(h)
    // The authenticated socket gets every broadcast ...
    await authed.waitForType('dispatch')
    for (const t of STATE_TYPES) expect(authed.types).toContain(t)
    // ... the unauthenticated one none of them.
    await unauth.barrier()
    expect(unauth.types.filter((t) => STATE_TYPES.includes(t))).toEqual([])
    expect(unauth.allText).not.toContain('broadcast-control')
  })

  it('does not count unauthenticated sockets as clients', async () => {
    h = await startRemoteServer({ layout })
    await h.connect()
    await h.connect()
    await h.connectAuthed()
    await waitClients(h, 3)
    expect(h.server.getStatus().clientCount).toBe(1)
  })
})

async function waitClients(harness: RemoteServerHarness, n: number) {
  const deadline = Date.now() + 2000
  while (serverClients(harness.server).length < n && Date.now() < deadline) {
    await new Promise((r) => setTimeout(r, 5))
  }
}

describe('authentication', () => {
  it('correct PIN: auth_ok, then the control-state snapshot, then status', async () => {
    h = await startRemoteServer({ layout })
    const c = await h.connect()
    const reply = await c.authenticate(TEST_PIN)
    expect(reply).toEqual({ type: 'auth_ok' })
    await c.waitForType('control_state')
    const afterAuth = c.types.slice(c.types.indexOf('auth_ok'))
    expect(afterAuth.slice(0, 3)).toEqual(['auth_ok', 'control_state', 'status'])
    expect(c.ofType('control_state')[0]!.state).toEqual({ marker: 'control-state-snapshot' })
    expect(h.bridge.getControlState).toHaveBeenCalledTimes(1)
    // and the session now receives live state
    h.server.broadcastTimeState(initRealtimeState() as RealtimeState)
    await c.waitForType('time_state')
  })

  it('correct PIN with no snapshot available: auth_ok and status, no control_state', async () => {
    h = await startRemoteServer({ layout, bridge: undefined })
    h.bridge.getControlState.mockReturnValue(null)
    const c = await h.connectAuthed()
    await c.barrier()
    expect(c.types).not.toContain('control_state')
    expect(c.types).toContain('auth_ok')
  })

  it('wrong PIN: auth_fail, no state, socket stays unauthenticated', async () => {
    h = await startRemoteServer({ layout })
    const c = await h.connect()
    const reply = await c.authenticate('000000')
    expect(reply).toEqual({ type: 'auth_fail', message: 'Invalid PIN.' })
    await broadcastEverything(h)
    await c.barrier()
    expect(c.types.filter((t) => STATE_TYPES.includes(t))).toEqual([])
    expect(c.types).not.toContain('auth_ok')
    expect(h.bridge.getControlState).not.toHaveBeenCalled()
  })

  it.each([
    ['number instead of string', Number(TEST_PIN)],
    ['PIN with whitespace', ` ${TEST_PIN} `],
    ['array', [TEST_PIN]],
    ['object', { pin: TEST_PIN }],
    ['null', null],
    ['missing', undefined],
    ['empty string', ''],
  ])('rejects a malformed PIN (%s) without crashing', async (_label, pin) => {
    h = await startRemoteServer({ layout })
    const c = await h.connect()
    const from = c.messages.length
    c.send({ type: 'auth', pin })
    const reply = await c.waitFor((m) => m.type === 'auth_ok' || m.type === 'auth_fail', { from })
    expect(reply.type).toBe('auth_fail')
    expect(c.closed).toBe(false)
  })

  it('dispatch and user_command before auth are rejected and never reach the dispatch path', async () => {
    h = await startRemoteServer({ layout })
    const c = await h.connect()
    const from = c.messages.length
    c.send({ type: 'dispatch', action: { type: 'scenes/setMaster', payload: 0 } })
    c.send({ type: 'user_command', command: { type: 'SetBPM', bpm: 200 } })
    c.send({ type: 'dispatch', action: { type: 'scenes/setAtmosArmed', payload: true } })
    await c.barrier()
    const replies = c.messages.slice(from)
    expect(replies.filter((m) => m.type === 'auth_fail')).toHaveLength(4) // 3 + barrier
    expect(replies.every((m) => m.type === 'auth_fail' && m.message === 'Authenticate first.')).toBe(true)
    expect(h.bridge.broadcastDispatch).not.toHaveBeenCalled()
    expect(h.bridge.broadcastUserCommand).not.toHaveBeenCalled()
  })

  it('a failed auth followed by a dispatch is still rejected', async () => {
    h = await startRemoteServer({ layout })
    const c = await h.connect()
    await c.authenticate('111111')
    c.send({ type: 'dispatch', action: { type: 'scenes/setMaster', payload: 0 } })
    await c.barrier()
    expect(h.bridge.broadcastDispatch).not.toHaveBeenCalled()
  })

  it('a correct PIN still works after a wrong one on the same socket (characterisation)', async () => {
    h = await startRemoteServer({ layout })
    const c = await h.connect()
    expect((await c.authenticate('111111')).type).toBe('auth_fail')
    expect((await c.authenticate(TEST_PIN)).type).toBe('auth_ok')
  })

  it('re-sending auth after auth_ok is ignored (no second snapshot)', async () => {
    h = await startRemoteServer({ layout })
    const c = await h.connectAuthed()
    c.send({ type: 'auth', pin: 'wrong' })
    await c.barrier()
    expect(c.types.filter((t) => t === 'auth_ok' || t === 'auth_fail')).toEqual(['auth_ok'])
    expect(h.bridge.getControlState).toHaveBeenCalledTimes(1)
  })

  describe('brute force', () => {
    const ATTEMPTS = 50

    async function wrongPins(c: RecordingClient, n: number) {
      for (let i = 0; i < n; i++) {
        const reply = await c.authenticate(String(100000 + i))
        if (reply.type !== 'auth_fail' || c.closed) return
      }
    }

    /**
     * The intended property, independent of mechanism: once N wrong PINs have
     * been tried, the attacker can no longer get attempts evaluated at full
     * speed. A lockout, a closed socket, a refused connection, "rejected
     * without evaluation" (auth_fail for the right PIN), or a back-off delay
     * all satisfy it. What must not happen is what happens today: further
     * attempts, pipelined, are evaluated immediately and the right PIN among
     * them is accepted within the window.
     */
    const FOLLOW_UPS = 20
    const WINDOW_MS = 1000

    /** Pipeline FOLLOW_UPS wrong PINs then the right one; was it accepted within WINDOW_MS? */
    async function acceptedQuickly(c: RecordingClient | null): Promise<boolean> {
      if (c === null || c.closed) return false
      const from = c.messages.length
      for (let i = 0; i < FOLLOW_UPS; i++) c.send({ type: 'auth', pin: String(300000 + i) })
      c.send({ type: 'auth', pin: TEST_PIN })
      try {
        await c.waitFor((m) => m.type === 'auth_ok', { from, timeoutMs: WINDOW_MS })
        return true
      } catch {
        return false // closed, rejected, or delayed past the window
      }
    }

    /** Send one wrong PIN; tolerate a delayed, missing or refused reply. */
    async function oneWrongPin(c: RecordingClient, pin: string) {
      const from = c.messages.length
      c.send({ type: 'auth', pin })
      await c.waitFor((m) => m.type === 'auth_fail', { from, timeoutMs: 200 }).catch(() => undefined)
    }

    it.fails(`BUG-S4: after ${ATTEMPTS} wrong PINs on one socket, further attempts are throttled, delayed or refused`, async () => {
      h = await startRemoteServer({ layout })
      const c = await h.connect()
      for (let i = 0; i < ATTEMPTS && !c.closed; i++) await oneWrongPin(c, String(100000 + i))
      expect(await acceptedQuickly(c)).toBe(false)
    })

    it.fails(`BUG-S4: after ${ATTEMPTS} wrong PINs from one address (fresh connections), further attempts are throttled, delayed or refused`, async () => {
      h = await startRemoteServer({ layout })
      for (let i = 0; i < ATTEMPTS; i++) {
        const c = await h.connect().catch(() => null)
        if (c === null) break // refused: already throttled
        await oneWrongPin(c, String(200000 + i))
        await c.close()
      }
      const c = await h.connect().catch(() => null)
      expect(await acceptedQuickly(c)).toBe(false)
    })

    it('characterisation: wrong PINs are answered without any delay', async () => {
      h = await startRemoteServer({ layout })
      const c = await h.connect()
      const t0 = performance.now()
      await wrongPins(c, ATTEMPTS)
      const perAttemptMs = (performance.now() - t0) / ATTEMPTS
      // No back-off: each reply is a loopback round trip (well under 50 ms).
      expect(perAttemptMs).toBeLessThan(50)
      expect(c.closed).toBe(false)
    })
  })
})
