/**
 * The error screen is the last thing an operator sees when the UI crashes
 * mid-show. It must itself never crash (BUG-C4), and its two exits must do what
 * they say: restore a recent autosave slot, or restart from defaults.
 *
 * The fallback talks to the app's singleton `store`, so these tests assert on
 * that store. Whether a file on disk gets overwritten afterwards is U2's
 * territory (BUG-D2); here we only check what is dispatched.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { screen } from '@testing-library/react'
import { ErrorBoundary } from 'react-error-boundary'
import { renderWithProviders } from 'test/helpers/renderWithProviders'
import ErrorBoundaryFallback from './ErrorBoundaryFallback'
import { autoSave, stopAutoSave } from '../autosave'
import {
  createReduxStore,
  getCleanReduxState,
  resetState,
  store as appStore,
} from '../redux/store'
// initState(), not defaultState(): defaultState() cannot be called twice (BUG-C10).
import initState from '../redux/initState'
import {
  setAtmosArmed,
  setAtmosEStop,
  setAtmosPyro,
  setMaster,
} from '../redux/controlSlice'

let exploding = true

function Bomb() {
  if (exploding) throw new Error('kaboom in the scene editor')
  return <div>recovered app</div>
}

function renderCrashed() {
  return renderWithProviders(
    <ErrorBoundary FallbackComponent={ErrorBoundaryFallback}>
      <Bomb />
    </ErrorBoundary>
  )
}

/** Write one autosave slot exactly as AutoSavedVal does. */
function writeSlot(
  slot: number,
  master: number,
  ageMs = 60_000,
  atmos: { armed?: boolean; allowPyro?: boolean } = {}
) {
  const scratch = createReduxStore()
  scratch.dispatch(resetState(initState()))
  scratch.dispatch(setMaster(master))
  if (atmos.armed) scratch.dispatch(setAtmosArmed(true))
  if (atmos.allowPyro) scratch.dispatch(setAtmosPyro(true))
  const payload = {
    dateStamp: Date.now() - ageMs,
    data: {
      schema: 'captivate.autosave',
      version: 4,
      savedAt: Date.now() - ageMs,
      state: getCleanReduxState(scratch.getState()),
    },
  }
  localStorage.setItem(`state-cache-${slot}`, JSON.stringify(payload))
}

const appMaster = () => appStore.getState().control.present.master

beforeEach(() => {
  vi.useFakeTimers()
  exploding = true
  // React logs every caught render error; keep the output readable.
  vi.spyOn(console, 'error').mockImplementation(() => undefined)
  // Fresh autosave handle over a scratch store (starts a fake-timer interval).
  autoSave(createReduxStore())
  appStore.dispatch(resetState(initState()))
})

afterEach(() => {
  stopAutoSave()
})

describe('ErrorBoundaryFallback', () => {
  it('replaces a crashed subtree and shows the error message', () => {
    renderCrashed()
    expect(screen.getByText('An Error Occurred :/')).toBeInTheDocument()
    expect(screen.getByText('kaboom in the scene editor')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Restart from defaults' })).toBeInTheDocument()
  })

  it('offers no restore buttons when there is no autosave history', () => {
    renderCrashed()
    expect(screen.getAllByRole('button')).toHaveLength(1)
  })

  it('stops autosave while the error screen is up, so it cannot snapshot a broken state', () => {
    const spy = vi.spyOn(Storage.prototype, 'setItem')
    const { unmount } = renderCrashed()
    const slotWrites = () =>
      spy.mock.calls.filter(([key]) => String(key).startsWith('state-cache-')).length
    vi.advanceTimersByTime(60_000)
    expect(slotWrites()).toBe(0)

    // ...and leaving the error screen turns it back on.
    unmount()
    vi.advanceTimersByTime(60_000)
    expect(slotWrites()).toBeGreaterThan(0)
  })
})

describe('ErrorBoundaryFallback: restoring an autosave', () => {
  it('lists each older slot as a button labelled with its age', () => {
    writeSlot(0, 0.9)
    writeSlot(1, 0.8)
    writeSlot(2, 0.7, 5 * 60_000)
    writeSlot(3, 0.6, 2 * 3_600_000)
    renderCrashed()
    // Slots 0 and 1 are the freshest (likely the crashed state) and are skipped.
    expect(screen.getByRole('button', { name: '5 mins' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: '2 hours' })).toBeInTheDocument()
  })

  it('clicking a slot restores that state into the app store and retries the UI', async () => {
    writeSlot(0, 0.9)
    writeSlot(1, 0.8)
    writeSlot(2, 0.7, 5 * 60_000)
    const { user } = renderWithProviders(
      <ErrorBoundary FallbackComponent={ErrorBoundaryFallback}>
        <Bomb />
      </ErrorBoundary>
    )
    appStore.dispatch(setMaster(0.1))
    exploding = false // the restored state no longer crashes the editor

    await user.click(screen.getByRole('button', { name: '5 mins' }))

    expect(appMaster()).toBeCloseTo(0.7, 5)
    expect(screen.getByText('recovered app')).toBeInTheDocument()
    expect(screen.queryByText('An Error Occurred :/')).not.toBeInTheDocument()
  })

  // SAFE-1: "E-STOP is never cleared by a load". The slot (and every autosave)
  // was written with E-STOP clear, and resetState swaps the whole control slice,
  // so restoring a slot lifts a latched E-STOP.
  it.fails('BUG-U2-10: restoring a slot does not lift an engaged E-STOP', async () => {
    writeSlot(0, 0.9)
    writeSlot(1, 0.8)
    writeSlot(2, 0.7)
    const { user } = renderCrashed()
    appStore.dispatch(setAtmosEStop(true))
    exploding = false
    await user.click(screen.getByRole('button', { name: /secs|mins/ }))
    expect(
      appStore.getState().control.present.device.connectionSettings.atmos.emergencyStop
    ).toBe(true)
  })

  // SAFE-1: a restored state is disarmed whatever was persisted (BUG-S2).
  it.fails('BUG-S2: restoring a slot that was saved armed comes back disarmed', async () => {
    writeSlot(0, 0.9)
    writeSlot(1, 0.8)
    writeSlot(2, 0.7, 60_000, { armed: true, allowPyro: true })
    const { user } = renderCrashed()
    exploding = false
    await user.click(screen.getByRole('button', { name: /secs|mins/ }))
    const atmos = appStore.getState().control.present.device.connectionSettings.atmos
    expect(atmos.armed).toBe(false)
    expect(atmos.allowPyro).toBe(false)
  })

  it('skips a slot whose schema is not an autosave instead of failing', () => {
    writeSlot(0, 0.9)
    writeSlot(1, 0.8)
    writeSlot(2, 0.7)
    localStorage.setItem(
      'state-cache-3',
      JSON.stringify({ dateStamp: Date.now(), data: { schema: 'something.else', version: 1 } })
    )
    renderCrashed()
    expect(screen.getAllByRole('button')).toHaveLength(2) // one slot + restart
  })
})

describe('ErrorBoundaryFallback: restart from defaults', () => {
  it('resets the app store to a blank project and retries the UI', async () => {
    const { user } = renderCrashed()
    appStore.dispatch(setMaster(0.25))
    exploding = false

    await user.click(screen.getByRole('button', { name: 'Restart from defaults' }))

    expect(appMaster()).toBe(1)
    expect(appStore.getState().dmx.present.universe).toHaveLength(0)
    expect(screen.getByText('recovered app')).toBeInTheDocument()
  })

  it('comes back disarmed even if atmospherics were armed with pyro allowed', async () => {
    const { user } = renderCrashed()
    appStore.dispatch(setAtmosArmed(true))
    appStore.dispatch(setAtmosPyro(true))
    exploding = false
    await user.click(screen.getByRole('button', { name: 'Restart from defaults' }))
    const atmos = appStore.getState().control.present.device.connectionSettings.atmos
    expect(atmos.armed).toBe(false)
    expect(atmos.allowPyro).toBe(false)
  })

  // SAFE-1: a reset must not lift an engaged E-STOP (initState() has it clear).
  it.fails('BUG-U2-10: Restart from defaults does not lift an engaged E-STOP', async () => {
    const { user } = renderCrashed()
    appStore.dispatch(setAtmosEStop(true))
    exploding = false
    await user.click(screen.getByRole('button', { name: 'Restart from defaults' }))
    expect(
      appStore.getState().control.present.device.connectionSettings.atmos.emergencyStop
    ).toBe(true)
  })
})

describe('ErrorBoundaryFallback: corrupt autosave history (BUG-C4)', () => {
  // getSaveSlots() JSON.parses every slot with no try/catch, so one bad slot
  // makes the fallback itself throw: there is no boundary above it, so the
  // operator gets a white screen instead of the recovery options.
  it.fails('BUG-C4: still renders when one autosave slot is not valid JSON', () => {
    writeSlot(0, 0.9)
    writeSlot(1, 0.8)
    writeSlot(2, 0.7)
    localStorage.setItem('state-cache-3', '{"dateStamp": 12, "data": {truncated')
    expect(() => renderCrashed()).not.toThrow()
    expect(screen.getByRole('button', { name: 'Restart from defaults' })).toBeInTheDocument()
  })

  it.fails('BUG-C4: the good slots are still offered next to a corrupt one', () => {
    writeSlot(0, 0.9)
    writeSlot(1, 0.8)
    writeSlot(2, 0.7, 5 * 60_000)
    localStorage.setItem('state-cache-4', 'not json at all')
    expect(() => renderCrashed()).not.toThrow()
    expect(screen.getByRole('button', { name: '5 mins' })).toBeInTheDocument()
  })
})
