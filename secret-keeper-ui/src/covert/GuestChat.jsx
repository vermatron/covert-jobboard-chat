import { useCallback, useEffect, useRef, useState } from 'react'
import { XMarkIcon } from '@heroicons/react/24/outline'
import { useChatSocket } from './useChatSocket'
import { uploadFile } from './attachments.jsx'
import { ExtrasSheet } from './extras.jsx'
import { EffectLayer, useEffects } from './effects.jsx'
import { MessageBubble } from './MessageBubble.jsx'
import { Composer } from './Composer.jsx'
import { useChatViewport } from './viewport.js'
import { useThread, LoadEarlier } from './thread.jsx'
import { fmt, roundToQuarterHour, dayLabel, span } from './time.js'

// Separates one conversation from the next in the guest's scroll. Muted, not
// accent: the accent divider means "new messages", and a day heading is not news.
function DayDivider({ label }) {
  return (
    <div className="my-3 flex items-center gap-2 text-xs text-chat-muted">
      <span className="h-px flex-1 bg-chat-line" />
      {label}
      <span className="h-px flex-1 bg-chat-line" />
    </div>
  )
}

// Guest 1:1 chat. Sees only its own thread. "New session" mints a fresh
// server session (previous ones are not loaded, per the 1-day rule).
export default function GuestChat({ session, setSession, onLock, onDropped = onLock }) {
  // Older conversations the admin has handed back, oldest first. Each arrives
  // as a header (day, span, count) with no messages; she pages one in when she
  // asks. Empty is the normal case: this side forgets by default.
  const [past, setPast] = useState([])
  // The open thread, paged: the server sends its newest window and older pages
  // on request. The hook owns the scroll rules and the quote jump, and anchors
  // the scroll when a past segment grows above her too.
  const thread = useThread({ also: past })
  const { messages, onHistory, onOlder, onUpdate, onMessage } = thread
  const liveId = useRef(null) // which `older` pages belong to the live thread
  const pastLoading = useRef(new Set()) // segments with a page in flight
  const pastJump = useRef(null) // quote target being located or paged in
  const [located, setLocated] = useState(null) // the server's answer to `locate`
  const [text, setText] = useState('')
  const [seenAt, setSeenAt] = useState(0) // guest's prior "last seen" ts
  const [adminLastLoginAt, setAdminLastLoginAt] = useState(null) // null = never recorded
  // Whether the admin has switched the curated set on for this thread. Drives
  // the extra picker tab.
  const [curatedActive, setCuratedActive] = useState(false)
  const [gifSets, setGifSets] = useState(null) // { general: [...], curated?: [...] }
  const [showExtras, setShowExtras] = useState(false) // the "+" sheet: gifs, effects, widgets
  // The effect chosen for the message being typed. Rides the next text send and
  // is then cleared; it is not remembered beyond that.
  const [effect, setEffect] = useState(null)
  const fx = useEffects()
  const [replyTo, setReplyTo] = useState(null) // message being answered, local until sent
  const fileRef = useRef(null)
  const inputRef = useRef(null)
  // Pins the overlay to the part of the screen the keyboard is not covering.
  const { style: viewportStyle } = useChatViewport()

  const onEvent = useCallback((ev) => {
    if (ev.type === 'history') {
      liveId.current = ev.sessionId
      onHistory(ev)
      // Every history the server sends carries the full set of headers, so a
      // thread the admin just put away disappears from the scroll the same way
      // it arrived. Pages already loaded for a segment that is still here stay.
      setPast((prev) => (ev.past || []).map((seg) => {
        const had = prev.find((x) => x.sessionId === seg.sessionId)
        return had ? { ...seg, messages: had.messages, hasMore: had.hasMore } : { ...seg, messages: [], hasMore: true }
      }))
      setSeenAt(ev.seenAt ?? 0)
      fx.onHistory(ev, 'guest')
      if (ev.adminLastLoginAt) setAdminLastLoginAt(ev.adminLastLoginAt)
      // Rides the history payload rather than a message type of its own. Only
      // honour it when the key is actually present, so a payload that predates
      // it can never silently switch the curated tab off.
      if ('curatedActive' in ev) setCuratedActive(!!ev.curatedActive)
    }
    else if (ev.type === 'message') {
      onMessage(ev.message)
      fx.onLive(ev.message) // plays once, for the sender's echo as well
    }
    else if (ev.type === 'older') {
      if (ev.sessionId === liveId.current) onOlder(ev)
      else {
        // A page of an unlocked segment. Prepended like a live page, with the
        // scroll held so the reader stays put.
        pastLoading.current.delete(ev.sessionId)
        const page = ev.messages || []
        if (!page.length) pastJump.current = null // the quote target is gone
        thread.holdScroll()
        setPast((prev) => prev.map((seg) => {
          if (seg.sessionId !== ev.sessionId) return seg
          const have = new Set(seg.messages.map((x) => x.id))
          return { ...seg, messages: page.filter((x) => !have.has(x.id)).concat(seg.messages), hasMore: !!ev.hasMore }
        }))
      }
    }
    else if (ev.type === 'located') setLocated(ev)
    else if (ev.type === 'update') onUpdate(ev) // a reaction or removal, in place
    else if (ev.type === 'gifs') {
      // The server sends only the sets we may see; a set we may not is absent,
      // not empty. Store the payload as-is so the picker draws a tab per key.
      const { type, ...sets } = ev
      setGifSets(sets)
    }
    else if (ev.type === 'archived') onLock() // admin archived: drop to cover site
  }, [onLock, onHistory, onMessage, onOlder, onUpdate, thread.holdScroll, fx.onHistory, fx.onLive])

  // Divider before the first admin message newer than what the guest last saw.
  // Keyed off the live thread only: an unlocked conversation is old by
  // definition, so it must never pull "New messages" up into last Tuesday.
  const unreadIdx = messages.findIndex((m) => m.from === 'admin' && m.ts > seenAt)

  // The whole scroll, oldest first: the unlocked conversations, then this one.
  // Blocks rather than one merged list of messages, because two conversations on
  // the same day need two headings, and read-only belongs to the thread rather
  // than to any message in it.
  // Spans come from each segment's header, so a heading is right before a single
  // message of that conversation has been loaded.
  const blocks = [
    ...past,
    { firstTs: messages[0]?.ts ?? Date.now(), lastTs: messages[messages.length - 1]?.ts ?? null },
  ]
  // The day each block happened on, with its time span appended when two blocks
  // share a day - "Yesterday" twice says nothing about which one is which.
  const days = blocks.map((b) => dayLabel(b.firstTs))
  const headings = days.map((label, i) =>
    days.some((other, j) => j !== i && other === label)
      ? `${label} · ${span(blocks[i].firstTs, blocks[i].lastTs)}`
      : label)

  const { ready, send } = useChatSocket(session.token, onEvent, onDropped)

  // Opens an unlocked segment, or pages one further back. One request per
  // segment in flight, same rule as the live thread.
  function loadPast(seg) {
    if (!seg.hasMore || pastLoading.current.has(seg.sessionId)) return
    pastLoading.current.add(seg.sessionId)
    send({ type: 'older', sessionId: seg.sessionId, before: seg.messages[0]?.id })
  }

  // Tapping a quote brings the original into view. A quote can point into the
  // live thread or into any unlocked one, and either may not be loaded yet -
  // the quote itself does not say which - so a miss asks the server where the
  // message lives, then pages exactly that thread back to it.
  function jumpTo(id) {
    if (document.getElementById(`m-${id}`)) return thread.flash(id)
    pastJump.current = id
    send({ type: 'locate', id })
  }

  useEffect(() => {
    if (!located || located.id !== pastJump.current) return
    if (located.sessionId === liveId.current) {
      pastJump.current = null
      thread.jumpTo(located.id, send)
      return
    }
    const seg = past.find((x) => x.sessionId === located.sessionId)
    if (!seg || pastLoading.current.has(seg.sessionId)) { pastJump.current = null; return }
    pastLoading.current.add(seg.sessionId)
    send({ type: 'older', sessionId: seg.sessionId, before: seg.messages[0]?.id, until: located.id })
  }, [located]) // eslint-disable-line react-hooks/exhaustive-deps -- reacts to the answer only

  // Once the page holding a quoted past message has rendered, flash it.
  useEffect(() => {
    const id = pastJump.current
    if (id && document.getElementById(`m-${id}`)) {
      pastJump.current = null
      thread.flash(id)
    }
  }, [past]) // eslint-disable-line react-hooks/exhaustive-deps

  function startReply(m) {
    setReplyTo(m)
    inputRef.current?.focus()
  }

  function submit(e) {
    e.preventDefault()
    if (!text.trim()) return
    // Only the id travels; the server builds the quote from its own record.
    // Not sent: the connection is gone, and the socket hook is already taking
    // the chat down. Leave the box alone rather than clear words that went
    // nowhere.
    if (!send({ type: 'send', text: text.trim(), replyToId: replyTo?.id, ...(effect && { effect }) })) return
    setText('')
    setEffect(null)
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

  // A voice or video note from the recorder. True once it is on its way, so the
  // recorder knows whether to close or to keep the take for another try.
  async function sendRecording(file, seconds, onProgress) {
    const meta = await uploadFile(session.token, file, { duration: seconds, onProgress })
    if (!meta) return false
    send({ type: 'send', text: '', attachments: [meta], replyToId: replyTo?.id })
    setReplyTo(null)
    return true
  }

  const deleteAttachment = (attachId) => send({ type: 'archive-attachment', attachId })
  const react = (messageId, emoji) => send({ type: 'react', messageId, emoji })
  // Widgets: create one, or act on one. The server answers with `message` or
  // `update`; nothing is drawn from the tap itself.
  const sendWidget = (widget) => send({ type: 'send', widget })
  const actOnWidget = (messageId, action) => send({ type: 'widget', messageId, action })

  function toggleExtras() {
    const open = !showExtras
    setShowExtras(open)
    if (open) send({ type: 'gifs' }) // ask fresh; the server re-scopes every time
  }

  // Send by reference: the server resolves the gifId and builds the attachment
  // ref itself, so nothing about the gif is trusted from here.
  function pickGif(gif) {
    send({ type: 'send', gifId: gif.gifId, replyToId: replyTo?.id })
    setReplyTo(null)
    setShowExtras(false)
  }

  async function newSession() {
    const res = await fetch('/api/session/new', {
      method: 'POST',
      headers: { authorization: `Bearer ${session.token}` },
    })
    if (!res.ok) return
    const data = await res.json()
    thread.reset()
    setPast([]) // the new socket brings its own set; no stale blocks in between
    setReplyTo(null)
    setEffect(null)
    fx.clear()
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
        <EffectLayer effect={fx.current} onDone={fx.done} />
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
  
        <div ref={thread.listRef} className="flex-1 space-y-2 overflow-y-auto px-3 py-4">
          {past.map((seg, si) => (
            <div key={seg.sessionId} className="space-y-2">
              <DayDivider label={headings[si]} />
              {seg.hasMore && (
                <LoadEarlier
                  label={seg.messages.length ? 'Load earlier' : 'Show conversation'}
                  onClick={() => loadPast(seg)}
                />
              )}
              {seg.messages.map((m) => (
                <MessageBubble
                  key={m.id}
                  m={m}
                  self="guest"
                  token={session.token}
                  highlighted={thread.highlightId === m.id}
                  // An old conversation is read-only, which comes out of
                  // withholding the handlers: no ⊕ and no 🗑. Reply and
                  // quote-jump stay, and the reply lands in today's thread -
                  // the server resolves the quote, then appends here.
                  onReply={startReply}
                  onJump={jumpTo}
                  onReplayEffect={fx.replay}
                />
              ))}
            </div>
          ))}
          {/* Only once there is something to separate. A guest with no
              unlocked history sees the thread exactly as before, heading and
              all absent. */}
          {past.length > 0 && <DayDivider label={headings[past.length]} />}
          {thread.hasMore && <LoadEarlier onClick={() => thread.loadEarlier(send)} />}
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
                highlighted={thread.highlightId === m.id}
                onReply={startReply}
                onJump={jumpTo}
                onReact={react}
                onDeleteAttachment={deleteAttachment}
                onWidget={actOnWidget}
                onReplayEffect={fx.replay}
              />
            </div>
          ))}
          <div ref={thread.endRef} />
        </div>
  
        {showExtras && (
          <ExtrasSheet
            gifSets={gifSets}
            token={session.token}
            onPickGif={pickGif}
            effect={effect}
            onEffect={(e) => { setEffect(e); inputRef.current?.focus() }}
            onWidget={sendWidget}
            onClose={() => setShowExtras(false)}
          />
        )}
  
        <Composer
          text={text}
          setText={setText}
          onSubmit={submit}
          onPickFile={pickFile}
          onSendRecording={sendRecording}
          onToggleExtras={toggleExtras}
          extrasOpen={showExtras}
          effect={effect}
          onClearEffect={() => setEffect(null)}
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
