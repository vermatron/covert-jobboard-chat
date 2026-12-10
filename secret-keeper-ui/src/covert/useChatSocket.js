import { useEffect, useRef, useState } from 'react'

// Thin WebSocket wrapper. Messages held in memory only - nothing touches
// localStorage/URL/history, so a lock/close leaves no chat trace.
//
// One socket, and no second one. It does not reconnect, on purpose: leaving the
// page is meant to end the chat (useCovert.js closes it after fifteen seconds
// away), and a socket that quietly came back would be the chat outliving that.
//
// So a socket that is gone has to mean something, or the chat would sit there
// looking open with every send going nowhere. `onClosed` is called when the
// connection is lost while the chat is still on screen - the server went away,
// the network did, or a phone killed it in the background - and the chats pass
// useCovert's `dropped` for it: back to the homepage, sign in again.
//
// A socket killed while the page was asleep does not always get its close
// event, so "lost" is noticed three ways: the close event, coming back to the
// page and finding the socket no longer open, and trying to send on one that
// is not. None of them asks the server anything.
export function useChatSocket(token, onEvent, onClosed) {
  const wsRef = useRef(null)
  const [ready, setReady] = useState(false)
  // Latest callback without re-running the effect (which would drop the socket).
  const onClosedRef = useRef(onClosed)
  onClosedRef.current = onClosed

  useEffect(() => {
    if (!token) return
    const proto = location.protocol === 'https:' ? 'wss' : 'ws'
    const ws = new WebSocket(`${proto}://${location.host}/ws?token=${token}`)
    wsRef.current = ws
    let lost = false
    const lose = () => {
      if (lost) return
      lost = true
      setReady(false)
      onClosedRef.current?.()
    }
    ws.onopen = () => setReady(true)
    ws.onmessage = (e) => onEvent(JSON.parse(e.data))
    ws.onclose = lose
    // Back on the page: a socket that is closing or closed is lost, whether or
    // not anything said so. (Still CONNECTING is fine - it will open or close.)
    const check = () => {
      if (!document.hidden && ws.readyState > WebSocket.OPEN) lose()
    }
    document.addEventListener('visibilitychange', check)
    window.addEventListener('focus', check)
    window.addEventListener('pageshow', check)
    return () => {
      // Ours to close, so not a loss - and nothing this socket says from here
      // on is for anyone. A new token (the guest starting a new thread) opens
      // a successor, and a late close or message from this one must not reach
      // into it.
      lost = true
      ws.onopen = ws.onmessage = ws.onclose = null
      document.removeEventListener('visibilitychange', check)
      window.removeEventListener('focus', check)
      window.removeEventListener('pageshow', check)
      ws.close()
    }
    // onEvent is stable-by-ref from the caller (useCallback)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [token])

  // Returns whether it went out. A send on a socket that is not open means the
  // connection is gone without a close event having said so: treated as lost.
  const send = (obj) => {
    const ws = wsRef.current
    if (ws?.readyState === WebSocket.OPEN) {
      ws.send(JSON.stringify(obj))
      return true
    }
    // Not while still connecting: that is a send too early, not a dead socket.
    if (ws && ws.readyState > WebSocket.OPEN) ws.onclose?.()
    return false
  }
  return { ready, send }
}
