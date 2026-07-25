import { useCallback, useEffect, useRef, useState } from 'react'
import { useChatSocket } from './useChatSocket'

// Admin hub: list of all guest threads + a reply pane. Sees everything.
export default function AdminInbox({ session, onLock }) {
  const [sessions, setSessions] = useState([])
  const [openId, setOpenId] = useState(null)
  const [messages, setMessages] = useState([])
  const [text, setText] = useState('')
  const openIdRef = useRef(null)
  const endRef = useRef(null)

  const pendingOpen = useRef(false) // set when we start a new chat; adopt next history

  const onEvent = useCallback((ev) => {
    if (ev.type === 'inbox') setSessions(ev.sessions)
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

  function archive() {
    if (!openId) return
    if (!confirm('Archive this chat? It disappears for you and the other person.')) return
    send({ type: 'archive', sessionId: openId })
    setOpenId(null); openIdRef.current = null
    setMessages([])
  }

  const openNick = sessions.find((s) => s.sessionId === openId)?.nickname

  const fmt = (ts) => new Date(ts).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })

  return (
    <div className="fixed inset-0 z-40 flex bg-alibaba-gray-900 text-white">
      <aside className="w-72 shrink-0 overflow-y-auto border-r border-white/10">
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

      <div className="flex flex-1 flex-col">
        {!openId ? (
          <div className="flex flex-1 items-center justify-center text-white/40">Select a thread</div>
        ) : (
          <>
            <header className="flex items-center justify-between border-b border-white/10 px-4 py-3">
              <p className="font-semibold">{openNick}</p>
              <button
                onClick={archive}
                className="rounded-lg bg-white/10 px-3 py-1.5 text-sm text-red-300 hover:bg-red-500/20"
              >
                Archive chat
              </button>
            </header>
            <div className="flex-1 space-y-2 overflow-y-auto px-4 py-4">
              {messages.map((m) => (
                <div key={m.id} className={`flex ${m.from === 'admin' ? 'justify-end' : 'justify-start'}`}>
                  <div className={`max-w-[70%] rounded-2xl px-4 py-2 ${m.from === 'admin' ? 'bg-alibaba-orange' : 'bg-white/10'}`}>
                    {m.text}
                  </div>
                </div>
              ))}
              <div ref={endRef} />
            </div>
            <form onSubmit={submit} className="flex gap-2 border-t border-white/10 p-3">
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
