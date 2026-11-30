/**
 * Fake `serialport` built on the official @serialport/binding-mock, so no
 * native @serialport/bindings-cpp is loaded. Mirrors serialport@10's own
 * `SerialPortMock`, but is exported as `SerialPort` so production imports
 * (`import { SerialPort } from 'serialport'`) get it transparently.
 *
 *   serialFake.createPort('/dev/ttyUSB0', {
 *     vendorId: '0403', productId: '6001', manufacturer: 'FTDI', serialNumber: 'EN123',
 *   })
 *   // ... code under test calls SerialPort.list() and new SerialPort({ path })
 *   const port = serialFake.openPorts()[0]
 *   port.port?.lastWrite             // last Buffer written by the app
 *   port.port?.emitData(Buffer.from([0x7e, ...]))   // device -> app
 *   serialFake.unplug('/dev/ttyUSB0')               // USB removal: isOpen false, 'close' (disconnected)
 *
 * Ports are created with `record: true`, so `port.port.recording` holds every
 * byte written. `MockBinding.reset()` runs before each test (test/setup/node.ts).
 */
import {
  MockBinding,
  type CreatePortOptions,
  type MockPortBinding,
} from '@serialport/binding-mock'
import {
  SerialPortStream,
  type OpenOptions,
} from '@serialport/stream'

export type SerialPortOpenOptions = Omit<OpenOptions<typeof MockBinding>, 'binding'>

/** Extra PortInfo fields binding-mock cannot set itself (it numbers serialNumber 1..n). */
export interface FakeSerialDeviceOptions extends CreatePortOptions {
  serialNumber?: string
  pnpId?: string
  locationId?: string
}

const openPorts = new Set<SerialPort>()
const devices = new Map<string, FakeSerialDeviceOptions>()

function rebuildBinding() {
  MockBinding.reset()
  for (const [path, opts] of devices) {
    const { serialNumber: _s, pnpId: _p, locationId: _l, ...mockOpts } = opts
    MockBinding.createPort(path, { echo: false, record: true, ...mockOpts })
  }
}

async function listPorts() {
  const infos = await MockBinding.list()
  return infos.map((info) => {
    const extra = devices.get(info.path)
    return {
      ...info,
      ...(extra?.serialNumber !== undefined ? { serialNumber: extra.serialNumber } : {}),
      ...(extra?.pnpId !== undefined ? { pnpId: extra.pnpId } : {}),
      ...(extra?.locationId !== undefined ? { locationId: extra.locationId } : {}),
    }
  })
}

export class SerialPort extends SerialPortStream<typeof MockBinding> {
  static list = listPorts
  static readonly binding = MockBinding

  constructor(
    options: SerialPortOpenOptions,
    openCallback?: (err: Error | null) => void
  ) {
    super({ binding: MockBinding, ...options }, openCallback)
    openPorts.add(this)
    this.once('close', () => openPorts.delete(this))
  }

  /** The underlying mock binding once open (exposes emitData/lastWrite/recording). */
  get mockPort(): MockPortBinding | undefined {
    return this.port as MockPortBinding | undefined
  }
}

/** serialport@10 also exports SerialPortMock; keep the name available. */
export const SerialPortMock = SerialPort
export { MockBinding }

export const serialFake = {
  binding: MockBinding,
  /** Register a device that `SerialPort.list()` will report and that can be opened. */
  createPort(path: string, options: FakeSerialDeviceOptions = {}) {
    devices.set(path, options)
    rebuildBinding()
  },
  /** Ports constructed by the code under test that have not been closed. */
  openPorts(): SerialPort[] {
    return [...openPorts]
  },
  findOpen(path: string): SerialPort | undefined {
    return [...openPorts].find((p) => p.path === path)
  },
  /**
   * Simulate unplugging a device, the way a real driver reports it: the
   * pending read fails, @serialport/stream calls `_disconnected()`, which
   * closes the port. So `isOpen` is false at once, `'close'` follows with a
   * `DisconnectedError` (`err.disconnected === true`), and the device
   * disappears from list(). (No `'error'` event: the real path has none.)
   */
  unplug(path: string) {
    devices.delete(path)
    for (const p of [...openPorts]) {
      if (p.path === path && p.isOpen) {
        p._disconnected(new Error('Device not configured (fake unplug)'))
      }
    }
    // An open that has not reached the binding yet now fails ("Port does not
    // exist"); one already inside binding.open() still completes (edge case).
    rebuildBinding()
  },
  reset() {
    for (const p of [...openPorts]) {
      try {
        p.removeAllListeners('error')
        p.on('error', () => {})
        p.destroy()
      } catch {
        /* ignore */
      }
    }
    openPorts.clear()
    devices.clear()
    MockBinding.reset()
  },
}

export default { SerialPort, SerialPortMock, MockBinding }
