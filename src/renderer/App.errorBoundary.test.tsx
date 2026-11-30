/**
 * Error containment in the main window (BUG-U8-02).
 *
 * `App.tsx` wraps the menu bar (Master, Blackout), the active page, the bottom
 * status bar, overlays and dialogs in one `ErrorBoundary`. Intended: a page
 * that throws during render is contained to the page area. Master and Blackout
 * stay mounted and usable, and switching to another page renders that page
 * (a per-page boundary with `resetKeys={[activePage]}`).
 *
 * The throwing page is a stand-in for the Share page, so the test does not
 * depend on any particular page bug (BUG-U8-03 is one real trigger).
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { act, screen } from '@testing-library/react'
import { renderWithProviders } from 'test/helpers/renderWithProviders'
import { installDomStubs } from 'test/helpers/rendererDom'
import { storeFromProjectSave } from 'test/helpers/projectState'
import { buildDemoProject } from 'test/fixtures/buildDemoProject'
import type { ReduxStore } from './redux/store'
import { setActivePage } from './redux/guiSlice'

const page = vi.hoisted(() => ({ throws: false }))

vi.mock('./pages/Share', () => ({
  default: function SharePageStandIn() {
    if (page.throws) throw new Error('page render failed')
    return <div data-testid="share-page">share page</div>
  },
}))

// Static import: App reaches most of the renderer (MUI, three.js), so load it
// while the file is collected, not inside a test or hook.
import App from './App'

const demo = buildDemoProject()

function storeOnSharePage(): ReduxStore {
  const store = storeFromProjectSave(demo.projectSave)
  store.dispatch(setActivePage('Share'))
  return store
}

const blackoutButton = () => screen.queryByRole('button', { name: /blackout/i })
const masterSlider = () =>
  screen.queryByRole('slider', { name: 'Master output intensity' })

/** React reports caught render errors to console.error and window 'error'. */
function renderQuietly(store: ReduxStore) {
  const spy = vi.spyOn(console, 'error').mockImplementation(() => undefined)
  const cancel = (ev: ErrorEvent) => ev.preventDefault()
  window.addEventListener('error', cancel)
  try {
    return renderWithProviders(<App />, { store })
  } finally {
    window.removeEventListener('error', cancel)
    spy.mockRestore()
  }
}

beforeEach(() => {
  installDomStubs()
  page.throws = false
})

describe('App: global controls', () => {
  it('shows Master and Blackout next to a healthy page', () => {
    renderWithProviders(<App />, { store: storeOnSharePage() })
    expect(screen.getByTestId('share-page')).toBeInTheDocument()
    expect(blackoutButton()).toBeInTheDocument()
    expect(masterSlider()).toBeInTheDocument()
  })

  it('a page that throws does not take the app down to a white screen', () => {
    page.throws = true
    renderQuietly(storeOnSharePage())
    expect(screen.getByText('page render failed')).toBeInTheDocument()
  })
})

describe('App: a page crash is contained to the page (BUG-U8-02)', () => {
  it.fails('BUG-U8-02: Master and Blackout stay mounted and usable when the active page throws', async () => {
    page.throws = true
    const store = storeOnSharePage()
    const { user } = renderQuietly(store)
    const button = blackoutButton()
    expect(button).toBeInTheDocument()
    expect(masterSlider()).toBeInTheDocument()
    await user.click(button!)
    expect(store.getState().gui.blackout).toBe(true)
  })

  it.fails('BUG-U8-02: switching to another page after a page crash renders that page', () => {
    page.throws = true
    const store = storeOnSharePage()
    renderQuietly(store)
    act(() => {
      store.dispatch(setActivePage('Mixer'))
    })
    expect(screen.queryByText('page render failed')).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Reset' })).toBeInTheDocument()
  })
})
