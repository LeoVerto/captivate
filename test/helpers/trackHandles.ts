/**
 * Track handles that production code creates but never exposes, so tests can
 * tear them down and prove nothing leaks:
 *
 *   const before = process.getActiveResourcesInfo()
 *   const handles = trackHandles()            // timers + UDP sockets
 *   const engine = await import('main/engine/engine')
 *   ...
 *   engine.stop()
 *   const leaked = handles.disposeAll()       // what the code left open
 *   expect(await activeResourcesAddedSince(before)).toEqual([])
 *
 * Examples of unexposed handles: the intervals `new WledManager(...)` starts and
 * the module-level UDP socket in wled_device.ts, both created on import of
 * src/main/engine/engine.ts.
 *
 * Only real timers are tracked (do not combine with vi.useFakeTimers()).
 */
import dgram from 'node:dgram'

export interface LeakReport {
  timers: { kind: 'timeout' | 'interval' | 'immediate' }[]
  /** Creation stacks of UDP sockets that were still open. */
  udpSockets: string[]
}

export interface HandleTracker {
  readonly timers: TimerTracker
  readonly udp: UdpSocketTracker
  /** Clear timers, close sockets, restore globals; returns what was still open. */
  disposeAll(): LeakReport
}

export function trackHandles(): HandleTracker {
  const timers = trackTimers()
  const udp = trackUdpSockets()
  return {
    timers,
    udp,
    disposeAll() {
      const report: LeakReport = {
        timers: timers.pending.map(({ kind }) => ({ kind })),
        udpSockets: udp.open.map((s) => s.stack),
      }
      timers.clearAll()
      udp.closeAll()
      return report
    },
  }
}

export interface UdpSocketTracker {
  readonly open: { socket: dgram.Socket; stack: string }[]
  /** Close every tracked socket that is still open and stop tracking. */
  closeAll(): void
  restore(): void
}

/** A few frames of the caller of the function that calls this. */
function callSite(label: string): string {
  return (new Error(label).stack ?? '').split('\n').slice(3, 9).join('\n')
}

/** Spy on dgram.createSocket (works for `import dgram from 'dgram' | 'node:dgram'`). */
export function trackUdpSockets(): UdpSocketTracker {
  const original = dgram.createSocket
  const open = new Map<dgram.Socket, string>()
  let restored = false
  ;(dgram as { createSocket: typeof dgram.createSocket }).createSocket = ((
    ...args: Parameters<typeof dgram.createSocket>
  ) => {
    const socket = (original as (...a: unknown[]) => dgram.Socket)(...args)
    open.set(socket, callSite('UDP socket created'))
    socket.once('close', () => open.delete(socket))
    return socket
  }) as typeof dgram.createSocket

  function restore() {
    if (restored) return
    restored = true
    ;(dgram as { createSocket: typeof dgram.createSocket }).createSocket = original
  }

  return {
    get open() {
      return [...open].map(([socket, stack]) => ({ socket, stack }))
    },
    closeAll() {
      for (const socket of [...open.keys()]) {
        try {
          socket.close()
        } catch {
          /* already closed */
        }
      }
      open.clear()
      restore()
    },
    restore,
  }
}

/**
 * Resource types (process.getActiveResourcesInfo()) present now but not in
 * `before`, after letting pending close callbacks run. Use to assert a module
 * cleaned up after itself.
 */
export async function activeResourcesAddedSince(
  before: string[],
  options: { settleMs?: number } = {}
): Promise<string[]> {
  const diff = () => {
    const remaining = [...before]
    const added: string[] = []
    for (const r of process.getActiveResourcesInfo()) {
      const i = remaining.indexOf(r)
      if (i === -1) added.push(r)
      else remaining.splice(i, 1)
    }
    return added
  }
  // Socket/handle close completes asynchronously; poll briefly.
  const deadline = performance.now() + (options.settleMs ?? 1000)
  let added = diff()
  while (added.length > 0 && performance.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, 10))
    added = diff()
  }
  return added
}

type AnyHandle = ReturnType<typeof setTimeout> | ReturnType<typeof setImmediate>

type TimerKind = 'timeout' | 'interval' | 'immediate'

export interface TimerTracker {
  /**
   * Handles still pending (intervals stay pending until cleared). `stack` is
   * the creation call site (a few frames), e.g. to pick out the timers one
   * module created: `pending.filter((t) => t.stack.includes('wled_manager'))`.
   */
  readonly pending: { kind: TimerKind; handle: AnyHandle; stack: string }[]
  /** Clear every tracked handle that is still pending and stop tracking. */
  clearAll(): void
  /** Stop tracking without clearing anything. */
  restore(): void
}

export function trackTimers(): TimerTracker {
  const original = {
    setTimeout: globalThis.setTimeout,
    setInterval: globalThis.setInterval,
    setImmediate: globalThis.setImmediate,
    clearTimeout: globalThis.clearTimeout,
    clearInterval: globalThis.clearInterval,
    clearImmediate: globalThis.clearImmediate,
  }
  const pending = new Map<AnyHandle, { kind: TimerKind; stack: string }>()
  let restored = false
  const track = (handle: AnyHandle, kind: TimerKind) => {
    pending.set(handle, { kind, stack: callSite('timer created') })
  }

  const g = globalThis as unknown as Record<string, unknown>

  g.setTimeout = ((fn: (...a: unknown[]) => void, ms?: number, ...args: unknown[]) => {
    const handle: AnyHandle = original.setTimeout(
      (...a: unknown[]) => {
        pending.delete(handle)
        fn(...a)
      },
      ms,
      ...args
    )
    track(handle, 'timeout')
    return handle
  }) as unknown
  g.setInterval = ((fn: (...a: unknown[]) => void, ms?: number, ...args: unknown[]) => {
    const handle = original.setInterval(fn, ms, ...args)
    track(handle, 'interval')
    return handle
  }) as unknown
  g.setImmediate = ((fn: (...a: unknown[]) => void, ...args: unknown[]) => {
    const handle: AnyHandle = original.setImmediate((...a: unknown[]) => {
      pending.delete(handle)
      fn(...a)
    }, ...args)
    track(handle, 'immediate')
    return handle
  }) as unknown
  g.clearTimeout = ((h: AnyHandle) => {
    pending.delete(h)
    original.clearTimeout(h as ReturnType<typeof setTimeout>)
  }) as unknown
  g.clearInterval = ((h: AnyHandle) => {
    pending.delete(h)
    original.clearInterval(h as ReturnType<typeof setInterval>)
  }) as unknown
  g.clearImmediate = ((h: AnyHandle) => {
    pending.delete(h)
    original.clearImmediate(h as ReturnType<typeof setImmediate>)
  }) as unknown

  function restore() {
    if (restored) return
    restored = true
    Object.assign(globalThis, original)
  }

  return {
    get pending() {
      return [...pending].map(([handle, { kind, stack }]) => ({ kind, handle, stack }))
    },
    clearAll() {
      for (const [handle, { kind }] of pending) {
        if (kind === 'immediate') original.clearImmediate(handle as ReturnType<typeof setImmediate>)
        else if (kind === 'interval') original.clearInterval(handle as ReturnType<typeof setInterval>)
        else original.clearTimeout(handle as ReturnType<typeof setTimeout>)
      }
      pending.clear()
      restore()
    },
    restore,
  }
}
