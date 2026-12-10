import { useCallback, useEffect, useRef, useState } from 'react'

// Covert-access state machine. Views: 'cover' | 'passcode' | 'chat'.
// Token lives in a ref (memory only) — never localStorage/URL/cookie, so a tab
// close wipes it for free.
// Two grace timers, both cancellable by coming back:
//   AWAY_MS  — window blurred / tab hidden / minimized (2 min grace)
//   IDLE_MS  — window focused but no interaction (2 min)
// Tab close/unload locks immediately (nothing to grace).
// A live video call holds the idle clock (see keepAlive below), never the away one.
//
// This is the AUTH lifetime, not the SESSION lifetime - the two are unrelated
// clocks. Here: 2 minutes, enforced client-side, and its effect is the overlay
// closing so you retype the passcode. Separately, store.js on the server keeps
// a thread resumable by nickname for 1 day. A guest can be locked out to
// the homepage many times an hour and still resume the same thread each time.
const IDLE_MS = 2 * 60 * 1000
const AWAY_MS = 2 * 60 * 1000

export function useCovert() {
  const [view, setView] = useState('cover')
  const [session, setSession] = useState(null) // {token, sessionId, role, nickname}
  const idleTimer = useRef(null)
  const awayTimer = useRef(null)
  const bumpRef = useRef(null) // the live idle-reset, while the chat is open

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
    //
    // The moment of leaving is kept as well as the timer, because the timer
    // alone cannot be trusted on a phone. A backgrounded browser gets frozen,
    // and a frozen page runs no timers: the two minutes can pass, and many
    // more, without `lock` ever being called. Coming back then fired `back`,
    // which cancelled the overdue timer - and a chat that had been away for
    // an hour was simply open again. The clock time is the one thing a freeze
    // cannot stop, so that is what `back` goes by.
    //
    // First leave wins: blur and visibilitychange usually both fire for one
    // departure, and a second one must not push the start time later.
    let awaySince = null
    const leave = () => {
      if (awaySince === null) awaySince = Date.now()
      clearTimeout(awayTimer.current)
      awayTimer.current = setTimeout(lock, AWAY_MS)
    }
    // Came back. Within the grace window: cancel the away timer. Past it:
    // lock now, whatever the timer managed to do while the page was asleep.
    const back = () => {
      clearTimeout(awayTimer.current)
      const since = awaySince
      awaySince = null
      if (since !== null && Date.now() - since >= AWAY_MS) lock()
    }
    const onVisibility = () => (document.hidden ? leave() : back())

    bump()
    bumpRef.current = bump
    const evs = ['mousemove', 'mousedown', 'keydown', 'touchstart', 'scroll']
    evs.forEach((e) => window.addEventListener(e, bump, { passive: true }))
    document.addEventListener('visibilitychange', onVisibility)
    window.addEventListener('blur', leave)
    window.addEventListener('focus', back)
    window.addEventListener('beforeunload', lock) // tab close: immediate

    return () => {
      bumpRef.current = null
      clearTimeout(idleTimer.current)
      clearTimeout(awayTimer.current)
      evs.forEach((e) => window.removeEventListener(e, bump))
      document.removeEventListener('visibilitychange', onVisibility)
      window.removeEventListener('blur', leave)
      window.removeEventListener('focus', back)
      window.removeEventListener('beforeunload', lock)
    }
  }, [view, lock])

  // Counts as an interaction for the IDLE clock only. A video call is watched,
  // not touched, so call.jsx calls this every few seconds while a call is truly
  // live. It is a pulse rather than a "do not lock" switch on purpose: if the
  // call drops, hangs, or its component dies, the pulses simply stop and the two
  // minutes run out as usual. Nothing can be left switched on.
  //
  // The AWAY clock is deliberately out of its reach. Leaving the tab still locks
  // in two minutes, call or no call.
  const keepAlive = useCallback(() => bumpRef.current?.(), [])

  return { view, session, openPasscode, enter, lock, setSession, keepAlive }
}
