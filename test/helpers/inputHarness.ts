/**
 * Harness for MIDI / OSC / keyboard input tests: a real UI store, a recording
 * dispatch, and the setTempo / tapTempo callbacks the engine passes in.
 *
 *   const h = inputHarness()
 *   h.bindSlider('0cc7', { type: 'setMaster' })
 *   handleMessage({ type: 'CC', channel: 0, number: 7, value: 127 }, h.state(), h.rt, h.setTempo, h.dispatch, h.tapTempo)
 *   expect(h.control().master).toBe(1)
 */
import { vi } from 'vitest'
import type { AnyAction } from '@reduxjs/toolkit'
import {
  createReduxStore,
  getCleanReduxState,
  resetState,
} from '../../src/renderer/redux/store'
import initState from '../../src/renderer/redux/initState'
import {
  midiSetButtonAction,
  midiSetSliderAction,
} from '../../src/renderer/redux/controlSlice'
import {
  initSliderOptions,
  type MidiAction,
  type SliderControlOptions,
} from '../../src/renderer/redux/deviceState'
import {
  initRealtimeState,
  type RealtimeState,
} from '../../src/renderer/redux/realtimeStore'

export function inputHarness() {
  const store = createReduxStore()
  store.dispatch(resetState(initState()))
  const dispatched: AnyAction[] = []
  const rt: RealtimeState = initRealtimeState()
  const setTempo = vi.fn<(bpm: number) => void>()
  const tapTempo = vi.fn<() => void>()
  const dispatch = (action: AnyAction) => {
    dispatched.push(action)
    store.dispatch(action)
  }
  return {
    store,
    rt,
    setTempo,
    tapTempo,
    dispatch,
    dispatched,
    state: () => getCleanReduxState(store.getState()),
    control: () => store.getState().control.present,
    gui: () => store.getState().gui,
    types: () => dispatched.map((a) => a.type),
    clear: () => {
      dispatched.length = 0
    },
    bindButton(inputID: string, action: MidiAction) {
      store.dispatch(midiSetButtonAction({ inputID, action }))
    },
    bindSlider(
      inputID: string,
      action: MidiAction,
      options?: SliderControlOptions | Partial<SliderControlOptions>,
      kind: 'cc' | 'note' = 'cc'
    ) {
      store.dispatch(
        midiSetSliderAction({
          inputID,
          action,
          options: {
            ...initSliderOptions(action, kind),
            ...(options ?? {}),
          } as SliderControlOptions,
        })
      )
    },
  }
}

export type InputHarness = ReturnType<typeof inputHarness>
