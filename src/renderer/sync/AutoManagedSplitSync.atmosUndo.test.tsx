/**
 * Deleting an atmospherics fixture and undoing the delete (BUG-U8-07).
 *
 * Patched fixtures live in the `dmx` slice; each atmospherics fixture's
 * control config (enabled, trigger mode, threshold, pulse and interval
 * timings) lives in `control.device.connectionSettings.atmos.fixtures`, under
 * the separate `control` undo history. `AutoManagedSplitSync` (always mounted
 * in the main window) deletes the config of every fixture that is no longer
 * patched as soon as the fixture is removed.
 *
 * SAFE-2: undo reverts edits (patch included). Intended: removing a fixture
 * and pressing Undo on the Universe page (the DMX undo group) brings back the
 * fixture with its atmospherics config unchanged.
 *
 * Today the config is gone after the DMX undo; the engine then falls back to
 * `initAtmosFxtrControlConfig` (`enabled: true`, default threshold, trigger
 * mode and timings), so a unit the operator had disabled comes back enabled.
 * Only a `control` undo (offered on other pages, with the BUG-S1 side
 * effects) would restore it.
 */
import { beforeEach, describe, expect, it } from 'vitest'
import { act } from '@testing-library/react'
import { renderWithProviders } from 'test/helpers/renderWithProviders'
import { installDomStubs } from 'test/helpers/rendererDom'
import { storeFromProjectSave } from 'test/helpers/projectState'
import { buildDemoProject, DEMO_FIXTURE_IDS } from 'test/fixtures/buildDemoProject'
import AutoManagedSplitSync from './AutoManagedSplitSync'
import { ensureAtmosFxtrConfig, patchAtmosFxtr } from '../redux/controlSlice'
import { removeFixture, setStageUnits } from '../redux/dmxSlice'
import { setActivePage } from '../redux/guiSlice'
import { undoActionTypes, type ReduxStore } from '../redux/store'
import { getUndoGroup } from '../controls/UndoRedo'
import { initAtmosFxtrControlConfig } from '../../shared/atmospherics'

const demo = buildDemoProject()
const FOG = DEMO_FIXTURE_IDS.fog

const atmosConfig = (store: ReduxStore) =>
  store.getState().control.present.device.connectionSettings.atmos.fixtures[FOG]
const fogPatched = (store: ReduxStore) =>
  store.getState().dmx.present.universe.some((f) => f.id === FOG)

/** Demo project on the Universe page, with a customised config for the fog unit. */
function setup(): ReduxStore {
  const store = storeFromProjectSave(demo.projectSave)
  store.dispatch(setActivePage('Universe'))
  store.dispatch(ensureAtmosFxtrConfig(FOG))
  store.dispatch(
    patchAtmosFxtr({
      fixtureId: FOG,
      patch: { enabled: false, threshold: 0.8, triggerAction: 'latching', pulseMs: 400 },
    })
  )
  // redux-undo does not record the first change after a reset (BUG-U5-F4).
  store.dispatch(setStageUnits('m'))
  store.dispatch(setStageUnits('ft'))
  renderWithProviders(<AutoManagedSplitSync />, { store })
  return store
}

function removeFog(store: ReduxStore) {
  const index = store.getState().dmx.present.universe.findIndex((f) => f.id === FOG)
  expect(index).toBeGreaterThanOrEqual(0)
  act(() => {
    store.dispatch(removeFixture(index))
  })
}

beforeEach(() => {
  installDomStubs()
})

describe('atmospherics fixture removal', () => {
  it('the Universe page offers the DMX undo group', () => {
    const store = setup()
    expect(getUndoGroup(store.getState())).toBe('dmx')
  })

  it('keeps the config while the fixture stays patched', () => {
    const store = setup()
    expect(atmosConfig(store)).toMatchObject({ enabled: false, threshold: 0.8 })
  })

  it('removing the fixture drops its config, and a DMX undo brings the fixture back', () => {
    const store = setup()
    removeFog(store)
    expect(fogPatched(store)).toBe(false)
    expect(atmosConfig(store)).toBeUndefined()
    act(() => {
      store.dispatch({ type: undoActionTypes.dmx.undo })
    })
    expect(fogPatched(store)).toBe(true)
  })
})

describe('atmospherics config through delete + DMX undo (BUG-U8-07)', () => {
  it.fails('BUG-U8-07: a DMX undo of a fixture removal restores its atmospherics config', () => {
    const store = setup()
    const before = structuredClone(atmosConfig(store))
    removeFog(store)
    act(() => {
      store.dispatch({ type: undoActionTypes.dmx.undo })
    })
    expect(fogPatched(store)).toBe(true)
    expect(atmosConfig(store)).toEqual(before)
  })

  it.fails('BUG-U8-07: a unit disabled before the delete is still disabled for the engine after the DMX undo', () => {
    const store = setup()
    removeFog(store)
    act(() => {
      store.dispatch({ type: undoActionTypes.dmx.undo })
    })
    // AtmosphericsOutputManager reads a missing config as the defaults.
    const seenByEngine = atmosConfig(store) ?? initAtmosFxtrControlConfig(FOG)
    expect(seenByEngine.enabled).toBe(false)
  })
})
