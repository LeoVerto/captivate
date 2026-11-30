/** More control-slice show actions: auto scenes, performance bank editing, one-shots, atmos fixture config. */
import { describe, expect, it } from 'vitest'
import reducer, {
  addOneShot,
  addPerformanceControl,
  addPerformanceRoute,
  addVjLooks,
  autoBombacity,
  clearPerformanceRoute,
  ensureAtmosFxtrConfig,
  initControlState,
  movePerformanceControl,
  newScene,
  patchAtmosFxtr,
  patchAtmosLevelCh,
  removeAtmosFxtr,
  removeOneShot,
  removePerformanceRoute,
  removeScene,
  renamePerformanceControl,
  selectAtmosFxtr,
  setActiveSceneAutoEnabled,
  setActiveSceneBombacity,
  setActiveSceneName,
  setAtmosFxtrGroup,
  setAutoSceneBombacity,
  setAutoSceneEnabled,
  setAutoSceneEnergyMatchEnabled,
  setAutoSceneMatchAudioEnergy,
  setAutoScenePeriod,
  setOneShotBeats,
  setOneShotEditing,
  setOneShotName,
  setPerformanceControlColor,
  setPerformanceEditUnlocked,
  setPerformanceGridSize,
  setPerformanceOscOut,
  sortScenesByBombacity,
  triggerOneShot,
  type ControlState,
} from './controlSlice'
import type { AnyAction } from '@reduxjs/toolkit'

function run(state: ControlState, ...actions: AnyAction[]): ControlState {
  return actions.reduce((s, a) => reducer(s, a), state)
}

const lightIds = (s: ControlState) => s.light.ids

describe('auto scene and active-scene settings', () => {
  it('auto-scene settings are written per scene type', () => {
    const s = run(
      initControlState(),
      setAutoSceneEnabled({ sceneType: 'visual', val: true }),
      setAutoSceneBombacity({ sceneType: 'visual', val: 0.7 }),
      setAutoScenePeriod({ sceneType: 'visual', val: 4 }),
      setAutoSceneMatchAudioEnergy({ sceneType: 'visual', val: true }),
      setAutoSceneEnergyMatchEnabled({ sceneType: 'visual', val: true })
    )
    expect(s.visual.auto).toEqual({
      enabled: true,
      epicness: 0.7,
      period: 4,
      matchAudioEnergy: true,
      energyMatchEnabled: true,
    })
    expect(s.light.auto.enabled).toBe(false)
  })

  it('active-scene setters only touch the active scene', () => {
    let s = run(initControlState(), newScene('light'))
    const [first, second] = lightIds(s)
    s = run(
      s,
      setActiveSceneName({ sceneType: 'light', val: 'Second' }),
      setActiveSceneBombacity({ sceneType: 'light', val: 0.9 }),
      setActiveSceneAutoEnabled({ sceneType: 'light', val: false })
    )
    expect(s.light.byId[second]).toMatchObject({ name: 'Second', epicness: 0.9, autoEnabled: false })
    expect(s.light.byId[first].name).not.toBe('Second')
  })

  it('addVjLooks restores missing looks without duplicating existing ones', () => {
    const base = initControlState()
    expect(run(base, addVjLooks()).visual.ids).toHaveLength(base.visual.ids.length)
    const trimmed = run(base, removeScene({ sceneType: 'visual', val: { index: 0 } }))
    const restored = run(trimmed, addVjLooks())
    expect(restored.visual.ids).toHaveLength(base.visual.ids.length)
    expect(restored.visual.ids).toContain(restored.visual.active)
  })

  it('autoBombacity spreads energy 0..1 and sortScenesByBombacity orders by it', () => {
    let s = run(initControlState(), newScene('light'), newScene('light'))
    s = run(s, autoBombacity('light'))
    expect(lightIds(s).map((id) => s.light.byId[id].epicness)).toEqual([0, 0.5, 1])
    const [a, b, c] = lightIds(s)
    const energies = { [a]: 0.9, [b]: 0.1, [c]: 0.5 }
    const edited = structuredClone(s)
    for (const [id, e] of Object.entries(energies)) edited.light.byId[id].epicness = e
    expect(lightIds(run(edited, sortScenesByBombacity('light')))).toEqual([b, c, a])
  })

  it('autoBombacity on a single scene sets it to 0', () => {
    const base = initControlState()
    base.light.byId[base.light.active].epicness = 0.8
    const s = run(base, autoBombacity('light'))
    expect(s.light.byId[s.light.active].epicness).toBe(0)
  })
})

describe('performance bank editing', () => {
  function unlocked(...kinds: Array<'pad' | 'slider'>) {
    let s = run(initControlState(), setPerformanceEditUnlocked(true))
    for (const kind of kinds) s = run(s, addPerformanceControl({ kind }))
    return s
  }

  it('grid resize clamps to 2..24 and re-fits every control inside the bank', () => {
    let s = unlocked('pad')
    const id = s.performance.order[0]
    s = run(s, movePerformanceControl({ id, x: 9, y: 9 }), setPerformanceGridSize({ cols: 4, rows: 3 }))
    expect(s.performance).toMatchObject({ cols: 4, rows: 3 })
    const grid = s.performance.controls[id].grid
    expect(grid.x + grid.w).toBeLessThanOrEqual(4)
    expect(grid.y + grid.h).toBeLessThanOrEqual(3)
    expect(run(s, setPerformanceGridSize({ cols: 999, rows: 0 })).performance).toMatchObject({ cols: 24, rows: 2 })
  })

  it('move stays inside the bank, resolves overlaps to a free slot, and is locked unless editing', () => {
    const s = unlocked('pad', 'pad')
    const [a, b] = s.performance.order
    const far = run(s, movePerformanceControl({ id: b, x: 99, y: 99 }))
    expect(far.performance.controls[b].grid.x).toBeLessThanOrEqual(s.performance.cols - 2)
    const onTop = run(
      s,
      movePerformanceControl({ id: b, x: s.performance.controls[a].grid.x, y: s.performance.controls[a].grid.y })
    )
    expect(onTop.performance.controls[b].grid).not.toEqual(onTop.performance.controls[a].grid)
    const locked = run(run(s, setPerformanceEditUnlocked(false)), movePerformanceControl({ id: b, x: 5, y: 5 }))
    expect(locked.performance.controls[b].grid).toEqual(s.performance.controls[b].grid)
  })

  it('rename trims and marks the label manual, blank names are ignored, colours are validated', () => {
    let s = unlocked('slider')
    const id = s.performance.order[0]
    s = run(s, renamePerformanceControl({ id, label: '  Fog  ' }))
    expect(s.performance.controls[id]).toMatchObject({ label: 'Fog', manuallyRenamed: true })
    s = run(s, renamePerformanceControl({ id, label: '   ' }))
    expect(s.performance.controls[id].label).toBe('Fog')
    s = run(s, setPerformanceControlColor({ id, color: '#ABC' }))
    expect(s.performance.controls[id].color).toBe('#aabbcc')
    s = run(s, setPerformanceControlColor({ id, color: 'red' }))
    expect(s.performance.controls[id].color).toMatch(/^#[0-9a-f]{6}$/)
  })

  it('OSC out settings normalise the address and ignore unknown ids', () => {
    let s = unlocked('pad')
    const id = s.performance.order[0]
    s = run(s, setPerformanceOscOut({ id, enabled: true, address: '  /perf/pad  ' }))
    expect(s.performance.controls[id]).toMatchObject({ oscSendEnabled: true, oscAddress: '/perf/pad' })
    expect(() => run(s, setPerformanceOscOut({ id: 'nope', enabled: true }))).not.toThrow()
  })

  it('routes: remove by valid index, a removed last route deletes the key, clear removes all', () => {
    let s = unlocked('slider')
    const id = s.performance.order[0]
    const routes = () => s.light.byId[s.light.active].performanceRoutes?.[id] as unknown[] | undefined
    s = run(
      s,
      addPerformanceRoute({ controlId: id, action: { type: 'setMaster' } }),
      addPerformanceRoute({ controlId: id, action: { type: 'setBpm' } })
    )
    s = run(s, removePerformanceRoute({ controlId: id, index: 0 }))
    expect(routes()).toHaveLength(1)
    s = run(s, removePerformanceRoute({ controlId: id, index: 0 }))
    expect(routes()).toBeUndefined()
    s = run(s, addPerformanceRoute({ controlId: id, action: { type: 'setMaster' } }), clearPerformanceRoute(id))
    expect(routes()).toBeUndefined()
  })
})

describe('one-shots', () => {
  it('add, edit, rename, retime and remove', () => {
    let s = run(initControlState(), addOneShot(), addOneShot())
    const [a, b] = s.oneShots.ids
    expect(s.oneShots.editingId).toBe(b)
    s = run(s, setOneShotEditing(a), setOneShotName({ id: a, name: 'Flash' }), setOneShotBeats({ id: a, beats: 2 }))
    expect(s.oneShots.editingId).toBe(a)
    expect(s.oneShots.byId[a]).toMatchObject({ name: 'Flash', beats: 2 })
    s = run(s, setOneShotEditing('ghost'))
    expect(s.oneShots.editingId).toBe(a)
    s = run(s, removeOneShot(a))
    expect(s.oneShots.ids).toEqual([b])
    expect(s.oneShots.editingId).toBe(b)
  })

  it('triggering restarts a playing one-shot and ignores unknown ids and non-finite beats', () => {
    let s = run(initControlState(), addOneShot())
    const id = s.oneShots.ids[0]
    s = run(s, setOneShotBeats({ id, beats: 2 }), triggerOneShot({ id, startBeat: 4 }))
    expect(s.oneShots.playing).toEqual([{ id, startBeat: 4 }])
    s = run(s, triggerOneShot({ id, startBeat: 5 }))
    expect(s.oneShots.playing).toEqual([{ id, startBeat: 5 }])
    const same = run(s, triggerOneShot({ id: 'ghost', startBeat: 6 }), triggerOneShot({ id, startBeat: NaN }))
    expect(same.oneShots.playing).toEqual([{ id, startBeat: 5 }])
    expect(run(s, removeOneShot(id)).oneShots.playing).toEqual([])
  })
})

describe('atmospherics fixture configuration reducers', () => {
  const atmos = (s: ControlState) => s.device.connectionSettings.atmos

  it('ensure creates a default config and selects it; select validates; remove re-selects', () => {
    let s = run(initControlState(), ensureAtmosFxtrConfig(' fog1 '), ensureAtmosFxtrConfig('haze'))
    expect(Object.keys(atmos(s).fixtures)).toEqual(['fog1', 'haze'])
    expect(atmos(s).selectedFixtureId).toBe('haze')
    s = run(s, selectAtmosFxtr('fog1'))
    expect(atmos(s).selectedFixtureId).toBe('fog1')
    s = run(s, selectAtmosFxtr(null))
    expect(atmos(s).selectedFixtureId).toBeNull()
    s = run(s, selectAtmosFxtr('new'))
    expect(atmos(s).fixtures.new).toBeDefined()
    s = run(s, removeAtmosFxtr('new'))
    expect(atmos(s).fixtures.new).toBeUndefined()
    expect(atmos(s).selectedFixtureId).not.toBe('new')
    expect(atmos(run(s, ensureAtmosFxtrConfig('   '))).selectedFixtureId).toBe(atmos(s).selectedFixtureId)
  })

  it('patching a fixture keeps its timing inside the documented clamps', () => {
    let s = run(initControlState(), ensureAtmosFxtrConfig('fog1'))
    s = run(
      s,
      patchAtmosFxtr({
        fixtureId: 'fog1',
        patch: { enabled: false, groupName: ' Haze ', pulseMs: 1, delayMs: -1, intervalMs: 5, manualDelayMs: 1e12 },
      })
    )
    expect(atmos(s).fixtures.fog1).toMatchObject({
      enabled: false,
      groupName: 'Haze',
      pulseMs: 10,
      delayMs: 0,
      intervalMs: 10,
      manualDelayMs: 600000,
    })
    expect(atmos(run(s, patchAtmosFxtr({ fixtureId: 'unknown', patch: { enabled: false } }))).fixtures.unknown).toBeUndefined()
  })

  it('group and level channel patches are normalised', () => {
    let s = run(initControlState(), setAtmosFxtrGroup({ fixtureId: 'fog1', groupName: '  Back  ' }))
    expect(atmos(s).fixtures.fog1?.groupName).toBe('Back')
    s = run(s, patchAtmosLevelCh({ fixtureId: 'fog1', channelNumber: 2, patch: { controlMode: 'manual', manualValue: 9 } }))
    expect(atmos(s).fixtures.fog1?.levelChannels[2]).toMatchObject({ controlMode: 'manual', manualValue: 1 })
    s = run(s, setAtmosFxtrGroup({ fixtureId: 'fog1', groupName: '   ' }))
    expect(atmos(s).fixtures.fog1?.groupName).toBe('Back')
  })
})
