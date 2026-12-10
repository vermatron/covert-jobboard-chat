/** @type {import('tailwindcss').Config} */
// The stylesheet for everything under src/covert/. It is a separate build from
// tailwind.config.js because of where it ends up: console.css is imported as a
// string by src/covert/console.jsx, so these classes travel inside the console
// file, which the server only hands to someone holding a token. The public
// stylesheet carries none of them.
//
// Utilities only - the base layer and the font come from the public sheet,
// which is always on the page first.
export default {
  content: ["./src/covert/**/*.{js,jsx}"],
  theme: {
    extend: {
      colors: {
        // Reviewable boundary: a `chat-*` class anywhere outside src/covert/ is
        // a mistake - it would not be in the public sheet, and should not be.
        //
        // Accent is blue, not the messenger-green the surfaces suggest - green
        // already means "something is waiting for you" on the cover site, and a
        // green send button would be the one place those two vocabularies
        // overlap. `mine` is deeper than `accent` so white text and a
        // white-tinted timestamp both clear 4.5:1 on an own bubble; the old
        // orange bubble needed black-tinted text to manage that at all.
        chat: {
          bg: '#0A0F16',       // behind the transcript
          panel: '#121A24',    // header, composer, thread list, gif sheet
          surface: '#1C2633',  // incoming bubble, inputs
          raised: '#26323F',   // hover / popovers
          line: '#222E3B',     // hairlines
          mine: '#1D53C6',     // own bubble
          accent: '#3D82F7',   // send, links, dividers, quote bar
          accentHi: '#2A6BE0', // accent hover
          text: '#E8EDF4',
          muted: '#93A0B4',
        },
        // Passcode.jsx and Note.jsx are public and use this name; they are in
        // this glob too, so the same classes resolve here.
        ink: {
          panel: '#121A24',
          surface: '#1C2633',
          raised: '#26323F',
          accent: '#3D82F7',
          accentHi: '#2A6BE0',
          text: '#E8EDF4',
          muted: '#93A0B4',
        },
      },
      fontFamily: {
        sans: ['Inter', 'system-ui', '-apple-system', 'sans-serif'],
      },
      keyframes: {
        // The heart that answers a double tap on a bubble: in fast, out slow,
        // and it ends invisible so nothing is left sitting on the message.
        'heart-pop': {
          '0%': { opacity: '0', transform: 'scale(0.4)' },
          '25%': { opacity: '1', transform: 'scale(1.25)' },
          '45%': { opacity: '1', transform: 'scale(1)' },
          '100%': { opacity: '0', transform: 'scale(1)' },
        },
      },
      animation: {
        'heart-pop': 'heart-pop 0.7s ease-out forwards',
      },
    },
  },
  plugins: [],
}
