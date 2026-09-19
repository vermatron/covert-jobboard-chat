import { useCallback, useEffect, useRef, useState } from 'react'
import { Bars3Icon } from '@heroicons/react/24/outline'
import { useChatSocket } from './useChatSocket'
import { uploadFile } from './attachments.jsx'
import { GifPicker } from './gifs.jsx'
import { MessageBubble } from './MessageBubble.jsx'
import { Composer } from './Composer.jsx'
import { useChatViewport } from './viewport.js'
import { fmt } from './time.js'

// Admin hub: list of all guest threads + a reply pane. Sees everything.
export default function AdminInbox({ session, onLock }) {
  const [sessions, setSessions] = useState([])
  const [openId, setOpenId] = useState(null)
  const [messages, setMessages] = useState([])
  const [text, setText] = useState('')
  const openIdRef = useRef(null)
  const endRef = useRef(null)
  const fileRef = useRef(null)
  const inputRef = useRef(null)
  const flashTimer = useRef(null)
  const [showList, setShowList] = useState(true) // mobile: sidebar slide-over
  const [gifSets, setGifSets] = useState(null) // admin always gets both sets
  const [showGifs, setShowGifs] = useState(false)
  const [gifTab, setGifTab] = useState('general') // which shelf an upload files under
  const [replyTo, setReplyTo] = useState(null) // message being answered, local until sent
  const [highlightId, setHighlightId] = useState(null) // flashed after a quote jump
  // Pins the overlay to the part of the screen the keyboard is not covering.
  const { style: viewportStyle } = useChatViewport()

  const pendingOpen = useRef(false) // set when we start a new chat; adopt next history

  const onEvent = useCallback((ev) => {
    if (ev.type === 'inbox') setSessions(ev.sessions)
    else if (ev.type === 'gifs') {
      const { type, ...sets } = ev
      setGifSets(sets)
    }
    else if (ev.type === 'history') {
      // A "new chat" reply arrives with a fresh sessionId — adopt it as open.
      if (pendingOpen.current) {
        pendingOpen.current = false
        setOpenId(ev.sessionId); openIdRef.current = ev.sessionId
        setMessages(ev.messages)
      } else if (ev.sessionId === openIdRef.current) {
        setMessages(ev.messages)
      }
    } else if (ev.type === 'message' && ev.message.sessionId === openIdRef.current) {
      setMessages((m) => [...m, ev.message])
    }
  }, [])

  const { send } = useChatSocket(session.token, onEvent)

  useEffect(() => { endRef.current?.scrollIntoView({ behavior: 'smooth', block: 'nearest' }) }, [messages])
  useEffect(() => () => clearTimeout(flashTimer.current), []) // no stray flash after unmount

  function open(id) {
    setOpenId(id); openIdRef.current = id
    setMessages([])
    // A pending reply belongs to the thread it was started in. Dropping it here
    // is what keeps a quote from crossing threads on the client side; the server
    // scopes the lookup anyway, so a stale id would only be silently ignored.
    setReplyTo(null)
    setShowList(false) // collapse the list on mobile so the thread gets the screen
    send({ type: 'open', sessionId: id })
  }

  function newChat() {
    const nickname = prompt('Start a chat with (nickname):')?.trim()
    if (!nickname) return
    pendingOpen.current = true
    send({ type: 'new', nickname })
  }

  // Scroll, not a fetch and not a URL fragment: the open thread is already in
  // the document and history must stay untouched.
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
    if (!text.trim() || !openId) return
    // Only the id travels; the server builds the quote from its own record.
    send({ type: 'send', sessionId: openId, text: text.trim(), replyToId: replyTo?.id })
    setText('')
    setReplyTo(null)
    inputRef.current?.focus() // keeps the keyboard up, same reason as the guest side
  }

  async function pickFile(e) {
    const file = e.target.files?.[0]
    e.target.value = ''
    if (!file || !openId) return
    const meta = await uploadFile(session.token, file)
    // `set` files the contribution under the shelf whose tab is open. The server
    // decides what to do with it (and ignores it entirely from a guest).
    if (meta) {
      send({ type: 'send', sessionId: openId, text: '', attachments: [meta], set: gifTab, replyToId: replyTo?.id })
      setReplyTo(null)
    }
  }

  function toggleGifs() {
    const open = !showGifs
    setShowGifs(open)
    if (open) send({ type: 'gifs' })
  }

  function pickGif(gif) {
    send({ type: 'send', sessionId: openId, gifId: gif.gifId, replyToId: replyTo?.id })
    setReplyTo(null)
    setShowGifs(false)
  }

  const deleteAttachment = (attachId) => send({ type: 'archive-attachment', sessionId: openId, attachId })
  const react = (messageId, emoji) => send({ type: 'react', sessionId: openId, messageId, emoji })

  function archive() {
    if (!openId) return
    if (!confirm('Archive this chat? It disappears for you and the other person.')) return
    send({ type: 'archive', sessionId: openId })
    setOpenId(null); openIdRef.current = null
    setMessages([])
    setReplyTo(null)
  }

  const openSession = sessions.find((s) => s.sessionId === openId)
  const openNick = openSession?.nickname
  // Read off the inbox rows rather than kept as separate state: curatedActive
  // lives on session meta, so the inbox listing already carries it and the
  // server re-sends the inbox whenever it changes. One source of truth.
  const curatedActive = !!openSession?.curatedActive

  // Per thread, and only the admin can do it. Not a message and not presence:
  // the server writes the flag without touching any clock or signal.
  const toggleCurated = () => {
    if (openId) send({ type: 'curated', sessionId: openId, active: !curatedActive })
  }

  return (
    <>
      {/* The chat is only as tall as the visible area, so while the keyboard
          slides in or out there are pixels it does not cover. Without this they
          are the cover job board, which is the "homepage lurking behind the
          keyboard" flash. Full-screen, chat-coloured, below the chat. */}
      <div aria-hidden="true" className="fixed inset-0 z-30 bg-chat-bg" />
      <div
        className="fixed inset-x-0 top-0 z-40 flex h-full overflow-hidden bg-chat-bg text-chat-text"
        style={viewportStyle}
      >
        {/* Backdrop behind the slide-over list on mobile. Absolute, not fixed, so
            it covers the overlay rather than the layout viewport - with the
            keyboard up those two are different heights. */}
        {showList && (
          <div className="absolute inset-0 z-40 bg-black/50 md:hidden" onClick={() => setShowList(false)} />
        )}
        <aside
          className={`${showList ? 'translate-x-0' : '-translate-x-full'} absolute inset-y-0 left-0 z-50 w-72 max-w-[80%] overflow-y-auto border-r border-chat-line bg-chat-panel transition-transform md:static md:z-auto md:max-w-none md:translate-x-0`}
        >
          <div className="flex items-center justify-between p-4">
            <h2 className="font-semibold">Inbox</h2>
            <div className="flex items-center gap-3">
              <button onClick={newChat} className="text-sm text-chat-accent hover:text-chat-accentHi">+ New</button>
              <button onClick={onLock} className="text-sm text-chat-muted hover:text-chat-text">Close</button>
            </div>
          </div>
          {sessions.length === 0 && <p className="px-4 text-sm text-chat-muted">No threads.</p>}
          {sessions.map((s) => (
            <button
              key={s.sessionId}
              onClick={() => open(s.sessionId)}
              className={`block w-full px-4 py-3 text-left hover:bg-white/5 ${openId === s.sessionId ? 'bg-white/10' : ''}`}
            >
              <p className="font-medium">{s.nickname}</p>
              <p className="text-xs text-chat-muted">{fmt(s.lastActivityAt)}</p>
            </button>
          ))}
        </aside>

        <div className="flex min-w-0 flex-1 flex-col">
          {!openId ? (
            <div className="flex flex-1 flex-col items-center justify-center gap-3 text-chat-muted">
              <button onClick={() => setShowList(true)} className="rounded-lg bg-chat-surface px-4 py-2 text-chat-text md:hidden">☰ Threads</button>
              <span>Select a thread</span>
            </div>
          ) : (
            <>
              <header className="flex items-center justify-between gap-2 border-b border-chat-line bg-chat-panel px-3 py-2.5">
                <div className="flex min-w-0 items-center gap-2">
                  <button onClick={() => setShowList(true)} className="shrink-0 text-chat-muted hover:text-chat-text md:hidden" aria-label="Show threads">
                    <Bars3Icon className="h-5 w-5" />
                  </button>
                  <p className="truncate font-semibold">{openNick}</p>
                </div>
                <div className="flex shrink-0 items-center gap-2">
                  <button
                    onClick={toggleCurated}
                    aria-pressed={curatedActive}
                    className={`rounded-full px-3 py-1.5 text-xs ${
                      curatedActive
                        ? 'bg-chat-accent text-white'
                        : 'bg-chat-surface text-chat-muted hover:bg-chat-raised hover:text-chat-text'
                    }`}
                  >
                    Curated {curatedActive ? 'on' : 'off'}
                  </button>
                  <button
                    onClick={archive}
                    className="rounded-full bg-chat-surface px-3 py-1.5 text-xs text-red-300 hover:bg-red-500/20"
                  >
                    Archive
                  </button>
                </div>
              </header>
              <div className="flex-1 space-y-2 overflow-y-auto px-3 py-4">
                {messages.map((m) => (
                  <MessageBubble
                    key={m.id}
                    m={m}
                    self="admin"
                    token={session.token}
                    peerName={openNick}
                    highlighted={highlightId === m.id}
                    onReply={startReply}
                    onJump={jumpTo}
                    onReact={react}
                    onDeleteAttachment={deleteAttachment}
                  />
                ))}
                <div ref={endRef} />
              </div>
              {showGifs && (
                <GifPicker
                  sets={gifSets}
                  token={session.token}
                  onPick={pickGif}
                  onTab={setGifTab}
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
                placeholder="Reply"
                replyTo={replyTo}
                self="admin"
                peerName={openNick}
                onCancelReply={() => setReplyTo(null)}
                inputRef={inputRef}
                fileRef={fileRef}
              />
            </>
          )}
        </div>
      </div>
    </>
  )
}
