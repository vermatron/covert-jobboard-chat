// Tap-to-play Instagram reels inside a bubble.
//
// A message with an Instagram post/reel link gets a small "Play here" control
// under its text ("Show here" for a /p/ post, which may be a photo). Tapping it mounts Instagram's own embed page in an iframe,
// inside the bubble. Nothing is requested from Instagram until that tap: a
// thread full of reels opens exactly as fast, and as quietly, as one without.
//
// How this sits with the covert machinery - read before changing any of it:
//
//  - The auth timers in useCovert.js are NOT touched, and must not be taught
//    about video. A tap inside a cross-origin iframe blurs our window, which
//    starts AWAY_MS, and touches in there never reach the idle listeners. So
//    watching without touching the chat closes it, and reloads the homepage,
//    fifteen seconds after the tap (on browsers where an iframe tap blurs the
//    window - desktop ones do). That is short enough to cut a reel off, and it
//    is still the right way round: it fails closed, and "a reel is playing" must never
//    become a way to hold the chat open. Tapping anywhere in the chat gives
//    the window its focus back and cancels the away timer as usual.
//  - The player is rendered INLINE, in the chat tree. No portal and no
//    fullscreen (same reasoning as the Viewer in attachments.jsx): lock()
//    unmounts the chat, the iframe goes with it, and the sound stops that
//    instant with no teardown code. Inline also means it can never sit on top
//    of the header's lock button; the height is capped so there is always chat
//    around it to tap.
//  - The iframe is sandboxed WITHOUT allow-popups and WITHOUT
//    allow-top-navigation. "Watch on Instagram", the logo and the profile
//    links inside the embed therefore do nothing: they cannot open a tab
//    (which would background this one), launch the app, or navigate the chat
//    away. A reel that refuses to play inline just sits there; the clean link
//    and its copy control are still in the bubble for that case.
//    allow-scripts + allow-same-origin is what the embed needs to run at all,
//    and is only dangerous for a frame on OUR origin, which this never is -
//    embedUrl.js builds the address from literals.
//  - No referrer is sent, so Instagram is not told this page's address.
//  - Instagram's embed.js is deliberately not loaded. It would run their
//    script in OUR page and resize the frame as it pleased, moving the scroll
//    position under the reader. A fixed box does neither.
//
// One player at a time, app-wide: opening a second reel closes the first, so
// two soundtracks never overlap and a long thread never holds several heavy
// embeds at once.

import { useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react'
import { EyeIcon, PlayIcon, XMarkIcon } from '@heroicons/react/24/solid'
import { instagramEmbedUrl } from './embedUrl.js'
import { splitUrls } from './clipboard.js'

// Which player is open, as a tiny module-level store rather than context: the
// bubbles are rendered from two different chats and a history view, and none
// of them should have to thread a prop through for this.
let openKey = null
const listeners = new Set()
function setOpenKey(key) {
  if (openKey === key) return
  openKey = key
  listeners.forEach((fn) => fn())
}
function subscribe(fn) {
  listeners.add(fn)
  return () => listeners.delete(fn)
}

// Embed addresses for the links in a message, in order, without repeats (the
// same reel pasted twice is one player).
export function embedsIn(text) {
  const out = []
  for (const part of splitUrls(text)) {
    if (!part.url) continue
    const src = instagramEmbedUrl(part.value)
    if (src && !out.includes(src)) out.push(src)
  }
  return out
}

// The play controls (and the open player, if it is one of these) for a message.
export function Reels({ messageId, text }) {
  const embeds = embedsIn(text)
  if (!embeds.length) return null
  return (
    <div className="mt-1.5 flex flex-col gap-1.5">
      {embeds.map((src) => (
        <Reel key={src} id={`${messageId}|${src}`} src={src} />
      ))}
    </div>
  )
}

// Instagram's embed page will not lay out narrower than this; below it the
// frame grows a horizontal scrollbar. A phone bubble is narrower, so the frame
// is always laid out at this width and scaled down to whatever the bubble has.
const EMBED_W = 326
const MAX_H = 576

// The height cap keeps chat visible around the player - somewhere to tap to
// cancel the away timer - and keeps it from ever being taller than the screen.
function fit(boxWidth) {
  const scale = Math.min(1, boxWidth / EMBED_W) || 1
  const height = Math.round(Math.min(MAX_H, window.innerHeight * 0.65))
  return { scale, height }
}

function Reel({ id, src }) {
  const open = useSyncExternalStore(subscribe, () => openKey === id)
  const box = useRef(null)

  // The store outlives the chat. Without this, a reel left open when the chat
  // locked would still be "open" in the store, and would mount itself - and
  // start talking to Instagram - the moment the chat was unlocked again.
  useEffect(() => () => { if (openKey === id) setOpenKey(null) }, [id])

  // The bubble just grew by a player's height; bring it into view rather than
  // leaving half of it under the composer. 'nearest' does nothing if it fits.
  useEffect(() => {
    if (open) box.current?.scrollIntoView({ block: 'nearest' })
  }, [open])

  // Measure before paint so the player never flashes at the wrong scale, and
  // again whenever the bubble or the window changes size (rotation, keyboard).
  const [size, setSize] = useState({ scale: 1, height: MAX_H })
  useLayoutEffect(() => {
    if (!open || !box.current) return
    const measure = () => setSize(fit(box.current.clientWidth))
    measure()
    const ro = new ResizeObserver(measure)
    ro.observe(box.current)
    window.addEventListener('resize', measure)
    return () => {
      ro.disconnect()
      window.removeEventListener('resize', measure)
    }
  }, [open])

  // The route is all we have to go on, and asking Instagram what a post is
  // would be a request made before the tap - the one thing this must not do.
  // /reel/ and /tv/ are always video, so those get the play control. /p/ can be
  // a photo, a carousel or a video; promising "Play" on what turns out to be a
  // photo reads as broken, so it gets a neutral "Show" instead.
  const video = !src.includes('/p/')

  if (!open) {
    return (
      <button
        type="button"
        onClick={() => setOpenKey(id)}
        className="flex w-fit items-center gap-1.5 rounded-full bg-black/25 py-1 pl-2 pr-3 text-xs text-white/85 hover:bg-black/35"
      >
        {video ? <PlayIcon className="h-3.5 w-3.5" /> : <EyeIcon className="h-3.5 w-3.5" />}
        {video ? 'Play here' : 'Show here'}
      </button>
    )
  }

  return (
    // Fixed width so the bubble does not reflow as the embed loads; max-w-full
    // lets a narrow phone bubble win.
    <div ref={box} className="w-80 max-w-full overflow-hidden rounded-xl bg-black">
      <div className="flex justify-end bg-black/60">
        <button
          type="button"
          onClick={() => setOpenKey(null)}
          aria-label="Close player"
          className="p-1.5 text-white/70 hover:text-white"
        >
          <XMarkIcon className="h-4 w-4" />
        </button>
      </div>
      {/* Laid out at EMBED_W and scaled to fit; see fit() above. */}
      <div className="overflow-hidden bg-white" style={{ height: size.height }}>
        <iframe
          src={src}
          // Neutral on purpose: this string can surface in accessibility tools.
          title="Embedded media"
          sandbox="allow-scripts allow-same-origin"
          referrerPolicy="no-referrer"
          allow="autoplay; encrypted-media"
          className="block origin-top-left border-0"
          style={{
            width: EMBED_W,
            height: size.height / size.scale,
            transform: `scale(${size.scale})`,
          }}
        />
      </div>
    </div>
  )
}
