// Three taps inside 1.2 seconds, then whatever is behind the dot opens.
//
// Two places use it: the cover site's footer copyright dot, which opens the
// passcode, and the admin thread header's dot, which opens the history panel.
// One implementation rather than two, because the gesture has to feel identical -
// a second dot with its own slightly different window reads as a broken dot, and
// the whole point of a hidden control is that the person who knows it works it
// without thinking.
//
// Deliberately not a double tap: a double tap is something a phone does on its
// own, on a word, on a zoom. Three is past the reach of an accident.
import { useRef } from 'react'

export const TAP_WINDOW_MS = 1200

// Returns an onClick handler. Taps land in a run while each is inside the window
// of the last; a slower tap starts the run over rather than adding to it.
export function useTripleTap(onTriggered, { taps = 3, windowMs = TAP_WINDOW_MS } = {}) {
  const run = useRef({ n: 0, at: 0 })
  return () => {
    const now = Date.now()
    run.current.n = now - run.current.at < windowMs ? run.current.n + 1 : 1
    run.current.at = now
    if (run.current.n >= taps) {
      run.current.n = 0
      onTriggered()
    }
  }
}
