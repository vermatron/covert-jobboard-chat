import { useRef, useState } from 'react'
import { ArrowRightIcon } from '@heroicons/react/24/solid'

/* global __BUILD__ */ // set by vite.config.js: commit and time of this build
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

  const sending = useRef(false) // one request at a time, whichever path asked
  const touch = useRef(null) // where a finger went down on the button's strip

  function submit(e) {
    e.preventDefault()
    go()
  }

  async function go() {
    if (sending.current) return
    sending.current = true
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
      if (!res.ok) { setErr('Nothing to see here.'); setBusy(false); sending.current = false; return }
      const data = await res.json()
      onEnter(
        admin
          ? { token: data.token, role: 'admin' }
          : { token: data.token, role: 'guest', sessionId: data.sessionId, nickname },
      )
    } catch {
      setErr('Nothing to see here.')
      setBusy(false)
      sending.current = false
    }
  }

  // On an iPhone the first tap on Continue is sometimes lost: the keyboard
  // starts to close under the finger, the page shifts, and Safari never turns
  // the touch into a click. A touch still ENDS on whatever it started on, so
  // the strip around the button submits on touchend and does not wait for a
  // click that may not come. A finger that travelled was a scroll, not a tap.
  function touchStart(e) {
    const t = e.touches[0]
    touch.current = t ? { x: t.clientX, y: t.clientY } : null
  }
  function touchEnd(e) {
    const from = touch.current
    const t = e.changedTouches[0]
    touch.current = null
    if (!from || !t || Math.hypot(t.clientX - from.x, t.clientY - from.y) > 12) return
    e.preventDefault() // no click to follow: this was it
    document.activeElement?.blur?.()
    go()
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
      className="fixed inset-0 z-50 flex items-start justify-center overflow-y-auto overscroll-contain bg-black/70 pb-4 pt-[min(3vh,1.5rem)] backdrop-blur-sm sm:items-center sm:pt-4"
      onClick={onClose}
    >
      <form
        onClick={(e) => e.stopPropagation()}
        onSubmit={submit}
        className="w-[92%] max-w-sm rounded-2xl bg-chat-panel p-4 text-white shadow-2xl border border-white/10"
      >
        <div className="mb-2 flex items-center justify-between">
          <h2 className="text-lg font-semibold">{admin ? 'Admin' : 'Enter'}</h2>
          <button type="button" onClick={onClose} className="-m-2 grid h-11 w-11 place-items-center text-chat-muted hover:text-chat-text">✕</button>
        </div>

        {!admin && (
          <input
            autoFocus
            value={nickname}
            onChange={(e) => setNickname(e.target.value)}
            placeholder="Name"
            className="mb-2 w-full rounded-lg bg-chat-surface px-4 py-2.5 outline-none placeholder-chat-muted focus:bg-chat-raised"
          />
        )}
        <input
          type="password"
          inputMode={admin ? 'text' : 'numeric'}
          value={code}
          onChange={(e) => setCode(e.target.value)}
          placeholder="Code"
          className="mb-2 w-full rounded-lg bg-chat-surface px-4 py-2.5 outline-none placeholder-chat-muted focus:bg-chat-raised"
        />

        {err && <p className="mb-3 text-sm text-red-400">{err}</p>}

        {/* Last row: the admin switch and the build stamp on the left, the
            way in on the right. The button is a round icon in the corner,
            well away from the Code field. The strip around it takes the
            touch, so a tap that lands a little off still counts. */}
        <div className="mt-3 flex items-center justify-between">
          <div className="flex items-center gap-1">
            <button
              type="button"
              onClick={() => { setAdmin(!admin); setErr('') }}
              className="-ml-2 grid h-11 min-w-[2.75rem] place-items-center px-2 text-xs text-white/25 hover:text-white/60"
            >
              {admin ? 'back' : '·'}
            </button>
            <span className="select-none text-[10px] tabular-nums text-white/30">{__BUILD__}</span>
          </div>
          <div className="-m-3 p-3" onTouchStart={touchStart} onTouchEnd={touchEnd}>
            <button
              type="submit"
              disabled={busy}
              aria-label="Continue"
              className="grid h-14 w-14 place-items-center rounded-full bg-chat-accent hover:bg-chat-accentHi disabled:opacity-50"
            >
              {busy ? '…' : <ArrowRightIcon className="h-6 w-6" />}
            </button>
          </div>
        </div>
      </form>
    </div>
  )
}
