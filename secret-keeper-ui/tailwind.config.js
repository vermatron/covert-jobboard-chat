/** @type {import('tailwindcss').Config} */
export default {
  content: [
    "./index.html",
    "./src/**/*.{js,ts,jsx,tsx}",
  ],
  theme: {
    extend: {
      colors: {
        // The covert chat's own palette. Kept as a SEPARATE group rather than
        // repainting alibaba.* below, because the cover site must not move: its
        // orange is a disguise and its green icons are the signal channel.
        //
        // Reviewable boundary: an `alibaba-*` class under src/covert/ is a
        // mistake, and so is a `chat-*` class anywhere else.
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
        alibaba: {
          orange: '#FF6A00',
          darkOrange: '#E65500',
          blue: '#0081FF',
          darkBlue: '#0066CC',
          gray: {
            50: '#F7F8FA',
            100: '#F0F0F0',
            200: '#E0E0E0',
            300: '#CCCCCC',
            400: '#999999',
            500: '#666666',
            600: '#555555',
            700: '#333333',
            800: '#222222',
            900: '#111111',
          }
        }
      },
      fontFamily: {
        sans: ['Inter', 'system-ui', '-apple-system', 'sans-serif'],
      },
      // A lit footer lamp breathes rather than sitting still, which is what
      // separates "a bulb is on" from "a dot is that colour" at a glance.
      // Slow and shallow on purpose: fast enough to catch a passing eye,
      // gentle enough that nobody reads it as an alert.
      keyframes: {
        glow: {
          '0%, 100%': { opacity: '1' },
          '50%': { opacity: '0.55' },
        },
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
        glow: 'glow 3.2s ease-in-out infinite',
        'heart-pop': 'heart-pop 0.7s ease-out forwards',
      },
    },
  },
  plugins: [],
}
