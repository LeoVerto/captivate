/**
 * Modulation page render cost (BUG-U8-05).
 *
 * The Modulation page shows one `ModulationSlider` per (modulator, split,
 * param), one `ModulatorControl` per modulator and one `ParamsControl` per
 * split. Several of their selectors build a new array, object or Set on every
 * call (`scene.modulators.map(m => m.lfo.shape)`, `{ outgoingTargets,
 * incomingSources }`, `getCustomChannels(dmx)`), and react-redux compares
 * selector results with `===`, so each store update re-renders them all.
 *
 * Intended: a store update that changes nothing a component shows does not
 * re-render it, and dragging one modulation amount re-renders that slider only.
 *
 * Each component is mounted under its own React `<Profiler>`; `onRender`
 * fires once per commit in which something inside that profiler rendered. The
 * surrounding tree is static, so a count after mount is the component's own
 * re-renders. No timers are involved.
 */
import { Profiler, type ReactNode } from 'react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { act } from '@testing-library/react'
import { renderWithProviders } from 'test/helpers/renderWithProviders'
import { installDomStubs } from 'test/helpers/rendererDom'
import { storeFromProjectSave } from 'test/helpers/projectState'
import { buildDemoProject } from 'test/fixtures/buildDemoProject'
import ModulationSlider from './ModulationSlider'
import ModulatorControl from './ModulatorControl'
import ParamsControl from '../controls/ParamsControl'
import { setBlackout } from '../redux/guiSlice'
import { setMaster, setModulation } from '../redux/controlSlice'
import type { ReduxStore } from '../redux/store'

const demo = buildDemoProject()

/** The demo's active scene ("Moonlight"): modulator -> (split, param). */
const SLIDERS = [
  { id: 'slider:mod0:brightness', modIndex: 0, splitIndex: 0, param: 'brightness' },
  { id: 'slider:mod1:saturation', modIndex: 1, splitIndex: 0, param: 'saturation' },
  { id: 'slider:mod2:xAxis', modIndex: 2, splitIndex: 1, param: 'xAxis' },
  { id: 'slider:mod3:yAxis', modIndex: 3, splitIndex: 1, param: 'yAxis' },
] as const

const commits = new Map<string, number>()
function onRender(id: string) {
  commits.set(id, (commits.get(id) ?? 0) + 1)
}
const committed = () => Object.fromEntries(commits)

function Counted({ id, children }: { id: string; children: ReactNode }) {
  return (
    <Profiler id={id} onRender={onRender}>
      {children}
    </Profiler>
  )
}

function ModulationPagePieces() {
  return (
    <>
      {SLIDERS.map((s) => (
        <Counted key={s.id} id={s.id}>
          <ModulationSlider modIndex={s.modIndex} splitIndex={s.splitIndex} param={s.param} />
        </Counted>
      ))}
      <Counted id="modulator-control:0">
        <ModulatorControl index={0} />
      </Counted>
      <Counted id="params-control:0">
        <ParamsControl splitIndex={0} />
      </Counted>
    </>
  )
}

function mountPieces(): ReduxStore {
  const store = storeFromProjectSave(demo.projectSave)
  // Precondition: the demo's active scene has the modulation rows used above.
  const light = store.getState().control.present.light
  const scene = light.byId[light.active]
  for (const s of SLIDERS) {
    expect(scene.modulators[s.modIndex].splitModulations[s.splitIndex][s.param]).toBeTypeOf('number')
  }
  renderWithProviders(<ModulationPagePieces />, { store })
  // Mount effects may dispatch fix-ups; count from a settled tree.
  commits.clear()
  return store
}

beforeEach(() => {
  installDomStubs()
  // jsdom has no Web Animations API; ParamSlider's label ticker calls
  // element.animate() because jsdom reports every label as overflowing.
  if (typeof Element.prototype.animate !== 'function') {
    Element.prototype.animate = function animate() {
      return { cancel() {} } as unknown as Animation
    }
  }
  commits.clear()
  // react-redux's development stability check warns once per unstable
  // selector; that is the symptom under test, not useful output.
  const warn = console.warn.bind(console)
  vi.spyOn(console, 'warn').mockImplementation((...args: unknown[]) => {
    if (String(args[0]).includes('returned a different result')) return
    warn(...args)
  })
})

describe('Modulation page render counting (harness)', () => {
  it('each counted component commits on mount', () => {
    const store = storeFromProjectSave(demo.projectSave)
    renderWithProviders(<ModulationPagePieces />, { store })
    for (const s of SLIDERS) expect(commits.get(s.id)).toBeGreaterThan(0)
    expect(commits.get('modulator-control:0')).toBeGreaterThan(0)
    expect(commits.get('params-control:0')).toBeGreaterThan(0)
  })

  it('a dispatch that leaves the store unchanged re-renders nothing', () => {
    const store = mountPieces()
    act(() => {
      store.dispatch(setBlackout(store.getState().gui.blackout))
    })
    expect(committed()).toEqual({})
  })
})

describe('Modulation page re-renders (BUG-U8-05)', () => {
  it.fails('BUG-U8-05: a master move re-renders no modulation slider, modulator or params panel', () => {
    const store = mountPieces()
    act(() => {
      store.dispatch(setMaster(0.4))
    })
    expect(committed()).toEqual({})
  })

  it.fails('BUG-U8-05: a blackout toggle re-renders no modulation slider, modulator or params panel', () => {
    const store = mountPieces()
    act(() => {
      store.dispatch(setBlackout(!store.getState().gui.blackout))
    })
    expect(committed()).toEqual({})
  })

  it.fails('BUG-U8-05: dragging one modulation amount re-renders that slider only', () => {
    const store = mountPieces()
    act(() => {
      store.dispatch(
        setModulation({ splitIndex: 0, modIndex: 0, param: 'brightness', value: 0.8 })
      )
    })
    const sliders = Object.fromEntries(
      Object.entries(committed()).filter(([id]) => id.startsWith('slider:'))
    )
    expect(sliders).toEqual({ 'slider:mod0:brightness': 1 })
    expect(commits.get('modulator-control:0')).toBeUndefined()
  })
})
