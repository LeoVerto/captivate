# Test suite status

What the suite covers and how big it is. Bugs are indexed in
[KNOWN-ISSUES.md](KNOWN-ISSUES.md). [README.md](README.md) and [E2E.md](E2E.md)
explain how the harness works, and [SAFETY-SPEC.md](SAFETY-SPEC.md) gives the
show-safety rules that the tests enforce.

## Areas

Bug IDs of the form `BUG-<area>-NN` and the files in [`findings/`](findings/)
use these area codes:

| Area | Scope |
| --- | --- |
| U1 | DMX output core: `dmxUtil`, `dmxFixtures`, `dmxEngine`, Art-Net, USB DMX, WLED buffers, group intensity |
| U2 | Persistence: autosave, save/load, project files, settings storage, round trips |
| U3 | Fixture import: OFL / QLC+ (real and synthetic corpus), `fixtureDb`, groups, smart groupings, wizard helpers, library remote |
| U4 | Time and modulation: oscillator, modulation, LFOs, randomizer/chase, one-shots, time state, audio, auto scene, tap tempo, mover math/kinematics |
| U5 | Live control and safety: control slice, undo safety, action routing/publish, atmospherics manager, MIDI/OSC parsing and handlers, control bus, performance, remote allowlist |
| U6 | Renderer components, error boundary, hooks, remote client |
| I1 | Headless engine: wire output, broadcast, clock, faults, lifecycle, churn |
| I2 | Devices and protocols against fakes: USB DMX, MIDI in/out, OSC, WLED, Pro DJ Link, Link/engine sync |
| I3 | Remote-control server: auth, authorisation, HTTP, robustness, manager, client |
| E0 | Playwright `_electron` harness: boot, demo load, Art-Net output, isolation, known bugs |
| E1 | Show-critical E2E: data safety, live resilience, the safety spec on the wire, soak |
| U7 | Main process, quit paths and persistence: menu Quit, preload allow-list, window creation and navigation, autosave and save ordering, session snapshots, fixture library on quit, file IPC, detached windows (Vitest and E2E) |
| U8 | Renderer UI state and render cost: One-Shots edit target, error containment, Mixer, Modulation page and scene-row re-renders, DMX undo of atmospherics fixtures |
| U9 | Engine output paths: WLED under blackout and faults, atmospherics in the realtime pipeline (blackout, stopped transport, merge), Open DMX refresh rate, DMX compute-loop work, movers in two splits |

## Vitest (unit, unit-dom, integration)

One full run (`npm test`): **164 files, 3311 tests: 2873 pass,
432 expected failures (`it.fails`), 6 todo, 0 failed** (about 3.5 min on one
Linux machine). The same counts come out with
`--sequence.shuffle` (seed 29).

**By layer** (Vitest project):

| Layer | Files | Tests | Pass | Expected fail | Todo |
| --- | --- | --- | --- | --- | --- |
| `unit` (node: `src/shared`, `src/main`, `src/math`) | 88 | 2248 | 2033 | 215 | 0 |
| `unit-dom` (jsdom: `src/renderer`, `src/remote`, `src/visualizer`) | 52 | 747 | 611 | 136 | 0 |
| `integration` (node: `test/integration`) | 24 | 316 | 229 | 81 | 6 |
| **Total** | **164** | **3311** | **2873** | **432** | **6** |

The 6 todos in `remoteControlClient.test.ts` are the test targets for P12
(remote session tokens, see KNOWN-ISSUES.md).

## E2E (Playwright `_electron`, built app, xvfb)

The suite has 10 spec files with **46 tests**: E0 has 10 tests in 5 specs,
E1 has 31 in 4, and U7 has 5 in `windows-and-quit.spec.ts`. Of these,
**33 are known-bug tests**. A known-bug test uses
`knownBug`, which expects it to fail with its bug's signature. One more test
is the soak, which is skipped unless `CAPTIVATE_SOAK_MINUTES` is set.

| Tier | Tests | Known-bug | Run by | Time (1 worker) |
| --- | --- | --- | --- | --- |
| `@pr` | 33 | 23 | `npm run test:e2e:pr`; CI `e2e-linux` on pull requests | about 4 min (3.6 min in the latest run) |
| `@nightly` | 13 (15 s autosave-tick variants, D4, S2 restart, crash continuity, operator latency, detached windows, soak) | 10 | `npm run test:e2e:nightly` (all tiers); CI pushes (all but the soak) and `e2e-nightly.yml` (adds a 30-min soak and a plain-mode run) | about 7-8 min for the full suite without the soak |

Known-bug tests per KNOWN-ISSUES row:

| Rows | Tests |
| --- | --- |
| S1, S2, W4, D2, U2-13, D4 | 2 each |
| D1 (missing, corrupt and stale slot, in both tick modes) | 6 |
| W5, U2-12, D5, C10 (as E1-01), E1-02, E1-03 | 1 each |
| E0-01..04 | 1 each (4) |
| U7-02, U7-04, U7-05, U7-10, U7-13 | 1 each (5) |

In plain mode (`npm run test:e2e:bugs-plain`) all 33 fail with their own
signature. A 5-minute soak passed: 13 398 frames, a maximum Art-Net gap of
47.3 ms and no stall over 100 ms. The renderer working set grew by
11.8 MB/min. That rate has not been calibrated yet (see the
hardware-in-the-loop checklist, item 28).

## Coverage

Coverage was not measured for this snapshot. The last measurement, taken
before the persistence, renderer, remote and engine-integration areas were
added, was 24 % of lines in total, with 94-100 % in the modules that decide
what goes on the wire (`dmxEngine.ts`, `dmxUtil.ts`, `groupIntensity.ts`,
`AtmosphericsOutputManager.ts`, the importers, `modulation.ts`). Run
`npm run test:coverage` for current numbers.

## Bug tally

[KNOWN-ISSUES.md](KNOWN-ISSUES.md#summary) has the current counts (188
canonical rows at the time of writing: 9 critical and 35 high). Each `it.fails`
test names its bug ID (`grep -rn "it.fails('BUG-" src test`), and so does each
E2E known-bug test (`grep -rn "knownBug('BUG-" test/e2e`).

## How to run everything

```bash
npm test                                    # all Vitest projects (unit, unit-dom, integration)
npx vitest run --maxWorkers=3               # same, gentler on a busy machine
npx vitest run --sequence.shuffle --sequence.seed=29   # order-independence check
npm run test:coverage                       # adds v8 coverage in coverage/
npx tsc -p tsconfig.test.json               # tests, fakes, helpers, test/e2e
npm run typecheck:all                       # app + node-link + tests
npm run build                               # prerequisite for E2E
npm run test:e2e:pr                         # E2E fast tier, under xvfb
npm run test:e2e:nightly                    # every E2E tier (soak only with CAPTIVATE_SOAK_MINUTES)
npm run test:e2e:bugs-plain                 # known-bug E2E tests as plain tests
CAPTIVATE_SOAK_MINUTES=5 xvfb-run -a npx playwright test soak
```

To run part of the suite: `npx vitest run --project unit|unit-dom|integration`,
`npx vitest run <file>`, `npx vitest run -t "BUG-S6"`.
Run only one Playwright suite at a time per machine: each run's global setup
kills every process under `.tmp-e2e/runs`.

## Notes

- **`Array.prototype.at` in tests.** `tsconfig.json` (lib es2021) also checks
  `src/**/*.test.ts`. ES2022 APIs in colocated tests therefore fail
  `npm run typecheck`, even though `typecheck:test` (es2022) passes. Avoid
  them in `src/` tests.
