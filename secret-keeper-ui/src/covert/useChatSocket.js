import { useEffect, useRef, useState } from 'react'

// Thin WebSocket wrapper. Messages held in memory only - nothing touches
// localStorage/URL/history, so a lock/close leaves no chat trace.
//
// One socket, and no second one. It does not reconnect, on purpose: leaving the
// page is meant to end the chat (useCovert.js closes it after fifteen seconds
// away), and a socket that quietly came back would be the chat outliving that.
//
// So a socket that drops has to mean something, or the chat would sit there
// looking open with every send going nowhere. `onClosed` is called when the
// connection is lost while the chat is still on screen - the server went away,
// the network did, or a phone killed it in the background - and the chats pass
// their lock for it: back to the homepage, sign in again.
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
    let ours = false // true once we are the ones closing it
    wsRef.current = ws
    ws.onopen = () => setReady(true)
    ws.onmessage = (e) => onEvent(JSON.parse(e.data))
    ws.onclose = () => {
      setReady(false)
      if (!ours) onClosedRef.current?.()
    }
    return () => { ours = true; ws.close() }
    // onEvent is stable-by-ref from the caller (useCallback)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [token])

  const send = (obj) => {
    if (wsRef.current?.readyState === WebSocket.OPEN) wsRef.current.send(JSON.stringify(obj))
  }
  return { ready, send }
}
