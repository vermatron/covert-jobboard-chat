import { useCallback, useRef, useState } from 'react'
import { Bars3Icon } from '@heroicons/react/24/outline'
import { useChatSocket } from './useChatSocket'
import { uploadFile } from './attachments.jsx'
import { ExtrasSheet } from './extras.jsx'
import { EffectLayer, useEffects } from './effects.jsx'
import { MessageBubble } from './MessageBubble.jsx'
import { Composer } from './Composer.jsx'
import { SessionHistory } from './SessionHistory.jsx'
import { useChatViewport } from './viewport.js'
import { useTripleTap } from './tripleTap.js'
import { useThread, LoadEarlier } from './thread.jsx'
import { dayLabel, fmt } from './time.js'

// Admin hub: list of all guest threads + a reply pane. Sees everything.
export default function AdminInbox({ session, onLock, onDropped = onLock }) {
  const [sessions, setSessions] = useState([])
  const [openId, setOpenId] = useState(null)
  // The open thread, paged - see thread.jsx. Only ever one thread at a time.
  const thread = useThread()
  const { messages, onHistory, onOlder, onUpdate, onMessage, reset } = thread
  const [text, setText] = useState('')
  const openIdRef = useRef(null)
  const fileRef = useRef(null)
  const inputRef = useRef(null)
  const [showList, setShowList] = useState(true) // mobile: sidebar slide-over
  const [gifSets, setGifSets] = useState(null) // admin always gets both sets
  const [showExtras, setShowExtras] = useState(false) // the "+" sheet: gifs, effects, widgets
  const [effect, setEffect] = useState(null) // rides the next text send, then cleared
  const fx = useEffects()
  const [gifTab, setGifTab] = useState('general') // which shelf an upload files under
  const [replyTo, setReplyTo] = useState(null) // message being answered, local until sent
  const [showHistory, setShowHistory] = useState(false) // this person's past threads
  const [history, setHistory] = useState(null) // {guest, rows} from the server; null = loading
  // An archived thread can be opened from the history panel, to be read. Every
  // write into one is refused server-side; this drives the UI that matches.
  const [openArchived, setOpenArchived] = useState(false)
  // Pins the overlay to the part of the screen the keyboard is not covering.
  const { style: viewportStyle } = useChatViewport()

  const pendingOpen = useRef(false) // set when we start a new chat; adopt next history

  const onEvent = useCallback((ev) => {
    if (ev.type === 'inbox') setSessions(ev.sessions)
    else if (ev.type === 'history-list') setHistory({ guest: ev.guest, rows: ev.rows })
    else if (ev.type === 'gifs') {
      const { type, ...sets } = ev
      setGifSets(sets)
    }
    else if (ev.type === 'history') {
      // A "new chat" reply arrives with a fresh sessionId — adopt it as open.
      if (pendingOpen.current) {
        pendingOpen.current = false
        setOpenId(ev.sessionId); openIdRef.current = ev.sessionId
        onHistory(ev)
        setOpenArchived(!!ev.archived)
        // Not in an archived thread: it is read-only, and its seen marker
        // no longer moves, so its last effect would play on every visit.
        if (!ev.archived) fx.onHistory(ev, 'admin')
      } else if (ev.sessionId === openIdRef.current) {
        onHistory(ev)
        setOpenArchived(!!ev.archived)
        // seenAt is the admin's marker for this thread as it was before this
        // open, so only what arrived since they last looked can play.
        // Not in an archived thread: it is read-only, and its seen marker
        // no longer moves, so its last effect would play on every visit.
        if (!ev.archived) fx.onHistory(ev, 'admin')
      }
    } else if (ev.type === 'message' && ev.message.sessionId === openIdRef.current) {
      onMessage(ev.message)
      fx.onLive(ev.message)
    // Pages and in-place updates for a thread the admin has since left are
    // stale by the time they land, so they are dropped rather than mixed in.
    } else if (ev.type === 'older' && ev.sessionId === openIdRef.current) {
      onOlder(ev)
    } else if (ev.type === 'update' && ev.sessionId === openIdRef.current) {
      onUpdate(ev)
    }
  }, [onHistory, onMessage, onOlder, onUpdate, fx.onHistory, fx.onLive])

  const { send } = useChatSocket(session.token, onEvent, onDropped)

  function open(id, archived = false) {
    setOpenId(id); openIdRef.current = id
    reset()
    // Trusted only until the server's history payload lands, which carries the
    // authoritative flag. Set here so an archived thread never flashes a
    // composer it will refuse to use.
    setOpenArchived(archived)
    // A pending reply belongs to the thread it was started in. Dropping it here
    // is what keeps a quote from crossing threads on the client side; the server
    // scopes the lookup anyway, so a stale id would only be silently ignored.
    setReplyTo(null)
    setEffect(null)
    fx.clear() // an effect belongs to the thread it played in
    setShowList(false) // collapse the list on mobile so the thread gets the screen
    send({ type: 'open', sessionId: id })
  }

  // Everything this person has ever had, live and archived. The server derives
  // who that is from the sessionId, so no nickname travels for the lookup.
  // Opened by three taps on the dot in the thread header, not by a button.
  const openHistory = useTripleTap(() => {
    if (!openId) return
    setHistory(null) // "Loading…" rather than the last person's list
    setShowHistory(true)
    send({ type: 'history-list', sessionId: openId })
  })

  // Restoring a thread is how you get back into it, so it lands you in the
  // conversation rather than back on the list: the panel closes and the thread
  // opens. Leaving the list up was the earlier behaviour and it read as "I
  // restored it and the messages never appeared" - the panel covers the thread
  // column, so the restored chat was open behind it the whole time.
  //
  // `archived: false` is only the optimistic guess that stops the composer
  // flashing a read-only note; the server's history reply is what settles it.
  function restoreFromList(r) {
    send({ type: 'restore', sessionId: r.sessionId })
    setShowHistory(false)
    open(r.sessionId, false)
  }

  // Same operation as the header button, same confirm: it ends a conversation for
  // both people whichever control you used.
  function archiveFromList(r) {
    if (!confirm('Archive this chat? It disappears for you and the other person.')) return
    send({ type: 'archive', sessionId: r.sessionId })
    if (r.sessionId === openId) clearOpen()
  }

  function clearOpen() {
    setOpenId(null); openIdRef.current = null
    reset()
    setReplyTo(null)
    setEffect(null)
    fx.clear()
    setOpenArchived(false)
  }

  function newChat() {
    const nickname = prompt('Start a chat with (nickname):')?.trim()
    if (!nickname) return
    pendingOpen.current = true
    send({ type: 'new', nickname })
  }

  // The admin is the hub, so every older request names the open thread.
  const requestOlder = (p) => send({ ...p, sessionId: openIdRef.current })
  const jumpTo = (id) => thread.jumpTo(id, requestOlder)

  function startReply(m) {
    setReplyTo(m)
    inputRef.current?.focus()
  }

  function submit(e) {
    e.preventDefault()
    if (!text.trim() || !openId) return
    // Only the id travels; the server builds the quote from its own record.
    // Not sent: the connection is gone and the chat is closing (useChatSocket).
    if (!send({ type: 'send', sessionId: openId, text: text.trim(), replyToId: replyTo?.id, ...(effect && { effect }) })) return
    setText('')
    setEffect(null)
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

  // A voice or video note. No `set`: that files a picture under a gif shelf,
  // and a recording is never catalogue material.
  async function sendRecording(file, seconds, onProgress) {
    if (!openId) return false
    const meta = await uploadFile(session.token, file, { duration: seconds, onProgress })
    if (!meta) return false
    send({ type: 'send', sessionId: openId, text: '', attachments: [meta], replyToId: replyTo?.id })
    setReplyTo(null)
    return true
  }

  function toggleExtras() {
    const open = !showExtras
    setShowExtras(open)
    if (open) send({ type: 'gifs' })
  }

  function pickGif(gif) {
    send({ type: 'send', sessionId: openId, gifId: gif.gifId, replyToId: replyTo?.id })
    setReplyTo(null)
    setShowExtras(false)
  }

  const sendWidget = (widget) => !!openId && send({ type: 'send', sessionId: openId, widget })
  const actOnWidget = (messageId, action) => send({ type: 'widget', sessionId: openId, messageId, action })

  const deleteAttachment = (attachId) => send({ type: 'archive-attachment', sessionId: openId, attachId })
  const react = (messageId, emoji) => send({ type: 'react', sessionId: openId, messageId, emoji })

  function archive() {
    if (!openId) return
    if (!confirm('Archive this chat? It disappears for you and the other person.')) return
    send({ type: 'archive', sessionId: openId })
    clearOpen()
  }

  const openSession = sessions.find((s) => s.sessionId === openId)
  // An archived thread has no inbox row to read the name off, so fall back to the
  // history rows, which are the only other place it is listed.
  const openNick = openSession?.nickname
    || history?.rows?.find((r) => r.sessionId === openId)?.nickname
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
        <EffectLayer effect={fx.current} onDone={fx.done} />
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
              <p className="flex items-center gap-1.5 font-medium">
                <span className="truncate">{s.nickname}</span>
                {/* One nickname can hold two live threads once one has been
                    restored, so a row needs more than a name to be told apart. */}
                {s.restoredAt && (
                  <span className="shrink-0 rounded-full bg-chat-accent/20 px-1.5 py-0.5 text-[10px] uppercase tracking-wide text-chat-accent">
                    restored
                  </span>
                )}
              </p>
              <p className="text-xs text-chat-muted">{dayLabel(s.lastActivityAt)} · {fmt(s.lastActivityAt)}</p>
            </button>
          ))}
        </aside>

        <div className="relative flex min-w-0 flex-1 flex-col">
          {/* Positioned relative to this column, so on a wide screen the panel
              covers the thread and leaves the inbox alongside it. It outlives the
              open thread on purpose: archiving the thread you are reading from the
              list should not also close the list. */}
          {showHistory && (
            <SessionHistory
              nickname={history?.rows?.[0]?.nickname || openNick}
              rows={history?.rows || null}
              openId={openId}
              onOpen={(r) => { setShowHistory(false); open(r.sessionId, r.archived) }}
              onRestore={restoreFromList}
              onArchive={archiveFromList}
              onClose={() => setShowHistory(false)}
            />
          )}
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
                  {openArchived && (
                    <span className="shrink-0 rounded-full bg-white/10 px-1.5 py-0.5 text-[10px] uppercase tracking-wide text-chat-muted">
                      archived
                    </span>
                  )}
                </div>
                <div className="flex shrink-0 items-center gap-2">
                  {openArchived ? (
                    // The only action an archived thread offers. Curated and
                    // Archive are both writes the server would refuse.
                    <button
                      onClick={() => restoreFromList({ sessionId: openId })}
                      className="rounded-full bg-chat-accent px-3 py-1.5 text-xs text-white hover:bg-chat-accentHi"
                    >
                      Restore
                    </button>
                  ) : (
                    <>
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
                    </>
                  )}
                  {/* Past conversations live behind three taps on this dot, the
                      same gesture as the cover site's footer. A labelled
                      "History" button next to a list of dated conversations was
                      the one control in here that said out loud what the app is
                      for; everything else in this header reads as chat
                      furniture. The overlay is already behind a passcode - this
                      is for the phone that is already unlocked and being held by
                      someone else. */}
                  <span
                    onClick={openHistory}
                    className="cursor-default select-none px-1.5 text-chat-muted/40"
                    aria-hidden="true"
                  >·</span>
                </div>
              </header>
              <div ref={thread.listRef} className="flex-1 space-y-2 overflow-y-auto px-3 py-4">
                {thread.hasMore && <LoadEarlier onClick={() => thread.loadEarlier(requestOlder)} />}
                {messages.map((m) => (
                  <MessageBubble
                    key={m.id}
                    m={m}
                    self="admin"
                    token={session.token}
                    peerName={openNick}
                    highlighted={thread.highlightId === m.id}
                    // Read-only comes out of withholding the handlers: no reply
                    // control, no ⊕, no 🗑. Reactions already on the message still
                    // render, because they are history too.
                    onReply={openArchived ? undefined : startReply}
                    onJump={jumpTo}
                    onReact={openArchived ? undefined : react}
                    onDeleteAttachment={openArchived ? undefined : deleteAttachment}
                    // No handler, no controls: an archived thread's boards and
                    // question forms are drawn as they ended up.
                    onWidget={openArchived ? undefined : actOnWidget}
                    onReplayEffect={fx.replay}
                  />
                ))}
                <div ref={thread.endRef} />
              </div>
              {openArchived ? (
                <p className="border-t border-chat-line bg-chat-panel px-4 py-3 text-center text-xs text-chat-muted">
                  Archived · restore it to reply
                </p>
              ) : (
                <>
                  {showExtras && (
                    <ExtrasSheet
                      gifSets={gifSets}
                      token={session.token}
                      onPickGif={pickGif}
                      onGifTab={setGifTab}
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
            </>
          )}
        </div>
      </div>
    </>
  )
}
