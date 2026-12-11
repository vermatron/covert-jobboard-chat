import { useState } from 'react'
import { ArrowUturnLeftIcon, LinkIcon, Square2StackIcon, CheckIcon } from '@heroicons/react/24/outline'
import { Attachments } from './attachments.jsx'
import { Emoji, ReactionBar } from './reactions.jsx'
import { Reels } from './reels.jsx'
import { copyText, firstUrl, splitUrls } from './clipboard.js'
import { cleanText, cleanUrl } from './links.js'
import { fmt } from './time.js'
import { useTripleTap } from './tripleTap.js'
import { mediaLabel } from './media.jsx'
import { WidgetBody } from './widgets.jsx'
import { EffectMark } from './effects.jsx'

// Must be one of the six in reactions.jsx / server/store.js (REACTIONS), or the
// server drops it. It is drawn as the card-suit heart; see Emoji in reactions.jsx.
const HEART = '❤️'

// One message bubble, shared by GuestChat and AdminInbox. It lives here rather
// than twice over because the quote block, the copy control, the scroll anchor,
// and the action row would otherwise each have to be written in both files -
// which is exactly how the two composers drifted apart until the send button
// fell off the edge of a phone.
//
// `self` is 'guest' | 'admin' - who is reading. `peerName` labels a quote of the
// other party's message and is optional: the admin knows the guest's nickname,
// a guest has no name for the admin, so that quote simply carries no label
// rather than an invented one.
export function MessageBubble({
  m, self, token, peerName, highlighted,
  onReply, onJump, onReact, onDeleteAttachment, onWidget, onReplayEffect,
}) {
  const own = m.from === self

  // Double tap anywhere on the bubble to heart it.
  //
  // It only ever ADDS the heart. The server toggles a reaction off when the
  // same emoji is sent twice, so a double tap on a message you already hearted
  // must not send at all - otherwise liking something twice would unlike it.
  // (A different reaction of yours is replaced by the heart, which is what the
  // server does with any new emoji.) Taking a heart back is the ⊕ picker's job.
  //
  // Counted from `click`, not `dblclick`: iOS Safari does not fire dblclick
  // reliably on a tap. The window is short, unlike the triple tap's - that one
  // guards a hidden door, this one has to not swallow two ordinary taps.
  const [burst, setBurst] = useState(0) // bumps to replay the heart pop
  const canHeart = !!onReact
  const hearted = m.reactions?.[self] === HEART
  const onDoubleTap = useTripleTap(() => {
    setBurst((n) => n + 1)
    if (!hearted) onReact(m.id, HEART)
  }, { taps: 2, windowMs: 350 })
  // Taps on the bubble's own controls are theirs: a quick second tap on the
  // quote, a photo, the reaction picker or the reel player is not a like.
  // Everything in the attachments area is excluded wholesale (data-no-heart):
  // a voice or video note is all controls - play, the seek bar, full screen -
  // and scrubbing through one with two quick taps must not heart it.
  // `.fixed` covers the full-screen layers that render INSIDE the bubble (the
  // photo viewer and the reaction picker's backdrop): a tap that dismisses one
  // of those bubbles up to here, and is not a tap on the message.
  const onTap = (e) => {
    // closest() walks all the way up, and the chat itself sits in a fixed
    // overlay - so only a match INSIDE this bubble counts.
    const control = e.target.closest('button, img, iframe, video, .fixed, [data-no-heart]')
    if (control && control !== e.currentTarget && e.currentTarget.contains(control)) return
    onDoubleTap()
  }

  return (
    // The id is the jump target for a quote tap (see onJump in the chats).
    <div id={`m-${m.id}`} className={`flex ${own ? 'justify-end' : 'justify-start'}`}>
      <div
        onClick={canHeart ? onTap : undefined}
        // touch-manipulation: without it a phone reads the double tap as
        // "zoom the page" before the second click ever reaches us.
        className={`group relative touch-manipulation px-3 py-2 ${
          // A widget needs a stable width of its own: a board or a form sized
          // to its content would jump as the answers and status change.
          m.widget ? 'w-[min(88%,19rem)]' : 'max-w-[78%]'
        } text-[15px] leading-snug transition-shadow ${
          own
            ? 'rounded-2xl rounded-br-md bg-chat-mine'
            : 'rounded-2xl rounded-bl-md bg-chat-surface'
        } ${highlighted ? 'ring-2 ring-chat-accent' : ''}`}
      >
        {burst > 0 && (
          // Keyed on the count so each double tap remounts it and the
          // animation plays again. Pointer events off: it must never eat a tap.
          <span
            key={burst}
            aria-hidden="true"
            // Gone once it has played, so no invisible heart is left in the
            // bubble's text for a copy or a screen reader to pick up.
            onAnimationEnd={() => setBurst(0)}
            className="pointer-events-none absolute inset-0 z-10 flex items-center justify-center text-5xl opacity-0 animate-heart-pop"
          >
            <Emoji emoji={HEART} />
          </span>
        )}
        {m.replyTo && (
          <Quote
            quote={m.replyTo}
            label={m.replyTo.from === self ? 'You' : peerName}
            own={own}
            onJump={() => onJump?.(m.replyTo.id)}
          />
        )}
        {m.text && <MessageText text={m.text} own={own} />}
        {/* A record with nothing in it: a shared thing this version cannot
            read (the server drops what it cannot fold). Say so rather than
            draw an empty bubble. */}
        {!m.text && !m.widget && !m.attachments?.length && (
          <p className="text-xs italic opacity-70">Unsupported item</p>
        )}
        {/* All controls, so a quick second tap on a cell or a field is theirs
            and never a like. `onWidget` is absent where the thread is
            read-only (archived, or a past conversation). */}
        {m.widget && (
          <div data-no-heart>
            <WidgetBody
              m={m}
              self={self}
              peerName={peerName}
              onAct={onWidget && ((id, action) => onWidget(id, action))}
            />
          </div>
        )}
        {/* Tap-to-play only: nothing loads from Instagram until asked. */}
        {m.text && <Reels messageId={m.id} text={m.text} />}
        <div data-no-heart>
          <Attachments attachments={m.attachments} token={token} onDelete={onDeleteAttachment} />
        </div>
        <div className="mt-1 flex flex-wrap items-center gap-1.5">
          <span className="text-[10px] text-white/55">{fmt(m.ts)}</span>
          {/* Sent by a double tap on the cover site, where nobody signs in: the
              server stamps it, and the bubble says so, because this is the one
              kind of message whose sender was never proved. */}
          <EffectMark kind={m.effect} onReplay={onReplayEffect} />
          {m.via === 'cover' && <span className="text-[10px] italic text-white/55">from the front page</span>}
          <ReactionBar
            reactions={m.reactions}
            self={self}
            // Wrapping it unconditionally would hand ReactionBar a truthy closure
            // even when there is no handler behind it, which is how an archived
            // thread ended up drawing a ⊕ that threw on tap.
            onReact={onReact && ((emoji) => onReact(m.id, emoji))}
          />
          {onReply && (
            <IconAction onClick={() => onReply(m)} label="Reply to this message">
              <ArrowUturnLeftIcon className="h-3.5 w-3.5" />
            </IconAction>
          )}
          {/* Nothing to copy out of an image-only bubble, so no control on one. */}
          {m.text && <CopyAction text={m.text} />}
        </div>
      </div>
    </div>
  )
}

// The quote a reply carries. Everything shown here comes from the server-built
// snapshot on the record, so it renders with no lookup and cannot be forged by a
// modified client.
//
// The excerpt is cleaned of Instagram identifiers at render time too: replies
// written before the server started cleaning carry a raw, possibly truncated
// copy of the link. Truncation cannot hide an identifier from cleanText - the
// query string is dropped whole, so a cut-off `?igsh=MW` goes the same way as a
// full one, and a link cut before the host is complete is not an Instagram URL
// yet and carries nothing to leak.
//
// `own` only picks the accent: the accent blue is close to the own-bubble blue,
// so inside one it would be a blue mark on a blue field. White at reduced
// opacity reads on both.
function Quote({ quote, label, own, onJump }) {
  return (
    <button
      type="button"
      onClick={onJump}
      className="mb-1.5 flex w-full items-stretch gap-2 rounded-lg bg-black/25 py-1 pl-1.5 pr-2 text-left hover:bg-black/35"
    >
      <span className={`w-0.5 shrink-0 rounded-full ${own ? 'bg-white/70' : 'bg-chat-accent'}`} />
      <span className="min-w-0 flex-1">
        {label && (
          <span className={`block text-[11px] font-semibold ${own ? 'text-white/85' : 'text-chat-accent'}`}>
            {label}
          </span>
        )}
        <span className="block truncate text-xs text-white/65">
          {cleanText(quote.excerpt) || quote.label || (quote.media ? mediaLabel(quote.mediaKind) : '…')}
        </span>
      </span>
    </button>
  )
}

// URLs get link styling and NO href, deliberately. An <a> without a target
// navigates the SPA away and takes the chat with it; one with target="_blank"
// backgrounds the tab, which fires visibilitychange and starts AWAY_MS -
// fifteen seconds later the chat is closed and the page reloaded. Copying the link is the supported way to
// open it, which is what the 🔗 control beside the timestamp is for. Do not
// "fix" this by wrapping it in an anchor.
//
// Styled white inside an own bubble for the same contrast reason as the quote:
// accent-on-accent was legible in a screenshot and not on a phone in daylight.
function MessageText({ text, own }) {
  const link = own
    ? 'text-white underline decoration-white/60'
    : 'text-chat-accent underline decoration-chat-accent/50'
  return (
    <p className="whitespace-pre-wrap break-words">
      {splitUrls(text).map((part, i) =>
        part.url
          ? <span key={i} className={link}>{cleanUrl(part.value)}</span>
          : <span key={i}>{part.value}</span>,
      )}
    </p>
  )
}

// Same reasoning as the reaction ⊕ and the gif button: dim but always drawn,
// never hover-revealed, because hover never fires on a phone.
function IconAction({ onClick, label, children, active }) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-label={label}
      className={`rounded-full p-0.5 ${active ? 'text-chat-accent' : 'text-white/45 hover:text-white/90'}`}
    >
      {children}
    </button>
  )
}

// Copies the first URL in the message when there is one - "easy copy link" - and
// the whole message otherwise. The URL is cleaned first: this is the copy that
// actually gets pasted into a browser, so it is the one that must not carry the
// sharer's Instagram identifier. The tick is a confirmation, not state: copyText
// returns false when even the fallback failed, and then nothing changes.
function CopyAction({ text }) {
  const [done, setDone] = useState(false)
  const raw = firstUrl(text)
  const url = raw && cleanUrl(raw)

  async function copy() {
    if (!await copyText(url || text)) return
    setDone(true)
    setTimeout(() => setDone(false), 1200)
  }

  return (
    <IconAction onClick={copy} active={done} label={url ? 'Copy link' : 'Copy message'}>
      {done
        ? <CheckIcon className="h-3.5 w-3.5" />
        : url
          ? <LinkIcon className="h-3.5 w-3.5" />
          : <Square2StackIcon className="h-3.5 w-3.5" />}
    </IconAction>
  )
}
