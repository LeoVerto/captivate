import { test, expect } from './fixtures'
import { blackoutButton } from './support/ui'

const UNIVERSE_1 = 0 // Art-Net Port-Address of Captivate universe 1
const isZero = (data: Uint8Array) => data.every((v) => v === 0)
const isLit = (data: Uint8Array) => data.some((v) => v > 0)

test.describe('Art-Net output', { tag: '@pr' }, () => {
  test('demo project lights universe 1; blackout zeroes it and releasing restores it', async ({
    mainWindow,
    artNet,
    generateDemoProject,
    loadProject,
    consoleErrors,
  }) => {
    // buildDemoProject() patches 9 fixtures on universe 1 (the committed
    // demo.cap patches none, BUG-E0-03). Route every universe to the capture.
    await loadProject(await generateDemoProject({ artNetHost: artNet.host }))

    const lit = await artNet.waitForFrame((f) => isLit(f.data), {
      portAddress: UNIVERSE_1,
      timeoutMs: 15_000,
    })
    expect(lit.id).toBe('Art-Net')
    expect(lit.length).toBe(512)

    const blackout = blackoutButton(mainWindow)

    // Blackout on: the next frames go dark and stay dark.
    await blackout.click()
    artNet.clear()
    await artNet.waitForFrame((f) => isZero(f.data), { portAddress: UNIVERSE_1 })
    artNet.clear()
    await artNet.capture.waitForCount(10, { timeoutMs: 5_000 })
    const during = artNet.frames(UNIVERSE_1)
    expect(during.length).toBeGreaterThanOrEqual(10)
    expect(during.filter((f) => !isZero(f.data)).length, 'lit frames during blackout').toBe(0)

    // Blackout off: output comes back.
    await blackout.click()
    artNet.clear()
    await artNet.waitForFrame((f) => isLit(f.data), { portAddress: UNIVERSE_1 })

    consoleErrors.expectNone()
  })
})
