import { describe, expect, it } from 'vitest'
import {
  DEFAULT_OSC_PORT,
  OSC_PORT_MAX,
  OSC_PORT_MIN,
  clampOscPort,
  decodeOscPacket,
  encodeOscMessage,
  oscInputID,
  oscMessageNormalizedValue,
  type OscArg,
  type OscMessage,
} from './osc'
import { mulberry32 } from 'test/helpers/determinism'

// ---------------------------------------------------------------------------
// Packet builders (independent of the encoder under test)
// ---------------------------------------------------------------------------

function pad4(buf: Buffer): Buffer {
  const len = Math.ceil((buf.length + 1) / 4) * 4 // always at least one NUL
  const out = Buffer.alloc(len)
  buf.copy(out)
  return out
}
const str = (s: string) => pad4(Buffer.from(s, 'utf8'))
const i32 = (n: number) => {
  const b = Buffer.alloc(4)
  b.writeInt32BE(n)
  return b
}
const f32 = (n: number) => {
  const b = Buffer.alloc(4)
  b.writeFloatBE(n)
  return b
}
const i64 = (n: bigint) => {
  const b = Buffer.alloc(8)
  b.writeBigInt64BE(n)
  return b
}
const f64 = (n: number) => {
  const b = Buffer.alloc(8)
  b.writeDoubleBE(n)
  return b
}
function msg(address: string, tags: string | null, ...args: Buffer[]): Buffer {
  return Buffer.concat([str(address), ...(tags === null ? [] : [str(',' + tags)]), ...args])
}
function bundle(timetag: Buffer, ...elements: Buffer[]): Buffer {
  return Buffer.concat([
    Buffer.from('#bundle\0', 'ascii'),
    timetag,
    ...elements.flatMap((e) => [i32(e.length), e]),
  ])
}
const IMMEDIATELY = Buffer.from([0, 0, 0, 0, 0, 0, 0, 1])

const num = (value: number, type: 'f' | 'i' = 'f'): OscMessage => ({
  address: '/x',
  args: [{ type, value }],
})

// ---------------------------------------------------------------------------

describe('decodeOscPacket: messages', () => {
  it('decodes int, float, string, true/false/nil/impulse', () => {
    const packet = msg('/captivate/test', 'ifsTFNI', i32(-7), f32(0.5), str('hi'))
    expect(decodeOscPacket(packet)).toEqual([
      {
        address: '/captivate/test',
        args: [
          { type: 'i', value: -7 },
          { type: 'f', value: 0.5 },
          { type: 's', value: 'hi' },
          { type: 'T' },
          { type: 'F' },
          { type: 'N' },
          { type: 'I' },
        ],
      },
    ])
  })

  it('decodes a message with an empty type tag (",") and no arguments', () => {
    expect(decodeOscPacket(msg('/ping', ''))).toEqual([{ address: '/ping', args: [] }])
  })

  it('decodes a blob argument and skips its padding', () => {
    const blob = Buffer.concat([i32(3), Buffer.from([1, 2, 3, 0])])
    const [m] = decodeOscPacket(Buffer.concat([msg('/b', 'bi', blob), i32(9)]))
    expect(m.args[0].type).toBe('b')
    expect([...((m.args[0] as Extract<OscArg, { type: 'b' }>).value)]).toEqual([1, 2, 3])
    expect(m.args[1]).toEqual({ type: 'i', value: 9 })
  })

  it('strings: 4-byte alignment including the exact multiple-of-4 case', () => {
    for (const s of ['', 'a', 'abc', 'abcd', 'abcde', 'héllo']) {
      const [m] = decodeOscPacket(msg('/s', 'si', str(s), i32(1)))
      expect(m.args).toEqual([
        { type: 's', value: s },
        { type: 'i', value: 1 },
      ])
    }
  })

  it('addresses must start with "/"', () => {
    expect(decodeOscPacket(msg('captivate/master', 'f', f32(1)))).toEqual([])
    expect(decodeOscPacket(msg('', 'f', f32(1)))).toEqual([])
  })

  it('addresses of every alignment decode', () => {
    for (const a of ['/', '/a', '/ab', '/abc', '/abcd', '/captivate/group/Front_Wash/intensity']) {
      expect(decodeOscPacket(msg(a, 'f', f32(0.25)))[0]?.address).toBe(a)
    }
  })

  it('rejects a non-comma type tag string and a missing NUL', () => {
    expect(decodeOscPacket(Buffer.concat([str('/a'), str('fff'), f32(1)]))).toEqual([])
    expect(decodeOscPacket(Buffer.from('/abc', 'ascii'))).toEqual([])
  })

  it.fails('BUG-U5-11: a legacy message with no type tag string (OSC 1.0 sec. "older implementations") decodes as an argument-less message', () => {
    // OSC 1.0: "implementations should be robust in the case of a missing OSC Type Tag String".
    expect(decodeOscPacket(msg('/captivate/blackout', null))).toEqual([
      { address: '/captivate/blackout', args: [] },
    ])
  })

  it('truncated arguments reject the message rather than reading past the end', () => {
    expect(decodeOscPacket(msg('/a', 'i', i32(1)).subarray(0, -1))).toEqual([])
    expect(decodeOscPacket(msg('/a', 'f', f32(1)).subarray(0, -2))).toEqual([])
    expect(decodeOscPacket(msg('/a', 'ii', i32(1)))).toEqual([])
    expect(decodeOscPacket(Buffer.concat([msg('/a', 's'), Buffer.from('abc')]))).toEqual([])
  })

  it('blob with a negative or oversized length is rejected', () => {
    expect(decodeOscPacket(msg('/b', 'b', i32(-1)))).toEqual([])
    expect(decodeOscPacket(msg('/b', 'b', i32(1000), Buffer.from([1, 2])))).toEqual([])
    expect(decodeOscPacket(msg('/b', 'b', i32(0x7fffffff)))).toEqual([])
  })

  it('empty and tiny buffers decode to nothing', () => {
    expect(decodeOscPacket(Buffer.alloc(0))).toEqual([])
    expect(decodeOscPacket(Buffer.from([0x2f]))).toEqual([])
    expect(decodeOscPacket(Buffer.alloc(3))).toEqual([])
  })
})

describe('decodeOscPacket: unsupported argument types (d, h, t, ...)', () => {
  it.fails('BUG-U5-11: an unsupported 64-bit tag after a good argument keeps the message and the good argument', () => {
    const [m] = decodeOscPacket(msg('/x', 'fh', f32(0.75), i64(5n)))
    expect(m?.args[0]).toEqual({ type: 'f', value: 0.75 })
  })

  it.fails('BUG-U5-11: 64-bit h / d / t arguments are skipped by size so later arguments still decode', () => {
    for (const [tag, payload] of [
      ['h', i64(7n)],
      ['d', f64(1.5)],
      ['t', i64(1n)],
    ] as const) {
      const [m] = decodeOscPacket(msg('/x', `${tag}f`, payload, f32(0.5)))
      expect(m?.args[m.args.length - 1], tag).toEqual({ type: 'f', value: 0.5 })
    }
  })

  it.fails('BUG-U5-11: a 32-bit c / r / m argument is skipped by size', () => {
    for (const tag of ['c', 'r', 'm']) {
      const [m] = decodeOscPacket(msg('/x', `${tag}f`, Buffer.alloc(4), f32(0.5)))
      expect(m?.args[m.args.length - 1], tag).toEqual({ type: 'f', value: 0.5 })
    }
  })

  it('an unsupported tag inside a bundle only loses that one message, not its siblings', () => {
    const bad = msg('/bad', 'd', f64(1))
    const good = msg('/good', 'f', f32(1))
    const out = decodeOscPacket(bundle(IMMEDIATELY, bad, good))
    expect(out.map((m) => m.address)).toContain('/good')
  })

  it('an unknown tag letter never throws', () => {
    expect(() => decodeOscPacket(msg('/x', 'Z', f32(1)))).not.toThrow()
  })
})

describe('decodeOscPacket: bundles', () => {
  it('expands a bundle into its messages in order', () => {
    const out = decodeOscPacket(
      bundle(IMMEDIATELY, msg('/a', 'f', f32(1)), msg('/b', 'i', i32(2)), msg('/c', 'T'))
    )
    expect(out.map((m) => m.address)).toEqual(['/a', '/b', '/c'])
  })

  it('expands nested bundles', () => {
    const inner = bundle(IMMEDIATELY, msg('/inner', 'f', f32(1)))
    const out = decodeOscPacket(bundle(IMMEDIATELY, msg('/outer', 'f', f32(1)), inner))
    expect(out.map((m) => m.address)).toEqual(['/outer', '/inner'])
  })

  it('an empty bundle yields nothing', () => {
    expect(decodeOscPacket(bundle(IMMEDIATELY))).toEqual([])
  })

  it('a truncated header (no timetag) yields nothing', () => {
    expect(decodeOscPacket(Buffer.from('#bundle\0\0\0', 'ascii'))).toEqual([])
  })

  it('stops at an element whose size runs past the end but keeps earlier elements', () => {
    const good = bundle(IMMEDIATELY, msg('/a', 'f', f32(1)))
    const broken = Buffer.concat([good, i32(9999), Buffer.from([1, 2, 3])])
    expect(decodeOscPacket(broken).map((m) => m.address)).toEqual(['/a'])
  })

  it('a negative element size stops decoding without throwing', () => {
    const b = Buffer.concat([Buffer.from('#bundle\0', 'ascii'), IMMEDIATELY, i32(-4), Buffer.alloc(8)])
    expect(decodeOscPacket(b)).toEqual([])
  })

  it('ignores the timetag: a bundle scheduled for the future still decodes (messages are applied immediately)', () => {
    const future = i64(0x0fffffffffffffffn)
    expect(decodeOscPacket(bundle(future, msg('/a', 'f', f32(1))))).toHaveLength(1)
  })

  // The decoder recurses once per bundle level (decodeOscPacketInto -> decodeOscBundle ->
  // decodeOscPacketInto) and has no depth limit, so how deep a chain it survives depends on the
  // engine's stack size, the JIT tier and how deep the caller already is. A test at a depth near
  // that edge (3000 levels, about a maximum-size datagram) passes or fails with the test order. These
  // two depths are far from it on either side, so they do not depend on the stack.
  // Built iteratively: nesting with bundle() copies O(depth^2) bytes. Level i starts at 20*i
  // ('#bundle\0', timetag, then the 4-byte size of everything after it); the message is innermost.
  function nestedBundles(depth: number): Buffer {
    const inner = msg('/deep', 'f', f32(1))
    const out = Buffer.alloc(20 * depth + inner.length)
    for (let level = 0; level < depth; level++) {
      const at = 20 * level
      out.write('#bundle\0', at, 'ascii')
      IMMEDIATELY.copy(out, at + 8)
      out.writeInt32BE(out.length - at - 20, at + 16)
    }
    inner.copy(out, 20 * depth)
    return out
  }

  it('a chain of 500 nested bundles (1000 stack frames) decodes to its innermost message', () => {
    const packet = nestedBundles(500)
    expect(packet.length).toBeLessThan(65535)
    expect(decodeOscPacket(packet).map((m) => m.address)).toEqual(['/deep'])
  })

  it.fails('BUG-U5-17: a bundle nested far beyond any stack (100000 levels) is rejected or flattened, not a RangeError', () => {
    // 2 MB, larger than a UDP datagram, but decodeOscPacket is a pure Buffer function and a
    // hostile 65 KB datagram (about 3270 levels) is already close to the stack limit. 200000
    // frames overflow any stack, so this fails the same way every time until a depth limit exists.
    const packet = nestedBundles(100000)
    expect(() => decodeOscPacket(packet)).not.toThrow()
  })
})

describe('decodeOscPacket: fuzz (seeded) - never throws', () => {
  const valid = [
    msg('/captivate/master', 'f', f32(0.5)),
    msg('/a/b', 'ifsTFNI', i32(1), f32(2), str('x')),
    msg('/blob', 'bi', Buffer.concat([i32(3), Buffer.from([1, 2, 3, 0])]), i32(2)),
    bundle(IMMEDIATELY, msg('/a', 'f', f32(1)), bundle(IMMEDIATELY, msg('/b', 'i', i32(1)))),
  ]

  it('random byte soup', () => {
    const rng = mulberry32(2026)
    for (let i = 0; i < 20000; i++) {
      const len = Math.floor(rng() * 96)
      const buf = Buffer.alloc(len)
      for (let j = 0; j < len; j++) buf[j] = Math.floor(rng() * 256)
      expect(() => decodeOscPacket(buf)).not.toThrow()
    }
  })

  it('random bytes behind a plausible address and type tag', () => {
    const rng = mulberry32(7)
    const tagAlphabet = 'ifsbTFNIdhtcrm[]SZ'
    for (let i = 0; i < 10000; i++) {
      const nTags = Math.floor(rng() * 6)
      let tags = ''
      for (let t = 0; t < nTags; t++) tags += tagAlphabet[Math.floor(rng() * tagAlphabet.length)]
      const tail = Buffer.alloc(Math.floor(rng() * 40))
      for (let j = 0; j < tail.length; j++) tail[j] = Math.floor(rng() * 256)
      const packet = Buffer.concat([str('/f/z'), str(',' + tags), tail])
      expect(() => decodeOscPacket(packet)).not.toThrow()
    }
  })

  it('every truncation and every single-bit flip of valid packets', () => {
    for (const p of valid) {
      for (let cut = 0; cut <= p.length; cut++) {
        expect(() => decodeOscPacket(p.subarray(0, cut))).not.toThrow()
      }
      for (let byte = 0; byte < p.length; byte++) {
        for (let bit = 0; bit < 8; bit++) {
          const copy = Buffer.from(p)
          copy[byte] ^= 1 << bit
          expect(() => decodeOscPacket(copy)).not.toThrow()
        }
      }
    }
  })

  it('decoded output is always well formed: "/" addresses, finite-or-NaN floats only, known arg types', () => {
    const rng = mulberry32(31337)
    const known = new Set(['i', 'f', 's', 'b', 'T', 'F', 'N', 'I'])
    for (let i = 0; i < 5000; i++) {
      const base = valid[Math.floor(rng() * valid.length)]
      const copy = Buffer.from(base)
      for (let k = 0; k < 3; k++) copy[Math.floor(rng() * copy.length)] = Math.floor(rng() * 256)
      for (const m of decodeOscPacket(copy)) {
        expect(m.address.startsWith('/')).toBe(true)
        for (const a of m.args) expect(known.has(a.type)).toBe(true)
      }
    }
  })
})

describe('encodeOscMessage', () => {
  it('round-trips through decodeOscPacket', () => {
    const buf = encodeOscMessage('/captivate/master', [0.25, { type: 'i', value: 3 }, { type: 's', value: 'ab' }, { type: 'T' }])
    expect(buf.length % 4).toBe(0)
    expect(decodeOscPacket(buf)).toEqual([
      {
        address: '/captivate/master',
        args: [
          { type: 'f', value: 0.25 },
          { type: 'i', value: 3 },
          { type: 's', value: 'ab' },
          { type: 'T' },
        ],
      },
    ])
  })

  it('adds a leading slash and encodes no-arg messages', () => {
    expect(decodeOscPacket(encodeOscMessage('x'))).toEqual([{ address: '/x', args: [] }])
  })

  it('truncates fractional ints toward zero', () => {
    const [m] = decodeOscPacket(encodeOscMessage('/i', [{ type: 'i', value: 2.9 }]))
    expect(m.args[0]).toEqual({ type: 'i', value: 2 })
  })

  it('every message is a multiple of 4 bytes for strings of any length', () => {
    for (let n = 0; n < 12; n++) {
      expect(encodeOscMessage('/s'.padEnd(2 + n, 'x'), [{ type: 's', value: 'y'.repeat(n) }]).length % 4).toBe(0)
    }
  })
})

describe('oscMessageNormalizedValue (docs/osc-mapping.md "Sliders")', () => {
  it('values in 0..1 are used directly', () => {
    for (const v of [0, 0.001, 0.25, 0.5, 0.999, 1]) {
      expect(oscMessageNormalizedValue(num(v))).toBeCloseTo(v, 9)
      expect(oscMessageNormalizedValue(num(v, 'i'))).toBeCloseTo(v, 9)
    }
  })

  it('documented: (1..127] scale by 127 and (127..255] by 255; above 255 saturates', () => {
    expect(oscMessageNormalizedValue(num(127))).toBe(1)
    expect(oscMessageNormalizedValue(num(64))).toBeCloseTo(64 / 127, 9)
    expect(oscMessageNormalizedValue(num(2, 'i'))).toBeCloseTo(2 / 127, 9)
    expect(oscMessageNormalizedValue(num(128))).toBeCloseTo(128 / 255, 9)
    expect(oscMessageNormalizedValue(num(255))).toBe(1)
    expect(oscMessageNormalizedValue(num(256))).toBe(1)
    expect(oscMessageNormalizedValue(num(1e9))).toBe(1)
  })

  it('negative values clamp to 0', () => {
    expect(oscMessageNormalizedValue(num(-0.5))).toBe(0)
    expect(oscMessageNormalizedValue(num(-100, 'i'))).toBe(0)
  })

  it.fails('BUG-W7: the mapping is monotonic (the documented discontinuity at 1 makes int 2 less than int 1, float 1.01 near 0)', () => {
    let prev = -1
    for (let v = 0; v <= 300; v++) {
      const out = oscMessageNormalizedValue(num(v, 'i'))
      expect(out).toBeGreaterThanOrEqual(prev)
      prev = out
    }
  })

  it.fails('BUG-W7: a float slightly above 1.0 (an over-driven sender) still reads as full, not ~1%', () => {
    expect(oscMessageNormalizedValue(num(1.01))).toBeGreaterThan(0.9)
    expect(oscMessageNormalizedValue(num(1.5))).toBeGreaterThan(0.9)
  })

  it('uses the first numeric argument and skips leading non-numeric ones', () => {
    expect(
      oscMessageNormalizedValue({ address: '/x', args: [{ type: 's', value: 'x' }, { type: 'f', value: 0.3 }, { type: 'f', value: 0.9 }] })
    ).toBeCloseTo(0.3, 6)
  })

  it('True/Impulse -> 1, False/Nil -> 0, no arguments -> 1 (bang)', () => {
    const m = (...args: OscArg[]): OscMessage => ({ address: '/x', args })
    expect(oscMessageNormalizedValue(m({ type: 'T' }))).toBe(1)
    expect(oscMessageNormalizedValue(m({ type: 'I' }))).toBe(1)
    expect(oscMessageNormalizedValue(m({ type: 'F' }))).toBe(0)
    expect(oscMessageNormalizedValue(m({ type: 'N' }))).toBe(0)
    expect(oscMessageNormalizedValue(m())).toBe(1)
  })

  // The parser is stateless, so it cannot hold a previous value. Reading a bad
  // float as 0 would be wrong too (on a master slider it drives master dark,
  // and SAFETY-SPEC SAFE-4 wants the last valid master held), so this test only
  // rules out the bang. The hold is asserted where the value enters state
  // (handleOsc.test.ts BUG-U5-12).
  it.fails('BUG-U5-12: NaN / +-Infinity floats never read as a full-on bang (a master slider must not jump to 1)', () => {
    for (const v of [NaN, Infinity, -Infinity]) {
      expect(oscMessageNormalizedValue(num(v))).not.toBe(1)
    }
  })

  it('round trip through the wire for a NaN float shows the same issue end to end', () => {
    const [m] = decodeOscPacket(encodeOscMessage('/captivate/master', [NaN]))
    expect(Number.isNaN((m.args[0] as { value: number }).value)).toBe(true)
  })
})

describe('input ids and ports', () => {
  it('the id of an OSC control is its address', () => {
    expect(oscInputID('/captivate/master')).toBe('/captivate/master')
  })

  it('clamps listen/send ports into 1024..65535 and falls back to 9000 for NaN', () => {
    expect(clampOscPort(9000)).toBe(9000)
    expect(clampOscPort(80)).toBe(OSC_PORT_MIN)
    expect(clampOscPort(99999)).toBe(OSC_PORT_MAX)
    expect(clampOscPort(NaN)).toBe(DEFAULT_OSC_PORT)
    expect(clampOscPort(9000.6)).toBe(9001)
  })
})
