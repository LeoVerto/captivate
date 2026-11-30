/**
 * USB DMX output: Enttec Open DMX and DMX USB Pro framing, refresh rates,
 * universe assignment, driven through the real SerialConnection on the fake
 * serialport (no hardware).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { serialFake } from 'test/fakes'
import { mulberry32 } from 'test/helpers/determinism'
import { SerialConnection } from '../SerialConnection'
import { createDmxConnection } from './DmxConnection'
import { DmxConnectionUsb } from './DmxConnectionUsb'
import DmxUsbPro, { isDmxUsbPro } from './DmxUsbPro'
import OpenDmxUsb from './OpenDmxUsb'
import type { DmxDeviceUsb_t } from 'shared/connection'
import type { EngineContext } from 'main/engine/engineContext'

const PATH = '/dev/ttyUSB-dmx'

function device(over: Partial<DmxDeviceUsb_t> = {}): DmxDeviceUsb_t {
  return { type: null, connectionId: 'dev-1', path: PATH, name: 'Dmx Usb Device', ...over }
}

function universeOf(fill: (i: number) => number): number[] {
  return Array.from({ length: 512 }, (_, i) => fill(i))
}

interface CtxOpts {
  universes?: number[][]
  dmxOut?: number[]
  settings?: Record<string, unknown>
}

function context(opts: CtxOpts = {}) {
  const realtime = {
    dmxOut: opts.dmxOut ?? universeOf(() => 0),
    dmxOutByUniverse: opts.universes ?? [universeOf(() => 0)],
  }
  const control = {
    control: {
      device: {
        connectionSettings: {
          openDmxRefreshRateHz: 30,
          universeCount: 1,
          dmxUniverseByDevice: {},
          dmxUsbUseWidgetProtocolByDevice: {},
          ...opts.settings,
        },
      },
    },
  }
  const ctx = {
    realtimeState: () => realtime,
    controlState: () => control,
  } as unknown as EngineContext
  return { ctx, realtime, control }
}

function recording(): Buffer {
  const port = serialFake.findOpen(PATH)
  return port?.mockPort?.recording ?? Buffer.alloc(0)
}

beforeEach(() => {
  serialFake.createPort(PATH, { vendorId: '0403', productId: '6001', manufacturer: 'FTDI' })
})

afterEach(() => {
  vi.useRealTimers()
})

describe('OpenDmxUsb frame', () => {
  async function sendOnce(universe: number[]) {
    vi.useFakeTimers()
    const connection = await SerialConnection.connect(PATH)
    const pending = OpenDmxUsb.sendUniverse(universe, connection)
    await vi.advanceTimersByTimeAsync(10)
    await pending
    await vi.advanceTimersByTimeAsync(5)
    const bytes = Buffer.from(recording())
    connection.disconnect()
    return bytes
  }

  it('writes a start code 0 followed by 512 slots (513 bytes)', async () => {
    const bytes = await sendOnce(universeOf((i) => i % 256))
    expect(bytes.length).toBe(513)
    expect(bytes[0]).toBe(0x00)
    for (let i = 0; i < 512; i++) expect(bytes[i + 1]).toBe(i % 256)
  })

  it('rounds, clamps and zeroes non-finite values', async () => {
    const u = universeOf(() => 0)
    u[0] = 300
    u[1] = -4
    u[2] = 1.5
    u[3] = Number.NaN
    u[4] = Number.POSITIVE_INFINITY
    u[5] = 254.6
    const bytes = await sendOnce(u)
    expect(Array.from(bytes.subarray(1, 7))).toEqual([255, 0, 2, 0, 0, 255])
  })

  it('zero-fills a short universe', async () => {
    const bytes = await sendOnce([9, 8, 7])
    expect(bytes.length).toBe(513)
    expect(Array.from(bytes.subarray(1, 5))).toEqual([9, 8, 7, 0])
    expect(bytes.subarray(4).every((b) => b === 0)).toBe(true)
  })

  it('refreshes at the configured Open DMX rate, 30 Hz by default', () => {
    const { ctx, control } = context()
    expect(OpenDmxUsb.refreshHz(ctx)).toBe(30)
    control.control.device.connectionSettings.openDmxRefreshRateHz = 25
    expect(OpenDmxUsb.refreshHz(ctx)).toBe(25)
    expect(OpenDmxUsb.name).toBe('Open Dmx Usb')
  })

  it('falls back to 30 Hz when there is no control state yet', () => {
    const ctx = { controlState: () => null, realtimeState: () => ({}) } as unknown as EngineContext
    expect(OpenDmxUsb.refreshHz(ctx)).toBe(30)
  })
})

describe('DmxUsbPro frame', () => {
  async function sendOnce(universe: number[]) {
    vi.useFakeTimers()
    const connection = await SerialConnection.connect(PATH)
    await DmxUsbPro.sendUniverse(universe, connection)
    await vi.advanceTimersByTimeAsync(5)
    const bytes = Buffer.from(recording())
    connection.disconnect()
    return bytes
  }

  it('frames "Send DMX Packet" (label 6) as 7E 06 LenLSB LenMSB 00 <512 slots> E7', async () => {
    const bytes = await sendOnce(universeOf((i) => (i * 7) % 256))
    expect(bytes.length).toBe(4 + 513 + 1)
    expect(bytes[0]).toBe(0x7e)
    expect(bytes[1]).toBe(0x06)
    expect(bytes.readUInt16LE(2)).toBe(513) // 512 slots + start code, little-endian
    expect(bytes[4]).toBe(0x00)
    for (let i = 0; i < 512; i++) expect(bytes[5 + i]).toBe((i * 7) % 256)
    expect(bytes[bytes.length - 1]).toBe(0xe7)
  })

  it('never lets a data byte escape the framing: values are bytes 0..255 (seeded)', async () => {
    const rng = mulberry32(14)
    const u = universeOf(() => Math.floor(rng() * 600 - 200))
    const bytes = await sendOnce(u)
    expect(bytes.length).toBe(518)
    for (let i = 0; i < 512; i++) {
      expect(bytes[5 + i]).toBe(Math.min(255, Math.max(0, Math.round(u[i]))))
    }
  })

  it('refreshes at a fixed 40 Hz', () => {
    expect(DmxUsbPro.refreshHz(context().ctx)).toBe(40)
    expect(DmxUsbPro.name).toBe('Dmx Usb Pro')
  })

  it('detects a Pro by its widget reply and not an Open DMX that stays silent', async () => {
    vi.useFakeTimers()
    const connection = await SerialConnection.connect(PATH)
    const port = serialFake.findOpen(PATH)!
    const detection = isDmxUsbPro(connection)
    await vi.advanceTimersByTimeAsync(1)
    // request was a "Get Widget Parameters" (label 3) frame
    expect(Array.from(recording().subarray(0, 4))).toEqual([0x7e, 0x03, 0x02, 0x00])
    port.mockPort!.emitData(Buffer.from([0x7e, 0x03, 0x05, 0x00, 1, 2, 3, 4, 5, 0xe7]))
    await vi.advanceTimersByTimeAsync(1)
    expect(await detection).toBe(true)
    connection.disconnect()
  })

  it('treats a silent device as not a Pro after the 300 ms timeout', async () => {
    vi.useFakeTimers()
    const connection = await SerialConnection.connect(PATH)
    const detection = isDmxUsbPro(connection)
    await vi.advanceTimersByTimeAsync(400)
    expect(await detection).toBe(false)
    connection.disconnect()
  })

  it('rejects a malformed reply', async () => {
    vi.useFakeTimers()
    const connection = await SerialConnection.connect(PATH)
    const port = serialFake.findOpen(PATH)!
    const detection = isDmxUsbPro(connection)
    await vi.advanceTimersByTimeAsync(1)
    port.mockPort!.emitData(Buffer.from([0x12, 0x34, 0x56]))
    await vi.advanceTimersByTimeAsync(1)
    expect(await detection).toBe(false)
    connection.disconnect()
  })
})

describe('DmxConnectionUsb', () => {
  const FORCED = { dmxUsbUseWidgetProtocolByDevice: { 'dev-1': true } }

  /** Opens a connection; unless the widget protocol is forced it first waits out the Pro probe. */
  async function open(opts: CtxOpts = {}, dev = device()) {
    vi.useFakeTimers()
    const env = context(opts)
    const pending = DmxConnectionUsb.create(dev, env.ctx)
    const forced = opts.settings?.dmxUsbUseWidgetProtocolByDevice !== undefined
    if (!forced) await vi.advanceTimersByTimeAsync(301)
    const connection = await pending
    return { ...env, connection, dev, base: recording().length }
  }

  it('creates an Open DMX connection for a device that does not answer the Pro probe', async () => {
    const { connection, dev, base } = await open()
    expect(dev.type).toBe('OpenDmxUsb')
    expect(dev.name).toBe('Open Dmx Usb')
    expect(connection.isOpen()).toBe(true)
    expect(connection.usesForcedWidgetProtocol()).toBe(false)
    // the probe is a "Get Widget Parameters" request
    expect(base).toBe(7)
    connection.disconnect()
  })

  it('the factory returns a DmxConnectionUsb', async () => {
    vi.useFakeTimers()
    const env = context({ settings: FORCED })
    const connection = await createDmxConnection(device(), env.ctx)
    expect(connection).toBeInstanceOf(DmxConnectionUsb)
    connection.disconnect()
  })

  it('forces the widget protocol when set for the device, without probing', async () => {
    const { connection, dev, base } = await open({ settings: FORCED })
    expect(dev.type).toBe('DmxUsbPro')
    expect(connection.usesForcedWidgetProtocol()).toBe(true)
    expect(base).toBe(0)
    connection.disconnect()
  })

  it('streams the assigned universe at the Pro rate (40 Hz = 25 ms)', async () => {
    const { connection, base } = await open({ universes: [universeOf(() => 11)], settings: FORCED })
    await vi.advanceTimersByTimeAsync(24)
    expect(recording().length).toBe(base)
    await vi.advanceTimersByTimeAsync(2)
    const bytes = recording()
    expect(bytes.length).toBe(base + 518)
    expect(bytes[base + 5]).toBe(11)
    await vi.advanceTimersByTimeAsync(25)
    expect(recording().length).toBe(base + 2 * 518)
    connection.disconnect()
  })

  it('stops sending after disconnect: the port is closed and no timers remain', async () => {
    const { connection } = await open({ settings: FORCED })
    await vi.advanceTimersByTimeAsync(30)
    expect(recording().length).toBe(518)
    connection.disconnect()
    await vi.advanceTimersByTimeAsync(500)
    expect(serialFake.findOpen(PATH)).toBeUndefined()
    expect(vi.getTimerCount()).toBe(0)
  })

  it('sends the universe assigned to this device, clamps it to the universe count, falls back to 1', async () => {
    const { connection, control } = await open({
      universes: [universeOf(() => 1), universeOf(() => 2)],
      settings: { ...FORCED, universeCount: 2, dmxUniverseByDevice: { 'dev-1': 2 } },
    })
    const lastFrameFirstSlot = () => recording()[recording().length - 518 + 5]
    await vi.advanceTimersByTimeAsync(26)
    expect(lastFrameFirstSlot()).toBe(2)

    control.control.device.connectionSettings.dmxUniverseByDevice = { 'dev-1': 9 }
    await vi.advanceTimersByTimeAsync(26)
    expect(lastFrameFirstSlot()).toBe(2)

    control.control.device.connectionSettings.dmxUniverseByDevice = { 'dev-1': Number.NaN }
    await vi.advanceTimersByTimeAsync(26)
    expect(lastFrameFirstSlot()).toBe(1)

    control.control.device.connectionSettings.dmxUniverseByDevice = {}
    await vi.advanceTimersByTimeAsync(26)
    expect(lastFrameFirstSlot()).toBe(1)
    connection.disconnect()
  })

  it('uses the legacy single-universe buffer when the universe list is empty', async () => {
    const { connection } = await open({ universes: [], dmxOut: universeOf(() => 77), settings: FORCED })
    await vi.advanceTimersByTimeAsync(26)
    expect(recording()[recording().length - 518 + 5]).toBe(77)
    connection.disconnect()
  })

  it('re-times its interval when the Open DMX refresh rate changes', async () => {
    const { connection, control, base } = await open({ settings: { openDmxRefreshRateHz: 20 } })
    // 20 Hz = 50 ms: nothing after 40 ms, one frame after 55
    await vi.advanceTimersByTimeAsync(40)
    expect(recording().length).toBe(base)
    await vi.advanceTimersByTimeAsync(15)
    expect(recording().length).toBe(base + 513)

    control.control.device.connectionSettings.openDmxRefreshRateHz = 40
    await vi.advanceTimersByTimeAsync(60) // the pending 50 ms tick notices and re-times
    const before = recording().length
    await vi.advanceTimersByTimeAsync(100) // 100 ms at 40 Hz = 4 frames
    const frames = (recording().length - before) / 513
    expect(frames).toBeGreaterThanOrEqual(3)
    expect(frames).toBeLessThanOrEqual(5)
    connection.disconnect()
  })

  it('without control state it probes, defaults to universe 1 and 30 Hz', async () => {
    vi.useFakeTimers()
    const env = context()
    const ctx = {
      realtimeState: env.ctx.realtimeState,
      controlState: () => null,
    } as unknown as EngineContext
    const pending = DmxConnectionUsb.create(device(), ctx)
    await vi.advanceTimersByTimeAsync(301)
    const connection = await pending
    const base = recording().length
    await vi.advanceTimersByTimeAsync(40)
    expect(recording().length).toBe(base + 513)
    connection.disconnect()
  })
})
