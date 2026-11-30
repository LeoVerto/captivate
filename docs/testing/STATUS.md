# Test suite status

What the suite covers and how big it is. Bugs are indexed in
[KNOWN-ISSUES.md](KNOWN-ISSUES.md). [README.md](README.md) explains how the harness works, and [SAFETY-SPEC.md](SAFETY-SPEC.md) gives the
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

## Vitest (unit, unit-dom, integration)

One full run (`npm test`): **148 files, 3241 tests: 2847 pass,
388 expected failures (`it.fails`), 6 todo, 0 failed** (about 3 min on one
Linux machine). The same counts come out with
`--sequence.shuffle` with seeds 29 and 41.

**By layer** (Vitest project):

| Layer | Files | Tests | Pass | Expected fail | Todo |
| --- | --- | --- | --- | --- | --- |
| `unit` (node: `src/shared`, `src/main`, `src/math`) | 81 | 2224 | 2023 | 201 | 0 |
| `unit-dom` (jsdom: `src/renderer`, `src/remote`, `src/visualizer`) | 45 | 710 | 597 | 113 | 0 |
| `integration` (node: `test/integration`) | 22 | 307 | 227 | 74 | 6 |
| **Total** | **148** | **3241** | **2847** | **388** | **6** |

The 6 todos in `remoteControlClient.test.ts` are the test targets for P12
(remote session tokens, see KNOWN-ISSUES.md).

## Coverage

Coverage was not measured for this snapshot. The last measurement, taken
before the persistence, renderer, remote and engine-integration areas were
added, was 24 % of lines in total, with 94-100 % in the modules that decide
what goes on the wire (`dmxEngine.ts`, `dmxUtil.ts`, `groupIntensity.ts`,
`AtmosphericsOutputManager.ts`, the importers, `modulation.ts`). Run
`npm run test:coverage` for current numbers.

## Bug tally

[KNOWN-ISSUES.md](KNOWN-ISSUES.md#summary) has the current counts (154
canonical rows at the time of writing: 8 critical and 28 high). Each `it.fails`
test names its bug ID (`grep -rn "it.fails('BUG-" src test`).

## How to run everything

```bash
npm test                                    # all Vitest projects (unit, unit-dom, integration)
npx vitest run --maxWorkers=3               # same, gentler on a busy machine
npx vitest run --sequence.shuffle --sequence.seed=29   # order-independence check
npm run test:coverage                       # adds v8 coverage in coverage/
npx tsc -p tsconfig.test.json               # tests, fakes, helpers
npm run typecheck:all                       # app + node-link + tests
```

To run part of the suite: `npx vitest run --project unit|unit-dom|integration`,
`npx vitest run <file>`, `npx vitest run -t "BUG-S6"`.

## Notes

- **`Array.prototype.at` in tests.** `tsconfig.json` (lib es2021) also checks
  `src/**/*.test.ts`. ES2022 APIs in colocated tests therefore fail
  `npm run typecheck`, even though `typecheck:test` (es2022) passes. Avoid
  them in `src/` tests.
