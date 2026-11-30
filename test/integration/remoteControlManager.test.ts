/**
 * I3: how remote-control settings changes affect the running server, through
 * the real manager (src/main/engine/remoteControl/remoteControlManager.ts) the
 * IPC handlers call. The settings store itself is covered elsewhere; here it
 * just writes to the fake app.getPath('userData').
 */
import fs from 'node:fs'
import net from 'node:net'
import path from 'node:path'
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest'
import { app } from 'test/fakes'
import {
  applyRemoteControlSettings,
  getRemoteControlStatus,
  initRemoteControlManager,
  regenerateRemotePin,
  setRemoteControlIpcBridge,
  setRemoteControlServerOptions,
  shutdownRemoteControl,
} from 'main/engine/remoteControl/remoteControlManager'
import {
  connectClient,
  freePort,
  freePorts,
  makeSpyBridge,
  makeStaticLayout,
  realDelay,
  withinMs,
  TEST_PIN,
  type RecordingClient,
  type StaticLayout,
} from 'test/helpers/remoteControlHarness'
import { activeResourcesAddedSince, trackTimers } from 'test/helpers/trackHandles'

let layout: StaticLayout
const clients: RecordingClient[] = []
const bridge = makeSpyBridge()

beforeAll(() => {
  layout = makeStaticLayout()
  setRemoteControlServerOptions({ host: '127.0.0.1', staticRoot: layout.root })
  setRemoteControlIpcBridge(bridge)
})
afterAll(() => layout.cleanup())
afterEach(async () => {
  await shutdownRemoteControl()
  await Promise.all(clients.splice(0).map((c) => c.close().catch(() => undefined)))
})

async function connect(port: number) {
  const c = await connectClient(`ws://127.0.0.1:${String(port)}/`)
  clients.push(c)
  return c
}

async function connectAuthed(port: number, pin = TEST_PIN) {
  const c = await connect(port)
  const reply = await c.authenticate(pin)
  expect(reply.type).toBe('auth_ok')
  return c
}

/** True if nothing accepts TCP connections on the port. */
function refused(port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const s = net.connect(port, '127.0.0.1')
    s.once('connect', () => {
      s.destroy()
      resolve(false)
    })
    s.once('error', () => resolve(true))
  })
}

async function enable(port: number, pin = TEST_PIN) {
  const status = await applyRemoteControlSettings({ enabled: true, port, pin })
  expect(status.running).toBe(true)
  return status
}

describe('remote control settings -> server lifecycle', () => {
  it('enabling starts the server on the configured port', async () => {
    const port = await freePort()
    const status = await enable(port)
    expect(status).toMatchObject({ running: true, enabled: true, port, clientCount: 0 })
    await connectAuthed(port)
    expect(getRemoteControlStatus().clientCount).toBe(1)
  })

  it('disabling closes the server and every socket (authenticated or not)', async () => {
    const port = await freePort()
    await enable(port)
    const authed = await connectAuthed(port)
    const unauth = await connect(port)
    const status = await applyRemoteControlSettings({ enabled: false, port, pin: TEST_PIN })
    expect(status.running).toBe(false)
    await authed.waitClosed()
    await unauth.waitClosed()
    expect(await refused(port)).toBe(true)
  })

  it('re-enabling rebinds the same port', async () => {
    const port = await freePort()
    await enable(port)
    await applyRemoteControlSettings({ enabled: false, port, pin: TEST_PIN })
    expect(await refused(port)).toBe(true)
    await enable(port)
    await connectAuthed(port)
  })

  it('changing the port rebinds: old port closed, sessions dropped, new port serves', async () => {
    // Distinct by construction (two sequential freePort() calls may repeat).
    const [portA, portB] = (await freePorts(2)) as [number, number]
    await enable(portA)
    const old = await connectAuthed(portA)
    const status = await enable(portB)
    expect(status.port).toBe(portB)
    await old.waitClosed()
    expect(await refused(portA)).toBe(true)
    await connectAuthed(portB)
  })

  it('applying a new PIN restarts the server: sessions dropped, only the new PIN works', async () => {
    const port = await freePort()
    await enable(port)
    const old = await connectAuthed(port)
    await enable(port, '777777')
    await old.waitClosed()
    const c = await connect(port)
    expect((await c.authenticate(TEST_PIN)).type).toBe('auth_fail')
    expect((await c.authenticate('777777')).type).toBe('auth_ok')
  })

  describe('regenerating the PIN while clients are connected', () => {
    it('new connections need the new PIN', async () => {
      const port = await freePort()
      await enable(port)
      const pin = await regenerateRemotePin()
      expect(pin).toMatch(/^\d{6}$/)
      expect(pin).not.toBe(TEST_PIN)
      const c = await connect(port)
      expect((await c.authenticate(TEST_PIN)).type).toBe('auth_fail')
      expect((await c.authenticate(pin)).type).toBe('auth_ok')
    })

    it.fails('BUG-I3-10: sessions authenticated with the old PIN are revoked', async () => {
      const port = await freePort()
      await enable(port)
      const old = await connectAuthed(port)
      await regenerateRemotePin()
      // Revoked means closed, or at least no longer able to dispatch.
      bridge.broadcastDispatch.mockClear()
      if (!old.closed) {
        old.send({ type: 'dispatch', action: { type: 'scenes/setMaster', payload: 0 } })
        await old.barrier().catch(() => undefined)
      }
      expect(old.closed || bridge.broadcastDispatch.mock.calls.length === 0).toBe(true)
    })
  })

  it('stop leaves no open handles or timers', async () => {
    const before = process.getActiveResourcesInfo()
    const timers = trackTimers()
    try {
      const port = await freePort()
      await enable(port)
      const a = await connectAuthed(port)
      const b = await connectAuthed(port)
      const u = await connect(port)
      await shutdownRemoteControl()
      await Promise.all([a, b, u].map((c) => c.waitClosed()))
      expect(await refused(port)).toBe(true)
      const serverTimers = timers.pending.filter((t) => t.stack.includes('remoteControl'))
      expect(serverTimers).toEqual([])
    } finally {
      timers.restore()
    }
    expect(await activeResourcesAddedSince(before)).toEqual([])
  })

  it.fails('BUG-I3-12: disabling the remote completes promptly even if a client stopped responding', async () => {
    const port = await freePort()
    await enable(port)
    const stuck = await connectAuthed(port)
    // A phone that dropped off Wi-Fi: no FIN, no close frame, no reads.
    const tcp = (stuck.socket as unknown as { _socket: net.Socket })._socket
    tcp.pause()
    const disabling = applyRemoteControlSettings({ enabled: false, port, pin: TEST_PIN })
    const result = await withinMs(disabling, 3000)
    // Let the hung close finish so the file can tear down.
    tcp.destroy()
    await disabling
    expect(result.timedOut).toBe(false)
  })

  it.fails('BUG-I3-11: a port already in use reports running:false with lastError instead of rejecting', async () => {
    const port = await freePort()
    const blocker = net.createServer()
    await new Promise<void>((resolve) => blocker.listen(port, '127.0.0.1', () => resolve()))
    try {
      const status = await applyRemoteControlSettings({ enabled: true, port, pin: TEST_PIN })
      expect(status.running).toBe(false)
      expect(status.lastError).toBeTruthy()
    } finally {
      await new Promise<void>((resolve) => blocker.close(() => resolve()))
    }
  })

  it('characterisation (BUG-I3-11): port in use rejects with EADDRINUSE; boot init rejects too', async () => {
    const port = await freePort()
    const blocker = net.createServer()
    await new Promise<void>((resolve) => blocker.listen(port, '127.0.0.1', () => resolve()))
    try {
      await expect(
        applyRemoteControlSettings({ enabled: true, port, pin: TEST_PIN })
      ).rejects.toMatchObject({ code: 'EADDRINUSE' })
      // main.ts calls `void bootstrapRemoteControlIpc()` -> initRemoteControlManager():
      // the same rejection is unhandled there.
      await expect(initRemoteControlManager()).rejects.toMatchObject({ code: 'EADDRINUSE' })
      expect(getRemoteControlStatus().lastError).toBeUndefined()
    } finally {
      await new Promise<void>((resolve) => blocker.close(() => resolve()))
    }
    // Once the port is free again, applying settings recovers.
    await enable(port)
  })

  it('characterisation (BUG-D3 context): a corrupt settings file boots with the remote off and a new PIN', async () => {
    const port = await freePort()
    await enable(port)
    await shutdownRemoteControl()
    const file = path.join(app.getPath('userData'), 'remote-control-settings.json')
    expect(JSON.parse(fs.readFileSync(file, 'utf8'))).toMatchObject({ enabled: true, port })
    fs.writeFileSync(file, '{"enabled": true, "port": ') // truncated write
    const settings = await initRemoteControlManager()
    expect(settings.enabled).toBe(false)
    expect(settings.pin).not.toBe(TEST_PIN)
    await realDelay(10)
    expect(getRemoteControlStatus().running).toBe(false)
    expect(await refused(port)).toBe(true)
  })
})
