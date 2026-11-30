import { describe, expect, it } from 'vitest'
import { act, screen } from '@testing-library/react'
import { renderWithProviders } from 'test/helpers/renderWithProviders'
import UndoRedo from './UndoRedo'
import { resetState } from '../redux/store'
import initState from '../redux/initState'
import { setActivePage } from '../redux/guiSlice'
import { setStageUnits } from '../redux/dmxSlice'

function renderOnPage(page: Parameters<typeof setActivePage>[0]) {
  const view = renderWithProviders(<UndoRedo />)
  act(() => {
    view.store.dispatch(resetState(initState()))
    view.store.dispatch(setActivePage(page))
  })
  return view
}

describe('<UndoRedo />', () => {
  it('renders nothing on pages with no undo group (e.g. Atmospherics, Mixer)', () => {
    const { container } = renderOnPage('Atmospherics')
    expect(container).toBeEmptyDOMElement()
    const mixer = renderOnPage('Mixer')
    expect(mixer.container).toBeEmptyDOMElement()
  })

  it('on the Universe page it drives the dmx history: disabled until an edit, then undoes it', async () => {
    const { store, user } = renderOnPage('Universe')
    const [undoButton, redoButton] = screen.getAllByRole('button')
    expect(undoButton).toBeDisabled()
    expect(redoButton).toBeDisabled()

    // The first change after reset-state is not recorded (redux-undo quirk), so make two.
    act(() => {
      store.dispatch(setStageUnits('m'))
      store.dispatch(setStageUnits('ft'))
    })
    expect(undoButton).toBeEnabled()
    await user.click(undoButton)
    expect(store.getState().dmx.present.stage.unit).toBe('m')
    expect(redoButton).toBeEnabled()
    await user.click(redoButton)
    expect(store.getState().dmx.present.stage.unit).toBe('ft')
  })

  it('on the Modulation page the buttons are bound to the control history (which today includes live state: BUG-S1)', () => {
    const { store } = renderOnPage('Modulation')
    expect(screen.getAllByRole('button')).toHaveLength(2)
    expect(store.getState().control.past).toHaveLength(0)
  })
})
