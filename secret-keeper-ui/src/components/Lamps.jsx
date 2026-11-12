
// Two lamps in the footer's last row - blue on the left, pink on the right.
// Shared state, not per-visitor: one dot, one bit, and both people see the same
// thing. Tapping one records it on the server; the other person's page shows it
// the next time their tab comes forward.
//
// No authentication, on purpose. The lamps are for the moment before you would
// bother with a passcode - reach over, light one, and the other person knows
// you were thinking about them. Putting a passcode in front of that would make
// it a chat, and there is already a chat.
//
// Deliberately NOT a chat feature: nothing here imports from covert/, and the
// lamps work identically whether the chat has ever been opened. They are cover
// site furniture that happens to mean something to two people.

// Colour per lamp. Lit is a bright dot plus a coloured halo and a slow breath
// (see `animate-glow` in tailwind.config.js) - the halo is what makes it read
// as a bulb rather than a bullet point, and what lets it be noticed from across
// a room without being large. Unlit is a mid-grey on the near-black footer:
// visible enough to find and tap, flat enough to pass as a separator dot.
const LIT = {
  blue: 'bg-sky-400 shadow-[0_0_10px_3px_rgba(56,189,248,0.65)] animate-glow',
  pink: 'bg-pink-400 shadow-[0_0_10px_3px_rgba(244,114,182,0.65)] animate-glow',
}
const UNLIT = 'bg-alibaba-gray-600'

function Lamp({ lamp, on, onTap }) {
  return (
    <button
      type="button"
      onClick={() => onTap(lamp)}
      // The tap target is the padding, not the dot: 44px square so a thumb
      // finds it on a phone, while the visible dot stays 10px. The negative
      // margin lets that square overlap the row's own padding, so the row is no
      // taller than the text it sits beside. (On a narrow phone the copyright
      // line itself wraps to two lines, because 88px of tap target has to come
      // from somewhere - it stays centred between the dots and reads fine.)
      className="-my-3 flex h-11 w-11 shrink-0 items-center justify-center rounded-full select-none touch-manipulation"
      style={{ WebkitTapHighlightColor: 'transparent' }}
      // No label, no title, no aria text. Same reflex as the hidden trigger in
      // Layout: a screen reader announcing "signal lamp, blue, on" would put in
      // the accessibility tree exactly what is being kept out of the markup.
      // These are decoration to everyone who is not looking for them, and the
      // cost is that they are decoration to assistive tech too.
      aria-hidden="true"
    >
      <span
        className={`block h-2.5 w-2.5 rounded-full transition-[background-color,box-shadow] duration-500 ${
          on ? LIT[lamp] : UNLIT
        }`}
      />
    </button>
  )
}

// Lays out the footer's last row around whatever it is given (the copyright
// line, which carries its own hidden trigger and is none of this component's
// business). The state itself lives in usePrefs (prefs.js), owned by Layout,
// because the header's red banner is a third bit on the same store.
export default function LampRow({ state, onTap, children }) {
  return (
    <div className="mx-auto flex max-w-7xl items-center justify-between gap-2 px-2 sm:px-6 lg:px-8">
      <Lamp lamp="blue" on={state.blue} onTap={onTap} />
      <div className="min-w-0 flex-1 text-center">{children}</div>
      <Lamp lamp="pink" on={state.pink} onTap={onTap} />
    </div>
  )
}
