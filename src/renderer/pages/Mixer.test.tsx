/**
 * DMX mixer: manual overrides ("overwrites") force a channel to a value over
 * whatever the scenes compute. The operator must be able to set one, see that
 * it is set, clear them all on the universe, and move between universes
 * without overrides leaking from one universe into another.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { act, screen, within } from '@testing-library/react'
import { renderWithProviders } from 'test/helpers/renderWithProviders'
import {
  installDomStubs,
  mockElementRect,
  pointerCancel,
  pointerDown,
  pointerMove,
  pointerUp,
} from 'test/helpers/rendererDom'
import { storeFromProjectSave } from 'test/helpers/projectState'
import { buildDemoProject, DEMO_FIXTURE_IDS } from 'test/fixtures/buildDemoProject'
import Mixer from './Mixer'
import { resetUniverse, type ReduxStore } from '../redux/store'
import { setUniverseCount } from '../redux/controlSlice'
import {
  clearOverwrites,
  setActiveMixerUniverse,
  setOverwrite,
} from '../redux/mixerSlice'

const demo = buildDemoProject()
const FIRST_PATCHED_INDEX = Math.min(...Object.values(demo.channels)) - 1

function demoStore(universes = 3): ReduxStore {
  const store = storeFromProjectSave(demo.projectSave)
  store.dispatch(setUniverseCount(universes))
  return store
}

const mixer = (store: ReduxStore) => store.getState().mixer

/**
 * The tooltip's aria-label lands on a wrapper <span>, not on the button, so
 * the icon buttons themselves have no accessible name (see the accessibility observations in docs/testing/findings/U6.md).
 */
function universeButton(label: string) {
  return within(screen.getByLabelText(label)).getByRole('button')
}

function showAllSwitch() {
  return screen.getByRole('switch', { name: /Show all 512 channels/ })
}

function firstFader() {
  const fader = screen.getAllByRole('slider')[0]
  const surface = fader.firstElementChild
  if (!(surface instanceof HTMLElement)) throw new Error('no drag surface')
  return surface
}

beforeEach(() => {
  installDomStubs()
  mockElementRect({ left: 0, top: 0, width: 20, height: 100 })
})

describe('Mixer: channel overrides', () => {
  it('dragging a fader overrides that channel on the active universe', () => {
    const store = demoStore()
    renderWithProviders(<Mixer hideStatusBar />, { store })

    pointerDown(firstFader(), { x: 10, y: 25 }) // 75% up
    pointerUp({ x: 10, y: 25 })

    expect(mixer(store).overwritesByUniverse[1][FIRST_PATCHED_INDEX]).toBeCloseTo(0.75, 5)
  })

  it('clamps an override to 0..1 when the drag leaves the fader', () => {
    const store = demoStore()
    renderWithProviders(<Mixer hideStatusBar />, { store })
    pointerDown(firstFader(), { x: 10, y: 50 })
    pointerMove({ x: 10, y: -400 })
    expect(mixer(store).overwritesByUniverse[1][FIRST_PATCHED_INDEX]).toBe(1)
    pointerMove({ x: 10, y: 9000 })
    expect(mixer(store).overwritesByUniverse[1][FIRST_PATCHED_INDEX]).toBe(0)
    pointerUp({ x: 10, y: 9000 })
  })

  it('an interrupted touch (pointercancel) stops changing the override', () => {
    const store = demoStore()
    renderWithProviders(<Mixer hideStatusBar />, { store })
    pointerDown(firstFader(), { x: 10, y: 50 })
    pointerCancel({ x: 10, y: 50 })
    pointerMove({ x: 10, y: 0 })
    expect(mixer(store).overwritesByUniverse[1][FIRST_PATCHED_INDEX]).toBeCloseTo(0.5, 5)
  })

  it('moving a fader does not change blackout, master or atmospherics', () => {
    const store = demoStore()
    renderWithProviders(<Mixer hideStatusBar />, { store })
    const before = store.getState()
    pointerDown(firstFader(), { x: 10, y: 0 })
    pointerUp({ x: 10, y: 0 })
    const after = store.getState()
    expect(after.gui.blackout).toBe(before.gui.blackout)
    expect(after.control.present.master).toBe(before.control.present.master)
    expect(after.control.present.device.connectionSettings.atmos).toEqual(
      before.control.present.device.connectionSettings.atmos
    )
  })
})

describe('Mixer: Reset (clearOverwrites)', () => {
  it('is disabled until something is overridden', () => {
    renderWithProviders(<Mixer hideStatusBar />, { store: demoStore() })
    expect(screen.getByRole('button', { name: 'Reset' })).toBeDisabled()
  })

  it('clears every override on the active universe only', async () => {
    const store = demoStore()
    const { user } = renderWithProviders(<Mixer hideStatusBar />, { store })
    act(() => {
      store.dispatch(setOverwrite({ index: 0, value: 0.5, universe: 1 }))
      store.dispatch(setOverwrite({ index: 3, value: 1, universe: 1 }))
      store.dispatch(setOverwrite({ index: 0, value: 0.9, universe: 2 }))
    })
    const reset = screen.getByRole('button', { name: 'Reset' })
    expect(reset).toBeEnabled()

    await user.click(reset)
    expect(mixer(store).overwritesByUniverse[1]).toEqual([])
    expect(mixer(store).overwritesByUniverse[2][0]).toBe(0.9)
    expect(screen.getByRole('button', { name: 'Reset' })).toBeDisabled()
  })

  it('is enabled by a 0 override: 0 is a value, not "no override"', () => {
    const store = demoStore()
    renderWithProviders(<Mixer hideStatusBar />, { store })
    act(() => {
      store.dispatch(setOverwrite({ index: 0, value: 0, universe: 1 }))
    })
    expect(screen.getByRole('button', { name: 'Reset' })).toBeEnabled()
  })

  it('clearOverwrites with no payload clears the active universe', () => {
    const store = demoStore()
    store.dispatch(setActiveMixerUniverse(2))
    store.dispatch(setOverwrite({ index: 5, value: 0.4 }))
    expect(mixer(store).overwritesByUniverse[2][5]).toBe(0.4)
    store.dispatch(clearOverwrites(undefined))
    expect(mixer(store).overwritesByUniverse[2]).toEqual([])
  })
})

describe('Mixer: universe selection', () => {
  it('shows the active universe and steps forward and back', async () => {
    const store = demoStore(3)
    const { user } = renderWithProviders(<Mixer hideStatusBar />, { store })
    const back = universeButton('Previous universe')
    const forward = universeButton('Next universe')
    expect(back).toBeDisabled()

    await user.click(forward)
    expect(mixer(store).activeUniverse).toBe(2)
    await user.click(forward)
    expect(mixer(store).activeUniverse).toBe(3)
    expect(forward).toBeDisabled()

    await user.click(back)
    expect(mixer(store).activeUniverse).toBe(2)
  })

  it('cannot go past the number of configured universes', () => {
    const store = demoStore(1)
    renderWithProviders(<Mixer hideStatusBar />, { store })
    expect(universeButton('Next universe')).toBeDisabled()
    expect(universeButton('Previous universe')).toBeDisabled()
  })

  it('overrides made on one universe are not applied to another', async () => {
    const store = demoStore(3)
    const { user } = renderWithProviders(<Mixer hideStatusBar />, { store })
    act(() => {
      store.dispatch(setOverwrite({ index: 0, value: 0.7, universe: 1 }))
    })
    expect(screen.getByRole('button', { name: 'Reset' })).toBeEnabled()

    await user.click(universeButton('Next universe'))
    // Universe 2 has none, so nothing to reset there.
    expect(screen.getByRole('button', { name: 'Reset' })).toBeDisabled()
    expect(mixer(store).overwritesByUniverse[1][0]).toBe(0.7)
  })

  it('a fader dragged on universe 2 writes to universe 2', () => {
    const store = demoStore(3)
    // Move every fixture to universe 2 so the mixer has faders to show there.
    const dmx = structuredClone(store.getState().dmx.present)
    for (const fixture of dmx.universe) fixture.universe = 2
    store.dispatch(resetUniverse(dmx))
    store.dispatch(setActiveMixerUniverse(2))
    renderWithProviders(<Mixer hideStatusBar />, { store })

    pointerDown(firstFader(), { x: 10, y: 50 })
    pointerUp({ x: 10, y: 50 })
    expect(mixer(store).overwritesByUniverse[2][FIRST_PATCHED_INDEX]).toBeCloseTo(0.5, 5)
    expect(mixer(store).overwritesByUniverse[1] ?? []).toEqual([])
  })

  it('the universe reducer clamps garbage to a valid universe', () => {
    const store = demoStore()
    store.dispatch(setActiveMixerUniverse(-4))
    expect(mixer(store).activeUniverse).toBe(1)
    store.dispatch(setActiveMixerUniverse(Number.NaN))
    expect(mixer(store).activeUniverse).toBe(1)
    store.dispatch(setActiveMixerUniverse(99999))
    expect(mixer(store).activeUniverse).toBeLessThan(99999)
  })
})

describe('Mixer: channel list', () => {
  it('by default shows only the channels used by patched fixtures', () => {
    renderWithProviders(<Mixer hideStatusBar />, { store: demoStore() })
    const faders = screen.getAllByRole('slider')
    expect(faders.length).toBeGreaterThan(0)
    expect(faders.length).toBeLessThan(512)
  })

  // 512 faders under jsdom take several seconds to mount.
  it('"All channels" shows all 512', { timeout: 60_000 }, async () => {
    const { user } = renderWithProviders(<Mixer hideStatusBar />, { store: demoStore() })
    await user.click(showAllSwitch())
    expect(screen.getAllByRole('slider')).toHaveLength(512)
  })

  it('labels the faders with their channel numbers', () => {
    renderWithProviders(<Mixer hideStatusBar />, { store: demoStore() })
    // Every fixture's first channel is patched, so its number must be on screen.
    for (const channel of Object.values(demo.channels)) {
      expect(screen.getAllByText(String(channel)).length).toBeGreaterThan(0)
    }
  })
})

/**
 * The fixture library (.cfx) is a separate file from the project (.cap), and
 * `fixState` keeps a patched fixture whose type is not in the library. The
 * engine and the other pages skip such a fixture (`buildAssignedChannelIndices`
 * here, `ParamsControl`); each fader's selector indexes
 * `fixtureTypesByID[f.type]` unguarded.
 */
describe('Mixer: a patched fixture whose type is missing (BUG-U8-03)', () => {
  function storeWithMissingCycType(): ReduxStore {
    const save = structuredClone(demo.projectSave)
    const dmx = save.state.dmx
    if (!dmx) throw new Error('demo save has no dmx section')
    const cyc = dmx.universe.find((f) => f.id === DEMO_FIXTURE_IDS.cyc)
    if (!cyc) throw new Error('demo has no cyc fixture')
    dmx.fixtureTypes = dmx.fixtureTypes.filter((id) => id !== cyc.type)
    delete dmx.fixtureTypesByID[cyc.type]
    const store = storeFromProjectSave(save)
    const loaded = store.getState().dmx.present
    // Precondition: the load kept the fixture and its type is gone.
    expect(loaded.universe.some((f) => f.id === DEMO_FIXTURE_IDS.cyc)).toBe(true)
    expect(loaded.fixtureTypesByID[cyc.type]).toBeUndefined()
    return store
  }

  function renderQuietly(store: ReduxStore) {
    const spy = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    const cancel = (ev: ErrorEvent) => ev.preventDefault()
    window.addEventListener('error', cancel)
    try {
      return renderWithProviders(<Mixer hideStatusBar />, { store })
    } finally {
      window.removeEventListener('error', cancel)
      spy.mockRestore()
    }
  }

  it.fails('BUG-U8-03: renders the faders of the other fixtures instead of throwing', () => {
    const store = storeWithMissingCycType()
    expect(() => renderQuietly(store)).not.toThrow()
    expect(screen.getAllByRole('slider').length).toBeGreaterThan(0)
  })
})
