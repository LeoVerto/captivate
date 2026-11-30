/**
 * I3: what an authenticated remote may dispatch, and what the server does with
 * arbitrary payloads. The spy bridge records exactly what would reach the main
 * dispatch path (ipcHandler forwards `broadcastDispatch` to every renderer,
 * which applies it to the UI store, and `broadcastUserCommand` to the engine).
 */
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest'
import type { PayloadAction } from '@reduxjs/toolkit'
import * as controlSliceModule from 'renderer/redux/controlSlice'
import * as guiSliceModule from 'renderer/redux/guiSlice'
import * as mixerSliceModule from 'renderer/redux/mixerSlice'
import * as dmxSliceModule from 'renderer/redux/dmxSlice'
import { createReduxStore } from 'renderer/redux/store'
import { isRemoteDispatchAllowed, isRemoteUserCommandAllowed } from 'shared/remoteControl'
import {
  makeStaticLayout,
  startRemoteServer,
  type RemoteServerHarness,
  type StaticLayout,
} from 'test/helpers/remoteControlHarness'

let layout: StaticLayout
let h: RemoteServerHarness

beforeAll(() => {
  layout = makeStaticLayout()
})
afterAll(() => layout.cleanup())
afterEach(async () => {
  await h?.dispose()
})

/** Action types of the RTK action creators a slice module exports. */
function sliceTypes(mod: Record<string, unknown>, prefix: string): string[] {
  const types = new Set<string>()
  for (const v of Object.values(mod)) {
    const t = (v as { type?: unknown } | null)?.type
    if (typeof v === 'function' && typeof t === 'string' && t.startsWith(prefix)) types.add(t)
  }
  return [...types]
}

const SCENES_TYPES = sliceTypes(controlSliceModule, 'scenes/')
const ALL_SLICE_ACTION_TYPES = [
  ...SCENES_TYPES,
  ...sliceTypes(guiSliceModule, 'gui/'),
  ...sliceTypes(mixerSliceModule, 'mixer/'),
  ...sliceTypes(dmxSliceModule, 'dmx/'),
]

/**
 * Safety- or show-critical actions that a remote can perform today. This list
 * is a characterisation of current behaviour, not an endorsement: see
 * docs/testing/findings/I3.md (BUG-I3-07).
 */
const SAFETY_RELEVANT_REMOTE_ACTIONS = {
  atmospherics: [
    'scenes/setAtmosOn',
    'scenes/setAtmosArmed',
    'scenes/setAtmosEStop',
    'scenes/setAtmosPyro',
    'scenes/setAtmosLevelCap',
    'scenes/ensureAtmosFxtrConfig',
    'scenes/removeAtmosFxtr',
    'scenes/selectAtmosFxtr',
    'scenes/patchAtmosFxtr',
    'scenes/setAtmosFxtrGroup',
    'scenes/patchAtmosTrigCh',
    'scenes/patchAtmosLevelCh',
    'gui/fireAtmosManualTrigger',
  ],
  outputLevel: [
    'gui/setBlackout',
    'scenes/setMaster',
    'scenes/setGroupIntensity',
    'scenes/setGroupIntensityMap',
    'scenes/resetGroupIntensities',
    'mixer/setOverwrite',
    'mixer/clearOverwrites',
  ],
  outputRouting: [
    'scenes/setDmxConnectable',
    'scenes/setArtNetConnectable',
    'scenes/setArtNetUniverseRoute',
    'scenes/setUniverseCount',
    'scenes/setDmxDeviceUniverse',
    'scenes/setDmxUsbWidgetProtocol',
    'scenes/setOpenDmxRefreshRateHz',
    'scenes/setMidiConnectable',
    'scenes/setMidiOutConnectable',
    'scenes/setMidiClockOutEnabled',
    'scenes/setOscEnabled',
    'scenes/setOscPort',
    'scenes/setOscSendEnabled',
    'scenes/setOscSendHost',
    'scenes/setOscSendPort',
    'scenes/setPerformanceOscOut',
  ],
  controlMapping: [
    'scenes/midiSetButtonAction',
    'scenes/midiSetSliderAction',
    'scenes/removeMidiAction',
    'scenes/clearButtonMapping',
    'scenes/setKeyboardShortcut',
    'scenes/removeKeyboardChord',
    'scenes/setMidiOutAction',
    'scenes/removeMidiOutAction',
  ],
  showContent: [
    'scenes/resetLightScenes',
    'scenes/resetVisualScenes',
    'scenes/removeScene',
  ],
} as const

const SAFETY_LIST = Object.values(SAFETY_RELEVANT_REMOTE_ACTIONS).flat()

/** Send then wait for the pong, so the server has handled everything before it. */
async function sendAll(h: RemoteServerHarness, messages: unknown[]) {
  const c = await h.connectAuthed()
  for (const m of messages) c.send(m)
  await c.barrier()
  return c
}

describe('authorization after auth', () => {
  it('forwards an allowed dispatch to the main dispatch path unchanged', async () => {
    h = await startRemoteServer({ layout })
    const action = { type: 'scenes/setMaster', payload: 0.5 }
    await sendAll(h, [{ type: 'dispatch', action }])
    expect(h.bridge.broadcastDispatch).toHaveBeenCalledTimes(1)
    expect(h.bridge.broadcastDispatch).toHaveBeenCalledWith(action)
  })

  it('forwards allowed user commands and drops the rest', async () => {
    h = await startRemoteServer({ layout })
    const allowed = [
      { type: 'SetBPM', bpm: 128 },
      { type: 'TapTempo' },
      { type: 'SetIsPlaying', isPlaying: false },
      { type: 'SetLinkEnabled', isEnabled: true },
      { type: 'IncrementTempo', amount: 1 },
      { type: 'EnableStartStopSync', isEnabled: true },
    ]
    const denied = [
      { type: 'save' },
      { type: 'load' },
      { type: 'new-project' },
      { type: 'undo' },
      { type: 'open-page-window', page: 'Universe' },
      { type: '' },
      {},
      null,
      'SetBPM',
    ]
    await sendAll(h, [...allowed, ...denied].map((command) => ({ type: 'user_command', command })))
    expect(h.bridge.broadcastUserCommand.mock.calls.map(([c]) => c)).toEqual(allowed)
  })

  it('drops disallowed and malformed dispatches without closing the socket', async () => {
    h = await startRemoteServer({ layout })
    const denied: unknown[] = [
      { type: 'dmx/addFixture', payload: {} },
      { type: 'dmx/setState', payload: {} },
      { type: 'apply-save', payload: {} },
      { type: 'reset-state', payload: {} },
      { type: 'reset-control', payload: {} },
      { type: 'reset-universe', payload: {} },
      { type: '@@INIT' },
      { type: 'gui/setActivePage', payload: 'Universe' },
      { type: 'gui/showAppDialog', payload: {} },
      { type: 'gui/clearAtmosManualTriggers' },
      { type: 'mixerX/setOverwrite' },
      { type: 'unknown/action' },
      { type: '' },
      { type: 42 },
      { payload: 1 },
      'scenes/setMaster',
      null,
      [],
    ]
    const c = await sendAll(
      h,
      denied.map((action) => ({ type: 'dispatch', action }))
    )
    expect(h.bridge.broadcastDispatch).not.toHaveBeenCalled()
    expect(c.closed).toBe(false)
  })

  it('ignores unknown client message types', async () => {
    h = await startRemoteServer({ layout })
    const c = await sendAll(h, [{ type: 'eval', code: '1' }, { type: 'status' }, { nope: true }])
    expect(c.closed).toBe(false)
    expect(h.bridge.broadcastDispatch).not.toHaveBeenCalled()
    expect(h.bridge.broadcastUserCommand).not.toHaveBeenCalled()
  })

  it('characterisation: every safety-relevant action listed is remotely dispatchable today', async () => {
    // All names exist in the slices (guards the list against renames).
    for (const t of SAFETY_LIST) expect(ALL_SLICE_ACTION_TYPES).toContain(t)
    expect(SAFETY_LIST.filter((t) => !isRemoteDispatchAllowed({ type: t }))).toEqual([])

    // ... and the real server forwards each one.
    h = await startRemoteServer({ layout })
    await sendAll(
      h,
      SAFETY_LIST.map((type) => ({ type: 'dispatch', action: { type, payload: true } }))
    )
    expect(h.bridge.broadcastDispatch.mock.calls.map(([a]) => a.type)).toEqual(SAFETY_LIST)
  })

  it('characterisation: the remote allowlist is "every scenes/* action" plus 3 gui and 6 mixer actions', () => {
    const allowed = ALL_SLICE_ACTION_TYPES.filter((t) => isRemoteDispatchAllowed({ type: t }))
    const scenes = SCENES_TYPES
    expect(scenes.length).toBeGreaterThan(100)
    expect(allowed.filter((t) => t.startsWith('scenes/')).sort()).toEqual([...scenes].sort())
    expect(allowed.filter((t) => t.startsWith('gui/')).sort()).toEqual([
      'gui/fireAtmosManualTrigger',
      'gui/setBlackout',
      'gui/setFxtrDepthOn',
    ])
    expect(allowed.filter((t) => t.startsWith('mixer/'))).toHaveLength(6)
    expect(allowed.filter((t) => t.startsWith('dmx/'))).toEqual([])
    // Any future scenes/* action is allowed by prefix, even ones that do not exist yet.
    expect(isRemoteDispatchAllowed({ type: 'scenes/anythingAddedLater' })).toBe(true)
    expect(isRemoteUserCommandAllowed({ type: 'SetBPM', bpm: 1 } as never)).toBe(true)
  })
})

describe('arbitrary payloads', () => {
  it('characterisation: payloads are forwarded without validation (type confusion, huge strings)', async () => {
    h = await startRemoteServer({ layout })
    const huge = 'x'.repeat(8 * 1024 * 1024)
    const actions: PayloadAction<unknown>[] = [
      { type: 'scenes/setMaster', payload: 'not-a-number' },
      { type: 'scenes/setMaster', payload: { nested: [1, 2, 3] } },
      { type: 'scenes/setActiveSceneName', payload: { sceneType: 'light', val: huge } },
    ]
    await sendAll(h, actions.map((action) => ({ type: 'dispatch', action })))
    const forwarded = h.bridge.broadcastDispatch.mock.calls.map(([a]) => a)
    expect(forwarded).toHaveLength(3)
    expect(forwarded[0]).toEqual(actions[0])
    expect(forwarded[1]).toEqual(actions[1])
    expect((forwarded[2]!.payload as { val: string }).val).toHaveLength(huge.length)
  })

  it('characterisation: a deeply nested payload (depth 2000) is forwarded as is', async () => {
    h = await startRemoteServer({ layout })
    let nested: unknown = 0
    for (let i = 0; i < 2000; i++) nested = { n: nested }
    await sendAll(h, [{ type: 'dispatch', action: { type: 'scenes/setMaster', payload: nested } }])
    expect(h.bridge.broadcastDispatch).toHaveBeenCalledTimes(1)
  })

  it('an extremely deep payload (depth 200k) does not crash the server', async () => {
    h = await startRemoteServer({ layout })
    const depth = 200_000
    const text = `{"type":"dispatch","action":{"type":"scenes/setMaster","payload":${'['.repeat(depth)}${']'.repeat(depth)}}}`
    const c = await h.connectAuthed()
    c.send(text)
    // Either forwarded or the socket is closed as invalid; the server survives.
    await Promise.race([c.waitClosed(5000), c.barrier()])
    const fresh = await h.connectAuthed()
    await fresh.barrier()
  })

  it('a bridge that throws closes only that socket; the server keeps serving', async () => {
    h = await startRemoteServer({ layout })
    h.bridge.broadcastDispatch.mockImplementationOnce(() => {
      throw new RangeError('Maximum call stack size exceeded')
    })
    const other = await h.connectAuthed()
    const c = await h.connectAuthed()
    c.send({ type: 'dispatch', action: { type: 'scenes/setMaster', payload: 1 } })
    await c.waitClosed()
    expect(c.closeCode).toBe(1003)
    await other.barrier()
    expect(other.closed).toBe(false)
  })

  it.fails('BUG-I3-05: a message far larger than any legitimate remote message (2 MiB) is refused', async () => {
    h = await startRemoteServer({ layout })
    const c = await h.connectAuthed()
    c.send({
      type: 'dispatch',
      action: { type: 'scenes/setActiveSceneName', payload: { sceneType: 'light', val: 'y'.repeat(2 * 1024 * 1024) } },
    })
    await Promise.race([c.waitClosed(3000), c.barrier()])
    expect(h.bridge.broadcastDispatch).not.toHaveBeenCalled()
  })

  describe('what the forwarded action does to the real UI store (renderer side)', () => {
    it('characterisation: a type-confused setMaster is stored as is', () => {
      const store = createReduxStore()
      store.dispatch({ type: 'scenes/setMaster', payload: 'not-a-number' })
      expect(store.getState().control.present.master).toBe('not-a-number')
    })

    it('characterisation: a malformed setGroupIntensity payload throws inside the reducer', () => {
      const store = createReduxStore()
      expect(() => store.dispatch({ type: 'scenes/setGroupIntensity', payload: {} })).toThrow(TypeError)
    })

    it.fails('BUG-I3-06: one small mixer/setOverwrite with a huge index does not blow up the serialized state', () => {
      const store = createReduxStore()
      // A ~70-byte remote message.
      store.dispatch({ type: 'mixer/setOverwrite', payload: { index: 1_000_000, value: 1, universe: 0 } })
      // control_state broadcasts and project saves serialise this state.
      expect(JSON.stringify(store.getState().mixer).length).toBeLessThan(64 * 1024)
    })
  })
})
