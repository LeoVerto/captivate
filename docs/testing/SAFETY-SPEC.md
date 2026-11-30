# Show-safety specification

This document specifies the show-safety behaviour that the test suite enforces.
Tests encode the requirements below. Where the current code does not meet a
requirement, the test is committed as `it.fails('BUG-…')` and tracked in
[KNOWN-ISSUES.md](KNOWN-ISSUES.md), following the
[bug policy](README.md#bug-policy).

**Scope.** Behaviour that Captivate controls in software: loading and restoring
state, undo/redo, classification of hazardous fixtures, the response to
faults, and a normal quit. Behaviour after the process has died is covered by
hardware configuration (see [Outside software control](#outside-software-control)).

## Definitions

- **Live state**: the controls an operator uses to keep a show safe and on cue:
  **master**, **blackout**, **E-STOP** (atmospherics `emergencyStop`),
  atmospherics **armed**, **allowPyro**, and the **active scene(s)** (light and
  visual).
- **Arming interlocks**: atmospherics `armed` and `allowPyro`. Atmospherics
  output requires `enabled && armed && !emergencyStop`; pyro output also
  requires `allowPyro`.
- **Fail-dark channels**: channels that go to 0 on a failure and on quit, and
  are never held at their last value:
  - **atmospherics/pyro channels**: the trigger and level channels of fog, haze,
    CO2, confetti, flame and other pyro fixtures, whether driven by the
    atmospherics manager or by a scene;
  - **laser channels**, as classified in [SAFE-4](#laser-classification).
- **Light channels**: every other patched channel, including the non-laser
  channels of a hybrid fixture.
- **Failure**: any of
  - an exception or non-finite value while computing a frame (scene, split,
    modulator or fixture data);
  - an invalid input value (NaN, ±Infinity, wrong type) from the UI, MIDI, OSC,
    the remote or a file;
  - a renderer crash or reload, the error screen, or a failed load or restore;
  - an input source that disappears or stops updating (a MIDI/OSC device, the
    remote, audio).

---

## SAFE-1: Atmospherics always load disarmed

Opening a file or restoring an autosave must never start fog, haze, CO2,
confetti, flame or other pyro output.

**Required**

- On **app start** (autosave restore, default state or any other startup path),
  on **project load** (`.cap`, including a selective load that includes the
  device/atmospherics section), on **reset to defaults**, and on a **new
  project** or **template**: `armed === false` and `allowPyro === false`,
  whatever was persisted.
- The rest of the atmospherics configuration (fixture mapping, levels, limits,
  `enabled`) loads normally. Only the arming interlocks are reset.
- Re-arming takes an explicit operator action after the load.
- A load never lifts an engaged E-STOP.

**Test hooks.** `normAtmosSettings` (`src/shared/atmospherics.ts`), the
device-state normalisation in `src/renderer/redux/deviceState.ts`, the
`RESET_STATE` / `APPLY_SAVE` paths in `src/renderer/redux/store.ts`, autosave
restore in `src/renderer/autosave.ts`, and `AtmosphericsOutputManager`
(`src/main/engine/AtmosphericsOutputManager.ts`), which must output nothing for a
freshly loaded armed file.

Known deviation: **BUG-S2**.

## SAFE-2: Undo/redo never changes live state; history is capped

An operator who presses Ctrl+Z during a show to revert an edit must not change
what the audience sees.

**Required**

- Undo/redo (`CONTROL_UNDO` / `CONTROL_REDO`, `DMX_UNDO` / `DMX_REDO`, from any
  source: keyboard, menu, MIDI, OSC, remote) **never** changes live state:
  master, blackout, E-STOP, `armed`, `allowPyro`, the active light scene or the
  active visual scene.
- Undo/redo still reverts *edits*, such as scene content, params, patch and
  fixture types.
- Live-state changes are not recorded as undo steps. If an edit and a
  live-state change land in the same step, undo reverts the edit and leaves live
  state as it is.
- Undo history is capped (bounded `past` length) for both undo groups, so memory
  stays flat over a long show.

**Test hooks.** The `undoable(...)` wrappers in `src/renderer/redux/store.ts`
(filter/limit config) and `undoActionTypes`; the keyboard shortcuts in
`src/renderer/hooks/useKeyboardShortcuts.ts`; the MIDI/OSC/remote dispatch paths.

Known deviation: **BUG-S1**.

## SAFE-3: Pyro blocking uses an explicit fixture flag, not the name

A display name is free text that operators change; it cannot decide whether a
hazardous effect fires.

**Required**

- Pyro classification comes from an explicit property of the fixture type or
  category (for example a pyro/flame category on the fixture type or
  atmospherics model), and it is **fail-safe**: a fixture marked as pyro is
  blocked unless `allowPyro` is on.
- Renaming a fixture or fixture type never changes whether it is blocked.
- CO2 jets, confetti cannons, flame units and sparkular machines are blocked by
  their flag, whatever they are named.
- A fixture without the flag is not blocked just because its name contains
  "flame", "spark" or "pyro".

**Test hooks.** `src/shared/atmosphericsMapping.ts` (current name matching),
`src/shared/atmospherics.ts`, `AtmosphericsOutputManager`, and the
atmospheric-channel detection in `src/main/engine/dmxEngine.ts`
(`isAtmosCustomChannelName`). Use `buildDemoProject()`: its `demo-fog` fixture
is an `atmosphericFxtr` model with `fxtrTrigger`/`fxtrLevel` channels.

Known deviation: **BUG-S3**.

## SAFE-4: Failure and quit: lights hold, fail-dark channels go to 0

A fault must not black out the stage, and it must not leave fog, haze, CO2,
confetti, flame, other pyro or lasers running with nobody in control of them.

**Required: light channels hold**

- An **invalid master** (non-finite, or not a number) is ignored: the master
  keeps its **last valid value**, never going to full or to 0 because of the
  invalid value. Finite values outside 0..1 are clamped. A file with **no
  master** (or an invalid one) loads with master 1 (`fixState.ts`).
- A fault in one fixture, split or modulator holds **that fixture's last good
  values**. The held fixture is still scaled by the master, so pulling the
  master down dims it, and blackout and E-STOP still reach it. Every other
  fixture keeps updating.
- A renderer crash or reload, the error screen, or a failed load or restore does
  not replace the running show with defaults. Light output keeps the last good
  frame until the operator acts.
- An input source that drops out leaves the lights as they were. It does not
  reset faders or scenes.

**Required: fail-dark channels go to 0**

- Every fail-dark channel goes to **0** on the next frame after a failure in
  anything that feeds it, and is never held at its last value.
- A failure that feeds an atmospherics or pyro channel also **disarms**
  atmospherics (`armed = false`, `allowPyro = false`). Output resumes only after
  an explicit operator re-arm; clearing the fault alone does not restart it. A
  failure that feeds only light or laser channels does not disarm atmospherics.
- An atmospherics trigger whose source drops out or turns invalid reads as
  below threshold (no trigger).
- A renderer crash, reload or failed load never leaves atmospherics armed
  (SAFE-1).
- No failure or recovery path lifts an engaged E-STOP.

**Required: normal quit**

- On a normal quit, Captivate sends **one final frame** on every DMX output
  (Art-Net and USB DMX) in which every fail-dark channel is 0 and every other
  channel keeps its value. The frame reaches every DMX output before the app
  exits. WLED outputs carry no fail-dark channels.

### Laser classification

- A fixture type is a **laser fixture** (`FixtureType.isLaser`) when its OFL
  category is Laser, its QLC+ type is Laser, or any of its channels is a laser
  channel. Non-emitters such as video projectors are not laser fixtures.
- A channel is a **laser channel** (`isLaser` on the channel) when its name or
  capability text contains the word "laser". In a laser fixture with no such
  channel, every output channel is a laser channel.
- The name rule can only make output darker: it selects the closed/inert
  default, never an open one.
- Both flags are editable in the fixture editor.
- On a hybrid fixture only the laser channels fail dark; its other channels
  follow the light-channel rules.
- On import, laser channels default to **closed (0)**, never to an open range.

**Test hooks.** `effectiveMasterForFixture` (`src/shared/groupIntensity.ts`),
`setMaster` (`src/renderer/redux/controlSlice.ts`), the OSC/MIDI input paths
(`handleOsc.ts` `clamp()`), `fixState.ts` (load), the realtime tick and
`calculateDmx` in `src/main/engine/engine.ts` / `dmxEngine.ts`
(`test/integration/engineFaults.test.ts`), `AtmosphericsOutputManager`, the
importers (OFL, QLC+) and the fixture editor for `FixtureType.isLaser` and the
channel `isLaser` flag, the quit path in `src/main/main.ts`, and the E2E
renderer-crash and reload scenarios (`test/e2e/live-resilience.spec.ts`).

Known deviations: **BUG-S5** (invalid master goes full), **BUG-U5-12**
(NaN/Infinity from OSC goes full), **BUG-I1-04** (one fault freezes every
fixture, and the held frame keeps atmospherics channels on), **BUG-C1**,
**BUG-D4** (renderer crash sends defaults to main and output stops), **BUG-S6**
(scene-driven atmospherics channels ignore disarm and E-STOP), **BUG-S7** (no
final frame on quit).

---

## General output invariants

These follow from the existing design (`docs/atmospherics.md`) and hold at all
times, whether the transport is playing or stopped.

- Blackout darkens every light output while it is on:
  - every output byte of every DMX universe is 0, after all post-processing
    (`finalizeDmxUniverses`), atmospherics channels included;
  - every WLED output is sent black: the realtime pixel stream carries black
    pixels and PWM segments are set to colour 0.

  Outputs keep sending while blackout is on. A device that holds its last
  frame on signal loss (WLED holds a realtime frame for its timeout) must not
  be left on a lit frame.
- Unpatched DMX addresses are always 0.
- Every byte on the wire is an integer in 0..255. The buffer layer writes any
  non-finite value that reaches it as 0. That is a last-resort guard; for light
  channels, SAFE-4's hold-last-good-value rule applies before the buffer.
- Atmospherics output requires `enabled && armed && !emergencyStop`. Engaging
  E-STOP stops atmospherics output on the next frame.
- The atmospherics interlocks (`enabled`, `armed`, E-STOP, `allowPyro`) are
  evaluated on every output frame, also while the transport is stopped. A
  stopped transport freezes the light scene, not the safety logic: the
  atmospherics manager runs as when playing. Latches hold, manual triggers and
  manual levels work, E-STOP unlatches and is reflected in the published status
  at once, and nothing pressed while stopped is queued to fire on play.
- A stopped transport freezes the scene on its last playing frame. The
  synthetic strobe freezes with it: strobe-masked channels hold whichever half
  of the strobe cycle they were on when the transport stopped.

**Test hooks.** `finalizeDmxUniverses` and `calculateDmx`
(`src/main/engine/dmxEngine.ts`), the realtime tick and
`recomputeFrozenTransportDmx` in `src/main/engine/engine.ts`, the WLED tick in
`src/main/engine/wled/wled_manager.ts`, and `AtmosphericsOutputManager`.
Wire-level tests: `test/integration/engineAtmos.test.ts`,
`test/integration/devices/wledOutput.test.ts`,
`test/integration/engineWire.test.ts`.

Known deviations: **BUG-U9-01** (blackout does not reach WLED), **BUG-U9-02**
(atmospherics written after the blackout zeroing when the active scene id is
dangling), **BUG-U9-03** (the atmospherics manager is not evaluated while the
transport is stopped).

## Outside software control

If the main process dies or hangs, nothing sends another frame, and Art-Net
nodes and USB interfaces keep their last values, fail-dark channels included.
The mitigation is hardware configuration, covered by the hardware-in-the-loop
checklist: put atmospherics, pyro and lasers on a universe or interface set to
*blackout on signal loss*, keep lights on hold, and use each device's own
DMX-loss safety where it has one.
