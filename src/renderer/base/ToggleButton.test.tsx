/**
 * Proof test for the jsdom project: a renderer component rendered inside the
 * app's store + theme providers via renderWithProviders.
 */
import { describe, expect, it, vi } from 'vitest'
import { screen } from '@testing-library/react'
import { renderWithProviders } from 'test/helpers/renderWithProviders'
import ToggleButton from './ToggleButton'

describe('ToggleButton', () => {
  it('renders with the app theme and reports clicks', async () => {
    const onClick = vi.fn()
    const { user, store } = renderWithProviders(
      <ToggleButton isEnabled={true} onClick={onClick}>
        Blackout
      </ToggleButton>
    )

    const button = screen.getByRole('button', { name: 'Blackout' })
    expect(button).toBeInTheDocument()
    expect(button).toHaveAttribute('title', 'Blackout')
    // Theme reached styled-components (enabled => bold).
    expect(getComputedStyle(button).fontWeight).toBe('700')

    await user.click(button)
    expect(onClick).toHaveBeenCalledTimes(1)
    // A fresh store per render, not the app singleton.
    expect(store.getState().gui).toBeDefined()
  })

  it('has a working jsdom localStorage (not Node 25 webstorage)', () => {
    localStorage.setItem('captivate-test', '1')
    expect(localStorage.getItem('captivate-test')).toBe('1')
    expect(localStorage).toBeInstanceOf(window.Storage)
  })
})
