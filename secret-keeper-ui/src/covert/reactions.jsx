import { useState } from 'react'

// Must mirror the six-emoji set in server/store.js (REACTIONS). Duplicated
// here rather than shared across the Node/Vite boundary - the server is the
// enforcement point (it rejects anything else), this is just what the picker
// offers.
export const REACTIONS = ['👍', '❤️', '😂', '😮', '😢', '🙏']

// Reaction bar shown under a message bubble: existing reactions from both
// parties, plus a toggle that opens the six-emoji picker.
//
// The toggle button is always visible at low opacity rather than the
// opacity-0/group-hover:opacity-100 reveal the attachment delete button uses -
// hover never fires on touch, so a hover-only affordance would be both
// invisible and untappable on a phone. Low-opacity-but-present works on both.
export function ReactionBar({ reactions, self, own, onReact }) {
  const [open, setOpen] = useState(false)
  const entries = Object.entries(reactions || {})
  const toggleTextClass = own ? 'text-black/40 hover:text-black/80' : 'text-white/40 hover:text-white/80'
  const pillClass = own ? 'bg-black/15 text-black/70' : 'bg-white/15 text-white/80'
  // Ring marks which pill is yours (so the toggle-off makes sense). Keyed to
  // the bubble background, not the actor. An opacity modifier on `current`
  // generates no CSS, which silently falls back to Tailwind's default blue
  // ring - so name a real color here.
  const selfRing = own ? 'ring-1 ring-inset ring-black/40' : 'ring-1 ring-inset ring-white/40'

  return (
    <div className="relative mt-1 flex flex-wrap items-center gap-1">
      {entries.map(([actor, emoji]) => (
        <span
          key={actor}
          className={`rounded-full px-1.5 py-0.5 text-xs ${pillClass} ${actor === self ? selfRing : ''}`}
        >
          {emoji}
        </span>
      ))}
      <button
        type="button"
        onClick={() => setOpen((o) => !o)}
        className={`rounded-full px-1 text-xs leading-none ${toggleTextClass}`}
        aria-label="Add reaction"
      >
        ⊕
      </button>
      {open && (
        <>
          {/* Full-screen transparent backdrop closes the picker on outside tap,
              same pattern as the mobile sidebar backdrop in AdminInbox. */}
          <div className="fixed inset-0 z-40" onClick={() => setOpen(false)} />
          <div className="absolute bottom-full left-0 z-50 mb-1 flex gap-1 rounded-full bg-alibaba-gray-800 px-2 py-1 shadow-lg">
            {REACTIONS.map((emoji) => (
              <button
                key={emoji}
                type="button"
                onClick={() => { onReact(emoji); setOpen(false) }}
                className="px-0.5 text-base active:scale-125"
                aria-label={`React with ${emoji}`}
              >
                {emoji}
              </button>
            ))}
          </div>
        </>
      )}
    </div>
  )
}
