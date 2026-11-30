/**
 * I1 scenario 5: clock robustness of the real engine against the node-link
 * fake (one shared Link session; the engine created it at import and set it
 * playing).
 *
 * The engine samples Link every 90 Hz tick and falls back to a local clock
 * when Link stops advancing (stall >= 250 ms) or advances too slowly
 * (underflow). What reaches the renderer (`new_time_state`) must stay
 * continuous, keep tempo, re-lock to Link, and not flood the log.
 */
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { keepFakesAcrossTests, linkClock } from 'test/fakes'
import {
  sleep,
  spyDiagnostics,
  startEngineHarness,
  waitForEngineDmx,
  withStaticScenes,
  type EngineHarness,
} from 'test/helpers/engineHarness'
import ipcChannels from 'shared/ipc_channels'
import type { RealtimeState } from 'renderer/redux/realtimeStore'

keepFakesAcrossTests()

let h: EngineHarness

beforeAll(async () => {
  h = await startEngineHarness()
  h.push(withStaticScenes(h.demoState()))
  await waitForEngineDmx(h)
})

afterAll(async () => {
  expect(await h.dispose()).toEqual([])
})

afterEach(async () => {
  // Leave Link running at 120 bpm and the engine re-locked onto it.
  linkClock.setMode('realtime')
  if (linkClock.snapshot().bpm !== 120) h.userCommand({ type: 'SetBPM', bpm: 120 })
  const rt = h.latestRealtime()!
  const ahead = rt.time.beats - linkClock.snapshot().beats
  if (ahead > 0) linkClock.advanceBeats(ahead + 0.02)
  await sleep(100)
})

/** Realtime states the engine sends from now on (call `.take()` later). */
function recordTime() {
  const start = h.renderer.sent.length
  return {
    take: (): { atIndex: number; time: RealtimeState['time'] }[] =>
      h.renderer.sent
        .slice(start)
        .filter((m) => m.channel === ipcChannels.new_time_state)
        .map((m, i) => ({ atIndex: i, time: (m.args[0] as RealtimeState).time })),
  }
}

/**
 * Engine beats minus Link beats, both sampled at the moment the engine sends
 * its next new_time_state (so test-side lateness does not count as drift).
 */
async function engineMinusLinkAtNextTick(): Promise<number> {
  const send = h.renderer.send
  const original = send.getMockImplementation()!
  try {
    return await new Promise<number>((resolve) => {
      send.mockImplementation((channel: string, ...args: unknown[]) => {
        if (channel === ipcChannels.new_time_state) {
          resolve((args[0] as RealtimeState).time.beats - linkClock.snapshot().beats)
        }
        return original(channel, ...args)
      })
    })
  } finally {
    send.mockImplementation(original)
  }
}

const NODELINK_DIAG = /nodelink-(clock-stalled|beat-underflow|clock-recovered|clock-fallback-disabled)/

function backwardSteps(times: { time: RealtimeState['time'] }[]) {
  const out: { from: number; to: number }[] = []
  for (let i = 1; i < times.length; i++) {
    if (times[i].time.beats < times[i - 1].time.beats - 1e-9) {
      out.push({ from: times[i - 1].time.beats, to: times[i].time.beats })
    }
  }
  return out
}

/** Beats per second over the recorded window, measured against wall time. */
async function measureBeatRate(ms: number) {
  const rec = recordTime()
  const t0 = performance.now()
  await sleep(ms)
  const times = rec.take()
  const span = times.at(-1)!.time.beats - times[0].time.beats
  return { times, beatsPerSecond: span / ((performance.now() - t0) / 1000) }
}

describe('tempo', () => {
  it('SetBPM reaches Link and the realtime state sent to the renderer', async () => {
    h.userCommand({ type: 'SetBPM', bpm: 140 })
    expect(linkClock.callsTo('setTempo').at(-1)?.args).toEqual([140])
    const rec = recordTime()
    await sleep(60)
    expect(rec.take().at(-1)!.time.bpm).toBe(140)
    const { beatsPerSecond } = await measureBeatRate(500)
    expect(beatsPerSecond).toBeGreaterThan((140 / 60) * 0.85)
    expect(beatsPerSecond).toBeLessThan((140 / 60) * 1.15)
  })

  it('a tempo change made by a Link peer reaches send_time_state', async () => {
    linkClock.set({ bpm: 100 })
    const rec = recordTime()
    await sleep(60)
    expect(rec.take().at(-1)!.time.bpm).toBe(100)
  })
})

describe('Link stall and underflow', () => {
  it('a stall > 250 ms switches to the local clock: beats keep moving at tempo and a diagnostic is reported', async () => {
    const diag = spyDiagnostics()
    try {
      linkClock.setMode('manual')
      const frozenAt = linkClock.snapshot().beats
      const { times, beatsPerSecond } = await measureBeatRate(600)
      console.info('[I1 clock stall]', JSON.stringify({ beatsPerSecond: +beatsPerSecond.toFixed(3), diags: diag.lines.map((l) => l.text) }))
      expect(linkClock.snapshot().beats).toBe(frozenAt) // Link really stalled
      expect(backwardSteps(times)).toEqual([])
      expect(beatsPerSecond).toBeGreaterThan(2 * 0.85) // 120 bpm
      expect(beatsPerSecond).toBeLessThan(2 * 1.15)
      expect(diag.count(/nodelink-(clock-stalled|beat-underflow)/)).toBeGreaterThanOrEqual(1)
      expect(diag.count(NODELINK_DIAG)).toBeLessThanOrEqual(3)
    } finally {
      diag.restore()
    }
  })

  it('when Link resumes at its true timeline position, beats continue without a backward jump and re-lock', async () => {
    const diag = spyDiagnostics()
    try {
      linkClock.setMode('manual')
      const t0 = performance.now()
      await sleep(400)
      const rec = recordTime()
      // Real Link's timeline kept running; the stalled addon catches up.
      linkClock.advanceMs(performance.now() - t0 + 15)
      linkClock.setMode('realtime')
      await sleep(500)
      const times = rec.take()
      expect(backwardSteps(times)).toEqual([])
      expect(Math.abs(await engineMinusLinkAtNextTick())).toBeLessThan(0.05)
      expect(diag.count(NODELINK_DIAG)).toBeLessThanOrEqual(4)
    } finally {
      diag.restore()
    }
  })

  it('underflow (Link advancing at 10% of tempo): the engine keeps full tempo', async () => {
    const diag = spyDiagnostics()
    linkClock.setMode('manual')
    const slow = setInterval(() => linkClock.advanceMs(1), 10) // 10 ms wall -> 1 ms of beats
    try {
      const { times, beatsPerSecond } = await measureBeatRate(600)
      expect(backwardSteps(times)).toEqual([])
      expect(beatsPerSecond).toBeGreaterThan(2 * 0.85)
      expect(beatsPerSecond).toBeLessThan(2 * 1.15)
      expect(diag.count(/nodelink-beat-underflow/)).toBeGreaterThanOrEqual(1)
    } finally {
      clearInterval(slow)
      diag.restore()
    }
  })

  it.fails('BUG-I1-03: underflow does not flood the log (fallback flips on/off every tick)', async () => {
    const diag = spyDiagnostics()
    linkClock.setMode('manual')
    const slow = setInterval(() => linkClock.advanceMs(1), 10)
    try {
      await sleep(1000)
      const perSecond = diag.count(NODELINK_DIAG)
      console.info('[I1 clock underflow]', JSON.stringify({ nodelinkDiagsPerSecond: perSecond }))
      expect(perSecond).toBeLessThanOrEqual(4)
    } finally {
      clearInterval(slow)
      diag.restore()
    }
  })

  it.fails('BUG-I1-03: after Link jumps back one beat the engine re-locks to Link within 1 s', async () => {
    const diag = spyDiagnostics()
    try {
      await sleep(100)
      linkClock.advanceBeats(-1) // e.g. a peer re-aligned the timeline
      await sleep(1000)
      const offset = await engineMinusLinkAtNextTick()
      console.info('[I1 clock jump-back]', JSON.stringify({ engineAheadOfLinkBeats: +offset.toFixed(3), nodelinkDiagsPerSecond: diag.count(NODELINK_DIAG) }))
      // Today the engine stays ~1 beat ahead forever (phase never re-aligns with peers).
      expect(Math.abs(offset)).toBeLessThan(0.05)
    } finally {
      diag.restore()
    }
  })

  it.fails('BUG-I1-03: after Link jumps back one beat the log is not flooded', async () => {
    const diag = spyDiagnostics()
    try {
      await sleep(100)
      linkClock.advanceBeats(-1)
      await sleep(1000)
      // Today: nodelink-clock-recovered + nodelink-beat-underflow on every tick (~180/s).
      expect(diag.count(NODELINK_DIAG)).toBeLessThanOrEqual(4)
    } finally {
      diag.restore()
    }
  })

  it('beats stay continuous (no backward step) across a Link jump back', async () => {
    const rec = recordTime()
    await sleep(100)
    linkClock.advanceBeats(-1)
    await sleep(300)
    expect(backwardSteps(rec.take())).toEqual([])
  })
})

describe('tap tempo (the realistic BUG-I1-03 trigger)', () => {
  /**
   * Tap once with the bar phase well away from 0, so the tap's phase reset
   * moves Link backwards by more than a beat. First tap of a session:
   * `forceBeat(beats - phase)` (TapTempoEngine `force: isFirstBeat`; the real
   * addon uses forceBeatAtTime). A later tap within 3 s continues the session
   * with `requestBeat(bar + n)`, which also lands behind the engine for phase
   * in [1.5, 3.5].
   */
  async function tapOnce() {
    await vi.waitFor(
      () => {
        const phase = linkClock.snapshot().phase
        if (phase < 1.5 || phase > 3.5) throw new Error(`phase ${phase} too close to the bar line`)
      },
      { timeout: 4000, interval: 5 }
    )
    const calls = linkClock.calls.length
    const linkBefore = linkClock.snapshot().beats
    h.userCommand({ type: 'TapTempo' })
    const beatCall = linkClock.calls
      .slice(calls)
      .find((c) => c.method === 'forceBeat' || c.method === 'requestBeat')
    return { beatCall, linkBefore }
  }

  it('a tap moves the Link timeline back towards the bar line (precondition for the bug below)', async () => {
    const { beatCall, linkBefore } = await tapOnce()
    expect(beatCall).toBeDefined()
    expect(linkBefore - (beatCall!.args[0] as number)).toBeGreaterThan(0.5)
  })

  it.fails('BUG-I1-03: after a single TapTempo the engine re-locks to Link and does not flood the log', async () => {
    const diag = spyDiagnostics()
    try {
      await tapOnce()
      await sleep(1000)
      const offset = await engineMinusLinkAtNextTick()
      const perSecond = diag.count(NODELINK_DIAG)
      console.info('[I1 clock tap]', JSON.stringify({ engineAheadOfLinkBeats: +offset.toFixed(3), nodelinkDiagsPerSecond: perSecond }))
      // Today: 0.5-3.5 beats ahead forever and ~180 nodelink diagnostics/s
      // (each costs 3 async fs ops in unifiedVerboseLog). Only stop/play re-locks.
      expect(Math.abs(offset)).toBeLessThan(0.05)
      expect(perSecond).toBeLessThanOrEqual(4)
    } finally {
      diag.restore()
    }
  })
})
