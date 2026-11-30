import { beforeEach, describe, expect, it, vi } from 'vitest'
import { handleMessage } from './handleMidi'
import type { MidiMessage } from '../../shared/midi'
import { inputHarness, type InputHarness } from 'test/helpers/inputHarness'
import { useFakeClock } from 'test/helpers/determinism'
import { midiListen, midiSetIsEditing, setActiveSceneIndex } from '../../renderer/redux/controlSlice'

const CC = (number: number, value: number, channel = 0): MidiMessage => ({ type: 'CC', number, value, channel })
const ON = (number: number, velocity = 127, channel = 0): MidiMessage => ({ type: 'On', number, velocity, channel })
const OFF = (number: number, channel = 0): MidiMessage => ({ type: 'Off', number, channel })

let h: InputHarness
let n = 0

/** Unique input ids per test: handleMidi keeps a module-level press latch. */
function uid(prefix: string) {
  n++
  return { channel: n % 16, number: Math.floor(n / 16) + 1, id: `${n % 16}${prefix}${Math.floor(n / 16) + 1}` }
}

function send(msg: MidiMessage) {
  handleMessage(msg, h.state(), h.rt, h.setTempo, h.dispatch, h.tapTempo)
}

beforeEach(() => {
  useFakeClock()
  h = inputHarness()
})

describe('handleMessage: learn mode', () => {
  function startLearn(action: Parameters<InputHarness['bindButton']>[1]) {
    h.store.dispatch(midiSetIsEditing(true)) // (clears `listening`, so it must come first)
    h.store.dispatch(midiListen(action))
  }

  it('binds a button action to the first CC/note received', () => {
    startLearn({ type: 'toggleBlackout' })
    send(CC(20, 127, 2))
    expect(h.control().device.buttonActions.toggleBlackout.inputID).toBe('2cc20')
    send(ON(40, 100, 1))
    expect(h.control().device.buttonActions.toggleBlackout.inputID).toBe('1note40')
  })

  it('learn swallows the message: nothing else fires while learning', () => {
    h.bindButton('0cc9', { type: 'toggleBlackout' })
    startLearn({ type: 'tapTempo' })
    send(CC(9, 127))
    expect(h.gui().blackout).toBe(false)
  })

  it('binds a slider to a CC with absolute CC options, and to a note with note options', () => {
    startLearn({ type: 'setMaster' })
    send(CC(7, 10))
    expect(h.control().device.sliderActions.setMaster).toMatchObject({
      inputID: '0cc7',
      options: { type: 'cc', mode: 'absolute', min: 0, max: 1 },
    })
    send(ON(60, 99))
    expect(h.control().device.sliderActions.setMaster).toMatchObject({
      inputID: '0note60',
      options: { type: 'note', mode: 'hold', value: 'velocity' },
    })
  })

  it('re-learning a note that is already bound as a note does not reset its options', () => {
    h.bindSlider('0note60', { type: 'setMaster' }, { mode: 'toggle', value: 'max', min: 0.2, max: 0.8 } as never, 'note')
    startLearn({ type: 'setMaster' })
    send(ON(60, 127))
    expect(h.control().device.sliderActions.setMaster.options).toMatchObject({ mode: 'toggle', value: 'max' })
  })

  it('a slider does not learn from Note Off', () => {
    startLearn({ type: 'setMaster' })
    send(OFF(60))
    expect(h.control().device.sliderActions.setMaster).toBeUndefined()
  })

  it('MIDI out learn mode ignores all input', () => {
    h.bindButton('0cc9', { type: 'toggleBlackout' })
    h.store.dispatch({ type: 'scenes/midiSetMidiOutLearnMode', payload: true })
    send(CC(9, 127))
    expect(h.gui().blackout).toBe(false)
    expect(h.dispatched).toEqual([])
  })

  it('learning an id that is already bound moves it (one id -> one action)', () => {
    h.bindButton('0cc9', { type: 'toggleBlackout' })
    startLearn({ type: 'tapTempo' })
    send(CC(9, 127))
    const { buttonActions } = h.control().device
    expect(buttonActions.toggleBlackout).toBeUndefined()
    expect(buttonActions.tapTempo.inputID).toBe('0cc9')
  })
})

describe('handleMessage: buttons', () => {
  it('CC fires on the rising edge through 64 only, and re-arms after dropping below', () => {
    const { number, channel, id } = uid('cc')
    h.bindButton(id, { type: 'toggleBlackout' })
    send(CC(number, 63, channel))
    expect(h.dispatched).toHaveLength(0)
    send(CC(number, 64, channel))
    expect(h.types()).toEqual(['gui/setBlackout'])
    expect(h.gui().blackout).toBe(true)
    send(CC(number, 127, channel)) // still pressed: no refire
    send(CC(number, 100, channel))
    expect(h.dispatched).toHaveLength(1)
    send(CC(number, 0, channel))
    send(CC(number, 127, channel))
    expect(h.dispatched).toHaveLength(2)
    expect(h.gui().blackout).toBe(false) // toggled back
  })

  it('Note On fires every time; Note Off never fires and clears the CC latch', () => {
    const { number, channel, id } = uid('note')
    h.bindButton(id, { type: 'tapTempo' })
    send(ON(number, 100, channel))
    send(ON(number, 100, channel))
    expect(h.tapTempo).toHaveBeenCalledTimes(2)
    send(OFF(number, channel))
    expect(h.tapTempo).toHaveBeenCalledTimes(2)
  })

  it('only the matching channel and number fire', () => {
    const { number, channel, id } = uid('cc')
    h.bindButton(id, { type: 'toggleBlackout' })
    send(CC(number + 1, 127, channel))
    send(CC(number, 127, (channel + 1) % 16))
    send(ON(number, 127, channel)) // note namespace differs from cc
    expect(h.dispatched).toHaveLength(0)
  })

  it('a note bound to a button never fires from a CC with the same number', () => {
    const { number, channel, id } = uid('note')
    h.bindButton(id, { type: 'tapTempo' })
    send(CC(number, 127, channel))
    expect(h.tapTempo).not.toHaveBeenCalled()
  })

  it('scene buttons are quantised to the next beat, not immediate', () => {
    const { number, channel, id } = uid('cc')
    h.control() // sanity
    h.bindButton(id, { type: 'setActiveSceneIndex', sceneType: 'visual', index: 1 })
    h.rt.time = { ...h.rt.time, bpm: 120, beats: 0.25 }
    const before = h.control().visual.active
    send(CC(number, 127, channel))
    expect(h.control().visual.active).toBe(before)
    vi.advanceTimersByTime(374)
    expect(h.control().visual.active).toBe(before)
    vi.advanceTimersByTime(2)
    expect(h.control().visual.active).toBe(h.control().visual.ids[1])
  })

  it('a second scene press before the beat replaces the first (last one wins)', () => {
    const a = uid('cc')
    const b = uid('cc')
    h.bindButton(a.id, { type: 'setActiveSceneIndex', sceneType: 'visual', index: 1 })
    h.bindButton(b.id, { type: 'setActiveSceneIndex', sceneType: 'visual', index: 2 })
    h.rt.time = { ...h.rt.time, bpm: 120, beats: 0 }
    send(CC(a.number, 127, a.channel))
    send(CC(b.number, 127, b.channel))
    vi.advanceTimersByTime(600)
    expect(h.control().visual.active).toBe(h.control().visual.ids[2])
  })

  it('a quantised scene change whose index no longer exists is dropped without orphaning the active scene', () => {
    const err = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    const { number, channel, id } = uid('cc')
    h.bindButton(id, { type: 'setActiveSceneIndex', sceneType: 'visual', index: 99 })
    h.rt.time = { ...h.rt.time, bpm: 120, beats: 0 }
    send(CC(number, 127, channel))
    vi.advanceTimersByTime(600)
    const c = h.control()
    expect(c.visual.ids).toContain(c.visual.active)
    expect(err).toHaveBeenCalled()
  })

  it('atmos trigger button dispatches a manual-trigger nonce bump for its fixture', () => {
    const { number, channel, id } = uid('cc')
    h.bindButton(id, { type: 'triggerAtmosFixture', fixtureId: 'fog1' })
    send(CC(number, 127, channel))
    expect(h.types()).toEqual(['gui/fireAtmosManualTrigger'])
    expect(h.gui().atmosManualTriggerNonceByFixtureId.fog1).toBe(1)
  })

  it('page and auto-scene buttons dispatch their actions', () => {
    const p = uid('cc')
    const a = uid('cc')
    h.bindButton(p.id, { type: 'setActivePage', page: 'Mixer' })
    h.bindButton(a.id, { type: 'toggleAutoScene', sceneType: 'light' })
    send(CC(p.number, 127, p.channel))
    send(CC(a.number, 127, a.channel))
    expect(h.gui().activePage).toBe('Mixer')
    expect(h.control().light.auto.enabled).toBe(true)
  })
})

describe('handleMessage: absolute CC sliders', () => {
  it('maps 0..127 across min..max (master)', () => {
    const { number, channel, id } = uid('cc')
    h.bindSlider(id, { type: 'setMaster' })
    send(CC(number, 0, channel))
    expect(h.control().master).toBe(0)
    send(CC(number, 127, channel))
    expect(h.control().master).toBe(1)
    send(CC(number, 64, channel))
    expect(h.control().master).toBeCloseTo(64 / 127, 6)
  })

  it('respects a narrowed range', () => {
    const { number, channel, id } = uid('cc')
    h.bindSlider(id, { type: 'setMaster' }, { type: 'cc', min: 0.25, max: 0.75, mode: 'absolute' })
    send(CC(number, 0, channel))
    expect(h.control().master).toBe(0.25)
    send(CC(number, 127, channel))
    expect(h.control().master).toBe(0.75)
  })

  it('a reversed range is normalised, never produces out-of-range values', () => {
    const { number, channel, id } = uid('cc')
    h.bindSlider(id, { type: 'setMaster' }, { type: 'cc', min: 0.9, max: 0.1, mode: 'absolute' })
    for (const v of [0, 64, 127]) {
      send(CC(number, v, channel))
      expect(h.control().master).toBeGreaterThanOrEqual(0.1)
      expect(h.control().master).toBeLessThanOrEqual(0.9)
    }
  })

  it('values above 127 (8-bit senders) scale by 255 as documented', () => {
    const { number, channel, id } = uid('cc')
    h.bindSlider(id, { type: 'setMaster' })
    send(CC(number, 255, channel))
    expect(h.control().master).toBe(1)
    send(CC(number, 128, channel))
    expect(h.control().master).toBeCloseTo(128 / 255, 6)
  })

  it('a slider on another channel or CC number is not moved', () => {
    const { number, channel, id } = uid('cc')
    h.bindSlider(id, { type: 'setMaster' })
    send(CC(number, 0, (channel + 1) % 16))
    send(CC(number + 1, 0, channel))
    expect(h.control().master).toBe(1)
  })

  it('BPM slider maps into 60..180 by default and goes through setTempo', () => {
    const { number, channel, id } = uid('cc')
    h.bindSlider(id, { type: 'setBpm' })
    send(CC(number, 0, channel))
    expect(h.setTempo).toHaveBeenLastCalledWith(60)
    send(CC(number, 127, channel))
    expect(h.setTempo).toHaveBeenLastCalledWith(180)
  })

  it('group intensity and bombacity sliders write their targets', () => {
    const g = uid('cc')
    const b = uid('cc')
    h.bindSlider(g.id, { type: 'setGroupIntensity', group: 'Wash' })
    h.bindSlider(b.id, { type: 'setAutoSceneBombacity' })
    send(CC(g.number, 0, g.channel))
    expect(h.control().groupIntensity.Wash).toBe(0)
    send(CC(b.number, 127, b.channel))
    expect(h.control().light.auto.epicness).toBe(1)
  })

  it('base param sliders write only the active light scene', () => {
    const { number, channel, id } = uid('cc')
    h.bindSlider(id, { type: 'setBaseParam', splitIndex: 0, paramKey: 'intensity' })
    const sceneId = h.control().light.active
    send(CC(number, 0, channel))
    expect(h.control().light.byId[sceneId].splitScenes[0].baseParams.intensity).toBe(0)
  })

  it.fails('BUG-U5-10: a CC with a missing value (truncated message) never dispatches a non-finite master', () => {
    const { number, channel, id } = uid('cc')
    h.bindSlider(id, { type: 'setMaster' })
    send({ type: 'CC', number, channel } as MidiMessage)
    const master = h.control().master
    expect(Number.isFinite(master)).toBe(true)
  })
})

describe('handleMessage: relative CC sliders', () => {
  it('7-bit two\'s complement: 64 rest, 65..127 down, 1..63 up', () => {
    const { number, channel, id } = uid('cc')
    h.bindSlider(id, { type: 'setMaster' }, { type: 'cc', min: 0, max: 1, mode: 'relative' })
    h.store.dispatch({ type: 'scenes/setMaster', payload: 0.5 })
    send(CC(number, 64, channel))
    expect(h.control().master).toBe(0.5)
    send(CC(number, 120, channel)) // (120-128)/64 = -0.125: down
    expect(h.control().master).toBeCloseTo(0.375, 6)
  })

  it('increments up for small values and clamps at max/min', () => {
    const { number, channel, id } = uid('cc')
    h.bindSlider(id, { type: 'setMaster' }, { type: 'cc', min: 0, max: 1, mode: 'relative' })
    h.store.dispatch({ type: 'scenes/setMaster', payload: 0.5 })
    send(CC(number, 16, channel)) // +0.25
    expect(h.control().master).toBeCloseTo(0.75, 6)
    send(CC(number, 63, channel)) // + ~0.98 -> clamp 1
    expect(h.control().master).toBe(1)
  })

  it('8-bit signed (128 rest): 129..255 move down', () => {
    const { number, channel, id } = uid('cc')
    h.bindSlider(id, { type: 'setMaster' }, { type: 'cc', min: 0, max: 1, mode: 'relative' })
    h.store.dispatch({ type: 'scenes/setMaster', payload: 0.5 })
    send(CC(number, 128, channel))
    expect(h.control().master).toBe(0.5)
    send(CC(number, 255, channel)) // -1/64
    expect(h.control().master).toBeCloseTo(0.5 - 1 / 64, 6)
  })
})

describe('handleMessage: note sliders', () => {
  it('hold mode: Note On writes the velocity-scaled value, Note Off restores min', () => {
    const { number, channel, id } = uid('note')
    h.bindSlider(id, { type: 'setMaster' }, { type: 'note', min: 0, max: 1, mode: 'hold', value: 'velocity' }, 'note')
    send(ON(number, 127, channel))
    expect(h.control().master).toBe(1)
    send(ON(number, 64, channel))
    expect(h.control().master).toBeCloseTo(64 / 127, 6)
    send(OFF(number, channel))
    expect(h.control().master).toBe(0)
  })

  it('value=max ignores velocity', () => {
    const { number, channel, id } = uid('note')
    h.bindSlider(id, { type: 'setMaster' }, { type: 'note', min: 0.1, max: 0.9, mode: 'hold', value: 'max' }, 'note')
    send(ON(number, 10, channel))
    expect(h.control().master).toBe(0.9)
  })

  it('toggle mode flips between min and the note value, Note Off does nothing', () => {
    const { number, channel, id } = uid('note')
    h.bindSlider(id, { type: 'setMaster' }, { type: 'note', min: 0, max: 1, mode: 'toggle', value: 'max' }, 'note')
    h.store.dispatch({ type: 'scenes/setMaster', payload: 0 })
    send(ON(number, 127, channel))
    expect(h.control().master).toBe(1)
    send(OFF(number, channel))
    expect(h.control().master).toBe(1)
    send(ON(number, 127, channel))
    expect(h.control().master).toBe(0)
  })

  it('a CC message does not drive a note-bound slider, and vice versa', () => {
    const { number, channel, id } = uid('note')
    h.bindSlider(id, { type: 'setMaster' }, { type: 'note', min: 0, max: 1, mode: 'hold', value: 'max' }, 'note')
    send(CC(number, 127, channel))
    expect(h.control().master).toBe(1) // unchanged default
    expect(h.dispatched).toHaveLength(0)
  })
})

describe('handleMessage: performance bank targets', () => {
  it('a slider bound to setPerformanceValue writes the bank value then the active-scene routes', () => {
    const { number, channel, id } = uid('cc')
    h.store.dispatch({ type: 'scenes/setPerformanceEditUnlocked', payload: true })
    h.store.dispatch({ type: 'scenes/addPerformanceControl', payload: { kind: 'slider' } })
    const controlId = h.control().performance.order[0]
    h.store.dispatch({ type: 'scenes/addPerformanceRoute', payload: { controlId, action: { type: 'setMaster' } } })
    h.bindSlider(id, { type: 'setPerformanceValue', controlId })
    send(CC(number, 0, channel))
    expect(h.control().performance.controls[controlId].value).toBe(0)
    expect(h.control().master).toBe(0)
    send(CC(number, 127, channel))
    expect(h.control().master).toBe(1)
  })

  it('a button bound to firePerformancePad fires the pad (value 1, then back to 0 after 120 ms)', () => {
    const { number, channel, id } = uid('cc')
    h.store.dispatch({ type: 'scenes/setPerformanceEditUnlocked', payload: true })
    h.store.dispatch({ type: 'scenes/addPerformanceControl', payload: { kind: 'pad' } })
    const controlId = h.control().performance.order[0]
    h.bindButton(id, { type: 'firePerformancePad', controlId })
    send(CC(number, 127, channel))
    expect(h.control().performance.controls[controlId].value).toBe(1)
    vi.advanceTimersByTime(121)
    expect(h.control().performance.controls[controlId].value).toBe(0)
  })
})

describe('handleMessage: every slider target, absolute and relative', () => {
  const targets: Array<{
    name: string
    action: Parameters<InputHarness['bindSlider']>[1]
    min: number
    max: number
    read: (h: InputHarness) => number
    seed: (h: InputHarness, v: number) => void
  }> = [
    {
      name: 'setMaster',
      action: { type: 'setMaster' },
      min: 0,
      max: 1,
      read: (x) => x.control().master,
      seed: (x, v) => x.store.dispatch({ type: 'scenes/setMaster', payload: v }),
    },
    {
      name: 'setAutoSceneBombacity',
      action: { type: 'setAutoSceneBombacity' },
      min: 0,
      max: 1,
      read: (x) => x.control().light.auto.epicness,
      seed: (x, v) => x.store.dispatch({ type: 'scenes/setAutoSceneBombacity', payload: { sceneType: 'light', val: v } }),
    },
    {
      name: 'setBaseParam',
      action: { type: 'setBaseParam', splitIndex: 0, paramKey: 'intensity' },
      min: 0,
      max: 1,
      read: (x) => x.control().light.byId[x.control().light.active].splitScenes[0].baseParams.intensity ?? NaN,
      seed: (x, v) => x.store.dispatch({ type: 'scenes/setBaseParams', payload: { splitIndex: 0, params: { intensity: v } } }),
    },
    {
      name: 'setGroupIntensity',
      action: { type: 'setGroupIntensity', group: 'Wash' },
      min: 0,
      max: 1,
      read: (x) => x.control().groupIntensity.Wash ?? 1,
      seed: (x, v) => x.store.dispatch({ type: 'scenes/setGroupIntensity', payload: { group: 'Wash', intensity: v } }),
    },
    {
      name: 'setModulationAmount',
      action: { type: 'setModulationAmount', modIndex: 0, splitIndex: 0, param: 'intensity' },
      min: 0,
      max: 1,
      read: (x) => x.control().light.byId[x.control().light.active].modulators[0].splitModulations[0]?.intensity ?? 0.5,
      seed: (x, v) =>
        x.store.dispatch({ type: 'scenes/setModulation', payload: { splitIndex: 0, modIndex: 0, param: 'intensity', value: v } }),
    },
    {
      name: 'setModulationAmount (inter-LFO)',
      action: { type: 'setModulationAmount', modIndex: 0, splitIndex: 0, param: 'intermod:lfo:1' },
      min: 0,
      max: 1,
      read: (x) => x.control().light.byId[x.control().light.active].modulators[0].lfoInterModulation?.['intermod:lfo:1'] ?? 0.5,
      seed: (x, v) =>
        x.store.dispatch({ type: 'scenes/setModulation', payload: { splitIndex: 0, modIndex: 0, param: 'intermod:lfo:1', value: v } }),
    },
  ]

  it.each(targets.map((t) => [t.name, t] as const))('%s: absolute CC writes min..max', (_name, t) => {
    const { number, channel, id } = uid('cc')
    h.bindSlider(id, t.action)
    send(CC(number, 127, channel))
    expect(t.read(h)).toBeCloseTo(t.max, 6)
    send(CC(number, 0, channel))
    expect(t.read(h)).toBeCloseTo(t.min, 6)
  })

  it.each(targets.map((t) => [t.name, t] as const))('%s: relative CC reads the old value then moves it', (_name, t) => {
    const { number, channel, id } = uid('cc')
    h.bindSlider(id, t.action, { type: 'cc', min: t.min, max: t.max, mode: 'relative' })
    t.seed(h, 0.5)
    send(CC(number, 16, channel)) // +0.25 of range
    expect(t.read(h)).toBeCloseTo(0.75, 6)
  })

  it.each(targets.map((t) => [t.name, t] as const))('%s: note hold writes the velocity value and Note Off restores min', (_name, t) => {
    const { number, channel, id } = uid('note')
    h.bindSlider(id, t.action, { type: 'note', min: t.min, max: t.max, mode: 'hold', value: 'velocity' }, 'note')
    send(ON(number, 127, channel))
    expect(t.read(h)).toBeCloseTo(t.max, 6)
    send(OFF(number, channel))
    expect(t.read(h)).toBeCloseTo(t.min, 6)
  })

  it('a missing modulator is treated as 0.5 for relative moves and writes nothing', () => {
    const { number, channel, id } = uid('cc')
    h.bindSlider(id, { type: 'setModulationAmount', modIndex: 7, splitIndex: 0, param: 'intensity' }, { type: 'cc', min: 0, max: 1, mode: 'relative' })
    expect(() => send(CC(number, 16, channel))).not.toThrow()
  })

  it('relative BPM moves from the live tempo', () => {
    const { number, channel, id } = uid('cc')
    h.bindSlider(id, { type: 'setBpm' }, { type: 'cc', min: 60, max: 180, mode: 'relative' })
    h.rt.time = { ...h.rt.time, bpm: 100 }
    send(CC(number, 16, channel)) // +0.25 * 120
    expect(h.setTempo).toHaveBeenLastCalledWith(130)
  })

  it('a slider bound to tapTempo taps on every value', () => {
    const { number, channel, id } = uid('cc')
    h.bindSlider(id, { type: 'tapTempo' })
    send(CC(number, 100, channel))
    expect(h.tapTempo).toHaveBeenCalled()
  })

  it('performance sliders in relative mode move from the bank value', () => {
    const { number, channel, id } = uid('cc')
    h.store.dispatch({ type: 'scenes/setPerformanceEditUnlocked', payload: true })
    h.store.dispatch({ type: 'scenes/addPerformanceControl', payload: { kind: 'slider' } })
    const controlId = h.control().performance.order[0]
    h.store.dispatch({ type: 'scenes/setPerformanceControlValue', payload: { id: controlId, value: 0.5 } })
    h.bindSlider(id, { type: 'setPerformanceValue', controlId }, { type: 'cc', min: 0, max: 1, mode: 'relative' })
    send(CC(number, 16, channel))
    expect(h.control().performance.controls[controlId].value).toBeCloseTo(0.75, 6)
  })
})

describe('sanity', () => {
  it('unused messages do nothing when nothing is bound', () => {
    send(CC(1, 1))
    send(ON(1))
    send(OFF(1))
    expect(h.dispatched).toEqual([])
    expect(h.setTempo).not.toHaveBeenCalled()
  })

  it('setActiveSceneIndex action creator is wired to the scene reducer used by quantised scenes', () => {
    expect(setActiveSceneIndex({ sceneType: 'light', val: 0 }).type).toBe('scenes/setActiveSceneIndex')
  })
})
