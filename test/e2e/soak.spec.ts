/**
 * E1 / D: soak. Skipped unless CAPTIVATE_SOAK_MINUTES is set:
 *
 *   CAPTIVATE_SOAK_MINUTES=5 xvfb-run -a npx playwright test soak
 *
 * For N minutes it switches light scenes every few seconds (dispatched), moves
 * master and BPM and switches scenes through OSC addresses bound to those
 * controls in the project, and toggles blackout through the button. Every
 * 10 s it forces a GC in main and renderer (`--js-flags=--expose-gc`) and
 * samples heaps, working sets, CPU, CDP DOM counters and the Art-Net cadence
 * (captured on a worker thread). Each wire gap over 100 ms is attributed with
 * main's stall probe (send times, event-loop delay, GC pauses, involuntary
 * context switches, load average; see support/main-preload.cjs) and the
 * renderer's long tasks. Leak verdicts use the least-squares slope after a
 * warm-up. Writes `soak-report.json` to the test's output dir (and attaches it).
 */
import fs from 'node:fs'
import dgram from 'node:dgram'
import path from 'node:path'
import type { CDPSession } from 'playwright'
import { test, expect } from './fixtures'
import { uniqueLoopbackHost } from '../helpers/udpCapture'
import { startArtNetCadenceCapture, type CadenceStall } from './support/artNetWorker'
import { dispatchViaMain, installControlStateTap, lastFullControlState, median, percentile, summarizeCap } from './support/live'
import { blackoutButton } from './support/ui'

const MINUTES = Number(process.env.CAPTIVATE_SOAK_MINUTES || 0)
const STALL_MS = 100
const SAMPLE_EVERY_MS = 10_000
const STEP_MS = 2_500
/** Slopes are fitted from here on (startup allocations and caches settle first). */
const WARMUP_MIN = Math.min(1, MINUTES * 0.2)
/** The renderer working set is only judged after this long (Blink/raster caches grow for a while). */
const WORKING_SET_FROM_MIN = 10

const OSC = {
  master: '/captivate/soak/master',
  bpm: '/captivate/soak/bpm',
  scene: (i: number) => `/captivate/soak/scene${i}`,
}

/** Minimal OSC message: address + one float32 argument. */
function oscMessage(address: string, value: number): Buffer {
  // OSC strings: NUL-terminated, padded to 4 bytes (pad always adds at least one NUL).
  const pad = (b: Buffer) => Buffer.concat([b, Buffer.alloc(4 - (b.length % 4))])
  const addr = pad(Buffer.from(address, 'ascii'))
  const tags = pad(Buffer.from(',f', 'ascii'))
  const arg = Buffer.alloc(4)
  arg.writeFloatBE(value)
  return Buffer.concat([addr, tags, arg])
}

/** Bind the soak's OSC addresses to master, BPM and two scene buttons (as OSC learn would). */
function bindOsc(save: { state: Record<string, any> }): void {
  const device = save.state.device
  device.sliderActions = {
    ...(device.sliderActions ?? {}),
    setMaster: { inputID: OSC.master, action: { type: 'setMaster' }, options: { type: 'cc', min: 0, max: 1, mode: 'absolute' } },
    setBpm: { inputID: OSC.bpm, action: { type: 'setBpm' }, options: { type: 'cc', min: 60, max: 180, mode: 'absolute' } },
  }
  device.buttonActions = { ...(device.buttonActions ?? {}) }
  for (const index of [1, 2]) {
    device.buttonActions[`setActiveSceneIndexlight${index}`] = {
      inputID: OSC.scene(index),
      action: { type: 'setActiveSceneIndex', sceneType: 'light', index },
    }
  }
}

function verboseLogBytes(logsDir: string): number {
  if (!fs.existsSync(logsDir)) return 0
  return fs
    .readdirSync(logsDir)
    .filter((f) => f.startsWith('captivate-verbose.ndjson'))
    .reduce((n, f) => n + fs.statSync(path.join(logsDir, f)).size, 0)
}

/** Least-squares slope of y over x (per unit x), or null with fewer than 3 points. */
function slope(points: Array<[number, number]>): number | null {
  if (points.length < 3) return null
  const n = points.length
  const mx = points.reduce((a, [x]) => a + x, 0) / n
  const my = points.reduce((a, [, y]) => a + y, 0) / n
  const sxx = points.reduce((a, [x]) => a + (x - mx) ** 2, 0)
  const sxy = points.reduce((a, [x, y]) => a + (x - mx) * (y - my), 0)
  return sxx === 0 ? null : sxy / sxx
}

interface ProbeTake {
  fromMs: number
  toMs: number
  eventLoopDelayMs: { mean: number; p99: number; max: number }
  gc: { count: number; totalMs: number; pausesOver5ms: Array<{ atMs: number; durationMs: number; kind: number }> }
  artDmxSends: { count: number; gapsOver100ms: Array<{ atMs: number; gapMs: number }> }
  involuntaryContextSwitches: number
  cpuUserMs: number
  cpuSystemMs: number
  loadavg: number[]
}

interface LongTask {
  atMs: number
  durationMs: number
}

interface Sample {
  tMin: number
  mainHeapUsedMB: number
  mainRssMB: number
  rendererHeapUsedMB: number | null
  /** Working set of all renderer processes (app.getAppMetrics), MB. */
  rendererWorkingSetMB: number
  /** percentCPUUsage by process type since the previous getAppMetrics call. */
  cpuPercent: Record<string, number>
  domNodes: number | null
  jsEventListeners: number | null
  documents: number | null
  cdp: Record<string, number>
  logBytes: number
  frames: number
  maxGapMs: number
  main: Omit<ProbeTake, 'gc' | 'artDmxSends'> & { gcCount: number; gcTotalMs: number; artDmxSends: number }
  longTasks: number
  longTaskMaxMs: number
}

const CDP_METRICS = ['JSHeapUsedSize', 'Nodes', 'JSEventListeners', 'Documents', 'LayoutCount', 'RecalcStyleCount', 'TaskDuration', 'ScriptDuration']

test.describe('D. soak', { tag: '@nightly' }, () => {
  test.skip(!(MINUTES > 0), 'set CAPTIVATE_SOAK_MINUTES to run the soak')
  test.use({
    appSettings: { autosaveEnabled: true },
    // precise-memory-info: otherwise performance.memory is bucketed. expose-gc: gc() in main and renderer.
    launchArgs: ['--enable-precise-memory-info', '--js-flags=--expose-gc'],
    launchEnv: { CAPTIVATE_E2E_STALL_PROBE: '1' },
  })

  test(`soak: ${MINUTES || 'N'} minutes of scene/master/blackout/OSC changes`, async ({
    app,
    mainWindow,
    generateDemoProject,
    loadProject,
    sandbox,
    consoleErrors,
  }) => {
    test.setTimeout(MINUTES * 60_000 + 240_000)
    const oscPort = 20_000 + Math.floor(Math.random() * 20_000)
    const cadence = await startArtNetCadenceCapture({ host: uniqueLoopbackHost(), stallMs: STALL_MS })
    const osc = dgram.createSocket('udp4')
    const sendOsc = (address: string, value: number) => osc.send(oscMessage(address, value), oscPort, '127.0.0.1')
    let cdp: CDPSession | null = null
    try {
      const cap = await generateDemoProject({
        name: 'soak.cap',
        artNetHost: cadence.host,
        mutate: (s: any) => {
          s.state.device.connectionSettings.oscEnabled = true
          s.state.device.connectionSettings.oscPort = oscPort
          bindOsc(s)
        },
      })
      await installControlStateTap(app)
      await loadProject(cap)
      await expect.poll(async () => (await lastFullControlState(app))?.control?.light?.ids?.length ?? 0).toBeGreaterThan(5)
      const loaded = summarizeCap(cap)
      const sceneIds: string[] = (await lastFullControlState(app)).control.light.ids

      // ---- instruments ---------------------------------------------------
      const gcAvailable = {
        main: await app.evaluate(() => typeof (globalThis as any).gc === 'function'),
        renderer: await mainWindow.evaluate(() => typeof (window as any).gc === 'function'),
      }
      await mainWindow.evaluate(() => {
        const w = window as any
        w.__e2eLongTasks = []
        new PerformanceObserver((list) => {
          for (const e of list.getEntries()) {
            if (w.__e2eLongTasks.length < 5000) w.__e2eLongTasks.push({ atMs: performance.timeOrigin + e.startTime, durationMs: e.duration })
          }
        }).observe({ type: 'longtask' })
      })
      cdp = await mainWindow.context().newCDPSession(mainWindow)
      await cdp.send('Performance.enable')
      const cdpSession = cdp
      const forceGc = async () => {
        await app.evaluate(() => (globalThis as any).gc?.())
        if (gcAvailable.renderer) await mainWindow.evaluate(() => (window as any).gc())
        else await cdpSession.send('HeapProfiler.collectGarbage')
      }
      const takeProbe = () => app.evaluate(() => (globalThis as any).__e2eStallProbe?.take() ?? null) as Promise<ProbeTake | null>
      await app.evaluate(({ app: a }) => void a.getAppMetrics()) // baseline for CPU percentages

      // Gaps while the project loads are reported separately (warm-up), not as soak stalls.
      await new Promise((r) => setTimeout(r, 2_000))
      const warmup = await cadence.drain()
      await takeProbe()
      await mainWindow.evaluate(() => void (window as any).__e2eLongTasks.splice(0))
      const started = performance.now()
      const startedAtEpoch = Date.now()
      const endAt = started + MINUTES * 60_000
      const samples: Sample[] = []
      const intervals: number[] = []
      const stalls: CadenceStall[] = []
      const probes: ProbeTake[] = []
      const longTasks: LongTask[] = []
      let totalFrames = 0
      let oscSent = 0
      let sceneSwitches = 0
      let blackoutToggles = 0
      let nextSampleAt = started
      let step = 0

      const sample = async () => {
        const drained = await cadence.drain()
        totalFrames += drained.frames
        intervals.push(...drained.intervals)
        stalls.push(...drained.stalls)
        const probe = await takeProbe()
        if (probe) probes.push(probe)
        const tasks: LongTask[] = await mainWindow.evaluate(() => (window as any).__e2eLongTasks.splice(0))
        longTasks.push(...tasks)
        // CPU before the forced GC, so the GC does not show up as app load.
        const metrics = await app.evaluate(({ app: a }) =>
          a.getAppMetrics().map((m) => ({ type: m.type, cpu: m.cpu.percentCPUUsage, ws: m.memory.workingSetSize }))
        )
        await forceGc()
        const mem = await app.evaluate(() => process.memoryUsage())
        const rendererHeap = await mainWindow
          .evaluate(() => ((performance as any).memory?.usedJSHeapSize ?? null) as number | null)
          .catch(() => null)
        const perf = (await cdpSession.send('Performance.getMetrics')).metrics
        const dom = await cdpSession.send('Memory.getDOMCounters').catch(() => null)
        const cpuPercent: Record<string, number> = {}
        for (const m of metrics) cpuPercent[m.type] = (cpuPercent[m.type] ?? 0) + m.cpu
        samples.push({
          tMin: (performance.now() - started) / 60_000,
          mainHeapUsedMB: mem.heapUsed / 2 ** 20,
          mainRssMB: mem.rss / 2 ** 20,
          rendererHeapUsedMB: rendererHeap === null ? null : rendererHeap / 2 ** 20,
          rendererWorkingSetMB: metrics.filter((m) => m.type === 'Tab').reduce((n, m) => n + m.ws, 0) / 1024,
          cpuPercent,
          domNodes: dom?.nodes ?? null,
          jsEventListeners: dom?.jsEventListeners ?? null,
          documents: dom?.documents ?? null,
          cdp: Object.fromEntries(perf.filter((m) => CDP_METRICS.includes(m.name)).map((m) => [m.name, m.value])),
          logBytes: verboseLogBytes(sandbox.logsDir),
          frames: drained.frames,
          maxGapMs: drained.maxGapMs,
          main: probe
            ? {
                fromMs: probe.fromMs,
                toMs: probe.toMs,
                eventLoopDelayMs: probe.eventLoopDelayMs,
                involuntaryContextSwitches: probe.involuntaryContextSwitches,
                cpuUserMs: probe.cpuUserMs,
                cpuSystemMs: probe.cpuSystemMs,
                loadavg: probe.loadavg,
                gcCount: probe.gc.count,
                gcTotalMs: probe.gc.totalMs,
                artDmxSends: probe.artDmxSends.count,
              }
            : (null as any),
          longTasks: tasks.length,
          longTaskMaxMs: Math.max(0, ...tasks.map((t) => t.durationMs)),
        })
      }

      while (performance.now() < endAt) {
        if (performance.now() >= nextSampleAt) {
          await sample()
          nextSampleAt += SAMPLE_EVERY_MS
        }
        step++
        // Scene switch (as the remote would: a dispatched action).
        await dispatchViaMain(mainWindow, {
          type: 'scenes/setActiveScene',
          payload: { sceneType: 'light', val: sceneIds[step % sceneIds.length] },
        })
        sceneSwitches++
        // Blackout through the real button, on for one step every 4 steps.
        if (step % 4 === 0 || step % 4 === 1) {
          await blackoutButton(mainWindow).click()
          blackoutToggles++
        }
        // OSC, bound to real controls: a master sweep, two BPM moves, one scene button press/release.
        for (let i = 0; i < 16; i++) sendOsc(OSC.master, 0.3 + 0.7 * Math.abs(Math.sin(step + i / 16)))
        sendOsc(OSC.bpm, 0.4 + 0.2 * Math.random())
        sendOsc(OSC.bpm, 0.4 + 0.2 * Math.random())
        sendOsc(OSC.scene(1 + (step % 2)), 1)
        sendOsc(OSC.scene(1 + (step % 2)), 0)
        oscSent += 20
        await new Promise((r) => setTimeout(r, STEP_MS))
      }
      await sample()

      // ---- the OSC bindings really drive the controls --------------------
      sendOsc(OSC.master, 0.25)
      await expect.poll(async () => (await lastFullControlState(app))?.control?.master, { message: 'OSC master reached main' }).toBeCloseTo(0.25, 2)
      sendOsc(OSC.scene(2), 0)
      sendOsc(OSC.scene(2), 1)
      await expect.poll(async () => (await lastFullControlState(app))?.control?.light?.active, { message: 'OSC scene button reached main' }).toBe(sceneIds[2])

      // ---- the project file the autosave kept writing still parses -------
      const capStat = fs.statSync(cap)
      const parsed = summarizeCap(cap) // JSON.parse; throws if the file is torn

      // ---- analysis ------------------------------------------------------
      const overlaps = (a0: number, a1: number, b0: number, b1: number) => Math.max(0, Math.min(a1, b1) - Math.max(a0, b0))
      const allGcPauses = probes.flatMap((p) => p.gc.pausesOver5ms)
      const allSendGaps = probes.flatMap((p) => p.artDmxSends.gapsOver100ms)
      const attributedStalls = stalls.map((s) => {
        const t0 = s.atMs
        const t1 = s.atMs + s.gapMs
        const probe = probes.find((p) => t0 >= p.fromMs && t0 <= p.toMs) ?? null
        const sendGap = allSendGaps.find((g) => overlaps(g.atMs, g.atMs + g.gapMs, t0, t1) > 0) ?? null
        const gcMs = allGcPauses.reduce((n, g) => n + overlaps(g.atMs, g.atMs + g.durationMs, t0, t1), 0)
        const longTaskMs = longTasks.reduce((n, l) => n + overlaps(l.atMs, l.atMs + l.durationMs, t0, t1), 0)
        let cause: string
        if (sendGap === null) cause = 'main sent on time; delivery to the capture was late (OS scheduling / test host)'
        else if (gcMs >= sendGap.gapMs * 0.5) cause = 'main did not send: GC pause'
        else if ((probe?.eventLoopDelayMs.max ?? 0) >= sendGap.gapMs * 0.5) cause = 'main did not send: main event loop blocked'
        else cause = 'main did not send: not scheduled (CPU contention?)'
        return {
          atMin: (t0 - startedAtEpoch) / 60_000,
          gapMs: s.gapMs,
          mainSendGapMs: sendGap?.gapMs ?? null,
          mainGcMsInGap: gcMs,
          rendererLongTaskMsInGap: longTaskMs,
          mainEventLoopDelayMaxMsInSample: probe?.eventLoopDelayMs.max ?? null,
          involuntaryContextSwitchesInSample: probe?.involuntaryContextSwitches ?? null,
          loadavg1: probe?.loadavg[0] ?? null,
          cause,
        }
      })

      const fitted = samples.filter((s) => s.tMin >= WARMUP_MIN)
      type NumKey = 'mainHeapUsedMB' | 'rendererHeapUsedMB' | 'rendererWorkingSetMB' | 'mainRssMB' | 'domNodes' | 'jsEventListeners'
      const fit = (k: NumKey, from = fitted) => {
        const pts = from.filter((s) => s[k] !== null).map((s) => [s.tMin, s[k] as number] as [number, number])
        return { first: pts[0]?.[1] ?? null, last: pts.at(-1)?.[1] ?? null, perMinute: slope(pts) }
      }
      const lateSamples = samples.filter((s) => s.tMin >= WORKING_SET_FROM_MIN)
      const logStart = samples[0]?.logBytes ?? 0
      const logEnd = samples.at(-1)?.logBytes ?? 0
      const unexpected = consoleErrors.unexpectedErrors().map((e) => e.text.split('\n')[0])
      const mean = intervals.reduce((a, b) => a + b, 0) / Math.max(1, intervals.length)
      const report = {
        minutes: MINUTES,
        gcAvailable,
        actions: { sceneSwitches, blackoutToggles, oscSent },
        artNet: {
          capture: 'worker_thread',
          frames: totalFrames,
          meanIntervalMs: mean,
          medianIntervalMs: median(intervals),
          p99IntervalMs: percentile(intervals, 99),
          jitterSdMs: Math.sqrt(intervals.reduce((a, b) => a + (b - mean) ** 2, 0) / Math.max(1, intervals.length)),
          maxGapMs: Math.max(0, ...intervals),
          warmupMaxGapMs: warmup.maxGapMs,
          stallsOver100ms: attributedStalls,
        },
        main: {
          artDmxSendGapsOver100ms: allSendGaps.length,
          gcPausesOver5ms: allGcPauses.length,
          gcMaxPauseMs: Math.max(0, ...allGcPauses.map((g) => g.durationMs)),
          eventLoopDelayMaxMs: Math.max(0, ...probes.map((p) => p.eventLoopDelayMs.max)),
          involuntaryContextSwitches: probes.reduce((n, p) => n + p.involuntaryContextSwitches, 0),
          loadavg1Max: Math.max(0, ...probes.map((p) => p.loadavg[0])),
        },
        renderer: {
          longTasks: longTasks.length,
          longTaskMaxMs: Math.max(0, ...longTasks.map((l) => l.durationMs)),
        },
        slopesAfterWarmup: {
          fromMin: WARMUP_MIN,
          mainHeapMBPerMin: fit('mainHeapUsedMB'),
          mainRssMBPerMin: fit('mainRssMB'),
          rendererHeapMBPerMin: fit('rendererHeapUsedMB'),
          rendererWorkingSetMBPerMin: fit('rendererWorkingSetMB'),
          rendererWorkingSetMBPerMinFrom10Min: fit('rendererWorkingSetMB', lateSamples),
          domNodesPerMin: fit('domNodes'),
          jsEventListenersPerMin: fit('jsEventListeners'),
        },
        telemetryLog: {
          startBytes: logStart,
          endBytes: logEnd,
          bytesPerMinute: (logEnd - logStart) / Math.max(0.1, samples.at(-1)?.tMin ?? MINUTES),
        },
        projectFile: { lightScenes: parsed.lightScenes.length, fixtures: parsed.fixtures, writtenDuringSoak: capStat.mtimeMs > startedAtEpoch },
        consoleErrors: { unexpected: unexpected.length, firstFew: unexpected.slice(0, 5) },
        samples,
      }
      const out = test.info().outputPath('soak-report.json')
      fs.writeFileSync(out, JSON.stringify(report, null, 2))
      await test.info().attach('soak-report.json', { path: out, contentType: 'application/json' })
      const s = report.slopesAfterWarmup
      const f = (x: number | null | undefined, d = 2) => (x === null || x === undefined ? 'n/a' : x.toFixed(d))
      test.info().annotations.push({
        type: 'soak',
        description:
          `frames ${totalFrames}, max gap ${f(report.artNet.maxGapMs, 1)} ms, stalls>100ms ${stalls.length} ` +
          `(${attributedStalls.map((a) => `${a.gapMs.toFixed(0)} ms: ${a.cause}`).join('; ') || 'none'}), ` +
          `slopes MB/min: main heap ${f(s.mainHeapMBPerMin.perMinute)}, renderer heap ${f(s.rendererHeapMBPerMin.perMinute)}, ` +
          `renderer WS ${f(s.rendererWorkingSetMBPerMin.perMinute)}, main RSS ${f(s.mainRssMBPerMin.perMinute)}; ` +
          `DOM nodes/min ${f(s.domNodesPerMin.perMinute, 1)}; GC max ${f(report.main.gcMaxPauseMs, 1)} ms; ` +
          `ELD max ${f(report.main.eventLoopDelayMaxMs, 1)} ms; long tasks ${longTasks.length}; log +${(report.telemetryLog.bytesPerMinute / 1024).toFixed(0)} KiB/min`,
      })

      // ---- verdict ---------------------------------------------------------
      expect(gcAvailable, '--js-flags=--expose-gc reached both processes').toEqual({ main: true, renderer: true })
      expect(report.projectFile, 'project file after the soak').toEqual({
        lightScenes: loaded.lightScenes.length,
        fixtures: loaded.fixtures,
        writtenDuringSoak: true,
      })
      expect(totalFrames, 'Art-Net frames (≈44/s)').toBeGreaterThan(MINUTES * 60 * 40)
      expect(report.artNet.maxGapMs, 'longest Art-Net gap').toBeLessThan(500)
      expect(stalls.length, 'Art-Net gaps over 100 ms').toBeLessThanOrEqual(Math.ceil(totalFrames / 1000))
      // Leak: least-squares slope of the post-GC value after warm-up. Calibration (5 min,
      // docs/testing/findings/E1.md): main 0.41, renderer 0.30 MB/min, post-GC noise ±1 MB;
      // DOM nodes 22/min (transient ±230), listeners 0.4/min.
      expect(s.mainHeapMBPerMin.perMinute ?? 0, 'main heap slope after GC (MB/min)').toBeLessThan(1)
      expect(s.rendererHeapMBPerMin.perMinute ?? 0, 'renderer heap slope after GC (MB/min)').toBeLessThan(1)
      expect(s.domNodesPerMin.perMinute ?? 0, 'DOM node slope (nodes/min)').toBeLessThan(100)
      expect(s.jsEventListenersPerMin.perMinute ?? 0, 'JS event listener slope (listeners/min)').toBeLessThan(10)
      if (MINUTES > WORKING_SET_FROM_MIN + 2) {
        expect(s.rendererWorkingSetMBPerMinFrom10Min.perMinute ?? 0, `renderer working-set slope after ${WORKING_SET_FROM_MIN} min (MB/min)`).toBeLessThan(5)
      }
      // 10 MB × 4 rotated files: more than ~1 MiB/min would cycle the whole history in under an hour.
      expect(report.telemetryLog.bytesPerMinute, 'verbose log growth (bytes/min)').toBeLessThan(1024 * 1024)
      expect(unexpected, 'unexpected renderer console errors').toEqual([])
    } finally {
      osc.close()
      await cdp?.detach().catch(() => undefined)
      await cadence.close()
    }
  })
})
