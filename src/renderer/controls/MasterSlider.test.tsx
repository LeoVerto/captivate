/**
 * The master fader scales every output. Dragging must write a value in 0..1,
 * the readout and fader cap must follow the store, and a drag that leaves the
 * track or is interrupted must not leave the master at a stale or invalid value.
 */
import { beforeEach, describe, expect, it } from 'vitest'
import { act, screen } from '@testing-library/react'
import { renderWithProviders } from 'test/helpers/renderWithProviders'
import {
  installDomStubs,
  mockElementRect,
  pointerCancel,
  pointerDown,
  pointerMove,
  pointerUp,
} from 'test/helpers/rendererDom'
import MasterSlider from './MasterSlider'
import { setMaster } from '../redux/controlSlice'

// A 200px-tall fader: y=0 is the top (master 1), y=200 the bottom (master 0).
const TRACK = { left: 0, top: 0, width: 40, height: 200 }

function dragSurface() {
  const slider = screen.getByRole('slider', { name: 'Master output intensity' })
  const surface = slider.firstElementChild
  if (!(surface instanceof HTMLElement)) throw new Error('no drag surface')
  return surface
}

beforeEach(() => {
  installDomStubs()
  mockElementRect(TRACK)
})

describe('MasterSlider', () => {
  it('shows the stored master as a percentage', () => {
    const { store } = renderWithProviders(<MasterSlider />)
    expect(screen.getByText('MASTER')).toBeInTheDocument()
    // Default master is full.
    expect(store.getState().control.present.master).toBe(1)
    expect(screen.getByText('100%')).toBeInTheDocument()
  })

  it('follows master changes made elsewhere (MIDI, remote, performance slider)', () => {
    const { store } = renderWithProviders(<MasterSlider />)
    act(() => {
      store.dispatch(setMaster(0.25))
    })
    expect(screen.getByText('25%')).toBeInTheDocument()
    act(() => {
      store.dispatch(setMaster(0))
    })
    expect(screen.getByText('0%')).toBeInTheDocument()
  })

  it('pressing on the track sets master from the pointer position', () => {
    const { store } = renderWithProviders(<MasterSlider />)
    pointerDown(dragSurface(), { x: 20, y: 50 }) // 25% from the top = 75%
    expect(store.getState().control.present.master).toBeCloseTo(0.75, 5)
    expect(screen.getByText('75%')).toBeInTheDocument()
    pointerUp({ x: 20, y: 50 })
  })

  it('dragging up and down tracks the pointer', () => {
    const { store } = renderWithProviders(<MasterSlider />)
    pointerDown(dragSurface(), { x: 20, y: 100 })
    expect(store.getState().control.present.master).toBeCloseTo(0.5, 5)

    pointerMove({ x: 20, y: 20 })
    expect(store.getState().control.present.master).toBeCloseTo(0.9, 5)

    pointerMove({ x: 20, y: 160 })
    expect(store.getState().control.present.master).toBeCloseTo(0.2, 5)

    pointerUp({ x: 20, y: 160 })
    expect(store.getState().control.present.master).toBeCloseTo(0.2, 5)
  })

  it('clamps to 0..1 when the pointer leaves the track', () => {
    const { store } = renderWithProviders(<MasterSlider />)
    pointerDown(dragSurface(), { x: 20, y: 100 })

    pointerMove({ x: 20, y: -500 })
    expect(store.getState().control.present.master).toBe(1)

    pointerMove({ x: 20, y: 5000 })
    expect(store.getState().control.present.master).toBe(0)

    pointerUp({ x: 20, y: 0 })
  })

  // useDragMapped divides by the track size, so a collapsed (0px) track turns
  // the pointer position into NaN and the reducer stores it. NaN master is
  // read downstream as "full" (BUG-S5), so a degenerate layout must not be able
  // to write it. See docs/testing/findings/U6.md.
  it.fails('BUG-U6-01: a collapsed track never writes a non-finite master', () => {
    mockElementRect({ left: 0, top: 0, width: 0, height: 0 })
    const { store } = renderWithProviders(<MasterSlider />)
    pointerDown(dragSurface(), { x: 20, y: 100 })
    expect(Number.isFinite(store.getState().control.present.master)).toBe(true)
    pointerUp({ x: 20, y: 100 })
  })

  it('stops following the pointer after pointerup', () => {
    const { store } = renderWithProviders(<MasterSlider />)
    pointerDown(dragSurface(), { x: 20, y: 100 })
    pointerUp({ x: 20, y: 100 })
    pointerMove({ x: 20, y: 0 })
    expect(store.getState().control.present.master).toBeCloseTo(0.5, 5)
  })

  it('stops following the pointer after pointercancel (touch interrupted)', () => {
    const { store } = renderWithProviders(<MasterSlider />)
    pointerDown(dragSurface(), { x: 20, y: 100 })
    pointerCancel({ x: 20, y: 100 })
    pointerMove({ x: 20, y: 0 })
    expect(store.getState().control.present.master).toBeCloseTo(0.5, 5)
  })

  it('ignores a second finger while one is dragging', () => {
    const { store } = renderWithProviders(<MasterSlider />)
    pointerDown(dragSurface(), { x: 20, y: 100 }, 1)
    pointerMove({ x: 20, y: 0 }, 2)
    expect(store.getState().control.present.master).toBeCloseTo(0.5, 5)
    pointerUp({ x: 20, y: 100 }, 1)
  })

  it('does not react to the right mouse button', () => {
    const { store } = renderWithProviders(<MasterSlider />)
    const before = store.getState().control.present.master
    dragSurface().dispatchEvent(
      new PointerEvent('pointerdown', {
        bubbles: true,
        clientX: 20,
        clientY: 100,
        button: 2,
        pointerId: 1,
      })
    )
    expect(store.getState().control.present.master).toBe(before)
  })

  it('does not change blackout or atmospherics while the master moves', () => {
    const { store } = renderWithProviders(<MasterSlider />)
    const before = store.getState()
    pointerDown(dragSurface(), { x: 20, y: 100 })
    pointerUp({ x: 20, y: 100 })
    const after = store.getState()
    expect(after.gui.blackout).toBe(before.gui.blackout)
    expect(after.control.present.device.connectionSettings.atmos).toEqual(
      before.control.present.device.connectionSettings.atmos
    )
  })
})
