/**
 * Atmospherics page: the E-STOP, the arm toggle and Allow Pyro are the only
 * things between a lighting operator and a fog/pyro device. These tests drive
 * the page the way the operator does and check the store (what main will see)
 * and the screen (what the operator sees).
 */
import { beforeEach, describe, expect, it } from 'vitest'
import { act, screen, within } from '@testing-library/react'
import { renderWithProviders } from 'test/helpers/renderWithProviders'
import { installDomStubs } from 'test/helpers/rendererDom'
import { storeFromProjectSave } from 'test/helpers/projectState'
import { buildDemoProject, DEMO_FIXTURE_IDS } from 'test/fixtures/buildDemoProject'
import AtmosphericsPage from './Atmospherics'
import { createReduxStore, getCleanReduxState, type ReduxStore } from '../redux/store'
import { createRealtimeStore, initRealtimeState, update } from '../redux/realtimeStore'
import { setAtmosEStop } from '../redux/controlSlice'
import type { AtmosRunFxtrState, AtmosRunState } from '../../shared/atmospherics'

const FOG = DEMO_FIXTURE_IDS.fog

function demoStore(): ReduxStore {
  return storeFromProjectSave(buildDemoProject().projectSave)
}

const atmos = (store: ReduxStore) =>
  store.getState().control.present.device.connectionSettings.atmos

function runFixture(patch: Partial<AtmosRunFxtrState> = {}): AtmosRunFxtrState {
  return {
    fixtureId: FOG,
    fixtureName: 'Fog',
    universe: 1,
    groupName: 'Atmosphere',
    sourceLiveValue: 0,
    threshold: 0.5,
    crossed: false,
    action: 'momentary',
    triggerOutputActive: false,
    pendingDelayMs: 0,
    intervalActive: false,
    blockedReason: null,
    triggerChannels: [],
    levelChannels: [],
    ...patch,
  }
}

function runtime(patch: Partial<AtmosRunState> = {}) {
  const state = initRealtimeState()
  return { ...state, atmos: { ...state.atmos, ...patch } }
}

beforeEach(() => {
  installDomStubs()
})

describe('Atmospherics page without atmospheric fixtures', () => {
  it('explains how to enable the page', () => {
    renderWithProviders(<AtmosphericsPage />, { store: createReduxStore() })
    expect(screen.getByText(/Add fixtures with/)).toBeInTheDocument()
  })
})

describe('Atmospherics page: E-STOP', () => {
  it('is a real button, reachable by name', () => {
    renderWithProviders(<AtmosphericsPage />, { store: demoStore() })
    expect(screen.getByRole('button', { name: 'EMERGENCY STOP' })).toBeInTheDocument()
  })

  it('latches when clicked and clears when clicked again', async () => {
    const store = demoStore()
    const { user } = renderWithProviders(<AtmosphericsPage />, { store })
    expect(atmos(store).emergencyStop).toBe(false)

    await user.click(screen.getByRole('button', { name: 'EMERGENCY STOP' }))
    expect(atmos(store).emergencyStop).toBe(true)
    // The latched state is spelled out on the same control.
    expect(
      screen.getByRole('button', { name: /EMERGENCY STOP ACTIVE/ })
    ).toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: /EMERGENCY STOP ACTIVE/ }))
    expect(atmos(store).emergencyStop).toBe(false)
  })

  it('can be reached with Tab and fired with Space or Enter, no mouse needed', async () => {
    const store = demoStore()
    const { user } = renderWithProviders(<AtmosphericsPage />, { store })
    const estop = screen.getByRole('button', { name: 'EMERGENCY STOP' })

    // E-STOP is the first thing in the page's tab order.
    await user.tab()
    expect(estop).toHaveFocus()

    await user.keyboard(' ')
    expect(atmos(store).emergencyStop).toBe(true)

    // Focus survives the label change (same element), so Enter clears it.
    expect(screen.getByRole('button', { name: /EMERGENCY STOP ACTIVE/ })).toHaveFocus()
    await user.keyboard('{Enter}')
    expect(atmos(store).emergencyStop).toBe(false)
  })

  it('stays latched across a re-render and when other controls are used', async () => {
    const store = demoStore()
    const { user } = renderWithProviders(<AtmosphericsPage />, { store })
    await user.click(screen.getByRole('button', { name: 'EMERGENCY STOP' }))
    await user.click(screen.getByRole('checkbox', { name: /System Active/ }))
    await user.click(screen.getByRole('checkbox', { name: /Allow Pyro/ }))
    expect(atmos(store).emergencyStop).toBe(true)
  })

  it('follows an E-STOP engaged from MIDI/remote', () => {
    const store = demoStore()
    renderWithProviders(<AtmosphericsPage />, { store })
    act(() => {
      store.dispatch(setAtmosEStop(true))
    })
    expect(screen.getByRole('button', { name: /EMERGENCY STOP ACTIVE/ })).toBeInTheDocument()
  })

  it('does not arm the system when engaged or cleared', async () => {
    const store = demoStore()
    const { user } = renderWithProviders(<AtmosphericsPage />, { store })
    await user.click(screen.getByRole('button', { name: 'EMERGENCY STOP' }))
    await user.click(screen.getByRole('button', { name: /EMERGENCY STOP ACTIVE/ }))
    expect(atmos(store).armed).toBe(false)
    expect(atmos(store).enabled).toBe(false)
  })
})

describe('Atmospherics page: arm and pyro', () => {
  it('starts safe: system inactive, pyro blocked', () => {
    const store = demoStore()
    renderWithProviders(<AtmosphericsPage />, { store })
    expect(screen.getByRole('checkbox', { name: /System Active/ })).not.toBeChecked()
    expect(screen.getByRole('checkbox', { name: /Allow Pyro/ })).not.toBeChecked()
    expect(atmos(store).armed).toBe(false)
    expect(atmos(store).allowPyro).toBe(false)
  })

  it('System Active enables and arms together, and turning it off disarms both', async () => {
    const store = demoStore()
    const { user } = renderWithProviders(<AtmosphericsPage />, { store })
    const toggle = screen.getByRole('checkbox', { name: /System Active/ })

    await user.click(toggle)
    expect(atmos(store).enabled).toBe(true)
    expect(atmos(store).armed).toBe(true)
    expect(toggle).toBeChecked()

    await user.click(toggle)
    expect(atmos(store).enabled).toBe(false)
    expect(atmos(store).armed).toBe(false)
    expect(toggle).not.toBeChecked()
  })

  it('arming does not also allow pyro', async () => {
    const store = demoStore()
    const { user } = renderWithProviders(<AtmosphericsPage />, { store })
    await user.click(screen.getByRole('checkbox', { name: /System Active/ }))
    expect(atmos(store).allowPyro).toBe(false)
  })

  it('Allow Pyro toggles independently of arming', async () => {
    const store = demoStore()
    const { user } = renderWithProviders(<AtmosphericsPage />, { store })
    const pyro = screen.getByRole('checkbox', { name: /Allow Pyro/ })
    await user.click(pyro)
    expect(atmos(store).allowPyro).toBe(true)
    expect(atmos(store).armed).toBe(false)
    await user.click(pyro)
    expect(atmos(store).allowPyro).toBe(false)
  })

  it('arming while E-STOP is latched leaves E-STOP latched', async () => {
    const store = demoStore()
    const { user } = renderWithProviders(<AtmosphericsPage />, { store })
    await user.click(screen.getByRole('button', { name: 'EMERGENCY STOP' }))
    await user.click(screen.getByRole('checkbox', { name: /System Active/ }))
    expect(atmos(store).armed).toBe(true)
    expect(atmos(store).emergencyStop).toBe(true)
  })

  it('the fixture checkbox disables only the selected fixture', async () => {
    const store = demoStore()
    const { user } = renderWithProviders(<AtmosphericsPage />, { store })
    await user.click(screen.getByRole('checkbox', { name: /Fixture Enabled/ }))
    expect(atmos(store).fixtures[FOG]?.enabled).toBe(false)
    expect(atmos(store).armed).toBe(false)
  })
})

describe('Atmospherics page: manual trigger', () => {
  it('Trigger dispatches a manual-trigger nonce for the selected fixture', async () => {
    const store = demoStore()
    const { user } = renderWithProviders(<AtmosphericsPage />, { store })
    expect(store.getState().gui.atmosManualTriggerNonceByFixtureId[FOG]).toBeUndefined()

    await user.click(screen.getByRole('button', { name: 'Trigger' }))
    expect(store.getState().gui.atmosManualTriggerNonceByFixtureId[FOG]).toBe(1)
    await user.click(screen.getByRole('button', { name: 'Trigger' }))
    expect(store.getState().gui.atmosManualTriggerNonceByFixtureId[FOG]).toBe(2)
  })

  // The renderer publishes getCleanReduxState() to main, and the engine reads
  // gui.atmosManualTriggerNonceByFixtureId from that. sanitizeGuiTransientState
  // blanks it, so the nonce the Trigger button bumps never leaves the renderer.
  it.fails('BUG-W5: the manual-trigger nonce survives into the state published to main', async () => {
    const store = demoStore()
    const { user } = renderWithProviders(<AtmosphericsPage />, { store })
    await user.click(screen.getByRole('button', { name: 'Trigger' }))
    const published = getCleanReduxState(store.getState())
    expect(published.gui.atmosManualTriggerNonceByFixtureId[FOG]).toBe(1)
  })

  it('does not itself arm or lift E-STOP', async () => {
    const store = demoStore()
    const { user } = renderWithProviders(<AtmosphericsPage />, { store })
    await user.click(screen.getByRole('button', { name: 'EMERGENCY STOP' }))
    await user.click(screen.getByRole('button', { name: 'Trigger' }))
    expect(atmos(store).emergencyStop).toBe(true)
    expect(atmos(store).armed).toBe(false)
  })

  it('shows the pending delay and the active state from the engine', () => {
    const rtStore = createRealtimeStore()
    renderWithProviders(<AtmosphericsPage />, {
      store: demoStore(),
      realtimeStore: rtStore,
    })
    act(() => {
      rtStore.dispatch(
        update(runtime({ fixtures: [runFixture({ pendingDelayMs: 1500 })] }))
      )
    })
    expect(screen.getByRole('button', { name: '1.500s' })).toBeInTheDocument()

    act(() => {
      rtStore.dispatch(
        update(runtime({ fixtures: [runFixture({ triggerOutputActive: true })] }))
      )
    })
    expect(screen.getByRole('button', { name: 'Active' })).toBeInTheDocument()
  })
})

describe('Atmospherics page: blocked reasons', () => {
  const cases: Array<[string, string]> = [
    ['system inactive', 'System inactive'],
    ['emergency stop', 'Emergency stop'],
    ['fixture disabled', 'Fixture disabled'],
    ['pyro disabled', 'Pyro disabled'],
    ['something new', 'Blocked: something new'],
  ]

  it.each(cases)('shows "%s" on the fixture as "%s"', (reason, label) => {
    const rtStore = createRealtimeStore()
    renderWithProviders(<AtmosphericsPage />, {
      store: demoStore(),
      realtimeStore: rtStore,
    })
    act(() => {
      rtStore.dispatch(
        update(runtime({ fixtures: [runFixture({ blockedReason: reason })] }))
      )
    })
    const list = screen.getByRole('button', { name: /Fog/ })
    expect(within(list).getByText(label)).toBeInTheDocument()
  })

  it('shows Ready when nothing blocks the fixture', () => {
    renderWithProviders(<AtmosphericsPage />, { store: demoStore() })
    expect(within(screen.getByRole('button', { name: /U1/ })).getByText('Ready')).toBeInTheDocument()
  })

  it('a block reason wins over an active trigger', () => {
    const rtStore = createRealtimeStore()
    renderWithProviders(<AtmosphericsPage />, {
      store: demoStore(),
      realtimeStore: rtStore,
    })
    act(() => {
      rtStore.dispatch(
        update(
          runtime({
            fixtures: [runFixture({ blockedReason: 'emergency stop', triggerOutputActive: true })],
          })
        )
      )
    })
    const row = screen.getByRole('button', { name: /U1/ })
    expect(within(row).getByText('Emergency stop')).toBeInTheDocument()
    expect(within(row).queryByText('Active')).not.toBeInTheDocument()
  })
})
