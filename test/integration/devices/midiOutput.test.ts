/**
 * MIDI output lifecycle: src/main/engine/midiOutputConnection.ts (1 s port
 * poll) driven by the engine's control-bus publish tick
 * (src/main/engine/controlBusPublish.ts, called from every 90 Hz realtime
 * tick), over the midi fake.
 */
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import * as MidiOutputConnection from 'main/engine/midiOutputConnection'
import {
  publishControlBusTick,
  resetControlBusPublishState,
} from 'main/engine/controlBusPublish'
import { initRealtimeState, type RealtimeState } from 'renderer/redux/realtimeStore'
import type { CleanReduxState } from 'renderer/redux/store'
import type { MidiOutConnections } from 'shared/connection'
import { buildDemoProject } from 'test/fixtures/buildDemoProject'
import { cleanStateFromProjectSave } from 'test/helpers/projectState'
import {
  assertNoProcessErrors,
  captureProcessErrors,
  type ProcessErrorCapture,
} from 'test/helpers/processErrors'
import { midiFake } from 'test/fakes'
import { Output } from 'test/fakes/midi'

const DAW = 'IAC Bus 1'
const SYNTH = 'Synth'
const TICK_MS = 1000 / 90

let baseState: CleanReduxState
let proc: ProcessErrorCapture | undefined

beforeAll(() => {
  baseState = cleanStateFromProjectSave(buildDemoProject().projectSave)
})

beforeEach(() => {
  proc = captureProcessErrors()
  vi.useFakeTimers()
  resetControlBusPublishState()
})

afterEach((ctx) => {
  MidiOutputConnection.shutdownMidiOut()
  vi.useRealTimers()
  assertNoProcessErrors(proc, ctx)
})

interface Rig {
  state: CleanReduxState
  rt: RealtimeState
  updates: MidiOutConnections[]
  connectable: string[]
  /** Run the engine's publish tick at 90 Hz for `ms`. */
  run(ms: number, each?: (i: number) => void): void
}

function rig(connectable: string[] = [DAW]): Rig {
  const state: CleanReduxState = structuredClone(baseState)
  state.control.device.midiOutActions = {
    master: { action: { type: 'setMaster' }, channel: 0, cc: 7, type: 'cc' },
    blackout: { action: { type: 'toggleBlackout' }, channel: 1, cc: 60, type: 'note' },
  }
  const rt = initRealtimeState()
  const r: Rig = {
    state,
    rt,
    updates: [],
    connectable,
    run(ms, each) {
      const n = Math.round(ms / TICK_MS)
      for (let i = 0; i < n; i++) {
        each?.(i)
        vi.advanceTimersByTime(TICK_MS)
        publishControlBusTick(state, rt)
      }
    },
  }
  MidiOutputConnection.maintain({
    update_ms: 1000,
    onUpdate: (status) => r.updates.push(status),
    getConnectable: () => r.connectable,
  })
  return r
}

const ccs = (port: string, cc = 7) =>
  midiFake.sentTo(port).filter((m) => m[0] === 0xb0 && m[1] === cc).map((m) => m[2])

describe('MIDI output ports', () => {
  it('opens only the selected outputs (first scan at maintain) and reports them', () => {
    midiFake.setOutputPorts([SYNTH, DAW])
    const r = rig([DAW])
    expect(r.updates.at(-1)).toEqual({
      available: [
        { connectionId: SYNTH, name: SYNTH },
        { connectionId: DAW, name: DAW },
      ],
      connected: [DAW],
    })
    expect(midiFake.outputs.filter((o) => o.isPortOpen()).map((o) => o.portName)).toEqual([DAW])
  })

  it('publishes mapped CC and note bindings to the selected port only', () => {
    midiFake.setOutputPorts([SYNTH, DAW])
    const r = rig([DAW])
    r.state.control.master = 0.5
    r.run(100)
    expect(ccs(DAW)).toEqual([64])
    expect(midiFake.sentTo(DAW)).toContainEqual([0x81, 60, 0]) // blackout off -> note off ch2
    expect(midiFake.sentTo(SYNTH)).toEqual([])
    r.state.gui.blackout = true
    r.run(100)
    expect(midiFake.sentTo(DAW)).toContainEqual([0x91, 60, 127])
  })

  it('CC out is change-detected and limited to the bus rate (<= 30 Hz)', () => {
    midiFake.setOutputPorts([DAW])
    const r = rig()
    // Master moves every 90 Hz tick for one second.
    r.run(1000, (i) => {
      r.state.control.master = (i % 128) / 127
    })
    const sent = ccs(DAW).length
    // The gate is `now - last < 1000/30` with `last = now`, so with exact
    // 11.11 ms ticks a publish needs 4 ticks: 22.5 Hz, not the documented ~30
    // (see findings I2: control-bus rate).
    expect(sent).toBeGreaterThanOrEqual(22)
    expect(sent).toBeLessThanOrEqual(31)
    // The last change is still published; after that, holding still sends
    // nothing more (no MIDI heartbeat).
    r.run(100)
    expect(ccs(DAW).at(-1)).toBe(Math.round(r.state.control.master * 127))
    midiFake.sent.length = 0
    r.run(1000)
    expect(ccs(DAW)).toEqual([])
  })

  it('unplug: the poll closes the output and nothing is sent or dropped; replug resumes with a resync', () => {
    midiFake.setOutputPorts([DAW])
    const r = rig()
    r.state.control.master = 1
    r.run(100)
    expect(ccs(DAW)).toEqual([127])

    midiFake.setOutputPorts([]) // unplug
    vi.advanceTimersByTime(1000) // poll closes it
    expect(r.updates.at(-1)!.connected).toEqual([])
    midiFake.sent.length = 0
    r.state.control.master = 0.25
    r.run(500)
    expect(midiFake.sent).toEqual([])
    expect(midiFake.dropped).toEqual([]) // never sent to a closed Output

    midiFake.setOutputPorts([DAW]) // replug
    r.run(1000)
    expect(r.updates.at(-1)!.connected).toEqual([DAW])
    // The current value is re-sent although it did not change after the replug.
    expect(ccs(DAW)).toEqual([32])
  })

  // publishMidiOutMappings only forgets what it sent when *no* output is open,
  // so a device that comes back while another output stays open never gets the
  // current values until they change.
  it.fails('BUG-I2-05: a replugged output is resynced even while another output stays open', () => {
    midiFake.setOutputPorts([SYNTH, DAW])
    const r = rig([SYNTH, DAW])
    r.state.control.master = 1
    r.run(100)
    midiFake.setOutputPorts([SYNTH])
    r.run(1100)
    midiFake.setOutputPorts([SYNTH, DAW])
    r.run(1100)
    expect(r.updates.at(-1)!.connected.sort()).toEqual([DAW, SYNTH].sort())
    expect(ccs(DAW)).toEqual([127, 127])
  })

  // Same unguarded openPort as the input poll (BUG-I2-04). engine.start()
  // calls maintain() while the control state is still null (nothing
  // connectable), so the throw surfaces from the 1 s interval.
  it.fails('BUG-I2-04: openPort throwing for an output (port busy) does not throw from the poll', () => {
    midiFake.setOutputPorts([SYNTH, DAW])
    const r = rig([])
    vi.spyOn(Output.prototype, 'openPort').mockImplementation(() => {
      throw new Error('MidiOutWinMM::openPort: error creating Windows MM MIDI output port.')
    })
    r.connectable = [SYNTH, DAW]
    expect(() => vi.advanceTimersByTime(1000)).not.toThrow()
  })

  it('BUG-I2-04 impact today: a busy output blocks the outputs after it and the status update', () => {
    midiFake.setOutputPorts([SYNTH, DAW])
    const r = rig([])
    const open = Output.prototype.openPort
    vi.spyOn(Output.prototype, 'openPort').mockImplementation(function (this: Output, i) {
      if (midiFake.outputPorts[i] === SYNTH) throw new Error('device busy')
      open.call(this, i)
    })
    const before = r.updates.length
    r.connectable = [SYNTH, DAW]
    expect(() => vi.advanceTimersByTime(1000)).toThrow('device busy')
    expect(r.updates).toHaveLength(before)
    expect(midiFake.outputs.filter((o) => o.portName === DAW)).toEqual([])
  })

  it('a throwing sendMessage on one output does not stop the others', () => {
    midiFake.setOutputPorts([SYNTH, DAW])
    const r = rig([SYNTH, DAW])
    const synth = midiFake.outputs.find((o) => o.portName === SYNTH)!
    vi.spyOn(synth, 'sendMessage').mockImplementation(() => {
      throw new Error('MidiOutWinMM::sendMessage: error sending MIDI message')
    })
    r.state.control.master = 1
    expect(() => r.run(100)).not.toThrow()
    expect(ccs(DAW)).toEqual([127])
  })
})

describe('MIDI clock out', () => {
  function clockRig(bpm: number) {
    midiFake.setOutputPorts([DAW])
    const r = rig()
    r.state.control.device.connectionSettings.midiClockOutEnabled = true
    r.state.control.device.connectionSettings.midiClockBpmEnabled = false
    r.rt.time = { ...r.rt.time, bpm, isPlaying: false }
    return r
  }
  const clock = (port: string) => midiFake.sentTo(port).filter((m) => m[0] === 0xf8).length

  it('sends Start on play, 24 ppqn 0xF8 at the master BPM, and Stop on stop', () => {
    const r = clockRig(120)
    r.run(200)
    expect(clock(DAW)).toBe(0)
    r.rt.time = { ...r.rt.time, isPlaying: true }
    r.run(100)
    expect(midiFake.sentTo(DAW).filter((m) => m[0] === 0xfa)).toHaveLength(1)
    midiFake.sent.length = 0
    r.run(1000)
    // 120 bpm x 24 ppqn = 48 ticks/s
    expect(clock(DAW)).toBeGreaterThanOrEqual(47)
    expect(clock(DAW)).toBeLessThanOrEqual(49)
    r.rt.time = { ...r.rt.time, isPlaying: false }
    r.run(100)
    expect(midiFake.sentTo(DAW).filter((m) => m[0] === 0xfc)).toHaveLength(1)
    midiFake.sent.length = 0
    r.run(500)
    expect(clock(DAW)).toBe(0)
  })

  it('follows a tempo change (174 bpm -> 69.6 ticks/s)', () => {
    const r = clockRig(174)
    r.rt.time = { ...r.rt.time, isPlaying: true }
    r.run(100)
    midiFake.sent.length = 0
    r.run(1000)
    expect(clock(DAW)).toBeGreaterThanOrEqual(68)
    expect(clock(DAW)).toBeLessThanOrEqual(71)
  })

  it('loop guard: no clock out while "Drive BPM from MIDI clock" is on', () => {
    const r = clockRig(120)
    r.state.control.device.connectionSettings.midiClockBpmEnabled = true
    r.rt.time = { ...r.rt.time, isPlaying: true }
    r.run(1000)
    expect(midiFake.sentTo(DAW).filter((m) => m[0] >= 0xf8)).toEqual([])
  })
})
