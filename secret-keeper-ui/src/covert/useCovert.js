import { useCallback, useEffect, useRef, useState } from 'react'

// Covert-access state machine. Views: 'cover' | 'passcode' | 'chat'.
// Token lives in a ref (memory only) — never localStorage/URL/cookie, so a tab
// close wipes it for free.
// Two grace timers, both cancellable by coming back:
//   AWAY_MS  — window blurred / tab hidden / minimized (2 min grace)
//   IDLE_MS  — window focused but no interaction (2 min)
// Tab close/unload locks immediately (nothing to grace).
//
// This is the AUTH lifetime, not the SESSION lifetime - the two are unrelated
// clocks. Here: 2 minutes, enforced client-side, and its effect is the overlay
// closing so you retype the passcode. Separately, store.js on the server keeps
// a thread resumable by nickname for 60 minutes. A guest can be locked out to
// the homepage many times an hour and still resume the same thread each time.
const IDLE_MS = 2 * 60 * 1000
const AWAY_MS = 2 * 60 * 1000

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

  const enter = useCallback((s) => {
    setSession(s)
    setView('chat')
  }, [])

  // Idle + backgrounding guards, active only while chat is open.
  useEffect(() => {
    if (view !== 'chat') return

    // Reset the idle countdown on any interaction.
    const bump = () => {
      clearTimeout(idleTimer.current)
      idleTimer.current = setTimeout(lock, IDLE_MS)
    }
    // Left the tab/window: start the away grace timer instead of locking now.
    const leave = () => {
      clearTimeout(awayTimer.current)
      awayTimer.current = setTimeout(lock, AWAY_MS)
    }
    // Came back within the grace window: cancel the away timer.
    const back = () => clearTimeout(awayTimer.current)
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

  return { view, session, openPasscode, enter, lock, setSession }
}
