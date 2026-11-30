import { beforeEach, describe, expect, it, vi } from 'vitest'
import {
  cancelQuantizedActiveScene,
  scheduleQuantizedSetActiveScene,
} from './sceneBeatActivation'
import { createReduxStore, resetState } from '../redux/store'
import initState from '../redux/initState'
import { newScene, removeScene } from '../redux/controlSlice'
import { realtimeStore, update as updateRealtime, initRealtimeState } from '../redux/realtimeStore'
import { useFakeClock } from 'test/helpers/determinism'

function setTime(bpm: number, beats: number) {
  const rt = initRealtimeState()
  realtimeStore.dispatch(updateRealtime({ ...rt, time: { ...rt.time, bpm, beats } }))
}

function setup() {
  const store = createReduxStore()
  store.dispatch(resetState(initState()))
  store.dispatch(newScene('light'))
  store.dispatch(newScene('light'))
  const [a, b, c] = store.getState().control.present.light.ids
  return { store, a, b, c }
}

const active = (s: ReturnType<typeof setup>['store']) => s.getState().control.present.light.active

beforeEach(() => {
  useFakeClock()
  setTime(120, 0.5) // next beat in 250 ms
})

describe('scheduleQuantizedSetActiveScene', () => {
  it('waits for the next beat boundary, then activates the scene', () => {
    const { store, a } = setup()
    expect(active(store)).not.toBe(a)
    scheduleQuantizedSetActiveScene(store.dispatch, 'light', a)
    vi.advanceTimersByTime(249)
    expect(active(store)).not.toBe(a)
    vi.advanceTimersByTime(2)
    expect(active(store)).toBe(a)
  })

  it('a later click replaces the pending one (only the last scene activates)', () => {
    const { store, a, b } = setup()
    scheduleQuantizedSetActiveScene(store.dispatch, 'light', a)
    scheduleQuantizedSetActiveScene(store.dispatch, 'light', b)
    vi.advanceTimersByTime(300)
    expect(active(store)).toBe(b)
  })

  it('light and visual schedules are independent', () => {
    const { store, a } = setup()
    const visualBefore = store.getState().control.present.visual.active
    scheduleQuantizedSetActiveScene(store.dispatch, 'light', a)
    scheduleQuantizedSetActiveScene(store.dispatch, 'visual', store.getState().control.present.visual.ids[1])
    vi.advanceTimersByTime(300)
    expect(active(store)).toBe(a)
    expect(store.getState().control.present.visual.active).not.toBe(visualBefore)
  })

  it('cancelQuantizedActiveScene stops the pending activation of that scene only', () => {
    const { store, a, b } = setup()
    const before = active(store)
    scheduleQuantizedSetActiveScene(store.dispatch, 'light', a)
    cancelQuantizedActiveScene('light', b) // different scene: no effect
    cancelQuantizedActiveScene('visual', a) // different type: no effect
    vi.advanceTimersByTime(300)
    expect(active(store)).toBe(a)
    scheduleQuantizedSetActiveScene(store.dispatch, 'light', b)
    cancelQuantizedActiveScene('light', b)
    vi.advanceTimersByTime(1000)
    expect(active(store)).toBe(a)
    expect(before).not.toBe(a)
  })

  it('a scene deleted before the beat, with the pending switch cancelled (as Scene.tsx does on unmount), leaves a valid active scene', () => {
    const { store, a } = setup()
    scheduleQuantizedSetActiveScene(store.dispatch, 'light', a)
    store.dispatch(removeScene({ sceneType: 'light', val: { index: 0 } }))
    cancelQuantizedActiveScene('light', a)
    vi.advanceTimersByTime(1000)
    const c = store.getState().control.present.light
    expect(c.ids).toContain(c.active)
  })

  it.fails('BUG-C3: a scene deleted before the beat is never activated even if the pending switch is not cancelled', () => {
    // Scene.tsx cancels on unmount; nothing else does. The reducer itself accepts any id.
    const { store, a } = setup()
    scheduleQuantizedSetActiveScene(store.dispatch, 'light', a)
    store.dispatch(removeScene({ sceneType: 'light', val: { index: 0 } }))
    vi.advanceTimersByTime(1000)
    const c = store.getState().control.present.light
    expect(c.ids).toContain(c.active)
    expect(c.byId[c.active]).toBeDefined()
  })

  it('uses a 120 bpm default when tempo is unusable', () => {
    setTime(NaN, 0)
    const { store, a } = setup()
    scheduleQuantizedSetActiveScene(store.dispatch, 'light', a)
    vi.advanceTimersByTime(499)
    expect(active(store)).not.toBe(a)
    vi.advanceTimersByTime(2)
    expect(active(store)).toBe(a)
  })
})
