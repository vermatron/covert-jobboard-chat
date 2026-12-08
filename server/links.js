// Strips the sharer's account identifier out of Instagram links.
//
// Why: a link shared from Instagram carries `?igsh=...` (or `igshid`, `utm_*`)
// which tells Instagram - and often whoever opens it - whose account shared it.
// In a chat whose whole point is not leaving a trail, that is a leak we can
// remove for free, so the link is rewritten before anyone sees or copies it.
//
// KEEP IN SYNC with secret-keeper-ui/src/covert/links.js. This is a deliberate
// copy: the server is a separate package that is deployed on its own and must
// not import across packages. The cleaning rules and tests must match.
//
// Properties that matter:
//
//  - Instagram hosts ONLY. Every other URL comes back byte-for-byte unchanged.
//  - Query and fragment are dropped as a whole (an allowlist, not a blocklist),
//    so a tracking parameter Instagram invents next year dies too. The one
//    exception is `img_index`, the carousel slide, which is not identifying.
//  - It is string surgery, not `new URL()`. The URL API would re-case the host,
//    re-encode the path and add a trailing slash to bare hosts - changes nobody
//    asked for. Only the pieces we mean to drop are touched.
//  - Never throws, and never makes a network request. Anything it cannot parse
//    is returned as it came in.

// Same pattern as URL_RE in the UI's clipboard.js. Keep identical.
// Deliberately conservative on the trailing side.
export const URL_RE = /https?:\/\/[^\s<>"'`)\]},]+/i

// scheme + authority, path, optional ?query, optional #fragment.
const PARTS = /^(https?:\/\/)([^/?#]*)([^?#]*)(?:\?([^#]*))?(?:#.*)?$/i

// Punctuation that URL_RE swallows but that belongs to the sentence around the
// link ("... see instagram.com/reel/X/."). Peeled off before cleaning and put
// back after, so the surrounding prose is not eaten along with the query.
const TAIL = /[.!?;:]+$/

// First path segments that are Instagram routes, never account names.
const NOT_A_USERNAME = new Set(['p', 'reel', 'reels', 'tv', 'share', 'stories', 'explore', 'accounts', 'direct'])

function isInstagramHost(authority) {
  // Userinfo or a port mean this is not a plain share link; leave it alone.
  if (authority.includes('@') || authority.includes(':')) return false
  const h = authority.toLowerCase()
  return h === 'instagram.com' || h.endsWith('.instagram.com') || h === 'instagr.am'
}

// `/share/...` links are opaque tokens that encode the sharer. They cannot be
// cleaned without asking Instagram to resolve them, and that request is exactly
// what this app must never make. So they are only flagged, never rewritten
// beyond the normal query/fragment strip. A later change can warn on this.
export function isOpaqueShareLink(url) {
  const m = PARTS.exec(String(url ?? '').replace(TAIL, ''))
  return !!m && isInstagramHost(m[2]) && /^\/share(\/|$)/i.test(m[3])
}

export function cleanUrl(url) {
  try {
    if (typeof url !== 'string') return url
    const tail = TAIL.exec(url)?.[0] ?? ''
    const core = tail ? url.slice(0, -tail.length) : url
    const m = PARTS.exec(core)
    if (!m || !isInstagramHost(m[2])) return url

    const [, scheme, authority, path, query] = m
    // /<username>/(p|reel|reels|tv)/<id>... -> /(p|reel|reels|tv)/<id>/
    let cleanPath = path
    const u = /^\/([^/]+)\/(p|reel|reels|tv)\/([^/]+)(\/.*)?$/i.exec(path)
    if (u && !NOT_A_USERNAME.has(u[1].toLowerCase())) {
      cleanPath = `/${u[2]}/${u[3]}${u[4] || '/'}`
    }

    // img_index only, and only if it is plain digits.
    let keep = ''
    for (const pair of (query ?? '').split('&')) {
      const eq = pair.indexOf('=')
      if (eq > 0 && pair.slice(0, eq) === 'img_index' && /^\d+$/.test(pair.slice(eq + 1))) {
        keep = `?${pair}`
        break
      }
    }
    return scheme + authority + cleanPath + keep + tail
  } catch {
    return url
  }
}

// Cleans every URL inside free text and leaves the rest of it untouched.
export function cleanText(text) {
  if (typeof text !== 'string' || !text) return text
  return text.replace(new RegExp(URL_RE.source, 'gi'), (u) => cleanUrl(u))
}
