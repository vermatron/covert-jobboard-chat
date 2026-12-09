import { useEffect, useRef, useState } from 'react'

// WebSocket wrapper that survives the phone putting the page to sleep.
// Messages held in memory only - nothing touches localStorage/URL/history, so
// a lock/close leaves no chat trace.
//
// Why it reconnects: when a phone backgrounds the browser it freezes the page,
// and the socket is dead by the time the page wakes (close code 1006) - five
// seconds is enough. This used to open one socket and never another, so coming
// straight back left a chat that looked open and did nothing: "connecting…",
// every send dropped on the floor, and the only way out was to lock and type
// the passcode again.
//
// What this must NOT do is keep a chat alive that should have closed. It
// cannot: it has no say in that. The lock decision is entirely useCovert.js's
// (the away and idle clocks), and locking unmounts the chat, which runs the
// cleanup below - the socket is closed and nothing here can open another.
// Reconnecting only ever happens for a chat that is still legitimately open.
//
// Three ways a dead socket is noticed:
//  - it closes while we are looking: retry with a short backoff.
//  - it closed while we were hidden: nothing is retried in the background (a
//    hidden page making requests is noise, and the phone would kill them
//    anyway). The moment the page is visible again, connect at once.
//  - it LOOKS open but is not. A socket killed with the page asleep does not
//    always get its close event. So on every return the open socket is asked
//    to prove itself: a ping the server answers with a pong. Anything at all
//    arriving counts; silence for PROBE_MS means it is a corpse, and it is
//    replaced.
//
// After a reconnect the server sends a guest her history again by itself (it
// does that on every connect), which also catches up anything that arrived
// while the socket was down. The admin has to re-open the thread it was
// looking at; that is what `onReconnect` is for.
const PROBE_MS = 4000
const RETRY_MAX_MS = 5000

export function useChatSocket(token, onEvent, onReconnect) {
  const wsRef = useRef(null)
  const [ready, setReady] = useState(false)
  // Latest callback without re-running the effect (which would drop the socket).
  const onReconnectRef = useRef(onReconnect)
  onReconnectRef.current = onReconnect

  useEffect(() => {
    if (!token) return
    const proto = location.protocol === 'https:' ? 'wss' : 'ws'
    let disposed = false
    let ws = null        // the socket we currently believe in
    let retry = null     // pending reconnect timer
    let probe = null     // pending "prove you are alive" timer
    let attempt = 0      // consecutive failed connects, for the backoff
    let opens = 0        // how many times a socket has opened

    const connect = () => {
      clearTimeout(retry); retry = null
      if (disposed) return
      const sock = new WebSocket(`${proto}://${location.host}/ws?token=${token}`)
      ws = sock
      wsRef.current = sock
      // Every handler checks it is still the current socket: a replaced one
      // can fire late, and must not flip state belonging to its successor.
      sock.onopen = () => {
        if (ws !== sock) return
        attempt = 0
        setReady(true)
        if (opens++ > 0) onReconnectRef.current?.()
      }
      sock.onmessage = (e) => {
        if (ws !== sock) return
        clearTimeout(probe); probe = null // it spoke, so it is alive
        const ev = JSON.parse(e.data)
        if (ev.type !== 'pong') onEvent(ev)
      }
      sock.onclose = () => {
        if (ws !== sock) return
        clearTimeout(probe); probe = null
        setReady(false)
        schedule()
      }
    }

    // Backoff: 0.5s, 1s, 2s, 4s, then every 5s. Never while hidden.
    const schedule = () => {
      if (disposed || retry || document.hidden) return
      retry = setTimeout(connect, Math.min(RETRY_MAX_MS, 500 * 2 ** attempt++))
    }

    // Give up on the current socket and open a fresh one now.
    const replace = () => {
      const old = ws
      ws = null
      setReady(false)
      try { old?.close() } catch { /* already gone */ }
      attempt = 0
      connect()
    }

    // Run on every return to the page.
    const check = () => {
      if (disposed || document.hidden) return
      if (!ws || ws.readyState === WebSocket.CLOSED || ws.readyState === WebSocket.CLOSING) {
        replace()
      } else if (ws.readyState === WebSocket.OPEN && !probe) {
        try { ws.send(JSON.stringify({ type: 'ping' })) } catch { return replace() }
        probe = setTimeout(() => { probe = null; replace() }, PROBE_MS)
      }
      // CONNECTING: already on its way; onopen/onclose will sort it out.
    }

    connect()
    // visibilitychange is the phone coming back to the tab; `resume` is the
    // page being thawed; `pageshow` covers a restore from the back/forward
    // cache; `online` is the network returning. They overlap, and check() is
    // safe to call as often as they fire.
    document.addEventListener('visibilitychange', check)
    document.addEventListener('resume', check)
    window.addEventListener('pageshow', check)
    window.addEventListener('online', check)

    return () => {
      disposed = true
      clearTimeout(retry)
      clearTimeout(probe)
      document.removeEventListener('visibilitychange', check)
      document.removeEventListener('resume', check)
      window.removeEventListener('pageshow', check)
      window.removeEventListener('online', check)
      const old = ws
      ws = null
      old?.close()
    }
    // onEvent is stable-by-ref from the caller (useCallback)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [token])

  // Returns whether it actually went out, so a caller can keep what the person
  // typed instead of clearing the box on a message that was never sent.
  const send = (obj) => {
    if (wsRef.current?.readyState !== WebSocket.OPEN) return false
    wsRef.current.send(JSON.stringify(obj))
    return true
  }
  return { ready, send }
}
