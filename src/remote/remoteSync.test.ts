/**
 * RemoteSync is the phone/tablet side of remote control: it authenticates with
 * the PIN, applies what the host sends and forwards the operator's actions.
 * These tests use a scripted WebSocket (test/helpers/fakeWebSocket.ts).
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { PayloadAction } from '@reduxjs/toolkit'
import {
  installFakeWebSocket,
  type FakeSockets,
} from 'test/helpers/fakeWebSocket'
import {
  buildRemoteWebSocketUrl,
  RemoteSync,
  type RemoteSyncHandlers,
} from './remoteSync'
import { bindRemoteSync, send_dispatch_to_main, send_user_command } from './remoteIpc'

const ALLOWED: PayloadAction<unknown> = { type: 'scenes/setMaster', payload: 0.4 }
const BLACKOUT: PayloadAction<unknown> = { type: 'gui/setBlackout', payload: true }
const LOCAL_ONLY: PayloadAction<unknown> = { type: 'gui/setActivePage', payload: 'Mixer' }

function handlers() {
  return {
    onControlState: vi.fn(),
    onTimeState: vi.fn(),
    onDmxConnection: vi.fn(),
    onMidiConnection: vi.fn(),
    onDispatch: vi.fn(),
    onStatus: vi.fn(),
    onAuthOk: vi.fn(),
    onAuthFail: vi.fn(),
  } satisfies RemoteSyncHandlers
}

let sockets: FakeSockets
beforeEach(() => {
  sockets = installFakeWebSocket()
})

/** Connected and authenticated. */
function authenticated() {
  const h = handlers()
  const sync = new RemoteSync(h)
  sync.connect('ws://show.local:8765/', '123456')
  const ws = sockets.last()
  ws.serverOpen()
  ws.serverSend({ type: 'auth_ok' })
  return { sync, ws, h }
}

describe('buildRemoteWebSocketUrl', () => {
  it('maps http to ws and https to wss, keeping host and port', () => {
    expect(buildRemoteWebSocketUrl('http://192.168.1.42:8765')).toBe('ws://192.168.1.42:8765/')
    expect(buildRemoteWebSocketUrl('https://show.example.com')).toBe('wss://show.example.com/')
  })

  it('works on the page origin the remote UI builds in index.tsx', () => {
    expect(buildRemoteWebSocketUrl('http://localhost:5173')).toBe('ws://localhost:5173/')
  })

  it('keeps path and query', () => {
    expect(buildRemoteWebSocketUrl('http://h:1/ws?x=1')).toBe('ws://h:1/ws?x=1')
  })

  it('throws on something that is not a URL rather than returning garbage', () => {
    expect(() => buildRemoteWebSocketUrl('not a url')).toThrow()
    expect(() => buildRemoteWebSocketUrl('')).toThrow()
  })
})

describe('RemoteSync: authentication', () => {
  it('opens a socket to the given URL and sends the PIN once connected', () => {
    const sync = new RemoteSync(handlers())
    sync.connect('ws://show.local:8765/', '123456')
    const ws = sockets.last()
    expect(ws.url).toBe('ws://show.local:8765/')
    expect(ws.sent).toEqual([]) // nothing before the handshake completes
    ws.serverOpen()
    expect(ws.sentMessages()).toEqual([{ type: 'auth', pin: '123456' }])
  })

  it('is not "connected" until the host answers auth_ok', () => {
    const h = handlers()
    const sync = new RemoteSync(h)
    sync.connect('ws://x/', '1111')
    const ws = sockets.last()
    ws.serverOpen()
    expect(sync.isConnected).toBe(false)
    ws.serverSend({ type: 'auth_ok' })
    expect(sync.isConnected).toBe(true)
    expect(h.onAuthOk).toHaveBeenCalledTimes(1)
  })

  it('auth_fail reports the host message and stays disconnected', () => {
    const h = handlers()
    const sync = new RemoteSync(h)
    sync.connect('ws://x/', '0000')
    const ws = sockets.last()
    ws.serverOpen()
    ws.serverSend({ type: 'auth_fail', message: 'Wrong PIN' })
    expect(h.onAuthFail).toHaveBeenCalledWith('Wrong PIN')
    expect(h.onAuthOk).not.toHaveBeenCalled()
    expect(sync.isConnected).toBe(false)
  })

  it('does not send actions or commands before authentication', () => {
    const sync = new RemoteSync(handlers())
    sync.connect('ws://x/', '1')
    const ws = sockets.last()
    ws.serverOpen()
    sync.sendDispatch(ALLOWED)
    sync.sendUserCommand({ type: 'TapTempo' })
    expect(ws.sentMessages().map((m) => m.type)).toEqual(['auth'])
  })

  it('a bad URL throws from connect() and leaves the client disconnected', () => {
    const sync = new RemoteSync(handlers())
    expect(() => sync.connect('not a url', '1234')).toThrow()
    expect(sync.isConnected).toBe(false)
    expect(() => sync.sendDispatch(ALLOWED)).not.toThrow()
  })

  it('does not send the PIN again on later messages', () => {
    const { ws } = authenticated()
    ws.serverSend({ type: 'status', status: { running: true } })
    expect(ws.sentMessages().filter((m) => m.type === 'auth')).toHaveLength(1)
  })
})

describe('RemoteSync: routing host messages', () => {
  it('control_state -> onControlState', () => {
    const { ws, h } = authenticated()
    const state = { control: { master: 0.5 } }
    ws.serverSend({ type: 'control_state', state })
    expect(h.onControlState).toHaveBeenCalledWith(state)
  })

  it('time_state -> onTimeState', () => {
    const { ws, h } = authenticated()
    const state = { time: { bpm: 140 } }
    ws.serverSend({ type: 'time_state', state })
    expect(h.onTimeState).toHaveBeenCalledWith(state)
  })

  it('dispatch -> onDispatch with the action', () => {
    const { ws, h } = authenticated()
    ws.serverSend({ type: 'dispatch', action: BLACKOUT })
    expect(h.onDispatch).toHaveBeenCalledWith(BLACKOUT)
  })

  it('dmx/midi connection updates and status are routed to their handlers', () => {
    const { ws, h } = authenticated()
    ws.serverSend({ type: 'dmx_connection_update', payload: { id: 'dmx' } })
    ws.serverSend({ type: 'midi_connection_update', payload: { id: 'midi' } })
    ws.serverSend({ type: 'status', status: { running: true } })
    expect(h.onDmxConnection).toHaveBeenCalledWith({ id: 'dmx' })
    expect(h.onMidiConnection).toHaveBeenCalledWith({ id: 'midi' })
    expect(h.onStatus).toHaveBeenCalledWith({ running: true })
  })

  it('each message type reaches only its own handler', () => {
    const { ws, h } = authenticated()
    ws.serverSend({ type: 'time_state', state: {} })
    expect(h.onControlState).not.toHaveBeenCalled()
    expect(h.onDispatch).not.toHaveBeenCalled()
    expect(h.onTimeState).toHaveBeenCalledTimes(1)
  })

  it('ignores pong, unknown types, invalid JSON and non-objects without throwing', () => {
    const { ws, h } = authenticated()
    expect(() => {
      ws.serverSend({ type: 'pong' })
      ws.serverSend({ type: 'mystery' })
      ws.serverSend('not json {')
      ws.serverSend('null')
      ws.serverSend('42')
      ws.serverSend('')
    }).not.toThrow()
    for (const fn of Object.values(h)) {
      if (fn !== h.onAuthOk) expect(fn).not.toHaveBeenCalled()
    }
  })

  it('a throwing handler does not kill the socket or later messages', () => {
    const { ws, h, sync } = authenticated()
    h.onControlState.mockImplementationOnce(() => {
      throw new Error('reducer exploded')
    })
    expect(() => ws.serverSend({ type: 'control_state', state: {} })).not.toThrow()
    ws.serverSend({ type: 'time_state', state: { ok: true } })
    expect(h.onTimeState).toHaveBeenCalledWith({ ok: true })
    expect(sync.isConnected).toBe(true)
  })
})

describe('RemoteSync: sending', () => {
  it('forwards an allowed dispatch as a dispatch message', () => {
    const { sync, ws } = authenticated()
    sync.sendDispatch(ALLOWED)
    sync.sendDispatch(BLACKOUT)
    expect(ws.sentMessages().slice(1)).toEqual([
      { type: 'dispatch', action: ALLOWED },
      { type: 'dispatch', action: BLACKOUT },
    ])
  })

  it('never forwards local-only or malformed actions', () => {
    const { sync, ws } = authenticated()
    sync.sendDispatch(LOCAL_ONLY)
    sync.sendDispatch({ type: 'dmx/addFixture', payload: {} })
    sync.sendDispatch({ type: 'reset-state', payload: {} })
    sync.sendDispatch(undefined as unknown as PayloadAction<unknown>)
    expect(ws.sentMessages()).toHaveLength(1) // just the auth
  })

  it('forwards only allow-listed user commands', () => {
    const { sync, ws } = authenticated()
    sync.sendUserCommand({ type: 'TapTempo' })
    sync.sendUserCommand({ type: 'SetBPM', bpm: 128 })
    sync.sendUserCommand({ type: 'undo' } as never)
    expect(ws.sentMessages().slice(1)).toEqual([
      { type: 'user_command', command: { type: 'TapTempo' } },
      { type: 'user_command', command: { type: 'SetBPM', bpm: 128 } },
    ])
  })

  it('remoteIpc helpers go through the bound client', () => {
    const { sync, ws } = authenticated()
    bindRemoteSync(sync)
    send_dispatch_to_main(ALLOWED)
    send_user_command({ type: 'TapTempo' })
    expect(ws.sentMessages().slice(1).map((m) => m.type)).toEqual(['dispatch', 'user_command'])
  })

  it('does not throw when a send races a socket that is already closing', () => {
    const { sync, ws } = authenticated()
    ws.readyState = 2 // CLOSING, but onclose has not fired yet
    expect(() => sync.sendDispatch(ALLOWED)).not.toThrow()
    expect(ws.sentMessages()).toHaveLength(1)
  })
})

describe('RemoteSync: losing the connection (BUG-C7)', () => {
  it('goes not-connected when the socket closes, and stops sending', () => {
    const { sync, ws } = authenticated()
    ws.serverClose()
    expect(sync.isConnected).toBe(false)
    sync.sendDispatch(ALLOWED)
    expect(ws.sentMessages()).toHaveLength(1)
  })

  it('disconnect() closes the socket and goes not-connected', () => {
    const { sync, ws } = authenticated()
    sync.disconnect()
    expect(ws.closeCalls).toBe(1)
    expect(sync.isConnected).toBe(false)
  })

  it('disconnect() before any connect is harmless', () => {
    expect(() => new RemoteSync(handlers()).disconnect()).not.toThrow()
  })

  // RemoteSyncHandlers has no way to report a closed socket, so the UI cannot
  // tell the operator the remote is dead: it keeps showing the live app.
  it.fails('BUG-C7: tells the app when the connection is lost', () => {
    const { ws, h } = authenticated()
    const callsBefore = Object.values(h).reduce((n, fn) => n + fn.mock.calls.length, 0)
    ws.serverClose()
    const callsAfter = Object.values(h).reduce((n, fn) => n + fn.mock.calls.length, 0)
    expect(callsAfter).toBeGreaterThan(callsBefore)
  })

  it.fails('BUG-C7: reconnects on its own after an unexpected close', () => {
    vi.useFakeTimers()
    const { ws } = authenticated()
    ws.serverClose()
    vi.advanceTimersByTime(60_000)
    expect(sockets.count()).toBeGreaterThan(1)
  })

  it.fails('BUG-C7: sends keep-alive pings so a half-open Wi-Fi link is noticed', () => {
    vi.useFakeTimers()
    const { ws } = authenticated()
    vi.advanceTimersByTime(60_000)
    expect(ws.sentMessages().some((m) => m.type === 'ping')).toBe(true)
  })
})

describe('RemoteSync: reconnecting by hand', () => {
  it('connect() again closes the old socket and authenticates the new one', () => {
    const { sync, ws: first } = authenticated()
    sync.connect('ws://show.local:8765/', '123456')
    const second = sockets.last()
    expect(second).not.toBe(first)
    expect(first.closeCalls).toBe(1)
    expect(sync.isConnected).toBe(false) // new socket not yet authenticated
    second.serverOpen()
    expect(second.sentMessages()).toEqual([{ type: 'auth', pin: '123456' }])
    second.serverSend({ type: 'auth_ok' })
    expect(sync.isConnected).toBe(true)
  })

  // LATENT until C7 adds auto-reconnect: today connect() is only called from
  // the login form, and the old socket is long closed by then. The old socket's
  // `close` event arrives asynchronously, after the new connection exists; its
  // onclose still points at the same client and clears `authenticated`, so a
  // healthy new connection reports itself as dead and every action is dropped.
  // A reconnect loop (which closes and replaces sockets) makes it real.
  it.fails('BUG-U6-05 (latent): the late close event of a replaced socket does not drop the new connection', () => {
    const { sync, ws: first } = authenticated()
    sync.connect('ws://show.local:8765/', '123456')
    const second = sockets.last()
    second.serverOpen()
    second.serverSend({ type: 'auth_ok' })
    expect(sync.isConnected).toBe(true)

    first.deliverClose()
    expect(sync.isConnected).toBe(true)
  })
})
