import { useState } from 'react'

// Must mirror the six-emoji set in server/store.js (REACTIONS). Duplicated
// here rather than shared across the Node/Vite boundary - the server is the
// enforcement point (it rejects anything else), this is just what the picker
// offers.
export const REACTIONS = ['👍', '❤️', '😂', '😮', '😢', '🙏']

// How a reaction is DRAWN, which for the heart is not how it is stored. On the
// wire and on disk it stays '❤️' - the server only accepts the six above, and
// every heart already in a transcript is that one - but on screen it is the
// card-suit heart.
//
// It is an inline SVG, not the U+2665 character. As text the suit heart comes
// out of whatever font the device picks: about half the size of the emoji
// beside it on one phone, and swapped back for the emoji heart on another. A
// path is the same shape and the same size everywhere. It is sized in em so it
// follows the font size of wherever it is used (pill, picker, the double-tap
// pop), and 1.15em with a small drop is what makes it sit level with, and as
// big as, the five real emoji next to it.
export function Emoji({ emoji }) {
  if (emoji !== '❤️') return emoji
  return (
    <svg
      viewBox="0 0 24 24"
      aria-hidden="true"
      className="inline-block h-[1.15em] w-[1.15em] fill-red-500 align-[-0.2em]"
    >
      <path d="M12 22.5C9.6 19.2 1 13.6 1 7.6 1 4.2 3.6 1.5 6.8 1.5c2.2 0 4.1 1.2 5.2 3.1 1.1-1.9 3-3.1 5.2-3.1C20.4 1.5 23 4.2 23 7.6c0 6-8.6 11.6-11 14.9z" />
    </svg>
  )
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
