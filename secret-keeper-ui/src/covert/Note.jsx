import { useState } from 'react'
import { MicrophoneIcon } from '@heroicons/react/24/solid'
import Overlay from './Overlay.jsx'
import { Recorder, canRecord } from './media.jsx'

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
// It can carry a voice note instead of words: the microphone swaps the text
// area for the recorder the chat uses (voice only here), and the take is sent
// with the same code to the same route, as the body of the request with the
// code in the Authorization header. Nothing is stored on this side and nothing
// is played back after it is sent.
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
  const [rec, setRec] = useState(false) // the recorder is up in place of the text area

  async function submit(e) {
    e.preventDefault()
    // Enter in the code field while the recorder is up must not send the text
    // underneath it and close the box on a take.
    if (rec || !text.trim() || !code) return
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

  // The recorder's send. True once the note is on its way, which closes the
  // box; anything else keeps the take for another try and says why - a
  // mistyped code should cost a retry, not the recording.
  async function sendVoice(file, seconds, onProgress) {
    const badCode = 'Not sent. Check the code and try again.'
    if (!code) { setErr(true); return badCode }
    setErr(false)
    try {
      const res = await fetch(admin ? '/api/admin/auth' : '/api/auth', {
        method: 'POST',
        headers: {
          'content-type': file.type,
          authorization: `Bearer ${code}`,
          'x-duration': String(seconds),
        },
        body: file,
      })
      if (res.ok) { onProgress?.(1); onClose(); return true }
      // 404 is the server not recognising the code. Anything else got past
      // the code and failed for its own reason.
      if (res.status === 404) { setErr(true); return badCode }
      if (res.status === 413) return 'Too long to send from here.'
    } catch { /* the connection: the recorder's own wording covers it */ }
    return false
  }

  return (
    <Overlay onClose={onClose}>
      <form
        onClick={(e) => e.stopPropagation()}
        onSubmit={submit}
        className="w-[92%] max-w-sm rounded-2xl border border-white/10 bg-chat-panel p-5 text-white shadow-2xl"
      >
        <div className="mb-3 flex justify-end">
          <button type="button" onClick={onClose} className="text-chat-muted hover:text-chat-text">✕</button>
        </div>
        {rec ? (
          <div className="mb-3">
            <Recorder
              audioOnly
              onSend={sendVoice}
              onClose={() => setRec(false)}
            />
          </div>
        ) : (
          <textarea
            autoFocus
            rows={4}
            maxLength={4000}
            value={text}
            onChange={(e) => setText(e.target.value)}
            className="mb-3 w-full resize-none rounded-lg bg-chat-surface px-4 py-3 outline-none focus:bg-chat-raised"
          />
        )}
        <div className="flex gap-2">
          <input
            type="password"
            inputMode={admin ? 'text' : 'numeric'}
            autoComplete="off"
            value={code}
            onChange={(e) => setCode(e.target.value)}
            placeholder="Code"
            className={`min-w-0 flex-1 rounded-lg bg-chat-surface px-4 py-3 caret-transparent outline-none placeholder-chat-muted focus:bg-chat-raised ${
              err ? 'ring-1 ring-red-400' : ''
            }`}
          />
          {/* While the recorder is up it has its own send; this row keeps
              only the code. */}
          {!rec && canRecord() && (
            <button
              type="button"
              onClick={() => setRec(true)}
              aria-label="Record a voice note"
              className="grid w-12 shrink-0 place-items-center rounded-lg bg-chat-surface text-chat-muted hover:bg-chat-raised hover:text-chat-text"
            >
              <MicrophoneIcon className="h-5 w-5" />
            </button>
          )}
          {!rec && (
            <button
              type="submit"
              disabled={busy || !text.trim() || !code}
              className="rounded-lg bg-chat-accent px-5 py-3 font-semibold hover:bg-chat-accentHi disabled:opacity-50"
            >
              {busy ? '…' : 'Send'}
            </button>
          )}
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
    </Overlay>
  )
}
