/**
 * Window layout persistence: a bad layout file must never stop the app from
 * opening a window on-screen.
 */
import { describe, expect, it, vi, beforeEach } from 'vitest'
import fs from 'fs'
import path from 'path'
import { screen } from 'test/fakes'
import { crashFs } from 'test/helpers/crashFs'
import {
  buildWindowConstructorOptions,
  captureWindowPlacement,
  getWindowLayoutPath,
  initWindowLayout,
  readWindowLayout,
  writeWindowLayout,
  type PersistedWindowLayout,
} from './windowStateStorage'

vi.mock('fs', async (orig) =>
  (await import('test/helpers/crashFs')).makeCrashingFs(await orig<typeof import('fs')>())
)

beforeEach(() => crashFs.reset())

function seed(content: string) {
  fs.mkdirSync(path.dirname(getWindowLayoutPath()), { recursive: true })
  fs.writeFileSync(getWindowLayoutPath(), content)
}

describe('readWindowLayout', () => {
  it('returns defaults without a file and creates nothing', () => {
    expect(readWindowLayout()).toEqual(initWindowLayout())
    expect(fs.existsSync(getWindowLayoutPath())).toBe(false)
  })

  it.each([
    ['empty', ''],
    ['garbage', '%%%'],
    ['truncated', '{"version":1,"main":{"width":12'],
  ])('%s file gives defaults', (_n, content) => {
    seed(content)
    expect(readWindowLayout()).toEqual(initWindowLayout())
  })

  it('JSON null is handled as defaults', () => {
    seed('null')
    expect(readWindowLayout()).toEqual(initWindowLayout())
  })

  it('round-trips a full layout', () => {
    const layout: PersistedWindowLayout = {
      version: 1,
      main: { x: 10, y: 20, width: 1400, height: 900, isMaximized: true, isFullScreen: false },
      detached: [{ page: 'Mixer', x: 5, y: 6, width: 800, height: 600, isMaximized: false, isFullScreen: false }],
      visualizer: {
        isOpen: true,
        placement: { x: 0, y: 0, width: 1920, height: 1080, isMaximized: false, isFullScreen: true },
      },
    }
    expect(writeWindowLayout(layout)).toEqual(layout)
    expect(readWindowLayout()).toEqual(layout)
  })

  it('drops detached windows with an unknown page or no size, keeps valid ones', () => {
    seed(
      JSON.stringify({
        version: 1,
        main: null,
        detached: [
          { page: 'Nope', width: 800, height: 600 },
          { page: 'Mixer', width: 'x', height: 600 },
          { page: 'Led', width: 800, height: 600 },
          null,
          7,
        ],
      })
    )
    expect(readWindowLayout().detached.map((d) => d.page)).toEqual(['Led'])
  })

  it('clamps tiny and rounds fractional sizes; non-finite position becomes undefined', () => {
    seed(JSON.stringify({ main: { width: 10.4, height: 5, x: 'a', y: 3.6 } }))
    const main = readWindowLayout().main!
    expect(main.width).toBe(320)
    expect(main.height).toBe(240)
    expect(main.x).toBeUndefined()
    expect(main.y).toBe(4)
  })

  it('sanitises the visualizer block', () => {
    seed(JSON.stringify({ visualizer: { isOpen: 1, placement: 'x' } }))
    expect(readWindowLayout().visualizer).toEqual({ isOpen: true, placement: null })
  })
})

describe('writeWindowLayout', () => {
  it('creates the directory and sanitises what it stores', () => {
    const saved = writeWindowLayout({
      ...initWindowLayout(),
      main: { width: 1, height: 1 },
    })
    expect(saved.main).toMatchObject({ width: 320, height: 240 })
    expect(JSON.parse(fs.readFileSync(getWindowLayoutPath(), 'utf8')).main.width).toBe(320)
  })

  it.fails('BUG-D3: a crash mid-write leaves the previous layout intact', () => {
    const good = writeWindowLayout({ ...initWindowLayout(), main: { x: 1, y: 2, width: 1200, height: 800 } })
    crashFs.armNextWrite({ file: 'captivate-window-layout.json', keepFraction: 0.5 })
    try {
      writeWindowLayout({ ...initWindowLayout(), main: { x: 9, y: 9, width: 500, height: 500 } })
    } catch {
      // crashed
    }
    expect(readWindowLayout().main).toEqual(good.main)
  })
})

describe('buildWindowConstructorOptions', () => {
  it('falls back to the default size without a placement', () => {
    expect(buildWindowConstructorOptions(null, 1280, 720)).toEqual({ width: 1280, height: 720 })
    expect(buildWindowConstructorOptions(undefined, 100, 100)).toEqual({ width: 320, height: 240 })
  })

  it('restores an on-screen placement', () => {
    expect(buildWindowConstructorOptions({ x: 100, y: 100, width: 800, height: 600 }, 1, 1)).toEqual({
      x: 100,
      y: 100,
      width: 800,
      height: 600,
    })
  })

  it('drops the position of a window that is entirely off every display', () => {
    const out = buildWindowConstructorOptions({ x: 5000, y: 5000, width: 800, height: 600 }, 1, 1)
    expect(out).toEqual({ width: 800, height: 600 })
    expect(out).not.toHaveProperty('x')
  })

  it('ignores a placement with only a size', () => {
    expect(buildWindowConstructorOptions({ width: 900, height: 700 }, 1, 1)).toEqual({ width: 900, height: 700 })
  })

  it('asks the screen module which display matches', () => {
    buildWindowConstructorOptions({ x: 1, y: 1, width: 800, height: 600 }, 1, 1)
    expect(screen.getDisplayMatching).toHaveBeenCalled()
  })
})

describe('captureWindowPlacement', () => {
  const win = (over: Record<string, unknown>) =>
    ({
      isMaximized: () => false,
      isFullScreen: () => false,
      getBounds: () => ({ x: 1, y: 2, width: 3, height: 4 }),
      getNormalBounds: () => ({ x: 10, y: 20, width: 30, height: 40 }),
      ...over,
    }) as any

  it('uses live bounds for a normal window', () => {
    expect(captureWindowPlacement(win({}))).toMatchObject({ x: 1, y: 2, width: 3, height: 4, isMaximized: false })
  })

  it('uses the restorable (normal) bounds for maximized and fullscreen windows', () => {
    expect(captureWindowPlacement(win({ isMaximized: () => true }))).toMatchObject({ x: 10, width: 30, isMaximized: true })
    expect(captureWindowPlacement(win({ isFullScreen: () => true }))).toMatchObject({ x: 10, isFullScreen: true })
  })
})
