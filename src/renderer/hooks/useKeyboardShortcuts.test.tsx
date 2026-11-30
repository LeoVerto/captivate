/**
 * Keyboard shortcuts drive blackout, scene switches and atmospherics triggers
 * from the keyboard. Two things must hold: a bound chord does exactly what it
 * is bound to, and keys typed into a text field never fire a show action.
 * docs/midi-mapping.md describes the chord format (`KeyboardEvent.code` plus
 * sorted modifiers).
 */
import { describe, expect, it, vi } from 'vitest'
import { act, screen } from '@testing-library/react'
import { renderWithProviders } from 'test/helpers/renderWithProviders'
import useKeyboardShortcuts from './useKeyboardShortcuts'
import {
  chordIdFromKeyboardEvent,
  formatChordId,
  isModifierOnlyChord,
} from '../input/keyboardChord'
import { createReduxStore, type ReduxStore } from '../redux/store'
import {
  keyboardListen,
  midiSetIsEditing,
  midiSetKeyboardLearnMode,
  newScene,
  setActiveScene,
  setKeyboardShortcut,
  setAtmosEStop,
} from '../redux/controlSlice'
import type { MidiAction } from '../redux/deviceState'

function Harness() {
  useKeyboardShortcuts()
  return (
    <div>
      <input aria-label="scene name" />
      <textarea aria-label="notes" />
      <select aria-label="group">
        <option>All</option>
      </select>
      <div aria-label="rich" role="textbox" />
    </div>
  )
}

function setup(bindings: Record<string, MidiAction> = {}) {
  const store = createReduxStore()
  for (const [chordId, action] of Object.entries(bindings)) {
    store.dispatch(setKeyboardShortcut({ chordId, action }))
  }
  return renderWithProviders(<Harness />, { store })
}

function press(
  init: KeyboardEventInit,
  target: Element | Window = document.body
): KeyboardEvent {
  const event = new KeyboardEvent('keydown', { bubbles: true, cancelable: true, ...init })
  act(() => {
    target.dispatchEvent(event)
  })
  return event
}

const device = (store: ReduxStore) => store.getState().control.present.device

describe('chordIdFromKeyboardEvent', () => {
  const chord = (init: KeyboardEventInit) =>
    chordIdFromKeyboardEvent(new KeyboardEvent('keydown', init))

  it('uses the physical key code, so layouts and shift do not change the id', () => {
    expect(chord({ code: 'KeyB', key: 'b' })).toBe('KeyB')
    expect(chord({ code: 'KeyB', key: 'B' })).toBe('KeyB')
    expect(chord({ code: 'Digit1', key: '!' })).toBe('Digit1')
    expect(chord({ code: 'F5' })).toBe('F5')
  })

  it('prefixes modifiers in a fixed, sorted order regardless of how they were pressed', () => {
    expect(chord({ code: 'KeyB', ctrlKey: true })).toBe('Ctrl+KeyB')
    expect(chord({ code: 'KeyB', shiftKey: true, ctrlKey: true })).toBe('Ctrl+Shift+KeyB')
    expect(chord({ code: 'KeyB', ctrlKey: true, shiftKey: true })).toBe('Ctrl+Shift+KeyB')
    expect(chord({ code: 'KeyB', metaKey: true, altKey: true })).toBe('Alt+Meta+KeyB')
    expect(
      chord({ code: 'KeyB', metaKey: true, altKey: true, shiftKey: true, ctrlKey: true })
    ).toBe('Alt+Ctrl+Meta+Shift+KeyB')
  })

  it('a modifier pressed on its own has no key part', () => {
    expect(chord({ code: 'ControlLeft', ctrlKey: true })).toBe('Ctrl')
    expect(chord({ code: 'ShiftRight', shiftKey: true })).toBe('Shift')
    expect(chord({ code: 'AltLeft', altKey: true })).toBe('Alt')
    expect(chord({ code: 'MetaLeft', metaKey: true })).toBe('Meta')
  })

  it('isModifierOnlyChord is true only for the modifier keys themselves', () => {
    const only = (code: string) => isModifierOnlyChord(new KeyboardEvent('keydown', { code }))
    for (const code of ['ControlLeft', 'ControlRight', 'ShiftLeft', 'ShiftRight', 'AltLeft', 'AltRight', 'MetaLeft', 'MetaRight']) {
      expect(only(code)).toBe(true)
    }
    for (const code of ['KeyB', 'Space', 'Escape', 'Enter', '']) {
      expect(only(code)).toBe(false)
    }
  })

  it('formatChordId spaces out the plus signs for display', () => {
    expect(formatChordId('Ctrl+Shift+KeyB')).toBe('Ctrl + Shift + KeyB')
    expect(formatChordId('KeyB')).toBe('KeyB')
  })
})

describe('useKeyboardShortcuts: firing bound shortcuts', () => {
  it('a bound chord toggles blackout on and off', () => {
    const { store } = setup({ KeyB: { type: 'toggleBlackout' } })
    press({ code: 'KeyB', key: 'b' })
    expect(store.getState().gui.blackout).toBe(true)
    press({ code: 'KeyB', key: 'b' })
    expect(store.getState().gui.blackout).toBe(false)
  })

  it('modifiers are part of the chord: Ctrl+KeyB is not KeyB', () => {
    const { store } = setup({ 'Ctrl+KeyB': { type: 'toggleBlackout' } })
    press({ code: 'KeyB' })
    expect(store.getState().gui.blackout).toBe(false)
    press({ code: 'KeyB', ctrlKey: true })
    expect(store.getState().gui.blackout).toBe(true)
    press({ code: 'KeyB', ctrlKey: true, shiftKey: true })
    expect(store.getState().gui.blackout).toBe(true) // unchanged, not toggled by Ctrl+Shift+B
  })

  it('claims a bound key (preventDefault) and leaves other keys alone', () => {
    setup({ KeyB: { type: 'toggleBlackout' } })
    expect(press({ code: 'KeyB' }).defaultPrevented).toBe(true)
    expect(press({ code: 'KeyQ' }).defaultPrevented).toBe(false)
  })

  it('an unbound key changes nothing', () => {
    const { store } = setup({ KeyB: { type: 'toggleBlackout' } })
    const before = store.getState()
    press({ code: 'KeyQ' })
    press({ code: 'Space' })
    expect(store.getState().gui.blackout).toBe(before.gui.blackout)
    expect(store.getState().control.present.master).toBe(before.control.present.master)
  })

  it('triggerAtmosFixture bumps the manual-trigger nonce', () => {
    const { store } = setup({
      KeyG: { type: 'triggerAtmosFixture', fixtureId: 'fog-1' },
    })
    press({ code: 'KeyG' })
    press({ code: 'KeyG' })
    expect(store.getState().gui.atmosManualTriggerNonceByFixtureId['fog-1']).toBe(2)
  })

  it('a trigger shortcut neither arms atmospherics nor clears E-STOP', () => {
    const { store } = setup({
      KeyG: { type: 'triggerAtmosFixture', fixtureId: 'fog-1' },
    })
    act(() => {
      store.dispatch(setAtmosEStop(true))
    })
    press({ code: 'KeyG' })
    const atmos = device(store).connectionSettings.atmos
    expect(atmos.emergencyStop).toBe(true)
    expect(atmos.armed).toBe(false)
  })

  it('scene shortcuts switch on the next beat, not immediately', () => {
    vi.useFakeTimers()
    const { store } = setup({
      Digit2: { type: 'setActiveSceneIndex', sceneType: 'light', index: 1 },
    })
    act(() => {
      store.dispatch(newScene('light'))
      const first = store.getState().control.present.light.ids[0]
      store.dispatch(setActiveScene({ sceneType: 'light', val: first }))
    })
    const [first, second] = store.getState().control.present.light.ids

    press({ code: 'Digit2' })
    expect(store.getState().control.present.light.active).toBe(first)
    act(() => {
      vi.advanceTimersByTime(1000)
    })
    expect(store.getState().control.present.light.active).toBe(second)
  })

  it('a scene shortcut past the end of the list leaves a valid active scene', () => {
    vi.useFakeTimers()
    vi.spyOn(console, 'error').mockImplementation(() => undefined)
    const { store } = setup({
      Digit9: { type: 'setActiveSceneIndex', sceneType: 'light', index: 8 },
    })
    press({ code: 'Digit9' })
    act(() => {
      vi.advanceTimersByTime(1000)
    })
    const light = store.getState().control.present.light
    expect(light.byId[light.active]).toBeDefined()
  })

  it('continuous destinations (setMaster) cannot be fired from a key', () => {
    const { store } = setup({ KeyM: { type: 'setMaster' } })
    store.dispatch({ type: 'scenes/setMaster', payload: 0.4 })
    press({ code: 'KeyM' })
    expect(store.getState().control.present.master).toBe(0.4)
  })

  it('shortcuts stop when the component unmounts', () => {
    const { store, unmount } = setup({ KeyB: { type: 'toggleBlackout' } })
    unmount()
    press({ code: 'KeyB' })
    expect(store.getState().gui.blackout).toBe(false)
  })
})

describe('useKeyboardShortcuts: typing in a field must not fire show actions', () => {
  it.each([
    ['text input', () => screen.getByLabelText('scene name')],
    ['textarea', () => screen.getByLabelText('notes')],
    ['select', () => screen.getByLabelText('group')],
  ])('ignores a bound key typed into a %s', (_name, getTarget) => {
    const { store } = setup({ KeyB: { type: 'toggleBlackout' } })
    const target = getTarget()
    target.focus()
    const event = press({ code: 'KeyB', key: 'b' }, target)
    expect(store.getState().gui.blackout).toBe(false)
    // The keystroke must still reach the field.
    expect(event.defaultPrevented).toBe(false)
  })

  it('ignores a bound key typed into a contenteditable element', () => {
    const { store } = setup({ KeyB: { type: 'toggleBlackout' } })
    const rich = screen.getByLabelText('rich')
    // jsdom does not implement isContentEditable.
    Object.defineProperty(rich, 'isContentEditable', { value: true })
    press({ code: 'KeyB' }, rich)
    expect(store.getState().gui.blackout).toBe(false)
  })

  it('resumes working once focus leaves the field', () => {
    const { store } = setup({ KeyB: { type: 'toggleBlackout' } })
    const input = screen.getByLabelText('scene name')
    input.focus()
    press({ code: 'KeyB' }, input)
    expect(store.getState().gui.blackout).toBe(false)
    input.blur()
    press({ code: 'KeyB' })
    expect(store.getState().gui.blackout).toBe(true)
  })

  // A key held a little too long makes the OS send repeated keydowns
  // (event.repeat === true). The hook toggles on every one, so a held blackout
  // key makes the whole stage strobe. See docs/testing/findings/U6.md.
  it.fails('BUG-U6-04: a held key (auto-repeat) does not re-toggle blackout', () => {
    const { store } = setup({ KeyB: { type: 'toggleBlackout' } })
    press({ code: 'KeyB' })
    press({ code: 'KeyB', repeat: true })
    expect(store.getState().gui.blackout).toBe(true)
  })
})

describe('useKeyboardShortcuts: learn mode', () => {
  it('while listening, the next chord is bound to the action and not fired', () => {
    const { store } = setup()
    act(() => {
      store.dispatch(keyboardListen({ type: 'toggleBlackout' }))
    })
    press({ code: 'KeyK', ctrlKey: true })
    expect(device(store).keyboardShortcuts['Ctrl+KeyK']?.action).toEqual({
      type: 'toggleBlackout',
    })
    expect(device(store).keyboardListening).toBeUndefined()
    expect(store.getState().gui.blackout).toBe(false)
  })

  it('a lone modifier press does not bind', () => {
    const { store } = setup()
    act(() => {
      store.dispatch(keyboardListen({ type: 'toggleBlackout' }))
    })
    press({ code: 'ShiftLeft', shiftKey: true })
    expect(device(store).keyboardListening).toBeDefined()
    expect(device(store).keyboardShortcuts).toEqual({})
  })

  it('typing in a field while listening does not bind', () => {
    const { store } = setup()
    act(() => {
      store.dispatch(keyboardListen({ type: 'toggleBlackout' }))
    })
    press({ code: 'KeyZ' }, screen.getByLabelText('scene name'))
    expect(device(store).keyboardShortcuts).toEqual({})
  })

  it('Escape leaves learn / edit modes instead of firing anything', () => {
    const { store } = setup({ Escape: { type: 'toggleBlackout' } })
    act(() => {
      store.dispatch(midiSetKeyboardLearnMode(true))
    })
    expect(device(store).keyboardLearnMode).toBe(true)
    press({ code: 'Escape', key: 'Escape' })
    expect(device(store).keyboardLearnMode).toBe(false)
    expect(store.getState().gui.blackout).toBe(false)

    act(() => {
      store.dispatch(midiSetIsEditing(true))
    })
    press({ code: 'Escape', key: 'Escape' })
    expect(device(store).isEditing).toBe(false)
  })

  it('rebinding an action moves it to the new chord (one chord per action)', () => {
    const { store } = setup({ KeyB: { type: 'toggleBlackout' } })
    act(() => {
      store.dispatch(keyboardListen({ type: 'toggleBlackout' }))
    })
    press({ code: 'KeyV' })
    press({ code: 'KeyB' })
    expect(store.getState().gui.blackout).toBe(false)
    press({ code: 'KeyV' })
    expect(store.getState().gui.blackout).toBe(true)
  })
})
