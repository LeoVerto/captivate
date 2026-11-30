import { describe, expect, it } from 'vitest'
import UpdateResource from './UpdateResource'
import { initTimeState } from '../../shared/TimeState'
import { initAudioEngineMetrics } from '../../shared/audioEngine'

function data(patch: { beats?: number; bpm?: number; dt?: number; epicness?: number } = {}) {
  return {
    dt: patch.dt ?? 16,
    time: { ...initTimeState(), beats: patch.beats ?? 0, bpm: patch.bpm ?? 120 },
    params: {},
    scene: { epicness: patch.epicness ?? 0 },
    master: 1,
    size: { width: 100, height: 100 },
    audio: initAudioEngineMetrics(),
  }
}

describe('UpdateResource', () => {
  it('copies the frame data it was constructed with', () => {
    const r = new UpdateResource(data({ dt: 20, bpm: 100 }))
    expect(r.dt).toBe(20)
    expect(r.time.bpm).toBe(100)
    expect(r.master).toBe(1)
  })

  it('update() replaces the frame data', () => {
    const r = new UpdateResource(data())
    r.update({ ...data({ dt: 33, bpm: 90 }), master: 0.25 })
    expect(r.dt).toBe(33)
    expect(r.time.bpm).toBe(90)
    expect(r.master).toBe(0.25)
  })

  it('isNewPeriod is true only on the frame that crosses a boundary', () => {
    const r = new UpdateResource(data({ beats: 3.9 }))
    r.update(data({ beats: 4.1 }))
    expect(r.isNewPeriod(4)).toBe(true)
    r.update(data({ beats: 4.3 }))
    expect(r.isNewPeriod(4)).toBe(false)
  })

  it('isNewPeriod ignores a bad period or a clock that did not advance', () => {
    const r = new UpdateResource(data({ beats: 1 }))
    r.update(data({ beats: 1 }))
    expect(r.isNewPeriod(1)).toBe(false)
    r.update(data({ beats: 5 }))
    expect(r.isNewPeriod(0)).toBe(false)
    expect(r.isNewPeriod(NaN)).toBe(false)
    expect(r.isNewPeriod(-2)).toBe(false)
  })

  it('msPerPeriod converts beats to milliseconds at the current tempo', () => {
    expect(new UpdateResource(data({ bpm: 120 })).msPerPeriod(4)).toBe(2000)
    expect(new UpdateResource(data({ bpm: 60 })).msPerPeriod(1)).toBe(1000)
  })

  it('beatsIn / beatsLeft describe position inside a period', () => {
    const r = new UpdateResource(data({ beats: 5.5 }))
    expect(r.beatsIn(4)).toBeCloseTo(1.5)
    expect(r.beatsLeft(4)).toBeCloseTo(2.5)
  })

  it('beatsPerFrame follows dt and bpm; framesLeft is beats left / beatsPerFrame', () => {
    const r = new UpdateResource(data({ dt: 500, bpm: 120, beats: 0 }))
    expect(r.beatsPerFrame()).toBeCloseTo(1) // dt is ms: 0.5 s at 120 bpm = 1 beat
    expect(r.framesLeft(4)).toBeCloseTo(4)
  })

  it('lerpEpicness interpolates a range by the scene energy', () => {
    const r = new UpdateResource(data({ epicness: 0.25 }))
    expect(r.lerpEpicness({ min: 10, max: 20 })).toBeCloseTo(12.5)
  })
})
