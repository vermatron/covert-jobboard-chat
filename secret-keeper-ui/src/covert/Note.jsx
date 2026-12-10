import { useState } from 'react'
import { useChatViewport } from './viewport.js'

// A one-way box: type, give the code, send. It opens from the cover site (three
// taps on the footer's brand name) and is for the moment when opening the chat
// is more than the message is worth. It shows nothing back - no thread, no
// reply, no name - and holds no token. It is still a view in useCovert.js, so
// the chat's two clocks apply: two minutes idle or two minutes away and it is
// gone, words and all, back to the cover site. Sending does the same.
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
  const { style: viewportStyle } = useChatViewport()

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
      className="fixed inset-x-0 top-0 z-50 flex h-full items-center justify-center bg-black/70 backdrop-blur-sm"
      style={viewportStyle}
      onClick={onClose}
    >
      <form
        onClick={(e) => e.stopPropagation()}
        onSubmit={submit}
        className="w-[92%] max-w-sm rounded-2xl border border-white/10 bg-ink-panel p-5 text-white shadow-2xl"
      >
        <div className="mb-3 flex items-center justify-between">
          {/* What a staff tool on a job board would call this box. */}
          <h2 className="text-lg font-semibold">Site notice</h2>
          <button type="button" onClick={onClose} className="text-ink-muted hover:text-ink-text">✕</button>
        </div>
        <textarea
          autoFocus
          rows={4}
          maxLength={4000}
          placeholder="Notice text"
          value={text}
          onChange={(e) => setText(e.target.value)}
          className="mb-3 w-full resize-none rounded-lg bg-ink-surface px-4 py-3 outline-none placeholder-ink-muted focus:bg-ink-raised"
        />
        <div className="flex gap-2">
          <input
            type="password"
            inputMode={admin ? 'text' : 'numeric'}
            autoComplete="off"
            value={code}
            onChange={(e) => setCode(e.target.value)}
            placeholder="Code"
            className={`min-w-0 flex-1 rounded-lg bg-ink-surface px-4 py-3 outline-none placeholder-ink-muted focus:bg-ink-raised ${
              err ? 'ring-1 ring-red-400' : ''
            }`}
          />
          <button
            type="submit"
            disabled={busy || !text.trim() || !code}
            className="rounded-lg bg-ink-accent px-5 py-3 font-semibold hover:bg-ink-accentHi disabled:opacity-50"
          >
            {busy ? '…' : 'Post'}
          </button>
        </div>
        {/* Unlabelled on purpose. Brighter means the note goes the other way. */}
        <button
          type="button"
          onClick={() => { setAdmin(!admin); setCode(''); setErr(false) }}
          aria-pressed={admin}
          className={`mt-3 block w-full text-center text-xs ${admin ? 'text-ink-accent' : 'text-white/25 hover:text-white/60'}`}
        >
          {admin ? '●' : '·'}
        </button>
      </form>
    </div>
  )
}
