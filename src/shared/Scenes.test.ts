import { describe, expect, it } from 'vitest'
import {
  initLightScene,
  initScenesState,
  initSplitScene,
  initVisualScene,
  initVisualScenesState,
  initVisualSceneTransitionConfig,
} from './Scenes'
import { ALL_GROUP_NAME } from './fixtureGroups'
import { getParam, initParams } from './params'

describe('scene factories', () => {
  it('a new split targets every fixture via the virtual All group', () => {
    expect(initSplitScene().groups).toEqual({ [ALL_GROUP_NAME]: true })
  })

  it('splits do not share mutable state', () => {
    const a = initSplitScene()
    const b = initSplitScene()
    a.baseParams.intensity = 0.123
    a.groups.Extra = true
    expect(b.baseParams.intensity).not.toBe(0.123)
    expect(b.groups.Extra).toBeUndefined()
  })

  it('a light scene starts with one modulator, one split, auto-enabled, no routes', () => {
    const s = initLightScene()
    expect(s.modulators).toHaveLength(1)
    expect(s.splitScenes).toHaveLength(1)
    expect(s.autoEnabled).toBe(true)
    expect(s.epicness).toBe(0)
    expect(s.performanceRoutes).toEqual({})
  })

  it('the Atmosphere split param defaults are OnOff 0.5 and Level 1 (docs/atmospherics.md)', () => {
    // A plain split has no atmosphere params; AutoManagedSplitSync (React) adds them with these values,
    // and every reader falls back to the same defaults.
    expect(initParams().atmosFxtrOnOff).toBe(0.5)
    expect(initParams().atmosFxtrLevel).toBe(1)
    expect(getParam({}, 'atmosFxtrOnOff')).toBe(0.5)
    expect(getParam({}, 'atmosFxtrLevel')).toBe(1)
    expect(initSplitScene().baseParams.atmosFxtrOnOff).toBeUndefined()
  })

  it('a visual scene has a fading 420 ms transition by default', () => {
    expect(initVisualSceneTransitionConfig()).toEqual({ type: 'fade', durationMs: 420 })
    expect(initVisualScene().transition).toEqual({ type: 'fade', durationMs: 420 })
  })
})

describe('scene collections', () => {
  it('initScenesState has exactly one scene and it is the active one', () => {
    const s = initScenesState(initLightScene())
    expect(s.ids).toHaveLength(1)
    expect(s.active).toBe(s.ids[0])
    expect(s.byId[s.active]).toBeDefined()
    expect(s.auto).toMatchObject({ enabled: false, epicness: 0, period: 1 })
  })

  it('the default visual state has VJ looks, with a valid active scene and auto off', () => {
    const v = initVisualScenesState()
    expect(v.ids.length).toBeGreaterThan(1)
    expect(v.ids).toContain(v.active)
    expect(Object.keys(v.byId).sort()).toEqual([...v.ids].sort())
    expect(v.auto.enabled).toBe(false)
  })

  it('fresh collections never alias each other', () => {
    const a = initScenesState(initLightScene())
    const b = initScenesState(initLightScene())
    expect(a.ids).not.toBe(b.ids)
    expect(a.byId).not.toBe(b.byId)
  })
})
