import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'

// The open thread as a paged list, shared by GuestChat and AdminInbox for the
// same reason MessageBubble is shared: two hand-kept copies of the scroll rules
// would drift, and scroll is the part of a chat people notice first.
//
// The server hands over the newest window of a thread (`history`), older pages
// on request (`older`), single changed messages (`update`), and live arrivals
// (`message`). What each one does to the scroll position is the whole design:
//
//   - history, first load   -> jump to the bottom, no animation
//   - history, again        -> keep any older pages already loaded; follow to
//                              the bottom only if something new arrived
//   - message               -> smooth-scroll to the bottom
//   - older                 -> prepend and keep the reader exactly where they
//                              were, so loading earlier never yanks the view
//   - update                -> replace in place, no scroll. Reacting to an old
//                              message used to fling you to the bottom.
//
// Scroll intent is recorded in a ref when the event arrives and applied in a
// layout effect after React renders, before paint, so a prepend never flashes
// at the wrong offset.

const FLASH_MS = 1400

// `also` is anything else rendered in the same scroll whose growth should be
// anchored the same way - the guest's unlocked past threads, paged in above her
// live one. Pass a value that changes identity when it changes.
export function useThread({ also } = {}) {
  const [messages, setMessages] = useState([])
  const [hasMore, setHasMore] = useState(false)
  const [highlightId, setHighlightId] = useState(null) // flashed after a quote jump
  const listRef = useRef(null) // the scrolling container
  const endRef = useRef(null) // sentinel after the last bubble
  const rendered = useRef([]) // messages as last painted, for event-time decisions
  const scrollIntent = useRef(null) // 'bottom' | 'instant' | { height, top } | null
  const loading = useRef(false) // one older request in flight at a time
  const pendingJump = useRef(null) // quote target we paged back to reach
  const flashTimer = useRef(null)

  const flash = useCallback((id) => {
    document.getElementById(`m-${id}`)?.scrollIntoView({ behavior: 'smooth', block: 'center' })
    setHighlightId(id)
    clearTimeout(flashTimer.current)
    flashTimer.current = setTimeout(() => setHighlightId(null), FLASH_MS)
  }, [])

  useLayoutEffect(() => {
    rendered.current = messages
    const intent = scrollIntent.current
    scrollIntent.current = null
    const el = listRef.current
    // The container's own bottom, not the sentinel: the sentinel sits inside
    // the list's padding, so aligning it would stop a padding's width short.
    if (intent === 'instant' && el) el.scrollTop = el.scrollHeight
    else if (intent === 'bottom') endRef.current?.scrollIntoView({ behavior: 'smooth', block: 'nearest' })
    else if (intent && el) el.scrollTop = el.scrollHeight - intent.height + intent.top
  }, [messages, also])

  // Runs after the layout effect above, so a jump target that just arrived in
  // an older page is in the document and already offset correctly.
  useEffect(() => {
    const id = pendingJump.current
    if (id && document.getElementById(`m-${id}`)) {
      pendingJump.current = null
      flash(id)
    }
  }, [messages, flash])

  useEffect(() => () => clearTimeout(flashTimer.current), []) // no stray flash after unmount

  const onHistory = useCallback((ev) => {
    const prev = rendered.current
    const incoming = ev.messages || []
    // Overlap means this is the same thread re-sent (the curated switch rides
    // history): keep what the reader paged back through. No overlap means a
    // different thread or a first load: replace outright.
    const at = incoming.length ? prev.findIndex((m) => m.id === incoming[0].id) : -1
    if (at >= 0) {
      const lastPrev = prev[prev.length - 1]?.id
      const lastNew = incoming[incoming.length - 1]?.id
      if (lastPrev !== lastNew) scrollIntent.current = 'bottom'
      setMessages(prev.slice(0, at).concat(incoming))
      return // hasMore still describes the oldest page we kept
    }
    scrollIntent.current = 'instant'
    setMessages(incoming)
    setHasMore(!!ev.hasMore)
  }, [])

  const onOlder = useCallback((ev) => {
    loading.current = false
    const el = listRef.current
    const older = ev.messages || []
    if (!older.length) pendingJump.current = null // the quote target is gone
    if (older.length && el) scrollIntent.current = { height: el.scrollHeight, top: el.scrollTop }
    if (older.length) {
      setMessages((m) => {
        const have = new Set(m.map((x) => x.id))
        return older.filter((x) => !have.has(x.id)).concat(m)
      })
    }
    setHasMore(!!ev.hasMore)
  }, [])

  const onUpdate = useCallback((ev) => {
    if (!ev.message) return
    // In place, with one exception: the newest bubble growing while the
    // reader is at the bottom (the other answer to a question arriving, a
    // game ending). Without following, its new last lines land under the
    // composer. Anywhere else in the thread an update still moves nothing.
    const el = listRef.current
    const atBottom = el && el.scrollHeight - el.scrollTop - el.clientHeight < 60
    if (atBottom && rendered.current.at(-1)?.id === ev.message.id) scrollIntent.current = 'bottom'
    setMessages((m) => m.map((x) => (x.id === ev.message.id ? ev.message : x)))
  }, [])

  const onMessage = useCallback((message) => {
    scrollIntent.current = 'bottom'
    setMessages((m) => [...m, message])
  }, [])

  // Keep the reader where they are across the next render, for content that
  // lands above them from somewhere other than `older` (see `also`).
  const holdScroll = useCallback(() => {
    const el = listRef.current
    if (el) scrollIntent.current = { height: el.scrollHeight, top: el.scrollTop }
  }, [])

  // Empty the pane, e.g. when switching threads or starting a new session.
  const reset = useCallback(() => {
    loading.current = false
    pendingJump.current = null
    setMessages([])
    setHasMore(false)
  }, [])

  // `request(payload)` sends an `older` frame; the caller adds its sessionId if
  // it needs one (the admin does, a guest's is fixed by its token).
  function loadEarlier(request) {
    const first = messages[0]
    if (!first || !hasMore || loading.current) return
    loading.current = true
    request({ type: 'older', before: first.id })
  }

  // Tapping a quote brings the original into view. If it is in a page not yet
  // loaded, ask for everything back to it in one go, then scroll once it lands.
  // Still a scroll and never a URL fragment, which would touch history.
  function jumpTo(id, request) {
    if (document.getElementById(`m-${id}`)) return flash(id)
    const first = messages[0]
    if (!first || !hasMore || loading.current) return
    loading.current = true
    pendingJump.current = id
    request({ type: 'older', before: first.id, until: id })
  }

  return {
    messages, hasMore, highlightId, listRef, endRef,
    onHistory, onOlder, onUpdate, onMessage, reset, loadEarlier, jumpTo, flash, holdScroll,
  }
}

// The control at the top of a thread with more behind it. Same quiet pill as
// the other secondary chat controls.
export function LoadEarlier({ onClick, label = 'Load earlier' }) {
  return (
    <div className="flex justify-center">
      <button
        type="button"
        onClick={onClick}
        className="rounded-full bg-chat-surface px-3 py-1 text-xs text-chat-muted hover:bg-chat-raised hover:text-chat-text"
      >
        {label}
      </button>
    </div>
  )
}
