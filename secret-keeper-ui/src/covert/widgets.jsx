import { useEffect, useRef, useState, useSyncExternalStore } from 'react'

// Widget bubbles: a message whose body is a small shared thing rather than
// words. The record has `widget` set and no text, and the server sends each
// side ITS view of it - so everything here renders what it was given and
// nothing more. In particular there is no optimistic state: a tap sends an
// action and the board or answer changes when the `update` frame comes back.
// The server is the only authority on whose move it is and what has been said.
//
// `onAct(messageId, action)` is the chat's half; it is undefined in a
// read-only place (an archived thread, a past conversation), and then no
// control is drawn at all rather than drawn and ignored.

// What a widget message is called where its text would be: a reply preview,
// an inbox row, a quote. The server sends its own label for quotes; this is
// for the places that hold the whole message.
export function widgetLabel(w) {
  if (w?.kind === 'countdown') return '⏳ Countdown'
  if (w?.kind === 'question') return '❓ Question'
  if (w?.kind === 'ttt') return '🎮 Game'
  return '✨ Widget'
}

export function WidgetBody({ m, self, peerName, onAct }) {
  const w = m.widget
  const peer = peerName || 'They'
  if (w.kind === 'countdown') return <Countdown w={w} />
  if (w.kind === 'question') return <Question m={m} w={w} self={self} peer={peer} onAct={onAct} />
  if (w.kind === 'ttt') return <Ttt m={m} w={w} self={self} peer={peer} onAct={onAct} />
  return <p className="text-xs text-white/70">Unsupported item</p>
}

// ---- shared clock -----------------------------------------------------------
//
// One interval for the whole page, however many countdowns are on screen, and
// none at all when no countdown is mounted or all of them have arrived: the
// interval starts with the first subscriber and is cleared with the last.
// A countdown unsubscribes itself the moment it reaches zero.
const subs = new Set()
let timer = null
let tick = 0

function subscribe(fn) {
  subs.add(fn)
  if (!timer) {
    timer = setInterval(() => {
      tick += 1
      subs.forEach((f) => f())
    }, 1000)
  }
  return () => {
    subs.delete(fn)
    if (!subs.size && timer) { clearInterval(timer); timer = null }
  }
}
const idle = () => () => {}
const snapshot = () => tick

// ---- countdown ---------------------------------------------------------------

function remaining(ms) {
  const s = Math.max(0, Math.floor(ms / 1000))
  const d = Math.floor(s / 86400)
  const h = Math.floor((s % 86400) / 3600)
  const min = Math.floor((s % 3600) / 60)
  const sec = s % 60
  // Seconds only in the last hour: a days-long countdown that flickers every
  // second is noise, and the last hour is when someone is actually watching.
  if (d > 0) return `${d}d ${h}h ${min}m`
  if (h > 0) return `${h}h ${min}m`
  return `${min}m ${String(sec).padStart(2, '0')}s`
}

function Countdown({ w }) {
  const left = w.at - Date.now()
  // Re-render on the shared tick only while there is something to count. A
  // countdown that already arrived (or is added to a history page after its
  // time) never starts a timer.
  useSyncExternalStore(left > 0 ? subscribe : idle, snapshot)
  const when = new Date(w.at).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' })
  return (
    <div className="min-w-0">
      <p className="text-[11px] font-semibold uppercase tracking-wide text-white/60">Countdown</p>
      <p className="mt-0.5 break-words text-base font-semibold leading-snug">{w.title}</p>
      <p className="mt-0.5 text-xs text-white/65">{when}</p>
      {left > 0 ? (
        <p role="timer" aria-live="off" className="mt-2 rounded-lg bg-black/25 px-3 py-2 text-center text-xl font-semibold tabular-nums">
          {remaining(left)}
        </p>
      ) : (
        <p className="mt-2 rounded-lg bg-black/25 px-3 py-2 text-center text-base font-semibold">
          🎉 It's here
        </p>
      )}
    </div>
  )
}

// ---- question of the day ------------------------------------------------------

function Question({ m, w, self, peer, onAct }) {
  const other = self === 'guest' ? 'admin' : 'guest'
  const mine = w.answers?.[self]
  const theirs = w.answers?.[other]
  const iAnswered = !!w.answered?.[self] || mine != null
  const theyAnswered = !!w.answered?.[other] || theirs != null
  return (
    <div className="min-w-0">
      <p className="text-[11px] font-semibold uppercase tracking-wide text-white/60">
        {w.day ? 'Question of the day' : 'Question'}
      </p>
      <p className="mt-0.5 whitespace-pre-wrap break-words text-base font-semibold leading-snug">{w.q}</p>

      {w.revealed ? (
        <div className="mt-2 space-y-1.5">
          <Answer who="You" text={mine} />
          <Answer who={peer === 'They' ? 'Them' : peer} text={theirs} />
        </div>
      ) : iAnswered ? (
        <div className="mt-2 space-y-1.5">
          <Answer who="You" text={mine} />
          <p className="text-xs text-white/65">Waiting for {peer === 'They' ? 'them' : peer}</p>
        </div>
      ) : (
        <>
          {theyAnswered && (
            <p className="mt-2 text-xs text-white/75">
              {peer === 'They' ? 'They have' : `${peer} has`} answered - answer to see it
            </p>
          )}
          {onAct ? <AnswerForm onSend={(answer) => onAct(m.id, { answer })} />
            : <p className="mt-2 text-xs text-white/55">No answer yet</p>}
        </>
      )}
    </div>
  )
}

function Answer({ who, text }) {
  return (
    <div className="rounded-lg bg-black/25 px-2.5 py-1.5">
      <p className="text-[11px] font-semibold text-white/60">{who}</p>
      <p className="whitespace-pre-wrap break-words text-sm">{text}</p>
    </div>
  )
}

// A textarea, not an input: answers run to 500 characters and one line of a
// 320px bubble shows six of them. 16px for the same reason as the composer's
// field - anything smaller makes Safari zoom the page on focus.
function AnswerForm({ onSend }) {
  const [v, setV] = useState('')
  const [sent, setSent] = useState(false)
  const back = useRef(null)
  const ok = v.trim().length > 0 && v.trim().length <= 500 && !sent
  function submit(e) {
    e.preventDefault()
    if (!ok) return
    // An answer is final, and the update frame that follows replaces this
    // form. But the server says nothing about an answer it ignores, and a
    // dead socket sends nothing at all - so the button comes back by itself
    // rather than sitting on "Sending" for good.
    if (onSend(v.trim()) === false) return
    setSent(true)
    clearTimeout(back.current)
    back.current = setTimeout(() => setSent(false), 4000)
  }
  useEffect(() => () => clearTimeout(back.current), [])
  return (
    <form onSubmit={submit} className="mt-2 space-y-1.5">
      <textarea
        value={v}
        onChange={(e) => setV(e.target.value)}
        maxLength={500}
        rows={2}
        placeholder="Your answer"
        aria-label="Your answer"
        className="block w-full resize-none rounded-lg bg-black/30 px-2.5 py-2 text-base text-white outline-none placeholder-white/40 focus:bg-black/40"
      />
      <button
        type="submit"
        disabled={!ok}
        // Keeps the keyboard up through the tap, same as the composer's send.
        onMouseDown={(e) => e.preventDefault()}
        className="h-10 w-full rounded-lg bg-white/90 text-sm font-semibold text-chat-bg disabled:bg-white/15 disabled:text-white/50"
      >
        {sent ? 'Sending…' : 'Send answer'}
      </button>
    </form>
  )
}

// ---- tic-tac-toe --------------------------------------------------------------

function Ttt({ m, w, self, peer, onAct }) {
  const board = w.board || Array(9).fill(null)
  const line = w.line || []
  const over = !!w.winner
  const myTurn = !over && w.next === self
  const mark = (who) => (who === w.x ? 'X' : 'O')
  const peerPoss = peer === 'They' ? 'Their' : `${peer}'s`

  let status
  if (w.winner === 'draw') status = "It's a draw"
  else if (w.winner) status = w.winner === self ? 'You won' : `${peer === 'They' ? 'They' : peer} won`
  // Read-only (archived, past): nobody can move, so "your move" would lie.
  else if (!onAct) status = 'Game in progress'
  else status = myTurn ? 'Your move' : `${peerPoss} move`

  return (
    <div className="min-w-0">
      <p className="text-[11px] font-semibold uppercase tracking-wide text-white/60">Tic-tac-toe</p>
      <p className={`mt-0.5 text-sm font-semibold ${myTurn ? 'text-white' : 'text-white/80'}`}>{status}</p>
      <div className="mx-auto mt-2 grid max-w-[13rem] grid-cols-3 gap-1.5">
        {board.map((c, i) => {
          const playable = !!onAct && myTurn && c == null
          const win = line.includes(i)
          return (
            <button
              key={i}
              type="button"
              disabled={!playable}
              onClick={() => { if (playable) onAct(m.id, { cell: i }) }}
              aria-label={`Cell ${i + 1}${c ? `, ${mark(c)}` : ', empty'}`}
              className={`aspect-square rounded-lg text-3xl font-bold leading-none ${
                win ? 'bg-emerald-400/35 ring-2 ring-emerald-300' : 'bg-black/25'
              } ${c ? (mark(c) === 'X' ? 'text-white' : 'text-amber-300') : ''} ${
                playable ? 'hover:bg-black/40 active:bg-black/50' : ''
              }`}
            >
              {c ? mark(c) : ''}
            </button>
          )
        })}
      </div>
      <p className="mt-1.5 text-center text-[11px] text-white/55">
        You are {mark(self)}
      </p>
    </div>
  )
}
