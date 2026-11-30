/**
 * Proof test: the DMX engine runs under node with the demo project fixture.
 * (Detailed dmxEngine behaviour is covered in dmxEngine.*.test.ts.)
 */
import { describe, expect, it } from 'vitest'
import { buildDemoProject } from 'test/fixtures/buildDemoProject'
import { cleanStateFromProjectSave } from 'test/helpers/projectState'
import { calculateDmx, finalizeDmxUniverses } from './dmxEngine'
import { initTimeState } from '../../shared/TimeState'
import { DMX_NUM_CHANNELS } from '../../shared/dmxFixtures'

function demoFrame(patch?: (state: ReturnType<typeof cleanStateFromProjectSave>) => void) {
  const { projectSave } = buildDemoProject()
  const state = cleanStateFromProjectSave(projectSave)
  patch?.(state)
  const frame = calculateDmx(state, [], initTimeState())
  finalizeDmxUniverses(state, frame)
  return { state, frame }
}

describe('dmxEngine with the demo project', () => {
  it('computes one 512-channel universe of in-range values', () => {
    const { frame } = demoFrame()
    expect(frame).toHaveLength(1)
    expect(frame[0]).toHaveLength(DMX_NUM_CHANNELS)
    // Engine values may be fractional; transports round to bytes
    // (e.g. writeArtDmxPacket). They must still be finite and within 0..255.
    for (const value of frame[0]) {
      expect(Number.isFinite(value)).toBe(true)
      expect(value).toBeGreaterThanOrEqual(0)
      expect(value).toBeLessThanOrEqual(255)
    }
  })

  it('keeps unpatched channels at zero', () => {
    const { state, frame } = demoFrame()
    const lastPatched = Math.max(
      ...state.dmx.universe.map(
        (f) => f.ch - 1 + state.dmx.fixtureTypesByID[f.type].channels.length
      )
    )
    expect(frame[0].slice(lastPatched).every((v) => v === 0)).toBe(true)
  })

  it('outputs an all-zero universe while blackout is on', () => {
    // Precondition, so the zero check cannot pass vacuously: without blackout
    // the demo project lights 8 channels.
    const lit = demoFrame().frame[0].filter((v) => v !== 0)
    expect(lit).toHaveLength(8)

    const { frame } = demoFrame((state) => {
      state.gui.blackout = true
    })
    expect(frame[0].every((v) => v === 0)).toBe(true)
  })
})
