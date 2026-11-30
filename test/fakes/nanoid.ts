/**
 * Deterministic `nanoid` (v3 API) for tests.
 *
 * Ids are a fixed prefix plus a zero-padded counter, padded/truncated to the
 * requested size (default 21, like the real thing): `t00000000000000000001`,
 * `t00000000000000000002`, ...
 *
 * The counter is never reset automatically. It starts at 1 when the test file
 * loads (Vitest isolates modules per file) and keeps counting through
 * import-time code, `beforeAll`, and every test, so an id is unique for the
 * whole file. (Resetting per test re-issued ids that import-time or
 * `beforeAll` state already held.) Ids are deterministic for a given file
 * and test filter, but a test's ids depend on what ran before it: do not
 * hardcode literal ids in assertions; capture the ids the code returns.
 * `nanoidFake.reset()` still exists for a test that builds all of its state
 * itself, but calling it can re-issue ids that live module state still holds.
 *
 * It is wired as a resolve alias for every project, so `vi.importActual` also
 * returns this fake. A test that truly needs random ids can import the real
 * package by path: `await import('../../node_modules/nanoid/index.js')`.
 */
export const urlAlphabet =
  'useandom-26T198340PX75pxJACKVERYMINDBUSHWOLF_GQZbfghjklqvwyzrict'

let counter = 0

function nextId(size: number, prefix = 't'): string {
  counter += 1
  const digits = String(counter)
  const body = digits.padStart(Math.max(size - prefix.length, digits.length), '0')
  const id = prefix + body
  return id.length > size ? id.slice(id.length - size) : id
}

export function nanoid(size = 21): string {
  return nextId(size)
}

export function customAlphabet(alphabet: string, defaultSize = 21) {
  return (size = defaultSize): string => {
    // Deterministic, alphabet-respecting: encode the counter in the alphabet.
    counter += 1
    let n = counter
    let out = ''
    while (n > 0) {
      out = alphabet[n % alphabet.length] + out
      n = Math.floor(n / alphabet.length)
    }
    return out.padStart(size, alphabet[0]).slice(-size)
  }
}

export function customRandom(
  alphabet: string,
  size: number,
  _random: (bytes: number) => Uint8Array
) {
  return customAlphabet(alphabet, size)
}

export function random(bytes: number): Uint8Array {
  return new Uint8Array(bytes)
}

export const nanoidFake = {
  /** Restart at 1. Never called by the harness; see the note at the top. */
  reset() {
    counter = 0
  },
  get count() {
    return counter
  },
}

export default { nanoid, customAlphabet, customRandom, urlAlphabet, random }
