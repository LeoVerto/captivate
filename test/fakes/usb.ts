/**
 * Fake `usb` (node-usb / libusb). Default: no devices attached.
 *
 *   usbFake.attach(usbFake.device({ idVendor: 0x1209, idProduct: 0xe500 }))
 *   usbFake.detach(device)        // emits 'detach'
 *
 * Fake devices accept open/close/claim and record control/bulk/interrupt
 * transfers in `device.transfers`; scripting replies is left to the test
 * (override `device.controlTransfer` etc. with vi.fn()).
 */
import { EventEmitter } from 'node:events'

export interface FakeUsbDeviceDescriptor {
  idVendor: number
  idProduct: number
  iManufacturer?: number
  iProduct?: number
  iSerialNumber?: number
  bcdDevice?: number
}

export interface FakeTransfer {
  kind: 'control' | 'out' | 'in'
  endpoint?: number
  data?: Buffer
  args?: unknown[]
}

export class FakeEndpoint extends EventEmitter {
  constructor(
    public readonly device: FakeUsbDevice,
    public readonly address: number,
    public readonly direction: 'in' | 'out',
    public readonly transferType = 2
  ) {
    super()
  }
  timeout = 0
  transfer(data: Buffer | number, cb: (err: Error | null, data?: Buffer) => void) {
    if (this.direction === 'out') {
      this.device.transfers.push({
        kind: 'out',
        endpoint: this.address,
        data: Buffer.from(data as Buffer),
      })
      queueMicrotask(() => cb(null))
    } else {
      this.device.transfers.push({ kind: 'in', endpoint: this.address })
      const length = typeof data === 'number' ? data : data.length
      queueMicrotask(() => cb(null, Buffer.alloc(length)))
    }
    return this
  }
  startPoll() {}
  stopPoll(cb?: () => void) {
    cb?.()
  }
  clearHalt(cb: (err: Error | null) => void) {
    cb(null)
  }
}

export class FakeInterface {
  claimed = false
  endpoints: FakeEndpoint[]
  constructor(public readonly device: FakeUsbDevice, public readonly interfaceNumber = 0) {
    this.endpoints = [
      new FakeEndpoint(device, 0x02, 'out'),
      new FakeEndpoint(device, 0x81, 'in'),
    ]
  }
  claim() {
    this.claimed = true
  }
  release(...args: unknown[]) {
    this.claimed = false
    const cb = args.find((a) => typeof a === 'function') as
      | ((err: Error | null) => void)
      | undefined
    cb?.(null)
  }
  isKernelDriverActive() {
    return false
  }
  detachKernelDriver() {}
  attachKernelDriver() {}
  endpoint(address: number) {
    return this.endpoints.find((e) => e.address === address)
  }
}

export class FakeUsbDevice {
  busNumber = 1
  deviceAddress = 1
  portNumbers: number[] = [1]
  opened = false
  transfers: FakeTransfer[] = []
  interfaces: FakeInterface[] = []
  timeout = 1000
  constructor(public readonly deviceDescriptor: FakeUsbDeviceDescriptor) {}
  open() {
    this.opened = true
    this.interfaces = [new FakeInterface(this)]
  }
  close() {
    this.opened = false
  }
  interface(n: number) {
    return this.interfaces[n]
  }
  setConfiguration(_n: number, cb?: (err: Error | null) => void) {
    cb?.(null)
  }
  reset(cb?: (err: Error | null) => void) {
    cb?.(null)
  }
  controlTransfer(...args: unknown[]) {
    this.transfers.push({ kind: 'control', args })
    const cb = args.find((a) => typeof a === 'function') as
      | ((err: Error | null, data?: Buffer) => void)
      | undefined
    queueMicrotask(() => cb?.(null, Buffer.alloc(0)))
    return this
  }
  getStringDescriptor(_index: number, cb: (err: Error | null, value?: string) => void) {
    cb(null, '')
  }
}

const emitter = new EventEmitter()
let devices: FakeUsbDevice[] = []

export function getDeviceList(): FakeUsbDevice[] {
  return [...devices]
}

export function findByIds(vid: number, pid: number): FakeUsbDevice | undefined {
  return devices.find(
    (d) => d.deviceDescriptor.idVendor === vid && d.deviceDescriptor.idProduct === pid
  )
}

/** node-usb exposes INIT_ERROR when libusb failed to initialise; 0 = fine. */
export let INIT_ERROR = 0

export const usb = Object.assign(emitter, {
  getDeviceList,
  findByIds,
  get INIT_ERROR() {
    return INIT_ERROR
  },
  setDebugLevel: () => {},
  refHotplugEvents: () => {},
  unrefHotplugEvents: () => {},
})

export const usbFake = {
  device(descriptor: FakeUsbDeviceDescriptor) {
    return new FakeUsbDevice(descriptor)
  },
  attach(device: FakeUsbDevice) {
    devices.push(device)
    emitter.emit('attach', device)
  },
  detach(device: FakeUsbDevice) {
    devices = devices.filter((d) => d !== device)
    emitter.emit('detach', device)
  },
  setInitError(code: number) {
    INIT_ERROR = code
  },
  reset() {
    devices = []
    INIT_ERROR = 0
    emitter.removeAllListeners()
  },
}

export default {
  usb,
  getDeviceList,
  findByIds,
  get INIT_ERROR() {
    return INIT_ERROR
  },
  on: emitter.on.bind(emitter),
  off: emitter.off.bind(emitter),
}
