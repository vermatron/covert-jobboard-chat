// Turns an Instagram post/reel link into the address of Instagram's own embed
// page, or null when the link is not one we can show inline.
//
// The result is BUILT, never passed through: scheme, host and route are
// literals here and the only thing taken from the message is the post id,
// matched against a strict charset. So whatever someone types in a message,
// the iframe in reels.jsx can only ever be pointed at
// https://www.instagram.com/<route>/<id>/embed/ and nowhere else.
//
// Not embeddable, on purpose:
//  - `/share/...` links. They are opaque tokens that only Instagram can
//    resolve, and there is no embed page for one.
//  - profiles, stories, anything else. No embed page exists.
//  - hosts with userinfo or a port, and lookalike hosts. The pattern is
//    anchored right after the scheme and requires `/` right after the host.

import { cleanUrl } from './links.js'

const POST = /^https?:\/\/(?:(?:[a-z0-9-]+\.)*instagram\.com|instagr\.am)\/(p|reel|reels|tv)\/([A-Za-z0-9_-]+)(?:[/?#.!;:]|$)/i

export function instagramEmbedUrl(url) {
  if (typeof url !== 'string') return null
  // cleanUrl first, so `/<username>/reel/<id>/` is already `/reel/<id>/`.
  const m = POST.exec(cleanUrl(url))
  if (!m) return null
  // `/reels/<id>` is the same thing as `/reel/<id>`; only the singular embeds.
  const route = m[1].toLowerCase() === 'reels' ? 'reel' : m[1].toLowerCase()
  return `https://www.instagram.com/${route}/${m[2]}/embed/`
}
