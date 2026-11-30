/**
 * USB DMX connection lifecycle in the main process: ConnectionManager ->
 * DmxConnectionUsb -> SerialConnection -> serialport, over the serialport fake
 * with byte-level device emulation (test/helpers/serialDevices.ts).
 *
 * The 1 s poll is reproduced exactly as engine.ts runs it
 * (`setInterval(async () => { await cm.updateConnections(ids) }, 1000)`), so
 * the tests do not need the whole engine. Fake timers drive the poll, the
 * per-device send interval and the serial mock; serial I/O itself completes on
 * process.nextTick, which fake timers leave alone.
 */
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { ConnectionManager } from 'main/engine/connections/ConnectionManager'
import type { EngineContext } from 'main/engine/engineContext'
import { initRealtimeState, type RealtimeState } from 'renderer/redux/realtimeStore'
import type { CleanReduxState } from 'renderer/redux/store'
import type { DmxConnectionInfo } from 'shared/connection'
import { buildDemoProject } from 'test/fixtures/buildDemoProject'
import { cleanStateFromProjectSave } from 'test/helpers/projectState'
import {
  assertNoProcessErrors,
  captureProcessErrors,
  type ProcessErrorCapture,
} from 'test/helpers/processErrors'
import {
  ENTTEC_LABEL_SEND_DMX,
  decodeProMessage,
  emulateSerialDevices,
  type SerialDeviceEmulator,
} from 'test/helpers/serialDevices'
import {
  ARTNET_PORT,
  decodeArtDmx,
  startUdpCapture,
  uniqueLoopbackHost,
} from 'test/helpers/udpCapture'
import { serialFake } from 'test/fakes'

const PATH = '/dev/ttyUSB0'
const SERIAL = 'EN000001'

let baseState: CleanReduxState

beforeAll(() => {
  baseState = cleanStateFromProjectSave(buildDemoProject().projectSave)
})

interface Harness {
  cm: ConnectionManager
  state: CleanReduxState
  rt: RealtimeState
  usb: SerialDeviceEmulator
  statuses: DmxConnectionInfo[]
  pollErrors: unknown[]
  /** Same shape as the engine's DMX poll (engine.ts `_dmxConnectionPollHandle`). */
  startPoll(): void
  stop(): void
}

let h: Harness | null = null
let proc: ProcessErrorCapture | undefined

function makeHarness(connect: string[] = [SERIAL]): Harness {
  const state: CleanReduxState = structuredClone(baseState)
  state.control.device.connectable.dmx = connect
  state.control.device.connectable.artNet = []
  const rt = initRealtimeState()
  rt.dmxOut[0] = 255
  rt.dmxOut[1] = 128
  rt.dmxOut[511] = 7
  rt.dmxOutByUniverse = [rt.dmxOut]
  const ctx: EngineContext = { controlState: () => state, realtimeState: () => rt }
  const cm = new ConnectionManager(ctx)
  const statuses: DmxConnectionInfo[] = []
  const pollErrors: unknown[] = []
  let poll: ReturnType<typeof setInterval> | null = null
  const harness: Harness = {
    cm,
    state,
    rt,
    usb: emulateSerialDevices(),
    statuses,
    pollErrors,
    startPoll() {
      poll = setInterval(async () => {
        try {
          statuses.push(await cm.updateConnections(state.control.device.connectable.dmx))
        } catch (error) {
          pollErrors.push(error)
        }
      }, 1000)
    },
    stop() {
      if (poll !== null) clearInterval(poll)
      cm.shutdown()
    },
  }
  h = harness
  return harness
}

beforeEach(() => {
  proc = captureProcessErrors()
  vi.spyOn(console, 'log').mockImplementation(() => {})
  vi.spyOn(console, 'error').mockImplementation(() => {})
})

afterEach(async (ctx) => {
  h?.stop()
  h = null
  vi.useRealTimers()
  // Let close/destroy callbacks of the serial mock settle before restoring.
  await new Promise((resolve) => setImmediate(resolve))
  assertNoProcessErrors(proc, ctx)
})

function dmxFrames(usb: SerialDeviceEmulator, path = PATH) {
  return usb
    .writes(path)
    .map((w) => ({ at: w.at, msg: decodeProMessage(w.data) }))
    .filter((f) => f.msg?.label === ENTTEC_LABEL_SEND_DMX)
}

function openDmxFrames(usb: SerialDeviceEmulator, path = PATH) {
  return usb.writes(path).filter((w) => w.data.length === 513)
}

describe('USB DMX detection', () => {
  it('lists FTDI 0403:6001 adapters (and PID-only matches) as DMX devices, nothing else', async () => {
    const { cm, usb } = makeHarness([])
    usb.plug('/dev/ttyUSB0', { serialNumber: 'EN1' })
    usb.plug('/dev/ttyUSB1', { serialNumber: 'NOVID', vendorId: '' })
    usb.plug('/dev/ttyACM0', { serialNumber: 'ARDUINO', vendorId: '2341', productId: '0043' })
    usb.plug('/dev/ttyUSB2', { serialNumber: 'OTHERFTDI', vendorId: '0403', productId: '6015' })

    const status = await cm.updateConnections([])

    expect(status.serialports.map((p) => p.path).sort()).toEqual([
      '/dev/ttyACM0',
      '/dev/ttyUSB0',
      '/dev/ttyUSB1',
      '/dev/ttyUSB2',
    ])
    expect(status.available.map((d) => [d.connectionId, d.path]).sort()).toEqual([
      ['EN1', '/dev/ttyUSB0'],
      ['NOVID', '/dev/ttyUSB1'],
    ])
    // Listing never opens anything.
    expect(serialFake.openPorts()).toEqual([])
    expect(status.connected).toEqual([])
  })

  it('detects an Enttec Pro from its widget-parameters reply and an FTDI cable as Open DMX', async () => {
    vi.useFakeTimers()
    const { usb, startPoll, statuses } = makeHarness(['PRO1', 'OPEN1'])
    usb.plug('/dev/ttyUSB0', { serialNumber: 'PRO1', kind: 'pro' })
    usb.plug('/dev/ttyUSB1', { serialNumber: 'OPEN1', kind: 'open' })
    startPoll()

    await vi.advanceTimersByTimeAsync(1000) // first poll starts both opens
    await vi.advanceTimersByTimeAsync(1000) // detection done; second poll reports

    const last = statuses.at(-1)!
    expect([...last.connected].sort()).toEqual(['OPEN1', 'PRO1'])
    const byId = Object.fromEntries(last.available.map((d) => [d.connectionId, d]))
    expect(byId.PRO1).toMatchObject({ type: 'DmxUsbPro', name: 'Dmx Usb Pro' })
    expect(byId.OPEN1).toMatchObject({ type: 'OpenDmxUsb', name: 'Open Dmx Usb' })
    // The probe was sent to both (the Open DMX cable just never answers).
    expect(usb.writes('/dev/ttyUSB0')[0]!.data).toEqual(
      Buffer.from([0x7e, 0x03, 0x02, 0x00, 0x00, 0x00, 0xe7])
    )
    expect(usb.writes('/dev/ttyUSB1')[0]!.data).toEqual(
      Buffer.from([0x7e, 0x03, 0x02, 0x00, 0x00, 0x00, 0xe7])
    )
  })
})

describe('USB DMX output framing and rate', () => {
  it('Enttec Pro: label 6 frames, 0x7E..0xE7, length 513 LSB/MSB, start code 0, at 40 Hz', async () => {
    vi.useFakeTimers()
    const { usb, startPoll } = makeHarness()
    usb.plug(PATH, { serialNumber: SERIAL, kind: 'pro' })
    startPoll()
    await vi.advanceTimersByTimeAsync(1050) // poll -> open -> detect (reply on next tick)
    expect(dmxFrames(usb).length).toBeGreaterThan(0)
    const t0 = performance.now()
    await vi.advanceTimersByTimeAsync(1000)
    const frames = dmxFrames(usb).filter((f) => f.at > t0)

    expect(frames.length).toBeGreaterThanOrEqual(39)
    expect(frames.length).toBeLessThanOrEqual(41)
    for (const { msg } of frames) {
      expect(msg!.framed).toBe(true)
      expect(msg!.length).toBe(513)
      expect(msg!.data[0]).toBe(0x00) // DMX start code
      expect(msg!.data[1]).toBe(255) // slot 1
      expect(msg!.data[2]).toBe(128)
      expect(msg!.data[512]).toBe(7) // slot 512
    }
    const raw = usb.writes(PATH).at(-1)!.data
    // SOM, label 6, length 513 = 0x0201 little-endian, ..., EOM
    expect([raw[0], raw[1], raw[2], raw[3], raw.at(-1)]).toEqual([0x7e, 0x06, 0x01, 0x02, 0xe7])
    expect(raw.length).toBe(4 + 513 + 1)
  })

  it('Open DMX: break, mark-after-break, then start code 0 + 512 slots, at the configured 30 Hz', async () => {
    vi.useFakeTimers()
    const { usb, startPoll } = makeHarness()
    usb.plug(PATH, { serialNumber: SERIAL, kind: 'open' })
    startPoll()
    await vi.advanceTimersByTimeAsync(1000 + 300 + 50) // poll, open, 300 ms Pro probe timeout
    const t0 = performance.now()
    await vi.advanceTimersByTimeAsync(1000)

    const events = usb.events.filter(
      (e) => e.path === PATH && e.at > t0 && (e.kind === 'set' || e.kind === 'write')
    )
    const frames = events.filter((e) => e.kind === 'write')
    expect(frames.length).toBeGreaterThanOrEqual(29)
    expect(frames.length).toBeLessThanOrEqual(31)

    // Strictly: set(brk on) -> set(brk off) -> write, frame after frame.
    const seq = events
      .map((e) => (e.kind === 'write' ? 'W' : e.kind === 'set' && e.options.brk ? 'B' : 'M'))
      .join('')
    const start = seq.indexOf('B')
    expect(seq.slice(start, seq.lastIndexOf('W') + 1)).toMatch(/^(BMW)+$/)
    for (let i = start; i + 2 < events.length; i += 3) {
      const [brk, mab, write] = [events[i]!, events[i + 1]!, events[i + 2]!]
      expect(mab.at - brk.at).toBeGreaterThanOrEqual(1) // break >= 1 ms (DMX min 88 us)
      expect(write.at - mab.at).toBeGreaterThanOrEqual(1) // MAB >= 1 ms (DMX min 8 us)
    }
    for (const f of frames) {
      if (f.kind !== 'write') continue
      expect(f.data.length).toBe(513)
      expect(f.data[0]).toBe(0)
      expect([f.data[1], f.data[2], f.data[512]]).toEqual([255, 128, 7])
    }
  })

  it('Open DMX follows a refresh-rate change without reconnecting', async () => {
    vi.useFakeTimers()
    const { usb, startPoll, state } = makeHarness()
    usb.plug(PATH, { serialNumber: SERIAL, kind: 'open' })
    startPoll()
    await vi.advanceTimersByTimeAsync(1400)
    state.control.device.connectionSettings.openDmxRefreshRateHz = 10
    await vi.advanceTimersByTimeAsync(200) // next send tick notices the change
    const t0 = performance.now()
    await vi.advanceTimersByTimeAsync(1000)
    const frames = openDmxFrames(usb).filter((w) => w.at > t0)
    expect(frames.length).toBeGreaterThanOrEqual(9)
    expect(frames.length).toBeLessThanOrEqual(11)
    expect(usb.openRequests(PATH)).toBe(1)
  })
})

describe('USB DMX hot-plug', () => {
  it('unplug: the dead connection is pruned on the next poll; replug reconnects within one poll', async () => {
    vi.useFakeTimers()
    const { usb, startPoll, statuses } = makeHarness()
    usb.plug(PATH, { serialNumber: SERIAL, kind: 'pro' })
    startPoll()
    await vi.advanceTimersByTimeAsync(2000)
    expect(statuses.at(-1)!.connected).toEqual([SERIAL])

    usb.unplug(PATH) // gone from list(); the open port emits error + close
    await vi.advanceTimersByTimeAsync(1000)
    expect(statuses.at(-1)!.connected).toEqual([])
    expect(statuses.at(-1)!.available).toEqual([])
    const framesWhileUnplugged = dmxFrames(usb).length
    await vi.advanceTimersByTimeAsync(500)
    expect(dmxFrames(usb).length).toBe(framesWhileUnplugged)

    usb.plug(PATH, { serialNumber: SERIAL, kind: 'pro' })
    const replugAt = performance.now()
    await vi.advanceTimersByTimeAsync(1100) // the next poll opens it again
    const resumed = dmxFrames(usb).filter((f) => f.at > replugAt)
    expect(resumed.length).toBeGreaterThan(0)
    expect(resumed[0]!.at - replugAt).toBeLessThanOrEqual(1100)
    expect(usb.openRequests(PATH)).toBe(2)
    expect(serialFake.openPorts().filter((p) => p.path === PATH)).toHaveLength(1)
    await vi.advanceTimersByTimeAsync(1000)
    expect(statuses.at(-1)!.connected).toEqual([SERIAL])
  })

  it('a replug before the next poll (cable glitch) reconnects within two polls', async () => {
    vi.useFakeTimers()
    const { usb, startPoll, statuses } = makeHarness()
    usb.plug(PATH, { serialNumber: SERIAL, kind: 'pro' })
    startPoll()
    await vi.advanceTimersByTimeAsync(2000)
    usb.unplug(PATH)
    usb.plug(PATH, { serialNumber: SERIAL, kind: 'pro' })
    const replugAt = performance.now()
    await vi.advanceTimersByTimeAsync(2100)
    expect(dmxFrames(usb).filter((f) => f.at > replugAt).length).toBeGreaterThan(0)
    await vi.advanceTimersByTimeAsync(1000)
    expect(statuses.at(-1)!.connected).toEqual([SERIAL])
    expect(usb.openRequests(PATH)).toBe(2)
  })

  // ConnectionManager.updateConnections kicks off makeConnections (which skips
  // ids that still have a connection) *before* pruneConnections drops the dead
  // one, so a device that is listed again by the time of the poll waits a
  // second poll.
  it.fails('BUG-I2-01: a replug before the next poll (cable glitch) still reconnects within one poll', async () => {
    vi.useFakeTimers()
    const { usb, startPoll, statuses } = makeHarness()
    usb.plug(PATH, { serialNumber: SERIAL, kind: 'pro' })
    startPoll()
    await vi.advanceTimersByTimeAsync(2000)
    expect(statuses.at(-1)!.connected).toEqual([SERIAL])

    // Pulled and pushed back within the same poll window.
    usb.unplug(PATH)
    usb.plug(PATH, { serialNumber: SERIAL, kind: 'pro' })
    const replugAt = performance.now()
    await vi.advanceTimersByTimeAsync(1100)
    const resumed = dmxFrames(usb).filter((f) => f.at > replugAt)
    expect(resumed.length, 'frames within one poll of the replug').toBeGreaterThan(0)
  })
})

describe('USB DMX poll reentrancy (BUG-C5)', () => {
  // updateConnections() does not await makeConnections(), and nothing marks a
  // connection as "opening", so every poll while an open is in flight starts
  // another one for the same device.
  it.fails('BUG-C5: an open that takes longer than the 1 s poll is not started twice', async () => {
    vi.useFakeTimers()
    const { usb, startPoll } = makeHarness()
    usb.plug(PATH, { serialNumber: SERIAL, kind: 'pro', openDelayMs: 1500 })
    startPoll()
    await vi.advanceTimersByTimeAsync(5000)
    expect(usb.openRequests(PATH)).toBe(1)
  })

  it('with a slow open there is still exactly one live connection, and the status catches up', async () => {
    vi.useFakeTimers()
    const { usb, startPoll, statuses } = makeHarness()
    usb.plug(PATH, { serialNumber: SERIAL, kind: 'pro', openDelayMs: 1500 })
    startPoll()
    await vi.advanceTimersByTimeAsync(2000) // polls at 1 s and 2 s; first open still pending
    expect(statuses.map((s) => s.connected)).toEqual([[], []])
    await vi.advanceTimersByTimeAsync(3000)
    // The duplicate open hits the port lock (as a real driver would) and is dropped.
    expect(statuses.at(-1)!.connected).toEqual([SERIAL])
    expect(serialFake.openPorts().filter((p) => p.path === PATH && p.isOpen)).toHaveLength(1)
    const t0 = performance.now()
    await vi.advanceTimersByTimeAsync(1000)
    const frames = dmxFrames(usb).filter((f) => f.at > t0)
    expect(frames.length).toBeGreaterThanOrEqual(39)
    expect(frames.length).toBeLessThanOrEqual(41) // one sender, not two
  })

  it('overlapping polls (SerialPort.list slower than 1 s) do not open a fast device twice', async () => {
    vi.useFakeTimers()
    const { usb, startPoll, statuses } = makeHarness()
    usb.plug(PATH, { serialNumber: SERIAL, kind: 'pro' })
    const { SerialPort } = await import('test/fakes/serialport')
    const list = SerialPort.list
    vi.spyOn(SerialPort, 'list').mockImplementation(async () => {
      await new Promise((resolve) => setTimeout(resolve, 1500))
      return list()
    })
    startPoll()
    await vi.advanceTimersByTimeAsync(6000)
    expect(usb.openRequests(PATH)).toBe(1)
    expect(statuses.at(-1)!.connected).toEqual([SERIAL])
  })

  // DmxConnectionUsb's interval calls the async OpenDmxUsb.sendUniverse every
  // period without waiting for the previous frame's break/MAB set() calls.
  it.fails('BUG-C5: Open DMX frames never overlap when set() is slow (20 ms per control transfer)', async () => {
    vi.useFakeTimers()
    const { usb, startPoll } = makeHarness()
    usb.plug(PATH, { serialNumber: SERIAL, kind: 'open', setDelayMs: 20 })
    startPoll()
    await vi.advanceTimersByTimeAsync(1400)
    const t0 = performance.now()
    await vi.advanceTimersByTimeAsync(500)
    const seq = usb.events
      .filter((e) => e.path === PATH && e.at > t0 && (e.kind === 'set' || e.kind === 'write'))
      .map((e) => (e.kind === 'write' ? 'W' : e.kind === 'set' && e.options.brk ? 'B' : 'M'))
      .join('')
    const start = seq.indexOf('B')
    expect(seq.slice(start, seq.lastIndexOf('W') + 1)).toMatch(/^(BMW)+$/)
  })

  it('Open DMX frames stay in order while set() is fast enough for the period (5 ms)', async () => {
    vi.useFakeTimers()
    const { usb, startPoll } = makeHarness()
    usb.plug(PATH, { serialNumber: SERIAL, kind: 'open', setDelayMs: 5 })
    startPoll()
    await vi.advanceTimersByTimeAsync(1400)
    const t0 = performance.now()
    await vi.advanceTimersByTimeAsync(500)
    const seq = usb.events
      .filter((e) => e.path === PATH && e.at > t0 && (e.kind === 'set' || e.kind === 'write'))
      .map((e) => (e.kind === 'write' ? 'W' : e.kind === 'set' && e.options.brk ? 'B' : 'M'))
      .join('')
    const start = seq.indexOf('B')
    expect(seq.slice(start, seq.lastIndexOf('W') + 1)).toMatch(/^(BMW)+$/)
  })
})

describe('USB DMX Pro detection robustness (SerialConnection.writeAndAwaitReply)', () => {
  // writeAndAwaitReply resolves with the first 'data' chunk, so a reply that a
  // USB/OS read boundary splits fails the SOM/EOM check and a real Pro is
  // driven with Open DMX framing (break + raw slots), which it ignores.
  it.fails('BUG-I2-02: a widget reply split across two reads is still detected as a Pro', async () => {
    vi.useFakeTimers()
    const { usb, startPoll, statuses } = makeHarness()
    usb.plug(PATH, { serialNumber: SERIAL, kind: 'pro-split' })
    startPoll()
    await vi.advanceTimersByTimeAsync(2500)
    expect(statuses.at(-1)!.available[0]).toMatchObject({ type: 'DmxUsbPro' })
  })

  it('the leftover onData resolver neither leaks nor misroutes later device data', async () => {
    vi.useFakeTimers()
    const { usb, startPoll, statuses } = makeHarness()
    usb.plug(PATH, { serialNumber: SERIAL, kind: 'pro' })
    startPoll()
    await vi.advanceTimersByTimeAsync(1500)
    const binding = usb.binding(PATH)!
    const writesBefore = usb.writes(PATH).length
    // Unsolicited widget traffic (e.g. a late or repeated parameters reply).
    for (let i = 0; i < 50; i++) {
      binding.emitData(Buffer.from([0x7e, 0x03, 0x05, 0x00, 1, 2, 3, 4, 5, 0xe7]))
      await vi.advanceTimersByTimeAsync(20)
    }
    await vi.advanceTimersByTimeAsync(1000)
    expect(statuses.at(-1)!.available[0]).toMatchObject({ type: 'DmxUsbPro' })
    const later = usb.writes(PATH).slice(writesBefore)
    // Only DMX frames were written after detection: no re-probe, no reconnect.
    expect(later.every((w) => decodeProMessage(w.data)?.label === ENTTEC_LABEL_SEND_DMX)).toBe(true)
    expect(usb.openRequests(PATH)).toBe(1)
  })
})

describe('USB DMX failures mid-show', () => {
  it('a write error drops the connection, the next polls reconnect, and Art-Net keeps flowing', async () => {
    const capture = await startUdpCapture({ port: ARTNET_PORT, host: uniqueLoopbackHost() })
    try {
      vi.useFakeTimers()
      const { usb, startPoll, statuses, state } = makeHarness()
      state.control.device.connectable.artNet = [capture.host]
      usb.plug(PATH, { serialNumber: SERIAL, kind: 'pro' })
      startPoll()
      await vi.advanceTimersByTimeAsync(2000)
      expect(statuses.at(-1)!.connected).toEqual([SERIAL])

      usb.behaviour(PATH).failWrites = true
      const artNetBefore = capture.packets.length
      await vi.advanceTimersByTimeAsync(1000)
      expect(statuses.at(-1)!.connected).toEqual([]) // pruned: the stream closed itself
      usb.behaviour(PATH).failWrites = false
      const recoveredAt = performance.now()
      await vi.advanceTimersByTimeAsync(2100)
      expect(statuses.at(-1)!.connected).toEqual([SERIAL])
      expect(dmxFrames(usb).filter((f) => f.at > recoveredAt).length).toBeGreaterThan(0)

      // ~44 Hz Art-Net for the 3.1 s of USB trouble; datagrams arrive over real I/O.
      await capture.waitForCount(artNetBefore + 100, {
        match: (p) => decodeArtDmx(p.data) !== null,
      })
    } finally {
      vi.useRealTimers()
      await capture.close()
    }
  })

  it('one failing USB interface does not stop another', async () => {
    vi.useFakeTimers()
    const { usb, startPoll, statuses } = makeHarness(['A', 'B'])
    usb.plug('/dev/ttyUSB0', { serialNumber: 'A', kind: 'pro' })
    usb.plug('/dev/ttyUSB1', { serialNumber: 'B', kind: 'pro' })
    startPoll()
    await vi.advanceTimersByTimeAsync(2000)
    expect([...statuses.at(-1)!.connected].sort()).toEqual(['A', 'B'])
    usb.behaviour('/dev/ttyUSB0').failWrites = true
    const t0 = performance.now()
    await vi.advanceTimersByTimeAsync(1000)
    const bFrames = dmxFrames(usb, '/dev/ttyUSB1').filter((f) => f.at > t0)
    expect(bFrames.length).toBeGreaterThanOrEqual(39)
    expect(statuses.at(-1)!.connected).toEqual(['B'])
  })

  it('an open that keeps failing (EACCES / busy) is retried every poll without crashing', async () => {
    vi.useFakeTimers()
    const { usb, startPoll, statuses, pollErrors } = makeHarness()
    usb.plug(PATH, { serialNumber: SERIAL, kind: 'pro', failOpen: true })
    startPoll()
    await vi.advanceTimersByTimeAsync(3000)
    expect(usb.openRequests(PATH)).toBe(3)
    expect(statuses.at(-1)!.connected).toEqual([])
    expect(pollErrors).toEqual([])
    usb.behaviour(PATH).failOpen = false
    await vi.advanceTimersByTimeAsync(2000)
    expect(statuses.at(-1)!.connected).toEqual([SERIAL])
  })

  it('SerialPort.list() rejecting fails only that poll (the engine poll catches it)', async () => {
    vi.useFakeTimers()
    const { usb, startPoll, statuses, pollErrors } = makeHarness()
    usb.plug(PATH, { serialNumber: SERIAL, kind: 'pro' })
    const { SerialPort } = await import('test/fakes/serialport')
    vi.spyOn(SerialPort, 'list').mockRejectedValueOnce(new Error('udev: enumerate failed'))
    startPoll()
    await vi.advanceTimersByTimeAsync(3000)
    expect(pollErrors).toHaveLength(1)
    expect(statuses.at(-1)!.connected).toEqual([SERIAL])
  })

  it('shutdown closes every USB port and stops the send loop', async () => {
    vi.useFakeTimers()
    const harness = makeHarness()
    harness.usb.plug(PATH, { serialNumber: SERIAL, kind: 'pro' })
    harness.startPoll()
    await vi.advanceTimersByTimeAsync(2000)
    harness.stop()
    await vi.advanceTimersByTimeAsync(10)
    const n = dmxFrames(harness.usb).length
    await vi.advanceTimersByTimeAsync(500)
    expect(dmxFrames(harness.usb).length).toBe(n)
    expect(serialFake.openPorts().filter((p) => p.isOpen)).toEqual([])
  })
})
