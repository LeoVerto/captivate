/**
 * Boot the real main-process engine (src/main/engine/engine.ts) under the
 * fakes and capture what it puts on the wire, for the engine integration
 * tests in test/integration/engine*.test.ts.
 *
 *   keepFakesAcrossTests()                    // engine lives for the whole file
 *   let h: EngineHarness
 *   beforeAll(async () => { h = await startEngineHarness() })
 *   afterAll(async () => { await h.dispose() })
 *
 *   h.push(state)                             // renderer -> main new_control_state
 *   const frame = await h.waitForFrame((f) => f.data[0] === 255)
 *   h.latestRealtime()                        // last new_time_state the engine sent
 *
 * engine.ts has import-time side effects (NodeLink, the Art-Net socket and
 * interval, WLED intervals and socket), so import it only through this helper,
 * once per test file. Vitest isolates modules per file, so every file gets a
 * fresh engine.
 *
 * Everything binds to `uniqueLoopbackHost()`, so parallel runs never collide on
 * Art-Net's fixed port 6454.
 */
import { vi } from 'vitest'
import { FakeWebContents, ipcMain } from 'test/fakes'
import {
  activeResourcesAddedSince,
  trackHandles,
  type HandleTracker,
} from 'test/helpers/trackHandles'
import {
  ARTNET_PORT,
  decodeArtDmx,
  startUdpCapture,
  uniqueLoopbackHost,
  type ArtDmxPacket,
  type CapturedDatagram,
  type UdpCapture,
} from 'test/helpers/udpCapture'
import { buildDemoProject } from 'test/fixtures/buildDemoProject'
import { cleanStateFromProjectSave } from 'test/helpers/projectState'
import ipcChannels from 'shared/ipc_channels'
import type { CleanReduxState } from 'renderer/redux/store'
import type { RealtimeState, SplitState } from 'renderer/redux/realtimeStore'
import { getAllParamKeys } from 'renderer/redux/dmxSlice'
import type { TimeState } from 'shared/TimeState'
import { getOutputParams } from 'shared/modulation'
import { initRandomizerState } from 'shared/randomizer'
import { initChaseState } from 'shared/chase'
import { calculateDmx, finalizeDmxUniverses } from 'main/engine/dmxEngine'

export type Engine = typeof import('main/engine/engine')

export interface WireFrame extends ArtDmxPacket {
  /** performance.now() at receipt. */
  atMs: number
  /** Index of the datagram in `capture.packets`. */
  index: number
  /** Destination host the capture that received it is bound to. */
  host: string
}

export interface EngineHarness {
  engine: Engine
  renderer: FakeWebContents
  /** Primary capture; the demo state targets it via `connectable.artNet[0]`. */
  capture: UdpCapture
  /** Extra captures (e.g. per-universe `artNetIpByUniverse` targets). */
  extraCaptures: UdpCapture[]
  handles: HandleTracker
  /** The demo project as the renderer would publish it, targeting `capture.host`. */
  demoState(): CleanReduxState
  /** Publish a control state like the renderer does; returns performance.now() just before. */
  push(state: CleanReduxState): number
  /** Send a renderer user command (SetIsPlaying, SetBPM, ...). */
  userCommand(command: Record<string, unknown> & { type: string }): void
  /** Decoded ArtDmx frames received so far on `capture` (or `cap`), optionally for one Port-Address. */
  frames(portAddress?: number, cap?: UdpCapture): WireFrame[]
  /** Resolve with the first frame (already received after `afterIndex`, or future) that matches. */
  waitForFrame(
    predicate: (f: WireFrame) => boolean,
    options?: { portAddress?: number; afterIndex?: number; timeoutMs?: number; cap?: UdpCapture }
  ): Promise<WireFrame>
  /** Every RealtimeState the engine pushed to the renderer (new_time_state). */
  realtimeStates(): RealtimeState[]
  latestRealtime(): RealtimeState | undefined
  /** Stop the engine, close captures, dispose leaked handles. Returns resource leaks (should be []). */
  dispose(): Promise<string[]>
}

export interface StartEngineOptions {
  /** Number of additional captures to bind (each on its own loopback host). */
  extraCaptures?: number
  /** Start the engine (default true). */
  start?: boolean
}

function toFrame(p: CapturedDatagram, index: number, host: string): WireFrame | null {
  const dmx = decodeArtDmx(p.data)
  return dmx === null ? null : { ...dmx, atMs: p.atMs, index, host }
}

export function framesOf(cap: UdpCapture, portAddress?: number): WireFrame[] {
  const out: WireFrame[] = []
  cap.packets.forEach((p, i) => {
    const f = toFrame(p, i, cap.host)
    if (f !== null && (portAddress === undefined || f.portAddress === portAddress)) out.push(f)
  })
  return out
}

export async function startEngineHarness(
  options: StartEngineOptions = {}
): Promise<EngineHarness> {
  const resourcesBefore = process.getActiveResourcesInfo()
  const capture = await startUdpCapture({ port: ARTNET_PORT, host: uniqueLoopbackHost() })
  const extraCaptures: UdpCapture[] = []
  for (let i = 0; i < (options.extraCaptures ?? 0); i++) {
    extraCaptures.push(await startUdpCapture({ port: ARTNET_PORT, host: uniqueLoopbackHost() }))
  }
  const handles = trackHandles()
  const engine: Engine = await import('main/engine/engine')
  const renderer = new FakeWebContents()
  if (options.start !== false) {
    engine.start(renderer as never, { visualizer: null }, vi.fn(), vi.fn())
  }

  const demo = cleanStateFromProjectSave(buildDemoProject().projectSave)
  demo.control.device.connectable.artNet = [capture.host]

  const harness: EngineHarness = {
    engine,
    renderer,
    capture,
    extraCaptures,
    handles,
    demoState: () => structuredClone(demo),
    push(state) {
      const at = performance.now()
      ipcMain.emitFrom(renderer, ipcChannels.new_control_state, state)
      return at
    },
    userCommand(command) {
      ipcMain.emitFrom(renderer, ipcChannels.user_command, command)
    },
    frames: (portAddress, cap = capture) => framesOf(cap, portAddress),
    waitForFrame(predicate, opts = {}) {
      const cap = opts.cap ?? capture
      const after = opts.afterIndex ?? -1
      return cap
        .waitFor(
          (p) => {
            const index = cap.packets.indexOf(p)
            if (index <= after) return false
            const f = toFrame(p, index, cap.host)
            if (f === null) return false
            if (opts.portAddress !== undefined && f.portAddress !== opts.portAddress) return false
            return predicate(f)
          },
          { timeoutMs: opts.timeoutMs ?? 5000 }
        )
        .then((p) => toFrame(p, cap.packets.indexOf(p), cap.host)!)
    },
    realtimeStates: () => renderer.sentOn<RealtimeState>(ipcChannels.new_time_state),
    latestRealtime() {
      for (let i = renderer.sent.length - 1; i >= 0; i--) {
        const m = renderer.sent[i]
        if (m.channel === ipcChannels.new_time_state) return m.args[0] as RealtimeState
      }
      return undefined
    },
    async dispose() {
      engine.stop()
      await capture.close()
      for (const c of extraCaptures) await c.close()
      handles.disposeAll()
      renderer.destroy()
      return activeResourcesAddedSince(resourcesBefore)
    },
  }
  return harness
}

// ---------------------------------------------------------------------------
// Expected output
// ---------------------------------------------------------------------------

/** What writeArtDmxPacket puts on the wire for an engine channel value. */
export function toWireByte(v: number): number {
  return Number.isFinite(v) ? Math.max(0, Math.min(255, Math.round(v))) : 0
}

export function toWire(universe: number[]): number[] {
  const out = new Array<number>(512).fill(0)
  for (let i = 0; i < Math.min(512, universe.length); i++) out[i] = toWireByte(universe[i])
  return out
}

/**
 * `calculateDmx` + `finalizeDmxUniverses` for `state`, as wire bytes per
 * universe (index 0 = universe 1). This is the documented pipeline minus
 * atmospherics, which only writes fog/FX channels while armed.
 */
export function expectedWire(
  state: CleanReduxState,
  splitStates: SplitState[],
  time: TimeState
): number[][] {
  const out = calculateDmx(state, splitStates, time)
  finalizeDmxUniverses(state, out)
  return out.map(toWire)
}

/**
 * Split states for the active scene when nothing modulates it (see
 * `withStaticScenes`): output params are the base params, randomizer and
 * chase are idle. Lets a test predict the wire without reading engine state.
 */
export function staticSplitStates(state: CleanReduxState): SplitState[] {
  const scene = state.control.light.byId[state.control.light.active]
  if (!scene?.splitScenes) return []
  const keys = getAllParamKeys(state.dmx)
  return scene.splitScenes.map((_, i) => ({
    outputParams: getOutputParams(0, scene, i, keys),
    randomizer: initRandomizerState(),
    chase: initChaseState(),
    modulatorValues: [],
  }))
}

export const PLAYING_TIME: TimeState = {
  bpm: 120,
  beats: 0,
  phase: 0,
  numPeers: 0,
  isEnabled: false,
  isPlaying: true,
  isStartStopSyncEnabled: false,
  quantum: 4,
  dt: 1000 / 44,
}

/** Expected wire for a state whose scenes are static (see `withStaticScenes`). */
export function expectedStaticWire(state: CleanReduxState): number[][] {
  return expectedWire(state, staticSplitStates(state), PLAYING_TIME)
}

/**
 * Remove every modulator (LFO) from every light scene, so the output depends
 * only on the base params and stays constant while the transport runs.
 */
export function withStaticScenes(state: CleanReduxState): CleanReduxState {
  const s = structuredClone(state)
  for (const id of s.control.light.ids) {
    const scene = s.control.light.byId[id]
    if (scene !== undefined) scene.modulators = []
  }
  s.control.light.auto.enabled = false
  return s
}

export function sameBytes(a: ArrayLike<number>, b: ArrayLike<number>): boolean {
  if (a.length !== b.length) return false
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false
  return true
}

/** 1-based channels where `actual` differs from `expected` (for readable failures). */
export function diffChannels(actual: ArrayLike<number>, expected: ArrayLike<number>) {
  const out: { ch: number; actual: number; expected: number }[] = []
  for (let i = 0; i < Math.max(actual.length, expected.length); i++) {
    if (actual[i] !== expected[i]) out.push({ ch: i + 1, actual: actual[i], expected: expected[i] })
  }
  return out
}

/** Wait until the engine has published at least one realtime state with DMX for `universes` universes. */
export async function waitForEngineDmx(h: EngineHarness, universes = 1, timeoutMs = 5000) {
  await vi.waitFor(
    () => {
      const rt = h.latestRealtime()
      if (rt === undefined || rt.dmxOutByUniverse.length < universes) {
        throw new Error('engine has not published DMX yet')
      }
    },
    { timeout: timeoutMs, interval: 10 }
  )
}

// Shared helpers (test/helpers/timing.ts, test/helpers/processErrors.ts),
// re-exported under the names the I1 tests import.
export { sleep } from './timing'
export { captureProcessErrors } from './processErrors'

/** Next datagram index on `cap` (use as `afterIndex - 1`... i.e. frames with index >= this are new). */
export function mark(cap: UdpCapture): number {
  return cap.packets.length - 1
}

/** Block the event loop (busy-wait) for `ms`. */
export function blockEventLoop(ms: number) {
  const until = performance.now() + ms
  while (performance.now() < until) {
    /* spin */
  }
}

/** Count `[diag:<area>:<event>]` lines that reportDiagnostic writes to the console. */
export function spyDiagnostics() {
  const lines: { level: 'error' | 'warn' | 'log'; text: string; atMs: number }[] = []
  const hook = (level: 'error' | 'warn' | 'log') =>
    vi.spyOn(console, level).mockImplementation((...args: unknown[]) => {
      lines.push({ level, text: args.map(String).join(' '), atMs: performance.now() })
    })
  const spies = [hook('error'), hook('warn'), hook('log')]
  return {
    lines,
    count: (pattern: RegExp) => lines.filter((l) => pattern.test(l.text)).length,
    restore() {
      for (const s of spies) s.mockRestore()
    },
  }
}
