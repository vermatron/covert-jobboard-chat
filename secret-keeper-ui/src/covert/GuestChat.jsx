import { useCallback, useEffect, useRef, useState } from 'react'
import { useChatSocket } from './useChatSocket'
import { uploadFile, Attachments } from './attachments.jsx'
import { ReactionBar } from './reactions.jsx'
import { fmt, roundToQuarterHour } from './time.js'

// Guest 1:1 chat. Sees only its own thread. "New session" mints a fresh
// server session (previous ones are not loaded, per the 60-min rule).
export default function GuestChat({ session, setSession, onLock }) {
  const [messages, setMessages] = useState([])
  const [text, setText] = useState('')
  const [seenAt, setSeenAt] = useState(0) // guest's prior "last seen" ts
  const [adminLastLoginAt, setAdminLastLoginAt] = useState(null) // null = never recorded
  const fileRef = useRef(null)
  const endRef = useRef(null)

  const onEvent = useCallback((ev) => {
    if (ev.type === 'history') {
      setMessages(ev.messages)
      setSeenAt(ev.seenAt ?? 0)
      if (ev.adminLastLoginAt) setAdminLastLoginAt(ev.adminLastLoginAt)
    }
    else if (ev.type === 'message') setMessages((m) => [...m, ev.message])
    else if (ev.type === 'archived') onLock() // admin archived: drop to cover site
  }, [onLock])

  // Divider before the first admin message newer than what the guest last saw.
  const unreadIdx = messages.findIndex((m) => m.from === 'admin' && m.ts > seenAt)

  const { ready, send } = useChatSocket(session.token, onEvent)

  useEffect(() => { endRef.current?.scrollIntoView({ behavior: 'smooth' }) }, [messages])

  function submit(e) {
    e.preventDefault()
    if (!text.trim()) return
    send({ type: 'send', text: text.trim() })
    setText('')
  }

  async function pickFile(e) {
    const file = e.target.files?.[0]
    e.target.value = '' // allow re-picking the same file
    if (!file) return
    const meta = await uploadFile(session.token, file)
    if (meta) send({ type: 'send', text: '', attachments: [meta] })
  }

  const deleteAttachment = (attachId) => send({ type: 'archive-attachment', attachId })
  const react = (messageId, emoji) => send({ type: 'react', messageId, emoji })

  async function newSession() {
    const res = await fetch('/api/session/new', {
      method: 'POST',
      headers: { authorization: `Bearer ${session.token}` },
    })
    if (!res.ok) return
    const data = await res.json()
    setMessages([])
    setSession({ ...session, token: data.token, sessionId: data.sessionId })
  }

  return (
    <div className="fixed inset-0 z-40 flex flex-col bg-alibaba-gray-900 text-white">
      <header className="flex items-center justify-between border-b border-white/10 px-4 py-3">
        <div>
          <p className="font-semibold">{session.nickname}</p>
          <p className="text-xs text-white/40">
            {ready ? 'connected' : 'connecting…'}
            {adminLastLoginAt && <span> · {fmt(roundToQuarterHour(adminLastLoginAt))}</span>}
          </p>
        </div>
        <div className="flex gap-2">
          <button onClick={newSession} className="rounded-lg bg-white/10 px-3 py-1.5 text-sm hover:bg-white/20">New session</button>
          <button onClick={onLock} className="rounded-lg bg-white/10 px-3 py-1.5 text-sm hover:bg-white/20">Close</button>
        </div>
      </header>

      <div className="flex-1 space-y-2 overflow-y-auto px-4 py-4">
        {messages.map((m, i) => (
          <div key={m.id}>
            {i === unreadIdx && (
              <div className="my-3 flex items-center gap-2 text-xs text-alibaba-orange">
                <span className="h-px flex-1 bg-alibaba-orange/40" />
                New messages
                <span className="h-px flex-1 bg-alibaba-orange/40" />
              </div>
            )}
            <div className={`flex ${m.from === 'guest' ? 'justify-end' : 'justify-start'}`}>
              <div className={`max-w-[75%] rounded-2xl px-4 py-2 ${m.from === 'guest' ? 'bg-alibaba-orange' : 'bg-white/10'}`}>
                {m.text}
                <Attachments attachments={m.attachments} token={session.token} onDelete={deleteAttachment} />
                {/* Orange is a bright bg - white/40 is ~1.5:1 there, so lean
                    darker on own messages and lighter on the dark bubble. */}
                <p className={`mt-0.5 text-[10px] ${m.from === 'guest' ? 'text-black/50' : 'text-white/40'}`}>{fmt(m.ts)}</p>
                <ReactionBar
                  reactions={m.reactions}
                  self="guest"
                  own={m.from === 'guest'}
                  onReact={(emoji) => react(m.id, emoji)}
                />
              </div>
            </div>
          </div>
        ))}
        <div ref={endRef} />
      </div>

      <form onSubmit={submit} className="flex items-center gap-2 border-t border-white/10 p-3">
        <input ref={fileRef} type="file" accept="image/png,image/jpeg,image/gif,image/webp" onChange={pickFile} className="hidden" />
        <button type="button" onClick={() => fileRef.current?.click()} className="shrink-0 rounded-full bg-white/10 px-3 py-2.5 text-lg hover:bg-white/20" aria-label="Attach image">📎</button>
        <input
          value={text}
          onChange={(e) => setText(e.target.value)}
          placeholder="Message"
          className="flex-1 rounded-full bg-white/10 px-4 py-2.5 outline-none placeholder-white/40"
        />
        <button className="rounded-full bg-alibaba-orange px-5 font-semibold hover:bg-alibaba-darkOrange">Send</button>
      </form>
    </div>
  )
}
