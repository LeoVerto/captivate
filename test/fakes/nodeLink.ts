/**
 * Fake `node-link` (Ableton Link native addon) with a scriptable clock.
 *
 * Every `new NodeLink()` shares one session (like a real Link session).
 *
 * Two clock modes:
 *   - 'realtime' (default): like real Link, beats advance with
 *     `performance.now()` at the current tempo whether or not `isPlaying` is
 *     set (Link's `beatAtTime` is a pure timeline query; start/stop state
 *     does not freeze it). Under `vi.useFakeTimers()` performance.now() is
 *     faked, so this stays deterministic: `vi.advanceTimersByTime(500)` at
 *     120 bpm = +1 beat.
 *   - 'manual': beats only move when the test says so.
 *
 *   linkClock.setMode('manual')
 *   linkClock.set({ bpm: 128, beats: 16, numPeers: 2 })
 *   linkClock.advanceBeats(0.5)          // phase follows beats % quantum
 *   linkClock.advanceMs(500)             // beats += bpm/60 * 0.5
 *   linkClock.setPhase(3.25)             // explicit phase override (drift tests)
 *
 * Calls the app makes (setTempo/enable/forceBeat/...) mutate the session the
 * way the addon would and are recorded in `linkClock.calls`. Reset before each
 * test by test/setup/node.ts (back to 'realtime', 120 bpm, beat 0, 0 peers,
 * disabled, not playing).
 */

export interface LinkSessionInfo {
  numPeers: number
  bpm: number
  phase: number
  beats: number
  isEnabled: boolean
  isPlaying: boolean
  isStartStopSyncEnabled: boolean
}

export type LinkCall =
  | { method: 'enable'; args: [boolean] }
  | { method: 'requestBeat'; args: [number] }
  | { method: 'forceBeat'; args: [number] }
  | { method: 'setTempo'; args: [number] }
  | { method: 'setIsPlaying'; args: [boolean] }
  | { method: 'enableStartStopSync'; args: [boolean] }

export type LinkClockMode = 'realtime' | 'manual'

interface ClockState {
  mode: LinkClockMode
  numPeers: number
  bpm: number
  /** Beats at `anchorMs`. */
  anchorBeats: number
  anchorMs: number
  phaseOverride: number | null
  quantum: number
  isEnabled: boolean
  isPlaying: boolean
  isStartStopSyncEnabled: boolean
}

function now() {
  return performance.now()
}

function initClockState(): ClockState {
  return {
    mode: 'realtime',
    numPeers: 0,
    bpm: 120,
    anchorBeats: 0,
    anchorMs: now(),
    phaseOverride: null,
    quantum: 4,
    isEnabled: false,
    isPlaying: false,
    isStartStopSyncEnabled: false,
  }
}

let state = initClockState()
const calls: LinkCall[] = []
const instances: NodeLink[] = []

/**
 * Real Link: `sessionState.beatAtTime(now, quantum)` (node_link.h,
 * GetSessionInfoAtTime) maps time to beats on the session timeline, which
 * runs at the tempo regardless of `isPlaying`.
 */
function currentBeats(): number {
  if (state.mode === 'realtime') {
    return state.anchorBeats + ((now() - state.anchorMs) / 60000) * state.bpm
  }
  return state.anchorBeats
}

/** Freeze the running position into the anchor (before changing tempo/mode/play). */
function reanchor(beats = currentBeats()) {
  state.anchorBeats = beats
  state.anchorMs = now()
}

function wrapPhase(beats: number, quantum: number) {
  const p = beats % quantum
  return p < 0 ? p + quantum : p
}

export const linkClock = {
  /** Every call made on any NodeLink instance, in order. */
  calls,
  /** Every NodeLink constructed since the last reset. */
  instances,

  setMode(mode: LinkClockMode) {
    reanchor()
    state.mode = mode
  },
  /** Patch the session. Setting `beats` clears any phase override. */
  set(
    patch: Partial<Omit<LinkSessionInfo, 'phase'>> & { quantum?: number }
  ) {
    reanchor(patch.beats ?? currentBeats())
    if (patch.beats !== undefined) state.phaseOverride = null
    const { beats: _beats, ...rest } = patch
    state = { ...state, ...rest }
  },
  /** Force the reported phase independently of beats (null to clear). */
  setPhase(phase: number | null) {
    state.phaseOverride = phase
  },
  advanceBeats(deltaBeats: number) {
    reanchor(currentBeats() + deltaBeats)
    state.phaseOverride = null
  },
  /** Advance by wall time at the current tempo (independent of mode). */
  advanceMs(ms: number) {
    this.advanceBeats((state.bpm / 60) * (ms / 1000))
  },
  snapshot(): LinkSessionInfo {
    const beats = currentBeats()
    return {
      numPeers: state.numPeers,
      bpm: state.bpm,
      beats,
      phase: state.phaseOverride ?? wrapPhase(beats, state.quantum),
      isEnabled: state.isEnabled,
      isPlaying: state.isPlaying,
      isStartStopSyncEnabled: state.isStartStopSyncEnabled,
    }
  },
  callsTo<M extends LinkCall['method']>(method: M) {
    return calls.filter((c) => c.method === method) as Extract<
      LinkCall,
      { method: M }
    >[]
  },
  reset() {
    state = initClockState()
    calls.length = 0
    instances.length = 0
  },
}

class NodeLink {
  constructor() {
    instances.push(this)
  }

  getSessionInfoCurrent(): LinkSessionInfo {
    return linkClock.snapshot()
  }

  enable(isEnable: boolean): void {
    calls.push({ method: 'enable', args: [isEnable] })
    state.isEnabled = isEnable
  }

  requestBeat(beat: number): void {
    calls.push({ method: 'requestBeat', args: [beat] })
    reanchor(beat)
    state.phaseOverride = null
  }

  forceBeat(beat: number): void {
    calls.push({ method: 'forceBeat', args: [beat] })
    reanchor(beat)
    state.phaseOverride = null
  }

  setTempo(newBpm: number): void {
    calls.push({ method: 'setTempo', args: [newBpm] })
    reanchor()
    state.bpm = newBpm
  }

  setIsPlaying(isPlaying: boolean): void {
    calls.push({ method: 'setIsPlaying', args: [isPlaying] })
    reanchor()
    state.isPlaying = isPlaying
  }

  enableStartStopSync(isEnable: boolean): void {
    calls.push({ method: 'enableStartStopSync', args: [isEnable] })
    state.isStartStopSyncEnabled = isEnable
  }
}

export { NodeLink }
export default NodeLink
