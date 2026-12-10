import { useState } from 'react'
import { useBodyLock } from './viewport.js'

// In-page passcode overlay. No URL change. Guest = code + nickname.
// Admin toggle switches to the separate admin code (no nickname).
// Any failure looks identical to "nothing here" — we just show a generic error.
export default function Passcode({ onEnter, onClose }) {
  const [admin, setAdmin] = useState(false)
  const [code, setCode] = useState('')
  const [nickname, setNickname] = useState('')
  const [err, setErr] = useState('')
  const [busy, setBusy] = useState(false)
  // The cover site must not scroll away underneath while a field is focused.
  useBodyLock()

  async function submit(e) {
    e.preventDefault()
    setBusy(true)
    setErr('')
    try {
      const url = admin ? '/api/admin/auth' : '/api/auth'
      const body = admin ? { code } : { code, nickname }
      const res = await fetch(url, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body),
      })
      if (!res.ok) { setErr('Nothing to see here.'); setBusy(false); return }
      const data = await res.json()
      onEnter(
        admin
          ? { token: data.token, role: 'admin' }
          : { token: data.token, role: 'guest', sessionId: data.sessionId, nickname },
      )
    } catch {
      setErr('Nothing to see here.')
      setBusy(false)
    }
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
        className="w-[92%] max-w-sm rounded-2xl bg-chat-panel p-6 text-white shadow-2xl border border-white/10"
      >
        <div className="mb-4 flex items-center justify-between">
          <h2 className="text-lg font-semibold">{admin ? 'Admin' : 'Enter'}</h2>
          <button type="button" onClick={onClose} className="text-chat-muted hover:text-chat-text">✕</button>
        </div>

        {!admin && (
          <input
            autoFocus
            value={nickname}
            onChange={(e) => setNickname(e.target.value)}
            placeholder="Name"
            className="mb-3 w-full rounded-lg bg-chat-surface px-4 py-3 outline-none placeholder-chat-muted focus:bg-chat-raised"
          />
        )}
        <input
          type="password"
          inputMode={admin ? 'text' : 'numeric'}
          value={code}
          onChange={(e) => setCode(e.target.value)}
          placeholder="Code"
          className="mb-3 w-full rounded-lg bg-chat-surface px-4 py-3 outline-none placeholder-chat-muted focus:bg-chat-raised"
        />

        {err && <p className="mb-3 text-sm text-red-400">{err}</p>}

        <button
          type="submit"
          disabled={busy}
          className="w-full rounded-lg bg-chat-accent py-3 font-semibold hover:bg-chat-accentHi disabled:opacity-50"
        >
          {busy ? '…' : 'Continue'}
        </button>

        <button
          type="button"
          onClick={() => { setAdmin(!admin); setErr('') }}
          className="mt-4 block w-full text-center text-xs text-white/25 hover:text-white/60"
        >
          {admin ? 'back' : '·'}
        </button>
      </form>
    </div>
  )
}
