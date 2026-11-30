/**
 * Layer/projection-mapping config is loaded from project files, so every
 * normaliser has to turn garbage into a safe, usable config.
 */
import { describe, expect, it } from 'vitest'
import { seedRandom } from 'test/helpers/determinism'
import {
  initLayerConfig,
  initProjectionMappingConfig,
  normLayerCfg,
  normProjMapCfg,
  visContainerType,
  visPreviewRatioOk,
} from './LayerConfig'

const GARBAGE: unknown[] = [undefined, null, 0, 42, NaN, '', 'text', true, [], [1, 2], () => 1]

describe('normLayerCfg', () => {
  it.each(GARBAGE.map((g) => [String(g), g]))('turns %s into a valid config', (_n, input) => {
    const cfg = normLayerCfg(input)
    expect(cfg.container).toBe('builtin')
    expect(cfg.previewAspectRatio).toBe('16:9')
    expect(cfg.projectionMapping.outputs.length).toBeGreaterThan(0)
    expect(cfg.projectionMapping.activeOutputId).toBe(cfg.projectionMapping.outputs[0].id)
    expect(cfg.builtin).toBeDefined()
  })

  it('keeps a supported aspect ratio and rejects others', () => {
    expect(normLayerCfg({ previewAspectRatio: '4:3' }).previewAspectRatio).toBe('4:3')
    expect(normLayerCfg({ previewAspectRatio: '21:9' }).previewAspectRatio).toBe('16:9')
    expect(normLayerCfg({ previewAspectRatio: 43 }).previewAspectRatio).toBe('16:9')
  })

  it('always forces the builtin container, whatever the file says', () => {
    expect(normLayerCfg({ container: 'projectm' }).container).toBe('builtin')
  })

  it('is stable: normalising a normalised config changes nothing', () => {
    const once = normLayerCfg(initLayerConfig())
    expect(normLayerCfg(once)).toEqual(once)
  })

  it('does not mutate its input', () => {
    const input = Object.freeze({
      previewAspectRatio: '4:3',
      projectionMapping: Object.freeze({ outputs: Object.freeze([]) }),
    })
    expect(() => normLayerCfg(input)).not.toThrow()
  })
})

describe('type guards', () => {
  it('visContainerType / visPreviewRatioOk accept only known ids', () => {
    expect(visContainerType('builtin')).toBe(true)
    expect(visContainerType('projectm')).toBe(false)
    expect(visContainerType(undefined)).toBe(false)
    expect(visPreviewRatioOk('16:9')).toBe(true)
    expect(visPreviewRatioOk('4:3')).toBe(true)
    expect(visPreviewRatioOk('1:1')).toBe(false)
    expect(visPreviewRatioOk(null)).toBe(false)
  })
})

describe('normProjMapCfg', () => {
  it('defaults: one full-frame output, active, grids on', () => {
    seedRandom(1)
    const cfg = initProjectionMappingConfig()
    expect(cfg.enabled).toBe(false)
    expect(cfg.showAlignmentGrid).toBe(true)
    expect(cfg.showKeystoneGrid).toBe(true)
    expect(cfg.showSelectedOutputGrid).toBe(false)
    expect(cfg.outputs).toHaveLength(1)
    expect(cfg.activeOutputId).toBe(cfg.outputs[0].id)
    expect(cfg.outputs[0].corners).toEqual([
      { x: 0, y: 0 },
      { x: 1, y: 0 },
      { x: 1, y: 1 },
      { x: 0, y: 1 },
    ])
  })

  it('clamps corner positions to -0.5..1.5 and zeroes non-finite ones', () => {
    const cfg = normProjMapCfg({
      outputs: [
        {
          id: 'a',
          name: 'A',
          corners: [
            { x: -9, y: 9 },
            { x: NaN, y: Infinity },
            { x: 'x', y: null },
            { x: 0.25, y: 0.75 },
          ],
        },
      ],
    })
    expect(cfg.outputs[0].corners).toEqual([
      { x: -0.5, y: 1.5 },
      { x: 0, y: 0 },
      { x: 0, y: 0 },
      { x: 0.25, y: 0.75 },
    ])
  })

  it('fills missing corners from the full-frame default', () => {
    const cfg = normProjMapCfg({ outputs: [{ id: 'a', corners: [{ x: 0.1, y: 0.1 }] }] })
    expect(cfg.outputs[0].corners).toHaveLength(4)
    expect(cfg.outputs[0].corners[1]).toEqual({ x: 1, y: 0 })
  })

  it('keeps the source rect inside the frame with a non-zero size', () => {
    const rect = (r: unknown) =>
      normProjMapCfg({ outputs: [{ id: 'a', sourceRect: r }] }).outputs[0].sourceRect
    expect(rect({ x: 2, y: -3, width: 5, height: 5 })).toEqual({
      x: 1,
      y: 0,
      width: 0.001,
      height: 1,
    })
    expect(rect({ x: 0.5, y: 0.5, width: 9, height: 9 })).toEqual({
      x: 0.5,
      y: 0.5,
      width: 0.5,
      height: 0.5,
    })
    expect(rect({ x: 0, y: 0, width: 0, height: -1 })).toEqual({
      x: 0,
      y: 0,
      width: 0.001,
      height: 0.001,
    })
    expect(rect(undefined)).toEqual({ x: 0, y: 0, width: 1, height: 1 })
    expect(rect({ x: NaN, y: NaN, width: NaN, height: NaN })).toEqual({
      x: 0,
      y: 0,
      width: 1,
      height: 1,
    })
  })

  it('names unnamed outputs "Output N" and trims names', () => {
    const cfg = normProjMapCfg({
      outputs: [
        { id: 'a', name: '   ' },
        { id: 'b', name: '  Left wall ' },
      ],
    })
    expect(cfg.outputs.map((o) => o.name)).toEqual(['Output 1', 'Left wall'])
  })

  it('falls back to the first output when activeOutputId is unknown', () => {
    const cfg = normProjMapCfg({
      activeOutputId: 'ghost',
      outputs: [{ id: 'a' }, { id: 'b' }],
    })
    expect(cfg.activeOutputId).toBe('a')
    expect(
      normProjMapCfg({ activeOutputId: 'b', outputs: [{ id: 'a' }, { id: 'b' }] }).activeOutputId
    ).toBe('b')
  })

  it('always leaves at least one output', () => {
    for (const outputs of [undefined, [], 'x', [null], [undefined, 3]]) {
      expect(normProjMapCfg({ outputs }).outputs.length).toBeGreaterThan(0)
    }
  })

  it('only literal true enables mapping; grids default on unless explicitly false', () => {
    const cfg = normProjMapCfg({
      enabled: 'yes',
      showAlignmentGrid: 0,
      showKeystoneGrid: false,
      showSelectedOutputGrid: 1,
    })
    expect(cfg.enabled).toBe(false)
    expect(cfg.showAlignmentGrid).toBe(true)
    expect(cfg.showKeystoneGrid).toBe(false)
    expect(cfg.showSelectedOutputGrid).toBe(false)
  })

  it('is stable when normalised twice', () => {
    const once = normProjMapCfg({ outputs: [{ id: 'a', corners: [{ x: 3, y: 3 }] }] })
    expect(normProjMapCfg(once)).toEqual(once)
  })

  // A disabled output is filtered out here, so saving a project with one
  // output switched off and loading it again silently deletes that output's
  // keystone corners and crop.
  it.fails('BUG-U6-06: a disabled output survives a save/load round trip', () => {
    const saved = {
      activeOutputId: 'a',
      outputs: [
        { id: 'a', name: 'Main', enabled: true },
        {
          id: 'b',
          name: 'Side wall',
          enabled: false,
          corners: [
            { x: 0.1, y: 0.1 },
            { x: 0.9, y: 0.1 },
            { x: 0.9, y: 0.9 },
            { x: 0.1, y: 0.9 },
          ],
        },
      ],
    }
    const loaded = normProjMapCfg(saved)
    expect(loaded.outputs.map((o) => o.id)).toEqual(['a', 'b'])
    expect(loaded.outputs[1].enabled).toBe(false)
  })
})
