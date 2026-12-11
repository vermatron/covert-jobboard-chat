import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Emoji } from './reactions.jsx'

// Message effects: a short burst of confetti or hearts over the open thread.
//
// The server only stores which effect a message carries ('confetti' or
// 'hearts'); WHEN to play it is decided here, by one rule: once, the first time
// the message is seen.
//
//   - a live `message` frame with an effect plays for both people, sender and
//     receiver alike (the sender gets the echo, so they see what they sent);
//   - on `history`, only the NEWEST message from the other side that is newer
//     than `seenAt` plays. A backlog of five confetti messages is one burst,
//     not five stacked ones.
//
// "Already played" is a Set of message ids in memory for the life of the page.
// Not storage: this app writes nothing to the device. A reload starts a fresh
// Set, and that is fine because the server's seenAt has moved on by then.

export const EFFECTS = ['confetti', 'hearts']
export const EFFECT_LABEL = { confetti: 'Confetti', hearts: 'Hearts' }
export const EFFECT_ICON = { confetti: '🎉', hearts: '💖' }
const isEffect = (e) => EFFECTS.includes(e)

// How long the layer stays mounted. Particles are timed to finish inside it.
const TOTAL_MS = 2500

export function useEffects() {
  const played = useRef(new Set())
  const [current, setCurrent] = useState(null) // { key, kind }
  const seq = useRef(0)

  const start = useCallback((kind) => {
    seq.current += 1
    setCurrent({ key: seq.current, kind })
  }, [])

  // A live message. Plays unless this very id already has.
  const onLive = useCallback((m) => {
    if (!m || !isEffect(m.effect) || played.current.has(m.id)) return
    played.current.add(m.id)
    start(m.effect)
  }, [start])

  // A history payload: the newest unseen effect from the other side.
  const onHistory = useCallback((ev, self) => {
    const seenAt = ev.seenAt ?? 0
    const list = ev.messages || []
    for (let i = list.length - 1; i >= 0; i--) {
      const m = list[i]
      if (m.from === self || !isEffect(m.effect) || !(m.ts > seenAt)) continue
      onLive(m)
      return
    }
  }, [onLive])

  // The sparkle on a bubble: replays on request, whether or not it has played.
  const replay = useCallback((kind) => { if (isEffect(kind)) start(kind) }, [start])
  const clear = useCallback(() => setCurrent(null), [])

  return { current, onLive, onHistory, replay, clear, done: clear }
}

const COLORS = ['#3D82F7', '#F5C542', '#EF5B8E', '#4ADE80', '#A78BFA', '#FB923C', '#F8FAFC']

const reducedMotion = () =>
  typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches

// The layer itself. Absolutely positioned inside the chat's own fixed box
// (which clips it), pointer-events none, so a tap or a scroll goes straight
// through to the thread. It is part of the chat tree, so locking the chat
// unmounts it and every pending timer with it.
//
// Plain DOM and CSS keyframes rather than a canvas: ~50 absolutely placed
// spans animate on the compositor, and there is nothing to size, resize or
// tear down.
export function EffectLayer({ effect, onDone }) {
  const kind = effect?.kind
  const key = effect?.key
  const still = useMemo(reducedMotion, [key]) // eslint-disable-line react-hooks/exhaustive-deps
  const pieces = useMemo(() => (kind ? makePieces(kind, still) : []), [kind, key, still]) // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (!kind) return
    // Reduced motion gets a brief static burst - nothing moves, it just shows
    // and goes.
    const t = setTimeout(onDone, still ? 1200 : TOTAL_MS + 100)
    return () => clearTimeout(t)
  }, [key, kind, still, onDone])

  if (!kind) return null
  return (
    <div
      key={key}
      aria-hidden="true"
      className="pointer-events-none absolute inset-0 z-[55] overflow-hidden"
    >
      {pieces.map((p) => (kind === 'hearts'
        ? <Heart key={p.i} p={p} still={still} />
        : <Piece key={p.i} p={p} still={still} />))}
    </div>
  )
}

function rnd(a, b) { return a + Math.random() * (b - a) }

function makePieces(kind, still) {
  const n = kind === 'hearts' ? 22 : 56
  return Array.from({ length: n }, (_, i) => ({
    i,
    left: rnd(2, 98),
    // Static burst: scatter through the upper-middle of the box instead.
    top: rnd(10, 70),
    delay: rnd(0, 0.6),
    dur: rnd(1.6, 1.9),
    dx: `${rnd(-60, 60)}px`,
    rot: `${rnd(240, 720) * (Math.random() < 0.5 ? -1 : 1)}deg`,
    w: rnd(6, 10),
    h: rnd(10, 16),
    color: COLORS[i % COLORS.length],
    size: rnd(18, 34),
    round: Math.random() < 0.3,
    still,
  }))
}

function Piece({ p, still }) {
  const base = {
    left: `${p.left}%`,
    width: `${p.w}px`,
    height: `${p.round ? p.w : p.h}px`,
    backgroundColor: p.color,
    borderRadius: p.round ? '9999px' : '2px',
  }
  if (still) {
    return <span className="absolute" style={{ ...base, top: `${p.top}%`, transform: `rotate(${p.rot})` }} />
  }
  return (
    <span
      className="absolute top-0 animate-fx-fall will-change-transform"
      style={{
        ...base,
        '--fx-dx': p.dx,
        '--fx-rot': p.rot,
        animationDuration: `${p.dur}s`,
        animationDelay: `${p.delay}s`,
      }}
    />
  )
}

function Heart({ p, still }) {
  const base = { left: `${p.left}%`, fontSize: `${p.size}px`, lineHeight: 1 }
  if (still) {
    return <span className="absolute" style={{ ...base, top: `${p.top}%` }}><Emoji emoji="❤️" /></span>
  }
  return (
    <span
      className="absolute bottom-0 animate-fx-rise will-change-transform"
      style={{
        ...base,
        '--fx-dx': p.dx,
        animationDuration: `${p.dur + 0.3}s`,
        animationDelay: `${p.delay}s`,
      }}
    >
      <Emoji emoji="❤️" />
    </span>
  )
}

// The small mark on a bubble that carries an effect, so it is clear later that
// it had one. A button: tapping it plays the effect again. Dim but always
// drawn, like the other bubble controls, because hover never fires on a phone.
export function EffectMark({ kind, onReplay }) {
  if (!isEffect(kind)) return null
  return (
    <button
      type="button"
      onClick={() => onReplay?.(kind)}
      aria-label={`Replay ${EFFECT_LABEL[kind].toLowerCase()} effect`}
      className="rounded-full px-0.5 text-[12px] leading-none opacity-70 hover:opacity-100"
    >
      ✨
    </button>
  )
}
