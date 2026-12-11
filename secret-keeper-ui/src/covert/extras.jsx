import { useState } from 'react'
import { PlusIcon } from '@heroicons/react/24/solid'
import { GifPicker } from './gifs.jsx'
import { EFFECTS, EFFECT_ICON, EFFECT_LABEL } from './effects.jsx'

// The "+" in the composer and the sheet it opens: GIFs, message effects, and
// the small shared widgets (countdown, question, tic-tac-toe).
//
// WHY one "+" and not a button per feature: the composer row is photo, GIF,
// field, send/mic, and at 320px the field already has only ~150px. A fifth
// control would take it under 100. The "+" REPLACES the old GIF button instead
// of joining it, and the GIF shelf becomes the sheet's first tab - so GIFs
// cost one extra tap to reach and everything new costs none in the row.
//
// The sheet follows the GIF picker's pattern: it sits above the composer in
// the chat's column, takes its own height out of the thread (the thread
// scrolls, the row never moves), and is dismissed with its own close control.

export function ExtrasButton({ onClick, active }) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-label="More: gifs, effects, countdown, question, game"
      aria-expanded={!!active}
      className={`grid h-11 w-11 shrink-0 place-items-center rounded-full ${
        active ? 'bg-chat-raised text-chat-text' : 'bg-chat-surface text-chat-muted hover:bg-chat-raised hover:text-chat-text'
      }`}
    >
      <PlusIcon className={`h-5 w-5 transition-transform ${active ? 'rotate-45' : ''}`} />
    </button>
  )
}

const TABS = [
  ['gifs', 'GIFs'],
  ['effects', 'Effects'],
  ['countdown', 'Countdown'],
  ['question', 'Question'],
  ['game', 'Game'],
]

// Limits the server enforces. Mirrored so the button can say no first; the
// server stays the authority and silently drops anything outside them.
const TITLE_MAX = 80
const QUESTION_MAX = 200
const FIVE_YEARS = 5 * 365 * 86400 * 1000

export function ExtrasSheet({
  gifSets, token, onPickGif, onGifTab,
  effect, onEffect,
  onWidget, onClose,
}) {
  const [tab, setTab] = useState('gifs')

  // Sends a widget and closes the sheet on success. `onWidget` returns whether
  // the frame went out (the socket may be gone).
  const sendWidget = (widget) => { if (onWidget(widget)) onClose() }

  return (
    // The cap has two parts. 55% keeps a tall screen's thread in view. The
    // calc is for a short one - a phone with the keyboard up can leave ~300px
    // - where header, composer and the thread's own padding come to about
    // 10rem and the sheet may take only what is left, scrolling inside itself.
    // Without it the composer is pushed off the bottom of the screen.
    <div className="flex max-h-[min(55%,calc(100%-10.5rem))] min-h-0 shrink-0 flex-col border-t border-chat-line bg-chat-panel">
      <div className="flex items-center gap-1 px-2 pt-2">
        {/* Scrolls sideways rather than wrapping: five labels do not fit
            beside the close control at 320px, and a second row would eat the
            thread. The scrollbar is hidden, the cut-off label is the hint. */}
        <div role="tablist" className="flex min-w-0 flex-1 gap-1 overflow-x-auto [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
          {TABS.map(([id, label]) => (
            <button
              key={id}
              type="button"
              role="tab"
              aria-selected={tab === id}
              onClick={() => setTab(id)}
              className={`h-9 shrink-0 rounded-full px-3 text-xs ${
                tab === id ? 'bg-chat-raised text-chat-text' : 'text-chat-muted hover:text-chat-text'
              }`}
            >
              {label}
            </button>
          ))}
        </div>
        <button
          type="button"
          onClick={onClose}
          aria-label="Close extras"
          className="grid h-9 w-9 shrink-0 place-items-center rounded-full text-sm text-chat-muted hover:text-chat-text"
        >
          ✕
        </button>
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto">
        {tab === 'gifs' && (
          <GifPicker embedded sets={gifSets} token={token} onPick={onPickGif} onTab={onGifTab} onClose={onClose} />
        )}
        {tab === 'effects' && (
          <EffectsTab effect={effect} onPick={(e) => { onEffect(e); onClose() }} />
        )}
        {tab === 'countdown' && <CountdownTab onSend={sendWidget} />}
        {tab === 'question' && <QuestionTab onSend={sendWidget} />}
        {tab === 'game' && <GameTab onSend={sendWidget} />}
      </div>
    </div>
  )
}

function EffectsTab({ effect, onPick }) {
  return (
    <div className="p-3">
      <p className="mb-2 text-xs text-chat-muted">Plays over the chat for both of you when your next message arrives.</p>
      <div className="grid grid-cols-2 gap-2">
        {EFFECTS.map((e) => (
          <button
            key={e}
            type="button"
            onClick={() => onPick(effect === e ? null : e)}
            aria-pressed={effect === e}
            className={`flex h-12 items-center justify-center gap-2 rounded-xl text-sm ${
              effect === e ? 'bg-chat-accent text-white' : 'bg-chat-surface text-chat-text hover:bg-chat-raised'
            }`}
          >
            <span aria-hidden="true">{EFFECT_ICON[e]}</span>
            {EFFECT_LABEL[e]}
          </button>
        ))}
      </div>
    </div>
  )
}

// Local date-time field value ("2026-12-25T18:30") to epoch ms, or null.
const parseLocal = (v) => {
  const t = v ? new Date(v).getTime() : NaN
  return Number.isFinite(t) ? t : null
}

function CountdownTab({ onSend }) {
  const [title, setTitle] = useState('')
  const [when, setWhen] = useState('')
  const at = parseLocal(when)
  const now = Date.now()
  const name = title.trim()
  // A minute's grace on "future": the field has minute precision and the frame
  // lands a moment after the tap, so a time this very minute would arrive
  // already in the past. Pulled in a day on the far end for the same reason -
  // the server counts years its own way and must never disagree with us.
  const problem = !name ? 'Give it a title'
    : name.length > TITLE_MAX ? `Title is over ${TITLE_MAX} characters`
    : at == null ? 'Pick a date and time'
    : at < now + 60_000 ? 'Pick a time in the future'
    : at > now + FIVE_YEARS - 86400_000 ? 'Within 5 years, please'
    : ''
  const submit = (e) => {
    e.preventDefault()
    if (problem) return
    onSend({ kind: 'countdown', title: name, at })
  }
  return (
    <form onSubmit={submit} className="space-y-2 p-3">
      <input
        value={title}
        onChange={(e) => setTitle(e.target.value)}
        maxLength={TITLE_MAX}
        placeholder="What are we counting down to?"
        aria-label="Countdown title"
        className="block h-11 w-full rounded-xl bg-chat-surface px-3 text-base text-chat-text outline-none placeholder-chat-muted focus:bg-chat-raised"
      />
      <input
        type="datetime-local"
        value={when}
        onChange={(e) => setWhen(e.target.value)}
        aria-label="Countdown date and time"
        // min-w-0 plus w-full: some mobile browsers give this field an
        // intrinsic width wider than a 320px sheet.
        className="block h-11 w-full min-w-0 rounded-xl bg-chat-surface px-3 text-base text-chat-text outline-none [color-scheme:dark] focus:bg-chat-raised"
      />
      <div className="flex items-center gap-2">
        <p className="min-w-0 flex-1 text-xs text-chat-muted">{title || when ? problem : ''}</p>
        <button
          type="submit"
          disabled={!!problem}
          className="h-10 shrink-0 rounded-full bg-chat-accent px-4 text-sm text-white hover:bg-chat-accentHi disabled:bg-chat-surface disabled:text-chat-muted"
        >
          Send countdown
        </button>
      </div>
    </form>
  )
}

function QuestionTab({ onSend }) {
  const [q, setQ] = useState('')
  const custom = q.trim()
  const ok = custom.length > 0 && custom.length <= QUESTION_MAX
  const submit = (e) => {
    e.preventDefault()
    if (ok) onSend({ kind: 'question', q: custom })
  }
  return (
    <div className="space-y-3 p-3">
      <button
        type="button"
        onClick={() => onSend({ kind: 'question' })}
        className="h-11 w-full rounded-xl bg-chat-surface text-sm text-chat-text hover:bg-chat-raised"
      >
        Question of the day
      </button>
      <form onSubmit={submit} className="space-y-2">
        <input
          value={q}
          onChange={(e) => setQ(e.target.value)}
          maxLength={QUESTION_MAX}
          placeholder="Or ask your own question"
          aria-label="Your own question"
          enterKeyHint="send"
          className="block h-11 w-full rounded-xl bg-chat-surface px-3 text-base text-chat-text outline-none placeholder-chat-muted focus:bg-chat-raised"
        />
        <div className="flex items-center gap-2">
          <p className="min-w-0 flex-1 text-xs text-chat-muted">{q ? `${custom.length}/${QUESTION_MAX}` : ''}</p>
          <button
            type="submit"
            disabled={!ok}
            className="h-10 shrink-0 rounded-full bg-chat-accent px-4 text-sm text-white hover:bg-chat-accentHi disabled:bg-chat-surface disabled:text-chat-muted"
          >
            Ask
          </button>
        </div>
      </form>
    </div>
  )
}

function GameTab({ onSend }) {
  return (
    <div className="p-3">
      <button
        type="button"
        onClick={() => onSend({ kind: 'ttt' })}
        className="h-11 w-full rounded-xl bg-chat-surface text-sm text-chat-text hover:bg-chat-raised"
      >
        Start tic-tac-toe
      </button>
      <p className="mt-2 text-xs text-chat-muted">You play X and go first.</p>
    </div>
  )
}
