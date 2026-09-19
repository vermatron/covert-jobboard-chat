import { useCallback, useEffect, useRef, useState } from 'react'
import { XMarkIcon } from '@heroicons/react/24/outline'
import { useChatSocket } from './useChatSocket'
import { uploadFile } from './attachments.jsx'
import { GifPicker } from './gifs.jsx'
import { MessageBubble } from './MessageBubble.jsx'
import { Composer } from './Composer.jsx'
import { useChatViewport } from './viewport.js'
import { fmt, roundToQuarterHour } from './time.js'

// Guest 1:1 chat. Sees only its own thread. "New session" mints a fresh
// server session (previous ones are not loaded, per the 60-min rule).
export default function GuestChat({ session, setSession, onLock }) {
  const [messages, setMessages] = useState([])
  const [text, setText] = useState('')
  const [seenAt, setSeenAt] = useState(0) // guest's prior "last seen" ts
  const [adminLastLoginAt, setAdminLastLoginAt] = useState(null) // null = never recorded
  // Whether the admin has switched the curated set on for this thread. Drives
  // the extra picker tab.
  const [curatedActive, setCuratedActive] = useState(false)
  const [gifSets, setGifSets] = useState(null) // { general: [...], curated?: [...] }
  const [showGifs, setShowGifs] = useState(false)
  const [replyTo, setReplyTo] = useState(null) // message being answered, local until sent
  const [highlightId, setHighlightId] = useState(null) // flashed after a quote jump
  const fileRef = useRef(null)
  const inputRef = useRef(null)
  const endRef = useRef(null)
  const flashTimer = useRef(null)
  // Pins the overlay to the part of the screen the keyboard is not covering.
  const { style: viewportStyle } = useChatViewport()

  const onEvent = useCallback((ev) => {
    if (ev.type === 'history') {
      setMessages(ev.messages)
      setSeenAt(ev.seenAt ?? 0)
      if (ev.adminLastLoginAt) setAdminLastLoginAt(ev.adminLastLoginAt)
      // Rides the history payload rather than a message type of its own. Only
      // honour it when the key is actually present, so a payload that predates
      // it can never silently switch the curated tab off.
      if ('curatedActive' in ev) setCuratedActive(!!ev.curatedActive)
    }
    else if (ev.type === 'message') setMessages((m) => [...m, ev.message])
    else if (ev.type === 'gifs') {
      // The server sends only the sets we may see; a set we may not is absent,
      // not empty. Store the payload as-is so the picker draws a tab per key.
      const { type, ...sets } = ev
      setGifSets(sets)
    }
    else if (ev.type === 'archived') onLock() // admin archived: drop to cover site
  }, [onLock])

  // Divider before the first admin message newer than what the guest last saw.
  const unreadIdx = messages.findIndex((m) => m.from === 'admin' && m.ts > seenAt)

  const { ready, send } = useChatSocket(session.token, onEvent)

  useEffect(() => { endRef.current?.scrollIntoView({ behavior: 'smooth', block: 'nearest' }) }, [messages])
  useEffect(() => () => clearTimeout(flashTimer.current), []) // no stray flash after unmount

  // Tapping a quote brings the original into view. Everything is already in the
  // document (the guest loads the whole thread), so this is a scroll, not a
  // fetch - and deliberately not a URL fragment, which would touch history.
  function jumpTo(id) {
    document.getElementById(`m-${id}`)?.scrollIntoView({ behavior: 'smooth', block: 'center' })
    setHighlightId(id)
    clearTimeout(flashTimer.current)
    flashTimer.current = setTimeout(() => setHighlightId(null), 1400)
  }

  function startReply(m) {
    setReplyTo(m)
    inputRef.current?.focus()
  }

  function submit(e) {
    e.preventDefault()
    if (!text.trim()) return
    // Only the id travels; the server builds the quote from its own record.
    send({ type: 'send', text: text.trim(), replyToId: replyTo?.id })
    setText('')
    setReplyTo(null)
    // Keeps the keyboard up for the next message. The send button already
    // refuses to take focus; this covers the on-screen Enter key, which submits
    // the form and in some browsers blurs the field on the way. Allowed to
    // refocus because it runs inside the user's own gesture.
    inputRef.current?.focus()
  }

  async function pickFile(e) {
    const file = e.target.files?.[0]
    e.target.value = '' // allow re-picking the same file
    if (!file) return
    const meta = await uploadFile(session.token, file)
    if (meta) {
      send({ type: 'send', text: '', attachments: [meta], replyToId: replyTo?.id })
      setReplyTo(null)
    }
  }

  const deleteAttachment = (attachId) => send({ type: 'archive-attachment', attachId })
  const react = (messageId, emoji) => send({ type: 'react', messageId, emoji })

  function toggleGifs() {
    const open = !showGifs
    setShowGifs(open)
    if (open) send({ type: 'gifs' }) // ask fresh; the server re-scopes every time
  }

  // Send by reference: the server resolves the gifId and builds the attachment
  // ref itself, so nothing about the gif is trusted from here.
  function pickGif(gif) {
    send({ type: 'send', gifId: gif.gifId, replyToId: replyTo?.id })
    setReplyTo(null)
    setShowGifs(false)
  }

  async function newSession() {
    const res = await fetch('/api/session/new', {
      method: 'POST',
      headers: { authorization: `Bearer ${session.token}` },
    })
    if (!res.ok) return
    const data = await res.json()
    setMessages([])
    setReplyTo(null)
    setSession({ ...session, token: data.token, sessionId: data.sessionId })
  }

  return (
    <>
      {/* The chat is only as tall as the visible area, so while the keyboard
          slides in or out there are pixels it does not cover. Without this they
          are the cover job board, which is the "homepage lurking behind the
          keyboard" flash. Full-screen, chat-coloured, below the chat. */}
      <div aria-hidden="true" className="fixed inset-0 z-30 bg-chat-bg" />
      <div
        className="fixed inset-x-0 top-0 z-40 flex h-full flex-col overflow-hidden bg-chat-bg text-chat-text"
        style={viewportStyle}
      >
        <header className="flex items-center justify-between gap-2 border-b border-chat-line bg-chat-panel px-3 py-2.5">
          <div className="min-w-0">
            <p className="truncate font-semibold">{session.nickname}</p>
            <p className="text-xs text-chat-muted">
              {ready ? 'connected' : 'connecting…'}
              {adminLastLoginAt && <span> · {fmt(roundToQuarterHour(adminLastLoginAt))}</span>}
            </p>
          </div>
          {/* Compact enough to leave the nickname room on a narrow phone: one
              short label and one icon, not two text buttons. */}
          <div className="flex shrink-0 items-center gap-2">
            <button
              onClick={newSession}
              className="rounded-full bg-chat-surface px-3 py-1.5 text-xs text-chat-muted hover:bg-chat-raised hover:text-chat-text"
            >
              New
            </button>
            <button
              onClick={onLock}
              aria-label="Close chat"
              className="grid h-9 w-9 place-items-center rounded-full bg-chat-surface text-chat-muted hover:bg-chat-raised hover:text-chat-text"
            >
              <XMarkIcon className="h-5 w-5" />
            </button>
          </div>
        </header>
  
        <div className="flex-1 space-y-2 overflow-y-auto px-3 py-4">
          {messages.map((m, i) => (
            <div key={m.id}>
              {i === unreadIdx && (
                <div className="my-3 flex items-center gap-2 text-xs text-chat-accent">
                  <span className="h-px flex-1 bg-chat-accent/40" />
                  New messages
                  <span className="h-px flex-1 bg-chat-accent/40" />
                </div>
              )}
              <MessageBubble
                m={m}
                self="guest"
                token={session.token}
                highlighted={highlightId === m.id}
                onReply={startReply}
                onJump={jumpTo}
                onReact={react}
                onDeleteAttachment={deleteAttachment}
              />
            </div>
          ))}
          <div ref={endRef} />
        </div>
  
        {showGifs && (
          <GifPicker
            sets={gifSets}
            token={session.token}
            onPick={pickGif}
            onClose={() => setShowGifs(false)}
          />
        )}
  
        <Composer
          text={text}
          setText={setText}
          onSubmit={submit}
          onPickFile={pickFile}
          onToggleGifs={toggleGifs}
          gifsOpen={showGifs}
          placeholder="Message"
          replyTo={replyTo}
          self="guest"
          onCancelReply={() => setReplyTo(null)}
          inputRef={inputRef}
          fileRef={fileRef}
        />
      </div>
    </>
  )
}
