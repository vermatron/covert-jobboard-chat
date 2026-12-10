// Video call: one person to one person, browser to browser (WebRTC). Both chats
// share this file the same way they share the composer.
//
// The server's part is to pass the handshake over the chat socket (type 'call',
// see relayCall in server/index.js). The picture and sound go directly between
// the two browsers and are never stored anywhere.
//
// The rules, which are the same ones media.jsx lives by, applied to something
// that stays on for longer:
//
//  1. It is silent. No ring, no notification, nothing on the cover site. An
//     incoming call is a banner inside a chat that is already open, and the
//     other person's sound stays off until you tap it on - a phone browser
//     plays a call on the loudspeaker and a page cannot choose the earpiece.
//  2. It leaves nothing behind. No message, no log. A call that rang out and a
//     call to someone who was not there look identical ("No answer"), so the
//     button says nothing about who has the chat open.
//  3. The camera and microphone are on only while a call says so. Every way
//     out - hang up, decline, ring out, failure, the socket dropping, the
//     thread changing, and lock() unmounting the chat - goes through
//     teardown(), which stops every track and closes the connection. Hiding
//     the page switches both off at once, until you come back.
//  4. The idle lock is HELD by a live call, and only by a live one. Nobody
//     touches the screen during a video call, so while the call is connected,
//     media is actually arriving and the page is visible, the idle clock is
//     pulsed every few seconds (keepAlive in useCovert.js). It is a pulse and
//     not a switch: a call that drops or hangs stops pulsing, and the usual two
//     minutes run out. After UNTOUCHED_MS without a touch the pulse stops too,
//     so a phone left propped up cannot hold the chat open for ever.
//     The AWAY lock is never held. Leave the tab and it locks in two minutes,
//     which ends the call on both sides.
//  5. Full screen is an in-page overlay inside the chat, not the browser's
//     Fullscreen API, and picture-in-picture is off. Either would let the video
//     outlive the chat that is supposed to take everything with it when it locks.

import { useCallback, useEffect, useRef, useState } from 'react'
import {
  ArrowsPointingInIcon, ArrowsPointingOutIcon, MicrophoneIcon, PhoneIcon, PhoneXMarkIcon,
  SpeakerWaveIcon, SpeakerXMarkIcon, VideoCameraIcon, VideoCameraSlashIcon,
} from '@heroicons/react/24/solid'

export const RING_MS = 30_000            // how long an unanswered call rings
const CONNECT_MS = 20_000                // answered, but the browsers found no path
const PULSE_MS = 5_000                   // how often a live call resets the idle clock
export const UNTOUCHED_MS = 30 * 60 * 1000 // a call nobody has touched for this long stops holding the lock
const NOTE_MS = 4_000

const NO_ANSWER = 'No answer'
const ENDED = 'Call ended'
const NO_PATH = "Couldn't connect"
const NO_DEVICE = 'Camera or microphone unavailable'

// crypto.randomUUID only exists on a secure page; the id is not a secret, it
// only tells one call's messages from another's.
const newId = () => crypto.randomUUID?.() ?? `${Date.now()}-${Math.random().toString(36).slice(2)}`

// States: 'idle' | 'calling' (I rang) | 'incoming' (they rang) | 'connecting' | 'live'.
//
// `sessionId` is the thread the call belongs to. The guest only has one; the
// admin's is whichever thread is open, and leaving it ends the call.
export function useCall({ send, ready, sessionId, role, keepAlive }) {
  const [state, setState] = useState('idle')
  const [note, setNote] = useState(null)      // one short line after a call ends
  const [local, setLocal] = useState(null)    // my MediaStream
  const [remote, setRemote] = useState(null)  // theirs
  const [mic, setMic] = useState(true)
  const [cam, setCam] = useState(true)
  const [needsTap, setNeedsTap] = useState(false) // the pulse stopped: untouched too long

  // Everything a handler needs right now, not as of the last render. Signalling
  // arrives from a socket callback, and a stale closure there would answer for
  // a call that has already gone.
  const k = useRef({
    state: 'idle', id: null, sessionId: null, pc: null, stream: null, ice: null,
    pending: [], timer: null, gen: 0, mic: true, cam: true,
  }).current
  const sendRef = useRef(send)
  sendRef.current = send

  const set = useCallback((s) => { k.state = s; setState(s) }, [k])

  const signal = useCallback((kind, extra) => {
    if (!k.id) return
    sendRef.current({
      type: 'call', kind, callId: k.id,
      ...(role === 'admin' ? { sessionId: k.sessionId } : null),
      ...extra,
    })
  }, [k, role])

  // What the tracks should be doing: on only if the person left them on AND the
  // page is in front of them.
  const applyTracks = useCallback(() => {
    const shown = !document.hidden
    k.stream?.getAudioTracks().forEach((t) => { t.enabled = k.mic && shown })
    k.stream?.getVideoTracks().forEach((t) => { t.enabled = k.cam && shown })
  }, [k])

  // The one way out. `tell` is what to say to the other side on the way
  // ('end' or 'decline'), or nothing when they already know.
  const teardown = useCallback((why, tell) => {
    if (tell) signal(tell)
    clearTimeout(k.timer)
    k.gen++ // a camera prompt still on screen now belongs to no call
    k.stream?.getTracks().forEach((t) => t.stop())
    if (k.pc) {
      k.pc.onicecandidate = k.pc.ontrack = k.pc.onconnectionstatechange = null
      k.pc.close()
    }
    Object.assign(k, { id: null, sessionId: null, pc: null, stream: null, ice: null, pending: [], timer: null, mic: true, cam: true })
    set('idle')
    setLocal(null); setRemote(null); setMic(true); setCam(true); setNeedsTap(false)
    setNote(why || null)
  }, [k, set, signal])

  // Camera and microphone, or the microphone alone if there is no camera to
  // have. Null when neither can be had, or when the call ended while the
  // permission prompt was still up - in which case whatever was granted is
  // stopped here, before anything could use it.
  const getMedia = useCallback(async () => {
    const gen = k.gen
    const md = navigator.mediaDevices
    if (!md?.getUserMedia) return null
    let stream
    try {
      stream = await md.getUserMedia({ audio: true, video: { facingMode: 'user' } })
    } catch {
      try { stream = await md.getUserMedia({ audio: true }) } catch { return null }
    }
    if (gen !== k.gen) {
      stream.getTracks().forEach((t) => t.stop())
      return null
    }
    k.stream = stream
    k.cam = stream.getVideoTracks().length > 0
    setCam(k.cam)
    setLocal(stream)
    applyTracks()
    return stream
  }, [k, applyTracks])

  const makePc = useCallback((offering) => {
    const pc = new RTCPeerConnection({ iceServers: k.ice || [] })
    k.pc = pc
    k.stream.getTracks().forEach((t) => pc.addTrack(t, k.stream))
    // No camera on the side making the offer would leave no video line in it,
    // and the other side's picture would have nowhere to go.
    if (offering && !k.stream.getVideoTracks().length) pc.addTransceiver('video', { direction: 'recvonly' })
    pc.onicecandidate = (e) => { if (e.candidate) signal('ice', { candidate: e.candidate.toJSON() }) }
    pc.ontrack = (e) => setRemote(e.streams[0] || new MediaStream([e.track]))
    pc.onconnectionstatechange = () => {
      if (k.pc !== pc) return
      if (pc.connectionState === 'connected') {
        clearTimeout(k.timer)
        set('live')
      } else if (pc.connectionState === 'failed') {
        teardown(k.state === 'live' ? ENDED : NO_PATH, 'end')
      }
    }
    k.timer = setTimeout(() => teardown(NO_PATH, 'end'), CONNECT_MS)
    return pc
  }, [k, set, signal, teardown])

  // Say yes to the invite in k.id: connection first, so it exists before the
  // offer that the yes brings back.
  const answer = useCallback(() => {
    clearTimeout(k.timer)
    makePc(false)
    set('connecting')
    signal('accept')
  }, [k, makePc, set, signal])

  const start = useCallback(async () => {
    if (k.state !== 'idle' || !ready || !sessionId) return
    const id = newId()
    k.id = id
    k.sessionId = sessionId
    set('calling')
    setNote(null)
    const stream = await getMedia()
    if (k.id !== id) return // hung up while the prompt was open
    if (!stream) return teardown(NO_DEVICE)
    signal('invite')
    k.timer = setTimeout(() => teardown(NO_ANSWER, 'end'), RING_MS)
  }, [k, ready, sessionId, set, getMedia, signal, teardown])

  const accept = useCallback(async () => {
    if (k.state !== 'incoming') return
    const id = k.id
    clearTimeout(k.timer)
    set('connecting')
    const stream = await getMedia()
    if (k.id !== id) return // they gave up while the prompt was open
    if (!stream) return teardown(NO_DEVICE, 'decline')
    answer()
  }, [k, set, getMedia, teardown, answer])

  const decline = useCallback(() => {
    if (k.state === 'incoming') teardown(null, 'decline')
  }, [k, teardown])

  const hangUp = useCallback(() => {
    if (k.state !== 'idle') teardown(null, k.state === 'incoming' ? 'decline' : 'end')
  }, [k, teardown])

  const toggleMic = useCallback(() => { k.mic = !k.mic; setMic(k.mic); applyTracks() }, [k, applyTracks])
  const toggleCam = useCallback(() => {
    if (!k.stream?.getVideoTracks().length) return
    k.cam = !k.cam; setCam(k.cam); applyTracks()
  }, [k, applyTracks])

  // A 'call' frame from the socket. The admin's chat filters to the open thread
  // before this is reached.
  const onSignal = useCallback(async (ev) => {
    if (ev.kind === 'invite') {
      if (k.state === 'idle') {
        Object.assign(k, { id: ev.callId, sessionId: ev.sessionId, ice: ev.iceServers })
        set('incoming')
        setNote(null)
        // The caller hangs up at RING_MS; this is only for a hang-up that never
        // arrives, so a banner cannot sit there for ever.
        k.timer = setTimeout(() => teardown(null), RING_MS + 5_000)
      } else if (k.state === 'calling' && role === 'guest' && k.stream) {
        // Both pressed call at the same moment. One call has to give way, and
        // it is the guest's: she picks up the admin's instead of ringing past it.
        Object.assign(k, { id: ev.callId, ice: ev.iceServers })
        answer()
      }
      // Already in a call: no reply. The caller rings out, same as an absence.
      return
    }
    if (ev.callId !== k.id) return // some other call, or one already over
    if (ev.mine) {
      // Answered or declined in another tab of mine: stop ringing here.
      if (k.state === 'incoming') teardown(null)
      return
    }
    try {
      if (ev.kind === 'accept' && k.state === 'calling') {
        clearTimeout(k.timer)
        k.ice = ev.iceServers
        const pc = makePc(true)
        set('connecting')
        const offer = await pc.createOffer()
        await pc.setLocalDescription(offer)
        if (k.pc === pc) signal('offer', { sdp: offer.sdp })
      } else if (ev.kind === 'decline' && k.state === 'calling') {
        teardown(NO_ANSWER) // a "no" and a silence read the same, on purpose
      } else if (ev.kind === 'end') {
        teardown(k.state === 'incoming' ? null : ENDED)
      } else if (ev.kind === 'offer' && k.pc && k.state === 'connecting') {
        const pc = k.pc
        await pc.setRemoteDescription({ type: 'offer', sdp: ev.sdp })
        const ans = await pc.createAnswer()
        await pc.setLocalDescription(ans)
        if (k.pc !== pc) return
        signal('answer', { sdp: ans.sdp })
        for (const c of k.pending.splice(0)) pc.addIceCandidate(c).catch(() => {})
      } else if (ev.kind === 'answer' && k.pc) {
        const pc = k.pc
        await pc.setRemoteDescription({ type: 'answer', sdp: ev.sdp })
        if (k.pc !== pc) return
        for (const c of k.pending.splice(0)) pc.addIceCandidate(c).catch(() => {})
      } else if (ev.kind === 'ice' && k.pc && ev.candidate) {
        // Candidates can outrun the description they belong to.
        if (k.pc.remoteDescription) k.pc.addIceCandidate(ev.candidate).catch(() => {})
        else k.pending.push(ev.candidate)
      }
    } catch {
      if (k.id === ev.callId) teardown(NO_PATH, 'end')
    }
  }, [k, role, set, signal, makePc, answer, teardown])

  // The chat socket is the call's lifeline: the server hangs up for a socket
  // that closes, so the other side has already been told. Match it here.
  useEffect(() => {
    if (!ready && k.state !== 'idle') teardown(k.state === 'incoming' ? null : ENDED)
  }, [ready, k, teardown])

  // The admin moved to another thread (or the guest started a new session).
  useEffect(() => {
    if (k.id && k.sessionId !== sessionId) teardown(null, k.state === 'incoming' ? 'decline' : 'end')
  }, [sessionId, k, teardown])

  // lock() unmounts the chat, and the chat takes the call with it.
  useEffect(() => () => teardown(null, k.state === 'incoming' ? 'decline' : k.id ? 'end' : null), [k, teardown])

  // Hidden: camera and microphone off now, not after the away timer.
  useEffect(() => {
    document.addEventListener('visibilitychange', applyTracks)
    return () => document.removeEventListener('visibilitychange', applyTracks)
  }, [applyTracks])

  // Rule 4: the pulse that holds the idle lock, and the conditions on it.
  useEffect(() => {
    if (state !== 'live') return
    let touched = Date.now()
    let seen = 0
    let stop = false
    const touch = () => { touched = Date.now(); setNeedsTap(false) }
    const evs = ['touchstart', 'mousedown', 'keydown']
    evs.forEach((e) => window.addEventListener(e, touch, { passive: true }))
    const tick = async () => {
      if (document.hidden || !k.pc) return
      if (Date.now() - touched > UNTOUCHED_MS) return setNeedsTap(true)
      // "Connected" is not proof of a call. Bytes still arriving is.
      let got = 0
      try {
        const stats = await k.pc.getStats()
        stats.forEach((r) => { if (r.type === 'inbound-rtp') got += r.bytesReceived || 0 })
      } catch { return }
      if (stop) return
      if (got > seen) keepAlive?.()
      seen = got
    }
    const timer = setInterval(tick, PULSE_MS)
    return () => {
      stop = true
      clearInterval(timer)
      evs.forEach((e) => window.removeEventListener(e, touch))
    }
  }, [state, k, keepAlive])

  // The phone's own screen timeout would hide the page and start the away
  // clock mid-call. Held only while live; the browser drops it whenever the
  // page is hidden, so it is asked for again on every return.
  useEffect(() => {
    if (state !== 'live' || !navigator.wakeLock) return
    let lock = null
    let done = false
    const hold = async () => {
      if (done || document.hidden) return
      try {
        const l = await navigator.wakeLock.request('screen')
        if (done) l.release().catch(() => {})
        else lock = l
      } catch { /* refused (low battery, old browser): the call still works */ }
    }
    hold()
    document.addEventListener('visibilitychange', hold)
    return () => {
      done = true
      document.removeEventListener('visibilitychange', hold)
      lock?.release().catch(() => {})
    }
  }, [state])

  useEffect(() => {
    if (!note) return
    const t = setTimeout(() => setNote(null), NOTE_MS)
    return () => clearTimeout(t)
  }, [note])

  return {
    state, note, local, remote, mic, cam, needsTap, canStart: ready && !!sessionId && state === 'idle',
    start, accept, decline, hangUp, toggleMic, toggleCam, onSignal,
  }
}

// The header button. Reads as chat furniture; says nothing while a call is on.
export function CallButton({ call, className = '' }) {
  return (
    <button
      type="button"
      onClick={call.start}
      disabled={!call.canStart}
      aria-label="Video call"
      className={`grid h-9 w-9 shrink-0 place-items-center rounded-full bg-chat-surface text-chat-muted hover:bg-chat-raised hover:text-chat-text disabled:opacity-40 ${className}`}
    >
      <VideoCameraIcon className="h-5 w-5" />
    </button>
  )
}

// A <video> bound to a stream. No native controls (they carry a download and a
// picture-in-picture item), no picture-in-picture, no casting.
function Video({ stream, muted, mirror, fit = 'cover', videoRef, ...rest }) {
  const own = useRef(null)
  const ref = videoRef || own
  useEffect(() => {
    const v = ref.current
    if (!v) return
    v.srcObject = stream || null
    if (stream) v.play?.().catch(() => { /* autoplay refused: the tap that unmutes starts it */ })
  }, [stream, ref])
  return (
    <video
      ref={ref}
      autoPlay
      playsInline
      muted={muted}
      disablePictureInPicture
      disableRemotePlayback
      controlsList="nodownload noremoteplayback nofullscreen"
      onContextMenu={(e) => e.preventDefault()}
      className={`h-full w-full bg-black ${fit === 'cover' ? 'object-cover' : 'object-contain'} ${mirror ? '-scale-x-100' : ''}`}
      {...rest}
    />
  )
}

function Round({ label, onClick, active = true, danger, small, children }) {
  return (
    <button
      type="button"
      onClick={(e) => { e.stopPropagation(); onClick() }}
      aria-label={label}
      className={`grid shrink-0 place-items-center rounded-full ${small ? 'h-8 w-8' : 'h-12 w-12'} ${
        danger ? 'bg-red-600 text-white hover:bg-red-500'
          : active ? 'bg-white/20 text-white hover:bg-white/30'
            : 'bg-white text-black hover:bg-white/90'
      }`}
    >
      {children}
    </button>
  )
}

// A microphone with a line through it: the icon set has no "muted" one.
function MicIcon({ on, className }) {
  return (
    <span className="relative grid place-items-center">
      <MicrophoneIcon className={className} />
      {!on && <span className="absolute h-0.5 w-[130%] rotate-45 rounded bg-current" />}
    </span>
  )
}

const STATUS = { calling: 'Calling…', connecting: 'Connecting…' }

// The call while it is up: a small tile over the chat, or the whole chat area.
// Positioned inside the chat's own box, so it is covered by, and dies with,
// the same overlay that hides everything else.
function ActiveCall({ call }) {
  const [big, setBig] = useState(false)
  const [sound, setSound] = useState(false) // rule 1: theirs starts off
  const remoteRef = useRef(null)
  const live = call.state === 'live'
  const icon = big ? 'h-6 w-6' : 'h-4 w-4'

  // Set on the element in the tap itself as well as through state: a browser
  // that only allows sound from a gesture is given the gesture.
  const toggleSound = () => {
    const next = !sound
    if (remoteRef.current) {
      remoteRef.current.muted = !next
      if (next) remoteRef.current.play?.().catch(() => {})
    }
    setSound(next)
  }

  const controls = (
    <>
      <Round small={!big} label={sound ? 'Sound off' : 'Sound on'} active={sound} onClick={toggleSound}>
        {sound ? <SpeakerWaveIcon className={icon} /> : <SpeakerXMarkIcon className={icon} />}
      </Round>
      {big && (
        <>
          <Round label={call.mic ? 'Mute microphone' : 'Unmute microphone'} active={call.mic} onClick={call.toggleMic}>
            <MicIcon on={call.mic} className={icon} />
          </Round>
          <Round label={call.cam ? 'Camera off' : 'Camera on'} active={call.cam} onClick={call.toggleCam}>
            {call.cam ? <VideoCameraIcon className={icon} /> : <VideoCameraSlashIcon className={icon} />}
          </Round>
        </>
      )}
      <Round small={!big} danger label="End call" onClick={call.hangUp}>
        <PhoneXMarkIcon className={icon} />
      </Round>
    </>
  )

  return (
    <div
      data-call-state={call.state}
      className={big
        ? 'absolute inset-0 z-50 bg-black'
        : 'absolute right-3 top-16 z-50 h-48 w-32 overflow-hidden rounded-2xl bg-black shadow-2xl ring-1 ring-white/15'}
    >
      {/* Theirs once there is one; my own picture while it is still ringing. */}
      {call.remote
        ? <Video data-call="remote" videoRef={remoteRef} stream={call.remote} muted={!sound} fit={big ? 'contain' : 'cover'} />
        : <Video data-call="local" stream={call.local} muted mirror />}

      {call.remote && call.local && call.cam && (
        <div className={`absolute overflow-hidden rounded-lg ring-1 ring-white/20 ${big ? 'right-3 top-3 h-36 w-24' : 'right-1.5 top-1.5 h-14 w-10'}`}>
          <Video data-call="local" stream={call.local} muted mirror />
        </div>
      )}

      {/* The whole picture is the expand / shrink control. */}
      <button
        type="button"
        onClick={() => setBig(!big)}
        aria-label={big ? 'Minimize call' : 'Expand call'}
        className="absolute inset-0"
      />

      {(!live || call.needsTap) && (
        <p className="pointer-events-none absolute inset-x-0 top-1/2 -translate-y-1/2 px-2 text-center text-xs text-white drop-shadow">
          {live ? 'Tap to stay in the call' : STATUS[call.state]}
        </p>
      )}

      {big && (
        <span className="pointer-events-none absolute left-3 top-3 grid h-9 w-9 place-items-center rounded-full bg-white/15 text-white">
          <ArrowsPointingInIcon className="h-5 w-5" />
        </span>
      )}
      {!big && (
        <span className="pointer-events-none absolute left-1.5 top-1.5 text-white/70">
          <ArrowsPointingOutIcon className="h-4 w-4" />
        </span>
      )}

      <div className={`absolute inset-x-0 flex items-center justify-center ${big ? 'bottom-6 gap-4' : 'bottom-1.5 gap-2'}`}>
        {controls}
      </div>
    </div>
  )
}

// Everything a call draws, for either chat. Rendered inside the chat's own
// positioned box.
export function CallLayer({ call, peerName }) {
  if (call.state === 'incoming') {
    return (
      <div
        data-call-state="incoming"
        className="absolute inset-x-3 top-16 z-50 flex items-center gap-3 rounded-2xl bg-chat-raised px-4 py-3 shadow-2xl ring-1 ring-white/10"
      >
        <VideoCameraIcon className="h-5 w-5 shrink-0 text-chat-accent" />
        <p className="min-w-0 flex-1 truncate text-sm">{peerName ? `${peerName} · video call` : 'Video call'}</p>
        <Round small danger label="Decline call" onClick={call.decline}>
          <PhoneXMarkIcon className="h-4 w-4" />
        </Round>
        <button
          type="button"
          onClick={call.accept}
          aria-label="Accept call"
          className="grid h-8 w-8 shrink-0 place-items-center rounded-full bg-emerald-600 text-white hover:bg-emerald-500"
        >
          <PhoneIcon className="h-4 w-4" />
        </button>
      </div>
    )
  }
  if (call.state !== 'idle') return <ActiveCall call={call} />
  if (call.note) {
    return (
      <p className="pointer-events-none absolute left-1/2 top-16 z-50 -translate-x-1/2 rounded-full bg-chat-raised px-3 py-1.5 text-xs text-chat-muted shadow-lg">
        {call.note}
      </p>
    )
  }
  return null
}
