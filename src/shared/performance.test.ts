import { describe, expect, it } from 'vitest'
import {
  PERFORMANCE_COLOR_PRESETS,
  PERFORMANCE_DEFAULT_COLOR,
  PERFORMANCE_DEFAULT_COLS,
  PERFORMANCE_DEFAULT_ROWS,
  PERFORMANCE_PAD_SIZE,
  PERFORMANCE_SLIDER_SIZE,
  autoLabelFromDestinationHint,
  cellsOverlap,
  clampGridToBank,
  createPerformanceControl,
  defaultPerformanceLabel,
  findFreeGridSlot,
  initPerformanceBank,
  isSendablePerformanceOscAddress,
  normalizeGridCell,
  normalizePerformanceBank,
  normalizePerformanceColor,
  normalizePerformanceOscAddress,
  normalizePerformanceRouteList,
} from './performance'

describe('normalizePerformanceColor', () => {
  it('accepts #rgb and #rrggbb, expands and lowercases', () => {
    expect(normalizePerformanceColor('#ABC')).toBe('#aabbcc')
    expect(normalizePerformanceColor(' #FF00aa ')).toBe('#ff00aa')
  })

  it('falls back to the default for anything else', () => {
    for (const v of ['red', '#12', '#12345', '#gggggg', '', null, undefined, 5, {}]) {
      expect(normalizePerformanceColor(v)).toBe(PERFORMANCE_DEFAULT_COLOR)
    }
  })
})

describe('grid helpers', () => {
  it('normalizeGridCell pins the size to the kind and clamps position to >= 0 integers', () => {
    expect(normalizeGridCell({ x: 2.6, y: -3 }, 'pad')).toEqual({ x: 3, y: 0, ...PERFORMANCE_PAD_SIZE })
    expect(normalizeGridCell({ x: NaN }, 'slider')).toEqual({ x: 0, y: 0, ...PERFORMANCE_SLIDER_SIZE })
    expect(normalizeGridCell(undefined, 'pad')).toEqual({ x: 0, y: 0, ...PERFORMANCE_PAD_SIZE })
  })

  it('clampGridToBank keeps a cell fully inside the bank', () => {
    expect(clampGridToBank({ x: 99, y: 99, w: 2, h: 2 }, 11, 11)).toEqual({ x: 9, y: 9, w: 2, h: 2 })
    expect(clampGridToBank({ x: -4, y: -4, w: 2, h: 2 }, 11, 11)).toEqual({ x: 0, y: 0, w: 2, h: 2 })
    expect(clampGridToBank({ x: 0, y: 0, w: 5, h: 5 }, 2, 3)).toEqual({ x: 0, y: 0, w: 2, h: 3 })
  })

  it('cellsOverlap is exclusive on the shared edge', () => {
    const a = { x: 0, y: 0, w: 2, h: 2 }
    expect(cellsOverlap(a, { x: 1, y: 1, w: 2, h: 2 })).toBe(true)
    expect(cellsOverlap(a, { x: 2, y: 0, w: 2, h: 2 })).toBe(false)
    expect(cellsOverlap(a, { x: 0, y: 2, w: 2, h: 2 })).toBe(false)
    expect(cellsOverlap(a, a)).toBe(true)
  })

  it('findFreeGridSlot returns the first free top-left, skipping occupied cells and the ignored id', () => {
    const bank = initPerformanceBank()
    expect(findFreeGridSlot(bank, 'pad')).toEqual({ x: 0, y: 0, ...PERFORMANCE_PAD_SIZE })
    const c = createPerformanceControl('pad', { x: 0, y: 0, w: 2, h: 2 })
    bank.controls[c.id] = c
    bank.order.push(c.id)
    expect(findFreeGridSlot(bank, 'pad')).toEqual({ x: 2, y: 0, ...PERFORMANCE_PAD_SIZE })
    expect(findFreeGridSlot(bank, 'pad', c.id)).toEqual({ x: 0, y: 0, ...PERFORMANCE_PAD_SIZE })
  })

  it('findFreeGridSlot returns null when the bank is full', () => {
    const bank = { ...initPerformanceBank(), cols: 2, rows: 2 }
    const c = createPerformanceControl('pad', { x: 0, y: 0, w: 2, h: 2 })
    bank.controls[c.id] = c
    expect(findFreeGridSlot(bank, 'pad')).toBeNull()
  })
})

describe('createPerformanceControl', () => {
  it('starts at 0, un-renamed, with OSC out off', () => {
    const c = createPerformanceControl('slider', { x: 1, y: 1, w: 9, h: 9 })
    expect(c).toMatchObject({
      kind: 'slider',
      label: 'Slider',
      manuallyRenamed: false,
      value: 0,
      oscSendEnabled: false,
      oscAddress: '',
      grid: { x: 1, y: 1, ...PERFORMANCE_SLIDER_SIZE },
    })
    expect(c.id).toBeTruthy()
  })

  it('uses a trimmed custom label or the default one', () => {
    expect(createPerformanceControl('pad', { x: 0, y: 0, w: 1, h: 1 }, '  Go  ').label).toBe('Go')
    expect(createPerformanceControl('pad', { x: 0, y: 0, w: 1, h: 1 }, '   ').label).toBe(defaultPerformanceLabel('pad'))
  })
})

describe('normalizePerformanceBank', () => {
  it('returns an empty default bank for non-objects', () => {
    for (const raw of [undefined, null, 5, 'x']) {
      expect(normalizePerformanceBank(raw)).toEqual(initPerformanceBank())
    }
  })

  it('clamps grid size to 2..24 and migrates the old 8x8 default', () => {
    expect(normalizePerformanceBank({ cols: 99, rows: 1 })).toMatchObject({ cols: 24, rows: 2 })
    expect(normalizePerformanceBank({ cols: 8, rows: 8 })).toMatchObject({
      cols: PERFORMANCE_DEFAULT_COLS,
      rows: PERFORMANCE_DEFAULT_ROWS,
    })
  })

  it('repairs controls: kind, label, grid footprint, colour and value are all normalised', () => {
    const bank = normalizePerformanceBank({
      cols: 4,
      rows: 4,
      controls: {
        a: { id: 'a', kind: 'pad', label: '   ', value: 5, color: 'nope', grid: { x: 50, y: 50, w: 9, h: 9 } },
        b: { kind: 'weird', value: NaN, oscAddress: '  /x/y  ', oscSendEnabled: true },
      },
      order: ['a', 'b', 'ghost'],
    })
    expect(bank.order).toEqual(['a', 'b'])
    expect(bank.controls.a).toMatchObject({
      kind: 'pad',
      label: 'Pad',
      value: 1,
      color: PERFORMANCE_DEFAULT_COLOR,
      grid: { x: 2, y: 2, ...PERFORMANCE_PAD_SIZE },
    })
    expect(bank.controls.b).toMatchObject({
      kind: 'slider',
      value: 0,
      oscAddress: '/x/y',
      oscSendEnabled: true,
    })
  })

  it.fails('BUG-U5-16: keeps controls that exist but are missing from `order` (the "include missing" loop is dead code)', () => {
    const bank = normalizePerformanceBank({ controls: { a: { id: 'a', kind: 'pad' } }, order: [] })
    expect(bank.order).toEqual(['a'])
  })

  it('is idempotent', () => {
    const once = normalizePerformanceBank({
      cols: 6,
      rows: 6,
      editUnlocked: true,
      controls: { a: { id: 'a', kind: 'pad', label: 'X', value: 0.4 } },
      order: ['a'],
    })
    expect(normalizePerformanceBank(once)).toEqual(once)
  })

  it('exposes distinct colour presets', () => {
    expect(new Set(PERFORMANCE_COLOR_PRESETS).size).toBe(PERFORMANCE_COLOR_PRESETS.length)
    expect(PERFORMANCE_DEFAULT_COLOR).toBe(PERFORMANCE_COLOR_PRESETS[0])
  })
})

describe('OSC out addresses', () => {
  it('normalise: trim, cap at 128 chars, non-strings become empty', () => {
    expect(normalizePerformanceOscAddress('  /a  ')).toBe('/a')
    expect(normalizePerformanceOscAddress('/' + 'x'.repeat(300))).toHaveLength(128)
    expect(normalizePerformanceOscAddress(5)).toBe('')
  })

  it('sendable: starts with "/", more than just "/", no whitespace', () => {
    expect(isSendablePerformanceOscAddress('/perf/1')).toBe(true)
    for (const a of ['', '/', 'perf', '/a b', '/a\tb', '/a\nb']) expect(isSendablePerformanceOscAddress(a), a).toBe(false)
  })
})

describe('route lists and labels', () => {
  it('normalizePerformanceRouteList wraps a legacy single action and drops junk', () => {
    expect(normalizePerformanceRouteList({ type: 'setMaster' })).toEqual([{ type: 'setMaster' }])
    expect(normalizePerformanceRouteList([{ type: 'a' }, null, 5, [], { type: '' }, { type: 3 }])).toEqual([{ type: 'a' }])
    expect(normalizePerformanceRouteList(null)).toEqual([])
    expect(normalizePerformanceRouteList([[{ type: 'a' }]])).toEqual([])
  })

  it('autoLabelFromDestinationHint trims and falls back to "Control"', () => {
    expect(autoLabelFromDestinationHint('  Master ')).toBe('Master')
    expect(autoLabelFromDestinationHint('   ')).toBe('Control')
  })
})
