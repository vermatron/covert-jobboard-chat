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
    },
  },
  plugins: [],
}
