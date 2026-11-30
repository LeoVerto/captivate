/**
 * Byte-level USB DMX device emulation on top of the serialport fake
 * (test/fakes/serialport.ts, @serialport/binding-mock).
 *
 *   const usb = emulateSerialDevices()
 *   usb.plug('/dev/ttyUSB0', { serialNumber: 'EN1', kind: 'pro' })
 *   ... ConnectionManager opens it ...
 *   usb.writes('/dev/ttyUSB0')      // every buffer the app wrote, with timestamps
 *   usb.events                       // open / set / write, in order, with timestamps
 *
 * Behaviours (per path, changeable at any time through `usb.behaviour(path)`):
 *   - kind 'pro': answers the widget "get parameters" request (label 3) like an
 *     Enttec DMX USB Pro; 'pro-split' sends that reply in two chunks; 'open'
 *     (default) never answers, like an FTDI Open DMX cable.
 *   - openDelayMs: delay before the binding open runs (slow driver / USB enumeration).
 *   - setDelayMs: delay of each `set()` (modem-line / break control transfer).
 *   - failWrites: binding writes reject with EIO (device wedged / pulled mid-write).
 *   - failOpen: the binding open rejects (EACCES / port busy).
 *
 * Timestamps are `performance.now()`, so they follow fake timers.
 * The open spy is a `vi.spyOn`, restored after each test (`restoreMocks`).
 */
import { vi } from 'vitest'
import type { MockPortBinding } from '@serialport/binding-mock'
import { MockBinding, serialFake } from 'test/fakes/serialport'

export const FTDI_VID = '0403'
export const FTDI_PID = '6001'

export const ENTTEC_SOM = 0x7e
export const ENTTEC_EOM = 0xe7
export const ENTTEC_LABEL_GET_PARAMS = 0x03
export const ENTTEC_LABEL_SEND_DMX = 0x06

export type SerialDeviceKind = 'pro' | 'pro-split' | 'open'

export interface SerialDeviceBehaviour {
  kind: SerialDeviceKind
  openDelayMs: number
  setDelayMs: number
  failWrites: boolean
  /** The binding open rejects (EACCES: port held by another app / no permission). */
  failOpen: boolean
}

export type SerialEvent =
  | { kind: 'open-requested'; path: string; at: number }
  | { kind: 'opened'; path: string; at: number }
  | { kind: 'set'; path: string; at: number; options: Record<string, unknown> }
  | { kind: 'set-done'; path: string; at: number; options: Record<string, unknown> }
  | { kind: 'write'; path: string; at: number; data: Buffer }

/** Widget parameters reply: firmware 1.44, break 9 x 10.67us, MAB 1 x 10.67us, 40 fps. */
export const PRO_PARAMS_REPLY = Buffer.from([
  ENTTEC_SOM,
  ENTTEC_LABEL_GET_PARAMS,
  0x05,
  0x00,
  0x2c,
  0x01,
  0x09,
  0x01,
  0x28,
  ENTTEC_EOM,
])

export function isGetParamsRequest(buf: Buffer): boolean {
  return buf.length >= 5 && buf[0] === ENTTEC_SOM && buf[1] === ENTTEC_LABEL_GET_PARAMS
}

export interface ProMessage {
  label: number
  length: number
  data: Buffer
  /** Start and end delimiters were where the length field says. */
  framed: boolean
}

/** Decode one Enttec Pro message (the app writes exactly one per write()). */
export function decodeProMessage(buf: Buffer): ProMessage | null {
  if (buf.length < 5 || buf[0] !== ENTTEC_SOM) return null
  const length = buf[2] | (buf[3] << 8)
  const data = buf.subarray(4, 4 + length)
  return {
    label: buf[1],
    length,
    data,
    framed: buf.length === length + 5 && buf[4 + length] === ENTTEC_EOM,
  }
}

export interface SerialDeviceEmulator {
  readonly events: SerialEvent[]
  plug(
    path: string,
    options?: Partial<SerialDeviceBehaviour> & {
      serialNumber?: string
      vendorId?: string
      productId?: string
      manufacturer?: string
    }
  ): void
  unplug(path: string): void
  behaviour(path: string): SerialDeviceBehaviour
  /** Number of times the app asked the binding to open `path`. */
  openRequests(path: string): number
  writes(path: string): { at: number; data: Buffer }[]
  binding(path: string): MockPortBinding | undefined
}

export function emulateSerialDevices(): SerialDeviceEmulator {
  const events: SerialEvent[] = []
  const behaviours = new Map<string, SerialDeviceBehaviour>()
  const bindings = new Map<string, MockPortBinding>()
  const original = MockBinding.open.bind(MockBinding)

  const behaviourOf = (path: string): SerialDeviceBehaviour => {
    let b = behaviours.get(path)
    if (b === undefined) {
      b = { kind: 'open', openDelayMs: 0, setDelayMs: 0, failWrites: false, failOpen: false }
      behaviours.set(path, b)
    }
    return b
  }

  const delay = (ms: number) =>
    ms > 0 ? new Promise<void>((resolve) => setTimeout(resolve, ms)) : Promise.resolve()

  vi.spyOn(MockBinding, 'open').mockImplementation(async (options) => {
    const path = options.path
    const b = behaviourOf(path)
    events.push({ kind: 'open-requested', path, at: performance.now() })
    await delay(b.openDelayMs)
    if (b.failOpen) {
      throw Object.assign(new Error(`Error: Permission denied, cannot open ${path}`), {
        code: 'EACCES',
      })
    }
    const port = await original(options)
    bindings.set(path, port)
    events.push({ kind: 'opened', path, at: performance.now() })

    const write = port.write.bind(port)
    port.write = async (buffer: Buffer) => {
      if (behaviourOf(path).failWrites) {
        throw Object.assign(new Error('EIO: i/o error, write'), { code: 'EIO' })
      }
      events.push({ kind: 'write', path, at: performance.now(), data: Buffer.from(buffer) })
      await write(buffer)
      const kind = behaviourOf(path).kind
      if (kind !== 'open' && isGetParamsRequest(buffer)) {
        const emit = (chunk: Buffer) => {
          if (port.isOpen) port.emitData(chunk)
        }
        if (kind === 'pro') {
          process.nextTick(() => emit(PRO_PARAMS_REPLY))
        } else {
          // Same reply, delivered as two reads (as a USB/OS read boundary can split it).
          process.nextTick(() => {
            emit(PRO_PARAMS_REPLY.subarray(0, 4))
            setTimeout(() => emit(PRO_PARAMS_REPLY.subarray(4)), 2)
          })
        }
      }
    }

    const set = port.set.bind(port)
    port.set = async (setOptions) => {
      const opts = { ...(setOptions as Record<string, unknown>) }
      events.push({ kind: 'set', path, at: performance.now(), options: opts })
      await delay(behaviourOf(path).setDelayMs)
      await set(setOptions)
      events.push({ kind: 'set-done', path, at: performance.now(), options: opts })
    }
    return port
  })

  return {
    events,
    plug(path, options = {}) {
      const { serialNumber, vendorId, productId, manufacturer, ...behaviour } = options
      Object.assign(behaviourOf(path), behaviour)
      serialFake.createPort(path, {
        vendorId: vendorId ?? FTDI_VID,
        productId: productId ?? FTDI_PID,
        manufacturer: manufacturer ?? 'FTDI',
        ...(serialNumber !== undefined ? { serialNumber } : {}),
      })
    },
    unplug(path) {
      // serialFake.unplug follows the real driver path (port closes, isOpen false).
      serialFake.unplug(path)
    },
    behaviour: behaviourOf,
    openRequests(path) {
      return events.filter((e) => e.kind === 'open-requested' && e.path === path).length
    },
    writes(path) {
      return events
        .filter((e): e is Extract<SerialEvent, { kind: 'write' }> => e.kind === 'write' && e.path === path)
        .map(({ at, data }) => ({ at, data }))
    },
    binding(path) {
      return bindings.get(path)
    },
  }
}
