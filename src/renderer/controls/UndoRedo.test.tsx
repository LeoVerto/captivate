/**
 * SAFE-2 (docs/testing/SAFETY-SPEC.md): an operator who reaches for Undo
 * during a show to revert an *edit* must not change what the audience sees.
 * Undo/redo may revert scene content, but never master, blackout, E-STOP,
 * atmospherics armed/allowPyro or the active scene. Undo history is capped.
 * The reducer-level cases (arm/pyro, active scene, history cap, live changes
 * recorded as steps) live in U5's suite; this file keeps the UI cases.
 *
 * The same dispatches arrive from the Edit menu accelerator
 * (src/renderer/index.tsx: command 'undo' -> undoAction(getUndoGroup(state))),
 * MIDI, OSC and remote, so driving the real buttons covers the path.
 */
import { describe, expect, it } from 'vitest'
import { act, screen } from '@testing-library/react'
import { renderWithProviders } from 'test/helpers/renderWithProviders'
import UndoRedo, { getUndoGroup, redoAction, undoAction } from './UndoRedo'
import { createReduxStore, type ReduxStore } from '../redux/store'
import { setActivePage, setBlackout } from '../redux/guiSlice'
import {
  setActiveSceneName,
  setAtmosEStop,
  setMaster,
} from '../redux/controlSlice'

const control = (store: ReduxStore) => store.getState().control.present
const sceneName = (store: ReduxStore) => control(store).light.byId[control(store).light.active].name
const rename = (store: ReduxStore, val: string) =>
  store.dispatch(setActiveSceneName({ sceneType: 'light', val }))
const atmos = (store: ReduxStore) => control(store).device.connectionSettings.atmos

function undoButton() {
  return screen.getByRole('button', { name: 'Undo' })
}
function redoButton() {
  return screen.getByRole('button', { name: 'Redo' })
}

function setup(page: 'Modulation' | 'Universe' | 'Mixer' = 'Modulation') {
  const store = createReduxStore()
  store.dispatch(setActivePage(page))
  rename(store, 'Original')
  const view = renderWithProviders(<UndoRedo />, { store })
  return view
}

describe('UndoRedo: reverting edits', () => {
  it('Undo is disabled until there is something to undo', () => {
    const store = createReduxStore()
    renderWithProviders(<UndoRedo />, { store })
    expect(undoButton()).toBeDisabled()
    expect(redoButton()).toBeDisabled()
  })

  it('Undo reverts the last scene edit and Redo re-applies it', async () => {
    const { store, user } = setup()
    act(() => {
      rename(store, 'Edited')
    })
    expect(sceneName(store)).toBe('Edited')

    await user.click(undoButton())
    expect(sceneName(store)).toBe('Original')
    expect(redoButton()).toBeEnabled()

    await user.click(redoButton())
    expect(sceneName(store)).toBe('Edited')
  })

  it('renders nothing on pages that have no undo history (e.g. Mixer)', () => {
    setup('Mixer')
    expect(screen.queryAllByRole('button')).toHaveLength(0)
  })

  it('picks the dmx group on Universe and Movers, control on Modulation', () => {
    const store = createReduxStore()
    store.dispatch(setActivePage('Universe'))
    expect(getUndoGroup(store.getState())).toBe('dmx')
    store.dispatch(setActivePage('Movers'))
    expect(getUndoGroup(store.getState())).toBe('dmx')
    store.dispatch(setActivePage('Modulation'))
    expect(getUndoGroup(store.getState())).toBe('control')
    store.dispatch(setActivePage('Mixer'))
    expect(getUndoGroup(store.getState())).toBeNull()
  })

  it('undoAction targets the group-specific action type', () => {
    expect(undoAction('control').type).toBe('CONTROL_UNDO')
    expect(undoAction('dmx').type).toBe('DMX_UNDO')
  })
})

describe('UndoRedo: live state (SAFE-2, BUG-S1)', () => {
  it('blackout is not part of undo history', async () => {
    const { store, user } = setup()
    act(() => {
      rename(store, 'Edited')
      store.dispatch(setBlackout(true))
    })
    await user.click(undoButton())
    expect(sceneName(store)).toBe('Original')
    expect(store.getState().gui.blackout).toBe(true)
  })

  it('undoing on the dmx (Universe) page never touches live control state', async () => {
    const { store, user } = setup('Universe')
    act(() => {
      store.dispatch(setMaster(0.3))
      store.dispatch(setAtmosEStop(true))
    })
    // dmx history is empty here, so Undo is disabled; force the action anyway,
    // as MIDI / remote / the menu accelerator could.
    act(() => {
      store.dispatch(undoAction('dmx'))
    })
    expect(control(store).master).toBe(0.3)
    expect(atmos(store).emergencyStop).toBe(true)
    void user
  })

  it.fails('BUG-S1: undo after an edit and a master move reverts the edit, not the master', async () => {
    const { store, user } = setup()
    act(() => {
      rename(store, 'Edited')
      store.dispatch(setMaster(0.2))
    })
    await user.click(undoButton())
    expect(control(store).master).toBe(0.2)
    expect(sceneName(store)).toBe('Original')
  })

  it.fails('BUG-S1: undo never clears an engaged E-STOP', async () => {
    const { store, user } = setup()
    act(() => {
      rename(store, 'Edited')
      store.dispatch(setAtmosEStop(true))
    })
    await user.click(undoButton())
    expect(atmos(store).emergencyStop).toBe(true)
  })

  it.fails('BUG-S1: a live change between undo and redo neither blocks redo nor is rewound by it', () => {
    const { store } = setup()
    act(() => {
      rename(store, 'Edited')
    })
    act(() => {
      store.dispatch(undoAction('control'))
      store.dispatch(setMaster(0.5)) // operator rides the master meanwhile
      store.dispatch(redoAction('control'))
    })
    expect(sceneName(store)).toBe('Edited')
    expect(control(store).master).toBe(0.5)
  })

})
