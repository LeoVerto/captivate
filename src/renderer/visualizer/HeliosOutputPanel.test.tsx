/**
 * Helios laser output panel: what the operator sees when the Helios IPC fails.
 * In the shipped app every helios_* invoke rejects at the preload allow-list
 * (BUG-U7-03); after that is fixed, a main-side failure (device unplugged,
 * libusb error) rejects the same way. The panel's calls are fire-and-forget
 * (`void refresh()` on mount) or click handlers with `try/finally` and no
 * `catch`, so each failure is an unhandled promise rejection in the renderer.
 */
import { describe, expect, it } from 'vitest'
import { render, screen, fireEvent } from '@testing-library/react'
import { captureProcessErrors, flushIo } from 'test/helpers/processErrors'
import HeliosOutputPanel from './HeliosOutputPanel'

async function settle() {
  for (let i = 0; i < 5; i++) await flushIo()
}

describe('HeliosOutputPanel with failing Helios IPC', () => {
  // The preload-bridge fake rejects every helios_* invoke here (no handler),
  // like the shipped preload does today.
  it.fails('BUG-U7-12: a failing status / scan call leaves no unhandled rejection', async () => {
    const proc = captureProcessErrors()
    try {
      render(<HeliosOutputPanel />)
      await settle()
      fireEvent.click(screen.getByRole('button', { name: 'Scan' }))
      await settle()
      expect(proc.messages()).toEqual([])
    } finally {
      proc.restore()
    }
  })
})
