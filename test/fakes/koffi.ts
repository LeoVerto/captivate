/**
 * Fake `koffi`: behaves like the native addon is ABSENT.
 *
 * Importing/requiring it throws, which is exactly what happens when the koffi
 * binary is missing or cannot be dlopen'd. `src/main/engine/koffiNative.ts`
 * (`tryGetKoffi`) catches this and returns null, so code that depends on koffi
 * (NDI, projectM bridge helpers, ...) takes its "unavailable" path.
 *
 * A test that needs a working koffi surface should mock the wrapper instead:
 * `vi.mock('main/engine/koffiNative', ...)` with a factory whose `tryGetKoffi`
 * returns the surface the test needs. (`vi.mock('koffi')` does not help:
 * production code loads koffi with a lazy CommonJS `require`, which
 * test/setup/nativeModules.ts routes to this throwing fake.)
 */
throw new Error(
  "Cannot find module 'koffi' (test fake: native koffi is absent under Vitest)"
)
