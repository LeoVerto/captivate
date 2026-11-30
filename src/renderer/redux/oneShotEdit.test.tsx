/**
 * One-Shots editor target (BUG-U8-01).
 *
 * The scene reducers write through `modifyActiveLightScene`, which reads a
 * module global (`currentOneShotEditCapture()`). `OneShotEditProvider` sets
 * that global during render while the One-Shots editor is mounted. The reducer
 * outcome therefore depends on what the UI has mounted, not on the action.
 *
 * Intended: a scene-edit action that does not say it targets a one-shot edits
 * the live scene, whoever dispatched it. Main sends MIDI and OSC mappings
 * (`handleMidi.ts` / `handleOsc.ts`: `setBaseParams`, `setModulation`, "active
 * light scene only"), remote-client actions and other windows' actions to the
 * primary window, which applies them with a plain `store.dispatch(action)`
 * (`index.tsx`, `on_dispatch`). Those actions carry nothing that tells them
 * apart from the editor's own edits today. The editor's own writes should name their target
 * in the action (payload or `meta`), so the reducer stays a pure function of
 * (state, action).
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { act } from '@testing-library/react'
import { renderWithProviders } from 'test/helpers/renderWithProviders'
import { createReduxStore, type ReduxStore } from './store'
import reducer, { addOneShot, setBaseParams } from './controlSlice'
import {
  OneShotEditProvider,
  currentOneShotEditCapture,
  setOneShotEditCapture,
} from './oneShotEdit'

const EDIT = setBaseParams({ params: { brightness: 0.123 }, splitIndex: 0 })

function storeWithOneShot(): { store: ReduxStore; shotId: string } {
  const store = createReduxStore()
  store.dispatch(addOneShot())
  const shotId = store.getState().control.present.oneShots.editingId
  if (!shotId) throw new Error('addOneShot did not select the new one-shot')
  return { store, shotId }
}

const control = (store: ReduxStore) => store.getState().control.present
const liveBrightness = (store: ReduxStore) => {
  const light = control(store).light
  return light.byId[light.active].splitScenes[0].baseParams.brightness
}
const shotBrightness = (store: ReduxStore, id: string) =>
  control(store).oneShots.byId[id].splitScenes[0].baseParams.brightness

afterEach(() => {
  setOneShotEditCapture(null)
})

describe('scene edits with no One-Shots editor mounted', () => {
  it('setBaseParams edits the live scene', () => {
    const { store, shotId } = storeWithOneShot()
    store.dispatch(EDIT)
    expect(liveBrightness(store)).toBe(0.123)
    expect(shotBrightness(store, shotId)).toBeUndefined()
  })

  it('the editor capture is cleared when the editor unmounts', () => {
    const { store, shotId } = storeWithOneShot()
    const view = renderWithProviders(
      <OneShotEditProvider id={shotId}>
        <div />
      </OneShotEditProvider>,
      { store }
    )
    expect(currentOneShotEditCapture()).toBe(shotId)
    view.unmount()
    expect(currentOneShotEditCapture()).toBeNull()
  })
})

describe('scene edits while the One-Shots editor is open (BUG-U8-01)', () => {
  it.fails('BUG-U8-01: a scene edit applied from main (MIDI, OSC, remote, other window) lands on the live scene, not on the one-shot being edited', () => {
    const { store, shotId } = storeWithOneShot()
    renderWithProviders(
      <OneShotEditProvider id={shotId}>
        <div />
      </OneShotEditProvider>,
      { store }
    )
    // What `on_dispatch` does with an action main forwards (MIDI, OSC, remote).
    act(() => {
      store.dispatch(EDIT)
    })
    expect(shotBrightness(store, shotId)).toBeUndefined()
    expect(liveBrightness(store)).toBe(0.123)
  })

  it.fails('BUG-U8-01: the control reducer gives the same result for the same (state, action) whatever the UI has mounted', () => {
    const { store, shotId } = storeWithOneShot()
    const state = control(store)
    const withoutEditor = reducer(state, EDIT)
    setOneShotEditCapture(shotId)
    const withEditor = reducer(state, EDIT)
    expect(withEditor).toEqual(withoutEditor)
  })

  it.fails('BUG-U8-01: an editor render that never commits (a child throws) leaves no capture behind', () => {
    const { store, shotId } = storeWithOneShot()
    function Boom(): never {
      throw new Error('editor child failed')
    }
    // React reports the render error to console.error and to window 'error'
    // (jsdom prints the latter unless it is cancelled).
    const quiet = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    const cancel = (ev: ErrorEvent) => ev.preventDefault()
    window.addEventListener('error', cancel)
    try {
      expect(() =>
        renderWithProviders(
          <OneShotEditProvider id={shotId}>
            <Boom />
          </OneShotEditProvider>,
          { store }
        )
      ).toThrow('editor child failed')
    } finally {
      window.removeEventListener('error', cancel)
      quiet.mockRestore()
    }
    // Nothing is mounted now, so a scene edit must reach the live scene.
    store.dispatch(EDIT)
    expect(liveBrightness(store)).toBe(0.123)
    expect(shotBrightness(store, shotId)).toBeUndefined()
  })
})
