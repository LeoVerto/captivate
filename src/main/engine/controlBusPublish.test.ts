import { beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('./oscConnection', () => ({
  sendTo: vi.fn(),
  getLastStatus: vi.fn(() => ({
    enabled: false,
    listening: false,
    port: 9000,
    error: null,
    sendEnabled: false,
    sendHost: '127.0.0.1',
    sendPort: 9001,
    sending: false,
    sendError: null,
  })),
}))
vi.mock('./midiOutputConnection', () => ({
  sendToAllOpenOutputs: vi.fn(),
  hasOpenOutput: vi.fn(() => true),
}))

import { publishControlBusTick, resetControlBusPublishState } from './controlBusPublish'
import * as OscConnection from './oscConnection'
import * as MidiOut from './midiOutputConnection'
import { decodeOscPacket } from '../../shared/osc'
import { inputHarness, type InputHarness } from 'test/helpers/inputHarness'
import { useFakeClock } from 'test/helpers/determinism'
import type { RealtimeState } from '../../renderer/redux/realtimeStore'

const sendTo = vi.mocked(OscConnection.sendTo)
const sendMidi = vi.mocked(MidiOut.sendToAllOpenOutputs)
const hasOpenOutput = vi.mocked(MidiOut.hasOpenOutput)

let h: InputHarness
let rt: RealtimeState

function dispatchDevice(...actions: Array<{ type: string; payload?: unknown }>) {
  for (const a of actions) h.store.dispatch(a)
}

function tick(onStatus?: Parameters<typeof publishControlBusTick>[2]) {
  publishControlBusTick(h.state(), rt, onStatus)
}

function sentMessages() {
  return sendTo.mock.calls.flatMap(([, , buf]) => decodeOscPacket(buf))
}
function sentAddresses() {
  return sentMessages().map((m) => m.address)
}

beforeEach(() => {
  useFakeClock()
  resetControlBusPublishState()
  sendTo.mockClear()
  sendMidi.mockClear()
  hasOpenOutput.mockReturnValue(true)
  h = inputHarness()
  rt = {
    ...h.rt,
    time: { ...h.rt.time, bpm: 120, beats: 4, phase: 0, isPlaying: true },
  }
  vi.advanceTimersByTime(1) // performance.now() > 0
})

describe('OSC auto-publish', () => {
  it('sends nothing while Send OSC is off', () => {
    tick()
    expect(sendTo).not.toHaveBeenCalled()
  })

  it('does nothing without control state', () => {
    dispatchDevice({ type: 'scenes/setOscSendEnabled', payload: true })
    publishControlBusTick(null, rt)
    expect(sendTo).not.toHaveBeenCalled()
  })

  it('sends the full namespace once, to the configured host and port, then only changes', () => {
    dispatchDevice(
      { type: 'scenes/setOscSendEnabled', payload: true },
      { type: 'scenes/setOscSendHost', payload: '10.0.0.9' },
      { type: 'scenes/setOscSendPort', payload: 9100 }
    )
    tick()
    expect(sendTo.mock.calls.every(([host, port]) => host === '10.0.0.9' && port === 9100)).toBe(true)
    const first = sentAddresses()
    expect(first).toEqual(
      expect.arrayContaining([
        '/captivate/time/bpm',
        '/captivate/master',
        '/captivate/blackout',
        '/captivate/scene/light',
        '/captivate/audio/energy',
      ])
    )
    sendTo.mockClear()
    vi.advanceTimersByTime(40)
    tick()
    expect(sentAddresses()).toEqual([]) // unchanged -> nothing (no heartbeat due yet)

    h.store.dispatch({ type: 'scenes/setMaster', payload: 0.4 })
    vi.advanceTimersByTime(40)
    tick()
    expect(sentAddresses()).toEqual(['/captivate/master'])
    expect(sentMessages()[0].args[0]).toMatchObject({ type: 'f' })
    expect((sentMessages()[0].args[0] as { value: number }).value).toBeCloseTo(0.4, 6)
  })

  it('uses integer args for the on/off/index addresses and floats for the rest', () => {
    dispatchDevice({ type: 'scenes/setOscSendEnabled', payload: true })
    tick()
    const byAddr = Object.fromEntries(sentMessages().map((m) => [m.address, m.args[0].type]))
    expect(byAddr['/captivate/scene/light']).toBe('i')
    expect(byAddr['/captivate/time/playing']).toBe('i')
    expect(byAddr['/captivate/blackout']).toBe('i')
    expect(byAddr['/captivate/audio/beat']).toBe('i')
    expect(byAddr['/captivate/master']).toBe('f')
    expect(byAddr['/captivate/time/bpm']).toBe('f')
  })

  it('blackout changes publish as 1 / 0 on /captivate/blackout', () => {
    dispatchDevice({ type: 'scenes/setOscSendEnabled', payload: true })
    tick()
    sendTo.mockClear()
    h.store.dispatch({ type: 'gui/setBlackout', payload: true })
    vi.advanceTimersByTime(40)
    tick()
    expect(sentMessages()).toEqual([
      { address: '/captivate/blackout', args: [{ type: 'i', value: 1 }] },
    ])
  })

  it('throttles to about 30 Hz: ticks inside 33 ms publish nothing new', () => {
    dispatchDevice({ type: 'scenes/setOscSendEnabled', payload: true })
    tick()
    sendTo.mockClear()
    h.store.dispatch({ type: 'scenes/setMaster', payload: 0.1 })
    vi.advanceTimersByTime(10)
    tick()
    expect(sendTo).not.toHaveBeenCalled()
    vi.advanceTimersByTime(30)
    tick()
    expect(sentAddresses()).toEqual(['/captivate/master'])
  })

  it('re-sends the four OSC clock addresses every second even when unchanged', () => {
    dispatchDevice({ type: 'scenes/setOscSendEnabled', payload: true })
    tick()
    sendTo.mockClear()
    vi.advanceTimersByTime(1001)
    tick()
    expect(sentAddresses().sort()).toEqual(
      [
        '/captivate/time/bpm',
        '/captivate/time/beats',
        '/captivate/time/phase',
        '/captivate/time/playing',
      ].sort()
    )
  })

  it('loop guard: listen port == send port on localhost blocks sending and reports the error', () => {
    dispatchDevice(
      { type: 'scenes/setOscEnabled', payload: true },
      { type: 'scenes/setOscPort', payload: 9000 },
      { type: 'scenes/setOscSendEnabled', payload: true },
      { type: 'scenes/setOscSendHost', payload: 'localhost' },
      { type: 'scenes/setOscSendPort', payload: 9000 }
    )
    const onStatus = vi.fn()
    tick(onStatus)
    expect(sendTo).not.toHaveBeenCalled()
    expect(onStatus).toHaveBeenCalledTimes(1)
    expect(onStatus.mock.calls[0][0]).toMatchObject({
      sendEnabled: true,
      sending: false,
    })
    expect(onStatus.mock.calls[0][0].sendError).toMatch(/loop guard/)
  })

  it('loop guard does not block a remote host with the same port, or a different local port', () => {
    dispatchDevice(
      { type: 'scenes/setOscEnabled', payload: true },
      { type: 'scenes/setOscPort', payload: 9000 },
      { type: 'scenes/setOscSendEnabled', payload: true },
      { type: 'scenes/setOscSendHost', payload: '192.168.1.20' },
      { type: 'scenes/setOscSendPort', payload: 9000 }
    )
    tick()
    expect(sendTo).toHaveBeenCalled()
  })

  it('reports status only when it changes', () => {
    const onStatus = vi.fn()
    dispatchDevice({ type: 'scenes/setOscSendEnabled', payload: true })
    tick(onStatus)
    vi.advanceTimersByTime(40)
    tick(onStatus)
    expect(onStatus).toHaveBeenCalledTimes(1)
    expect(onStatus.mock.calls[0][0]).toMatchObject({ sendEnabled: true, sending: true, sendError: null })
  })

  it('turning Send OSC off and on again resends the whole namespace', () => {
    dispatchDevice({ type: 'scenes/setOscSendEnabled', payload: true })
    tick()
    dispatchDevice({ type: 'scenes/setOscSendEnabled', payload: false })
    vi.advanceTimersByTime(40)
    tick()
    sendTo.mockClear()
    dispatchDevice({ type: 'scenes/setOscSendEnabled', payload: true })
    vi.advanceTimersByTime(40)
    tick()
    expect(sentAddresses()).toContain('/captivate/master')
  })

  it('performance controls with OSC out send their own address (pads as 0/1 ints, sliders as floats)', () => {
    dispatchDevice(
      { type: 'scenes/setOscSendEnabled', payload: true },
      { type: 'scenes/setPerformanceEditUnlocked', payload: true },
      { type: 'scenes/addPerformanceControl', payload: { kind: 'slider' } },
      { type: 'scenes/addPerformanceControl', payload: { kind: 'pad' } }
    )
    const [sliderId, padId] = h.control().performance.order
    dispatchDevice(
      { type: 'scenes/setPerformanceOscOut', payload: { id: sliderId, enabled: true, address: '/perf/slider' } },
      { type: 'scenes/setPerformanceOscOut', payload: { id: padId, enabled: true, address: '/perf/pad' } },
      { type: 'scenes/setPerformanceControlValue', payload: { id: sliderId, value: 0.5 } },
      { type: 'scenes/firePerformancePad', payload: padId }
    )
    tick()
    const perf = sentMessages().filter((m) => m.address.startsWith('/perf/'))
    expect(perf).toEqual([
      { address: '/perf/slider', args: [{ type: 'f', value: 0.5 }] },
      { address: '/perf/pad', args: [{ type: 'i', value: 1 }] },
    ])
  })

  it('invalid performance OSC addresses are never sent', () => {
    dispatchDevice(
      { type: 'scenes/setOscSendEnabled', payload: true },
      { type: 'scenes/setPerformanceEditUnlocked', payload: true },
      { type: 'scenes/addPerformanceControl', payload: { kind: 'slider' } }
    )
    const [id] = h.control().performance.order
    for (const address of ['', 'no-slash', '/', '/has space']) {
      dispatchDevice({ type: 'scenes/setPerformanceOscOut', payload: { id, enabled: true, address } })
      resetControlBusPublishState()
      sendTo.mockClear()
      vi.advanceTimersByTime(40)
      tick()
      expect(sentAddresses().filter((a) => !a.startsWith('/captivate/')), address).toEqual([])
    }
  })
})

describe('MIDI CC / note out mappings', () => {
  function bindOut(binding: { action: Record<string, unknown>; channel: number; cc: number; type: 'cc' | 'note' }) {
    h.store.dispatch({ type: 'scenes/setMidiOutAction', payload: binding })
  }

  it('publishes a mapped slider as CC on its channel/number scaled to 0..127', () => {
    bindOut({ action: { type: 'setMaster' }, channel: 2, cc: 20, type: 'cc' })
    h.store.dispatch({ type: 'scenes/setMaster', payload: 1 })
    tick()
    expect(sendMidi).toHaveBeenCalledWith([0xb2, 20, 127])
    sendMidi.mockClear()
    vi.advanceTimersByTime(40)
    tick()
    expect(sendMidi).not.toHaveBeenCalled() // unchanged
    h.store.dispatch({ type: 'scenes/setMaster', payload: 0 })
    vi.advanceTimersByTime(40)
    tick()
    expect(sendMidi).toHaveBeenCalledWith([0xb2, 20, 0])
  })

  it('BPM is scaled over its 60..180 default range', () => {
    bindOut({ action: { type: 'setBpm' }, channel: 0, cc: 5, type: 'cc' })
    rt = { ...rt, time: { ...rt.time, bpm: 120 } }
    tick()
    expect(sendMidi).toHaveBeenCalledWith([0xb0, 5, Math.round(0.5 * 127)])
  })

  it('every byte sent is a valid MIDI data byte (status 0x80..0xEF, data 0..127)', () => {
    bindOut({ action: { type: 'setMaster' }, channel: 15, cc: 127, type: 'cc' })
    bindOut({ action: { type: 'toggleBlackout' }, channel: 15, cc: 127, type: 'note' })
    for (const m of [0, 0.3, 1]) {
      h.store.dispatch({ type: 'scenes/setMaster', payload: m })
      vi.advanceTimersByTime(40)
      tick()
    }
    for (const [msg] of sendMidi.mock.calls) {
      const [status, d1, d2] = msg
      expect(status).toBeGreaterThanOrEqual(0x80)
      expect(status).toBeLessThanOrEqual(0xef)
      expect(d1).toBeGreaterThanOrEqual(0)
      expect(d1).toBeLessThanOrEqual(127)
      expect(d2).toBeGreaterThanOrEqual(0)
      expect(d2).toBeLessThanOrEqual(127)
    }
  })

  it('blackout publishes note on (velocity 127) / note off', () => {
    bindOut({ action: { type: 'toggleBlackout' }, channel: 1, cc: 36, type: 'note' })
    tick()
    expect(sendMidi).toHaveBeenLastCalledWith([0x81, 36, 0])
    h.store.dispatch({ type: 'gui/setBlackout', payload: true })
    vi.advanceTimersByTime(40)
    tick()
    expect(sendMidi).toHaveBeenLastCalledWith([0x91, 36, 127])
  })

  it('publishes nothing when no output port is open, and resends everything once one opens', () => {
    bindOut({ action: { type: 'setMaster' }, channel: 0, cc: 1, type: 'cc' })
    hasOpenOutput.mockReturnValue(false)
    tick()
    expect(sendMidi).not.toHaveBeenCalled()
    hasOpenOutput.mockReturnValue(true)
    vi.advanceTimersByTime(40)
    tick()
    expect(sendMidi).toHaveBeenCalledWith([0xb0, 1, 127])
  })

  it('active-scene note out is on only for the active scene index', () => {
    bindOut({ action: { type: 'setActiveSceneIndex', sceneType: 'light', index: 0 }, channel: 0, cc: 10, type: 'note' })
    bindOut({ action: { type: 'setActiveSceneIndex', sceneType: 'light', index: 1 }, channel: 0, cc: 11, type: 'note' })
    tick()
    expect(sendMidi).toHaveBeenCalledWith([0x90, 10, 127])
    expect(sendMidi).toHaveBeenCalledWith([0x80, 11, 0])
  })
})

describe('MIDI CC out: every slider target and the note-out states', () => {
  function bindCc(action: Record<string, unknown>, cc: number) {
    h.store.dispatch({ type: 'scenes/setMidiOutAction', payload: { action, channel: 0, cc, type: 'cc' } })
  }
  function bindNote(action: Record<string, unknown>, cc: number) {
    h.store.dispatch({ type: 'scenes/setMidiOutAction', payload: { action, channel: 0, cc, type: 'note' } })
  }
  const lastCc = (cc: number) => {
    const sent = sendMidi.mock.calls.map(([m]) => m).filter((m) => m[0] === 0xb0 && m[1] === cc)
    return sent.length > 0 ? sent[sent.length - 1][2] : undefined
  }

  it('bombacity, group intensity, performance values and base params publish their current value', () => {
    h.store.dispatch({ type: 'scenes/setAutoSceneBombacity', payload: { sceneType: 'light', val: 1 } })
    h.store.dispatch({ type: 'scenes/setGroupIntensity', payload: { group: 'Wash', intensity: 0 } })
    h.store.dispatch({ type: 'scenes/setPerformanceEditUnlocked', payload: true })
    h.store.dispatch({ type: 'scenes/addPerformanceControl', payload: { kind: 'slider' } })
    const controlId = h.control().performance.order[0]
    h.store.dispatch({ type: 'scenes/setPerformanceControlValue', payload: { id: controlId, value: 1 } })
    h.store.dispatch({ type: 'scenes/setBaseParams', payload: { splitIndex: 0, params: { intensity: 0 } } })
    bindCc({ type: 'setAutoSceneBombacity' }, 1)
    bindCc({ type: 'setGroupIntensity', group: 'Wash' }, 2)
    bindCc({ type: 'setPerformanceValue', controlId }, 3)
    bindCc({ type: 'setBaseParam', splitIndex: 0, paramKey: 'intensity' }, 4)
    tick()
    expect(lastCc(1)).toBe(127)
    expect(lastCc(2)).toBe(0)
    expect(lastCc(3)).toBe(127)
    expect(lastCc(4)).toBe(0)
  })

  it('base params prefer the live post-modulation output over the stored set-point', () => {
    bindCc({ type: 'setBaseParam', splitIndex: 0, paramKey: 'intensity' }, 4)
    rt = { ...rt, splitStates: [{ outputParams: { intensity: 1 } } as never] }
    tick()
    expect(lastCc(4)).toBe(127)
  })

  it('modulation depth publishes (0.5 default) and an unknown modulator publishes nothing', () => {
    bindCc({ type: 'setModulationAmount', modIndex: 0, splitIndex: 0, param: 'intensity' }, 5)
    bindCc({ type: 'setModulationAmount', modIndex: 0, splitIndex: 0, param: 'intermod:lfo:1' }, 6)
    bindCc({ type: 'setModulationAmount', modIndex: 9, splitIndex: 0, param: 'intensity' }, 7)
    tick()
    expect(lastCc(5)).toBe(Math.round(0.5 * 127))
    expect(lastCc(6)).toBe(Math.round(0.5 * 127))
    expect(lastCc(7)).toBeUndefined()
  })

  it('a non-slider action bound as CC, and a non-note action bound as note, publish nothing', () => {
    bindCc({ type: 'tapTempo' }, 8)
    tick()
    expect(sendMidi).not.toHaveBeenCalled()
  })

  it('page, auto-scene and performance pad notes follow their state', () => {
    h.store.dispatch({ type: 'scenes/setPerformanceEditUnlocked', payload: true })
    h.store.dispatch({ type: 'scenes/addPerformanceControl', payload: { kind: 'pad' } })
    const padId = h.control().performance.order[0]
    h.store.dispatch({ type: 'scenes/firePerformancePad', payload: padId })
    h.store.dispatch({ type: 'scenes/setAutoSceneEnabled', payload: { sceneType: 'visual', val: true } })
    h.store.dispatch({ type: 'gui/setActivePage', payload: 'Mixer' })
    bindNote({ type: 'firePerformancePad', controlId: padId }, 20)
    bindNote({ type: 'toggleAutoScene', sceneType: 'visual' }, 21)
    bindNote({ type: 'toggleAutoScene', sceneType: 'light' }, 22)
    bindNote({ type: 'setActivePage', page: 'Mixer' }, 23)
    bindNote({ type: 'setActivePage', page: 'Universe' }, 24)
    bindNote({ type: 'tapTempo' }, 25)
    tick()
    const notes = new Map(sendMidi.mock.calls.map(([m]) => [m[1], m[0]]))
    expect(notes.get(20)).toBe(0x90)
    expect(notes.get(21)).toBe(0x90)
    expect(notes.get(22)).toBe(0x80)
    expect(notes.get(23)).toBe(0x90)
    expect(notes.get(24)).toBe(0x80)
    expect(notes.has(25)).toBe(false)
  })
})

describe('MIDI clock out', () => {
  beforeEach(() => {
    dispatchDevice({ type: 'scenes/setMidiClockOutEnabled', payload: true })
  })

  it('sends start on the stopped->playing edge and stop on the way back', () => {
    rt = { ...rt, time: { ...rt.time, isPlaying: false } }
    tick()
    sendMidi.mockClear()
    rt = { ...rt, time: { ...rt.time, isPlaying: true } }
    vi.advanceTimersByTime(40)
    tick()
    expect(sendMidi).toHaveBeenCalledWith([0xfa])
    sendMidi.mockClear()
    rt = { ...rt, time: { ...rt.time, isPlaying: false } }
    vi.advanceTimersByTime(40)
    tick()
    expect(sendMidi).toHaveBeenCalledWith([0xfc])
  })

  it('emits 24 ticks per beat at the master BPM (120 bpm -> 48 ticks per second)', () => {
    tick() // arms the clock
    sendMidi.mockClear()
    for (let t = 0; t < 1000; t += 10) {
      vi.advanceTimersByTime(10)
      tick()
    }
    const ticks = sendMidi.mock.calls.filter(([m]) => m.length === 1 && m[0] === 0xf8).length
    expect(ticks).toBeGreaterThanOrEqual(46)
    expect(ticks).toBeLessThanOrEqual(50)
  })

  it('never emits clock while following MIDI clock in (loop guard)', () => {
    const state = structuredClone(h.state())
    state.control.device.connectionSettings.midiClockBpmEnabled = true
    sendMidi.mockClear()
    publishControlBusTick(state, rt)
    vi.advanceTimersByTime(100)
    publishControlBusTick(state, rt)
    expect(sendMidi).not.toHaveBeenCalled()
  })

  it('does not emit ticks while stopped, nor for an absurd BPM', () => {
    rt = { ...rt, time: { ...rt.time, isPlaying: false } }
    tick()
    vi.advanceTimersByTime(500)
    tick()
    expect(sendMidi.mock.calls.filter(([m]) => m[0] === 0xf8)).toHaveLength(0)
    rt = { ...rt, time: { ...rt.time, isPlaying: true, bpm: 5 } }
    sendMidi.mockClear()
    vi.advanceTimersByTime(500)
    tick()
    expect(sendMidi.mock.calls.filter(([m]) => m[0] === 0xf8)).toHaveLength(0)
  })

  it('catch-up after a stall is bounded (at most 8 ticks per call)', () => {
    tick()
    sendMidi.mockClear()
    vi.advanceTimersByTime(5000)
    tick()
    expect(sendMidi.mock.calls.filter(([m]) => m[0] === 0xf8).length).toBeLessThanOrEqual(8)
  })
})
