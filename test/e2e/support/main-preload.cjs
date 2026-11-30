/**
 * E2E main-process preload, loaded with `electron -r <this file>` by
 * test/e2e/fixtures.ts before the app's main.js. Test-only; never shipped.
 *
 * 1. MIDI fallback (see BUG-E0-01). `src/main/engine/midiConnection.ts` and
 *    `midiOutputConnection.ts` call `new Input()` / `new Output()` at import
 *    time. RtMidi's ALSA backend throws "Failed to initialise RtMidi" when the
 *    ALSA sequencer (/dev/snd/seq) is missing, which is the case on CI runners
 *    and in containers, and the main process dies before any window opens.
 *    Here, if the real constructor throws, we hand back a stub with no ports.
 *    Where a sequencer exists, the real RtMidi object is used unchanged.
 *    Set CAPTIVATE_E2E_NO_MIDI_FALLBACK=1 to disable (used by the BUG-E0-01
 *    test to reproduce the crash).
 *
 * 2. Main-process log tee. When CAPTIVATE_E2E_MAIN_LOG is set, everything the
 *    main process writes to stdout/stderr from JS is also appended to that
 *    file, from the very first line (Playwright's own stream listener would
 *    otherwise swallow output written before launch() resolves).
 *
 * 3. Stall probe (soak only). When CAPTIVATE_E2E_STALL_PROBE=1, records what
 *    the main process was doing when output stalled: event-loop delay
 *    (`monitorEventLoopDelay`), GC pauses (a `gc` PerformanceObserver), the
 *    send time of every ArtDmx packet (a `dgram` Socket#send wrapper, so a
 *    wire gap can be split into "main did not send" and "sent but delivered
 *    late"), involuntary context switches and the load average. Read it with
 *    `globalThis.__e2eStallProbe.take()` from `app.evaluate`. Timestamps are
 *    epoch ms (`performance.timeOrigin + performance.now()`).
 *
 * 4. Startup fault injection. CAPTIVATE_E2E_FAULT=menu-build makes the first
 *    `Menu.buildFromTemplate` call made by the app bundle throw (Electron's
 *    own default-menu call on 'ready' is let through). `createWindow()` in
 *    main.ts builds the application menu after the window and the engine
 *    exist but before it registers its own IPC handlers, so this exercises a
 *    failure part-way through window creation (BUG-U7-04). Unset: nothing is
 *    patched.
 */
'use strict'

const fs = require('node:fs')
const Module = require('node:module')
const { EventEmitter } = require('node:events')

const mainLogPath = String(process.env.CAPTIVATE_E2E_MAIN_LOG || '').trim()
if (mainLogPath) {
  for (const [name, stream] of [
    ['stdout', process.stdout],
    ['stderr', process.stderr],
  ]) {
    const originalWrite = stream.write.bind(stream)
    stream.write = function teeWrite(chunk, ...rest) {
      try {
        const text = typeof chunk === 'string' ? chunk : Buffer.from(chunk).toString('utf8')
        const prefix = name === 'stderr' ? '[stderr] ' : '[stdout] '
        fs.appendFileSync(
          mainLogPath,
          text
            .split('\n')
            .map((line, i, all) => (i === all.length - 1 && line === '' ? '' : prefix + line))
            .join('\n')
        )
      } catch {
        // never let logging break the app
      }
      return originalWrite(chunk, ...rest)
    }
  }
}

const disabled = String(process.env.CAPTIVATE_E2E_NO_MIDI_FALLBACK || '') === '1'

class StubMidiPort extends EventEmitter {
  getPortCount() {
    return 0
  }
  getPortName() {
    return ''
  }
  openPort(index) {
    throw new Error(`[e2e midi stub] no MIDI port ${index}`)
  }
  openVirtualPort() {}
  closePort() {}
  isPortOpen() {
    return false
  }
  ignoreTypes() {}
  sendMessage() {}
  send() {}
  destroy() {}
}

function wrapMidiClass(Real, kind) {
  function Wrapped(...args) {
    try {
      return new Real(...args)
    } catch (err) {
      if (!wrapMidiClass.warned) {
        wrapMidiClass.warned = true
        console.warn(
          `[e2e] midi.${kind} unavailable (${err && err.message}); using a portless stub`
        )
      }
      return new StubMidiPort()
    }
  }
  Wrapped.prototype = Real.prototype
  return Wrapped
}

if (!disabled) {
  const originalLoad = Module._load
  let wrapped = null
  Module._load = function patchedLoad(request, parent, isMain) {
    const exports = originalLoad.call(this, request, parent, isMain)
    if (request !== 'midi') return exports
    if (wrapped === null) {
      wrapped = {
        ...exports,
        Input: wrapMidiClass(exports.Input, 'Input'),
        Output: wrapMidiClass(exports.Output, 'Output'),
      }
      if (exports.input) wrapped.input = wrapped.Input
      if (exports.output) wrapped.output = wrapped.Output
    }
    return wrapped
  }
}

if (String(process.env.CAPTIVATE_E2E_STALL_PROBE || '') === '1') {
  const dgram = require('node:dgram')
  const os = require('node:os')
  const { monitorEventLoopDelay, PerformanceObserver, performance } = require('node:perf_hooks')

  const SEND_GAP_MS = 100
  const MAX_EVENTS = 5000
  const now = () => performance.timeOrigin + performance.now()
  const push = (list, item) => {
    if (list.length < MAX_EVENTS) list.push(item)
  }

  const eld = monitorEventLoopDelay({ resolution: 10 })
  eld.enable()

  let gcs = []
  let gcTotalMs = 0
  let gcCount = 0
  try {
    new PerformanceObserver((list) => {
      for (const e of list.getEntries()) {
        gcCount++
        gcTotalMs += e.duration
        // Only pauses long enough to matter at a ~22 ms frame cadence.
        if (e.duration >= 5) {
          push(gcs, {
            atMs: performance.timeOrigin + e.startTime,
            durationMs: e.duration,
            kind: (e.detail && e.detail.kind) ?? e.kind,
          })
        }
      }
    }).observe({ entryTypes: ['gc'] })
  } catch {
    // gc entries unavailable: report none
  }

  // ArtDmx = "Art-Net\0" + OpCode 0x5000 (little endian).
  const isArtDmx = (msg) =>
    Buffer.isBuffer(msg) &&
    msg.length > 10 &&
    msg.toString('latin1', 0, 8) === 'Art-Net\u0000' &&
    msg[8] === 0x00 &&
    msg[9] === 0x50
  let sendCount = 0
  let lastSendAt = null
  let sendGaps = []
  const originalSend = dgram.Socket.prototype.send
  dgram.Socket.prototype.send = function probedSend(msg, ...rest) {
    try {
      if (isArtDmx(msg)) {
        const t = now()
        sendCount++
        if (lastSendAt !== null && t - lastSendAt > SEND_GAP_MS) {
          push(sendGaps, { atMs: lastSendAt, gapMs: t - lastSendAt })
        }
        lastSendAt = t
      }
    } catch {
      // never let the probe break output
    }
    return originalSend.call(this, msg, ...rest)
  }

  let lastUsage = process.resourceUsage()
  let lastTakeAt = now()
  globalThis.__e2eStallProbe = {
    /** Everything since the previous take(), then reset. */
    take() {
      const usage = process.resourceUsage()
      const t = now()
      const out = {
        fromMs: lastTakeAt,
        toMs: t,
        // The histogram measures the 10 ms sampling timer itself; report the delay beyond it.
        eventLoopDelayMs: {
          mean: Math.max(0, eld.mean / 1e6 - 10),
          p99: Math.max(0, eld.percentile(99) / 1e6 - 10),
          max: Math.max(0, eld.max / 1e6 - 10),
        },
        gc: { count: gcCount, totalMs: gcTotalMs, pausesOver5ms: gcs },
        artDmxSends: { count: sendCount, gapsOver100ms: sendGaps },
        involuntaryContextSwitches:
          usage.involuntaryContextSwitches - lastUsage.involuntaryContextSwitches,
        cpuUserMs: (usage.userCPUTime - lastUsage.userCPUTime) / 1000,
        cpuSystemMs: (usage.systemCPUTime - lastUsage.systemCPUTime) / 1000,
        loadavg: os.loadavg(),
      }
      eld.reset()
      gcs = []
      gcCount = 0
      gcTotalMs = 0
      sendCount = 0
      sendGaps = []
      lastUsage = usage
      lastTakeAt = t
      return out
    },
  }
}

if (String(process.env.CAPTIVATE_E2E_FAULT || '') === 'menu-build') {
  const { Menu } = require('electron')
  const originalBuild = Menu.buildFromTemplate
  let thrown = false
  Menu.buildFromTemplate = function faultyBuildFromTemplate(...args) {
    // Only the app's own call (dist/main/main.js), not Electron's default menu on 'ready'.
    const fromApp = /[\\/]dist[\\/]main[\\/]main\.js/.test(String(new Error().stack))
    if (!thrown && fromApp) {
      thrown = true
      throw new Error('[e2e fault] Menu.buildFromTemplate failed (CAPTIVATE_E2E_FAULT=menu-build)')
    }
    return originalBuild.apply(this, args)
  }
}
