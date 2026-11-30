/**
 * Pro DJ Link over real UDP loopback on 50000-50002
 * (src/main/engine/proDjLinkConnection.ts): socket lifecycle, bind retry,
 * announce, and tempo/phase follow from hand-built CDJ beat and status packets
 * (test/helpers/proDjLinkPackets.ts).
 *
 * Seam: setProDjLinkNetworkForTests() binds a unique 127.x.y.z, injects one
 * non-internal interface with a MAC (the test machine may not have one), and sends
 * the 255.255.255.255 announce to a loopback capture instead. Nothing is
 * broadcast.
 *
 * Only Date is faked (the follow logic is all Date.now() based); sockets and
 * the 20 ms poll use real time.
 */
import dgram from 'node:dgram'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  PRO_DJ_LINK_ANNOUNCE_PORT,
  PRO_DJ_LINK_BEAT_PORT,
  PRO_DJ_LINK_STATUS_PORT,
  parseProDjAnnounce,
  type ProDjLinkStatus,
} from 'shared/proDjLink'
import {
  announcePacket,
  beatPacket,
  PLAY_STATE,
  statusPacket,
} from 'test/helpers/proDjLinkPackets'
import { startUdpCapture, uniqueLoopbackHost, type UdpCapture } from 'test/helpers/udpCapture'
import { trackUdpSockets, type UdpSocketTracker } from 'test/helpers/trackHandles'
import {
  assertNoProcessErrors,
  captureProcessErrors,
  type ProcessErrorCapture,
} from 'test/helpers/processErrors'

const POLL_MS = 20
const OWN_MAC = '02:c4:7e:00:00:07'

type ProDjLinkModule = typeof import('main/engine/proDjLinkConnection')

/**
 * A fresh copy of proDjLinkConnection per test: it keeps virtualId, the
 * cached interface, devices, coast BPM and the bind back-off in module state,
 * so tests would otherwise depend on run order.
 */
let ProDjLink: ProDjLinkModule
let proc: ProcessErrorCapture | undefined
let sockets: UdpSocketTracker | undefined
let clock = Date.now()
const cleanup: (() => Promise<void> | void)[] = []

interface Rig {
  host: string
  settings: { enabled: boolean; followExplicit: boolean; followIds: number[] }
  updates: ProDjLinkStatus[]
  broadcast: UdpCapture
  cdj: dgram.Socket
  cdjHost: string
  last(): ProDjLinkStatus
  send(port: number, buf: Buffer): Promise<void>
  advance(ms: number): void
}

beforeEach(async () => {
  vi.resetModules()
  ProDjLink = await import('main/engine/proDjLinkConnection')
  proc = captureProcessErrors()
  sockets = trackUdpSockets()
  // The module keeps its 2 s bind back-off across shutdown; start every test
  // well past any previous one.
  clock += 60_000
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(clock)
})

afterEach(async (ctx) => {
  ProDjLink.shutdownProDjLink()
  ProDjLink.setProDjLinkNetworkForTests(null)
  for (const fn of cleanup.splice(0).reverse()) await fn()
  vi.useRealTimers()
  await new Promise((resolve) => setTimeout(resolve, 10))
  sockets?.closeAll()
  assertNoProcessErrors(proc, ctx)
})

function iface(address: string) {
  return {
    fake0: [
      {
        address,
        netmask: '255.255.255.255',
        family: 'IPv4' as const,
        mac: OWN_MAC,
        internal: false,
        cidr: `${address}/32`,
      },
    ],
  }
}

async function rig(opts: { interfaces?: boolean } = {}): Promise<Rig> {
  const host = uniqueLoopbackHost()
  const broadcast = await startUdpCapture({ port: PRO_DJ_LINK_ANNOUNCE_PORT, host: uniqueLoopbackHost() })
  cleanup.push(() => broadcast.close())
  const cdjHost = uniqueLoopbackHost()
  const cdj = dgram.createSocket('udp4')
  // Real players send and receive keep-alives on 50000.
  await new Promise<void>((resolve) => cdj.bind(PRO_DJ_LINK_ANNOUNCE_PORT, cdjHost, () => resolve()))
  cleanup.push(() => new Promise<void>((resolve) => cdj.close(() => resolve())))
  ProDjLink.setProDjLinkNetworkForTests({
    bindAddress: host,
    networkInterfaces: () => (opts.interfaces === false ? {} : iface(host)),
    limitedBroadcastAddress: broadcast.host,
  })
  const r: Rig = {
    host,
    settings: { enabled: true, followExplicit: false, followIds: [] },
    updates: [],
    broadcast,
    cdj,
    cdjHost,
    last: () => r.updates.at(-1)!,
    send: (port, buf) =>
      new Promise<void>((resolve, reject) =>
        cdj.send(buf, port, host, (err) => (err ? reject(err) : resolve()))
      ),
    advance(ms) {
      clock += ms
      vi.setSystemTime(clock)
    },
  }
  ProDjLink.maintain({
    update_ms: POLL_MS,
    onUpdate: (s) => r.updates.push(s),
    getSettings: () => r.settings,
  })
  return r
}

const waitFor = (fn: () => void, timeout = 2000) => vi.waitFor(fn, { timeout, interval: 5 })

function proDjSocketsOpen(): number {
  return (sockets?.open ?? []).filter((s) => {
    if (!/proDjLinkConnection/.test(s.stack)) return false
    try {
      s.socket.address()
      return true
    } catch {
      return false
    }
  }).length
}

async function bindBlocker(host: string, port: number) {
  const blocker = dgram.createSocket({ type: 'udp4', reuseAddr: false })
  await new Promise<void>((resolve, reject) => {
    blocker.once('error', reject)
    blocker.bind(port, host, () => resolve())
  })
  return blocker
}

describe('Pro DJ Link sockets and announce', () => {
  it('binds 50000-50002 and announces the virtual player (id 7, own MAC and IP)', async () => {
    const r = await rig()
    await waitFor(() => expect(r.last()).toMatchObject({ enabled: true, listening: true, error: null }))
    // (status says "listening" as soon as the sockets exist, before bind completes)
    await waitFor(() => expect(proDjSocketsOpen()).toBe(3))
    const pkt = await r.broadcast.waitFor((p) => parseProDjAnnounce(p.data) !== null)
    expect(parseProDjAnnounce(pkt.data)).toEqual({ id: 7, name: 'Captivate', kind: 'player', mac: OWN_MAC })
    expect([...pkt.data.subarray(0x2c, 0x30)].join('.')).toBe(r.host)
    expect(pkt.from.address).toBe(r.host)
    expect(pkt.data.length).toBe(0x36)
  })

  it('without an interface that has a MAC it says so instead of announcing', async () => {
    const host = uniqueLoopbackHost()
    const broadcast = await startUdpCapture({ port: PRO_DJ_LINK_ANNOUNCE_PORT, host: uniqueLoopbackHost() })
    cleanup.push(() => broadcast.close())
    ProDjLink.setProDjLinkNetworkForTests({
      bindAddress: host,
      networkInterfaces: () => ({}),
      limitedBroadcastAddress: broadcast.host,
    })
    const updates: ProDjLinkStatus[] = []
    ProDjLink.maintain({
      update_ms: POLL_MS,
      onUpdate: (st) => updates.push(st),
      getSettings: () => ({ enabled: true, followExplicit: false, followIds: [] }),
    })
    await waitFor(() =>
      expect(updates.at(-1)).toMatchObject({
        listening: false,
        error: 'No network interface with a MAC address is available for Pro DJ Link',
      })
    )
    expect(broadcast.packets).toEqual([])
  })

  // pickInterface() returns the cached `iface` before looking at the current
  // list, and shutdown/re-open never clears it, so after a network change the
  // announce keeps the old address and MAC (CDJs unicast status to that IP)
  // until a peer packet on another subnet happens to re-pick it.
  it.fails('BUG-I2-08: re-opening after the interface went away does not keep announcing the old one', async () => {
    const r = await rig()
    await r.broadcast.waitFor((p) => parseProDjAnnounce(p.data) !== null)
    ProDjLink.shutdownProDjLink()
    const newHost = uniqueLoopbackHost()
    ProDjLink.setProDjLinkNetworkForTests({
      bindAddress: r.host,
      networkInterfaces: () => iface(newHost), // only a different interface now
      limitedBroadcastAddress: r.broadcast.host,
    })
    r.broadcast.clear()
    r.advance(2500)
    ProDjLink.maintain({ update_ms: POLL_MS, onUpdate: () => {}, getSettings: () => r.settings })
    const pkt = await r.broadcast.waitFor((p) => parseProDjAnnounce(p.data) !== null)
    expect([...pkt.data.subarray(0x2c, 0x30)].join('.')).toBe(newHost)
  })

  it('disabling closes every socket and reports off; re-enabling binds again', async () => {
    const r = await rig()
    await waitFor(() => expect(r.last().listening).toBe(true))
    r.settings.enabled = false
    await waitFor(() => expect(r.last()).toMatchObject({ enabled: false, listening: false, mode: 'off' }))
    expect(proDjSocketsOpen()).toBe(0)
    r.advance(2500) // past the bind back-off
    r.settings.enabled = true
    await waitFor(() => expect(r.last()).toMatchObject({ enabled: true, listening: true }))
  })

  it('port busy: reports the error, retries every 2 s (not every poll), and recovers', async () => {
    const host = uniqueLoopbackHost()
    const blocker = await bindBlocker(host, PRO_DJ_LINK_BEAT_PORT)
    const updates: ProDjLinkStatus[] = []
    ProDjLink.setProDjLinkNetworkForTests({
      bindAddress: host,
      networkInterfaces: () => iface(host),
      limitedBroadcastAddress: uniqueLoopbackHost(),
    })
    const createSocket = vi.spyOn(dgram, 'createSocket')
    const created = () => createSocket.mock.calls.length
    ProDjLink.maintain({
      update_ms: POLL_MS,
      onUpdate: (s) => updates.push(s),
      getSettings: () => ({ enabled: true, followExplicit: false, followIds: [] }),
    })
    await waitFor(() =>
      expect(updates.at(-1)).toMatchObject({
        listening: false,
        error: expect.stringMatching(/Pro DJ Link port 50001: .*EADDRINUSE/),
      })
    )
    expect(created()).toBe(3)
    await new Promise((resolve) => setTimeout(resolve, POLL_MS * 6)) // several polls, same Date
    expect(created()).toBe(3)
    clock += 2001
    vi.setSystemTime(clock)
    await waitFor(() => expect(created()).toBe(6)) // one retry, still busy
    await new Promise((resolve) => setTimeout(resolve, 100)) // let that bind fail
    expect(updates.at(-1)).toMatchObject({ listening: false })
    expect(created()).toBe(6)
    await new Promise<void>((resolve) => blocker.close(() => resolve()))
    clock += 2001
    vi.setSystemTime(clock)
    await waitFor(() => expect(updates.at(-1)).toMatchObject({ listening: true, error: null }))
    expect(created()).toBe(9)
  })

  // closeSockets() strips every listener (including 'error') before close().
  // Suspected: a sibling socket still binding would then emit an unhandled
  // 'error'. Refuted on Node 24/25: close() during bind drops the pending
  // bind error, and dgram swallows send errors when no callback is given.
  it('all three ports busy: one error closes the rest and no late error goes uncaught', async () => {
    const host = uniqueLoopbackHost()
    const blockers = await Promise.all(
      [PRO_DJ_LINK_ANNOUNCE_PORT, PRO_DJ_LINK_BEAT_PORT, PRO_DJ_LINK_STATUS_PORT].map((p) =>
        bindBlocker(host, p)
      )
    )
    cleanup.push(() => Promise.all(blockers.map((b) => new Promise<void>((res) => b.close(() => res())))).then(() => {}))
    const updates: ProDjLinkStatus[] = []
    ProDjLink.setProDjLinkNetworkForTests({ bindAddress: host, networkInterfaces: () => iface(host) })
    ProDjLink.maintain({
      update_ms: POLL_MS,
      onUpdate: (s) => updates.push(s),
      getSettings: () => ({ enabled: true, followExplicit: false, followIds: [] }),
    })
    await waitFor(() => expect(updates.at(-1)?.error).toMatch(/EADDRINUSE/))
    await new Promise((resolve) => setTimeout(resolve, 100))
    expect(proc!.messages()).toEqual([])
    expect(proDjSocketsOpen()).toBe(0)
  })

  it('shutdown in the middle of binding and announcing leaves nothing uncaught or open', async () => {
    const r = await rig()
    // Shut down on the very first poll result (sockets may still be binding).
    ProDjLink.shutdownProDjLink()
    await new Promise((resolve) => setTimeout(resolve, 50))
    expect(proDjSocketsOpen()).toBe(0)
    // And again right after the first announce went out.
    r.advance(2500)
    ProDjLink.maintain({ update_ms: POLL_MS, onUpdate: () => {}, getSettings: () => r.settings })
    await r.broadcast.waitFor(() => true)
    ProDjLink.shutdownProDjLink()
    await new Promise((resolve) => setTimeout(resolve, 50))
    expect(proDjSocketsOpen()).toBe(0)
    expect(proc!.messages()).toEqual([])
  })
})

describe('Pro DJ Link tempo and phase follow', () => {
  it('beat packets from a playing CDJ: follow its pitched BPM, one phase edge per beat', async () => {
    const r = await rig()
    await waitFor(() => expect(r.last().listening).toBe(true))
    expect(ProDjLink.getFollowChoice()).toMatchObject({ mode: 'idle', bpm: null })

    // Track 125.00 BPM at +2.40 % = 128.00 BPM effective.
    await r.send(PRO_DJ_LINK_BEAT_PORT, beatPacket({ id: 2, bpm: 125, pitchPercent: 2.4, beatInBar: 1 }))
    await waitFor(() => expect(ProDjLink.getFollowChoice()).toMatchObject({ mode: 'following', deviceId: 2 }))
    expect(ProDjLink.getFollowChoice().bpm).toBeCloseTo(128, 1)
    expect(ProDjLink.consumeFollowBeatEdge()).toEqual({ beatInBar: 1, deviceId: 2 })
    expect(ProDjLink.consumeFollowBeatEdge()).toBeNull() // once per packet

    r.advance(469)
    await r.send(PRO_DJ_LINK_BEAT_PORT, beatPacket({ id: 2, bpm: 125, pitchPercent: 2.4, beatInBar: 2 }))
    await waitFor(() => expect(ProDjLink.consumeFollowBeatEdge()).toEqual({ beatInBar: 2, deviceId: 2 }))

    // An edge older than 180 ms is not used for phase alignment.
    r.advance(469)
    await r.send(PRO_DJ_LINK_BEAT_PORT, beatPacket({ id: 2, bpm: 125, pitchPercent: 2.4, beatInBar: 3 }))
    await waitFor(() => expect(r.last().devices[0]?.beatInBar).toBe(3))
    r.advance(200)
    expect(ProDjLink.consumeFollowBeatEdge()).toBeNull()

    await waitFor(() =>
      expect(r.last()).toMatchObject({
        mode: 'following',
        followDeviceId: 2,
        devices: [expect.objectContaining({ id: 2, kind: 'player', playing: true, ip: r.cdjHost })],
      })
    )
  })

  it('two decks playing: the tempo master (status flag) wins; when it pauses, the other deck; then coast', async () => {
    const r = await rig()
    await waitFor(() => expect(r.last().listening).toBe(true))
    const beats = async (beat: number) => {
      await r.send(PRO_DJ_LINK_BEAT_PORT, beatPacket({ id: 2, bpm: 120, beatInBar: beat }))
      await r.send(PRO_DJ_LINK_BEAT_PORT, beatPacket({ id: 3, bpm: 124, pitchPercent: 2, beatInBar: beat }))
    }
    await beats(1)
    await r.send(PRO_DJ_LINK_STATUS_PORT, statusPacket({ id: 3, playState: PLAY_STATE.playing, bpm: 124, pitchPercent: 2, master: true }))
    await r.send(PRO_DJ_LINK_STATUS_PORT, statusPacket({ id: 2, playState: PLAY_STATE.playing, bpm: 120 }))
    await waitFor(() => expect(ProDjLink.getFollowChoice()).toMatchObject({ mode: 'following', deviceId: 3 }))
    expect(ProDjLink.getFollowChoice().bpm).toBeCloseTo(126.48, 2)

    // Deck 3 pauses (fresh status wins over its recent beat).
    await r.send(PRO_DJ_LINK_STATUS_PORT, statusPacket({ id: 3, playState: PLAY_STATE.paused, bpm: 124, pitchPercent: 2, master: true }))
    await waitFor(() => expect(ProDjLink.getFollowChoice()).toMatchObject({ mode: 'following', deviceId: 2, bpm: 120 }))

    // Everything stops: beats go stale, statuses say paused -> coast at the last BPM.
    await r.send(PRO_DJ_LINK_STATUS_PORT, statusPacket({ id: 2, playState: PLAY_STATE.paused, bpm: 120 }))
    await waitFor(() => expect(ProDjLink.getFollowChoice()).toMatchObject({ mode: 'coasting', deviceId: null, bpm: 120 }))
  })

  it('a CDJ announce names the device; the announce is also unicast to it; silent devices are pruned after 10 s', async () => {
    const r = await rig()
    await waitFor(() => expect(r.last().listening).toBe(true))
    await r.send(PRO_DJ_LINK_ANNOUNCE_PORT, announcePacket({ id: 2, name: 'CDJ-3000' }))
    // Our own announce, echoed back by the network, is ignored (MAC match).
    await r.send(PRO_DJ_LINK_ANNOUNCE_PORT, announcePacket({ id: 7, name: 'Captivate', mac: OWN_MAC }))
    await waitFor(() =>
      expect(r.last().devices).toEqual([expect.objectContaining({ id: 2, name: 'CDJ-3000', kind: 'player' })])
    )

    // Captivate's next announce (every 1.5 s) also goes straight to the CDJ.
    const cdjInbox: Buffer[] = []
    r.cdj.on('message', (m) => cdjInbox.push(m))
    await waitFor(() => expect(cdjInbox.some((m) => parseProDjAnnounce(m)?.id === 7)).toBe(true), 3000)

    r.advance(10_001)
    await waitFor(() => expect(r.last().devices).toEqual([]))
  })

  // onAnnounce picks a new id with nextVirtualId() *before* the colliding
  // device is added to `devices`, so the first collision re-picks 7.
  it.fails('BUG-I2-09: the first announce from a device using id 7 moves Captivate to a free id', async () => {
    const r = await rig()
    await r.broadcast.waitFor((p) => parseProDjAnnounce(p.data)?.id === 7)
    await r.send(PRO_DJ_LINK_ANNOUNCE_PORT, announcePacket({ id: 7, name: 'XDJ-XZ' }))
    await waitFor(() => expect(r.last().devices.some((d) => d.id === 7)).toBe(true))
    r.broadcast.clear()
    const next = await r.broadcast.waitFor((p) => parseProDjAnnounce(p.data) !== null, { timeoutMs: 3000 })
    expect(parseProDjAnnounce(next.data)?.id).not.toBe(7)
  })

  it('a device that keeps announcing id 7 moves Captivate on its second announce', async () => {
    const r = await rig()
    await r.broadcast.waitFor((p) => parseProDjAnnounce(p.data)?.id === 7)
    await r.send(PRO_DJ_LINK_ANNOUNCE_PORT, announcePacket({ id: 7, name: 'XDJ-XZ' }))
    await r.send(PRO_DJ_LINK_ANNOUNCE_PORT, announcePacket({ id: 7, name: 'XDJ-XZ' }))
    const moved = await r.broadcast.waitFor((p) => {
      const a = parseProDjAnnounce(p.data)
      return a !== null && a.id !== 7
    }, { timeoutMs: 3000 })
    expect(parseProDjAnnounce(moved.data)).toMatchObject({ id: 8, name: 'Captivate' })
  })

  // A second Captivate (backup show machine) also announces 7/"Captivate";
  // onAnnounce drops any id-7 "Captivate" announce without comparing the MAC,
  // so neither instance ever moves and the players see a number conflict.
  it.fails('BUG-I2-09: a second Captivate instance on the network (other MAC) does not share id 7', async () => {
    const r = await rig()
    await r.broadcast.waitFor((p) => parseProDjAnnounce(p.data)?.id === 7)
    for (let i = 0; i < 2; i++) {
      await r.send(PRO_DJ_LINK_ANNOUNCE_PORT, announcePacket({ id: 7, name: 'Captivate', mac: '02:aa:bb:cc:dd:ee' }))
    }
    r.broadcast.clear()
    const next = await r.broadcast.waitFor((p) => parseProDjAnnounce(p.data) !== null, { timeoutMs: 3000 })
    expect(parseProDjAnnounce(next.data)?.id).not.toBe(7)
  })

  it('fuzzed datagrams on all three ports never crash, and real beats still follow', async () => {
    const r = await rig()
    await waitFor(() => expect(r.last().listening).toBe(true))
    let seed = 7
    const rnd = (n: number) => {
      seed = (seed * 1103515245 + 12345) & 0x7fffffff
      return seed % n
    }
    const ports = [PRO_DJ_LINK_ANNOUNCE_PORT, PRO_DJ_LINK_BEAT_PORT, PRO_DJ_LINK_STATUS_PORT]
    const templates = [
      announcePacket({ id: 3, name: 'x' }),
      beatPacket({ id: 3, bpm: 128, beatInBar: 1 }),
      statusPacket({ id: 3, playState: 3, bpm: 128 }),
    ]
    for (let i = 0; i < 300; i++) {
      const t = Buffer.from(templates[rnd(3)]!)
      const kind = rnd(3)
      const pkt =
        kind === 0
          ? Buffer.from(Array.from({ length: rnd(256) }, () => rnd(256)))
          : kind === 1
            ? t.subarray(0, rnd(t.length))
            : (() => {
                for (let k = 0; k < 6; k++) t[10 + rnd(t.length - 10)] = rnd(256)
                return t
              })()
      await r.send(ports[rnd(3)]!, pkt)
    }
    await r.send(PRO_DJ_LINK_BEAT_PORT, beatPacket({ id: 4, bpm: 100, beatInBar: 1 }))
    await waitFor(() => expect(r.last().devices.some((d) => d.id === 4 && d.effectiveBpm === 100)).toBe(true))
    expect(r.last()).toMatchObject({ listening: true, error: null })
  })
})
