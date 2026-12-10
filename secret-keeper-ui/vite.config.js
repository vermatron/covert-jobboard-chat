import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import { resolve } from 'node:path'

// https://vite.dev/config/
export default defineConfig({
  plugins: [react()],
  build: {
    rollupOptions: {
      // Two entries. `main` is the site. `console` is what sits behind the
      // sign-in: it is built to a fixed name so the server can gate that one
      // path on a token, and so the site can ask for it without the build
      // having to tell it a hash. Code both need (React, the icons) is split
      // into a shared chunk, which is public like the rest.
      input: {
        main: resolve(__dirname, 'index.html'),
        console: resolve(__dirname, 'src/covert/console.jsx'),
      },
      // 'strict' does two things this depends on. The console keeps its export
      // (Vite's default lets Rollup drop an entry's exports, and with nothing
      // exported the whole console was shaken out as dead code). And shared
      // code may not be parked inside an entry, so React goes to its own public
      // chunk instead of into console.js - where the site would have had to
      // fetch a file it has no token for.
      preserveEntrySignatures: 'strict',
      output: {
        entryFileNames: (chunk) =>
          chunk.name === 'console' ? 'assets/console.js' : 'assets/[name]-[hash].js',
      },
    },
  },
})
