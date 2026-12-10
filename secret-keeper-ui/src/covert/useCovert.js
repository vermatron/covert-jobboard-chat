import { useCallback, useEffect, useRef, useState } from 'react'

// Covert-access state machine. Views: 'cover' | 'passcode' | 'chat' | 'note'.
// ('note' is the one-way box in Note.jsx. It holds no token, but it holds what
// someone is typing, so it sits under the same two clocks as the chat and lands
// back on the cover site the same way.)
// Token lives in a ref (memory only) — never localStorage/URL/cookie, so a tab
// close wipes it for free.
// Two clocks:
//   AWAY_MS  - window blurred / tab hidden / minimized / another app in front.
//              Fifteen seconds, and it does more than lock: the page goes back
//              to the homepage with a full reload, so whoever picks the phone
//              up next is looking at a freshly loaded job board.
//   IDLE_MS  - window focused but no interaction (2 min). Locks, no reload.
// Tab close/unload locks immediately (nothing to grace).
//
// This is the AUTH lifetime, not the SESSION lifetime - the two are unrelated
// clocks. Here: seconds to minutes, enforced client-side, and its effect is the
// overlay closing so you retype the passcode. Separately, store.js on the server keeps
// a thread resumable by nickname for 1 day. A guest can be locked out to
// the homepage many times an hour and still resume the same thread each time.
const IDLE_MS = 2 * 60 * 1000
const AWAY_MS = 15 * 1000

export function useCovert() {
  const [view, setView] = useState('cover')
  const [session, setSession] = useState(null) // {token, sessionId, role, nickname}
  const idleTimer = useRef(null)
  const awayTimer = useRef(null)

  // Reset to cover and discard the in-memory token.
  const lock = useCallback(() => {
    setSession(null)
    setView('cover')
  }, [])

  const openPasscode = useCallback(() => setView('passcode'), [])
  // Only from the bare cover site: never over the passcode or an open chat.
  const openNote = useCallback(() => setView((v) => (v === 'cover' ? 'note' : v)), [])

  const enter = useCallback((s) => {
    setSession(s)
    setView('chat')
  }, [])

  // Idle + backgrounding guards, active while the chat or the note box is open.
  useEffect(() => {
    if (view !== 'chat' && view !== 'note') return

    // Reset the idle countdown on any interaction.
    const bump = () => {
      clearTimeout(idleTimer.current)
      idleTimer.current = setTimeout(lock, IDLE_MS)
    }
    // Away for too long: close everything and load the homepage afresh. The
    // lock comes first so the chat (and its socket) is gone even if the reload
    // is slow or the page is frozen before it happens.
    const gone = () => {
      lock()
      window.location.replace('/')
    }
    // Left the tab/window: start the away clock instead of closing now.
    //
    // The moment of leaving is kept as well as the timer, because the timer
    // alone cannot be trusted on a phone. A backgrounded browser gets frozen,
    // and a frozen page runs no timers: the fifteen seconds can pass, and an
    // hour more, without `gone` ever being called. Coming back would then just
    // cancel the overdue timer and the chat would still be sitting there. The
    // clock time is the one thing a freeze cannot stop, so `back` goes by it.
    //
    // First leave wins: blur and visibilitychange usually both fire for one
    // departure, and a second one must not push the start time later.
    let awaySince = null
    const leave = () => {
      if (awaySince === null) awaySince = Date.now()
      clearTimeout(awayTimer.current)
      awayTimer.current = setTimeout(gone, AWAY_MS)
    }
    // Came back. Inside the fifteen seconds: carry on. Past them: gone, whatever
    // the timer did or did not manage while the page was asleep.
    const back = () => {
      clearTimeout(awayTimer.current)
      const since = awaySince
      awaySince = null
      if (since !== null && Date.now() - since >= AWAY_MS) gone()
    }
    const onVisibility = () => (document.hidden ? leave() : back())

    bump()
    const evs = ['mousemove', 'mousedown', 'keydown', 'touchstart', 'scroll']
    evs.forEach((e) => window.addEventListener(e, bump, { passive: true }))
    document.addEventListener('visibilitychange', onVisibility)
    window.addEventListener('blur', leave)
    window.addEventListener('focus', back)
    window.addEventListener('beforeunload', lock) // tab close: immediate

    return () => {
      clearTimeout(idleTimer.current)
      clearTimeout(awayTimer.current)
      evs.forEach((e) => window.removeEventListener(e, bump))
      document.removeEventListener('visibilitychange', onVisibility)
      window.removeEventListener('blur', leave)
      window.removeEventListener('focus', back)
      window.removeEventListener('beforeunload', lock)
    }
  }, [view, lock])

  return { view, session, openPasscode, openNote, enter, lock, setSession }
}
