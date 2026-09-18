import { useEffect, useRef, useState } from 'react'
import { readSignal } from './signals'

// Two lamps in the footer's last row - blue on the left, pink on the right.
// Shared state, not per-visitor: one dot, one bit, and both people see the same
// thing. Tapping one records it on the server; the other person's page shows it
// the next time their tab comes forward.
//
// No authentication, on purpose. The lamps are for the moment before you would
// bother with a passcode - reach over, light one, and the other person knows
// you were thinking about them. Putting a passcode in front of that would make
// it a chat, and there is already a chat.
//
// Deliberately NOT a chat feature: nothing here imports from covert/, and the
// lamps work identically whether the chat has ever been opened. They are cover
// site furniture that happens to mean something to two people.

// Wire names. `c` is blue, `d` is pink - matching the x-c / x-d meta tags the
// same state arrives in. Nothing on the network says "lamp", "blue", or "pink".
const WIRE = { blue: 'c', pink: 'd' }

const PREFS_URL = '/api/prefs'

// Focus and visibilitychange both fire when a phone wakes to a backgrounded
// tab, and a desktop alt-tab can fire focus twice. One refresh is enough.
const REFRESH_DEBOUNCE_MS = 1500

function fromWire(d) {
  return { blue: d?.c === true, pink: d?.d === true }
}

// Initial state comes from the injected markup, so there is no request on load
// and no flash of two dark dots on a page where a lamp is lit.
function injected() {
  return { blue: readSignal('x-c'), pink: readSignal('x-d') }
}

// Colour per lamp. Lit is a bright dot plus a coloured halo and a slow breath
// (see `animate-glow` in tailwind.config.js) - the halo is what makes it read
// as a bulb rather than a bullet point, and what lets it be noticed from across
// a room without being large. Unlit is a mid-grey on the near-black footer:
// visible enough to find and tap, flat enough to pass as a separator dot.
const LIT = {
  blue: 'bg-sky-400 shadow-[0_0_10px_3px_rgba(56,189,248,0.65)] animate-glow',
  pink: 'bg-pink-400 shadow-[0_0_10px_3px_rgba(244,114,182,0.65)] animate-glow',
}
const UNLIT = 'bg-alibaba-gray-600'

function Lamp({ lamp, on, onTap }) {
  return (
    <button
      type="button"
      onClick={() => onTap(lamp)}
      // The tap target is the padding, not the dot: 44px square so a thumb
      // finds it on a phone, while the visible dot stays 10px. The negative
      // margin lets that square overlap the row's own padding, so the row is no
      // taller than the text it sits beside. (On a narrow phone the copyright
      // line itself wraps to two lines, because 88px of tap target has to come
      // from somewhere - it stays centred between the dots and reads fine.)
      className="-my-3 flex h-11 w-11 shrink-0 items-center justify-center rounded-full select-none touch-manipulation"
      style={{ WebkitTapHighlightColor: 'transparent' }}
      // No label, no title, no aria text. Same reflex as the hidden trigger in
      // Layout: a screen reader announcing "signal lamp, blue, on" would put in
      // the accessibility tree exactly what is being kept out of the markup.
      // These are decoration to everyone who is not looking for them, and the
      // cost is that they are decoration to assistive tech too.
      aria-hidden="true"
    >
      <span
        className={`block h-2.5 w-2.5 rounded-full transition-[background-color,box-shadow] duration-500 ${
          on ? LIT[lamp] : UNLIT
        }`}
      />
    </button>
  )
}

// Owns both lamps and lays out the footer's last row around whatever it is
// given (the copyright line, which carries its own hidden trigger and is none
// of this component's business). One component rather than two plus a hook, so
// the shared state has exactly one home.
export default function LampRow({ children }) {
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
        // endpoint does not exist, keeps showing the last known state instead
        // of blanking the dots.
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

  // Flip locally first so the dot responds to the finger, then let the server's
  // answer overwrite it. The request sends an explicit target rather than
  // "toggle", so two people tapping the same lamp at once both get the state
  // they asked for instead of cancelling each other out.
  const tap = (lamp) => {
    const next = !state[lamp]
    setState({ ...state, [lamp]: next })
    fetch(PREFS_URL, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ k: WIRE[lamp], v: next }),
    })
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => { if (d) setState(fromWire(d)) })
      // The optimistic flip stands. It is a lie until the next refresh
      // reconciles it, which is the friendlier failure: a dot that ignores your
      // tap looks broken, and nothing downstream depends on the two agreeing.
      .catch(() => {})
  }

  return (
    <div className="mx-auto flex max-w-7xl items-center justify-between gap-2 px-2 sm:px-6 lg:px-8">
      <Lamp lamp="blue" on={state.blue} onTap={tap} />
      <div className="min-w-0 flex-1 text-center">{children}</div>
      <Lamp lamp="pink" on={state.pink} onTap={tap} />
    </div>
  )
}
