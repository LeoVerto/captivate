import { describe, expect, it } from 'vitest'
import reducer, {
  clearAtmosManualTriggers,
  fireAtmosManualTrigger,
  initGuiState,
  setActivePage,
  setBlackout,
  type GuiState,
} from './guiSlice'
import type { AnyAction } from '@reduxjs/toolkit'

const run = (s: GuiState, ...actions: AnyAction[]) =>
  actions.reduce((acc, a) => reducer(acc, a), s)

describe('gui slice: blackout', () => {
  it('starts off', () => {
    expect(initGuiState().blackout).toBe(false)
  })

  it('setBlackout sets exactly the given boolean (idempotent, no toggling surprises)', () => {
    let s = run(initGuiState(), setBlackout(true))
    expect(s.blackout).toBe(true)
    s = run(s, setBlackout(true))
    expect(s.blackout).toBe(true)
    s = run(s, setBlackout(false))
    expect(s.blackout).toBe(false)
  })

  it('actions are prefixed "gui/" (shared across windows)', () => {
    expect(setBlackout(true).type).toBe('gui/setBlackout')
  })
})

describe('gui slice: atmos manual trigger nonce', () => {
  it('increments per fire and is per fixture', () => {
    let s = run(initGuiState(), fireAtmosManualTrigger('fog1'), fireAtmosManualTrigger('fog1'))
    s = run(s, fireAtmosManualTrigger('haze'))
    expect(s.atmosManualTriggerNonceByFixtureId).toEqual({ fog1: 2, haze: 1 })
  })

  it('trims ids and ignores blank ids', () => {
    const s = run(initGuiState(), fireAtmosManualTrigger('  fog1 '), fireAtmosManualTrigger('   '))
    expect(s.atmosManualTriggerNonceByFixtureId).toEqual({ fog1: 1 })
  })

  it('clearAtmosManualTriggers empties the map', () => {
    const s = run(initGuiState(), fireAtmosManualTrigger('fog1'), clearAtmosManualTriggers())
    expect(s.atmosManualTriggerNonceByFixtureId).toEqual({})
  })
})

describe('gui slice: page', () => {
  it('maps the legacy Streaming page to Video', () => {
    expect(run(initGuiState(), setActivePage('Streaming' as never)).activePage).toBe('Video')
    expect(run(initGuiState(), setActivePage('Mixer')).activePage).toBe('Mixer')
  })
})
