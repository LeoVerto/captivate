/**
 * Open DMX send rate for unvalidated `openDmxRefreshRateHz` values.
 *
 * The Devices UI clamps the rate to 5..40 Hz, but the reducer
 * (`setOpenDmxRefreshRateHz`), project load and remote dispatch store any
 * number, and DmxConnectionUsb schedules `setInterval(send, 1000 / hz)`. Node
 * runs a non-finite, zero, negative or sub-millisecond delay as 1 ms, so a
 * bad value turns the Open DMX output into a ~1 kHz break+write loop on the
 * serial port. Intended: the connection only ever sends at a rate inside the
 * UI's range (5..40 Hz), falling back to the 30 Hz default for a non-number.
 *
 * The test reads the delay the connection passes to setInterval and applies
 * Node's own coercion (lib/internal/timers.js: a delay that is not in
 * 1..2^31-1 ms becomes 1 ms). Fake timers do not reproduce that coercion
 * (they treat Infinity and NaN differently), so counting sends under fake
 * time would not show what Node does; there is no wall-clock measurement.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { serialFake } from 'test/fakes'
import { DmxConnectionUsb } from './DmxConnectionUsb'
import OpenDmxUsb from './OpenDmxUsb'
import type { DmxDeviceUsb_t } from 'shared/connection'
import type { EngineContext } from 'main/engine/engineContext'

const PATH = '/dev/ttyUSB-u9-opendmx'
const UI_MIN_HZ = 5
const UI_MAX_HZ = 40

function context(openDmxRefreshRateHz: number): EngineContext {
  const realtime = { dmxOut: Array(512).fill(0), dmxOutByUniverse: [Array(512).fill(0)] }
  const control = {
    control: {
      device: {
        connectionSettings: {
          openDmxRefreshRateHz,
          universeCount: 1,
          dmxUniverseByDevice: {},
          dmxUsbUseWidgetProtocolByDevice: {},
        },
      },
    },
  }
  return { realtimeState: () => realtime, controlState: () => control } as unknown as EngineContext
}

const TIMEOUT_MAX = 2 ** 31 - 1

/** The delay Node actually uses for `setInterval(fn, delay)`. */
function nodeEffectiveDelayMs(delay: unknown): number {
  const after = Number(delay)
  return after >= 1 && after <= TIMEOUT_MAX ? after : 1
}

/**
 * Open an Open DMX connection (the device does not answer the Pro probe) and
 * return the send rate Node would run its interval at.
 */
async function sendsPerSecond(hz: number): Promise<number> {
  vi.useFakeTimers()
  const intervalDelays: unknown[] = []
  const realSetInterval = globalThis.setInterval
  const spy = vi.spyOn(globalThis, 'setInterval').mockImplementation(((
    fn: () => void,
    delay?: number
  ) => {
    intervalDelays.push(delay)
    return realSetInterval(fn, 60_000) // never fires inside the test
  }) as typeof setInterval)
  const device: DmxDeviceUsb_t = { type: null, connectionId: 'u9-dev', path: PATH, name: 'Dmx Usb Device' }
  const pending = DmxConnectionUsb.create(device, context(hz))
  await vi.advanceTimersByTimeAsync(301) // Pro probe times out
  const connection = await pending
  connection.disconnect()
  spy.mockRestore()
  expect(device.type).toBe('OpenDmxUsb')
  expect(OpenDmxUsb.name).toBe('Open Dmx Usb')
  expect(intervalDelays).toHaveLength(1)
  return 1000 / nodeEffectiveDelayMs(intervalDelays[0])
}

beforeEach(() => {
  serialFake.createPort(PATH, { vendorId: '0403', productId: '6001', manufacturer: 'FTDI' })
})

afterEach(() => {
  vi.useRealTimers()
})

describe('Open DMX refresh rate bounds', () => {
  it.each([5, 30, 40])('sends %s frames a second at a valid rate (control)', async (hz) => {
    expect(await sendsPerSecond(hz)).toBeCloseTo(hz, 6)
  })

  it.fails.each([0, Number.NaN, -10, 1e6])(
    'BUG-U9-05: an out-of-range rate (%s Hz) still sends at a rate inside 5..40 Hz',
    async (hz) => {
      const rate = await sendsPerSecond(hz)
      expect(rate).toBeGreaterThanOrEqual(UI_MIN_HZ)
      expect(rate).toBeLessThanOrEqual(UI_MAX_HZ)
    }
  )
})
