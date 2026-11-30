/**
 * Art-Net cadence capture on a worker thread (used by the soak).
 *
 * The Playwright test process is busy with CDP traffic and `app.evaluate`
 * round trips, so a receive timestamp taken on its event loop can be late by
 * the length of whatever it was doing. Here the socket lives on its own
 * thread: it timestamps each ArtDmx packet of Port-Address 0 on arrival and
 * keeps only cadence statistics (no payloads), which the test drains every
 * sample. Timestamps are epoch ms (`performance.timeOrigin + now()`), so they
 * line up with main's stall probe (test/e2e/support/main-preload.cjs).
 */
import { Worker } from 'node:worker_threads'

export interface CadenceStall {
  /** Epoch ms of the last frame before the gap. */
  atMs: number
  gapMs: number
}

export interface CadenceDrain {
  frames: number
  /** Frame-to-frame intervals since the previous drain, ms. */
  intervals: number[]
  stalls: CadenceStall[]
  maxGapMs: number
  lastFrameAtMs: number | null
}

export interface ArtNetCadenceCapture {
  host: string
  drain(): Promise<CadenceDrain>
  close(): Promise<void>
}

const WORKER_SOURCE = `
const { parentPort, workerData } = require('node:worker_threads')
const dgram = require('node:dgram')
const { performance } = require('node:perf_hooks')
const socket = dgram.createSocket({ type: 'udp4', reuseAddr: false })
let frames = 0, intervals = [], stalls = [], maxGap = 0, last = null
socket.on('message', (b) => {
  const t = performance.timeOrigin + performance.now()
  // ArtDmx (OpCode 0x5000 LE), Port-Address 0 (SubUni byte 14, Net byte 15).
  if (b.length < 18 || b.toString('latin1', 0, 8) !== 'Art-Net\\u0000' || b[8] !== 0x00 || b[9] !== 0x50) return
  if (b[14] !== 0 || (b[15] & 0x7f) !== 0) return
  frames++
  if (last !== null) {
    const gap = t - last
    intervals.push(gap)
    if (gap > maxGap) maxGap = gap
    if (gap > workerData.stallMs) stalls.push({ atMs: last, gapMs: gap })
  }
  last = t
})
parentPort.on('message', (m) => {
  if (m === 'drain') {
    parentPort.postMessage({ frames, intervals, stalls, maxGapMs: maxGap, lastFrameAtMs: last })
    frames = 0; intervals = []; stalls = []; maxGap = 0
  } else if (m === 'close') {
    socket.close(() => parentPort.postMessage('closed'))
  }
})
socket.on('error', (e) => parentPort.postMessage({ error: String(e && e.message) }))
socket.bind(workerData.port, workerData.host, () => parentPort.postMessage('bound'))
`

export async function startArtNetCadenceCapture(options: {
  host: string
  port?: number
  stallMs?: number
}): Promise<ArtNetCadenceCapture> {
  const worker = new Worker(WORKER_SOURCE, {
    eval: true,
    workerData: { host: options.host, port: options.port ?? 6454, stallMs: options.stallMs ?? 100 },
  })
  const next = () =>
    new Promise<any>((resolve, reject) => {
      const onMessage = (m: any) => {
        worker.off('error', reject)
        if (m && typeof m === 'object' && 'error' in m) reject(new Error(`art-net worker: ${m.error}`))
        else resolve(m)
      }
      worker.once('message', onMessage)
      worker.once('error', reject)
    })
  const bound = await next()
  if (bound !== 'bound') throw new Error(`art-net worker did not bind: ${JSON.stringify(bound)}`)
  let chain: Promise<unknown> = Promise.resolve()
  const request = <T>(m: string): Promise<T> => {
    const p = chain.then(() => {
      const reply = next()
      worker.postMessage(m)
      return reply
    })
    chain = p.catch(() => undefined)
    return p as Promise<T>
  }
  return {
    host: options.host,
    drain: () => request<CadenceDrain>('drain'),
    close: async () => {
      await request('close').catch(() => undefined)
      await worker.terminate()
    },
  }
}
