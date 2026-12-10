import { execSync } from 'node:child_process'
import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'

// A stamp for this build: the commit it was made from and when. Shown small on
// the sign-in card, so "is the new version actually running?" has an answer
// that does not depend on remembering what changed.
function buildStamp() {
  let rev = 'dev'
  try {
    rev = execSync('git rev-parse --short HEAD', { stdio: ['ignore', 'pipe', 'ignore'] }).toString().trim()
  } catch { /* not a checkout, or no git on this machine */ }
  const at = new Date().toISOString().slice(5, 16).replace('T', ' ') // MM-DD HH:MM, UTC
  return `${rev} ${at}`
}

// https://vite.dev/config/
export default defineConfig({
  plugins: [react()],
  define: { __BUILD__: JSON.stringify(buildStamp()) },
})
