import { useEffect, useRef, useState } from 'react'

// Thin WebSocket wrapper. Messages held in memory only — nothing touches
// localStorage/URL/history, so a lock/close leaves no chat trace.
export function useChatSocket(token, onEvent) {
  const wsRef = useRef(null)
  const [ready, setReady] = useState(false)

  useEffect(() => {
    if (!token) return
    const proto = location.protocol === 'https:' ? 'wss' : 'ws'
    const ws = new WebSocket(`${proto}://${location.host}/ws?token=${token}`)
    wsRef.current = ws
    ws.onopen = () => setReady(true)
    ws.onmessage = (e) => onEvent(JSON.parse(e.data))
    ws.onclose = () => setReady(false)
    return () => ws.close()
    // onEvent is stable-by-ref from the caller (useCallback)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [token])

  const send = (obj) => {
    if (wsRef.current?.readyState === WebSocket.OPEN) wsRef.current.send(JSON.stringify(obj))
  }
  return { ready, send }
}
