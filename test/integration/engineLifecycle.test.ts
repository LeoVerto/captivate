/**
 * I1 scenario 7: engine lifecycle (start twice, stop, stop -> start).
 *
 * The engine is a module singleton and stop() cannot be undone by a later
 * test, so `beforeAll` runs the lifecycle once and records each phase's
 * observations (or error); each test asserts on its phase. Tests pass alone,
 * in any order and under --sequence.shuffle.
 *
 *   boot -> start() again (macOS `activate`) -> stop() -> start() again
 *
 * WLED's handles that stop() leaves open are BUG-C9 (engineArtNet.test.ts)
 * and are excluded here; harness.dispose() closes them.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { ipcMain, keepFakesAcrossTests } from 'test/fakes'
import {
  expectedStaticWire,
  mark,
  sameBytes,
  sleep,
  startEngineHarness,
  waitForEngineDmx,
  withStaticScenes,
  type EngineHarness,
} from 'test/helpers/engineHarness'
import ipcChannels from 'shared/ipc_channels'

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

let h: EngineHarness

const observed: {
  secondStart?: Phase<{
    threw: unknown
    newControlStateListeners: { before: number; after: number }
    loopHz: number
    artNetFramesIn500ms: number
  }>
  stop?: Phase<{
    lastFrameNonZero: number
    framesAfterStop: number
    zeroFramesAfterStop: number
    openEngineSockets: string[]
    pendingEngineTimers: string[]
    timeStatesAfterStop: number
    engineHandlesBeforeStop: { sockets: number; timers: number }
  }>
  restart?: Phase<{ threw: unknown; loopTicksIn500ms: number; artNetFramesIn1s: number; expectedFrames: number }>
} = {}

function loopTicks() {
  return h.renderer.sentOn(ipcChannels.new_time_state).length
}

/** Engine-created (src/main), non-WLED handles still open. */
function engineHandles() {
  const fromEngine = (stack: string) => /src[/\\]main[/\\]/.test(stack) && !/wled_/.test(stack)
  return {
    sockets: h.handles.udp.open.filter((s) => fromEngine(s.stack)).map((s) => s.stack.split('\n')[0]),
    timers: h.handles.timers.pending
      .filter((t) => (t.kind === 'interval' || t.kind === 'timeout') && fromEngine(t.stack))
      .map((t) => `${t.kind} ${t.stack.split('\n').find((l) => /src[/\\]main/.test(l))?.trim()}`),
  }
}

beforeAll(async () => {
  h = await startEngineHarness()
  const base = withStaticScenes(h.demoState())
  const expected = expectedStaticWire(base)[0]
  h.push(base)
  await waitForEngineDmx(h)
  await h.waitForFrame((f) => sameBytes(f.data, expected), { portAddress: 0 })

  // Phase 1: start() again while running (macOS `activate` re-creates the window).
  observed.secondStart = await phase(async () => {
    const before = ipcMain.listenerCount(ipcChannels.new_control_state)
    let threw: unknown = null
    try {
      h.engine.start(h.renderer as never, { visualizer: null }, vi.fn(), vi.fn())
    } catch (error) {
      threw = error
    }
    const after = ipcMain.listenerCount(ipcChannels.new_control_state)
    h.push(base)
    const ticks0 = loopTicks()
    const from = mark(h.capture)
    const t0 = performance.now()
    await sleep(500)
    return {
      threw,
      newControlStateListeners: { before, after },
      loopHz: ((loopTicks() - ticks0) / (performance.now() - t0)) * 1000,
      artNetFramesIn500ms: h.frames(0).filter((f) => f.index > from).length,
    }
  })

  // Phase 2: stop(). Outputs hold the last frame (BUG-O3: no blackout on quit, by decision).
  observed.stop = await phase(async () => {
    const last = h.frames(0).at(-1)!
    const before = engineHandles()
    h.engine.stop()
    const from = mark(h.capture)
    const ticks0 = loopTicks()
    await sleep(300)
    const after = h.frames(0).filter((f) => f.index > from)
    const open = engineHandles()
    return {
      lastFrameNonZero: last.data.filter((v) => v !== 0).length,
      framesAfterStop: after.length,
      zeroFramesAfterStop: after.filter((f) => f.data.every((v) => v === 0)).length,
      openEngineSockets: open.sockets,
      pendingEngineTimers: open.timers,
      timeStatesAfterStop: loopTicks() - ticks0,
      engineHandlesBeforeStop: { sockets: before.sockets.length, timers: before.timers.length },
    }
  })

  // Phase 3: start() again after stop() (in-process restart).
  observed.restart = await phase(async () => {
    let threw: unknown = null
    try {
      h.engine.start(h.renderer as never, { visualizer: null }, vi.fn(), vi.fn())
    } catch (error) {
      threw = error
    }
    const restarted = withStaticScenes(h.demoState())
    restarted.control.master = 0.6 // a frame the stopped engine never sent
    const expectedRestart = expectedStaticWire(restarted)[0]
    const from = mark(h.capture)
    const ticks0 = loopTicks()
    h.push(restarted)
    await sleep(500)
    const loopTicksIn500ms = loopTicks() - ticks0
    await sleep(500)
    const frames = h.frames(0).filter((f) => f.index > from)
    return {
      threw,
      loopTicksIn500ms,
      artNetFramesIn1s: frames.length,
      expectedFrames: frames.filter((f) => sameBytes(f.data, expectedRestart)).length,
    }
  })
})

afterAll(async () => {
  expect(await h.dispose()).toEqual([])
})

describe('start() while already running (macOS activate)', () => {
  it('the second-start phase ran to completion', () => {
    expect(observed.secondStart?.error).toBeUndefined()
    expect(observed.secondStart?.value).toBeDefined()
  })

  // ipcSetup() registers ~30 ipcMain.handle()s outside its
  // ensureStaticIpcHandlersRegistered() guard; the first duplicate throws.
  it.fails('BUG-I1-05: does not throw (no "second handler" for ipcMain.handle)', () => {
    // Today: "Attempted to register a second handler for 'list_screen_displays'".
    expect(valueOf(observed.secondStart).threw).toBeNull()
  })

  // start() clears the loop timers before ipcSetup() throws, so the realtime
  // loop (and every DMX recompute) is gone; Art-Net keeps resending the frozen frame.
  it.fails('BUG-I1-05: keeps one 90 Hz realtime loop', () => {
    const s = valueOf(observed.secondStart)
    console.info('[I1 lifecycle second start]', JSON.stringify(s, (k, v) => (k === 'threw' ? String(v) : v)))
    expect(s.loopHz).toBeGreaterThan(90 * 0.8)
    expect(s.loopHz).toBeLessThan(90 * 1.15) // a doubled loop would be ~180 Hz
  })

  it('keeps the Art-Net output running', () => {
    const s = valueOf(observed.secondStart)
    expect(s.artNetFramesIn500ms).toBeGreaterThan(22 * 0.7)
    expect(s.artNetFramesIn500ms).toBeLessThan(22 * 1.3)
  })

  it.fails('BUG-O1: does not register the ipcMain.on listeners a second time', () => {
    const { before, after } = valueOf(observed.secondStart).newControlStateListeners
    expect(before).toBe(1)
    // Today: 2 (every new_control_state is handled twice).
    expect(after).toBe(1)
  })
})

describe('stop()', () => {
  it('stops the realtime loop and the Art-Net output', () => {
    const s = valueOf(observed.stop)
    expect(s.timeStatesAfterStop).toBe(0)
    // At most one datagram that was already in flight.
    expect(s.framesAfterStop).toBeLessThanOrEqual(1)
  })

  it('holds the last frame: sends no zero/blackout frame on stop (BUG-O3, by decision)', () => {
    const s = valueOf(observed.stop)
    expect(s.lastFrameNonZero).toBeGreaterThan(0)
    expect(s.zeroFramesAfterStop).toBe(0)
  })

  it('closes the engine’s sockets and clears its timers (WLED aside, BUG-C9)', () => {
    const s = valueOf(observed.stop)
    console.info('[I1 lifecycle stop]', JSON.stringify({ sockets: s.openEngineSockets, timers: s.pendingEngineTimers }))
    // Not vacuous: the census does see the engine's handles while it runs
    // (Art-Net socket and interval, realtime loop timeout, polls).
    expect(s.engineHandlesBeforeStop.sockets).toBeGreaterThanOrEqual(1)
    expect(s.engineHandlesBeforeStop.timers).toBeGreaterThanOrEqual(2)
    expect(s.openEngineSockets).toEqual([])
    expect(s.pendingEngineTimers).toEqual([])
  })
})

describe('stop() -> start() again', () => {
  // Keeps the it.fails below honest: valueOf() rethrows a phase error, which
  // would make them "pass" on a harness failure.
  it('the restart phase ran to completion', () => {
    expect(observed.restart?.error).toBeUndefined()
    expect(observed.restart?.value).toBeDefined()
  })

  it.fails('BUG-I1-05: does not throw and the realtime loop runs again', () => {
    const r = valueOf(observed.restart)
    console.info('[I1 lifecycle restart]', JSON.stringify(r, (k, v) => (k === 'threw' ? String(v) : v)))
    expect(r.threw).toBeNull()
    expect(r.loopTicksIn500ms).toBeGreaterThan(45 * 0.7)
  })

  it.fails('BUG-I1-06: sends Art-Net frames again after an in-process restart', () => {
    // Today: 0. stop() destroys the ArtNetManager (interval + socket) that
    // ConnectionManager created once at import; start() never recreates it.
    // (Independent of BUG-I1-05: the manager is gone whether or not start() throws.)
    expect(valueOf(observed.restart).artNetFramesIn1s).toBeGreaterThan(30)
  })

  it.fails('BUG-I1-05/BUG-I1-06: after an in-process restart the wire follows new state', () => {
    expect(valueOf(observed.restart).expectedFrames).toBeGreaterThan(20)
  })
})
