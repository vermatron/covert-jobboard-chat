import { useEffect, useRef, useState } from 'react'
import { readSignal } from './signals'

// The shared bits behind the cover site's furniture: the two footer lamps and
// the red header. Global, not per-visitor - everyone sees the same state, and
// anyone can change it with no passcode. See server/lamps.js.
//
// Wire names: `c` is blue, `d` is pink, `e` is the red header - matching the
// x-c / x-d / x-e meta tags the same state arrives in. Nothing on the network
// says "lamp", "blue", "pink" or "red".
const WIRE = { blue: 'c', pink: 'd', red: 'e' }

const PREFS_URL = '/api/prefs'

// Focus and visibilitychange both fire when a phone wakes to a backgrounded
// tab, and a desktop alt-tab can fire focus twice. One refresh is enough.
const REFRESH_DEBOUNCE_MS = 1500

function fromWire(d) {
  return { blue: d?.c === true, pink: d?.d === true, red: d?.e === true }
}

// Initial state comes from the injected markup, so there is no request on load
// and no flash of a white header (or two dark dots) on a page where a bit is set.
function injected() {
  return { blue: readSignal('x-c'), pink: readSignal('x-d'), red: readSignal('x-e') }
}

// Returns [state, toggle]. Call it once (Layout does) and hand the pieces down,
// so the header and the footer can never disagree.
export function usePrefs() {
  const [state, setState] = useState(injected)
  const lastRefresh = useRef(0)

  // Refresh when the tab comes forward. No timer and no poll: a page nobody is
  // looking at does not ask, which keeps the cover site free of the periodic
  // background chatter a plain job board would never make. The trade is that a
  // page left open and untouched goes stale until it is touched again.
  useEffect(() => {
    let alive = true
    const refresh = () => {
      if (document.hidden) return
      const now = Date.now()
      if (now - lastRefresh.current < REFRESH_DEBOUNCE_MS) return
      lastRefresh.current = now
      fetch(PREFS_URL)
        .then((r) => (r.ok ? r.json() : null))
        // Fail quiet: an offline phone, or the vite dev server where this
        // endpoint does not exist, keeps showing the last known state.
        .then((d) => { if (alive && d) setState(fromWire(d)) })
        .catch(() => {})
    }
    window.addEventListener('focus', refresh)
    document.addEventListener('visibilitychange', refresh)
    return () => {
      alive = false
      window.removeEventListener('focus', refresh)
      document.removeEventListener('visibilitychange', refresh)
    }
  }, [])

  // Flip locally first so the page responds to the finger, then let the
  // server's answer overwrite it. The request sends an explicit target rather
  // than "toggle", so two people flipping the same bit at once both get the
  // state they asked for instead of cancelling each other out.
  const toggle = (key) => {
    const next = !state[key]
    setState((s) => ({ ...s, [key]: next }))
    fetch(PREFS_URL, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ k: WIRE[key], v: next }),
    })
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => { if (d) setState(fromWire(d)) })
      // The optimistic flip stands until the next refresh reconciles it.
      .catch(() => {})
  }

  return [state, toggle]
}

// One-shot keys on the same endpoint: nothing to hold, nothing to render. Two
// of the job list's filter chips send one on a double tap (see JobList.jsx and
// "Cover taps" in server/index.js). Fire and forget - the answer is the same
// whatever the server did with it, so there is nothing here to learn from it.
export function sendOnce(k) {
  fetch(PREFS_URL, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ k, v: true }),
  }).catch(() => {})
}
