/**
 * Performance bank: pads and sliders an operator plays live. Locked, a pad
 * fires its routes on press and pulses back to 0 after 120 ms WITHOUT undoing
 * what it wrote; sliders follow the pointer and must let go when the touch is
 * cancelled. Unlocked (edit mode) the same controls are dragged around the grid
 * instead of fired.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { act, fireEvent, screen } from '@testing-library/react'
import { renderWithProviders } from 'test/helpers/renderWithProviders'
import {
  installDomStubs,
  mockElementRect,
  pointerCancel,
  pointerDown,
  pointerMove,
  pointerUp,
} from 'test/helpers/rendererDom'
import PerformanceCanvas from './PerformanceCanvas'
import { createReduxStore, type ReduxStore } from '../redux/store'
import {
  addPerformanceControl,
  addPerformanceRoute,
  renamePerformanceControl,
  setMaster,
  setPerformanceEditUnlocked,
} from '../redux/controlSlice'
import type { MidiAction } from '../redux/deviceState'

interface Setup {
  store: ReduxStore
  ids: string[]
}

/** Bank with controls `[kind, label, route?]`, locked for performance. */
function bank(
  controls: Array<['pad' | 'slider', string, MidiAction?]>,
  { unlocked = false }: { unlocked?: boolean } = {}
): Setup {
  const store = createReduxStore()
  store.dispatch(setPerformanceEditUnlocked(true))
  for (const [kind] of controls) store.dispatch(addPerformanceControl({ kind }))
  const ids = store.getState().control.present.performance.order
  controls.forEach(([, label, route], i) => {
    if (route) store.dispatch(addPerformanceRoute({ controlId: ids[i], action: route }))
    store.dispatch(renamePerformanceControl({ id: ids[i], label }))
  })
  store.dispatch(setPerformanceEditUnlocked(unlocked))
  return { store, ids }
}

const control = (s: Setup, i = 0) =>
  s.store.getState().control.present.performance.controls[s.ids[i]]
const present = (s: Setup) => s.store.getState().control.present

function sliderSurface(name: string) {
  const slider = screen.getByRole('slider', { name })
  const surface = slider.firstElementChild
  if (!(surface instanceof HTMLElement)) throw new Error('no drag surface')
  return surface
}

beforeEach(() => {
  installDomStubs()
  mockElementRect({ left: 0, top: 0, width: 40, height: 200 })
})

describe('PerformanceCanvas: pads (locked)', () => {
  it('pressing a pad fires its destination, then pulses back without undoing it', async () => {
    vi.useFakeTimers()
    const s = bank([['pad', 'Go', { type: 'setMaster' }]])
    s.store.dispatch(setMaster(0.3))
    const { user } = renderWithProviders(<PerformanceCanvas />, { store: s.store })

    await user.click(screen.getByRole('button', { name: 'Go' }))
    expect(control(s).value).toBe(1)
    expect(present(s).master).toBe(1)

    await act(async () => {
      await vi.advanceTimersByTimeAsync(119)
    })
    expect(control(s).value).toBe(1)

    await act(async () => {
      await vi.advanceTimersByTimeAsync(2)
    })
    // The pad itself returns to 0 (MIDI note / OSC out follow)...
    expect(control(s).value).toBe(0)
    // ...but master stays where the press put it. It must not be zeroed.
    expect(present(s).master).toBe(1)
  })

  it('a pad routed to a base parameter keeps that parameter after the reset', async () => {
    vi.useFakeTimers()
    const s = bank([['pad', 'Flash', { type: 'setBaseParam', paramKey: 'brightness', splitIndex: 0 }]])
    const { user } = renderWithProviders(<PerformanceCanvas />, { store: s.store })
    const split = () => present(s).light.byId[present(s).light.active].splitScenes[0].baseParams

    await user.click(screen.getByRole('button', { name: 'Flash' }))
    expect(split().brightness).toBe(1)
    await act(async () => {
      await vi.advanceTimersByTimeAsync(200)
    })
    expect(control(s).value).toBe(0)
    expect(split().brightness).toBe(1)
  })

  it('a pad routed to Blackout toggles blackout', async () => {
    const s = bank([['pad', 'Dark', { type: 'toggleBlackout' }]])
    const { user } = renderWithProviders(<PerformanceCanvas />, { store: s.store })
    await user.click(screen.getByRole('button', { name: 'Dark' }))
    expect(s.store.getState().gui.blackout).toBe(true)
  })

  it('a pad can be pressed from the keyboard', async () => {
    const s = bank([['pad', 'Go', { type: 'setMaster' }]])
    s.store.dispatch(setMaster(0))
    const { user } = renderWithProviders(<PerformanceCanvas />, { store: s.store })
    screen.getByRole('button', { name: 'Go' }).focus()
    await user.keyboard('{Enter}')
    expect(present(s).master).toBe(1)
  })

  it('rapid re-presses restart the 120 ms pulse instead of stacking resets', async () => {
    vi.useFakeTimers()
    const s = bank([['pad', 'Go']])
    const { user } = renderWithProviders(<PerformanceCanvas />, { store: s.store })
    const pad = screen.getByRole('button', { name: 'Go' })

    await user.click(pad)
    await act(async () => {
      await vi.advanceTimersByTimeAsync(100)
    })
    await user.click(pad)
    await act(async () => {
      await vi.advanceTimersByTimeAsync(100)
    })
    // 200 ms after the first press but only 100 ms after the second.
    expect(control(s).value).toBe(1)
    await act(async () => {
      await vi.advanceTimersByTimeAsync(30)
    })
    expect(control(s).value).toBe(0)
  })

  it('a pad press does nothing to a pad with no destination except pulse', async () => {
    const s = bank([['pad', 'Go']])
    const { user } = renderWithProviders(<PerformanceCanvas />, { store: s.store })
    const before = present(s).master
    await user.click(screen.getByRole('button', { name: 'Go' }))
    expect(present(s).master).toBe(before)
    expect(s.store.getState().gui.blackout).toBe(false)
  })

  it('pressing a pad while Edit is unlocked selects it instead of firing it', async () => {
    const s = bank([['pad', 'Go', { type: 'setMaster' }]], { unlocked: true })
    s.store.dispatch(setMaster(0.2))
    const { user } = renderWithProviders(<PerformanceCanvas />, { store: s.store })
    await user.click(screen.getByRole('button', { name: 'Go' }))
    expect(present(s).master).toBe(0.2)
    expect(control(s).value).toBe(0)
  })
})

describe('PerformanceCanvas: sliders', () => {
  it('dragging a slider writes its value and applies the destination', () => {
    const s = bank([['slider', 'Fader', { type: 'setMaster' }]])
    renderWithProviders(<PerformanceCanvas />, { store: s.store })

    pointerDown(sliderSurface('Fader'), { x: 20, y: 50 }) // 75%
    expect(control(s).value).toBeCloseTo(0.75, 5)
    expect(present(s).master).toBeCloseTo(0.75, 5)

    pointerMove({ x: 20, y: -300 })
    expect(control(s).value).toBe(1)
    pointerMove({ x: 20, y: 900 })
    expect(control(s).value).toBe(0)
    expect(present(s).master).toBe(0)
    pointerUp({ x: 20, y: 900 })
  })

  it('pointercancel releases the slider; later moves do not drag it', () => {
    const s = bank([['slider', 'Fader', { type: 'setMaster' }]])
    renderWithProviders(<PerformanceCanvas />, { store: s.store })
    pointerDown(sliderSurface('Fader'), { x: 20, y: 100 })
    pointerCancel({ x: 20, y: 100 })
    pointerMove({ x: 20, y: 0 })
    expect(control(s).value).toBeCloseTo(0.5, 5)
    expect(present(s).master).toBeCloseTo(0.5, 5)
  })

  it('two sliders can be held by two fingers at once, each following its own pointer', () => {
    const s = bank([
      ['slider', 'Fader A', { type: 'setMaster' }],
      ['slider', 'Fader B', { type: 'setAutoSceneBombacity' }],
    ])
    renderWithProviders(<PerformanceCanvas />, { store: s.store })

    pointerDown(sliderSurface('Fader A'), { x: 20, y: 100 }, 1)
    pointerDown(sliderSurface('Fader B'), { x: 20, y: 100 }, 2)

    pointerMove({ x: 20, y: 20 }, 1) // A -> 0.9
    pointerMove({ x: 20, y: 180 }, 2) // B -> 0.1
    expect(control(s, 0).value).toBeCloseTo(0.9, 5)
    expect(control(s, 1).value).toBeCloseTo(0.1, 5)
    expect(present(s).master).toBeCloseTo(0.9, 5)
    expect(present(s).light.auto.epicness).toBeCloseTo(0.1, 5)

    // Lifting one finger leaves the other still dragging.
    pointerUp({ x: 20, y: 20 }, 1)
    pointerMove({ x: 20, y: 100 }, 2)
    expect(control(s, 1).value).toBeCloseTo(0.5, 5)
    expect(control(s, 0).value).toBeCloseTo(0.9, 5)
    pointerCancel({}, 2)
  })

  it('moving a slider routed to master leaves blackout alone', () => {
    const s = bank([['slider', 'Fader', { type: 'setMaster' }]])
    renderWithProviders(<PerformanceCanvas />, { store: s.store })
    pointerDown(sliderSurface('Fader'), { x: 20, y: 100 })
    pointerUp({ x: 20, y: 100 })
    expect(s.store.getState().gui.blackout).toBe(false)
  })
})

describe('PerformanceCanvas: edit mode', () => {
  it('Edit toggle unlocks and locks the bank', async () => {
    const s = bank([['pad', 'Go']])
    const { user } = renderWithProviders(<PerformanceCanvas />, { store: s.store })
    expect(screen.queryByRole('button', { name: 'Add Pad' })).not.toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Locked' }))
    expect(present(s).performance.editUnlocked).toBe(true)
    expect(screen.getByRole('button', { name: 'Add Pad' })).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Unlocked' }))
    expect(present(s).performance.editUnlocked).toBe(false)
  })

  it('Add Pad / Add Slider add controls only while unlocked', async () => {
    const s = bank([], { unlocked: true })
    const { user } = renderWithProviders(<PerformanceCanvas />, { store: s.store })
    await user.click(screen.getByRole('button', { name: 'Add Pad' }))
    await user.click(screen.getByRole('button', { name: 'Add Slider' }))
    expect(present(s).performance.order).toHaveLength(2)
  })

  // A pad with a destination shows a route chip (title = the destination name)
  // next to its button. Pointer-downs on the button itself are ignored by the
  // card (it is a button), so drag from the chip, which bubbles to the card.
  const GRAB = { type: 'setMaster' } as const
  function grab() {
    return screen.getByTitle('Master')
  }

  it('dragging a pad on the grid moves it by whole cells', () => {
    const s = bank([['pad', 'Go', GRAB]], { unlocked: true })
    renderWithProviders(<PerformanceCanvas />, { store: s.store })
    const startX = control(s).grid.x
    const c = grab()

    // No layout in jsdom: cells are the 72px + 10px gap defaults, so 2 cells = 164px.
    fireEvent.pointerDown(c, { clientX: 0, clientY: 0, pointerId: 1, button: 0 })
    fireEvent.pointerMove(c, { clientX: 164, clientY: 0, pointerId: 1 })
    fireEvent.pointerUp(c, { clientX: 164, clientY: 0, pointerId: 1 })

    expect(control(s).grid.x).toBe(startX + 2)
  })

  it('release stops a grid drag', () => {
    const s = bank([['pad', 'Go', GRAB]], { unlocked: true })
    renderWithProviders(<PerformanceCanvas />, { store: s.store })
    const c = grab()
    fireEvent.pointerDown(c, { clientX: 0, clientY: 0, pointerId: 1, button: 0 })
    fireEvent.pointerUp(c, { clientX: 0, clientY: 0, pointerId: 1 })
    const x = control(s).grid.x
    fireEvent.pointerMove(c, { clientX: 400, clientY: 0, pointerId: 1 })
    expect(control(s).grid.x).toBe(x)
  })

  // The card clears its drag origin on pointerup only. After a pointercancel
  // (touch taken over by scrolling, palm rejection, alert) the origin stays, so
  // the next pointermove over the card keeps dragging the control with no
  // button down. See docs/testing/findings/U6.md.
  it.fails('BUG-U6-02: pointercancel ends a grid drag', () => {
    const s = bank([['pad', 'Go', GRAB]], { unlocked: true })
    renderWithProviders(<PerformanceCanvas />, { store: s.store })
    const c = grab()
    fireEvent.pointerDown(c, { clientX: 0, clientY: 0, pointerId: 1, button: 0 })
    fireEvent.pointerCancel(c, { pointerId: 1 })
    const x = control(s).grid.x
    fireEvent.pointerMove(c, { clientX: 400, clientY: 0, pointerId: 1 })
    expect(control(s).grid.x).toBe(x)
  })
})
