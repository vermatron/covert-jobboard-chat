// Shared attachment helpers for both chat UIs.
// Upload goes over token-gated HTTP; the server returns a ref we echo back in
// the WS `send`. Rendering handles the "removed" placeholder for archived
// attachments (delete = archive, bytes retained server-side).

import { useEffect, useState } from 'react'
import { MediaNote, isRecording } from './media.jsx'

// POST a File to /api/upload; returns the attachment ref (or null on failure).
// `duration` (seconds) rides along for a voice or video note, so the bubble can
// show its length before anyone has fetched the bytes.
//
// `onProgress(fraction)` reports how much of the body has left the device. It
// switches the request to XMLHttpRequest, because fetch has no upload progress
// event. Same request either way; a recording is megabytes over a phone's
// uplink, and "Sending…" with nothing moving looks like a hang.
export async function uploadFile(token, file, { duration, onProgress } = {}) {
  const headers = {
    authorization: `Bearer ${token}`,
    'content-type': file.type,
    'x-filename': file.name,
    ...(duration ? { 'x-duration': String(duration) } : {}),
  }
  if (onProgress) {
    return new Promise((resolve) => {
      const xhr = new XMLHttpRequest()
      xhr.open('POST', '/api/upload')
      for (const [k, v] of Object.entries(headers)) xhr.setRequestHeader(k, v)
      xhr.upload.onprogress = (e) => { if (e.lengthComputable && e.total) onProgress(e.loaded / e.total) }
      xhr.onload = () => {
        if (xhr.status < 200 || xhr.status >= 300) return resolve(null)
        try { resolve(JSON.parse(xhr.responseText).meta) } catch { resolve(null) }
      }
      // Offline, dropped, or timed out: the same answer as a refused upload.
      xhr.onerror = xhr.onabort = xhr.ontimeout = () => resolve(null)
      xhr.send(file)
    })
  }
  try {
    const res = await fetch('/api/upload', { method: 'POST', headers, body: file })
    if (!res.ok) return null
    const data = await res.json()
    return data.meta // { id, kind, mime, name, size, blobId, duration? }
  } catch {
    return null // offline: same answer as a refused upload, the caller keeps the file
  }
}

// Render a message's attachments. `token` authorizes the <img> src; `onDelete`
// (attachId) archives one. Archived attachments show a "removed" placeholder.
//
// Every non-archived image is tappable and opens the viewer. This used to be
// gated on a `fullscreen` prop wired to the thread's curated flag, which made
// "can I tap this photo?" depend on a switch the guest cannot see - so the same
// photo was tappable or not for reasons that looked like a bug. The viewer was
// always general-purpose; only the gate was specific, so the gate is gone.
// `curatedActive` still does its real job, which is which gif shelves the picker
// shows.
//
// Two sizes per attachment. The bubble shows `size=md`, a downscaled copy the
// server derives from the original, and only once it is near the screen
// (loading="lazy"): a thread with a hundred photos opens at the bottom, so
// eager loading used to pull every one of them at full size and park the gif
// picker's requests behind them. The viewer is the one place that asks for the
// original, because it is the one place the extra pixels are visible.
export function Attachments({ attachments, token, onDelete }) {
  const [viewing, setViewing] = useState(null) // { src, alt } | null
  if (!attachments?.length) return null
  return (
    <div className="mt-1 flex flex-col gap-1">
      {attachments.map((a) => {
        const src = `/api/blob/${a.blobId}?token=${token}`
        return a.archived ? (
          // Nothing to show, so nothing to open - the placeholder is never tappable.
          <div key={a.id} className="rounded-lg bg-black/25 px-3 py-2 text-xs italic text-white/45">
            🗑 attachment removed
          </div>
        ) : (
          <div key={a.id} className="group relative">
            {isRecording(a) ? (
              // A voice or video note plays where it sits. It never goes to the
              // viewer and never gets a URL of its own - see media.jsx.
              <MediaNote a={a} token={token} />
            ) : (
              <Thumb
                a={a}
                src={`${src}&size=md`}
                onOpen={() => setViewing({ src, alt: a.name })}
              />
            )}
            {onDelete && (
              <button
                onClick={(e) => {
                  // The button sits over the image; stop here so deleting can
                  // never also open the viewer behind the confirmation.
                  e.stopPropagation()
                  onDelete(a.id)
                }}
                className="absolute right-1 top-1 rounded-full bg-black/60 px-2 py-0.5 text-xs text-white opacity-0 transition-opacity group-hover:opacity-100"
                aria-label="Remove attachment"
              >
                🗑
              </button>
            )}
          </div>
        )
      })}
      {viewing && (
        <Viewer src={viewing.src} alt={viewing.alt} onClose={() => setViewing(null)} />
      )}
    </div>
  )
}

const MAX_H = 240 // px, the same cap as max-h-60

// The bubble image. Its box is sized BEFORE any bytes arrive, because a lazy
// image that starts at zero height and grows on load pushes everything below
// it, and the thread is pinned to the bottom: each late arrival would shove the
// newest message out from under the reader.
//
//  - With `w`/`h` on the ref (the server adds them from its thumbnail
//    metadata), the box is the image's real shape, scaled to fit MAX_H and
//    narrowed further by max-w-full on a phone.
//  - Without them (a blob the server has not measured yet), a modest square
//    placeholder holds the space and lets go once the image has loaded.
//
// The faint background stays until load either way, so a slow image reads as
// "on its way" rather than as a gap in the conversation.
function Thumb({ a, src, onOpen }) {
  const [loaded, setLoaded] = useState(false)
  const sized = a.w > 0 && a.h > 0
  const style = sized
    ? { width: Math.round(a.h > MAX_H ? (a.w * MAX_H) / a.h : a.w), aspectRatio: `${a.w} / ${a.h}`, height: 'auto' }
    : undefined
  return (
    <img
      src={src}
      alt={a.name}
      width={sized ? a.w : undefined}
      height={sized ? a.h : undefined}
      loading="lazy"
      decoding="async"
      onLoad={() => setLoaded(true)}
      style={style}
      className={`max-h-60 max-w-full cursor-zoom-in rounded-lg ${loaded ? '' : 'bg-white/5'} ${
        sized || loaded ? '' : 'min-h-32 min-w-32'
      }`}
      onClick={onOpen}
      role="button"
      tabIndex={0}
      aria-label={`View ${a.name} full screen`}
    />
  )
}

// Full-screen viewer: a CSS overlay driven by React state, and deliberately
// nothing more. Every other obvious approach breaks one of the four constraints
// (stay in the document, don't touch the URL, don't download, don't disturb the
// auth timers):
//
//   - createPortal(…, document.body): would survive lock(). App.jsx gates both
//     chat components on `view === 'chat'`, so rendering INSIDE the chat tree
//     means lock() unmounts this with the chat and needs no teardown code. A
//     portaled overlay at z-50 would outlive the chat at z-40 and leave a
//     full-screen image sitting over the job board with nothing behind it -
//     the worst failure state this app has.
//   - window.open / target="_blank": backgrounds the tab, so visibilitychange
//     starts AWAY_MS: fifteen seconds later the chat is closed and the page
//     reloaded. It also puts
//     /api/blob/<id>?token=<token> in the address bar and browser history.
//   - requestFullscreen(): stays in-page but fires resize/fullscreenchange and
//     can shuffle focus, risking a blur that starts the away timer mid-watch.
//     Esc would also mean two things at once.
//   - <a download>: writes the file to disk, which is the opposite of the point.
//
// The bubble holds only the downscaled copy, so opening this issues exactly one
// request: the original, fetched on tap and dropped with the overlay.
//
// NOTE, deliberately: the idle timer is NOT suppressed while this is open. No
// keep-alive, no periodic bump(), no interval. Opening it is a tap so the
// countdown restarts, but watching produces no events, and a watch longer than
// IDLE_MS is MEANT to lock. The alternative leaves an unattended phone sitting
// on a full-screen image, and the idle/away timers are the primary deniability
// control here. If a long gif getting cut off looks like a bug, it is the
// documented trade-off - do not "fix" it by pausing the timer.
function Viewer({ src, alt, onClose }) {
  useEffect(() => {
    const onKey = (e) => { if (e.key === 'Escape') onClose() }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onClose])

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/90 p-4"
      onClick={onClose} // backdrop tap closes
    >
      <img
        src={src}
        alt={alt}
        onClick={(e) => e.stopPropagation()} // tapping the image itself is not "close"
        // Suppress the long-press "Save image" menu. A deterrent, not a control:
        // the bytes are in the DOM and the blob URL works for any token holder.
        onContextMenu={(e) => e.preventDefault()}
        style={{ WebkitTouchCallout: 'none' }}
        className="max-h-full max-w-full select-none object-contain"
        draggable={false}
      />
      <button
        type="button"
        onClick={onClose}
        className="absolute right-3 top-3 rounded-full bg-white/15 px-3 py-1 text-white hover:bg-white/25"
        aria-label="Close full screen"
      >
        ✕
      </button>
    </div>
  )
}
