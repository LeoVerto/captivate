/**
 * I3 end to end: the real browser client (src/remote/remoteSync.ts) against the
 * real server. Under node the client's global `WebSocket` is the `ws` package
 * (stubbed for this file; Vitest restores globals after each test).
 */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import WebSocket from 'ws'
import { buildRemoteWebSocketUrl, RemoteSync, type RemoteSyncHandlers } from 'remote/remoteSync'
import type { RealtimeState } from 'renderer/redux/realtimeStore'
import { initRealtimeState } from 'renderer/redux/realtimeStore'
import {
  makeStaticLayout,
  realDelay,
  startRemoteServer,
  TEST_PIN,
  waitUntil,
  type RemoteServerHarness,
  type StaticLayout,
} from 'test/helpers/remoteControlHarness'

let layout: StaticLayout
let h: RemoteServerHarness | undefined
let sync: RemoteSync | undefined

beforeAll(() => {
  layout = makeStaticLayout()
})
afterAll(() => layout.cleanup())
beforeEach(() => {
  vi.stubGlobal('WebSocket', WebSocket)
})
afterEach(async () => {
  sync?.disconnect()
  sync = undefined
  await h?.dispose()
  h = undefined
})

function makeHandlers() {
  return {
    onControlState: vi.fn(),
    onTimeState: vi.fn(),
    onDmxConnection: vi.fn(),
    onMidiConnection: vi.fn(),
    onDispatch: vi.fn(),
    onStatus: vi.fn(),
    onAuthOk: vi.fn(),
    onAuthFail: vi.fn(),
    // Not part of RemoteSyncHandlers today; a fix for BUG-C7 may add it.
    onDisconnect: vi.fn(),
  } satisfies RemoteSyncHandlers & Record<string, unknown>
}

async function connectSync(pin = TEST_PIN) {
  const harness = h ?? (await startRemoteServer({ layout }))
  h = harness
  const handlers = makeHandlers()
  const client = new RemoteSync(handlers)
  sync = client
  client.connect(buildRemoteWebSocketUrl(harness.httpUrl), pin)
  return { handlers, sync: client, h: harness }
}

describe('RemoteSync <-> RemoteControlServer', () => {
  it('builds ws:// from the page URL', () => {
    expect(buildRemoteWebSocketUrl('http://192.168.1.42:8765')).toBe('ws://192.168.1.42:8765/')
    expect(buildRemoteWebSocketUrl('https://host:1')).toBe('wss://host:1/')
  })

  it('authenticates, receives state, and its allowed dispatches reach the main dispatch path', async () => {
    const { handlers, sync, h } = await connectSync()
    await waitUntil(() => handlers.onAuthOk.mock.calls.length === 1, { label: 'onAuthOk' })
    await waitUntil(() => handlers.onControlState.mock.calls.length === 1, { label: 'onControlState' })
    expect(handlers.onControlState).toHaveBeenCalledWith({ marker: 'control-state-snapshot' })
    expect(sync.isConnected).toBe(true)
    await waitUntil(() => handlers.onStatus.mock.calls.length > 0, { label: 'onStatus' })

    h.server.broadcastTimeState(initRealtimeState() as RealtimeState)
    h.server.broadcastDispatch({ type: 'scenes/setMaster', payload: 0.3 })
    await waitUntil(() => handlers.onDispatch.mock.calls.length === 1, { label: 'onDispatch' })
    expect(handlers.onTimeState).toHaveBeenCalledTimes(1)

    // The client filters disallowed actions itself; the allowed one arrives.
    sync.sendDispatch({ type: 'dmx/addFixture', payload: {} })
    sync.sendDispatch({ type: 'scenes/setMaster', payload: 0.5 })
    sync.sendUserCommand({ type: 'SetBPM', bpm: 130 })
    await waitUntil(() => h.bridge.broadcastUserCommand.mock.calls.length === 1, {
      label: 'user command at server',
    })
    expect(h.bridge.broadcastDispatch.mock.calls).toEqual([[{ type: 'scenes/setMaster', payload: 0.5 }]])
    expect(h.bridge.broadcastUserCommand).toHaveBeenCalledWith({ type: 'SetBPM', bpm: 130 })
  })

  it('a wrong PIN reports onAuthFail and stays disconnected', async () => {
    const { handlers, sync } = await connectSync('000000')
    await waitUntil(() => handlers.onAuthFail.mock.calls.length === 1, { label: 'onAuthFail' })
    expect(handlers.onAuthFail).toHaveBeenCalledWith('Invalid PIN.')
    expect(sync.isConnected).toBe(false)
    expect(handlers.onControlState).not.toHaveBeenCalled()
  })

  it('characterisation (BUG-C7): after the server dies the client goes quiet; dispatches are dropped silently', async () => {
    const { handlers, sync, h } = await connectSync()
    await waitUntil(() => sync.isConnected, { label: 'connected' })
    await h.server.stop()
    await waitUntil(() => !sync.isConnected, { label: 'isConnected false' })
    sync.sendDispatch({ type: 'scenes/setMaster', payload: 0 })
    await realDelay(100)
    expect(h.bridge.broadcastDispatch).not.toHaveBeenCalled()
    // No handler is told about the disconnect.
    expect(handlers.onAuthFail).not.toHaveBeenCalled()
    expect(handlers.onDisconnect).not.toHaveBeenCalled()
  })

  it.fails('BUG-C7: the client tells the UI it lost the connection', async () => {
    const { handlers, sync, h } = await connectSync()
    await waitUntil(() => sync.isConnected, { label: 'connected' })
    await h.server.stop()
    await waitUntil(
      () => handlers.onDisconnect.mock.calls.length + handlers.onAuthFail.mock.calls.length > 0,
      { timeoutMs: 2000, label: 'a disconnect notification' }
    )
  })

  it.fails('BUG-C7: the client reconnects and re-authenticates when the server comes back', async () => {
    const { handlers, sync, h } = await connectSync()
    await waitUntil(() => sync.isConnected, { label: 'connected' })
    await h.server.stop()
    await waitUntil(() => !sync.isConnected, { label: 'disconnected' })
    const restarted = await h.server.start()
    expect(restarted.running).toBe(true)
    await waitUntil(() => handlers.onAuthOk.mock.calls.length >= 2, {
      timeoutMs: 5000,
      label: 'second onAuthOk',
    })
    expect(sync.isConnected).toBe(true)
  })
})

/**
 * Product decision P12 (remote session resume), not implemented yet: the test targets for the
 * fix of BUG-C7 (and the revocation part of BUG-I3-10). Turn each into a real
 * test when the fix lands. There is deliberately no "forget devices" button.
 */
describe('remote session resume (P12): remote auth survives reconnects within one running session', () => {
  it.todo('auth_ok issues an in-memory session token (never persisted)')
  it.todo('RemoteSync auto-reconnects after the socket drops')
  it.todo('a reconnect to the same running server resumes with the token: auth_ok without the PIN, then fresh state')
  it.todo('an unknown or revoked token is refused and the client falls back to asking for the PIN')
  it.todo('changing or regenerating the PIN revokes every token and drops every live socket')
  it.todo('restarting the app invalidates all tokens: the PIN is required again')
})
