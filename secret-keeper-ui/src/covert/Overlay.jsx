import { useLayoutEffect, useRef } from 'react'
import { createPortal } from 'react-dom'

// The frame for the two small cards that open over the cover site (the sign-in
// card and the note box): a dimmed backdrop and a place for the card.
//
// What matters here is what the card is NOT inside. On an iPhone the text
// caret of a field that sits in a `position: fixed` layer is drawn by the
// system from where it believes that layer is, and with the address bar
// collapsed (it always is: the way in is at the bottom of the page) that belief
// is off by about the height of the bar. The caret showed up one row below the
// field it belonged to, and taps could land as far off. Sizing the layer, or
// keeping it still, did not help - the layer being fixed was the problem.
//
// So nothing above the card is fixed, transformed or filtered:
//
//  - The card is rendered straight into <body>, outside the app's root, in an
//    ordinary absolutely positioned box at the top of the document.
//  - The cover site is what gets pinned instead: #root is fixed in place at the
//    scroll position it had, so it stays put behind the card and the document
//    is left one card tall, with nothing to scroll.
//  - The dimming and the blur are a sibling of the card's box, not an ancestor.
//    That one is fixed, and may be: it holds no field.
//
// On close everything is handed back, scroll position included. Not a
// navigation: the URL is untouched.
export default function Overlay({ onClose, children }) {
  // Read during render, before React commits and before an autoFocus field
  // can make the browser scroll to it.
  const startY = useRef(window.scrollY)

  // Layout effect: the pin has to be in before the first paint, or the cover
  // site is seen jumping to the top for a frame.
  useLayoutEffect(() => {
    const root = document.getElementById('root')
    if (!root) return
    const y = startY.current
    const s = root.style
    const prev = { position: s.position, top: s.top, left: s.left, right: s.right }
    s.position = 'fixed'
    s.top = `-${y}px`
    s.left = '0'
    s.right = '0'
    window.scrollTo(0, 0)
    return () => {
      s.position = prev.position
      s.top = prev.top
      s.left = prev.left
      s.right = prev.right
      window.scrollTo(0, y)
    }
  }, [])

  return createPortal(
    <>
      <div className="fixed inset-0 z-50 bg-black/70 backdrop-blur-sm" onClick={onClose} />
      {/* Near the top on a phone, clear of the keyboard without following it.
          Centred from the sm breakpoint up, where there is no keyboard. */}
      <div
        className="absolute inset-x-0 top-0 z-50 flex items-start justify-center pb-4 pt-[min(3vh,1.5rem)] sm:min-h-screen sm:items-center sm:pt-4"
        onClick={(e) => { if (e.target === e.currentTarget) onClose() }}
      >
        {children}
      </div>
    </>,
    document.body,
  )
}
