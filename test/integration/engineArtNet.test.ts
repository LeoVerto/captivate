/**
 * Integration proof: the real main-process engine (src/main/engine/engine.ts,
 * which has import-time side effects: NodeLink, Art-Net socket, WLED intervals
 * and socket, mDNS) boots under the fakes, receives a project over the fake IPC
 * exactly like the renderer sends it, and puts ArtDmx packets on a loopback UDP
 * capture.
 *
 * Teardown leaves no open handles: engine.stop() closes what it owns and
 * trackHandles() disposes what the engine never exposes (see BUG-C9).
 *
 * Order independence: the engine is a module singleton (one per file) and
 * one check needs engine.stop(), which a later test cannot undo. So
 * `beforeAll` runs the whole scenario once (boot -> output -> blackout ->
 * stop) and records what it observed, phase by phase; each test asserts on
 * its phase. Tests pass alone (`-t`), in any order and under
 * `--sequence.shuffle`. A phase that failed rethrows its own error in the
 * tests that need it.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { FakeWebContents, ipcMain, keepFakesAcrossTests, linkClock } from 'test/fakes'
import {
  activeResourcesAddedSince,
  trackHandles,
  type HandleTracker,
} from 'test/helpers/trackHandles'
import {
  ARTNET_OP_DMX,
  ARTNET_PORT,
  decodeArtDmx,
  startUdpCapture,
  uniqueLoopbackHost,
  type ArtDmxPacket,
  type UdpCapture,
} from 'test/helpers/udpCapture'
import { buildDemoProject } from 'test/fixtures/buildDemoProject'
import { cleanStateFromProjectSave } from 'test/helpers/projectState'
import ipcChannels from 'shared/ipc_channels'
import type { CleanReduxState } from 'renderer/redux/store'

type Engine = typeof import('main/engine/engine')

// The engine, its fake renderer and the capture live for the whole file.
keepFakesAcrossTests()

interface Phase<T> {
  value?: T
  error?: unknown
}

async function phase<T>(run: () => Promise<T> | T): Promise<Phase<T>> {
  try {
    return { value: await run() }
  } catch (error) {
    return { error }
  }
}

function valueOf<T>(p: Phase<T> | undefined): T {
  if (p === undefined) throw new Error('phase did not run (beforeAll failed earlier)')
  if (p.error !== undefined) throw p.error
  return p.value as T
}

describe('engine -> Art-Net over loopback', () => {
  let resourcesBefore: string[] = []
  let handles: HandleTracker
  let engine: Engine
  let capture: UdpCapture

  const observed: {
    link?: Phase<{ instances: number; firstSetIsPlaying: unknown; isEnabled: boolean }>
    firstPackets?: Phase<ArtDmxPacket[]>
    timeStatesSent?: Phase<number>
    blackout?: Phase<{ litChannels: number; nonZeroAfterFirstZero: number[]; framesChecked: number }>
    afterStop?: Phase<{ wledIntervals: number; wledSockets: number }>
  } = {}

  beforeAll(async () => {
    resourcesBefore = process.getActiveResourcesInfo()
    capture = await startUdpCapture({ port: ARTNET_PORT, host: uniqueLoopbackHost() })
    handles = trackHandles()
    engine = await import('main/engine/engine')

    // Phase 1: import-time NodeLink setup (before anything else touches Link).
    observed.link = await phase(() => ({
      instances: linkClock.instances.length,
      firstSetIsPlaying: linkClock.callsTo('setIsPlaying')[0]?.args,
      isEnabled: linkClock.snapshot().isEnabled,
    }))

    const renderer = new FakeWebContents()
    engine.start(renderer as never, { visualizer: null }, vi.fn(), vi.fn())

    const state: CleanReduxState = cleanStateFromProjectSave(buildDemoProject().projectSave)
    state.control.device.connectable.artNet = [capture.host]
    ipcMain.emitFrom(renderer, ipcChannels.new_control_state, state)

    // Phase 2: ArtDmx on the wire.
    observed.firstPackets = await phase(async () => {
      const packets = await capture.waitForCount(5, {
        match: (p) => decodeArtDmx(p.data) !== null,
        timeoutMs: 5000,
      })
      return packets.map((p) => decodeArtDmx(p.data)!)
    })

    // Phase 3: realtime state pushed to the renderer.
    observed.timeStatesSent = await phase(async () => {
      await vi.waitFor(
        () => expect(renderer.sentOn(ipcChannels.new_time_state).length).toBeGreaterThan(0),
        { timeout: 5000, interval: 20 }
      )
      return renderer.sentOn(ipcChannels.new_time_state).length
    })

    // Phase 4: blackout.
    observed.blackout = await phase(async () => {
      const universe1 = (p: { data: Buffer }) => {
        const dmx = decodeArtDmx(p.data)
        return dmx !== null && dmx.portAddress === 0 ? dmx : null
      }
      // Precondition, so the zero check cannot pass vacuously: the demo
      // project lights some channels.
      const lit = await capture.waitFor((p) => universe1(p)?.data.some((v) => v !== 0) === true, {
        timeoutMs: 5000,
      })
      const litChannels = universe1(lit)!.data.filter((v) => v !== 0).length

      const blackout: CleanReduxState = structuredClone(state)
      blackout.gui.blackout = true
      capture.clear()
      ipcMain.emitFrom(renderer, ipcChannels.new_control_state, blackout)
      const isZero = (p: { data: Buffer }) => universe1(p)?.data.every((v) => v === 0) === true
      const firstZero = await capture.waitFor(isZero, { timeoutMs: 5000 })
      // Every universe-1 frame after the first all-zero one stays zero.
      const firstZeroIndex = capture.packets.indexOf(firstZero)
      const later = (p: { data: Buffer }) =>
        capture.packets.indexOf(p as never) > firstZeroIndex && universe1(p) !== null
      const after = await capture.waitForCount(10, { match: later, timeoutMs: 5000 })
      return {
        litChannels,
        nonZeroAfterFirstZero: after.filter((p) => !isZero(p)).map((p) => capture.packets.indexOf(p)),
        framesChecked: after.length,
      }
    })

    // Phase 5 (last: stops the engine): what engine.stop() leaves open.
    observed.afterStop = await phase(async () => {
      engine.stop()
      // dgram emits 'close' on a later tick, so a socket that stop() did close
      // (Art-Net) is still tracked right after the call. Let close run first.
      await new Promise<void>((resolve) => setImmediate(resolve))
      await new Promise<void>((resolve) => setImmediate(resolve))
      return {
        // `new WledManager(...)` in engine.ts: poke + broadcast intervals.
        wledIntervals: handles.timers.pending.filter(
          (t) => t.kind === 'interval' && /wled_manager/.test(t.stack)
        ).length,
        // wled_device.ts: module-level `dgram.createSocket('udp4')`.
        wledSockets: handles.udp.open.filter((s) => /wled_device/.test(s.stack)).length,
      }
    })
  })

  afterAll(async () => {
    engine?.stop()
    await capture?.close()
    handles?.disposeAll()
    expect(await activeResourcesAddedSince(resourcesBefore)).toEqual([])
  })

  it('created one NodeLink at import, playing but not enabled', () => {
    const link = valueOf(observed.link)
    expect(link.instances).toBe(1)
    expect(link.firstSetIsPlaying).toEqual([true])
    // The demo project does not enable Link.
    expect(link.isEnabled).toBe(false)
  })

  it('sends well-formed ArtDmx for universe 1 with an advancing sequence', () => {
    const decoded = valueOf(observed.firstPackets)
    expect(decoded).toHaveLength(5)
    for (const pkt of decoded) {
      expect(pkt.id).toBe('Art-Net')
      expect(pkt.opcode).toBe(ARTNET_OP_DMX)
      expect(pkt.protocolVersion).toBe(14)
      expect(pkt.portAddress).toBe(0) // universe 1 -> Port-Address 0
      expect(pkt.length).toBe(512)
      expect(pkt.data).toHaveLength(512)
    }
    // Sequence runs 1..255 and wraps to 1 (0 means "sequencing disabled").
    const seqs = decoded.map((p) => p.sequence)
    for (let i = 1; i < seqs.length; i++) {
      expect(seqs[i]).toBe(seqs[i - 1] >= 255 ? 1 : seqs[i - 1] + 1)
    }
  })

  it('pushes realtime state to the renderer', () => {
    expect(valueOf(observed.timeStatesSent)).toBeGreaterThan(0)
  })

  it('outputs an all-zero universe after blackout is switched on, and keeps it there', () => {
    const blackout = valueOf(observed.blackout)
    expect(blackout.litChannels).toBeGreaterThan(0)
    expect(blackout.framesChecked).toBe(10)
    expect(blackout.nonZeroAfterFirstZero).toEqual([])
  })

  // Keeps the it.fails below narrow: it must fail on the handle census only.
  it('engine.stop() ran and the handle census was taken', () => {
    expect(observed.afterStop?.error).toBeUndefined()
    expect(observed.afterStop?.value).toBeDefined()
  })

  it.fails('BUG-C9: engine.stop() releases the WLED intervals and socket', () => {
    // Today: { wledIntervals: 2, wledSockets: 1 }.
    expect(valueOf(observed.afterStop)).toEqual({ wledIntervals: 0, wledSockets: 0 })
  })
})
