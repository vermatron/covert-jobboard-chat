// Clipboard + URL helpers for the chat bubbles.
//
// Why there is a fallback at all: this app is served over PLAIN HTTP from a
// Raspberry Pi on a home network (http://192.168.x.x:8080). That is not a secure
// context, so `navigator.clipboard` is either absent or rejects in every
// mainstream browser. The async clipboard API is tried first - it becomes the
// only path the day this is served over TLS - but the deprecated
// `document.execCommand('copy')` is what actually works today.
//
// Nothing here may disturb the auth timers. useCovert.js locks the chat on
// window `blur` and `visibilitychange`; moving focus BETWEEN elements inside the
// document fires neither, so the off-screen textarea below is safe. It is
// attached and removed synchronously and the previously focused element gets
// focus back, so the composer keeps the caret.

// Deliberately conservative on the trailing side: stop at whitespace and at the
// characters that most often sit right after a pasted link in prose.
export const URL_RE = /https?:\/\/[^\s<>"'`)\]},]+/i

// First http(s) URL in a message, or null. Drives both the "copy link" label
// and the link styling in the bubble.
export function firstUrl(text) {
  return String(text ?? '').match(URL_RE)?.[0] ?? null
}

// Split text into plain and URL parts for rendering. URLs are styled but never
// turned into anchors - see the comment in MessageBubble.jsx.
export function splitUrls(text) {
  const s = String(text ?? '')
  const re = new RegExp(URL_RE.source, 'gi')
  const parts = []
  let last = 0
  for (const m of s.matchAll(re)) {
    if (m.index > last) parts.push({ url: false, value: s.slice(last, m.index) })
    parts.push({ url: true, value: m[0] })
    last = m.index + m[0].length
  }
  if (last < s.length) parts.push({ url: false, value: s.slice(last) })
  return parts
}

// Put `text` on the clipboard. Returns true if it landed, so the caller can show
// a confirmation only when it actually worked.
export async function copyText(text) {
  if (!text) return false
  try {
    if (window.isSecureContext && navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text)
      return true
    }
  } catch {
    // Permission denied, or a browser that rejects outside a user gesture it
    // recognises. Fall through rather than giving up.
  }
  return legacyCopy(text)
}

function legacyCopy(text) {
  const active = document.activeElement
  const ta = document.createElement('textarea')
  ta.value = text
  ta.setAttribute('readonly', '')
  // Off-screen rather than display:none - a hidden element cannot be selected.
  // 16px font size keeps iOS from zooming if it ever does paint a frame.
  ta.style.cssText = 'position:fixed;top:-1000px;left:0;opacity:0;font-size:16px'
  document.body.appendChild(ta)
  let ok = false
  try {
    ta.select()
    ta.setSelectionRange(0, text.length) // iOS Safari ignores select() alone
    ok = document.execCommand('copy')
  } catch {
    ok = false
  }
  ta.remove()
  if (active instanceof HTMLElement) active.focus() // give the composer its caret back
  return ok
}
