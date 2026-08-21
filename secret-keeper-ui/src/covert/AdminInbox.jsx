import { useCallback, useEffect, useRef, useState } from 'react'
import { useChatSocket } from './useChatSocket'
import { uploadFile, Attachments } from './attachments.jsx'
import { ReactionBar } from './reactions.jsx'
import { GifButton, GifPicker } from './gifs.jsx'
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
  const [showList, setShowList] = useState(true) // mobile: sidebar slide-over
  const [gifSets, setGifSets] = useState(null) // admin always gets both sets
  const [showGifs, setShowGifs] = useState(false)
  const [gifTab, setGifTab] = useState('general') // which shelf an upload files under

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

  useEffect(() => { endRef.current?.scrollIntoView({ behavior: 'smooth' }) }, [messages])

  function open(id) {
    setOpenId(id); openIdRef.current = id
    setMessages([])
    setShowList(false) // collapse the list on mobile so the thread gets the screen
    send({ type: 'open', sessionId: id })
  }

  function newChat() {
    const nickname = prompt('Start a chat with (nickname):')?.trim()
    if (!nickname) return
    pendingOpen.current = true
    send({ type: 'new', nickname })
  }

  function submit(e) {
    e.preventDefault()
    if (!text.trim() || !openId) return
    send({ type: 'send', sessionId: openId, text: text.trim() })
    setText('')
  }

  async function pickFile(e) {
    const file = e.target.files?.[0]
    e.target.value = ''
    if (!file || !openId) return
    const meta = await uploadFile(session.token, file)
    // `set` files the contribution under the shelf whose tab is open. The server
    // decides what to do with it (and ignores it entirely from a guest).
    if (meta) send({ type: 'send', sessionId: openId, text: '', attachments: [meta], set: gifTab })
  }

  function toggleGifs() {
    const open = !showGifs
    setShowGifs(open)
    if (open) send({ type: 'gifs' })
  }

  function pickGif(gif) {
    send({ type: 'send', sessionId: openId, gifId: gif.gifId })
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
    <div className="fixed inset-0 z-40 flex bg-alibaba-gray-900 text-white">
      {/* Backdrop behind the slide-over list on mobile */}
      {showList && (
        <div className="fixed inset-0 z-40 bg-black/50 md:hidden" onClick={() => setShowList(false)} />
      )}
      <aside
        className={`${showList ? 'translate-x-0' : '-translate-x-full'} fixed inset-y-0 left-0 z-50 w-72 max-w-[80%] overflow-y-auto border-r border-white/10 bg-alibaba-gray-900 transition-transform md:static md:z-auto md:max-w-none md:translate-x-0`}
      >
        <div className="flex items-center justify-between p-4">
          <h2 className="font-semibold">Inbox</h2>
          <div className="flex items-center gap-3">
            <button onClick={newChat} className="text-sm text-alibaba-orange hover:text-alibaba-darkOrange">+ New</button>
            <button onClick={onLock} className="text-sm text-white/50 hover:text-white">Close</button>
          </div>
        </div>
        {sessions.length === 0 && <p className="px-4 text-sm text-white/40">No threads.</p>}
        {sessions.map((s) => (
          <button
            key={s.sessionId}
            onClick={() => open(s.sessionId)}
            className={`block w-full px-4 py-3 text-left hover:bg-white/5 ${openId === s.sessionId ? 'bg-white/10' : ''}`}
          >
            <p className="font-medium">{s.nickname}</p>
            <p className="text-xs text-white/40">{fmt(s.lastActivityAt)}</p>
          </button>
        ))}
      </aside>

      <div className="flex min-w-0 flex-1 flex-col">
        {!openId ? (
          <div className="flex flex-1 flex-col items-center justify-center gap-3 text-white/40">
            <button onClick={() => setShowList(true)} className="rounded-lg bg-white/10 px-4 py-2 text-white md:hidden">☰ Threads</button>
            <span>Select a thread</span>
          </div>
        ) : (
          <>
            <header className="flex items-center justify-between border-b border-white/10 px-4 py-3">
              <div className="flex min-w-0 items-center gap-3">
                <button onClick={() => setShowList(true)} className="shrink-0 text-white/70 hover:text-white md:hidden" aria-label="Show threads">☰</button>
                <p className="truncate font-semibold">{openNick}</p>
              </div>
              <div className="flex shrink-0 items-center gap-2">
                <button
                  onClick={toggleCurated}
                  aria-pressed={curatedActive}
                  className={`rounded-lg px-3 py-1.5 text-sm ${
                    curatedActive
                      ? 'bg-alibaba-orange text-black'
                      : 'bg-white/10 text-white/70 hover:bg-white/20'
                  }`}
                >
                  Curated {curatedActive ? 'on' : 'off'}
                </button>
                <button
                  onClick={archive}
                  className="rounded-lg bg-white/10 px-3 py-1.5 text-sm text-red-300 hover:bg-red-500/20"
                >
                  Archive chat
                </button>
              </div>
            </header>
            <div className="flex-1 space-y-2 overflow-y-auto px-4 py-4">
              {messages.map((m) => (
                <div key={m.id} className={`flex ${m.from === 'admin' ? 'justify-end' : 'justify-start'}`}>
                  <div className={`max-w-[70%] rounded-2xl px-4 py-2 ${m.from === 'admin' ? 'bg-alibaba-orange' : 'bg-white/10'}`}>
                    {m.text}
                    <Attachments attachments={m.attachments} token={session.token} onDelete={deleteAttachment} fullscreen={curatedActive} />
                    {/* Orange is a bright bg - white/40 is ~1.5:1 there, so lean
                        darker on own messages and lighter on the dark bubble. */}
                    <p className={`mt-0.5 text-[10px] ${m.from === 'admin' ? 'text-black/50' : 'text-white/40'}`}>{fmt(m.ts)}</p>
                    <ReactionBar
                      reactions={m.reactions}
                      self="admin"
                      own={m.from === 'admin'}
                      onReact={(emoji) => react(m.id, emoji)}
                    />
                  </div>
                </div>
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
            <form onSubmit={submit} className="flex items-center gap-2 border-t border-white/10 p-3">
              <input ref={fileRef} type="file" accept="image/png,image/jpeg,image/gif,image/webp" onChange={pickFile} className="hidden" />
              <button type="button" onClick={() => fileRef.current?.click()} className="shrink-0 rounded-full bg-white/10 px-3 py-2.5 text-lg hover:bg-white/20" aria-label="Attach image">📎</button>
              <GifButton onClick={toggleGifs} active={showGifs} />
              <input
                value={text}
                onChange={(e) => setText(e.target.value)}
                placeholder="Reply"
                className="flex-1 rounded-full bg-white/10 px-4 py-2.5 outline-none placeholder-white/40"
              />
              <button className="rounded-full bg-alibaba-orange px-5 font-semibold hover:bg-alibaba-darkOrange">Send</button>
            </form>
          </>
        )}
      </div>
    </div>
  )
}
