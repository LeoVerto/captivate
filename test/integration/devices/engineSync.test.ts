/**
 * Tempo/transport sync through the real engine (src/main/engine/engine.ts):
 * Ableton Link (node-link fake, manual clock) peers, tempo in both directions
 * and the Link roles from docs/show-control.md, start/stop sync, tap tempo,
 * MIDI clock in (midi fake -> midiConnection -> clock estimator -> Link) and
 * Pro DJ Link follow (UDP loopback -> Link tempo + phase).
 *
 * The engine runs for the whole file on real timers (90 Hz loop, 1 s MIDI
 * poll); assertions wait on conditions. Date is faked only where a test needs
 * exact tick/tap spacing.
 */
import dgram from 'node:dgram'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { FakeWebContents, ipcMain, keepFakesAcrossTests, linkClock, midiFake } from 'test/fakes'
import { activeResourcesAddedSince, trackHandles, type HandleTracker } from 'test/helpers/trackHandles'
import { cleanStateFromProjectSave } from 'test/helpers/projectState'
import { buildDemoProject } from 'test/fixtures/buildDemoProject'
import { uniqueLoopbackHost } from 'test/helpers/udpCapture'
import { beatPacket } from 'test/helpers/proDjLinkPackets'
import ipcChannels, { type UserCommand } from 'shared/ipc_channels'
import { PRO_DJ_LINK_BEAT_PORT } from 'shared/proDjLink'
import type { CleanReduxState } from 'renderer/redux/store'
import type { RealtimeState } from 'renderer/redux/realtimeStore'
import * as ProDjLink from 'main/engine/proDjLinkConnection'

type Engine = typeof import('main/engine/engine')
type ConnectionSettings = CleanReduxState['control']['device']['connectionSettings']

keepFakesAcrossTests()

const CLOCK_PORT = 'Clock Box'
const PDL_HOST = uniqueLoopbackHost()

let engine: Engine
let renderer: FakeWebContents
let handles: HandleTracker
let resourcesBefore: string[] = []
let base: CleanReduxState
let state: CleanReduxState

function publish(patch: Partial<ConnectionSettings> = {}, mutate?: (s: CleanReduxState) => void) {
  state = structuredClone(state)
  Object.assign(state.control.device.connectionSettings, patch)
  mutate?.(state)
  ipcMain.emitFrom(renderer, ipcChannels.new_control_state, state)
}

function command(cmd: UserCommand) {
  ipcMain.emitFrom(renderer, ipcChannels.user_command, cmd)
}

function lastTime(): RealtimeState['time'] {
  return renderer.sentOn<RealtimeState>(ipcChannels.new_time_state).at(-1)!.time
}

const waitFor = (fn: () => void, timeout = 3000) => vi.waitFor(fn, { timeout, interval: 10 })

/** Let the realtime loop run a few ticks. */
const ticks = (n = 5) => new Promise((resolve) => setTimeout(resolve, (1000 / 90) * n))

const DEFAULTS: Partial<ConnectionSettings> = {
  linkEnabled: true,
  linkRole: 'full',
  linkStartStopSyncEnabled: false,
  midiClockBpmEnabled: false,
  proDjLinkEnabled: false,
}

beforeAll(async () => {
  resourcesBefore = process.getActiveResourcesInfo()
  handles = trackHandles()
  ProDjLink.setProDjLinkNetworkForTests({
    bindAddress: PDL_HOST,
    networkInterfaces: () => ({
      fake0: [
        { address: PDL_HOST, netmask: '255.255.255.255', family: 'IPv4', mac: '02:00:00:00:00:77', internal: false, cidr: `${PDL_HOST}/32` },
      ],
    }),
    limitedBroadcastAddress: PDL_HOST, // announces loop back to our own socket and are ignored
  })
  linkClock.setMode('manual')
  linkClock.set({ bpm: 120, beats: 0, numPeers: 0, isPlaying: true })
  engine = await import('main/engine/engine')
  renderer = new FakeWebContents()
  engine.start(renderer as never, { visualizer: null }, vi.fn(), vi.fn())
  base = cleanStateFromProjectSave(buildDemoProject().projectSave)
  base.control.device.connectable.artNet = []
  state = base
  publish(DEFAULTS)
  await waitFor(() => expect(renderer.sentOn(ipcChannels.new_time_state).length).toBeGreaterThan(0))
})

afterAll(async () => {
  engine?.stop()
  ProDjLink.setProDjLinkNetworkForTests(null)
  await new Promise((resolve) => setTimeout(resolve, 20))
  handles?.disposeAll() // WLED intervals + socket: BUG-C9 (test/integration/engineArtNet.test.ts)
  expect(await activeResourcesAddedSince(resourcesBefore)).toEqual([])
})

beforeEach(async () => {
  vi.useRealTimers()
  state = structuredClone(base)
  publish(DEFAULTS)
  linkClock.set({ bpm: 120, numPeers: 0, isPlaying: true })
  await ticks(3)
  linkClock.calls.length = 0
  renderer.clearSent()
})

describe('Ableton Link through the engine', () => {
  it('enabling Link in the control state enables the session', async () => {
    publish({ linkEnabled: false })
    await waitFor(() => expect(linkClock.snapshot().isEnabled).toBe(false))
    publish({ linkEnabled: true })
    await waitFor(() => expect(linkClock.snapshot().isEnabled).toBe(true))
    expect(linkClock.callsTo('enable').map((c) => c.args[0])).toEqual([false, true])
  })

  it('peers joining and leaving show up in the time state', async () => {
    linkClock.set({ numPeers: 2 })
    await waitFor(() => expect(lastTime().numPeers).toBe(2))
    linkClock.set({ numPeers: 0 })
    await waitFor(() => expect(lastTime().numPeers).toBe(0))
  })

  it('role full: a peer tempo change is followed, and an app tempo change goes to Link', async () => {
    linkClock.set({ bpm: 128, numPeers: 1 })
    await waitFor(() => expect(lastTime().bpm).toBe(128))
    expect(linkClock.callsTo('setTempo')).toEqual([])
    command({ type: 'SetBPM', bpm: 140 })
    expect(linkClock.callsTo('setTempo').map((c) => c.args[0])).toEqual([140])
    await waitFor(() => expect(lastTime().bpm).toBe(140))
  })

  it('role follow: app tempo changes never reach Link, peer tempo still drives BPM', async () => {
    publish({ linkRole: 'follow' })
    await ticks()
    command({ type: 'SetBPM', bpm: 140 })
    command({ type: 'IncrementTempo', amount: 1 })
    linkClock.set({ bpm: 131, numPeers: 1 })
    await waitFor(() => expect(lastTime().bpm).toBe(131))
    expect(linkClock.callsTo('setTempo')).toEqual([])
  })

  it('role leader: a peer tempo change is overwritten with the app tempo', async () => {
    publish({ linkRole: 'leader' })
    await ticks()
    command({ type: 'SetBPM', bpm: 126 })
    await waitFor(() => expect(linkClock.snapshot().bpm).toBe(126))
    linkClock.set({ bpm: 90, numPeers: 1 }) // a peer grabs tempo
    await waitFor(() => expect(linkClock.snapshot().bpm).toBe(126))
    expect(linkClock.callsTo('setTempo').filter((c) => c.args[0] === 126).length).toBeGreaterThanOrEqual(2)
  })

  it('start/stop sync: the setting reaches Link, and a peer stop/start drives transport', async () => {
    publish({ linkStartStopSyncEnabled: true })
    await waitFor(() => expect(linkClock.snapshot().isStartStopSyncEnabled).toBe(true))
    linkClock.set({ isPlaying: false, numPeers: 1 })
    await waitFor(() => expect(lastTime().isPlaying).toBe(false))
    linkClock.set({ isPlaying: true })
    await waitFor(() => expect(lastTime().isPlaying).toBe(true))
    command({ type: 'SetIsPlaying', isPlaying: false })
    expect(linkClock.callsTo('setIsPlaying').at(-1)?.args).toEqual([false])
    await waitFor(() => expect(lastTime().isPlaying).toBe(false))
    command({ type: 'SetIsPlaying', isPlaying: true })
    expect(linkClock.snapshot().isPlaying).toBe(true)
  })

  it('tap tempo: three taps 500 ms apart set 120 bpm (not under role follow or MIDI clock)', async () => {
    linkClock.set({ bpm: 100 })
    vi.useFakeTimers({ toFake: ['Date'] })
    const tap = (atMs: number) => {
      vi.setSystemTime(atMs)
      command({ type: 'TapTempo' })
    }
    const t0 = Date.now() + 10_000 // past any earlier tap session
    tap(t0)
    tap(t0 + 500)
    tap(t0 + 1000)
    expect(linkClock.callsTo('setTempo').map((c) => Math.round(c.args[0]))).toEqual([120])

    linkClock.calls.length = 0
    publish({ linkRole: 'follow' })
    tap(t0 + 10_000)
    tap(t0 + 10_400)
    tap(t0 + 10_800)
    expect(linkClock.callsTo('setTempo')).toEqual([])

    publish({ linkRole: 'full', midiClockBpmEnabled: true })
    tap(t0 + 20_000)
    tap(t0 + 20_400)
    tap(t0 + 20_800)
    expect(linkClock.callsTo('setTempo')).toEqual([])
    vi.useRealTimers()
  })
})

describe('MIDI clock in through the engine', () => {
  // A test that stops early (an it.fails assertion) must not leave a fake Date
  // behind; sendClock() stamps ticks on it.
  afterEach(() => {
    vi.useRealTimers()
  })

  async function openClockPort() {
    midiFake.setInputPorts([CLOCK_PORT])
    publish({ midiClockBpmEnabled: true }, (s) => {
      s.control.device.connectable.midi = [CLOCK_PORT]
    })
    await waitFor(() => expect(midiFake.openInputsOn(CLOCK_PORT)).toHaveLength(1), 2500)
    // midiConnection keeps the Input across tests; put back the RtMidi default
    // (the app itself never calls ignoreTypes).
    for (const input of midiFake.openInputsOn(CLOCK_PORT)) input.ignoreTypes(true, true, true)
    // MIDI Stop resets the estimator (passes the default filter), like a DAW stopping.
    midiFake.emit(CLOCK_PORT, [0xfc] as never)
    await ticks(2)
    linkClock.calls.length = 0
  }

  /** 24 ppqn at `bpm` with exact spacing on a fake Date. */
  function sendClock(bpm: number, quarterNotes: number) {
    vi.useFakeTimers({ toFake: ['Date'] })
    const tickMs = 60000 / (bpm * 24)
    const t0 = Date.now()
    for (let i = 0; i < quarterNotes * 24; i++) {
      vi.setSystemTime(t0 + i * tickMs)
      midiFake.emitClock(CLOCK_PORT, 1)
    }
    // Date stays at the last tick, so the estimate is fresh (< 450 ms old).
  }

  // midiConnection never calls input.ignoreTypes(..., false, ...); RtMidi (and
  // the fake) drop 0xF8 by default, so the estimator never sees a tick.
  // Hardware-in-the-loop: confirm with a real clock source.
  it.fails('BUG-W6: 24 ppqn clock at 120 bpm drives the master tempo to ~120', async () => {
    await openClockPort()
    // After openClockPort's Stop (0xFC) has reset the estimator (seed-11 order fix).
    linkClock.set({ bpm: 100 })
    sendClock(120, 4)
    await waitFor(() => expect(Math.abs(linkClock.snapshot().bpm - 120)).toBeLessThan(1.5), 1500)
    vi.useRealTimers()
  })

  /** What the W6 fix would do: let timing messages through on the opened input. */
  function receiveClockLikeTheFix() {
    for (const input of midiFake.openInputsOn(CLOCK_PORT)) input.ignoreTypes(true, false, true)
  }

  it('with timing messages let through, the rest of the pipeline locks near 120', async () => {
    await openClockPort()
    // After openClockPort's Stop (0xFC) has reset the estimator (seed-11 order fix).
    linkClock.set({ bpm: 100 })
    receiveClockLikeTheFix()
    sendClock(120, 4)
    await waitFor(() => expect(Math.abs(linkClock.snapshot().bpm - 120)).toBeLessThan(1.5), 1500)
    vi.useRealTimers()
  })

  // handleMidiSystemRealtime timestamps ticks with Date.now() (integer ms) and
  // takes the median interval, so it can only report 60000 / (24 * n ms):
  // 125, 119.05, 113.6 ... A 120 bpm clock (20.83 ms ticks) reads 119.05 and
  // Captivate drifts a beat about every 30 s against the source. Masked today
  // by BUG-W6. (RtMidi's per-message deltaTime has sub-ms resolution.)
  it.fails('BUG-I2-10: the MIDI clock estimate at 120 bpm is within 0.25 bpm', async () => {
    await openClockPort()
    // After openClockPort's Stop (0xFC) has reset the estimator (seed-11 order fix).
    linkClock.set({ bpm: 100 })
    receiveClockLikeTheFix()
    sendClock(120, 8)
    await waitFor(() => expect(Math.abs(linkClock.snapshot().bpm - 120)).toBeLessThan(1.5), 1500)
    await ticks(10)
    expect(Math.abs(linkClock.snapshot().bpm - 120)).toBeLessThan(0.25)
    vi.useRealTimers()
  })

  // MIDI_CLOCK_MAX_TICK_MS = 22 (engine.ts:334) discards every tick interval
  // of 22 ms or more, i.e. every clock slower than 60000 / (24 * 22) = 113.6
  // bpm. Such a clock never locks. (Masked today by BUG-W6.)
  it.fails('BUG-I2-10: a 100 bpm MIDI clock locks the master tempo to ~100', async () => {
    await openClockPort()
    // After openClockPort's Stop (0xFC) has reset the estimator (seed-11 order fix).
    linkClock.set({ bpm: 120 })
    receiveClockLikeTheFix()
    sendClock(100, 8)
    await waitFor(() => expect(Math.abs(linkClock.snapshot().bpm - 100)).toBeLessThan(1.5), 1500)
    vi.useRealTimers()
  })

  it('today: the clock ticks are dropped before the estimator, tempo stays put', async () => {
    await openClockPort()
    // After openClockPort's Stop (0xFC) has reset the estimator (seed-11 order fix).
    linkClock.set({ bpm: 100 })
    const delivered = midiFake.emitClock(CLOCK_PORT, 96)
    expect(delivered).toBe(0) // RtMidi default: timing messages ignored
    await ticks(10)
    expect(linkClock.callsTo('setTempo')).toEqual([])
    expect(linkClock.snapshot().bpm).toBe(100)
  })
})

describe('Pro DJ Link follow through the engine', () => {
  let cdj: dgram.Socket
  beforeAll(async () => {
    cdj = dgram.createSocket('udp4')
    await new Promise<void>((resolve) => cdj.bind(0, uniqueLoopbackHost(), () => resolve()))
  })
  afterAll(() => new Promise<void>((resolve) => cdj.close(() => resolve())))
  const send = (buf: Buffer) =>
    new Promise<void>((resolve, reject) =>
      cdj.send(buf, PRO_DJ_LINK_BEAT_PORT, PDL_HOST, (e) => (e ? reject(e) : resolve()))
    )

  it('a playing CDJ drives Link tempo and aligns the bar phase on its beat', async () => {
    linkClock.set({ bpm: 120, beats: 16, isPlaying: true }) // phase 0 = beat 1
    publish({ proDjLinkEnabled: true })
    await waitFor(() => expect(ProDjLink.getLastStatus().listening).toBe(true))
    await ticks(3)
    // Beat 3 of the bar at 128 bpm, while Link sits on beat 1.
    await send(beatPacket({ id: 2, bpm: 128, beatInBar: 3 }))
    await waitFor(() => expect(linkClock.snapshot().bpm).toBeCloseTo(128, 2))
    await waitFor(() => expect(linkClock.callsTo('forceBeat').length + linkClock.callsTo('requestBeat').length).toBeGreaterThan(0))
    expect(linkClock.snapshot().phase).toBeCloseTo(2, 1) // beat 3 -> phase 2 of 4
  })

  it('role follow refuses the CDJ tempo too', async () => {
    linkClock.set({ bpm: 120, beats: 0 })
    publish({ proDjLinkEnabled: true, linkRole: 'follow' })
    await waitFor(() => expect(ProDjLink.getLastStatus().listening).toBe(true))
    await send(beatPacket({ id: 2, bpm: 128, beatInBar: 1 }))
    await waitFor(() => expect(ProDjLink.getFollowChoice().mode).toBe('following'))
    await ticks(10)
    expect(linkClock.callsTo('setTempo')).toEqual([])
    expect(linkClock.snapshot().bpm).toBe(120)
  })
})
