/**
 * Self-tests for the shared fakes/helpers (so other suites can trust them).
 */
import fs from 'node:fs'
import { beforeAll, describe, expect, it, vi } from 'vitest'
import { nanoid } from 'nanoid'
// Production code imports 'electron', 'midi', 'serialport', ... and gets these
// same module instances through the Vitest aliases. Tests import the fakes
// directly so TypeScript sees the fake-only helpers.
import {
  app,
  BrowserWindow,
  dialog,
  FakeWebContents,
  ipcMain,
  linkClock,
  mdnsFake,
  midiFake,
  nanoidFake,
  serialFake,
  usbFake,
} from 'test/fakes'
import { Input, Output } from 'test/fakes/midi'
import { SerialPort } from 'test/fakes/serialport'
import makeMdns from 'test/fakes/multicastDns'
import NodeLink from 'test/fakes/nodeLink'
import { seedRandom, useFakeClock } from 'test/helpers/determinism'
import {
  artDmxForUniverse,
  decodeArtDmx,
  startUdpCapture,
  uniqueLoopbackHost,
} from 'test/helpers/udpCapture'
import { artDmxBuffer } from 'main/engine/connections/art-net/artNetBuffers'
import { tryGetKoffi } from 'main/engine/koffiNative'
import { random } from 'math/util'

describe('electron fake', () => {
  it('gives each test its own empty userData dir', () => {
    const dir = app.getPath('userData')
    expect(fs.existsSync(dir)).toBe(true)
    expect(fs.readdirSync(dir)).toEqual([])
    fs.writeFileSync(`${dir}/marker`, 'x')
  })

  it('...and the next test does not see the previous files', () => {
    expect(fs.readdirSync(app.getPath('userData'))).toEqual([])
  })

  it('routes invoke() to handle() and rejects duplicate handlers like Electron', async () => {
    ipcMain.handle('t:add', (_e, a: number, b: number) => a + b)
    await expect(ipcMain.invoke('t:add', 2, 3)).resolves.toBe(5)
    expect(() => ipcMain.handle('t:add', () => 0)).toThrow(/second handler/)
    await expect(ipcMain.invoke('t:missing')).rejects.toThrow(/No handler/)
    ipcMain.removeHandler('t:add')
  })

  // Regression: Vitest 4's `restoreMocks` only restores vi.spyOn spies, so the
  // fakes' own vi.fn()s used to carry once-queues/overrides into the next test.
  it('mock state leak check, part 1: queue a once-value and override defaults', async () => {
    dialog.showOpenDialog.mockResolvedValueOnce({ canceled: false, filePaths: ['/leaked'] })
    dialog.showOpenDialog.mockResolvedValueOnce({ canceled: false, filePaths: ['/leaked2'] })
    app.getVersion.mockReturnValue('9.9.9')
    app.getPath.mockReturnValue('/leaked/path')
    app.isPackaged = true
    app.__setVersion('1.2.3')
    BrowserWindow.getAllWindows.mockReturnValue([])
    // Consume only one of the two queued values.
    await expect(dialog.showOpenDialog()).resolves.toEqual({ canceled: false, filePaths: ['/leaked'] })
  })

  it('mock state leak check, part 2: the next test gets the fake defaults back', async () => {
    expect(dialog.showOpenDialog).not.toHaveBeenCalled()
    await expect(dialog.showOpenDialog()).resolves.toEqual({ canceled: true, filePaths: [] })
    expect(app.getVersion()).toBe('0.0.0-test')
    expect(app.isPackaged).toBe(false)
    expect(app.getPath('userData')).toMatch(/electron-[^/\\]+[/\\]userData$/)
    const win = new BrowserWindow()
    expect(BrowserWindow.getAllWindows()).toEqual([win])
  })

  it('delivers renderer sends and records main->renderer sends', () => {
    const wc = new FakeWebContents()
    const seen: unknown[] = []
    ipcMain.on('t:ping', (e, payload) => {
      seen.push(payload)
      e.reply('t:pong', payload)
    })
    ipcMain.emitFrom(wc, 't:ping', 42)
    expect(seen).toEqual([42])
    expect(wc.sentOn('t:pong')).toEqual([42])
    ipcMain.removeAllListeners('t:ping')
  })
})

describe('native fakes', () => {
  it('node-link: realtime clock follows (fake) time while playing', () => {
    useFakeClock()
    linkClock.reset()
    const link = new NodeLink()
    link.setTempo(120)
    link.setIsPlaying(true)
    vi.advanceTimersByTime(1000)
    expect(link.getSessionInfoCurrent().beats).toBeCloseTo(2, 6)
    linkClock.setMode('manual')
    vi.advanceTimersByTime(1000)
    expect(link.getSessionInfoCurrent().beats).toBeCloseTo(2, 6)
    linkClock.set({ beats: 5.5, numPeers: 3 })
    expect(link.getSessionInfoCurrent()).toMatchObject({ beats: 5.5, phase: 1.5, numPeers: 3 })
  })

  it('node-link: realtime beats advance with tempo even when not playing (like beatAtTime)', () => {
    useFakeClock()
    linkClock.reset()
    const link = new NodeLink()
    link.setTempo(120)
    expect(link.getSessionInfoCurrent().isPlaying).toBe(false)
    vi.advanceTimersByTime(1000)
    expect(link.getSessionInfoCurrent().beats).toBeCloseTo(2, 6)
    link.setIsPlaying(true)
    link.setIsPlaying(false)
    vi.advanceTimersByTime(500)
    expect(link.getSessionInfoCurrent().beats).toBeCloseTo(3, 6)
  })

  it('midi: inputs ignore 0xF8 clock by default (RtMidi semantics)', () => {
    midiFake.setInputPorts(['Clock Box'])
    const input = new Input()
    const onMessage = vi.fn()
    input.on('message', onMessage)
    input.openPort(0)
    expect(midiFake.emitClock('Clock Box', 3)).toBe(0)
    midiFake.emit('Clock Box', [0x90, 60, 100])
    expect(onMessage).toHaveBeenCalledTimes(1)

    input.ignoreTypes(true, false, true)
    expect(midiFake.emitClock('Clock Box', 24)).toBe(24)
    expect(onMessage).toHaveBeenCalledTimes(25)
  })

  it('midi: outputs record sent messages per port', () => {
    midiFake.setOutputPorts(['Launchpad'])
    const out = new Output()
    expect(out.getPortName(0)).toBe('Launchpad')
    out.openPort(0)
    out.sendMessage([0xb0, 7, 127])
    expect(midiFake.sentTo('Launchpad')).toEqual([[0xb0, 7, 127]])
  })

  it('midi: unknown port names and sends on closed ports do not throw (like RtMidi)', () => {
    midiFake.setInputPorts(['Launchpad'])
    midiFake.setOutputPorts(['Launchpad'])
    const input = new Input()
    const out = new Output()
    expect(input.openPortByName('Nope')).toBeUndefined()
    expect(input.isPortOpen()).toBe(false)
    expect(out.openPortByName('Nope')).toBeUndefined()
    expect(out.isPortOpen()).toBe(false)
    expect(() => out.sendMessage([0x90, 60, 127])).not.toThrow()
    expect(midiFake.sent).toEqual([])
    expect(midiFake.dropped).toEqual([[0x90, 60, 127]])
    expect(() => input.openPort(5)).toThrow()
  })

  it('serialport: list/open/write/read through binding-mock', async () => {
    serialFake.createPort('/dev/ttyUSB0', {
      vendorId: '0403',
      productId: '6001',
      manufacturer: 'FTDI',
      serialNumber: 'EN123456',
    })
    const ports = await SerialPort.list()
    expect(ports).toEqual([
      expect.objectContaining({ path: '/dev/ttyUSB0', vendorId: '0403', serialNumber: 'EN123456' }),
    ])

    const port = await new Promise<SerialPort>((resolve, reject) => {
      const p = new SerialPort({ path: '/dev/ttyUSB0', baudRate: 250000 }, (err) =>
        err ? reject(err) : resolve(p)
      )
    })
    await new Promise<void>((r) => port.write(Buffer.from([0x7e, 0x06]), () => r()))
    await new Promise<void>((r) => port.drain(() => r()))
    expect(port.mockPort?.lastWrite).toEqual(Buffer.from([0x7e, 0x06]))

    const data = new Promise<Buffer>((r) => port.once('data', r))
    port.mockPort?.emitData(Buffer.from([0x7e, 0x05]))
    expect(await data).toEqual(Buffer.from([0x7e, 0x05]))

    const closed = new Promise((r) => port.once('close', r))
    port.on('error', () => {})
    serialFake.unplug('/dev/ttyUSB0')
    await closed
    expect(await SerialPort.list()).toEqual([])
  })

  it('multicast-dns: never binds, responses are scripted', () => {
    const mdns = makeMdns()
    const onResponse = vi.fn()
    mdns.on('response', onResponse)
    mdns.query('_wled._tcp.local', 'PTR')
    expect(mdnsFake.queries.at(-1)).toMatchObject({ query: '_wled._tcp.local', type: 'PTR' })
    mdnsFake.respond({ answers: [{ name: 'wled.local', type: 'A', data: '127.0.0.1' }] })
    expect(onResponse).toHaveBeenCalledTimes(1)
    mdns.destroy()
  })

  it('usb has no devices and koffi is absent by default', () => {
    expect(usbFake).toBeDefined()
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    expect(require('usb').getDeviceList()).toEqual([])
    vi.spyOn(console, 'error').mockImplementation(() => {})
    expect(tryGetKoffi()).toBeNull()
  })
})

// Minted while the file loads, like ids in a store's initial state.
const importTimeId = nanoid()

describe('determinism helpers', () => {
  let beforeAllIds: string[] = []
  const idsSeenInTests: string[] = []

  beforeAll(() => {
    beforeAllIds = [nanoid(), nanoid()]
  })

  it('nanoid is sequential and deterministic', () => {
    const start = nanoidFake.count
    const a = nanoid()
    const b = nanoid()
    expect(a).toMatch(/^t\d{20}$/)
    expect(b).toBe(`t${String(start + 2).padStart(20, '0')}`)
    expect(nanoid(8)).toBe(`t${String(start + 3).padStart(7, '0')}`)
    idsSeenInTests.push(a, b)
  })

  // Regression: the counter used to reset before every test, so ids minted at
  // import time or in beforeAll were re-issued inside tests. Order-independent:
  // the import-time and beforeAll ids always exist; ids from the test above
  // are checked too when it happened to run first (normal order).
  it('nanoid never re-issues ids from import time, beforeAll or earlier tests', () => {
    const fresh = Array.from({ length: 5 }, () => nanoid())
    const earlier = [importTimeId, ...beforeAllIds, ...idsSeenInTests]
    expect(earlier.length).toBeGreaterThanOrEqual(3)
    for (const id of fresh) expect(earlier).not.toContain(id)
    expect(new Set([...earlier, ...fresh]).size).toBe(earlier.length + fresh.length)
  })

  it('seedRandom makes math/util random() and Math.random reproducible', () => {
    seedRandom(42)
    const a = [random(1), Math.random()]
    seedRandom(42)
    const b = [random(1), Math.random()]
    expect(a).toEqual(b)
  })
})

describe('node environment', () => {
  // Node >= 25 ships a half-working localStorage unless the config disables it.
  it('has no global localStorage, like the Electron main process', () => {
    expect(typeof localStorage).toBe('undefined')
    expect(typeof sessionStorage).toBe('undefined')
  })
})

describe('udpCapture', () => {
  it('captures and decodes ArtDmx from the production packet builder', async () => {
    const cap = await startUdpCapture({ host: uniqueLoopbackHost() })
    try {
      const universe = Array.from({ length: 512 }, (_, i) => i % 256)
      const sock = (await import('node:dgram')).createSocket('udp4')
      await new Promise<void>((r) => sock.send(artDmxBuffer(universe, 3), cap.port, cap.host, () => r()))
      sock.close()
      const [pkt] = await cap.waitForCount(1)
      const dmx = decodeArtDmx(pkt.data)!
      expect(dmx.portAddress).toBe(3)
      expect(Array.from(dmx.data)).toEqual(universe)
      expect(artDmxForUniverse(cap.packets, 3)).toHaveLength(1)
    } finally {
      await cap.close()
    }
  })
})
