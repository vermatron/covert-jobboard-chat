import { useEffect, useRef, useState } from 'react'

// The phone keyboard, in one place.
//
// `position: fixed; inset: 0` is sized against the LAYOUT viewport, and the
// layout viewport does not shrink when the software keyboard opens - only the
// VISUAL viewport does. So on a phone the chat overlay stayed 844px tall with
// 320px of it behind the keyboard, Safari scrolled the document to drag the
// focused field into view, and because a fixed element travels with the layout
// viewport the whole overlay slid up and left a band of the cover job board
// visible above the keyboard. The composer was down there too, off screen.
//
// visualViewport is the only API that reports the keyboard, so the overlay is
// measured against it instead of against `inset-0`.
function read() {
  const vv = window.visualViewport
  if (!vv) return { height: null, top: 0, keyboard: false }
  return {
    height: vv.height,
    top: vv.offsetTop,
    // Pinch-zoom also shrinks the visual viewport, so scale has to be in it:
    // zoomed in is not the same situation as a keyboard being up.
    keyboard: vv.scale <= 1.01 && window.innerHeight - vv.height > 120,
  }
}

// Subscribes to the visual viewport. `scroll` matters as much as `resize`: iOS
// fires it while the keyboard animates in and the offset settles.
export function useVisualViewport() {
  const [vp, setVp] = useState(read)
  useEffect(() => {
    const vv = window.visualViewport
    if (!vv) return
    const update = () => setVp(read())
    update() // the keyboard can already be up on a re-mount
    vv.addEventListener('resize', update)
    vv.addEventListener('scroll', update)
    return () => {
      vv.removeEventListener('resize', update)
      vv.removeEventListener('scroll', update)
    }
  }, [])
  return vp
}

// Stops the document behind an overlay from scrolling, for as long as the
// overlay is mounted, and hands the scroll position back on close.
export function useBodyLock() {
  // Read during render, which is before React commits anything and therefore
  // before any field can be focused. Focus happens during the commit, and a
  // browser chasing a focused field scrolls the document - read in the effect,
  // this would save wherever the browser had landed and hand the cover site
  // back to that spot on close instead of to where the reader was.
  const startY = useRef(window.scrollY)

  useEffect(() => {
    const html = document.documentElement
    const body = document.body
    const prev = {
      overflow: body.style.overflow, position: body.style.position,
      top: body.style.top, left: body.style.left, right: body.style.right,
      htmlOverflow: html.style.overflow,
    }
    const y = startY.current
    // `overflow: hidden` is not enough on its own, and neither is `clip`: the
    // root keeps a scroll container the browser is free to move even when the
    // user cannot, and Safari's chase-the-focused-field scroll is exactly that
    // kind. Measured in Chrome with `overflow: clip` on the root: a programmatic
    // scroll to 400px still took. Pinning the body collapses the document to one
    // screen, so there is no scroll position left to move.
    //
    // The chat overlay is itself `position: fixed`, so it is laid out against
    // the viewport and does not care that its ancestor moved.
    html.style.overflow = 'hidden'
    body.style.overflow = 'hidden'
    body.style.position = 'fixed'
    body.style.top = `-${y}px`
    body.style.left = '0'
    body.style.right = '0'
    return () => {
      html.style.overflow = prev.htmlOverflow
      body.style.overflow = prev.overflow
      body.style.position = prev.position
      body.style.top = prev.top
      body.style.left = prev.left
      body.style.right = prev.right
      // Hand the cover site back the scroll position it had. Not a navigation:
      // the URL is untouched, which is the whole point of this app.
      window.scrollTo(0, y)
    }
  }, [])
}

// For a chat overlay: the geometry to pin it to the visible area, plus a lock on
// the document scroll for as long as the chat is mounted.
//
// The lock is half the fix. Sizing the overlay to the visual viewport keeps the
// composer above the keyboard, but Safari will still scroll the document under
// the overlay - and that scroll is what opens the gap. With the document unable
// to scroll and the focused field already visible, it has no reason to try.
export function useChatViewport() {
  const vp = useVisualViewport()
  useBodyLock()

  // No visualViewport (an old browser): fall back to whatever `inset-0` does,
  // which is what shipped before and is correct on a desktop.
  if (vp.height == null) return { style: undefined, keyboard: false }
  return {
    style: { top: `${vp.top}px`, height: `${vp.height}px`, bottom: 'auto' },
    keyboard: vp.keyboard,
  }
}
