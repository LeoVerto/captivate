import { beforeEach, describe, expect, it, vi } from 'vitest'
import { fireMidiButtonAction } from './fireMidiButtonAction'
import { inputHarness, type InputHarness } from 'test/helpers/inputHarness'
import { useFakeClock } from 'test/helpers/determinism'
import type { MidiAction } from './deviceState'

let h: InputHarness

function fire(action: MidiAction) {
  fireMidiButtonAction(h.dispatch, h.state(), h.rt, action, h.tapTempo)
}

beforeEach(() => {
  useFakeClock()
  h = inputHarness()
  h.rt.time = { ...h.rt.time, bpm: 120, beats: 0 }
})

describe('fireMidiButtonAction', () => {
  it('toggleBlackout flips gui.blackout from the state it was given', () => {
    fire({ type: 'toggleBlackout' })
    expect(h.gui().blackout).toBe(true)
    fire({ type: 'toggleBlackout' })
    expect(h.gui().blackout).toBe(false)
  })

  it.fails('BUG-U5-15: two blackout/auto-scene toggles that read the same (stale) state snapshot still toggle twice', () => {
    // The engine passes the last published control state to every handler call, which can lag the
    // renderer by a debounce. toggleBlackout / toggleAutoScene compute `!snapshot` instead of toggling
    // in a reducer, so two quick presses set the same value twice.
    const stale = h.state()
    fireMidiButtonAction(h.dispatch, stale, h.rt, { type: 'toggleBlackout' }, h.tapTempo)
    fireMidiButtonAction(h.dispatch, stale, h.rt, { type: 'toggleBlackout' }, h.tapTempo)
    expect(h.gui().blackout).toBe(false)
  })

  it('tapTempo calls the injected tap callback and dispatches nothing', () => {
    fire({ type: 'tapTempo' })
    expect(h.tapTempo).toHaveBeenCalledTimes(1)
    expect(h.dispatched).toEqual([])
  })

  it('toggleAutoScene flips auto for the requested scene type only', () => {
    fire({ type: 'toggleAutoScene', sceneType: 'visual' })
    expect(h.control().visual.auto.enabled).toBe(true)
    expect(h.control().light.auto.enabled).toBe(false)
  })

  it('triggerAtmosFixture bumps the manual nonce', () => {
    fire({ type: 'triggerAtmosFixture', fixtureId: 'fog1' })
    fire({ type: 'triggerAtmosFixture', fixtureId: 'fog1' })
    expect(h.gui().atmosManualTriggerNonceByFixtureId.fog1).toBe(2)
  })

  it('setActivePage switches the page', () => {
    fire({ type: 'setActivePage', page: 'Atmospherics' })
    expect(h.gui().activePage).toBe('Atmospherics')
  })

  it('fireOneShot starts the one-shot at the current beat', () => {
    h.store.dispatch({ type: 'scenes/addOneShot' })
    const id = h.control().oneShots.ids[0]
    h.rt.time = { ...h.rt.time, beats: 12.5 }
    fire({ type: 'fireOneShot', oneShotId: id })
    expect(h.control().oneShots.playing).toEqual([{ id, startBeat: 12.5 }])
  })

  it('setActiveSceneIndex is delayed to the next strict beat boundary', () => {
    h.rt.time = { ...h.rt.time, bpm: 60, beats: 0 } // exactly on a beat -> a full beat (1000 ms) away
    const before = h.control().visual.active
    fire({ type: 'setActiveSceneIndex', sceneType: 'visual', index: 2 })
    vi.advanceTimersByTime(999)
    expect(h.control().visual.active).toBe(before)
    vi.advanceTimersByTime(2)
    expect(h.control().visual.active).toBe(h.control().visual.ids[2])
  })

  it('pending scene switches are per scene type, and the newest one wins', () => {
    fire({ type: 'setActiveSceneIndex', sceneType: 'visual', index: 1 })
    fire({ type: 'setActiveSceneIndex', sceneType: 'visual', index: 2 })
    vi.advanceTimersByTime(600)
    expect(h.control().visual.active).toBe(h.control().visual.ids[2])
  })

  it('slider-style actions are ignored by the button path', () => {
    fire({ type: 'setMaster' })
    expect(h.dispatched).toEqual([])
  })
})
