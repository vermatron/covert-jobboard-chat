import { useState } from 'react'

// Must mirror the six-emoji set in server/store.js (REACTIONS). Duplicated
// here rather than shared across the Node/Vite boundary - the server is the
// enforcement point (it rejects anything else), this is just what the picker
// offers.
export const REACTIONS = ['👍', '❤️', '😂', '😮', '😢', '🙏']

// How a reaction is DRAWN, which for the heart is not how it is stored. On the
// wire and on disk it stays '❤️' - the server only accepts the six above, and
// every heart already in a transcript is that one - but on screen it is the
// card-suit heart. U+FE0E asks for the text glyph rather than the emoji
// picture, which is what lets the colour below apply; without it a phone swaps
// the emoji heart straight back in.
export function Emoji({ emoji }) {
  if (emoji !== '❤️') return emoji
  return <span className="font-sans text-red-500">{'\u2665\uFE0E'}</span>
}

// Reaction bar shown under a message bubble: existing reactions from both
// parties, plus a toggle that opens the six-emoji picker.
//
// The toggle button is always visible at low opacity rather than the
// opacity-0/group-hover:opacity-100 reveal the attachment delete button uses -
// hover never fires on touch, so a hover-only affordance would be both
// invisible and untappable on a phone. Low-opacity-but-present works on both.
//
// There used to be an `own` prop flipping every tint to black, because own
// bubbles were bright orange and white-on-orange was ~1.5:1. Own bubbles are now
// dark blue like the incoming ones, so one set of white tints reads on both and
// that whole branch is gone.
export function ReactionBar({ reactions, self, onReact }) {
  const [open, setOpen] = useState(false)
  const entries = Object.entries(reactions || {})

  return (
    <div className="relative flex flex-wrap items-center gap-1">
      {entries.map(([actor, emoji]) => (
        <span
          key={actor}
          // Ring marks which pill is yours, so the toggle-off makes sense.
          className={`rounded-full bg-white/15 px-1.5 py-0.5 text-xs text-white/80 ${
            actor === self ? 'ring-1 ring-inset ring-white/40' : ''
          }`}
        >
          <Emoji emoji={emoji} />
        </span>
      ))}
      {/* No ⊕ without a handler. That is how a thread opened from the history
          panel renders read-only: existing reactions still show as pills, and
          there is no control that would write to an archived thread (the server
          refuses one anyway - this is so nothing invites the tap). */}
      {onReact && (
        <button
          type="button"
          onClick={() => setOpen((o) => !o)}
          className="rounded-full px-1 text-xs leading-none text-white/45 hover:text-white/90"
          aria-label="Add reaction"
        >
          ⊕
        </button>
      )}
      {open && (
        <>
          {/* Full-screen transparent backdrop closes the picker on outside tap,
              same pattern as the mobile sidebar backdrop in AdminInbox. */}
          <div className="fixed inset-0 z-40" onClick={() => setOpen(false)} />
          <div className="absolute bottom-full left-0 z-50 mb-1 flex gap-1 rounded-full bg-chat-raised px-2 py-1 shadow-lg">
            {REACTIONS.map((emoji) => (
              <button
                key={emoji}
                type="button"
                onClick={() => { onReact(emoji); setOpen(false) }}
                className="px-0.5 text-base active:scale-125"
                aria-label={`React with ${emoji}`}
              >
                <Emoji emoji={emoji} />
              </button>
            ))}
          </div>
        </>
      )}
    </div>
  )
}
