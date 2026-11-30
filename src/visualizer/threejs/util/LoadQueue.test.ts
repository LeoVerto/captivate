/**
 * LoadQueue keeps `size` items loading ahead (video clips, textures) and hands
 * the newest ready one to the renderer, releasing the one it replaces.
 */
import { describe, expect, it, vi } from 'vitest'
import LoadQueue from './LoadQueue'

function deferred<T>() {
  let resolve!: (v: T) => void
  const promise = new Promise<T>((res) => {
    resolve = res
  })
  return { promise, resolve }
}

const tick = () => new Promise<void>((r) => setTimeout(r, 0))

function setup(size = 2) {
  const pending: Array<ReturnType<typeof deferred<string>>> = []
  const loadNext = vi.fn(() => {
    const d = deferred<string>()
    pending.push(d)
    return d.promise
  })
  const release = vi.fn()
  const first = vi.fn()
  const queue = new LoadQueue<string>(size, loadNext, release, first)
  return { queue, pending, loadNext, release, first }
}

describe('LoadQueue', () => {
  it('starts `size` loads immediately', () => {
    const { loadNext } = setup(3)
    expect(loadNext).toHaveBeenCalledTimes(3)
  })

  it('the first item to finish is handed to onFirstLoad exactly once', async () => {
    const { pending, first } = setup(2)
    pending[1].resolve('B')
    await tick()
    expect(first).toHaveBeenCalledWith('B')
    pending[0].resolve('A')
    await tick()
    expect(first).toHaveBeenCalledTimes(1)
  })

  it('getNext returns null while nothing new is ready', async () => {
    const { queue, pending } = setup(2)
    expect(queue.getNext()).toBeNull()
    pending[0].resolve('A') // becomes the current item via onFirstLoad
    await tick()
    expect(queue.getNext()).toBeNull()
  })

  it('getNext swaps to the other ready item, releases the old one and starts a replacement load', async () => {
    const { queue, pending, release, loadNext } = setup(2)
    pending[0].resolve('A')
    await tick()
    pending[1].resolve('B')
    await tick()
    expect(queue.getNext()).toBe('B')
    expect(release).toHaveBeenCalledWith('A')
    expect(loadNext).toHaveBeenCalledTimes(3)
  })

  it('swapping back and forth releases each replaced item once', async () => {
    const { queue, pending, release } = setup(2)
    pending[1].resolve('B')
    await tick()
    pending[0].resolve('A')
    await tick()
    expect(queue.getNext()).toBe('A')
    expect(release).toHaveBeenCalledTimes(1)
    expect(release).toHaveBeenCalledWith('B')
  })

  it('a failed load is retried', async () => {
    let n = 0
    const loadNext = vi.fn(async () => {
      n += 1
      if (n === 1) throw new Error('disk gone')
      return 'ok'
    })
    vi.spyOn(console, 'error').mockImplementation(() => undefined)
    const first = vi.fn()
    new LoadQueue<string>(1, loadNext, vi.fn(), first)
    await tick()
    expect(first).toHaveBeenCalledWith('ok')
  })

  it('dispose releases every item that is ready', async () => {
    const { queue, pending, release } = setup(2)
    pending[0].resolve('A')
    pending[1].resolve('B')
    await tick()
    queue.dispose()
    expect(release).toHaveBeenCalledTimes(2)
    expect(release).toHaveBeenCalledWith('A')
    expect(release).toHaveBeenCalledWith('B')
  })

  it('a load that finishes after dispose does not become current', async () => {
    const { queue, pending, first } = setup(1)
    queue.dispose()
    pending[0].resolve('late')
    await tick()
    expect(first).not.toHaveBeenCalled()
  })

  // dispose() flags in-flight loads as cancelled; when they finish their data
  // is dropped without being released, so a video element / texture / GPU
  // buffer leaks every time a visualizer is torn down mid-load.
  it.fails('BUG-U6-08: dispose releases items that were still loading once they arrive', async () => {
    const { queue, pending, release } = setup(1)
    queue.dispose()
    pending[0].resolve('late')
    await tick()
    expect(release).toHaveBeenCalledWith('late')
  })

  // The retry runs immediately with no delay or cap, so a permanently failing
  // source (deleted file, offline stream) spins the event loop and floods the
  // console instead of backing off.
  it.fails('BUG-U6-09: a permanently failing load backs off instead of retrying in a tight loop', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined)
    let attempts = 0
    const loadNext = vi.fn(async () => {
      attempts += 1
      if (attempts >= 500) return 'finally'
      throw new Error('always failing')
    })
    new LoadQueue<string>(1, loadNext, vi.fn(), vi.fn())
    await tick() // one macrotask
    expect(attempts).toBeLessThan(50)
  })

  it('reset() defers the callback until something is ready, then adopts it', async () => {
    const { queue, pending } = setup(2)
    const early = vi.fn()
    queue.reset(() => new Promise<string>(() => {}), early)
    expect(early).not.toHaveBeenCalled()
    pending[0].resolve('A')
    await tick()
    expect(early).toHaveBeenCalledWith('A')
  })
})
