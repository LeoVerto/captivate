import { describe, expect, it } from 'vitest'
import type { SerialportInfo } from 'shared/connection'
import { getDmxDevice } from './DmxDevice_t'

function port(overrides: Partial<SerialportInfo> = {}): SerialportInfo {
  return {
    path: '/dev/ttyUSB0',
    manufacturer: 'FTDI',
    serialNumber: 'EN123456',
    pnpId: undefined,
    vendorId: '0403',
    productId: '6001',
    ...overrides,
  } as SerialportInfo
}

describe('getDmxDevice', () => {
  it('recognises FTDI 0403:6001 (Enttec Open DMX / USB Pro)', () => {
    const device = getDmxDevice(port())
    expect(device).not.toBeNull()
    expect(device).toMatchObject({
      type: null,
      path: '/dev/ttyUSB0',
      name: 'Dmx Usb Device',
      productId: '6001',
      vendorId: '0403',
    })
  })

  it('uses the serial number as the connection id when present, else the path', () => {
    expect(getDmxDevice(port())!.connectionId).toBe('EN123456')
    expect(getDmxDevice(port({ serialNumber: undefined }))!.connectionId).toBe(
      '/dev/ttyUSB0'
    )
  })

  it('matches ids case-insensitively, trimmed, with an optional 0x prefix', () => {
    expect(getDmxDevice(port({ vendorId: ' 0X0403 ', productId: '0x6001' }))).not.toBeNull()
    expect(getDmxDevice(port({ productId: '6001 ' }))).not.toBeNull()
  })

  it('accepts a missing vendor id (some hosts omit it) but not a wrong one', () => {
    expect(getDmxDevice(port({ vendorId: undefined }))).not.toBeNull()
    expect(getDmxDevice(port({ vendorId: '' }))).not.toBeNull()
    expect(getDmxDevice(port({ vendorId: '1234' }))).toBeNull()
  })

  it('rejects other products and missing product ids', () => {
    expect(getDmxDevice(port({ productId: '6015' }))).toBeNull()
    expect(getDmxDevice(port({ productId: undefined }))).toBeNull()
    expect(getDmxDevice(port({ productId: '' }))).toBeNull()
  })
})
