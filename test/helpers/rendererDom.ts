/**
 * jsdom gaps that renderer components trip over, plus pointer-drag helpers.
 *
 *   installDomStubs()                 // ResizeObserver (jsdom has none)
 *   const restore = mockElementRect({ left: 0, top: 0, width: 40, height: 200 })
 *   await dragPointer(user, el, { from: {y: 100}, to: {y: 0} })
 *
 * jsdom lays nothing out, so getBoundingClientRect() is all zeros and every
 * ratio-based control (SliderBase / useDragMapped) divides 0 by 0. Tests that
 * drag a slider must mock the rect first.
 */
import { fireEvent } from '@testing-library/react'
import { vi } from 'vitest'

export interface Rect {
  left: number
  top: number
  width: number
  height: number
}

/**
 * Plain (not vi.stubGlobal) so it also works from beforeAll: the config's
 * `unstubGlobals` would remove a stubbed global after the first test.
 */
function defineGlobal(name: string, value: unknown) {
  for (const target of [globalThis, window] as object[]) {
    Object.defineProperty(target, name, { configurable: true, writable: true, value })
  }
}

/** ResizeObserver, matchMedia and pointer-capture no-ops (jsdom implements none of them). */
export function installDomStubs() {
  if (typeof globalThis.ResizeObserver === 'undefined') {
    class FakeResizeObserver {
      observe() {}
      unobserve() {}
      disconnect() {}
    }
    defineGlobal('ResizeObserver', FakeResizeObserver)
  }
  // jsdom has no pointer capture; components call these on pointerdown.
  for (const name of ['setPointerCapture', 'releasePointerCapture'] as const) {
    if (typeof Element.prototype[name] !== 'function') {
      Object.defineProperty(Element.prototype, name, {
        configurable: true,
        writable: true,
        value: () => undefined,
      })
    }
  }
  if (typeof Element.prototype.hasPointerCapture !== 'function') {
    Object.defineProperty(Element.prototype, 'hasPointerCapture', {
      configurable: true,
      writable: true,
      value: () => false,
    })
  }
  if (typeof window.matchMedia !== 'function') {
    defineGlobal(
      'matchMedia',
      (query: string): MediaQueryList =>
        ({
          matches: false,
          media: query,
          onchange: null,
          addEventListener() {},
          removeEventListener() {},
          addListener() {},
          removeListener() {},
          dispatchEvent: () => false,
        }) as unknown as MediaQueryList
    )
  }
}

/**
 * Give every element the same layout box. Restored automatically after the
 * test (vitest `restoreMocks`).
 */
export function mockElementRect(rect: Rect) {
  return vi
    .spyOn(HTMLElement.prototype, 'getBoundingClientRect')
    .mockImplementation(
      () =>
        ({
          x: rect.left,
          y: rect.top,
          left: rect.left,
          top: rect.top,
          width: rect.width,
          height: rect.height,
          right: rect.left + rect.width,
          bottom: rect.top + rect.height,
          toJSON: () => ({}),
        }) as DOMRect
    )
}

export interface PointerPoint {
  x?: number
  y?: number
}

/** Pointer events as a touch/pen/mouse pointer would emit them. */
export function pointerInit(
  point: PointerPoint,
  pointerId = 1,
  extra: PointerEventInit = {}
): PointerEventInit {
  return {
    clientX: point.x ?? 0,
    clientY: point.y ?? 0,
    pointerId,
    button: 0,
    bubbles: true,
    cancelable: true,
    ...extra,
  }
}

export function pointerDown(el: Element, point: PointerPoint, pointerId = 1) {
  fireEvent.pointerDown(el, pointerInit(point, pointerId, { buttons: 1 }))
}

/** Move events go to document.body, where useDragMapped listens. */
export function pointerMove(point: PointerPoint, pointerId = 1, target: Element = document.body) {
  fireEvent.pointerMove(target, pointerInit(point, pointerId, { buttons: 1 }))
}

export function pointerUp(point: PointerPoint, pointerId = 1, target: Element = document.body) {
  fireEvent.pointerUp(target, pointerInit(point, pointerId))
}

export function pointerCancel(point: PointerPoint = {}, pointerId = 1, target: Element = document.body) {
  fireEvent.pointerCancel(target, pointerInit(point, pointerId))
}
