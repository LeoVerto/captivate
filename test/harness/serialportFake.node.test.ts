/**
 * Self-test for the serialport fake's unplug: it must follow the real driver
 * path (pending read fails -> @serialport/stream `_disconnected()` -> close),
 * because production code (ConnectionManager.pruneConnections) relies on
 * `port.isOpen` going false.
 */
import { describe, expect, it } from 'vitest'
import { SerialPort, serialFake } from 'test/fakes/serialport'

const PATH = '/dev/ttyUSB9'

async function openPort(): Promise<SerialPort> {
  serialFake.createPort(PATH, { vendorId: '0403', productId: '6001', serialNumber: 'SELF1' })
  const port = await new Promise<SerialPort>((resolve, reject) => {
    const p: SerialPort = new SerialPort({ path: PATH, baudRate: 250000 }, (err) =>
      err ? reject(err) : resolve(p)
    )
  })
  port.on('data', () => {}) // flowing, like SerialConnection: a read is pending
  return port
}

describe('serialFake.unplug', () => {
  it('closes the port like a driver disconnect: isOpen false at once, then close(DisconnectedError)', async () => {
    const port = await openPort()
    const events: string[] = []
    const closed = new Promise<Error | null>((resolve) => port.once('close', resolve))
    port.on('error', (e) => events.push(`error: ${e.message}`))

    serialFake.unplug(PATH)

    expect(port.isOpen).toBe(false)
    const err = (await closed) as (Error & { disconnected?: boolean }) | null
    expect(err?.disconnected).toBe(true)
    expect(events).toEqual([])
    expect(serialFake.openPorts()).not.toContain(port)
    expect((await SerialPort.list()).map((p) => p.path)).not.toContain(PATH)
  })

  it('writes after the unplug never reach the device, and the path cannot be reopened until replugged', async () => {
    const port = await openPort()
    const binding = port.mockPort!
    serialFake.unplug(PATH)
    await new Promise((resolve) => port.once('close', resolve))
    port.on('error', () => {})
    port.write(Buffer.from([1, 2, 3]))
    await new Promise((resolve) => setImmediate(resolve))
    expect(binding.recording.length).toBe(0)

    await expect(
      new Promise<void>((resolve, reject) => {
        new SerialPort({ path: PATH, baudRate: 250000 }, (e) => (e ? reject(e) : resolve()))
      })
    ).rejects.toThrow(/does not exist/)

    const again = await openPort()
    expect(again.isOpen).toBe(true)
    again.close()
  })

  it('leaves ports on other paths alone', async () => {
    serialFake.createPort('/dev/ttyUSB8', { vendorId: '0403', productId: '6001' })
    const other = await new Promise<SerialPort>((resolve, reject) => {
      const p: SerialPort = new SerialPort({ path: '/dev/ttyUSB8', baudRate: 250000 }, (e) =>
        e ? reject(e) : resolve(p)
      )
    })
    const port = await openPort()
    serialFake.unplug(PATH)
    expect(port.isOpen).toBe(false)
    expect(other.isOpen).toBe(true)
    other.close()
  })
})
