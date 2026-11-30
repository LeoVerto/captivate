import { describe, expect, it } from 'vitest'
import {
  ARTNET_DMX_PERIOD_MS,
  getConfiguredDmxOutputRateHz,
  getDmxOutputPollIntervalMs,
  type DmxOutputRateDeviceState,
} from './dmxOutputRate'

function device(opts: {
  artNet?: string[]
  dmx?: string[] | undefined
  openDmxHz?: number
}): DmxOutputRateDeviceState {
  return {
    connectable: { artNet: opts.artNet ?? [], dmx: opts.dmx },
    connectionSettings: { openDmxRefreshRateHz: opts.openDmxHz },
  }
}

describe('getConfiguredDmxOutputRateHz', () => {
  it('uses the Open DMX default of 30 Hz when nothing else is active', () => {
    expect(getConfiguredDmxOutputRateHz(device({}))).toBe(30)
  })

  it('honours the configured Open DMX refresh rate', () => {
    expect(getConfiguredDmxOutputRateHz(device({ openDmxHz: 25 }))).toBe(25)
    expect(getConfiguredDmxOutputRateHz(device({ openDmxHz: 40 }))).toBe(40)
  })

  it('never goes below 1 Hz and falls back to 30 Hz for non-finite values', () => {
    expect(getConfiguredDmxOutputRateHz(device({ openDmxHz: 0 }))).toBe(1)
    expect(getConfiguredDmxOutputRateHz(device({ openDmxHz: -5 }))).toBe(1)
    expect(getConfiguredDmxOutputRateHz(device({ openDmxHz: Number.NaN }))).toBe(30)
    expect(
      getConfiguredDmxOutputRateHz(device({ openDmxHz: Number.POSITIVE_INFINITY }))
    ).toBe(30)
  })

  it('raises to 44 Hz when an Art-Net target is configured', () => {
    expect(getConfiguredDmxOutputRateHz(device({ artNet: ['10.0.0.5'] }))).toBeCloseTo(44, 9)
  })

  it('ignores a blank Art-Net target', () => {
    expect(getConfiguredDmxOutputRateHz(device({ artNet: ['   '] }))).toBe(30)
    expect(getConfiguredDmxOutputRateHz(device({ artNet: [] }))).toBe(30)
  })

  it('raises to 40 Hz when a USB DMX device is connected (USB Pro rate)', () => {
    expect(getConfiguredDmxOutputRateHz(device({ dmx: ['usb-1'] }))).toBe(40)
  })

  it('takes the highest rate across targets: USB 40 + Art-Net 44 -> 44', () => {
    expect(
      getConfiguredDmxOutputRateHz(device({ dmx: ['usb-1'], artNet: ['10.0.0.5'] }))
    ).toBeCloseTo(44, 9)
  })

  it('does not lower a user-configured rate above the Art-Net/USB rates', () => {
    expect(
      getConfiguredDmxOutputRateHz(
        device({ dmx: ['usb-1'], artNet: ['10.0.0.5'], openDmxHz: 60 })
      )
    ).toBe(60)
  })

  it('treats a missing dmx list as no USB device', () => {
    expect(getConfiguredDmxOutputRateHz(device({ dmx: undefined }))).toBe(30)
    expect(getConfiguredDmxOutputRateHz(device({ dmx: [] }))).toBe(30)
  })
})

describe('getDmxOutputPollIntervalMs', () => {
  it('is the reciprocal of the configured rate', () => {
    expect(getDmxOutputPollIntervalMs(device({}))).toBeCloseTo(1000 / 30, 9)
    expect(getDmxOutputPollIntervalMs(device({ dmx: ['u'] }))).toBeCloseTo(25, 9)
    expect(getDmxOutputPollIntervalMs(device({ artNet: ['1.2.3.4'] }))).toBeCloseTo(
      ARTNET_DMX_PERIOD_MS,
      9
    )
  })

  it('exposes the Art-Net period as 1000/44 ms', () => {
    expect(ARTNET_DMX_PERIOD_MS).toBeCloseTo(22.727, 3)
  })
})
