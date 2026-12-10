import { useCallback, useEffect, useRef, useState } from 'react'
import { awayHeld, idleHeld, onAwayFree, onIdleFree } from './awayHold.js'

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
//              Not counted while the chat itself has the person busy - a
//              recording in progress, the camera or photo picker the attach
//              button opened (awayHold.js). Screen lock, minimise and app
//              switch are fifteen seconds, recording or not.
//   IDLE_MS  - window focused but no interaction (2 min). Locks, no reload.
//              Does not run while a voice or video note is being recorded,
//              uploaded or played (awayHold.js): those outlast two minutes
//              with nobody touching the screen.
// Tab close/unload locks immediately (nothing to grace).
//
// This is the AUTH lifetime, not the SESSION lifetime - the two are unrelated
// clocks. Here: seconds to minutes, enforced client-side, and its effect is the
// overlay closing so you retype the passcode (after a reload, when it was the
// away clock). Separately, store.js on the server keeps
// a thread resumable by nickname for 1 day. A guest can be locked out to
// the homepage many times an hour and still resume the same thread each time.
const IDLE_MS = 2 * 60 * 1000
const AWAY_MS = 15 * 1000

export function useCovert() {
  const [view, setView] = useState('cover')
  const [session, setSession] = useState(null) // {token, sessionId, role, nickname}
  const idleTimer = useRef(null)
  const awayTimer = useRef(null)
  const awaySince = useRef(null) // when the page was left, or null while it is in front

  // Reset to cover and discard the in-memory token.
  const lock = useCallback(() => {
    setSession(null)
    setView('cover')
  }, [])

  // Away for too long: close everything and load the homepage afresh. The
  // lock comes first so the chat (and its socket) is gone even if the reload
  // is slow or the page is frozen before it happens.
  const gone = useCallback(() => {
    lock()
    window.location.replace('/')
  }, [lock])

  // The chat's connection was lost (see useChatSocket). On its own that is a
  // lock: the server may be the thing that went away, and reloading a site
  // that is not answering would swap the job board for a browser error page.
  // But a phone waking from the background often reports the dead socket
  // BEFORE it reports that the page is visible again - and a plain lock there
  // would tear down the listeners that were about to notice the fifteen
  // seconds had passed. So the same clock is read here.
  const dropped = useCallback(() => {
    const since = awaySince.current
    if (since !== null && !awayHeld() && Date.now() - since >= AWAY_MS) gone()
    else lock()
  }, [gone, lock])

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
      // Held: look again in two minutes rather than lock on someone who is
      // in the middle of a recording.
      idleTimer.current = setTimeout(() => (idleHeld() ? bump() : lock()), IDLE_MS)
    }
    // The recording or the playback ended: two minutes from now, not from the
    // tap that started it.
    const offIdle = onIdleFree(bump)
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
    awaySince.current = null
    //
    // While something holds the clock (awayHold.js: a recording, the camera
    // or photo picker the attach button opened) the time is not counted at
    // all. The fifteen seconds start when the hold is let go, if the page is
    // still away then - so a phone locked in the middle of a recording, which
    // stops the recording, is fifteen seconds from that moment like any other.
    const arm = () => {
      clearTimeout(awayTimer.current)
      if (awayHeld()) return
      // Counted from the first leave, not from this call: blur followed by
      // the tab hiding ten seconds later is one absence, not a fresh start.
      const left = AWAY_MS - (Date.now() - awaySince.current)
      awayTimer.current = setTimeout(gone, Math.max(0, left))
    }
    const leave = () => {
      if (awaySince.current === null) awaySince.current = Date.now()
      arm()
    }
    // Came back. Inside the limit, or held: carry on. Past it: gone, whatever
    // the timer did or did not manage while the page was asleep.
    const back = () => {
      clearTimeout(awayTimer.current)
      const since = awaySince.current
      awaySince.current = null
      if (since !== null && !awayHeld() && Date.now() - since >= AWAY_MS) gone()
    }
    // The last hold was let go while away: the absence starts counting now.
    const offFree = onAwayFree(() => {
      if (awaySince.current === null) return
      awaySince.current = Date.now()
      arm()
    })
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
      offFree()
      offIdle()
      evs.forEach((e) => window.removeEventListener(e, bump))
      document.removeEventListener('visibilitychange', onVisibility)
      window.removeEventListener('blur', leave)
      window.removeEventListener('focus', back)
      window.removeEventListener('beforeunload', lock)
    }
  }, [view, lock, gone])

  return { view, session, openPasscode, openNote, enter, lock, setSession, dropped }
}
