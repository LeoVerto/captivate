/**
 * The remote web UI end to end, minus the network: src/remote/index.tsx is
 * imported for real (it mounts into #root), `WebSocket` is scripted, and the
 * app body is replaced by a small stand-in so the tests are about the client:
 * login -> auth -> app, applying host state, forwarding actions, and what the
 * operator sees when the link drops.
 *
 * The module owns singletons (store, realtimeStore, the dispatch wrapper), so
 * it is imported once and the tests run in order on one connection, returning
 * to the login screen between tests with an `auth_fail`.
 */
import {
  afterAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest'
import { screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { useDispatch } from 'react-redux'
import {
  installFakeWebSocket,
  type FakeSockets,
  type FakeWebSocket,
} from 'test/helpers/fakeWebSocket'
import {
  createReduxStore,
  getCleanReduxState,
  store,
} from 'renderer/redux/store'
import { realtimeStore, initRealtimeState } from 'renderer/redux/realtimeStore'
import { setMaster } from 'renderer/redux/controlSlice'
import { setActivePage, setBlackout } from 'renderer/redux/guiSlice'
// Mounts the client while the file is collected, not in a beforeAll:
// collection has no timeout, hooks have 10 s. Loading index.tsx and its UI
// graph took 2.2-2.6 s alone and went past 10 s with the unit-dom project
// running in parallel. remoteMountPoint must come first (#root, DOM stubs).
import 'test/helpers/remoteMountPoint'
import './index'

const allowedChecks = vi.hoisted(() => ({ count: 0 }))

// Count how many times the dispatch wrapper layers consult the allow-list.
vi.mock('shared/remoteControl', async (importOriginal) => {
  const real = await importOriginal<typeof import('shared/remoteControl')>()
  return {
    ...real,
    isRemoteDispatchAllowed: (action: unknown) => {
      allowedChecks.count += 1
      return real.isRemoteDispatchAllowed(action)
    },
  }
})

// Stand-in for the lazy app body: three buttons an operator would use.
vi.mock('remote/RemoteApp', () => ({
  default: function FakeRemoteApp() {
    const dispatch = useDispatch()
    return (
      <div>
        <div>remote workspace</div>
        <button onClick={() => dispatch(setMaster(0.5))}>Master half</button>
        <button onClick={() => dispatch(setBlackout(true))}>Blackout on</button>
        <button onClick={() => dispatch(setActivePage('Mixer'))}>
          Open mixer tab
        </button>
      </div>
    )
  },
}))

let sockets: FakeSockets
const user = userEvent.setup()

beforeEach(() => {
  // Per test: the config's unstubGlobals removes stubbed globals after each one.
  sockets = installFakeWebSocket()
})

afterAll(() => {
  document.body.innerHTML = ''
})

const PIN_FIELD = () => screen.getByLabelText('PIN')

async function login(pin = '123456'): Promise<FakeWebSocket> {
  await user.clear(PIN_FIELD())
  await user.type(PIN_FIELD(), pin)
  await user.click(screen.getByRole('button', { name: 'Connect' }))
  const ws = sockets.last()
  ws.serverOpen()
  return ws
}

async function loginAndAuth(): Promise<FakeWebSocket> {
  const ws = await login()
  ws.serverSend({ type: 'auth_ok' })
  await screen.findByText('remote workspace')
  return ws
}

/** Back to the login screen for the next test. */
async function backToLogin(ws: FakeWebSocket) {
  ws.serverSend({ type: 'auth_fail', message: 'session reset' })
  await screen.findByLabelText('PIN')
}

function hostState(master: number) {
  const base = createReduxStore()
  base.dispatch(setMaster(master))
  return getCleanReduxState(base.getState())
}

// One import of src/remote/index.tsx and one scripted connection, so the
// tests depend on each other's order. `shuffle: false` keeps it under
// `--sequence.shuffle`.
describe('remote client', { shuffle: false }, () => {
  describe('remote client: login', () => {
    it('starts on the PIN screen, not the app', async () => {
      expect(
        await screen.findByRole('heading', { name: 'Enter show PIN' })
      ).toBeInTheDocument()
      expect(screen.queryByText('remote workspace')).not.toBeInTheDocument()
      expect(sockets.count()).toBe(0)
    })

    it('Connect needs at least 4 digits and PIN accepts digits only', async () => {
      const connect = screen.getByRole('button', { name: 'Connect' })
      expect(connect).toBeDisabled()
      await user.type(PIN_FIELD(), 'ab12')
      expect(PIN_FIELD()).toHaveValue('12')
      expect(connect).toBeDisabled()
      await user.type(PIN_FIELD(), '34')
      expect(PIN_FIELD()).toHaveValue('1234')
      expect(connect).toBeEnabled()
      await user.clear(PIN_FIELD())
    })

    it("connecting opens a socket to this page's host and sends the PIN", async () => {
      const ws = await login('654321')
      expect(ws.url).toBe('ws://localhost/')
      expect(ws.sentMessages()).toEqual([{ type: 'auth', pin: '654321' }])
      // Still on the login screen until the host accepts the PIN.
      expect(screen.queryByText('remote workspace')).not.toBeInTheDocument()
      await backToLogin(ws)
    })

    it('Enter in the PIN field connects too', async () => {
      const before = sockets.count()
      await user.clear(PIN_FIELD())
      await user.type(PIN_FIELD(), '1234{Enter}')
      expect(sockets.count()).toBe(before + 1)
      const ws = sockets.last()
      ws.serverOpen()
      await backToLogin(ws)
    })

    it("a wrong PIN shows the host's message and stays on the login screen", async () => {
      const ws = await login('000000')
      ws.serverSend({ type: 'auth_fail', message: 'Invalid PIN' })
      expect(await screen.findByText('Invalid PIN')).toBeInTheDocument()
      expect(screen.queryByText('remote workspace')).not.toBeInTheDocument()
    })

    it('the right PIN swaps the login for the app and clears the error', async () => {
      const ws = await login()
      expect(screen.queryByText('Invalid PIN')).not.toBeInTheDocument() // cleared on connect
      ws.serverSend({ type: 'auth_ok' })
      expect(await screen.findByText('remote workspace')).toBeInTheDocument()
      expect(screen.queryByLabelText('PIN')).not.toBeInTheDocument()
      await backToLogin(ws)
    })
  })

  describe('remote client: applying host state', () => {
    it('control_state replaces the local project state', async () => {
      const ws = await loginAndAuth()
      ws.serverSend({ type: 'control_state', state: hostState(0.33) })
      expect(store.getState().control.present.master).toBeCloseTo(0.33, 5)
      await backToLogin(ws)
    })

    it('applying control_state does not echo anything back to the host', async () => {
      const ws = await loginAndAuth()
      const sentBefore = ws.sent.length
      ws.serverSend({ type: 'control_state', state: hostState(0.6) })
      expect(ws.sent.length).toBe(sentBefore)
      await backToLogin(ws)
    })

    it('time_state feeds the realtime store', async () => {
      const ws = await loginAndAuth()
      const state = initRealtimeState()
      state.time = { ...state.time, bpm: 133 }
      ws.serverSend({ type: 'time_state', state })
      expect(realtimeStore.getState().time.bpm).toBe(133)
      await backToLogin(ws)
    })

    it('a dispatch from the host is applied locally and not sent back', async () => {
      const ws = await loginAndAuth()
      const sentBefore = ws.sent.length
      ws.serverSend({ type: 'dispatch', action: setBlackout(true) })
      expect(store.getState().gui.blackout).toBe(true)
      expect(ws.sent.length).toBe(sentBefore)
      ws.serverSend({ type: 'dispatch', action: setBlackout(false) })
      expect(store.getState().gui.blackout).toBe(false)
      await backToLogin(ws)
    })
  })

  describe("remote client: forwarding the operator's actions", () => {
    it('a shared action goes to the host and is NOT applied locally (host is authoritative)', async () => {
      const ws = await loginAndAuth()
      ws.serverSend({ type: 'control_state', state: hostState(1) })

      await user.click(screen.getByRole('button', { name: 'Master half' }))
      expect(ws.sentMessages().filter((m) => m.type === 'dispatch')).toEqual([
        {
          type: 'dispatch',
          action: { type: 'scenes/setMaster', payload: 0.5 },
        },
      ])
      expect(store.getState().control.present.master).toBe(1) // until the host echoes state

      ws.serverSend({ type: 'control_state', state: hostState(0.5) })
      expect(store.getState().control.present.master).toBeCloseTo(0.5, 5)
      await backToLogin(ws)
    })

    it('blackout from the remote is forwarded', async () => {
      const ws = await loginAndAuth()
      await user.click(screen.getByRole('button', { name: 'Blackout on' }))
      expect(
        ws
          .sentMessages()
          .some(
            (m) =>
              m.type === 'dispatch' &&
              (m.action as { type: string }).type === 'gui/setBlackout'
          )
      ).toBe(true)
      await backToLogin(ws)
    })

    it('a local-only action (switching tab) stays local', async () => {
      const ws = await loginAndAuth()
      await user.click(screen.getByRole('button', { name: 'Open mixer tab' }))
      expect(store.getState().gui.activePage).toBe('Mixer')
      expect(
        ws.sentMessages().filter((m) => m.type === 'dispatch')
      ).toHaveLength(0)
      await backToLogin(ws)
    })
  })

  describe('remote client: the dispatch wrapper', () => {
    // RemoteRoot re-wraps store.dispatch on every render, stacking one wrapper on
    // top of the previous one. A non-forwarded action then walks through every
    // layer, and the layers never go away.
    it.fails(
      'BUG-C7: does not stack a new dispatch wrapper on every RemoteRoot render',
      async () => {
        // Force several RemoteRoot renders (each auth result changes its state).
        for (let i = 0; i < 4; i++) {
          const ws = await loginAndAuth()
          await backToLogin(ws)
        }
        allowedChecks.count = 0
        store.dispatch({ type: 'probe/not-forwarded' })
        expect(allowedChecks.count).toBe(1)
      }
    )

    it('a non-forwarded action still reaches the reducers once', async () => {
      let seen = 0
      const unsubscribe = store.subscribe(() => {
        seen += 1
      })
      store.dispatch(setActivePage('Modulation'))
      unsubscribe()
      expect(seen).toBe(1)
    })
  })

  describe('remote client: losing the connection (BUG-C7)', () => {
    // These run in order on one connection (see the outer describe). Once the
    // socket drops the app stays on screen (that is the bug) and the PIN form is
    // unreachable, so later tests reuse the same dead session instead of trying
    // to log in again. A closed socket delivers nothing, as in a browser.
    const DISCONNECT_TEXT =
      /disconnected|connection lost|reconnecting|offline|lost connection/i
    let ws: FakeWebSocket

    it('while connected, the app is shown', async () => {
      ws = await loginAndAuth()
      expect(screen.getByText('remote workspace')).toBeInTheDocument()
    })

    it.fails(
      'BUG-C7: when the socket drops the operator is told they are disconnected',
      async () => {
        ws.serverClose()
        // Either bounce to the login screen or show a clear banner.
        await waitFor(
          () => {
            const login = screen.queryByLabelText('PIN')
            const banner = screen.queryByText(DISCONNECT_TEXT)
            expect(login ?? banner).not.toBeNull()
          },
          { timeout: 500 }
        )
      }
    )

    it.fails(
      'BUG-C7: an action taken while disconnected is not silently dropped',
      async () => {
        const before = store.getState().control.present.master
        const button = screen.queryByRole('button', { name: 'Master half' })
        if (button !== null) await user.click(button)
        const sentToHost = ws
          .sentMessages()
          .filter((m) => m.type === 'dispatch').length
        const appliedLocally =
          store.getState().control.present.master !== before
        const told = screen.queryByText(DISCONNECT_TEXT) !== null
        // Operator input must end up somewhere: sent, applied, or answered with feedback.
        expect(
          sentToHost > 0 || appliedLocally || told || button === null
        ).toBe(true)
      }
    )

    it.fails(
      'BUG-C7: after a drop the operator can reconnect without reloading the page',
      () => {
        const way =
          screen.queryByLabelText('PIN') ??
          screen.queryByRole('button', { name: /reconnect/i })
        expect(way).not.toBeNull()
      }
    )
  })
})
