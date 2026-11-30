/**
 * Small, stable UI queries shared by specs. Prefer titles / aria-labels /
 * data-tour attributes that the app already exposes over styled-component
 * class names (those are hashed per build).
 */
import fs from 'node:fs'
import type { Locator, Page } from 'playwright/test'

export const BLACKOUT_BUTTON_TITLE = 'Blackout all output (MIDI-assignable)'

export function blackoutButton(page: Page): Locator {
  return page.getByTitle(BLACKOUT_BUTTON_TITLE)
}

/** The "Light Scenes" panel (Modulation page). */
export function lightScenesPanel(page: Page): Locator {
  return page.locator('[data-tour="tour-light-scenes"]')
}

/** One row per light scene (hello-pangea/dnd draggables). */
export function lightSceneRows(page: Page): Locator {
  return lightScenesPanel(page).locator('[data-rfd-draggable-id]')
}

/**
 * Light scene names in list order. The active row renders its name in an
 * <input>; the others as text after the row number.
 */
export async function lightSceneNames(page: Page): Promise<string[]> {
  return lightSceneRows(page).evaluateAll((rows) =>
    rows.map((row) => {
      const input = row.querySelector('input')
      if (input) return input.value
      const lines = (row as HTMLElement).innerText
        .split('\n')
        .map((l) => l.trim())
        .filter(Boolean)
      // lines[0] is the 1-based row number.
      return lines[1] ?? ''
    })
  )
}

/** Light scene names stored in a `.cap` file, in order. */
export function lightSceneNamesInFile(capPath: string): string[] {
  const save = JSON.parse(fs.readFileSync(capPath, 'utf8'))
  const light = save.state.light as { ids: string[]; byId: Record<string, { name: string }> }
  return light.ids.map((id) => light.byId[id].name)
}

/** Status-bar Undo / Redo buttons (StatusBar → UndoRedo; they have no title of their own). */
export function undoButton(page: Page): Locator {
  return page.locator('[data-tour="tour-save-load"] button').nth(2)
}

export function redoButton(page: Page): Locator {
  return page.locator('[data-tour="tour-save-load"] button').nth(3)
}

export const MASTER_SLIDER_TITLE = 'Master output intensity'

/** Set the master fader by clicking its track at `level` (0..1, bottom to top). */
export async function clickMasterLevel(page: Page, level: number): Promise<void> {
  const slider = page.getByTitle(MASTER_SLIDER_TITLE, { exact: true })
  const box = await slider.boundingBox()
  if (!box) throw new Error('master slider not visible')
  await slider.click({ position: { x: box.width / 2, y: box.height * (1 - level) } })
}

/**
 * The EMERGENCY STOP button on the Atmospherics page. Its label changes while
 * latched, and then the status bar shows a second "EMERGENCY STOP ACTIVE …"
 * element with role=button (a div), so match only real <button>s.
 */
export function emergencyStopButton(page: Page): Locator {
  return page.locator('button').filter({ hasText: /EMERGENCY STOP/ })
}
