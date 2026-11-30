import { describe, expect, it } from 'vitest'
import {
  IMMEDIATE_DMX_PUBLISH_ACTION_TYPES,
  LOCAL_ONLY_ACTION_TYPES,
  SHARED_GUI_ACTION_TYPES,
  SHARED_MIXER_ACTION_TYPES,
  controlPublishAffectsLiveDmx,
  shouldForwardActionToPrimary,
} from './actionRouting'
import {
  ALLOWED_USER_COMMANDS,
  LOCAL_ONLY_ACTION_TYPES as REMOTE_LOCAL_ONLY,
  SHARED_GUI_ACTION_TYPES as REMOTE_SHARED_GUI,
  SHARED_MIXER_ACTION_TYPES as REMOTE_SHARED_MIXER,
  isRemoteDispatchAllowed,
} from '../../shared/remoteControl'
import * as controlSlice from './controlSlice'
import * as guiSlice from './guiSlice'
import * as mixerSlice from './mixerSlice'
import * as dmxSlice from './dmxSlice'

const DETACHED = { isPrimaryWindow: false, isApplyingRemoteDispatch: false }

function actionTypesOf(mod: Record<string, unknown>): string[] {
  return Object.values(mod)
    .filter(
      (v): v is { type: string } =>
        typeof v === 'function' && typeof (v as { type?: unknown }).type === 'string'
    )
    .map((creator) => creator.type)
}

const controlTypes = actionTypesOf(controlSlice)
const guiTypes = actionTypesOf(guiSlice)
const mixerTypes = actionTypesOf(mixerSlice)
const dmxTypes = actionTypesOf(dmxSlice)
const STORE_TYPES = ['reset-state', 'reset-remote-state', 'reset-universe', 'reset-control', 'apply-save']

/** Actions that change what the lights / atmospherics do right now. */
const LIVE_DMX_CONTROL_ACTIONS = [
  'setMaster',
  'setGroupIntensity',
  'setGroupIntensityMap',
  'resetGroupIntensities',
  'setActiveScene',
  'setActiveSceneIndex',
  'removeScene',
  'newScene',
  'setBaseParams',
  'setPerformanceControlValue',
  'firePerformancePad',
  'triggerOneShot',
  'setAtmosOn',
  'setAtmosArmed',
  'setAtmosEStop',
  'setAtmosPyro',
  'setAtmosLevelCap',
] as const

describe('slice action type discovery (sanity)', () => {
  it('finds the slice actions', () => {
    expect(controlTypes.length).toBeGreaterThan(100)
    expect(guiTypes).toContain('gui/setBlackout')
    expect(mixerTypes).toContain('mixer/setOverwrite')
    expect(dmxTypes.every((t) => t.startsWith('dmx/'))).toBe(true)
    expect(dmxTypes.length).toBeGreaterThan(20)
  })

  it('every control-slice action is prefixed "scenes/" - none start with "control/"', () => {
    expect(controlTypes.every((t) => t.startsWith('scenes/'))).toBe(true)
    expect(controlTypes.some((t) => t.startsWith('control/'))).toBe(false)
  })
})

describe('controlPublishAffectsLiveDmx (immediate vs debounced publish)', () => {
  it('null (no action yet) is debounced', () => {
    expect(controlPublishAffectsLiveDmx(null)).toBe(false)
  })

  it('blackout, fxtr-depth, atmos manual trigger and all mixer actions publish immediately', () => {
    for (const t of ['gui/setBlackout', 'gui/setFxtrDepthOn', 'gui/fireAtmosManualTrigger', ...mixerTypes]) {
      expect(controlPublishAffectsLiveDmx(t), t).toBe(true)
    }
  })

  it('mover and map calibration overrides publish immediately', () => {
    for (const t of [
      'gui/setMoverCalibrationOverride',
      'gui/clearMoverCalibrationOverride',
      'gui/setColorMapCalibrationOverride',
      'gui/clearColorMapCalibrationOverride',
    ]) {
      expect(controlPublishAffectsLiveDmx(t), t).toBe(true)
    }
  })

  it('unrelated gui / dmx edits are debounced', () => {
    for (const t of ['gui/setActivePage', 'dmx/setStageUnits', 'gui/setAboutOpen']) {
      expect(controlPublishAffectsLiveDmx(t), t).toBe(false)
    }
  })

  it('a "control/" prefix is treated as live (dead branch today: no action has that prefix)', () => {
    expect(controlPublishAffectsLiveDmx('control/anything')).toBe(true)
  })

  it.fails.each(LIVE_DMX_CONTROL_ACTIONS.map((name) => [name]))(
    'BUG-W4: scenes/%s publishes immediately (not after the 64 ms debounce)',
    (name) => {
      expect(controlPublishAffectsLiveDmx(`scenes/${name}`)).toBe(true)
    }
  )

  it.fails('BUG-W4: master, E-STOP and armed are all classified as immediate', () => {
    for (const creator of [
      controlSlice.setMaster(1),
      controlSlice.setAtmosEStop(true),
      controlSlice.setAtmosArmed(true),
      controlSlice.setActiveScene({ sceneType: 'light', val: 'x' }),
    ]) {
      expect(controlPublishAffectsLiveDmx(creator.type), creator.type).toBe(true)
    }
  })

  it('every name in the live list is a real control action (guards the W4 test list)', () => {
    for (const name of LIVE_DMX_CONTROL_ACTIONS) {
      expect(controlTypes).toContain(`scenes/${name}`)
    }
  })
})

describe('shouldForwardActionToPrimary (detached window -> primary)', () => {
  const fwd = (action: unknown, ctx = DETACHED) => shouldForwardActionToPrimary(action, ctx)

  it('never forwards from the primary window', () => {
    expect(fwd({ type: 'scenes/setMaster' }, { ...DETACHED, isPrimaryWindow: true })).toBe(false)
  })

  it('never forwards while applying a dispatch that came from the primary (no echo loop)', () => {
    expect(fwd({ type: 'scenes/setMaster' }, { ...DETACHED, isApplyingRemoteDispatch: true })).toBe(false)
  })

  it('rejects non-actions and empty/non-string types', () => {
    for (const a of [null, undefined, 0, 'scenes/setMaster', [], {}, { type: '' }, { type: 5 }]) {
      expect(fwd(a)).toBe(false)
    }
  })

  it('rejects redux internals', () => {
    expect(fwd({ type: '@@redux/INIT' })).toBe(false)
  })

  it('forwards every dmx/ and scenes/ action', () => {
    for (const t of [...dmxTypes, ...controlTypes]) expect(fwd({ type: t }), t).toBe(true)
  })

  it('forwards the shared gui and mixer actions', () => {
    for (const t of [...SHARED_GUI_ACTION_TYPES, ...SHARED_MIXER_ACTION_TYPES]) {
      expect(fwd({ type: t }), t).toBe(true)
    }
  })

  it('keeps local-only gui actions and store resets local', () => {
    for (const t of [...LOCAL_ONLY_ACTION_TYPES, ...STORE_TYPES]) expect(fwd({ type: t }), t).toBe(false)
  })

  it('does not forward any other gui action', () => {
    const sharedOrLocal = new Set([...SHARED_GUI_ACTION_TYPES, ...LOCAL_ONLY_ACTION_TYPES])
    for (const t of guiTypes.filter((x) => !sharedOrLocal.has(x))) {
      expect(fwd({ type: t }), t).toBe(false)
    }
  })

  it('immediate-publish set is exactly the shared gui + mixer actions plus the calibration overrides', () => {
    for (const t of [...SHARED_GUI_ACTION_TYPES, ...SHARED_MIXER_ACTION_TYPES]) {
      expect(IMMEDIATE_DMX_PUBLISH_ACTION_TYPES.has(t), t).toBe(true)
    }
    expect(IMMEDIATE_DMX_PUBLISH_ACTION_TYPES.size).toBe(
      SHARED_GUI_ACTION_TYPES.size + SHARED_MIXER_ACTION_TYPES.size + 4
    )
  })

  it('all allowlist entries name real actions (no typos)', () => {
    const all = new Set([...guiTypes, ...mixerTypes, ...STORE_TYPES])
    for (const t of [...SHARED_GUI_ACTION_TYPES, ...SHARED_MIXER_ACTION_TYPES]) {
      expect(all.has(t), t).toBe(true)
    }
    for (const t of LOCAL_ONLY_ACTION_TYPES) {
      expect(all.has(t), t).toBe(true)
    }
  })
})

describe('forward allowlist (renderer) vs remote allowlist (shared/remoteControl.ts)', () => {
  const sorted = (set: ReadonlySet<string>) => [...set].sort()

  it('shared gui and mixer lists are identical', () => {
    expect(sorted(REMOTE_SHARED_GUI)).toEqual(sorted(SHARED_GUI_ACTION_TYPES))
    expect(sorted(REMOTE_SHARED_MIXER)).toEqual(sorted(SHARED_MIXER_ACTION_TYPES))
  })

  it('the decision agrees for every real action (gui, mixer, scenes, store resets); dmx/ is the only intended difference', () => {
    const everything = [...guiTypes, ...mixerTypes, ...controlTypes, ...STORE_TYPES, 'gui/unknown', 'x/y']
    const disagreements = everything.filter(
      (t) => shouldForwardActionToPrimary({ type: t }, DETACHED) !== isRemoteDispatchAllowed({ type: t })
    )
    expect(disagreements).toEqual([])
    for (const t of dmxTypes.slice(0, 5)) {
      expect(shouldForwardActionToPrimary({ type: t }, DETACHED)).toBe(true)
      expect(isRemoteDispatchAllowed({ type: t })).toBe(false)
    }
  })

  it.fails('BUG-U5-09: the two local-only lists are identical (index.tsx copy lists gui/setMidiOut, the remote copy does not)', () => {
    expect(sorted(REMOTE_LOCAL_ONLY)).toEqual(sorted(LOCAL_ONLY_ACTION_TYPES))
  })

  it('the only drift between the local-only lists is gui/setMidiOut (behaviourally harmless: both default to deny)', () => {
    const onlyForward = [...LOCAL_ONLY_ACTION_TYPES].filter((t) => !REMOTE_LOCAL_ONLY.has(t))
    const onlyRemote = [...REMOTE_LOCAL_ONLY].filter((t) => !LOCAL_ONLY_ACTION_TYPES.has(t))
    expect(onlyForward).toEqual(['gui/setMidiOut'])
    expect(onlyRemote).toEqual([])
    expect(isRemoteDispatchAllowed({ type: 'gui/setMidiOut' })).toBe(false)
  })

  it('remote user-command allowlist is limited to tempo/transport commands', () => {
    expect([...ALLOWED_USER_COMMANDS].sort()).toEqual(
      ['EnableStartStopSync', 'IncrementTempo', 'SetBPM', 'SetIsPlaying', 'SetLinkEnabled', 'TapTempo'].sort()
    )
  })
})

describe('remote allowlist: what a remote client can currently do to live safety state (FINDING U5-F1)', () => {
  // These document today's behaviour: every scenes/* action is remotely allowed, which includes
  // atmospherics arming, Allow Pyro and clearing E-STOP, MIDI/OSC/DMX device configuration and
  // scene deletion. They are characterisation tests: if the allowlist is tightened these should be
  // flipped deliberately. See docs/testing/findings/U5.md.
  it('a PIN-authenticated remote can arm atmospherics, allow pyro and clear E-STOP', () => {
    expect(isRemoteDispatchAllowed({ type: 'scenes/setAtmosArmed', payload: true })).toBe(true)
    expect(isRemoteDispatchAllowed({ type: 'scenes/setAtmosOn', payload: true })).toBe(true)
    expect(isRemoteDispatchAllowed({ type: 'scenes/setAtmosPyro', payload: true })).toBe(true)
    expect(isRemoteDispatchAllowed({ type: 'scenes/setAtmosEStop', payload: false })).toBe(true)
  })

  it('a remote can also reconfigure device mappings, OSC/MIDI ports and delete scenes', () => {
    for (const t of ['scenes/setOscPort', 'scenes/setMidiConnectable', 'scenes/midiSetButtonAction', 'scenes/removeScene']) {
      expect(isRemoteDispatchAllowed({ type: t }), t).toBe(true)
    }
  })

  it('a remote can not dispatch dmx/ patch edits, local UI state or store resets', () => {
    for (const t of ['dmx/addFixture', 'gui/setActivePage', 'apply-save', 'reset-state', '@@redux/INIT']) {
      expect(isRemoteDispatchAllowed({ type: t }), t).toBe(false)
    }
  })
})
