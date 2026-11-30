/**
 * BUG-C3: the `useActive*Scene` hooks run inside React render for the whole
 * main UI. If `active` ever points at a scene that is not in `byId` (a bad
 * MIDI/remote action, a corrupt project, a race with delete), an unguarded
 * hook throws and the single ErrorBoundary replaces the show UI.
 */
import { describe, expect, it, vi } from 'vitest'
import { act } from '@testing-library/react'
import { renderWithProviders } from 'test/helpers/renderWithProviders'
import {
  createReduxStore,
  useActiveLightScene,
  useActiveScene,
  useActiveVisualScene,
} from './store'
import { setActiveScene, setActiveSceneIndex } from './controlSlice'

const MISSING = 'no-such-scene'

function LightProbe() {
  const name = useActiveLightScene((scene) => scene.name)
  return <div data-testid="probe">{name}</div>
}

function VisualProbe() {
  const name = useActiveVisualScene((scene) => scene.name)
  return <div data-testid="probe">{name}</div>
}

function GenericProbe({ type }: { type: 'light' | 'visual' }) {
  const name = useActiveScene(type, (scene) => scene.name)
  return <div data-testid="probe">{name}</div>
}

/** Force `active` to an id that is not in byId, the way a bad payload would. */
function storeWithOrphanedActive(type: 'light' | 'visual') {
  const store = createReduxStore()
  store.dispatch(setActiveScene({ sceneType: type, val: MISSING }))
  return store
}

/** React logs caught render errors; keep the test output readable. */
function quietly<T>(fn: () => T): T {
  const spy = vi.spyOn(console, 'error').mockImplementation(() => undefined)
  try {
    return fn()
  } finally {
    spy.mockRestore()
  }
}

describe('active scene hooks with a valid id', () => {
  it('read the active scene', () => {
    const store = createReduxStore()
    const r1 = renderWithProviders(<LightProbe />, { store })
    expect(r1.getByTestId('probe')).toHaveTextContent('Name')
    r1.unmount()
    const visual = store.getState().control.present.visual
    const r2 = renderWithProviders(<VisualProbe />, { store })
    expect(r2.getByTestId('probe')).toHaveTextContent(visual.byId[visual.active].name)
    r2.unmount()
    const r3 = renderWithProviders(<GenericProbe type="visual" />, { store })
    expect(r3.getByTestId('probe')).toHaveTextContent(visual.byId[visual.active].name)
  })
})

describe('active scene hooks with a missing id (BUG-C3)', () => {
  it('useActiveLightScene falls back to a blank scene instead of crashing', () => {
    const store = storeWithOrphanedActive('light')
    const { getByTestId } = renderWithProviders(<LightProbe />, { store })
    expect(getByTestId('probe')).toBeInTheDocument()
  })

  it.fails('BUG-C3: useActiveVisualScene does not throw when the active visual scene is missing', () => {
    const store = storeWithOrphanedActive('visual')
    quietly(() => {
      expect(() => renderWithProviders(<VisualProbe />, { store })).not.toThrow()
    })
  })

  it.fails('BUG-C3: useActiveScene does not throw when the active scene is missing', () => {
    for (const type of ['light', 'visual'] as const) {
      const store = storeWithOrphanedActive(type)
      quietly(() => {
        expect(() =>
          renderWithProviders(<GenericProbe type={type} />, { store })
        ).not.toThrow()
      })
    }
  })

  it('a mounted useActiveLightScene survives the active id being orphaned live', () => {
    const store = createReduxStore()
    const { getByTestId } = renderWithProviders(<LightProbe />, { store })
    act(() => {
      store.dispatch(setActiveScene({ sceneType: 'light', val: MISSING }))
    })
    expect(getByTestId('probe')).toBeInTheDocument()
  })
})

describe('setActiveScene / setActiveSceneIndex', () => {
  it.fails('BUG-C3: setActiveScene ignores an id that is not a scene', () => {
    const store = createReduxStore()
    const before = store.getState().control.present.light.active
    store.dispatch(setActiveScene({ sceneType: 'light', val: MISSING }))
    const light = store.getState().control.present.light
    // The invariant the rest of the UI relies on: active is always a real scene.
    expect(light.byId[light.active]).toBeDefined()
    expect(light.active).toBe(before)
  })

  it('setActiveSceneIndex rejects an out-of-range index and keeps a valid active scene', () => {
    const store = createReduxStore()
    const spy = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    for (const val of [-1, 99, Number.NaN]) {
      store.dispatch(setActiveSceneIndex({ sceneType: 'visual', val }))
    }
    const visual = store.getState().control.present.visual
    expect(visual.byId[visual.active]).toBeDefined()
    expect(spy).toHaveBeenCalled()
  })

  it('setActiveSceneIndex selects the scene at that index', () => {
    const store = createReduxStore()
    const { ids } = store.getState().control.present.visual
    store.dispatch(setActiveSceneIndex({ sceneType: 'visual', val: 2 }))
    expect(store.getState().control.present.visual.active).toBe(ids[2])
  })
})
