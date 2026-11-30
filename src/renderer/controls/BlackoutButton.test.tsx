/**
 * Blackout is the operator's panic button: one click must darken everything and
 * a second must restore it. The visual state has to follow the store, because
 * blackout can also be toggled by MIDI, keyboard and remote.
 */
import { describe, expect, it } from 'vitest'
import { act, screen } from '@testing-library/react'
import { renderWithProviders } from 'test/helpers/renderWithProviders'
import BlackoutButton from './BlackoutButton'
import { setBlackout } from '../redux/guiSlice'
import { createReduxStore } from '../redux/store'

describe('BlackoutButton', () => {
  it('is reachable by name and starts with blackout off', () => {
    const { store } = renderWithProviders(<BlackoutButton />)
    expect(screen.getByRole('button', { name: /blackout/i })).toBeInTheDocument()
    expect(store.getState().gui.blackout).toBe(false)
  })

  it('click engages blackout, a second click releases it', async () => {
    const { store, user } = renderWithProviders(<BlackoutButton />)
    const button = screen.getByRole('button', { name: /blackout/i })

    await user.click(button)
    expect(store.getState().gui.blackout).toBe(true)

    await user.click(button)
    expect(store.getState().gui.blackout).toBe(false)
  })

  it('can be operated from the keyboard (Tab to focus, Space/Enter to toggle)', async () => {
    const { store, user } = renderWithProviders(<BlackoutButton />)
    await user.tab()
    expect(screen.getByRole('button', { name: /blackout/i })).toHaveFocus()

    await user.keyboard(' ')
    expect(store.getState().gui.blackout).toBe(true)
    await user.keyboard('{Enter}')
    expect(store.getState().gui.blackout).toBe(false)
  })

  it('follows blackout changes made elsewhere (MIDI, shortcut, remote)', () => {
    const { store } = renderWithProviders(<BlackoutButton />)
    const button = screen.getByRole('button', { name: /blackout/i })
    const idleBackground = getComputedStyle(button).background

    act(() => {
      store.dispatch(setBlackout(true))
    })
    // Active state is styled differently from idle (the flash animation, the
    // red gradient): asserting the style changed, not its exact colour.
    expect(getComputedStyle(button).background).not.toBe(idleBackground)

    act(() => {
      store.dispatch(setBlackout(false))
    })
    expect(getComputedStyle(button).background).toBe(idleBackground)
  })

  it('releases blackout when clicked while already blacked out', async () => {
    const store = createReduxStore()
    store.dispatch(setBlackout(true))
    const { user } = renderWithProviders(<BlackoutButton />, { store })

    await user.click(screen.getByRole('button', { name: /blackout/i }))
    expect(store.getState().gui.blackout).toBe(false)
  })
})
