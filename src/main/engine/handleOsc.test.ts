import { beforeEach, describe, expect, it, vi } from 'vitest'
import { handleOscMessage } from './handleOsc'
import type { OscMessage } from '../../shared/osc'
import { inputHarness, type InputHarness } from 'test/helpers/inputHarness'
import { useFakeClock } from 'test/helpers/determinism'
import { midiListen, midiSetIsEditing } from '../../renderer/redux/controlSlice'

let h: InputHarness
let n = 0

/** Unique address per test: handleOsc keeps a module-level press latch. */
const addr = () => `/test/${++n}`

const f = (address: string, value: number): OscMessage => ({ address, args: [{ type: 'f', value }] })
const i = (address: string, value: number): OscMessage => ({ address, args: [{ type: 'i', value }] })

function send(msg: OscMessage) {
  handleOscMessage(msg, h.state(), h.rt, h.setTempo, h.dispatch, h.tapTempo)
}

beforeEach(() => {
  useFakeClock()
  h = inputHarness()
})

describe('handleOscMessage: learn mode', () => {
  it('binds a button action to the address (shared id namespace with MIDI)', () => {
    h.store.dispatch(midiSetIsEditing(true))
    h.store.dispatch(midiListen({ type: 'toggleBlackout' }))
    send(f('/learn/blackout', 1))
    expect(h.control().device.buttonActions.toggleBlackout.inputID).toBe('/learn/blackout')
  })

  it('binds a slider with absolute CC-style options', () => {
    h.store.dispatch(midiSetIsEditing(true))
    h.store.dispatch(midiListen({ type: 'setMaster' }))
    send(f('/learn/master', 0.4))
    expect(h.control().device.sliderActions.setMaster).toMatchObject({
      inputID: '/learn/master',
      options: { type: 'cc', mode: 'absolute', min: 0, max: 1 },
    })
  })

  it('learning swallows the message', () => {
    const a = addr()
    h.bindButton(a, { type: 'toggleBlackout' })
    h.store.dispatch(midiSetIsEditing(true))
    h.store.dispatch(midiListen({ type: 'tapTempo' }))
    send(f(a, 1))
    expect(h.gui().blackout).toBe(false)
  })

  it('ignores an address that does not start with "/"', () => {
    h.store.dispatch(midiSetIsEditing(true))
    h.store.dispatch(midiListen({ type: 'toggleBlackout' }))
    send(f('noslash', 1))
    expect(h.control().device.buttonActions.toggleBlackout).toBeUndefined()
  })
})

describe('handleOscMessage: buttons (rising edge through 0.5)', () => {
  it('fires on the rising edge only and re-arms after dropping below 0.5', () => {
    const a = addr()
    h.bindButton(a, { type: 'toggleBlackout' })
    send(f(a, 0.49))
    expect(h.dispatched).toHaveLength(0)
    send(f(a, 0.5))
    expect(h.gui().blackout).toBe(true)
    send(f(a, 1))
    send(f(a, 0.9))
    expect(h.dispatched).toHaveLength(1)
    send(f(a, 0))
    send(f(a, 1))
    expect(h.gui().blackout).toBe(false)
  })

  it('True / Impulse / bare bang fire; False / Nil release', () => {
    const a = addr()
    h.bindButton(a, { type: 'tapTempo' })
    send({ address: a, args: [{ type: 'T' }] })
    expect(h.tapTempo).toHaveBeenCalledTimes(1)
    send({ address: a, args: [{ type: 'F' }] })
    send({ address: a, args: [{ type: 'I' }] })
    expect(h.tapTempo).toHaveBeenCalledTimes(2)
    send({ address: a, args: [{ type: 'N' }] })
    send({ address: a, args: [] })
    expect(h.tapTempo).toHaveBeenCalledTimes(3)
  })

  it('different addresses are different controls', () => {
    const a = addr()
    h.bindButton(a, { type: 'toggleBlackout' })
    send(f(a + '/other', 1))
    send(f('/' + a, 1))
    expect(h.dispatched).toHaveLength(0)
  })

  it('atmos trigger buttons bump the manual nonce for their fixture', () => {
    const a = addr()
    h.bindButton(a, { type: 'triggerAtmosFixture', fixtureId: 'fog1' })
    send(f(a, 1))
    expect(h.gui().atmosManualTriggerNonceByFixtureId.fog1).toBe(1)
  })

  it('scene buttons are beat-quantised', () => {
    const a = addr()
    h.bindButton(a, { type: 'setActiveSceneIndex', sceneType: 'visual', index: 1 })
    h.rt.time = { ...h.rt.time, bpm: 120, beats: 0.5 }
    send(f(a, 1))
    const before = h.control().visual.ids[0]
    expect(h.control().visual.active).toBe(before)
    vi.advanceTimersByTime(260)
    expect(h.control().visual.active).toBe(h.control().visual.ids[1])
  })
})

describe('handleOscMessage: sliders', () => {
  it('maps 0..1 across min..max', () => {
    const a = addr()
    h.bindSlider(a, { type: 'setMaster' })
    send(f(a, 0))
    expect(h.control().master).toBe(0)
    send(f(a, 0.5))
    expect(h.control().master).toBe(0.5)
    send(f(a, 1))
    expect(h.control().master).toBe(1)
  })

  it('maps into a narrowed range and clamps overshoot', () => {
    const a = addr()
    h.bindSlider(a, { type: 'setMaster' }, { type: 'cc', min: 0.2, max: 0.6, mode: 'absolute' })
    send(f(a, 1))
    expect(h.control().master).toBeCloseTo(0.6, 9)
    send(f(a, 0))
    expect(h.control().master).toBeCloseTo(0.2, 9)
    send(f(a, 5000))
    expect(h.control().master).toBeCloseTo(0.6, 9)
  })

  it('MIDI-style integer values (0..127) scale as documented', () => {
    const a = addr()
    h.bindSlider(a, { type: 'setMaster' })
    send(i(a, 127))
    expect(h.control().master).toBe(1)
    send(i(a, 64))
    expect(h.control().master).toBeCloseTo(64 / 127, 9)
  })

  it('BPM slider uses 60..180 by default and setTempo', () => {
    const a = addr()
    h.bindSlider(a, { type: 'setBpm' })
    send(f(a, 0))
    expect(h.setTempo).toHaveBeenLastCalledWith(60)
    send(f(a, 1))
    expect(h.setTempo).toHaveBeenLastCalledWith(180)
  })

  it('relative mode treats 0.5 as rest and moves by (v-0.5)*2*range', () => {
    const a = addr()
    h.bindSlider(a, { type: 'setMaster' }, { type: 'cc', min: 0, max: 1, mode: 'relative' })
    h.store.dispatch({ type: 'scenes/setMaster', payload: 0.5 })
    send(f(a, 0.5))
    expect(h.control().master).toBe(0.5)
    send(f(a, 0.6))
    expect(h.control().master).toBeCloseTo(0.7, 9)
  })

  it('a button and a slider can not share one address after learning (last learn wins)', () => {
    const a = addr()
    h.bindButton(a, { type: 'toggleBlackout' })
    h.bindSlider(a, { type: 'setMaster' })
    expect(h.control().device.buttonActions.toggleBlackout).toBeUndefined()
    expect(h.control().device.sliderActions.setMaster.inputID).toBe(a)
  })

  it('unbound addresses do nothing', () => {
    send(f('/nothing/here', 1))
    expect(h.dispatched).toEqual([])
  })

  it('performance sliders and pads work over OSC', () => {
    const s = addr()
    const p = addr()
    h.store.dispatch({ type: 'scenes/setPerformanceEditUnlocked', payload: true })
    h.store.dispatch({ type: 'scenes/addPerformanceControl', payload: { kind: 'slider' } })
    h.store.dispatch({ type: 'scenes/addPerformanceControl', payload: { kind: 'pad' } })
    const [sliderId, padId] = h.control().performance.order
    h.store.dispatch({ type: 'scenes/addPerformanceRoute', payload: { controlId: sliderId, action: { type: 'setMaster' } } })
    h.bindSlider(s, { type: 'setPerformanceValue', controlId: sliderId })
    h.bindButton(p, { type: 'firePerformancePad', controlId: padId })
    send(f(s, 0.25))
    expect(h.control().master).toBe(0.25)
    send(f(p, 1))
    expect(h.control().performance.controls[padId].value).toBe(1)
    vi.advanceTimersByTime(121)
    expect(h.control().performance.controls[padId].value).toBe(0)
  })

  // SAFETY-SPEC SAFE-4: an invalid value is ignored and master keeps its last
  // valid value; it goes neither to full nor to 0.
  it.fails('BUG-U5-12: a NaN float on a master slider leaves master at its last valid value', () => {
    const a = addr()
    h.bindSlider(a, { type: 'setMaster' })
    h.store.dispatch({ type: 'scenes/setMaster', payload: 0.4 })
    send(f(a, NaN))
    expect(h.control().master).toBe(0.4)
  })
})

describe('handleOscMessage: every slider target', () => {
  const targets = [
    { name: 'setMaster', action: { type: 'setMaster' } as const, read: (x: InputHarness) => x.control().master, seed: (x: InputHarness, v: number) => x.store.dispatch({ type: 'scenes/setMaster', payload: v }) },
    { name: 'setAutoSceneBombacity', action: { type: 'setAutoSceneBombacity' } as const, read: (x: InputHarness) => x.control().light.auto.epicness, seed: (x: InputHarness, v: number) => x.store.dispatch({ type: 'scenes/setAutoSceneBombacity', payload: { sceneType: 'light', val: v } }) },
    { name: 'setBaseParam', action: { type: 'setBaseParam', splitIndex: 0, paramKey: 'intensity' } as const, read: (x: InputHarness) => x.control().light.byId[x.control().light.active].splitScenes[0].baseParams.intensity, seed: (x: InputHarness, v: number) => x.store.dispatch({ type: 'scenes/setBaseParams', payload: { splitIndex: 0, params: { intensity: v } } }) },
    { name: 'setGroupIntensity', action: { type: 'setGroupIntensity', group: 'Wash' } as const, read: (x: InputHarness) => x.control().groupIntensity.Wash ?? 1, seed: (x: InputHarness, v: number) => x.store.dispatch({ type: 'scenes/setGroupIntensity', payload: { group: 'Wash', intensity: v } }) },
    { name: 'setModulationAmount', action: { type: 'setModulationAmount', modIndex: 0, splitIndex: 0, param: 'intensity' } as const, read: (x: InputHarness) => x.control().light.byId[x.control().light.active].modulators[0].splitModulations[0]?.intensity ?? 0.5, seed: (x: InputHarness, v: number) => x.store.dispatch({ type: 'scenes/setModulation', payload: { splitIndex: 0, modIndex: 0, param: 'intensity', value: v } }) },
    { name: 'setModulationAmount (inter-LFO)', action: { type: 'setModulationAmount', modIndex: 0, splitIndex: 0, param: 'intermod:lfo:1' } as const, read: (x: InputHarness) => x.control().light.byId[x.control().light.active].modulators[0].lfoInterModulation?.['intermod:lfo:1'] ?? 0.5, seed: (x: InputHarness, v: number) => x.store.dispatch({ type: 'scenes/setModulation', payload: { splitIndex: 0, modIndex: 0, param: 'intermod:lfo:1', value: v } }) },
  ]

  it.each(targets.map((t) => [t.name, t] as const))('%s: absolute writes 0..1', (_n, t) => {
    const a = addr()
    h.bindSlider(a, t.action)
    send(f(a, 1))
    expect(t.read(h)).toBeCloseTo(1, 6)
    send(f(a, 0))
    expect(t.read(h)).toBeCloseTo(0, 6)
  })

  it.each(targets.map((t) => [t.name, t] as const))('%s: relative reads the old value', (_n, t) => {
    const a = addr()
    h.bindSlider(a, t.action, { type: 'cc', min: 0, max: 1, mode: 'relative' })
    t.seed(h, 0.5)
    send(f(a, 0.625)) // (0.625-0.5)*2 = +0.25
    expect(t.read(h)).toBeCloseTo(0.75, 6)
  })

  it('relative BPM moves from the live tempo; a missing modulator is tolerated', () => {
    const a = addr()
    h.bindSlider(a, { type: 'setBpm' }, { type: 'cc', min: 60, max: 180, mode: 'relative' })
    h.rt.time = { ...h.rt.time, bpm: 100 }
    send(f(a, 0.625))
    expect(h.setTempo).toHaveBeenLastCalledWith(130)
    const b = addr()
    h.bindSlider(b, { type: 'setModulationAmount', modIndex: 9, splitIndex: 0, param: 'intensity' }, { type: 'cc', min: 0, max: 1, mode: 'relative' })
    expect(() => send(f(b, 0.9))).not.toThrow()
  })

  it('a slider bound to tapTempo taps; relative performance sliders move from the bank value', () => {
    const t = addr()
    h.bindSlider(t, { type: 'tapTempo' })
    send(f(t, 1))
    expect(h.tapTempo).toHaveBeenCalled()
    const p = addr()
    h.store.dispatch({ type: 'scenes/setPerformanceEditUnlocked', payload: true })
    h.store.dispatch({ type: 'scenes/addPerformanceControl', payload: { kind: 'slider' } })
    const controlId = h.control().performance.order[0]
    h.store.dispatch({ type: 'scenes/setPerformanceControlValue', payload: { id: controlId, value: 0.5 } })
    h.bindSlider(p, { type: 'setPerformanceValue', controlId }, { type: 'cc', min: 0, max: 1, mode: 'relative' })
    send(f(p, 0.625))
    expect(h.control().performance.controls[controlId].value).toBeCloseTo(0.75, 6)
  })
})
