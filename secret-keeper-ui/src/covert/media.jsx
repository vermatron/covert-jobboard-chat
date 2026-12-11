// Voice and video notes: recording one in the composer, and playing one in a
// bubble. Both chats share this file the same way they share the composer.
//
// Three rules shape everything below. They all come from the same place - a
// recording is the most sensitive thing this app carries.
//
//  1. Nothing is written to the device. A note is fetched with the token in a
//     header, held in memory as a Blob, and played from an object URL that is
//     revoked when the bubble unmounts. There is no <a download>, no native
//     controls (they carry a "Download" item), no picture-in-picture, no
//     casting, and no URL anywhere that would load the bytes if pasted. Like
//     the image viewer, this is a deterrent, not a control: someone can still
//     point another phone at the screen.
//  2. The camera and microphone are on only while the recorder says so. Every
//     way out - stop, discard, send, an error, the tab going to the
//     background, and lock() unmounting the chat - goes through release(),
//     which stops every track. A chat that locked with the camera still live
//     would be the worst failure this feature could have.
//  3. A recording can be longer than the idle window (IDLE_MS, two minutes),
//     so the idle clock is held while one is being made, uploaded or played
//     (awayHold.js) and starts again from zero afterwards. Only for those:
//     a recorder sitting open, a take waiting in review and a paused note
//     hold nothing. Each hold ends on its own, at MAX_SECONDS or at the end
//     of the note.

import { useEffect, useRef, useState } from 'react'
import { holdAway, holdIdle } from './awayHold.js'
import {
  ArrowPathIcon, ArrowsPointingInIcon, ArrowsPointingOutIcon, MicrophoneIcon, PaperAirplaneIcon, PauseIcon, PlayIcon,
  StopIcon, TrashIcon, VideoCameraIcon, XMarkIcon,
} from '@heroicons/react/24/solid'

// Longest take, in seconds. Longer than the idle window: see rule 3 above.
export const MAX_SECONDS = { audio: 10 * 60, video: 3 * 60 }

// Asked for, not guaranteed: a browser may ignore the hint. 1 Mbit/s of video
// is about 24 MB for a full-length note, comfortably inside the server's cap.
// A full-length voice note is about 5 MB.
const VIDEO_BPS = 1_000_000
const AUDIO_BPS = 64_000
const VIDEO_TIMESLICE_MS = 1000 // see start(): Safari freezes video without one

// The order is about who can PLAY the result, not who can record it.
//
//  1. H.264/AAC mp4, named codec by codec. Every current browser plays it,
//     including an iPhone too old for webm. Safari records it; so does Chrome
//     since v126.
//  2. webm (and ogg for Firefox audio). Plays in Chrome, Firefox, and Safari
//     from iOS 17.4 / macOS 14.4.
//  3. Bare 'audio/mp4' / 'video/mp4', LAST and only as a net for a Safari that
//     records nothing else. It must not come earlier: asked for mp4 without
//     codecs, Chromium without an AAC encoder answers yes and then writes
//     VP9 + Opus into the mp4, which Safari cannot decode at all. That was
//     measured, not guessed - a note recorded that way failed in WebKit.
const TYPES = {
  audio: ['audio/mp4;codecs=mp4a.40.2', 'audio/webm;codecs=opus', 'audio/webm', 'audio/ogg;codecs=opus', 'audio/mp4'],
  video: [
    'video/mp4;codecs=avc1.42E01E,mp4a.40.2',
    'video/webm;codecs=vp9,opus', 'video/webm;codecs=vp8,opus', 'video/webm',
    'video/mp4',
  ],
}

function pickType(kind) {
  if (typeof MediaRecorder === 'undefined') return null
  return TYPES[kind].find((t) => MediaRecorder.isTypeSupported(t)) ?? null
}

// Whether this page can record at all. False on plain HTTP: browsers only hand
// out the camera and microphone on a secure context, so navigator.mediaDevices
// does not exist on http://192.168.x.x:3000. The mic button is simply not drawn
// there; playing a note someone else recorded still works.
export function canRecord() {
  return typeof navigator !== 'undefined'
    && !!navigator.mediaDevices?.getUserMedia
    && !!pickType('audio')
}

export const isRecording = (a) => a?.kind === 'audio' || a?.kind === 'video'

// What to call an attachment-only message in a quote, a reply preview, or a
// history row. Anything that is not a recording is a photo, which is also what
// every record written before recordings existed is.
export function mediaLabel(kind) {
  if (kind === 'audio') return '🎤 Voice note'
  if (kind === 'video') return '🎥 Video note'
  // The server files a widget message under the same media label, with its
  // widget kind in the media slot.
  if (kind === 'countdown') return '⏳ Countdown'
  if (kind === 'question') return '❓ Question'
  if (kind === 'ttt' || kind === 'game') return '🎮 Game'
  return '📷 Photo'
}

export function clock(seconds) {
  const s = Math.max(0, Math.floor(seconds || 0))
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`
}

const EXT = { 'audio/mp4': 'm4a', 'audio/webm': 'weba', 'audio/ogg': 'ogg', 'video/mp4': 'mp4', 'video/webm': 'webm' }

function describe(err) {
  if (err?.name === 'NotAllowedError' || err?.name === 'SecurityError') {
    return 'Permission was not given. Allow it in the browser to record.'
  }
  if (err?.name === 'NotFoundError' || err?.name === 'OverconstrainedError') return 'No camera or microphone found.'
  if (err?.name === 'NotReadableError') return 'The camera or microphone is in use by something else.'
  return 'Recording is not available here.'
}

// The recorder. Rendered by the composer IN PLACE of its row, so it inherits
// the composer's position above the keyboard and unmounts with the chat.
//
// `onSend(file, seconds, onProgress)` uploads and sends; it resolves true once
// the note is on its way, and calls onProgress(0..1) as the bytes go up. Until then the recording is kept, so a failed upload costs a
// retry, not the recording.
// `audioOnly` drops the Voice / Video choice (the cover note box takes voice
// only). `onSend` may resolve to a string instead of false: that is the reason
// shown, for a host whose refusals are not all about the connection.
export function Recorder({ onSend, onClose, audioOnly = false }) {
  const [mode, setMode] = useState('audio') // 'audio' | 'video'
  const [facing, setFacing] = useState('user') // 'user' | 'environment'
  const [phase, setPhase] = useState('ready') // 'ready' | 'recording' | 'review' | 'sending'
  const [elapsed, setElapsed] = useState(0)
  const [take, setTake] = useState(null) // { file, url, seconds, kind }
  const [error, setError] = useState(null)
  const [sent, setSent] = useState(0) // 0..1 of the upload, while 'sending'

  // The away clock (useCovert.js) is not counted while this is in use: the
  // camera is open, a take is being recorded or is on its way up. A click on
  // another window in the middle of a video note should not cost the note.
  // That holds only while the page is showing. A locked phone or a switch to
  // another app hides the page, which stops the recording (below) and lets
  // the hold go, and the fifteen seconds run from there. An upload already
  // under way is the exception: it is held until it finishes.
  const [hidden, setHidden] = useState(() => document.hidden)
  useEffect(() => {
    const on = () => setHidden(document.hidden)
    document.addEventListener('visibilitychange', on)
    return () => document.removeEventListener('visibilitychange', on)
  }, [])
  const busy = phase === 'sending'
    || (!hidden && (phase === 'recording' || (mode === 'video' && phase === 'ready')))
  useEffect(() => (busy ? holdAway() : undefined), [busy])
  // And the idle clock, for a take longer than two minutes or a slow upload.
  const working = phase === 'recording' || phase === 'sending'
  useEffect(() => (working ? holdIdle() : undefined), [working])

  const streamRef = useRef(null)
  const recorderRef = useRef(null)
  const previewRef = useRef(null)
  const startedAt = useRef(0)
  const tick = useRef(null)
  const takeUrl = useRef(null)
  const alive = useRef(true)
  // Bumped by every acquire and every release. A getUserMedia that resolves
  // after its request went stale (mode switched, panel closed, chat locked)
  // sees a different number and stops the stream it was just handed.
  const epoch = useRef(0)

  // Stops every track. The one place the camera and microphone are let go.
  function release() {
    epoch.current++
    streamRef.current?.getTracks().forEach((t) => t.stop())
    streamRef.current = null
    if (previewRef.current) previewRef.current.srcObject = null
  }

  async function acquire(kind, face) {
    release()
    const mine = epoch.current
    const stream = await navigator.mediaDevices.getUserMedia(
      kind === 'video'
        ? { audio: true, video: { facingMode: face, width: { ideal: 640 }, height: { ideal: 480 } } }
        : { audio: true },
    )
    if (!alive.current || mine !== epoch.current) {
      stream.getTracks().forEach((t) => t.stop())
      return null
    }
    streamRef.current = stream
    return stream
  }

  // Video shows a live preview before recording starts, so the camera comes on
  // when the mode (or the lens) is chosen. Voice has nothing to preview, so the
  // microphone stays off until Record is pressed.
  useEffect(() => {
    if (mode !== 'video' || phase !== 'ready') return
    let stale = false
    acquire('video', facing)
      .then((stream) => {
        if (stale || !stream || !previewRef.current) return
        previewRef.current.srcObject = stream
        previewRef.current.play?.().catch(() => {})
      })
      .catch((e) => { if (!stale) setError(describe(e)) })
    return () => { stale = true }
  }, [mode, facing, phase]) // eslint-disable-line react-hooks/exhaustive-deps -- acquire reads refs only

  // Everything goes when the panel does - including when lock() takes the chat.
  useEffect(() => {
    alive.current = true
    return () => {
      alive.current = false
      clearInterval(tick.current)
      const rec = recorderRef.current
      if (rec && rec.state !== 'inactive') {
        rec.ondataavailable = null
        rec.onstop = null
        try { rec.stop() } catch { /* already stopping */ }
      }
      release()
      if (takeUrl.current) URL.revokeObjectURL(takeUrl.current)
    }
  }, []) // eslint-disable-line react-hooks/exhaustive-deps

  // A recording does not continue behind another app or tab. What was captured
  // so far is kept for review.
  useEffect(() => {
    const onHide = () => { if (document.hidden) stop() }
    document.addEventListener('visibilitychange', onHide)
    return () => document.removeEventListener('visibilitychange', onHide)
  }, []) // eslint-disable-line react-hooks/exhaustive-deps -- stop reads refs only

  async function start() {
    setError(null)
    const type = pickType(mode)
    if (!type) { setError('This browser cannot record that.'); return }
    try {
      // The microphone prompt takes the window's focus while it is answered.
      const free = holdAway()
      let stream
      try { stream = streamRef.current ?? await acquire(mode, facing) } finally { free() }
      if (!stream) return
      // Record was pressed before the preview's own request came back: this
      // stream replaced it, so the preview has to be pointed at this one.
      if (mode === 'video' && previewRef.current && previewRef.current.srcObject !== stream) {
        previewRef.current.srcObject = stream
        previewRef.current.play?.().catch(() => {})
      }
      const rec = new MediaRecorder(stream, {
        mimeType: type, audioBitsPerSecond: AUDIO_BPS,
        ...(mode === 'video' ? { videoBitsPerSecond: VIDEO_BPS } : {}),
      })
      const chunks = []
      const kind = mode
      rec.ondataavailable = (e) => { if (e.data?.size) chunks.push(e.data) }
      rec.onstop = () => {
        clearInterval(tick.current)
        const seconds = Math.min(MAX_SECONDS[kind], (performance.now() - startedAt.current) / 1000)
        release() // the light goes off the moment recording ends, not on send
        if (!alive.current) return
        const mime = (rec.mimeType || type).split(';')[0]
        const blob = new Blob(chunks, { type: mime })
        if (!blob.size) { setError('Nothing was recorded.'); setPhase('ready'); return }
        const file = new File([blob], `note.${EXT[mime] || 'bin'}`, { type: mime })
        takeUrl.current = URL.createObjectURL(blob)
        setTake({ file, url: takeUrl.current, seconds, kind })
        setPhase('review')
      }
      rec.onerror = () => { setError('Recording failed.'); stop() }
      recorderRef.current = rec
      // Video is recorded in 1-second slices; the chunks are joined on stop.
      // This is a workaround, not a preference: started with no timeslice,
      // Safari's video/mp4 recorder (every browser on an iPhone) stops writing
      // video samples partway through while audio runs to the end, so the note
      // freezes on a frame around 15-30 s in. The live preview stays smooth,
      // so nothing looks wrong while recording. WebKit bug 315091; a timeslice
      // is the workaround its reporters measured. Do not remove it without
      // re-testing a 60 s+ video note recorded on an iPhone.
      //
      // Voice keeps a single chunk: it does not have the bug, and it works.
      if (kind === 'video') rec.start(VIDEO_TIMESLICE_MS)
      else rec.start()
      startedAt.current = performance.now()
      setElapsed(0)
      setPhase('recording')
      tick.current = setInterval(() => {
        const s = (performance.now() - startedAt.current) / 1000
        setElapsed(s)
        if (s >= MAX_SECONDS[kind]) stop()
      }, 200)
    } catch (e) {
      release()
      setError(describe(e))
      setPhase('ready')
    }
  }

  function stop() {
    const rec = recorderRef.current
    if (rec && rec.state !== 'inactive') rec.stop()
  }

  function discard() {
    if (takeUrl.current) URL.revokeObjectURL(takeUrl.current)
    takeUrl.current = null
    setTake(null)
    setError(null)
    setPhase('ready')
  }

  async function sendTake() {
    setPhase('sending')
    setError(null)
    setSent(0)
    const ok = await onSend(take.file, take.seconds, (f) => { if (alive.current) setSent(f) }).catch(() => false)
    if (!alive.current) return
    if (ok === true) onClose()
    else {
      setError(typeof ok === 'string' ? ok : 'Could not send. Check the connection and try again.')
      setPhase('review')
    }
  }

  function close() {
    release()
    onClose()
  }

  const showPreview = mode === 'video' && (phase === 'ready' || phase === 'recording')

  return (
    <div className="pb-0.5" data-recorder={phase}>
      {error && <p role="alert" className="mb-2 px-1 text-xs text-red-300">{error}</p>}

      {showPreview && (
        <div className="relative mx-auto mb-2 w-fit">
          <video
            ref={previewRef}
            muted
            playsInline
            autoPlay
            // Mirrored like a mirror for the front camera only; the recording
            // itself is never flipped.
            className={`max-h-52 rounded-xl bg-black ${facing === 'user' ? '-scale-x-100' : ''}`}
          />
          {phase === 'ready' && (
            <button
              type="button"
              onClick={() => setFacing((f) => (f === 'user' ? 'environment' : 'user'))}
              aria-label="Switch camera"
              className="absolute bottom-2 right-2 grid h-9 w-9 place-items-center rounded-full bg-black/60 text-white"
            >
              <ArrowPathIcon className="h-4 w-4" />
            </button>
          )}
        </div>
      )}

      {(phase === 'review' || phase === 'sending') && take && (
        <div className="mb-2 px-1">
          <NotePlayer kind={take.kind} seconds={take.seconds} load={async () => take.url} keepUrl />
        </div>
      )}

      <div className="flex items-center gap-1.5">
        {phase === 'ready' && (
          <>
            <RoundButton onClick={close} label="Close recorder"><XMarkIcon className="h-5 w-5" /></RoundButton>
            {audioOnly ? (
              <p className="flex min-w-0 flex-1 items-center justify-center gap-1.5 text-sm text-chat-muted">
                <MicrophoneIcon className="h-4 w-4" /> Voice
              </p>
            ) : (
            <div className="flex min-w-0 flex-1 justify-center gap-1 rounded-full bg-chat-surface p-1" role="tablist">
              <ModeTab active={mode === 'audio'} onClick={() => { setError(null); release(); setMode('audio') }}>
                <MicrophoneIcon className="h-4 w-4" /> Voice
              </ModeTab>
              <ModeTab active={mode === 'video'} onClick={() => { setError(null); setMode('video') }}>
                <VideoCameraIcon className="h-4 w-4" /> Video
              </ModeTab>
            </div>
            )}
            <button
              type="button"
              onClick={start}
              aria-label={mode === 'video' ? 'Record video note' : 'Record voice note'}
              className="grid h-11 w-11 shrink-0 place-items-center rounded-full bg-red-600 text-white hover:bg-red-500"
            >
              <span className="h-4 w-4 rounded-full bg-white" />
            </button>
          </>
        )}

        {phase === 'recording' && (
          <>
            <span className="h-11 w-11 shrink-0" />
            <p className="flex min-w-0 flex-1 items-center justify-center gap-2 text-sm tabular-nums text-chat-text" aria-live="off">
              <span className="h-2.5 w-2.5 animate-pulse rounded-full bg-red-500" />
              {clock(elapsed)} <span className="text-chat-muted">/ {clock(MAX_SECONDS[mode])}</span>
            </p>
            <button
              type="button"
              onClick={stop}
              aria-label="Stop recording"
              className="grid h-11 w-11 shrink-0 place-items-center rounded-full bg-red-600 text-white hover:bg-red-500"
            >
              <StopIcon className="h-5 w-5" />
            </button>
          </>
        )}

        {(phase === 'review' || phase === 'sending') && (
          <>
            <RoundButton onClick={discard} disabled={phase === 'sending'} label="Discard recording">
              <TrashIcon className="h-5 w-5" />
            </RoundButton>
            {phase === 'sending' ? (
              <div
                className="min-w-0 flex-1 px-2"
                role="progressbar"
                aria-label="Sending"
                aria-valuemin={0}
                aria-valuemax={100}
                aria-valuenow={Math.round(sent * 100)}
              >
                <p className="mb-1 text-center text-sm tabular-nums text-chat-muted">
                  Sending… {Math.round(sent * 100)}%
                </p>
                <div className="h-1 overflow-hidden rounded-full bg-white/15">
                  <div className="h-full bg-chat-accent transition-[width]" style={{ width: `${sent * 100}%` }} />
                </div>
              </div>
            ) : (
              <p className="min-w-0 flex-1 text-center text-sm text-chat-muted">Send this note?</p>
            )}
            <button
              type="button"
              onClick={sendTake}
              disabled={phase === 'sending'}
              aria-label="Send recording"
              className="grid h-11 w-11 shrink-0 place-items-center rounded-full bg-chat-accent text-white hover:bg-chat-accentHi disabled:opacity-50"
            >
              <PaperAirplaneIcon className="h-5 w-5" />
            </button>
          </>
        )}
      </div>
    </div>
  )
}

function RoundButton({ onClick, label, disabled, children }) {
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled}
      aria-label={label}
      className="grid h-11 w-11 shrink-0 place-items-center rounded-full bg-chat-surface text-chat-muted hover:bg-chat-raised hover:text-chat-text disabled:opacity-50"
    >
      {children}
    </button>
  )
}

function ModeTab({ active, onClick, children }) {
  return (
    <button
      type="button"
      role="tab"
      aria-selected={active}
      onClick={onClick}
      className={`flex h-9 flex-1 items-center justify-center gap-1.5 rounded-full text-sm ${
        active ? 'bg-chat-accent text-white' : 'text-chat-muted hover:text-chat-text'
      }`}
    >
      {children}
    </button>
  )
}

// A note in a bubble: fetches the bytes on the first tap, then plays them.
export function MediaNote({ a, token }) {
  const load = async () => {
    // Token in a header, never in a URL (the server refuses ?token= for a
    // recording). cache: 'no-store' keeps the response out of the HTTP cache on
    // this side as well as the server's.
    const res = await fetch(`/api/blob/${a.blobId}`, {
      headers: { authorization: `Bearer ${token}` },
      cache: 'no-store',
    })
    if (!res.ok) throw new Error('fetch failed')
    const blob = await res.blob()
    // The server's stored type, not whatever the response was sniffed as.
    return URL.createObjectURL(blob.type === a.mime ? blob : blob.slice(0, blob.size, a.mime))
  }
  return <NotePlayer kind={a.kind} seconds={a.duration} load={load} />
}

// One note plays at a time: starting a second pauses the first, so two voice
// notes never talk over each other.
let nowPlaying = null

// The player for both kinds. No native controls - they are where "Download"
// lives - so play/pause, the scrub bar and the time are drawn here.
//
// `load()` resolves to an object URL. Unless `keepUrl` (the recorder owns the
// URL of its own preview), the URL is revoked on unmount, which is also what
// drops the bytes when the chat locks.
//
// A video can be opened full screen. That is the SAME element restyled as a
// `fixed inset-0` overlay, not a second player and not requestFullscreen():
//   - the same element means playback carries on through the switch, and there
//     is still only one copy of the bytes;
//   - it stays inside the chat tree, so lock() unmounts it with the chat. The
//     reasons the image viewer gives for no portal and no native fullscreen
//     (attachments.jsx) apply here unchanged, and iOS native fullscreen would
//     also bring back the system controls this player exists to avoid.
// The idle timer is not suppressed here either.
function NotePlayer({ kind, seconds, load, keepUrl }) {
  const [state, setState] = useState('idle') // 'idle' | 'loading' | 'ready' | 'error'
  const [url, setUrl] = useState(null)
  const [playing, setPlaying] = useState(false)
  // A note can run longer than the idle window; listening is not idling.
  useEffect(() => (playing ? holdIdle() : undefined), [playing])
  const [pos, setPos] = useState(0)
  const [total, setTotal] = useState(seconds || 0)
  const [full, setFull] = useState(false)
  // The bubble keeps its size while the player is lifted out of it, so the
  // thread behind the overlay does not jump and closing lands where it opened.
  const [held, setHeld] = useState(0)
  const box = useRef(null)
  const el = useRef(null)
  const urlRef = useRef(null)
  const wantPlay = useRef(false)
  const alive = useRef(true)

  useEffect(() => {
    alive.current = true
    return () => {
      alive.current = false
      if (nowPlaying === el.current) nowPlaying = null
      if (urlRef.current && !keepUrl) URL.revokeObjectURL(urlRef.current)
    }
  }, [keepUrl])

  function play() {
    const m = el.current
    if (!m) return
    if (nowPlaying && nowPlaying !== m) nowPlaying.pause()
    nowPlaying = m
    // Rejected when the tap that asked for this is too far in the past (a slow
    // fetch on a phone). The note is loaded by then, so the button just stays
    // on "play" and the next tap starts it at once.
    m.play().catch(() => {})
  }

  // Runs once the element exists with its src, i.e. after the fetch landed.
  useEffect(() => {
    if (url && wantPlay.current) {
      wantPlay.current = false
      play()
    }
  }, [url]) // eslint-disable-line react-hooks/exhaustive-deps

  async function toggle() {
    if (state === 'loading') return
    if (state === 'ready') {
      if (el.current?.paused) play()
      else el.current?.pause()
      return
    }
    setState('loading')
    try {
      const u = await load()
      if (!alive.current) { if (!keepUrl) URL.revokeObjectURL(u); return }
      if (urlRef.current && urlRef.current !== u && !keepUrl) URL.revokeObjectURL(urlRef.current) // a retry
      urlRef.current = u
      wantPlay.current = true
      setUrl(u)
      setState('ready')
    } catch {
      if (alive.current) setState('error')
    }
  }

  function openFull() {
    setHeld(box.current?.offsetHeight || 0)
    setFull(true)
    // Opening is a tap, so it may also be the tap that fetches and starts it.
    if (state === 'idle' || state === 'error') toggle()
  }

  useEffect(() => {
    if (!full) return
    const onKey = (e) => { if (e.key === 'Escape') setFull(false) }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [full])

  function seek(e) {
    const m = el.current
    if (!m || !total) return
    const box = e.currentTarget.getBoundingClientRect()
    const to = Math.min(1, Math.max(0, (e.clientX - box.left) / box.width)) * total
    try { m.currentTime = to } catch { /* not seekable yet */ }
    setPos(to)
  }

  const common = {
    ref: el,
    src: url ?? undefined,
    preload: 'auto',
    playsInline: true,
    // Each of these removes one way a browser offers to take the file
    // somewhere else: the overflow menu's Download, PiP, cast, and the
    // long-press / right-click save menu.
    controlsList: 'nodownload noremoteplayback noplaybackrate',
    disablePictureInPicture: true,
    disableRemotePlayback: true,
    onContextMenu: (e) => e.preventDefault(),
    draggable: false,
    onPlay: () => setPlaying(true),
    onPause: () => setPlaying(false),
    onEnded: () => { setPlaying(false); setPos(0) },
    onTimeUpdate: (e) => setPos(e.currentTarget.currentTime),
    // A webm straight out of MediaRecorder reports Infinity here; the length
    // measured at record time is used instead, and this only fills a gap.
    onLoadedMetadata: (e) => {
      const d = e.currentTarget.duration
      if (Number.isFinite(d) && d > 0 && !seconds) setTotal(d)
    },
    // Fetched fine but this device has no decoder for it (webm on an old iPhone).
    onError: () => { if (url) setState('error') },
  }

  const label = state === 'error' ? 'Retry' : playing ? 'Pause' : 'Play'
  const noun = kind === 'video' ? 'video note' : 'voice note'

  return (
    <div ref={box} className="w-56 max-w-full" style={full && held ? { minHeight: held } : undefined}>
    <div
      className={full
        ? 'fixed inset-0 z-50 flex flex-col gap-2 bg-black px-3 pb-4 pt-3'
        : 'flex flex-col gap-1.5'}
      data-note={kind}
      data-state={state}
      data-full={full || undefined}
      style={{ WebkitTouchCallout: 'none' }}
    >
      {kind === 'video' && (
        url ? (
          <video
            {...common}
            onClick={toggle}
            className={full
              ? 'min-h-0 w-full flex-1 select-none bg-black object-contain'
              : 'max-h-60 w-full select-none rounded-lg bg-black'}
          />
        ) : (
          <button
            type="button"
            onClick={toggle}
            aria-label={`${label} ${noun}`}
            className={`grid w-full place-items-center rounded-lg bg-black/40 text-white/80 ${full ? 'min-h-0 flex-1' : 'aspect-[4/3]'}`}
          >
            <VideoCameraIcon className={`h-8 w-8 ${state === 'loading' ? 'animate-pulse' : ''}`} />
          </button>
        )
      )}
      {kind !== 'video' && url && <audio {...common} className="hidden" />}

      <div className="flex items-center gap-2">
        <button
          type="button"
          onClick={toggle}
          aria-label={`${label} ${noun}`}
          className="grid h-9 w-9 shrink-0 place-items-center rounded-full bg-white/15 text-white hover:bg-white/25"
        >
          {state === 'loading'
            ? <ArrowPathIcon className="h-4 w-4 animate-spin" />
            : state === 'error'
              ? <ArrowPathIcon className="h-4 w-4" />
              : playing
                ? <PauseIcon className="h-4 w-4" />
                : kind === 'video' || state === 'ready'
                  ? <PlayIcon className="h-4 w-4" />
                  : <MicrophoneIcon className="h-4 w-4" />}
        </button>
        <div
          onClick={seek}
          className="h-6 min-w-0 flex-1 cursor-pointer py-2.5"
          role="progressbar"
          aria-valuemin={0}
          aria-valuemax={Math.round(total)}
          aria-valuenow={Math.round(pos)}
        >
          <div className="h-1 overflow-hidden rounded-full bg-white/20">
            <div className="h-full bg-white/80" style={{ width: `${total ? Math.min(100, (pos / total) * 100) : 0}%` }} />
          </div>
        </div>
        <span className="shrink-0 text-[11px] tabular-nums text-white/65">
          {state === 'error' ? "Can't play" : clock(playing || pos ? pos : total)}
        </span>
        {kind === 'video' && (
          <button
            type="button"
            onClick={full ? () => setFull(false) : openFull}
            aria-label={full ? 'Exit full screen' : 'Full screen'}
            className="grid h-9 w-9 shrink-0 place-items-center rounded-full bg-white/15 text-white hover:bg-white/25"
          >
            {full ? <ArrowsPointingInIcon className="h-4 w-4" /> : <ArrowsPointingOutIcon className="h-4 w-4" />}
          </button>
        )}
      </div>
    </div>
    </div>
  )
}
