/**
 * Scene list rows and realtime audio (BUG-U8-06).
 *
 * Every light-scene row calls `useLightAutoSceneCueId()`, which subscribes to
 * the whole `state.audio` object of the realtime store. The engine's realtime
 * frames arrive over IPC, so `audio` is a new object on every frame (and
 * `realtimeModulationChanged` in `index.tsx` compares it by identity). Every
 * row then re-renders on every frame, whether auto-scene is on or off.
 *
 * Intended: a row re-renders only when what it shows changes (active, cued,
 * name, epicness, auto flag). An audio frame that does not change the cued
 * scene re-renders no row.
 *
 * The rows are mounted the way `ScenesList` mounts them (DragDropContext and
 * Droppable), each under its own React `<Profiler>`. `onRender` fires once
 * per commit in which the row rendered.
 */
import { Profiler } from 'react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { act } from '@testing-library/react'
import { DragDropContext, Droppable } from '@hello-pangea/dnd'
import { renderWithProviders } from 'test/helpers/renderWithProviders'
import { installDomStubs } from 'test/helpers/rendererDom'
import { storeFromProjectSave } from 'test/helpers/projectState'
import { buildDemoProject } from 'test/fixtures/buildDemoProject'
import { Scene } from './Scene'
import {
  setAutoSceneEnabled,
  setAutoSceneEnergyMatchEnabled,
  setAutoSceneMatchAudioEnergy,
} from '../redux/controlSlice'
import { update, type RealtimeStore } from '../redux/realtimeStore'
import type { ReduxStore } from '../redux/store'

const demo = buildDemoProject()

const commits = new Map<string, number>()
const onRender = (id: string) => commits.set(id, (commits.get(id) ?? 0) + 1)
const rowsRerendered = () => commits.size

function Rows({ ids }: { ids: string[] }) {
  return (
    <DragDropContext onDragEnd={() => undefined}>
      <Droppable droppableId="scenesList">
        {(provided) => (
          <div ref={provided.innerRef} {...provided.droppableProps}>
            {ids.map((id, index) => (
              <Profiler key={id} id={id} onRender={onRender}>
                <Scene sceneType="light" index={index} id={id} />
              </Profiler>
            ))}
            {provided.placeholder}
          </div>
        )}
      </Droppable>
    </DragDropContext>
  )
}

function mountRows(store: ReduxStore): { realtimeStore: RealtimeStore; rows: number } {
  const ids = store.getState().control.present.light.ids
  const { realtimeStore } = renderWithProviders(<Rows ids={ids} />, { store })
  commits.clear()
  return { realtimeStore, rows: ids.length }
}

/** What an engine frame over IPC looks like to the store: equal values, new objects. */
function sameAudioNewObject(realtimeStore: RealtimeStore) {
  const state = realtimeStore.getState()
  realtimeStore.dispatch(update({ ...state, audio: { ...state.audio } }))
}

function storeWithAutoScene(on: boolean): ReduxStore {
  const store = storeFromProjectSave(demo.projectSave)
  store.dispatch(setAutoSceneEnabled({ sceneType: 'light', val: on }))
  store.dispatch(setAutoSceneEnergyMatchEnabled({ sceneType: 'light', val: on }))
  store.dispatch(setAutoSceneMatchAudioEnergy({ sceneType: 'light', val: on }))
  return store
}

beforeEach(() => {
  installDomStubs()
  commits.clear()
  const warn = console.warn.bind(console)
  vi.spyOn(console, 'warn').mockImplementation((...args: unknown[]) => {
    if (String(args[0]).includes('returned a different result')) return
    warn(...args)
  })
})

describe('scene rows render counting (harness)', () => {
  it('mounts one row per light scene', () => {
    const store = storeWithAutoScene(false)
    const ids = store.getState().control.present.light.ids
    expect(ids.length).toBeGreaterThan(10)
    renderWithProviders(<Rows ids={ids} />, { store })
    expect(rowsRerendered()).toBe(ids.length)
  })

  it('a realtime frame that leaves audio as the same object re-renders no row', () => {
    const { realtimeStore } = mountRows(storeWithAutoScene(false))
    act(() => {
      const state = realtimeStore.getState()
      realtimeStore.dispatch(update({ ...state, dmxOut: [...state.dmxOut] }))
    })
    expect(rowsRerendered()).toBe(0)
  })
})

describe('scene rows re-render on every audio frame (BUG-U8-06)', () => {
  it.fails('BUG-U8-06: with auto-scene off, an audio frame re-renders 0 scene rows', () => {
    const { realtimeStore } = mountRows(storeWithAutoScene(false))
    act(() => sameAudioNewObject(realtimeStore))
    expect(rowsRerendered()).toBe(0)
  })

  it.fails('BUG-U8-06: with auto-scene energy match on, an audio frame that keeps the same cue re-renders 0 scene rows', () => {
    const { realtimeStore } = mountRows(storeWithAutoScene(true))
    act(() => sameAudioNewObject(realtimeStore))
    expect(rowsRerendered()).toBe(0)
  })
})
