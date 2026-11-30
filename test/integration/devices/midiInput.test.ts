/**
 * MIDI input lifecycle (src/main/engine/midiConnection.ts) over the midi fake:
 * the 1 s port poll, hot-plug, port errors, message routing, and the
 * end-to-end effect of learned mappings through handleMidi and the real
 * renderer reducers.
 *
 * The pipeline mirrors engine.ts: Input 'message' -> parseMessage ->
 * ThrottleMap(60 Hz per input id) -> handleMessage(state) -> dispatch, with
 * dispatched actions applied to a real UI store, whose clean state is what the
 * next message sees (the renderer -> main state round trip).
 *
 * Fake timers drive the poll and the throttle; when an interval callback
 * throws, `vi.advanceTimersByTime` rethrows it, which is how these tests see
 * an exception that would be uncaught in the Electron main process.
 */
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import type { PayloadAction } from '@reduxjs/toolkit'
import * as MidiConnection from 'main/engine/midiConnection'
import { ThrottleMap } from 'main/engine/midiConnection'
import { handleMessage } from 'main/engine/handleMidi'
import { midiInputID, type MidiMessage } from 'shared/midi'
import type { MidiConnections } from 'shared/connection'
import {
  midiListen,
  midiSetIsEditing,
  midiSetSliderAction,
} from 'renderer/redux/controlSlice'
import { getCleanReduxState, type ReduxStore } from 'renderer/redux/store'
import { initRealtimeState } from 'renderer/redux/realtimeStore'
import type { MidiAction } from 'renderer/redux/deviceState'
import { buildDemoProject } from 'test/fixtures/buildDemoProject'
import { storeFromProjectSave } from 'test/helpers/projectState'
import {
  assertNoProcessErrors,
  captureProcessErrors,
  type ProcessErrorCapture,
} from 'test/helpers/processErrors'
import { midiFake } from 'test/fakes'
import { Input } from 'test/fakes/midi'

const PAD = 'Launchpad Mini'
const FADER = 'nanoKONTROL2'

let proc: ProcessErrorCapture | undefined
let demoSave: ReturnType<typeof buildDemoProject>['projectSave']

beforeAll(() => {
  demoSave = buildDemoProject().projectSave
})

beforeEach(() => {
  proc = captureProcessErrors()
  vi.useFakeTimers()
})

afterEach((ctx) => {
  MidiConnection.shutdownMidi()
  vi.useRealTimers()
  assertNoProcessErrors(proc, ctx)
})

interface Pipeline {
  updates: MidiConnections[]
  messages: MidiMessage[]
  realtime: number[]
  connectable: string[]
}

/** midiConnection.maintain exactly as engine.ts configures it, recording what comes out. */
function maintain(connectable: string[], onMessage?: (m: MidiMessage) => void): Pipeline {
  const p: Pipeline = { updates: [], messages: [], realtime: [], connectable }
  MidiConnection.maintain({
    update_ms: 1000,
    onUpdate: (status) => p.updates.push(status),
    onMessage: (message) => {
      p.messages.push(message)
      onMessage?.(message)
    },
    onMidiSystemRealtime: (status) => p.realtime.push(status),
    getConnectable: () => p.connectable,
  })
  return p
}

describe('MIDI input port poll', () => {
  it('opens connectable ports by name on the next poll and reports available/connected', () => {
    midiFake.setInputPorts([FADER, PAD])
    const p = maintain([PAD])
    expect(midiFake.openInputsOn(PAD)).toHaveLength(0) // first scan is after update_ms
    vi.advanceTimersByTime(1000)
    expect(midiFake.openInputsOn(PAD)).toHaveLength(1)
    expect(midiFake.openInputsOn(FADER)).toHaveLength(0)
    expect(p.updates.at(-1)).toEqual({
      available: [
        { connectionId: FADER, name: FADER },
        { connectionId: PAD, name: PAD },
      ],
      connected: [PAD],
    })
    // Idempotent: later polls do not reopen.
    vi.advanceTimersByTime(3000)
    expect(midiFake.inputs.filter((i) => i.isPortOpen())).toHaveLength(1)
  })

  it('a port plugged in later is opened by the next poll; enabling a port opens it, disabling closes it', () => {
    const p = maintain([PAD])
    vi.advanceTimersByTime(1000)
    expect(p.updates.at(-1)!.connected).toEqual([])
    midiFake.setInputPorts([PAD])
    vi.advanceTimersByTime(1000)
    expect(midiFake.openInputsOn(PAD)).toHaveLength(1)

    p.connectable = []
    vi.advanceTimersByTime(1000)
    expect(midiFake.openInputsOn(PAD)).toHaveLength(0)
    expect(p.updates.at(-1)!.connected).toEqual([])
    p.connectable = [PAD]
    vi.advanceTimersByTime(1000)
    expect(midiFake.openInputsOn(PAD)).toHaveLength(1)
  })

  it('unplug drops the port from the status; replug reopens it and messages flow again', () => {
    midiFake.setInputPorts([PAD])
    const p = maintain([PAD])
    vi.advanceTimersByTime(1000)
    midiFake.emit(PAD, [0x90, 36, 100])
    expect(p.messages).toHaveLength(1)

    midiFake.setInputPorts([]) // unplug
    vi.advanceTimersByTime(1000)
    expect(p.updates.at(-1)).toEqual({ available: [], connected: [] })

    midiFake.setInputPorts([PAD]) // replug
    vi.advanceTimersByTime(1000)
    expect(p.updates.at(-1)!.connected).toEqual([PAD])
    expect(midiFake.emit(PAD, [0x90, 36, 100])).toBe(1)
    expect(p.messages).toHaveLength(2)
  })

  // On unplug midiConnection only `delete inputs[name]`s the Input: the native
  // RtMidiIn is never closed or destroyed and keeps its 'message' listener.
  it.fails('BUG-I2-03: an unplugged input is closed (or destroyed) by the poll, not just forgotten', () => {
    midiFake.setInputPorts([PAD])
    maintain([PAD])
    vi.advanceTimersByTime(1000)
    const [input] = midiFake.openInputsOn(PAD)
    midiFake.setInputPorts([])
    const close = vi.spyOn(input!, 'closePort')
    const destroy = vi.spyOn(input!, 'destroy')
    vi.advanceTimersByTime(1000)
    expect(close.mock.calls.length + destroy.mock.calls.length).toBeGreaterThan(0)
  })

  it.fails('BUG-C2: a port that vanishes in the same poll it is disabled does not throw from the interval', () => {
    midiFake.setInputPorts([PAD, FADER])
    const p = maintain([PAD, FADER])
    vi.advanceTimersByTime(1000)
    // Unplugged, and (same second) no longer connectable, e.g. a project load
    // or the user unticking it.
    midiFake.setInputPorts([FADER])
    p.connectable = [FADER]
    expect(() => vi.advanceTimersByTime(1000)).not.toThrow()
  })

  it('BUG-C2 impact today: the throw skips that status update, the next poll recovers', () => {
    midiFake.setInputPorts([PAD, FADER])
    const p = maintain([PAD, FADER])
    vi.advanceTimersByTime(1000)
    const before = p.updates.length
    midiFake.setInputPorts([FADER])
    p.connectable = [FADER]
    expect(() => vi.advanceTimersByTime(1000)).toThrow(TypeError)
    expect(p.updates).toHaveLength(before) // no status for that poll
    vi.advanceTimersByTime(1000)
    expect(p.updates.at(-1)).toEqual({
      available: [{ connectionId: FADER, name: FADER }],
      connected: [FADER],
    })
  })

  // RtMidi throws from openPort when the OS refuses the port (e.g. WinMM: the
  // device is already open in another application). updateInputs has no
  // try/catch, so the interval throws, and retries (and throws) every second.
  it.fails('BUG-I2-04: openPort throwing (port busy) does not throw from the poll interval', () => {
    midiFake.setInputPorts([PAD])
    maintain([PAD])
    vi.spyOn(Input.prototype, 'openPort').mockImplementation(() => {
      throw new Error('MidiInWinMM::openPort: error creating Windows MM MIDI input port.')
    })
    expect(() => vi.advanceTimersByTime(1000)).not.toThrow()
  })

  it('BUG-I2-04 impact today: other ports in the same poll are not opened while one throws', () => {
    midiFake.setInputPorts([PAD, FADER])
    const p = maintain([PAD, FADER])
    const open = Input.prototype.openPort
    vi.spyOn(Input.prototype, 'openPort').mockImplementation(function (this: Input, index) {
      if (midiFake.inputPorts[index] === PAD) throw new Error('port busy')
      open.call(this, index)
    })
    expect(() => vi.advanceTimersByTime(1000)).toThrow('port busy')
    expect(midiFake.openInputsOn(FADER)).toHaveLength(0) // FADER comes after PAD
    expect(p.updates).toHaveLength(0)
    expect(() => vi.advanceTimersByTime(1000)).toThrow('port busy') // every second
  })
})

describe('MIDI input message routing', () => {
  it('routes Note On/Off and CC to onMessage with channel and number; pitch bend and program change are ignored', () => {
    midiFake.setInputPorts([PAD])
    const p = maintain([PAD])
    vi.advanceTimersByTime(1000)
    midiFake.emit(PAD, [0x90, 60, 127]) // note on ch1
    midiFake.emit(PAD, [0x83, 61, 0]) // note off ch4
    midiFake.emit(PAD, [0xbf, 7, 64]) // CC7 ch16
    midiFake.emit(PAD, [0xe0, 0x00, 0x40]) // pitch bend centre
    midiFake.emit(PAD, [0xc0, 5] as never) // program change (2 bytes)
    midiFake.emit(PAD, [0xd0, 90] as never) // channel aftertouch
    expect(p.messages).toEqual([
      { type: 'On', number: 60, velocity: 127, channel: 0 },
      { type: 'Off', number: 61, channel: 3 },
      { type: 'CC', number: 7, value: 64, channel: 15 },
    ])
    expect(p.messages.map(midiInputID)).toEqual(['0note60', '3note61', '15cc7'])
  })

  it('routes MIDI Start (0xFA) and Stop (0xFC) to the realtime handler, not to mappings', () => {
    midiFake.setInputPorts([PAD])
    const p = maintain([PAD])
    vi.advanceTimersByTime(1000)
    midiFake.emit(PAD, [0xfa])
    midiFake.emit(PAD, [0xfc])
    expect(p.realtime).toEqual([0xfa, 0xfc])
    expect(p.messages).toEqual([])
  })

  // The Input is never given ignoreTypes(..., false, ...), and RtMidi (and the
  // fake) drop timing messages by default, so the clock estimator in engine.ts
  // never sees a tick. Needs a hardware-in-the-loop check as well.
  it.fails('BUG-W6: MIDI clock (0xF8) from an enabled port reaches the realtime handler', () => {
    midiFake.setInputPorts([PAD])
    const p = maintain([PAD])
    vi.advanceTimersByTime(1000)
    midiFake.emitClock(PAD, 24)
    expect(p.realtime.filter((s) => s === 0xf8)).toHaveLength(24)
  })

  it('fuzzed RtMidi-shaped messages never throw out of the input callback', () => {
    midiFake.setInputPorts([PAD])
    let seed = 1234
    const rnd = (n: number) => {
      seed = (seed * 1103515245 + 12345) & 0x7fffffff
      return seed % n
    }
    const store = storeFromProjectSave(demoSave)
    const dispatch = (a: PayloadAction<unknown>) => store.dispatch(a as never)
    const throttle = new ThrottleMap((m: MidiMessage) => {
      handleMessage(m, getCleanReduxState(store.getState()), initRealtimeState(), () => {}, dispatch, () => {})
    }, 1000 / 60)
    maintain([PAD], (m) => throttle.call(midiInputID(m), m))
    vi.advanceTimersByTime(1000)
    // Channel voice messages have 3 bytes (2 for 0xC0/0xD0); system messages 1-3.
    const lengthFor = (status: number) =>
      status < 0xf0 ? ((status & 0xf0) === 0xc0 || (status & 0xf0) === 0xd0 ? 2 : 3) : 1 + rnd(3)
    for (let i = 0; i < 2000; i++) {
      const status = 0x80 + rnd(0x80)
      const msg = [status]
      for (let b = 1; b < lengthFor(status); b++) msg.push(rnd(128))
      expect(() => midiFake.emit(PAD, msg as never)).not.toThrow()
      vi.advanceTimersByTime(rnd(20))
    }
    vi.advanceTimersByTime(100)
  })
})

describe('learned MIDI mappings end to end (midi -> handleMidi -> reducers)', () => {
  interface Rig {
    store: ReduxStore
    send(message: number[], holdMs?: number): void
  }

  function rig(): Rig {
    midiFake.setInputPorts([PAD])
    const store = storeFromProjectSave(demoSave)
    const dispatch = (a: PayloadAction<unknown>) => store.dispatch(a as never)
    // Same period and options as engine.ts `_midiThrottle`.
    const throttle = new ThrottleMap((m: MidiMessage) => {
      handleMessage(
        m,
        getCleanReduxState(store.getState()),
        initRealtimeState(),
        () => {},
        dispatch,
        () => {}
      )
    }, 1000 / 60)
    maintain([PAD], (m) => throttle.call(midiInputID(m), m))
    vi.advanceTimersByTime(1000)
    return {
      store,
      send(message, holdMs = 150) {
        expect(midiFake.emit(PAD, message as never)).toBe(1)
        vi.advanceTimersByTime(holdMs)
      },
    }
  }

  function learn(r: Rig, action: MidiAction, message: number[]) {
    r.store.dispatch(midiSetIsEditing(true))
    r.store.dispatch(midiListen(action))
    r.send(message)
    r.store.dispatch(midiSetIsEditing(false))
  }

  const blackout = (r: Rig) => r.store.getState().gui.blackout
  const master = (r: Rig) => r.store.getState().control.present.master

  it('learn binds a pad to toggleBlackout; Note On toggles, a real Note Off does not', () => {
    const r = rig()
    learn(r, { type: 'toggleBlackout' }, [0x90, 36, 100])
    expect(r.store.getState().control.present.device.buttonActions).toMatchObject({
      toggleBlackout: { inputID: '0note36' },
    })
    expect(blackout(r)).toBe(false)
    r.send([0x90, 36, 100]) // press
    r.send([0x80, 36, 0]) // release as Note Off
    expect(blackout(r)).toBe(true)
    r.send([0x90, 36, 100])
    r.send([0x80, 36, 0])
    expect(blackout(r)).toBe(false)
  })

  // MIDI 1.0: Note On with velocity 0 is a Note Off. Controllers that release
  // pads that way (Launchpad and most running-status senders) toggle twice per
  // press. (docs/midi-mapping.md currently documents this as intended.)
  it.fails('BUG-W6: a pad that releases with Note On velocity 0 toggles blackout once per press', () => {
    const r = rig()
    learn(r, { type: 'toggleBlackout' }, [0x90, 36, 100])
    r.send([0x90, 36, 100]) // press
    r.send([0x90, 36, 0]) // release, running-status style
    expect(blackout(r)).toBe(true)
  })

  it.fails('BUG-W6: a held note slider (value "max") returns to min on Note On velocity 0', () => {
    const r = rig()
    learn(r, { type: 'setMaster' }, [0x90, 40, 100])
    r.store.dispatch(
      midiSetSliderAction({
        inputID: '0note40',
        action: { type: 'setMaster' },
        options: { type: 'note', min: 0, max: 1, value: 'max', mode: 'hold' },
      })
    )
    r.send([0x90, 40, 100])
    expect(master(r)).toBe(1)
    r.send([0x90, 40, 0])
    expect(master(r)).toBe(0)
  })

  it('a held note slider returns to min on a real Note Off', () => {
    const r = rig()
    learn(r, { type: 'setMaster' }, [0x90, 40, 100])
    r.store.dispatch(
      midiSetSliderAction({
        inputID: '0note40',
        action: { type: 'setMaster' },
        options: { type: 'note', min: 0, max: 1, value: 'max', mode: 'hold' },
      })
    )
    r.send([0x90, 40, 100])
    expect(master(r)).toBe(1)
    r.send([0x80, 40, 0])
    expect(master(r)).toBe(0)
  })

  it('a learned CC fader drives master absolutely (0..127 -> 0..1)', () => {
    const r = rig()
    learn(r, { type: 'setMaster' }, [0xb0, 7, 10])
    r.send([0xb0, 7, 127])
    expect(master(r)).toBe(1)
    r.send([0xb0, 7, 0])
    expect(master(r)).toBe(0)
    r.send([0xb0, 7, 64], 20)
    expect(master(r)).toBeCloseTo(64 / 127, 5)
  })

  it('a fast fader sweep is throttled to ~60 Hz but always lands on the final value', () => {
    const r = rig()
    learn(r, { type: 'setMaster' }, [0xb0, 7, 10])
    const seen: number[] = []
    const unsubscribe = r.store.subscribe(() => seen.push(master(r)))
    for (let v = 0; v <= 127; v++) {
      midiFake.emit(PAD, [0xb0, 7, v])
      vi.advanceTimersByTime(1) // 128 CCs in ~128 ms
    }
    vi.advanceTimersByTime(100)
    unsubscribe()
    expect(master(r)).toBe(1)
    const distinct = new Set(seen).size
    expect(distinct).toBeGreaterThan(3)
    expect(distinct).toBeLessThanOrEqual(10) // ~128 ms / 16.7 ms + leading/trailing
  })
})
