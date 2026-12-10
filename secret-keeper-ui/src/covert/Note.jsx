import { useState } from 'react'
import { useBodyLock } from './viewport.js'

// A one-way box: type, give the code, send. It opens from the cover site (three
// taps on the footer's brand name) and is for the moment when opening the chat
// is more than the message is worth. It shows nothing back - no thread, no
// reply, no name - and holds no token. It is still a view in useCovert.js, so
// the chat's two clocks apply: two minutes idle closes it, fifteen seconds away
// closes it and reloads the homepage, and either way the words go with it.
// Sending lands back on the cover site too.
//
// It is not a way round the passcode: the server wants the same day code a
// sign-in wants, on the same route with the same attempt limit (see "Cover
// notes" in server/index.js). The message lands in the one thread the server
// keeps for this, as an ordinary message.
//
// The dot at the bottom is the same unlabelled switch as on the passcode card:
// off, the note goes from her to the admin and wants the day code; on, it goes
// the other way and wants the admin password.
export default function Note({ onClose }) {
  const [admin, setAdmin] = useState(false)
  const [text, setText] = useState('')
  const [code, setCode] = useState('')
  const [err, setErr] = useState(false)
  const [busy, setBusy] = useState(false)
  useBodyLock()

  async function submit(e) {
    e.preventDefault()
    if (!text.trim() || !code) return
    setBusy(true)
    setErr(false)
    try {
      const res = await fetch(admin ? '/api/admin/auth' : '/api/auth', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ code, text }),
      })
      if (res.ok) return onClose()
    } catch { /* same as a refusal */ }
    // Not sent. The words stay in the box - losing what someone typed to a
    // mistyped code would be the worse failure.
    setErr(true)
    setBusy(false)
  }

  return (
    <div
// A plain full-screen layer that never moves, with the card near the
      // top on a phone. It used to be sized to the visible area and centred
      // in it, so the card slid every time the keyboard changed height (it
      // does between Name and Code) or closed - and iOS does not redraw the
      // caret or keep a tap alive when the field under it slides: the caret
      // sat over the button and the first tap on it was lost. Near the top,
      // the card is clear of the keyboard without having to follow it.
      className="fixed inset-0 z-50 flex items-start justify-center overflow-y-auto overscroll-contain bg-black/70 pb-4 pt-[min(6vh,3rem)] backdrop-blur-sm sm:items-center sm:pt-4"
      onClick={onClose}
    >
      <form
        onClick={(e) => e.stopPropagation()}
        onSubmit={submit}
        className="w-[92%] max-w-sm rounded-2xl border border-white/10 bg-chat-panel p-5 text-white shadow-2xl"
      >
        <div className="mb-3 flex justify-end">
          <button type="button" onClick={onClose} className="text-chat-muted hover:text-chat-text">✕</button>
        </div>
        <textarea
          autoFocus
          rows={4}
          maxLength={4000}
          value={text}
          onChange={(e) => setText(e.target.value)}
          className="mb-3 w-full resize-none rounded-lg bg-chat-surface px-4 py-3 outline-none focus:bg-chat-raised"
        />
        <div className="flex gap-2">
          <input
            type="password"
            inputMode={admin ? 'text' : 'numeric'}
            autoComplete="off"
            value={code}
            onChange={(e) => setCode(e.target.value)}
            placeholder="Code"
            className={`min-w-0 flex-1 rounded-lg bg-chat-surface px-4 py-3 outline-none placeholder-chat-muted focus:bg-chat-raised ${
              err ? 'ring-1 ring-red-400' : ''
            }`}
          />
          <button
            type="submit"
            disabled={busy || !text.trim() || !code}
            className="rounded-lg bg-chat-accent px-5 py-3 font-semibold hover:bg-chat-accentHi disabled:opacity-50"
          >
            {busy ? '…' : 'Send'}
          </button>
        </div>
        {/* Unlabelled on purpose. Brighter means the note goes the other way. */}
        <button
          type="button"
          onClick={() => { setAdmin(!admin); setCode(''); setErr(false) }}
          aria-pressed={admin}
          className={`mt-3 block w-full text-center text-xs ${admin ? 'text-chat-accent' : 'text-white/25 hover:text-white/60'}`}
        >
          {admin ? '●' : '·'}
        </button>
      </form>
    </div>
  )
}
