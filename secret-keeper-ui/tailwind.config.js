/** @type {import('tailwindcss').Config} */
export default {
  // Listed by hand, not globbed over src/: this file builds the stylesheet
  // every visitor gets, and the console under src/covert/ has its own
  // (tailwind.console.config.js), which ships inside the console itself.
  content: [
    "./index.html",
    "./src/*.{js,jsx}",
    "./src/pages/**/*.{js,jsx}",
    "./src/components/**/*.{js,jsx}",
    "./src/covert/Passcode.jsx",
    "./src/covert/Note.jsx",
  ],
  theme: {
    extend: {
      colors: {
        // The dark card the staff sign-in and the notice box are drawn on.
        ink: {
          panel: '#121A24',
          surface: '#1C2633',
          raised: '#26323F',
          accent: '#3D82F7',
          accentHi: '#2A6BE0',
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
      },
      animation: {
        glow: 'glow 3.2s ease-in-out infinite',
      },
    },
  },
  plugins: [],
}
