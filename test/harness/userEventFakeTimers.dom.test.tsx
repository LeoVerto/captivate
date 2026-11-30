/**
 * `await user.click()` used to hang forever under `vi.useFakeTimers()`: RTL's
 * asyncWrapper waits on a faked setTimeout(0). test/setup/dom.ts and
 * renderWithProviders now advance the fake clock for it.
 */
import { describe, expect, it, vi } from 'vitest'
import { screen } from '@testing-library/react'
import { renderWithProviders } from 'test/helpers/renderWithProviders'
import BlackoutButton from 'renderer/controls/BlackoutButton'

describe('user-event under fake timers', () => {
  it('clicks resolve and the app sees them', async () => {
    vi.useFakeTimers()
    const { user, store } = renderWithProviders(<BlackoutButton />)
    await user.click(screen.getByRole('button', { name: /blackout/i }))
    expect(store.getState().gui.blackout).toBe(true)
    await user.keyboard('{Enter}')
    expect(store.getState().gui.blackout).toBe(false)
  })

  it('still works with real timers', async () => {
    const { user, store } = renderWithProviders(<BlackoutButton />)
    await user.click(screen.getByRole('button', { name: /blackout/i }))
    expect(store.getState().gui.blackout).toBe(true)
  })
})
