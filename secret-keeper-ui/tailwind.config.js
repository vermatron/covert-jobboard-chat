/** @type {import('tailwindcss').Config} */
export default {
  content: [
    "./index.html",
    "./src/**/*.{js,ts,jsx,tsx}",
  ],
  theme: {
    extend: {
      colors: {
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
