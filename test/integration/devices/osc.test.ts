/**
 * OSC over real UDP loopback: the listen socket lifecycle in
 * src/main/engine/oscConnection.ts (poll, bind errors, rebind, port change),
 * message/bundle routing into handleOsc with the real reducers, the
 * `/captivate/...` auto-publish (controlBusPublish -> OscConnection.sendTo),
 * and fuzzed datagrams.
 *
 * The listener binds a unique 127.x.y.z (seam: `bindAddress`) instead of
 * 0.0.0.0. Real timers with a short poll; waits are condition-based.
 */
import dgram from 'node:dgram'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import type { PayloadAction } from '@reduxjs/toolkit'
import * as OscConnection from 'main/engine/oscConnection'
import { handleOscMessage } from 'main/engine/handleOsc'
import { ThrottleMap } from 'main/engine/midiConnection'
import {
  publishControlBusTick,
  resetControlBusPublishState,
} from 'main/engine/controlBusPublish'
import { encodeOscMessage, oscInputID, type OscMessage } from 'shared/osc'
import type { OscConnections } from 'shared/connection'
import { midiListen, midiSetIsEditing } from 'renderer/redux/controlSlice'
import { getCleanReduxState, type ReduxStore } from 'renderer/redux/store'
import { initRealtimeState } from 'renderer/redux/realtimeStore'
import type { MidiAction } from 'renderer/redux/deviceState'
import { buildDemoProject } from 'test/fixtures/buildDemoProject'
import { storeFromProjectSave } from 'test/helpers/projectState'
import { startUdpCapture, uniqueLoopbackHost } from 'test/helpers/udpCapture'
import { trackUdpSockets, type UdpSocketTracker } from 'test/helpers/trackHandles'
import {
  assertNoProcessErrors,
  captureProcessErrors,
  type ProcessErrorCapture,
} from 'test/helpers/processErrors'

const POLL_MS = 25

let proc: ProcessErrorCapture | undefined
let sockets: UdpSocketTracker | undefined
let client: dgram.Socket | null = null
let demoSave: ReturnType<typeof buildDemoProject>['projectSave']

beforeAll(() => {
  demoSave = buildDemoProject().projectSave
})

beforeEach(() => {
  proc = captureProcessErrors()
  sockets = trackUdpSockets()
  resetControlBusPublishState()
})

afterEach(async (ctx) => {
  OscConnection.shutdownOsc()
  client?.close()
  client = null
  await new Promise((resolve) => setTimeout(resolve, 10))
  // closeSocket()/closeSendSocket() removeAllListeners() before close(), which
  // also drops the tracker's 'close' listener, so check the handle instead.
  const leaked = (sockets?.open ?? [])
    .filter((s) => /oscConnection/.test(s.stack) && isBound(s.socket))
    .map((s) => s.stack)
  sockets?.closeAll()
  assertNoProcessErrors(proc, ctx)
  expect(leaked, 'OSC sockets left open after shutdownOsc()').toEqual([])
})

interface Listener {
  host: string
  settings: { enabled: boolean; port: number }
  updates: OscConnections[]
  messages: OscMessage[]
  last(): OscConnections | undefined
  waitListening(port?: number): Promise<void>
  send(buf: Buffer, port?: number): Promise<void>
}

function listen(port = 9000, onMessage?: (m: OscMessage) => void): Listener {
  const l: Listener = {
    host: uniqueLoopbackHost(),
    settings: { enabled: true, port },
    updates: [],
    messages: [],
    last: () => l.updates.at(-1),
    async waitListening(p = l.settings.port) {
      await vi.waitFor(
        () => expect(l.last()).toMatchObject({ enabled: true, listening: true, port: p, error: null }),
        { timeout: 2000, interval: 5 }
      )
    },
    async send(buf, p = l.settings.port) {
      client ??= dgram.createSocket('udp4')
      await new Promise<void>((resolve, reject) =>
        client!.send(buf, p, l.host, (err) => (err ? reject(err) : resolve()))
      )
    },
  }
  OscConnection.maintain({
    update_ms: POLL_MS,
    onUpdate: (status) => l.updates.push(status),
    onMessage: (m) => {
      l.messages.push(m)
      onMessage?.(m)
    },
    getSettings: () => l.settings,
    bindAddress: l.host,
  })
  return l
}

function isBound(socket: dgram.Socket): boolean {
  try {
    socket.address()
    return true
  } catch {
    return false
  }
}

function oscSocketsOpen(): number {
  return (sockets?.open ?? []).filter((s) => /oscConnection/.test(s.stack) && isBound(s.socket)).length
}

function bundle(...elements: Buffer[]): Buffer {
  const head = Buffer.alloc(16)
  head.write('#bundle\0', 0, 'ascii')
  head.writeUInt32BE(0, 8)
  head.writeUInt32BE(1, 12) // timetag "immediately"
  const parts: Buffer[] = [head]
  for (const el of elements) {
    const size = Buffer.alloc(4)
    size.writeInt32BE(el.length, 0)
    parts.push(size, el)
  }
  return Buffer.concat(parts)
}

async function bindBlocker(host: string, port: number): Promise<dgram.Socket> {
  const blocker = dgram.createSocket({ type: 'udp4', reuseAddr: false })
  await new Promise<void>((resolve, reject) => {
    blocker.once('error', reject)
    blocker.bind(port, host, () => resolve())
  })
  return blocker
}

describe('OSC listen socket lifecycle', () => {
  it('binds the configured port, decodes messages and bundles, and reports status', async () => {
    const l = listen(9000)
    await l.waitListening()
    await l.send(encodeOscMessage('/captivate/master', [0.25]))
    await l.send(
      bundle(
        encodeOscMessage('/a', [{ type: 'i', value: 3 }]),
        bundle(encodeOscMessage('/b/c', [{ type: 's', value: 'x' }, { type: 'T' }]))
      )
    )
    await vi.waitFor(() => expect(l.messages).toHaveLength(3), { timeout: 2000, interval: 5 })
    expect(l.messages).toEqual([
      { address: '/captivate/master', args: [{ type: 'f', value: 0.25 }] },
      { address: '/a', args: [{ type: 'i', value: 3 }] },
      { address: '/b/c', args: [{ type: 's', value: 'x' }, { type: 'T' }] },
    ])
  })

  it('disable closes the socket; enable binds again', async () => {
    const l = listen(9000)
    await l.waitListening()
    l.settings.enabled = false
    await vi.waitFor(() => expect(l.last()).toMatchObject({ enabled: false, listening: false }), {
      timeout: 2000,
      interval: 5,
    })
    expect(oscSocketsOpen()).toBe(0)
    l.settings.enabled = true
    await l.waitListening()
    await l.send(encodeOscMessage('/x', [1]))
    await vi.waitFor(() => expect(l.messages).toHaveLength(1), { timeout: 2000, interval: 5 })
  })

  it('a port change rebinds: the old port goes quiet, the new one receives', async () => {
    const l = listen(9000)
    await l.waitListening(9000)
    l.settings.port = 9100
    await l.waitListening(9100)
    await l.send(encodeOscMessage('/old', [1]), 9000)
    await l.send(encodeOscMessage('/new', [1]), 9100)
    await vi.waitFor(() => expect(l.messages.map((m) => m.address)).toContain('/new'), {
      timeout: 2000,
      interval: 5,
    })
    await new Promise((resolve) => setTimeout(resolve, 50))
    expect(l.messages.map((m) => m.address)).toEqual(['/new'])
  })

  it('port busy: reports the bind error, retries every poll, and binds once the port frees up', async () => {
    const host = uniqueLoopbackHost()
    const blocker = await bindBlocker(host, 9000)
    const updates: OscConnections[] = []
    OscConnection.maintain({
      update_ms: POLL_MS,
      onUpdate: (s) => updates.push(s),
      onMessage: () => {},
      getSettings: () => ({ enabled: true, port: 9000 }),
      bindAddress: host,
    })
    await vi.waitFor(
      () => expect(updates.at(-1)).toMatchObject({ listening: false, error: expect.stringMatching(/EADDRINUSE/) }),
      { timeout: 2000, interval: 5 }
    )
    const errorsBefore = updates.filter((u) => u.error !== null).length
    await new Promise((resolve) => setTimeout(resolve, POLL_MS * 4))
    expect(updates.filter((u) => u.error !== null).length).toBeGreaterThan(errorsBefore) // retried
    await new Promise<void>((resolve) => blocker.close(() => resolve()))
    await vi.waitFor(() => expect(updates.at(-1)).toMatchObject({ listening: true, error: null }), {
      timeout: 2000,
      interval: 5,
    })
  })

  it('a socket error after bind closes it, reports it, and the next poll rebinds', async () => {
    const l = listen(9000)
    await l.waitListening()
    const listenSocket = sockets!.open.find((s) => /oscConnection/.test(s.stack) && isBound(s.socket))!.socket
    listenSocket.emit('error', Object.assign(new Error('recvmsg ENOBUFS'), { code: 'ENOBUFS' }))
    expect(l.last()).toMatchObject({ listening: false, error: 'recvmsg ENOBUFS' })
    await l.waitListening()
    await l.send(encodeOscMessage('/after', [1]))
    await vi.waitFor(() => expect(l.messages).toHaveLength(1), { timeout: 2000, interval: 5 })
  })

  it('fuzzed datagrams never crash the process and valid traffic still gets through', async () => {
    const store = storeFromProjectSave(demoSave)
    const dispatch = (a: PayloadAction<unknown>) => store.dispatch(a as never)
    learnInto(store, { type: 'setMaster' }, '/fader/1')
    const throttle = new ThrottleMap((m: OscMessage) => {
      handleOscMessage(m, getCleanReduxState(store.getState()), initRealtimeState(), () => {}, dispatch, () => {})
    }, 1000 / 60)
    const l = listen(9000, (m) => throttle.call(oscInputID(m.address), m))
    await l.waitListening()

    let seed = 42
    const rnd = (n: number) => {
      seed = (seed * 1103515245 + 12345) & 0x7fffffff
      return seed % n
    }
    const valid = encodeOscMessage('/fader/1', [0.5])
    const generators: (() => Buffer)[] = [
      () => Buffer.from(Array.from({ length: rnd(64) }, () => rnd(256))),
      () => {
        // valid message with random corruption
        const b = Buffer.from(valid)
        for (let i = 0; i < 3; i++) b[rnd(b.length)] = rnd(256)
        return b
      },
      () => Buffer.concat([Buffer.from('#bundle\0'), Buffer.alloc(8), Buffer.from([0x7f, 0xff, 0xff, 0xff])]),
      () => Buffer.concat([Buffer.from('/fader/1\0\0\0\0,fffffffffffffff\0'), Buffer.alloc(rnd(8))]),
      () => Buffer.concat([Buffer.from('/fader/1\0\0\0\0,b\0\0'), Buffer.from([0xff, 0xff, 0xff, 0xf0])]),
      () => encodeOscMessage('/fader/1', [{ type: 'f', value: Number.NaN }]),
      () => encodeOscMessage('/fader/1', [{ type: 'f', value: Number.POSITIVE_INFINITY }]),
      () => encodeOscMessage('/fader/1', [{ type: 's', value: 'loud' }]),
      () => {
        // deeply nested bundle (as deep as a datagram allows)
        let inner = encodeOscMessage('/fader/1', [0.1])
        for (let d = 0; d < 1000 && inner.length < 20000; d++) inner = bundle(inner)
        return inner
      },
    ]
    for (let i = 0; i < 400; i++) {
      await l.send(generators[rnd(generators.length)]!())
    }
    // UDP may drop under the burst; keep sending the valid value until it lands.
    await vi.waitFor(
      async () => {
        await l.send(valid)
        await new Promise((resolve) => setTimeout(resolve, 30))
        expect(store.getState().control.present.master).toBeCloseTo(0.5, 5)
      },
      { timeout: 3000, interval: 10 }
    )
    expect(l.last()).toMatchObject({ listening: true, error: null })
    expect(Number.isFinite(store.getState().control.present.master)).toBe(true)
  })

  // There is no error boundary between the socket 'message' event and the
  // action handlers (nor in ThrottleMap's trailing timer): any exception in a
  // handler becomes an uncaught exception in the main process.
  it.fails('BUG-I2-06: an exception in a message handler does not escape as an uncaught exception', async () => {
    let calls = 0
    const throttle = new ThrottleMap((_m: OscMessage) => {
      calls++
      throw new Error('handler failed')
    }, 1000 / 60)
    const l = listen(9000, (m) => throttle.call(oscInputID(m.address), m))
    await l.waitListening()
    await l.send(encodeOscMessage('/x', [0.1])) // leading call
    await l.send(encodeOscMessage('/x', [0.2])) // trailing call (timer)
    await vi.waitFor(() => expect(calls).toBe(2), { timeout: 2000, interval: 5 })
    expect(proc!.messages()).toEqual([])
  })
})

function learnInto(store: ReduxStore, action: MidiAction, address: string) {
  store.dispatch(midiSetIsEditing(true))
  store.dispatch(midiListen(action))
  const dispatch = (a: PayloadAction<unknown>) => store.dispatch(a as never)
  handleOscMessage(
    { address, args: [{ type: 'f', value: 0 }] },
    getCleanReduxState(store.getState()),
    initRealtimeState(),
    () => {},
    dispatch,
    () => {}
  )
  store.dispatch(midiSetIsEditing(false))
}

describe('OSC actions end to end (UDP -> handleOsc -> reducers)', () => {
  function rig() {
    const store = storeFromProjectSave(demoSave)
    const dispatch = (a: PayloadAction<unknown>) => store.dispatch(a as never)
    /** Messages that made it through the 60 Hz throttle into handleOscMessage. */
    const handled: OscMessage[] = []
    const throttle = new ThrottleMap((m: OscMessage) => {
      handleOscMessage(m, getCleanReduxState(store.getState()), initRealtimeState(), () => {}, dispatch, () => {})
      handled.push(m)
    }, 1000 / 60)
    const l = listen(9000, (m) => throttle.call(oscInputID(m.address), m))
    /** Send, then wait until the handler has run for it (no merging by the throttle). */
    const sendHandled = async (buf: Buffer) => {
      const before = handled.length
      await l.send(buf)
      await vi.waitFor(() => expect(handled.length).toBe(before + 1), { timeout: 2000, interval: 2 })
    }
    return { store, l, sendHandled }
  }

  it('learned slider and button addresses drive master and blackout (rising edge >= 0.5)', async () => {
    const { store, l, sendHandled } = rig()
    learnInto(store, { type: 'setMaster' }, '/fader/1')
    learnInto(store, { type: 'toggleBlackout' }, '/button/bo')
    await l.waitListening()
    await sendHandled(encodeOscMessage('/fader/1', [{ type: 'i', value: 127 }]))
    expect(store.getState().control.present.master).toBe(1)
    await sendHandled(encodeOscMessage('/button/bo', [1]))
    expect(store.getState().gui.blackout).toBe(true)
    // Held high: no re-fire. Release then press again: toggles back.
    await sendHandled(encodeOscMessage('/button/bo', [1]))
    expect(store.getState().gui.blackout).toBe(true)
    await sendHandled(encodeOscMessage('/button/bo', [0]))
    expect(store.getState().gui.blackout).toBe(true)
    await sendHandled(encodeOscMessage('/button/bo', [1]))
    expect(store.getState().gui.blackout).toBe(false)
  })

  it('a bundle of slider messages lands on the last value', async () => {
    const { store, l } = rig()
    learnInto(store, { type: 'setMaster' }, '/fader/1')
    await l.waitListening()
    await l.send(
      bundle(
        encodeOscMessage('/fader/1', [0.1]),
        encodeOscMessage('/fader/1', [0.2]),
        encodeOscMessage('/fader/1', [0.75])
      )
    )
    await vi.waitFor(() => expect(store.getState().control.present.master).toBeCloseTo(0.75, 5), {
      timeout: 2000,
      interval: 5,
    })
  })
})

describe('OSC auto-publish (/captivate/...)', () => {
  it('publishes the control bus to the send target, with heartbeats for the time addresses', async () => {
    const capture = await startUdpCapture({ port: 9001, host: uniqueLoopbackHost() })
    try {
      const state = getCleanReduxState(storeFromProjectSave(demoSave).getState())
      const cs = state.control.device.connectionSettings
      cs.oscSendEnabled = true
      cs.oscSendHost = capture.host
      cs.oscSendPort = capture.port
      state.control.master = 0.5
      const rt = initRealtimeState()
      const statuses: OscConnections[] = []
      // Only performance.now() is faked (publish clock); sockets and waits are real.
      vi.useFakeTimers({ toFake: ['performance'] })
      vi.advanceTimersByTime(5000)
      publishControlBusTick(state, rt, (s) => statuses.push(s))
      const decoded = async (address: string) => {
        const pkt = await capture.waitFor((p) => p.data.toString('ascii').startsWith(address + '\0'))
        const { decodeOscPacket } = await import('shared/osc')
        return decodeOscPacket(pkt.data)[0]
      }
      expect(await decoded('/captivate/master')).toEqual({
        address: '/captivate/master',
        args: [{ type: 'f', value: 0.5 }],
      })
      expect(await decoded('/captivate/time/playing')).toMatchObject({ args: [{ type: 'i' }] })
      expect(statuses.at(-1)).toMatchObject({ sendEnabled: true, sending: true, sendError: null })

      // Unchanged values are not re-sent; time addresses heartbeat after 1 s.
      await new Promise((resolve) => setTimeout(resolve, 30))
      capture.clear()
      vi.advanceTimersByTime(100)
      publishControlBusTick(state, rt)
      await new Promise((resolve) => setTimeout(resolve, 30))
      expect(capture.packets).toEqual([])
      vi.advanceTimersByTime(1000)
      publishControlBusTick(state, rt)
      const bpm = await capture.waitFor((p) => p.data.toString('ascii').startsWith('/captivate/time/bpm\0'))
      expect(bpm).toBeDefined()
      await new Promise((resolve) => setTimeout(resolve, 30))
      expect(capture.packets.filter((p) => p.data.toString('ascii').startsWith('/captivate/master\0'))).toEqual([])
    } finally {
      vi.useRealTimers()
      await capture.close()
    }
  })

  it('loop guard: send to 127.0.0.1 on the listen port is blocked with an error', () => {
    const state = getCleanReduxState(storeFromProjectSave(demoSave).getState())
    const cs = state.control.device.connectionSettings
    Object.assign(cs, { oscEnabled: true, oscPort: 9000, oscSendEnabled: true, oscSendHost: '127.0.0.1', oscSendPort: 9000 })
    const sendTo = vi.spyOn(OscConnection, 'sendTo')
    const statuses: OscConnections[] = []
    publishControlBusTick(state, initRealtimeState(), (s) => statuses.push(s))
    expect(sendTo).not.toHaveBeenCalled()
    expect(statuses.at(-1)).toMatchObject({ sending: false, sendError: expect.stringMatching(/loop guard/) })
  })

  // isLocalhostHost only knows the literal names (127.0.0.1, localhost, ::1,
  // 0.0.0.0). The listener binds 0.0.0.0, so any other 127/8 address (or the
  // machine's own LAN address) on the listen port loops back unguarded.
  it.fails('BUG-I2-07: loop guard also blocks other loopback addresses on the listen port', () => {
    const state = getCleanReduxState(storeFromProjectSave(demoSave).getState())
    const cs = state.control.device.connectionSettings
    Object.assign(cs, { oscEnabled: true, oscPort: 9000, oscSendEnabled: true, oscSendHost: '127.0.1.1', oscSendPort: 9000 })
    const sendTo = vi.spyOn(OscConnection, 'sendTo').mockImplementation(() => {})
    publishControlBusTick(state, initRealtimeState())
    expect(sendTo).not.toHaveBeenCalled()
  })
})
