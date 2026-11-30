/**
 * Pure action-routing rules for the renderer, extracted unchanged from
 * `index.tsx` so they can be unit-tested:
 *
 * - which dispatched actions are forwarded from a detached page window to the
 *   primary window (and from there to main);
 * - which actions must publish the control state to the engine immediately
 *   instead of after the debounce.
 *
 * Keep behaviour identical to the former inline code. The remote-control
 * allowlist in `shared/remoteControl.ts` is a separate copy of the same lists.
 */

export const LOCAL_ONLY_ACTION_TYPES = new Set<string>([
  'gui/setActivePage',
  'gui/setConnectionsMenu',
  'gui/setMidi',
  'gui/setMidiOut',
  'gui/setDmx',
  'gui/setSaving',
  'gui/setLoading',
  'gui/setNewProjectDialog',
  'gui/toggleLedEnabled',
  'gui/toggleVideoEnabled',
  'gui/setMoverCalibrationOverride',
  'gui/clearMoverCalibrationOverride',
  'gui/setColorMapCalibrationOverride',
  'gui/clearColorMapCalibrationOverride',
  'gui/setGoboMapCalibrationOverride',
  'gui/clearGoboMapCalibrationOverride',
  'gui/setPrismMapCalibrationOverride',
  'gui/clearPrismMapCalibrationOverride',
  'gui/pushStatusMessage',
  'gui/clearStatusMessages',
  'gui/setStatusLogOpen',
  'gui/showAppDialog',
  'gui/hideAppDialog',
  'gui/setAboutOpen',
  'gui/clearAtmosManualTriggers',
  'gui/setLedSidebarEnabled',
  'reset-state',
  'reset-remote-state',
  'reset-universe',
  'reset-control',
  'apply-save',
])

export const SHARED_GUI_ACTION_TYPES = new Set<string>([
  'gui/setBlackout',
  'gui/setFxtrDepthOn',
  'gui/fireAtmosManualTrigger',
])

export const SHARED_MIXER_ACTION_TYPES = new Set<string>([
  'mixer/setPageIndex',
  'mixer/setChannelsPerPage',
  'mixer/setActiveMixerUniverse',
  'mixer/setOverwrite',
  'mixer/clearOverwrites',
  'mixer/setMixerShowAllChannels',
])

/** Publish to the engine on the next frame — no debounce — so live controls hit DMX immediately. */
export const IMMEDIATE_DMX_PUBLISH_ACTION_TYPES = new Set<string>([
  ...SHARED_GUI_ACTION_TYPES,
  ...SHARED_MIXER_ACTION_TYPES,
  'gui/setMoverCalibrationOverride',
  'gui/clearMoverCalibrationOverride',
  'gui/setColorMapCalibrationOverride',
  'gui/clearColorMapCalibrationOverride',
])

export function controlPublishAffectsLiveDmx(actionType: string | null): boolean {
  if (actionType === null) {
    return false
  }
  if (actionType.startsWith('control/')) {
    return true
  }
  return IMMEDIATE_DMX_PUBLISH_ACTION_TYPES.has(actionType)
}

export interface ForwardActionContext {
  isPrimaryWindow: boolean
  isApplyingRemoteDispatch: boolean
}

export function shouldForwardActionToPrimary(
  action: unknown,
  { isPrimaryWindow, isApplyingRemoteDispatch }: ForwardActionContext
) {
  if (isPrimaryWindow) return false
  if (isApplyingRemoteDispatch) return false
  if (!action || typeof action !== 'object') return false
  const type = (action as { type?: unknown }).type
  if (typeof type !== 'string' || type.length <= 0) return false
  if (type.startsWith('@@')) return false
  if (LOCAL_ONLY_ACTION_TYPES.has(type)) return false
  if (type.startsWith('dmx/')) return true
  if (type.startsWith('scenes/')) return true
  if (SHARED_GUI_ACTION_TYPES.has(type)) return true
  if (SHARED_MIXER_ACTION_TYPES.has(type)) return true
  return false
}
