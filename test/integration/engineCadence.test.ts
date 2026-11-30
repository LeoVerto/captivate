/**
 * I1 scenario 2: cadence and sequence of the real engine's Art-Net output.
 *
 * Real time on purpose (the 44 Hz interval and the 90 Hz self-correcting
 * loop are what is measured), with tolerant bounds: other processes share the
 * machine. One ~6 s capture window covers rate, jitter and a full sequence
 * wrap (255 -> 1 needs > 255 frames).
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { keepFakesAcrossTests } from 'test/fakes'
import {
  blockEventLoop,
  mark,
  sleep,
  startEngineHarness,
  waitForEngineDmx,
  withStaticScenes,
  type EngineHarness,
} from 'test/helpers/engineHarness'
import ipcChannels from 'shared/ipc_channels'

keepFakesAcrossTests()

const ARTNET_HZ = 44

let h: EngineHarness

beforeAll(async () => {
  h = await startEngineHarness()
  h.push(withStaticScenes(h.demoState()))
  await waitForEngineDmx(h)
})

afterAll(async () => {
  expect(await h.dispose()).toEqual([])
})

function quantile(sorted: number[], q: number) {
  return sorted[Math.min(sorted.length - 1, Math.floor(q * sorted.length))]
}

describe('Art-Net cadence', () => {
  it('sends ~44 frames/s per universe with bounded jitter and a sequence that wraps 255 -> 1', async () => {
    const from = mark(h.capture)
    await sleep(6200)
    const frames = h.frames(0).filter((f) => f.index > from)
    const intervals = frames.slice(1).map((f, i) => f.atMs - frames[i].atMs)
    const sorted = [...intervals].sort((a, b) => a - b)
    const spanMs = frames.at(-1)!.atMs - frames[0].atMs
    const rateHz = ((frames.length - 1) / spanMs) * 1000
    const mean = intervals.reduce((a, b) => a + b, 0) / intervals.length
    const stddev = Math.sqrt(intervals.reduce((a, b) => a + (b - mean) ** 2, 0) / intervals.length)
    const stats = {
      frames: frames.length,
      rateHz: +rateHz.toFixed(2),
      meanMs: +mean.toFixed(2),
      stddevMs: +stddev.toFixed(2),
      p50Ms: +quantile(sorted, 0.5).toFixed(2),
      p95Ms: +quantile(sorted, 0.95).toFixed(2),
      p99Ms: +quantile(sorted, 0.99).toFixed(2),
      minMs: +sorted[0].toFixed(2),
      maxMs: +sorted.at(-1)!.toFixed(2),
    }
    console.info('[I1 cadence]', JSON.stringify(stats))

    // Rate: nominal 44 Hz (setInterval(1000/44)); allow scheduler slack.
    expect(rateHz).toBeGreaterThan(ARTNET_HZ * 0.85)
    expect(rateHz).toBeLessThan(ARTNET_HZ * 1.1)
    // Jitter: most frames close to the 22.7 ms period.
    expect(stats.p50Ms).toBeGreaterThan(18)
    expect(stats.p50Ms).toBeLessThan(28)
    // p95 bound is loose for shared CI runners (contended CPU).
    expect(stats.p95Ms).toBeLessThan(60)

    // Sequence: 1..255, +1 per frame, wraps 255 -> 1, never 0.
    const seqs = frames.map((f) => f.sequence)
    expect(seqs).not.toContain(0)
    const breaks = seqs
      .slice(1)
      .map((s, i) => [seqs[i], s])
      .filter(([prev, s]) => s !== (prev >= 255 ? 1 : prev + 1))
    expect(breaks).toEqual([])
    const wraps = seqs.slice(1).filter((s, i) => seqs[i] === 255 && s === 1).length
    expect(wraps).toBeGreaterThanOrEqual(1)
  })

  it('every universe of one tick carries the same sequence number', async () => {
    const multi = withStaticScenes(h.demoState())
    multi.control.device.connectionSettings.universeCount = 4
    const from = mark(h.capture)
    h.push(multi)
    await sleep(300)
    const bySeq = new Map<number, Set<number>>()
    for (const f of h.frames().filter((f) => f.index > from)) {
      if (!bySeq.has(f.sequence)) bySeq.set(f.sequence, new Set())
      bySeq.get(f.sequence)!.add(f.portAddress)
    }
    // Drop the first and last tick (may be cut by the window).
    const ticks = [...bySeq.values()].slice(1, -1)
    expect(ticks.length).toBeGreaterThan(5)
    for (const ports of ticks) expect([...ports].sort()).toEqual([0, 1, 2, 3])
    h.push(withStaticScenes(h.demoState()))
  })
})

describe('event-loop stall', () => {
  it('rebases after a 300 ms busy-wait instead of bursting to catch up', async () => {
    await sleep(200) // settle; drain the socket
    const lastSeq = h.frames(0).at(-1)!.sequence
    const fromIndex = mark(h.capture)
    const ticksBefore = h.renderer.sentOn(ipcChannels.new_time_state).length

    blockEventLoop(300)
    const stallEnd = performance.now()
    await sleep(50)
    const windowEnd = performance.now()

    const after = h.frames(0).filter((f) => f.index > fromIndex)
    // Frames sent after the stall: new sequence numbers that arrived in the window.
    const newTicks = new Set(
      after.filter((f) => f.sequence !== lastSeq && f.atMs >= stallEnd && f.atMs <= windowEnd).map((f) => f.sequence)
    )
    const loopTicks = h.renderer.sentOn(ipcChannels.new_time_state).length - ticksBefore
    // Limits from the window actually measured (sleep(50) may overshoot on a
    // loaded machine): on-schedule ticks in that window, plus 2 for the
    // overdue tick fired right after the stall and rounding.
    const windowMs = windowEnd - stallEnd
    const artNetLimit = Math.ceil(windowMs / (1000 / 44)) + 2
    const loopLimit = Math.ceil(windowMs / (1000 / 90)) + 2
    console.info(
      '[I1 stall]',
      JSON.stringify({ windowMs: +windowMs.toFixed(1), artNetTicks: newTicks.size, artNetLimit, loopTicks, loopLimit })
    )

    // Catching up the 300 ms backlog would add ~13 Art-Net frames and ~27
    // loop ticks on top of these limits.
    expect(newTicks.size).toBeLessThanOrEqual(artNetLimit)
    expect(loopTicks).toBeLessThanOrEqual(loopLimit)

    // And the normal cadence resumes.
    const from2 = mark(h.capture)
    await sleep(500)
    const resumed = h.frames(0).filter((f) => f.index > from2).length
    expect(resumed).toBeGreaterThan(ARTNET_HZ * 0.5 * 0.7)
    expect(resumed).toBeLessThan(ARTNET_HZ * 0.5 * 1.3)
  })

  it('keeps the 90 Hz loop rate (no drift) after the stall', async () => {
    const before = h.renderer.sentOn(ipcChannels.new_time_state).length
    const t0 = performance.now()
    await sleep(1000)
    const ticks = h.renderer.sentOn(ipcChannels.new_time_state).length - before
    const hz = (ticks / (performance.now() - t0)) * 1000
    console.info('[I1 loop]', JSON.stringify({ loopHz: +hz.toFixed(1) }))
    expect(hz).toBeGreaterThan(90 * 0.8)
    expect(hz).toBeLessThan(90 * 1.1)
  })
})
