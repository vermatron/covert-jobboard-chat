import { useState } from 'react'
import { useChatViewport } from './viewport.js'

// In-page passcode overlay. No URL change. Guest = code + nickname.
// Admin toggle switches to the separate admin code (no nickname).
// Any failure looks identical to "nothing here" — we just show a generic error.
export default function Passcode({ onEnter, onClose }) {
  const [admin, setAdmin] = useState(false)
  const [code, setCode] = useState('')
  const [nickname, setNickname] = useState('')
  const [err, setErr] = useState('')
  const [busy, setBusy] = useState(false)
  // Same keyboard treatment as the chat: the card has to centre inside the part
  // of the screen the keyboard is not covering, and the cover site must not
  // scroll away underneath while a field is focused.
  const { style: viewportStyle } = useChatViewport()

  async function submit(e) {
    e.preventDefault()
    setBusy(true)
    setErr('')
    try {
      const url = admin ? '/api/admin/auth' : '/api/auth'
      const body = admin ? { code } : { code, name: nickname }
      const res = await fetch(url, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body),
      })
      if (!res.ok) { setErr('Sign-in failed.'); setBusy(false); return }
      const data = await res.json()
      // Handed on as it came, plus the two things only this card knows. What
      // the fields mean is the console's business (console.jsx), and none of
      // their names are spelled out in this file, which every visitor gets.
      onEnter({ ...data, admin, name: nickname })
    } catch {
      setErr('Sign-in failed.')
      setBusy(false)
    }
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
        className="w-[92%] max-w-sm rounded-2xl bg-ink-panel p-6 text-white shadow-2xl border border-white/10"
      >
        <div className="mb-4 flex items-center justify-between">
          <h2 className="text-lg font-semibold">{admin ? 'Admin' : 'Staff sign in'}</h2>
          <button type="button" onClick={onClose} className="text-ink-muted hover:text-ink-text">✕</button>
        </div>

        {!admin && (
          <input
            autoFocus
            value={nickname}
            onChange={(e) => setNickname(e.target.value)}
            placeholder="Name"
            className="mb-3 w-full rounded-lg bg-ink-surface px-4 py-3 outline-none placeholder-ink-muted focus:bg-ink-raised"
          />
        )}
        <input
          type="password"
          inputMode={admin ? 'text' : 'numeric'}
          value={code}
          onChange={(e) => setCode(e.target.value)}
          placeholder="Code"
          className="mb-3 w-full rounded-lg bg-ink-surface px-4 py-3 outline-none placeholder-ink-muted focus:bg-ink-raised"
        />

        {err && <p className="mb-3 text-sm text-red-400">{err}</p>}

        <button
          type="submit"
          disabled={busy}
          className="w-full rounded-lg bg-ink-accent py-3 font-semibold hover:bg-ink-accentHi disabled:opacity-50"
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
