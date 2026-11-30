/**
 * Scene list: what an operator does during a show is click a scene to switch to
 * it, and (between songs) delete or reorder scenes. None of that may crash the
 * UI or leave `active` pointing at a scene that no longer exists (BUG-C3).
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { act, fireEvent, screen } from '@testing-library/react'
import { renderWithProviders } from 'test/helpers/renderWithProviders'
import { installDomStubs } from 'test/helpers/rendererDom'
import ScenesList from './ScenesList'
import {
  createReduxStore,
  type ReduxStore,
} from '../redux/store'
import {
  newScene,
  removeScene,
  reorderScene,
  setActiveScene,
  setActiveSceneName,
} from '../redux/controlSlice'
import type { SceneType } from '../../shared/Scenes'

/** Store with light scenes named `names`; the first one active. */
function storeWithLightScenes(names: string[]): ReduxStore {
  const store = createReduxStore()
  store.dispatch(setActiveSceneName({ sceneType: 'light', val: names[0] }))
  for (const name of names.slice(1)) {
    store.dispatch(newScene('light'))
    store.dispatch(setActiveSceneName({ sceneType: 'light', val: name }))
  }
  const first = store.getState().control.present.light.ids[0]
  store.dispatch(setActiveScene({ sceneType: 'light', val: first }))
  return store
}

const light = (store: ReduxStore) => store.getState().control.present.light
const activeName = (store: ReduxStore) => light(store).byId[light(store).active]?.name

/** Quantised scene switches wait for the next beat (667 ms at the default 90 bpm). */
async function passBeat() {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(1000)
  })
}

beforeEach(() => {
  installDomStubs()
  vi.useFakeTimers({ shouldAdvanceTime: false })
})

/**
 * The "Delete scene" button of the row showing `name`. Only inactive rows have
 * one, in list order, so the row's position among the inactive scenes picks it.
 */
function deleteButtonFor(store: ReduxStore, name: string) {
  const { ids, byId, active } = light(store)
  const inactive = ids.filter((id) => id !== active).map((id) => byId[id].name)
  const at = inactive.indexOf(name)
  if (at < 0) throw new Error(`"${name}" is the active scene or does not exist`)
  return screen.getAllByRole('button', { name: 'Delete scene' })[at]
}

function renderList(store: ReduxStore, sceneType: SceneType = 'light') {
  return renderWithProviders(<ScenesList sceneType={sceneType} />, { store })
}

describe('ScenesList: switching scenes', () => {
  it('lists every scene in order and marks one as active (editable name)', () => {
    const store = storeWithLightScenes(['Intro', 'Verse', 'Chorus'])
    renderList(store)
    expect(screen.getByDisplayValue('Intro')).toBeInTheDocument() // active -> input
    expect(screen.getByText('Verse')).toBeInTheDocument()
    expect(screen.getByText('Chorus')).toBeInTheDocument()
    expect(screen.getAllByRole('button', { name: 'Delete scene' })).toHaveLength(2)
  })

  it('clicking an inactive scene makes it active on the next beat', async () => {
    const store = storeWithLightScenes(['Intro', 'Verse', 'Chorus'])
    const { user } = renderList(store)
    await user.click(screen.getByText('Verse'))
    // Not yet: scene changes are beat-quantised.
    expect(activeName(store)).toBe('Intro')
    await passBeat()
    expect(activeName(store)).toBe('Verse')
    expect(screen.getByDisplayValue('Verse')).toBeInTheDocument()
  })

  it('clicking the active scene does nothing', async () => {
    const store = storeWithLightScenes(['Intro', 'Verse'])
    const { user } = renderList(store)
    const before = light(store).active
    await user.click(screen.getByDisplayValue('Intro'))
    await passBeat()
    expect(light(store).active).toBe(before)
  })

  it('the last click wins when two scenes are tapped inside one beat', async () => {
    const store = storeWithLightScenes(['Intro', 'Verse', 'Chorus'])
    const { user } = renderList(store)
    await user.click(screen.getByText('Verse'))
    await user.click(screen.getByText('Chorus'))
    await passBeat()
    expect(activeName(store)).toBe('Chorus')
  })

  it('switching light scenes does not touch the visual scene, blackout or master', async () => {
    const store = storeWithLightScenes(['Intro', 'Verse'])
    const before = store.getState()
    const { user } = renderList(store)
    await user.click(screen.getByText('Verse'))
    await passBeat()
    const after = store.getState()
    expect(after.control.present.visual.active).toBe(before.control.present.visual.active)
    expect(after.control.present.master).toBe(before.control.present.master)
    expect(after.gui.blackout).toBe(before.gui.blackout)
  })

  it('works for visual scenes too', async () => {
    const store = createReduxStore()
    const visual = store.getState().control.present.visual
    expect(visual.ids.length).toBeGreaterThan(1)
    const { user } = renderList(store, 'visual')
    const second = visual.byId[visual.ids[1]].name
    await user.click(screen.getByText(second))
    await passBeat()
    expect(store.getState().control.present.visual.active).toBe(visual.ids[1])
  })
})

describe('ScenesList: deleting scenes', async () => {
  it('has no delete button on the active scene, so the live scene cannot be removed from the UI', () => {
    const store = storeWithLightScenes(['Intro', 'Verse'])
    renderList(store)
    // Two scenes, one delete button: it belongs to the inactive row.
    expect(screen.getAllByRole('button', { name: 'Delete scene' })).toHaveLength(1)
    expect(screen.getByDisplayValue('Intro')).toBeInTheDocument() // active: editable name
    expect(screen.getByText('Verse')).toBeInTheDocument()
  })

  it('deleting an inactive scene removes it and keeps the active scene', async () => {
    const store = storeWithLightScenes(['Intro', 'Verse', 'Chorus'])
    const { user } = renderList(store)
    const activeBefore = light(store).active

    await user.click(deleteButtonFor(store, 'Verse'))

    expect(light(store).ids).toHaveLength(2)
    expect(screen.queryByText('Verse')).not.toBeInTheDocument()
    expect(light(store).active).toBe(activeBefore)
    expect(light(store).byId[light(store).active]).toBeDefined()
    // Deleting must not also switch scenes.
    await passBeat()
    expect(activeName(store)).toBe('Intro')
  })

  it('deleting a scene while a switch to it is pending cancels that switch', async () => {
    const store = storeWithLightScenes(['Intro', 'Verse', 'Chorus'])
    const { user } = renderList(store)
    await user.click(screen.getByText('Verse')) // schedules activation at the next beat
    await user.click(deleteButtonFor(store, 'Verse'))
    await passBeat()

    const { active, byId, ids } = light(store)
    expect(ids).toHaveLength(2)
    // C3: the pending timer must not resurrect a deleted id as `active`.
    expect(byId[active]).toBeDefined()
    expect(activeName(store)).toBe('Intro')
  })

  it('refuses to delete the last remaining scene', () => {
    const store = storeWithLightScenes(['Only'])
    renderList(store)
    expect(screen.queryByRole('button', { name: 'Delete scene' })).not.toBeInTheDocument()

    // Even if something else (MIDI, remote, a bug) asks for it.
    act(() => {
      store.dispatch(removeScene({ sceneType: 'light', val: { index: 0 } }))
    })
    expect(light(store).ids).toHaveLength(1)
    expect(light(store).byId[light(store).active]).toBeDefined()
    expect(screen.getByDisplayValue('Only')).toBeInTheDocument()
  })

  it('removing down to one scene leaves a valid active scene and no delete buttons', async () => {
    const store = storeWithLightScenes(['Intro', 'Verse'])
    const { user } = renderList(store)
    await user.click(screen.getByRole('button', { name: 'Delete scene' }))
    expect(light(store).ids).toHaveLength(1)
    expect(light(store).byId[light(store).active]).toBeDefined()
    expect(screen.queryByRole('button', { name: 'Delete scene' })).not.toBeInTheDocument()
  })

  it('removing the active scene by other means (remote/MIDI) re-points active at a real scene', () => {
    const store = storeWithLightScenes(['Intro', 'Verse', 'Chorus'])
    renderList(store)
    act(() => {
      store.dispatch(removeScene({ sceneType: 'light', val: { index: 0 } }))
    })
    const { active, byId } = light(store)
    expect(byId[active]).toBeDefined()
    expect(screen.getByDisplayValue('Verse')).toBeInTheDocument()
  })

  it('the Scene row for the removed id is gone, remaining rows are renumbered', async () => {
    const store = storeWithLightScenes(['A', 'B', 'C'])
    const { user } = renderList(store)
    await user.click(deleteButtonFor(store, 'B'))
    expect(screen.queryByText('B')).not.toBeInTheDocument()
    // Rows are numbered by position: C moved from 3 to 2.
    expect(screen.getByText('2')).toBeInTheDocument()
    expect(screen.queryByText('3')).not.toBeInTheDocument()
  })
})

describe('ScenesList: adding and duplicating', async () => {
  it('"Add a new blank light scene" appends a scene and activates it', async () => {
    const store = storeWithLightScenes(['Intro'])
    const { user } = renderList(store)
    await user.click(screen.getByTitle('Add a new blank light scene'))
    expect(light(store).ids).toHaveLength(2)
    expect(light(store).active).toBe(light(store).ids[1])
  })

  it('ignores a double-click on add (400 ms debounce) so two scenes are not created by a bounce', async () => {
    const store = storeWithLightScenes(['Intro'])
    const { user } = renderList(store)
    const add = screen.getByTitle('Add a new blank light scene')
    // Same-instant double activation (a switch bounce): Date.now() is frozen by fake timers.
    await user.click(add)
    await user.click(add)
    expect(light(store).ids).toHaveLength(2)
    await act(async () => {
      await vi.advanceTimersByTimeAsync(500)
    })
    await user.click(add)
    expect(light(store).ids).toHaveLength(3)
  })

  it('duplicate copies the active scene without switching to the copy', async () => {
    const store = storeWithLightScenes(['Intro', 'Verse'])
    const { user } = renderList(store)
    const active = light(store).active
    await user.click(screen.getByTitle('Duplicate the currently active scene'))
    expect(light(store).ids).toHaveLength(3)
    expect(light(store).active).toBe(active)
  })
})

describe('ScenesList: reordering', async () => {
  it('reorderScene moves a scene and the same scene stays active', () => {
    const store = storeWithLightScenes(['A', 'B', 'C'])
    renderList(store)
    const activeId = light(store).active
    act(() => {
      store.dispatch(
        reorderScene({ sceneType: 'light', val: { fromIndex: 0, toIndex: 2 } })
      )
    })
    const names = light(store).ids.map((id) => light(store).byId[id].name)
    expect(names).toEqual(['B', 'C', 'A'])
    expect(light(store).active).toBe(activeId)
    // The list re-renders in the new order with A (still active) last.
    const rows = screen.getAllByText(/^(B|C)$/)
    expect(rows.map((r) => r.textContent)).toEqual(['B', 'C'])
    expect(screen.getByDisplayValue('A')).toBeInTheDocument()
  })

  it('keyboard drag (space, arrow, space) on the drag handle reorders scenes', async () => {
    const store = storeWithLightScenes(['A', 'B', 'C'])
    renderList(store)
    const handles = screen.getAllByRole('button', { name: '' }) // the drag handles have no accessible name
    expect(handles.length).toBeGreaterThanOrEqual(3)
    handles[0].focus()
    // @hello-pangea/dnd's keyboard sensor reads `keyCode` and needs the three
    // keydowns without a keyup in between, which user.keyboard() would send.
    const key = (keyCode: number, code: string) =>
      act(() => {
        fireEvent.keyDown(handles[0], { keyCode, code, key: code })
      })
    key(32, 'Space')
    key(40, 'ArrowDown')
    key(32, 'Space')
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1000)
    })
    const names = light(store).ids.map((id) => light(store).byId[id].name)
    expect(names).toEqual(['B', 'A', 'C'])
  })
})
