/**
 * Mover kinematics when one mover is in two splits of the active scene.
 *
 * Kinematics limit how fast a head turns (average-mover velocity and
 * acceleration, docs/dmx-movers.md). Intended: the head steps once per output
 * frame, so its speed does not depend on how many splits address it. Today
 * the motion state is keyed per universe (`u<n>:<fixture>:x..:y..`) and
 * stepped once per split: the second step in the same millisecond sees an
 * elapsed time of 0 and falls back to a full frame (moverKinematics.ts
 * `stepMoverJointMotion`), so the head moves twice as far per frame.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { buildDemoProject, DEMO_FIXTURE_IDS } from 'test/fixtures/buildDemoProject'
import { cleanStateFromProjectSave } from 'test/helpers/projectState'
import { useFakeClock } from 'test/helpers/determinism'
import { calculateDmx } from './dmxEngine'
import { initTimeState } from '../../shared/TimeState'
import { resetMoverJointMotionState } from '../../shared/moverKinematics'
import { getOutputParams } from '../../shared/modulation'
import { getAllParamKeys } from '../../renderer/redux/dmxSlice'
import type { CleanReduxState } from '../../renderer/redux/store'
import type { SplitState } from '../../renderer/redux/realtimeStore'

const FRAME_MS = 1000 / 90

function moverRig(extraMoverSplit: boolean): CleanReduxState {
  const state = cleanStateFromProjectSave(buildDemoProject().projectSave)
  state.gui.moverAdvancedControlEnabled = true
  state.dmx.moverGroupSettings = { Movers: { kinematicsEnabled: true } } as never
  const scene = state.control.light.byId[state.control.light.active]!
  scene.modulators = [] // static scene: modulations are stored per split
  const moverSplit = scene.splitScenes.find((s) => s.groups?.Movers === true)
  expect(moverSplit).toBeDefined()
  if (extraMoverSplit) scene.splitScenes.push(structuredClone(moverSplit!))
  return state
}

/** Pan (coarse + fine / 255) of the barrel mover over `frames` frames: settled at pad 0.1, then aimed at 0.9. */
function panTrajectory(state: CleanReduxState, frames: number): number[] {
  const scene = state.control.light.byId[state.control.light.active]!
  const keys = getAllParamKeys(state.dmx)
  const fixture = state.dmx.universe.find((f) => f.id === DEMO_FIXTURE_IDS.moverBarrel)!
  const type = state.dmx.fixtureTypesByID[fixture.type]!
  const panC = fixture.ch - 1 + type.channels.findIndex((c) => c.type === 'axis' && c.dir === 'x' && !c.isFine)
  const panFIdx = type.channels.findIndex((c) => c.type === 'axis' && c.dir === 'x' && c.isFine)
  const panF = panFIdx < 0 ? -1 : fixture.ch - 1 + panFIdx

  const splits = (pad: number): SplitState[] =>
    scene.splitScenes.map((split, i) => ({
      outputParams: {
        ...getOutputParams(0, scene, i, keys),
        ...(split.groups?.Movers === true ? { xAxis: pad, yAxis: 0.5 } : {}),
      },
      randomizer: [],
      chase: { points: [], head: 0, bounceDir: 1 },
    }))

  const out: number[] = []
  for (let n = 0; n < frames; n++) {
    const pad = n === 0 ? 0.1 : 0.9
    const u = calculateDmx(state, splits(pad), { ...initTimeState(), isPlaying: true, dt: FRAME_MS, beats: n / 90 })[0]!
    out.push(u[panC]! + (panF >= 0 ? u[panF]! / 255 : 0))
    vi.advanceTimersByTime(FRAME_MS)
  }
  return out
}

beforeEach(() => {
  useFakeClock()
  resetMoverJointMotionState()
})

describe('mover kinematics with overlapping splits', () => {
  it('a mover in one split moves towards the target at a limited speed (control)', () => {
    const pan = panTrajectory(moverRig(false), 20)
    expect(Math.abs(pan[19]! - pan[0]!)).toBeGreaterThan(5)
    for (let n = 1; n < pan.length; n++) expect(Math.abs(pan[n]! - pan[n - 1]!)).toBeLessThan(5)
  })

  it.fails('BUG-U9-07: a mover addressed by two splits with the same target moves at the same speed as in one split', () => {
    const single = panTrajectory(moverRig(false), 20)
    resetMoverJointMotionState()
    const double = panTrajectory(moverRig(true), 20)
    const drift = double.map((v, n) => Math.round((v - single[n]!) * 100) / 100)
    expect(drift.every((d) => Math.abs(d) < 0.5), `pan difference per frame: ${drift.join(', ')}`).toBe(true)
  })
})
