/**
 * Render a renderer component inside the same providers as src/renderer/index.tsx:
 * UI store Provider, realtime store Provider (custom context) and AppThemeShell
 * (styled-components + MUI theme). Each call builds FRESH stores, so tests do
 * not share state through the app singletons.
 *
 *   const { store, user, getByRole } = renderWithProviders(<ToggleButton … />)
 *   await user.click(getByRole('button'))
 *   expect(store.getState().gui.blackout).toBe(true)
 */
import React from 'react'
import { render, type RenderOptions, type RenderResult } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { vi } from 'vitest'
import { Provider } from 'react-redux'
import {
  createReduxStore,
  type ReduxState,
  type ReduxStore,
} from 'renderer/redux/store'
import {
  createRealtimeStore,
  realtimeContext,
  type RealtimeState,
  type RealtimeStore,
} from 'renderer/redux/realtimeStore'
import AppThemeShell from 'renderer/AppThemeShell'

export interface RenderWithProvidersOptions extends Omit<RenderOptions, 'wrapper'> {
  /** Initial UI store state (full ReduxState). Ignored when `store` is given. */
  preloadedState?: ReduxState
  /** Initial realtime state. Ignored when `realtimeStore` is given. */
  realtimeState?: RealtimeState
  store?: ReduxStore
  realtimeStore?: RealtimeStore
  /** Skip AppThemeShell (styled-components/MUI themes). Default false. */
  withoutTheme?: boolean
}

export interface RenderWithProvidersResult extends RenderResult {
  store: ReduxStore
  realtimeStore: RealtimeStore
  user: ReturnType<typeof userEvent.setup>
}

export function renderWithProviders(
  ui: React.ReactElement,
  options: RenderWithProvidersOptions = {}
): RenderWithProvidersResult {
  const {
    preloadedState,
    realtimeState,
    store = createReduxStore(preloadedState),
    realtimeStore = createRealtimeStore(realtimeState),
    withoutTheme = false,
    ...renderOptions
  } = options

  function Wrapper({ children }: { children: React.ReactNode }) {
    return (
      <Provider store={store}>
        <Provider store={realtimeStore} context={realtimeContext}>
          {withoutTheme ? children : <AppThemeShell>{children}</AppThemeShell>}
        </Provider>
      </Provider>
    )
  }

  // user-event waits on setTimeout between steps; under vi.useFakeTimers() it
  // must advance the fake clock itself (a no-op with real timers).
  const user = userEvent.setup({
    advanceTimers: (ms) => {
      if (vi.isFakeTimers()) vi.advanceTimersByTime(ms)
    },
  })
  const result = render(ui, { wrapper: Wrapper, ...renderOptions })
  return { ...result, store, realtimeStore, user }
}
