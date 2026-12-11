import { useState } from 'react'
import { MicrophoneIcon, PaperAirplaneIcon, PhotoIcon, XMarkIcon } from '@heroicons/react/24/solid'
import { Recorder, canRecord, mediaLabel } from './media.jsx'
import { ExtrasButton } from './extras.jsx'
import { EFFECT_ICON, EFFECT_LABEL } from './effects.jsx'
import { widgetLabel } from './widgets.jsx'
import { cleanText } from './links.js'
import { useVisualViewport } from './viewport.js'
import { holdAway, holdIdle } from './awayHold.js'

// The composer, shared by GuestChat and AdminInbox.
//
// It exists because of a real bug: both chats hand-maintained the same flex row
// ending in a text "Send" button, and on a 360px phone in portrait that button
// was pushed off the right edge - the app's primary action, unreachable. The fix
// is structural, not cosmetic: every control except the text field is a
// FIXED-SIZE icon button, and the field is the only thing that flexes
// (`min-w-0 flex-1`, so it can also shrink below its content). At 320px that is
// 3 x 44px + gaps + padding, leaving the field ~150px - tight, but nothing
// clips and nothing overflows.
//
// Anything a chat does differently stays with that chat: the placeholder, what
// happens to a picked file (the admin files it under a gif shelf), and what the
// send payload looks like. There is no branch in here on which chat is hosting.
//
// The GIF button became a "+" (extras.jsx) that opens a sheet holding GIFs,
// message effects and the shared widgets. It took the GIF button's place
// rather than joining it, so the row is still three fixed buttons and the
// field. A chosen effect is shown as a chip ABOVE the row, never in it, for the
// same reason: the row has no spare width.
//
// Voice and video notes add NO button to the row, because the row has no room
// for one at 320px. The send button's slot shows a microphone while the draft
// is empty - there is nothing to send then anyway - and tapping it swaps the
// whole row for the recorder (media.jsx). `onSendRecording(file, seconds)` is
// the chat's half: upload, then send, resolving true once it is on its way.
// Without that prop, or on a page that cannot record (plain HTTP), the slot is
// the send button it always was.
export function Composer({
  text, setText, onSubmit, onPickFile, onToggleExtras, extrasOpen, effect, onClearEffect,
  placeholder, replyTo, self, peerName, onCancelReply, inputRef, fileRef,
  onSendRecording,
}) {
  const { keyboard } = useVisualViewport()
  const [recording, setRecording] = useState(false)
  const micInstead = !text.trim() && !!onSendRecording && canRecord()
  return (
    <form
      onSubmit={onSubmit}
      className="border-t border-chat-line bg-chat-panel px-2 pt-2 sm:px-3"
      // Keeps the row off the home indicator on a notched phone; the max() means
      // it is a no-op everywhere else. With the keyboard up there is no home
      // indicator to clear - iOS keeps reporting the inset anyway, and honouring
      // it there just floats the row on a dead band of panel colour.
      style={{ paddingBottom: keyboard ? '0.5rem' : 'max(0.5rem, env(safe-area-inset-bottom))' }}
    >
      {replyTo && <ReplyPreview replyTo={replyTo} self={self} peerName={peerName} onCancel={onCancelReply} />}
      {effect && !recording && (
        <div className="mb-2 flex">
          <button
            type="button"
            onClick={onClearEffect}
            aria-label={`Remove ${EFFECT_LABEL[effect].toLowerCase()} effect`}
            className="flex h-8 items-center gap-1.5 rounded-full bg-chat-accent/20 pl-2.5 pr-2 text-xs text-chat-accent hover:bg-chat-accent/30"
          >
            <span aria-hidden="true">{EFFECT_ICON[effect]}</span>
            {EFFECT_LABEL[effect]}
            <XMarkIcon className="h-3.5 w-3.5" />
          </button>
        </div>
      )}
      {recording && <Recorder onSend={onSendRecording} onClose={() => setRecording(false)} />}
      <div className={recording ? 'hidden' : 'flex items-center gap-1.5'}>
        <input
          ref={fileRef}
          type="file"
          accept="image/png,image/jpeg,image/gif,image/webp"
          onChange={onPickFile}
          className="hidden"
        />
        <IconButton onClick={() => openPicker(fileRef.current)} label="Attach image">
          <PhotoIcon className="h-5 w-5" />
        </IconButton>
        <ExtrasButton onClick={onToggleExtras} active={extrasOpen} />
        <input
          ref={inputRef}
          value={text}
          onChange={(e) => setText(e.target.value)}
          placeholder={placeholder}
          enterKeyHint="send"
          // 16px is not a taste call. Safari zooms the page when it focuses a
          // field with a smaller font, and it does not zoom back out on blur -
          // you are left pinching a permanently wide, side-scrolling chat. The
          // row was measured at 320px with this size; the field still gets
          // ~150px.
          className="h-11 min-w-0 flex-1 rounded-full bg-chat-surface px-4 text-base text-chat-text outline-none placeholder-chat-muted focus:bg-chat-raised"
        />
        {micInstead ? (
          <button
            type="button"
            onClick={() => setRecording(true)}
            aria-label="Record a voice or video note"
            className="grid h-11 w-11 shrink-0 place-items-center rounded-full bg-chat-surface text-chat-muted hover:bg-chat-raised hover:text-chat-text"
          >
            <MicrophoneIcon className="h-5 w-5" />
          </button>
        ) : (
        <button
          type="submit"
          disabled={!text.trim()}
          aria-label="Send"
          // The keyboard is up exactly as long as the field holds focus, so the
          // send tap must not take it. Cancelling mousedown stops the focus
          // moving and still lets the click through, which is what submits. It
          // matters twice over: the button disables itself the moment the draft
          // clears, and focus on a disabling button falls to <body>.
          onMouseDown={(e) => e.preventDefault()}
          className="grid h-11 w-11 shrink-0 place-items-center rounded-full bg-chat-accent text-white transition-colors hover:bg-chat-accentHi disabled:bg-chat-surface disabled:text-chat-muted"
        >
          <PaperAirplaneIcon className="h-5 w-5" />
        </button>
        )}
      </div>
    </form>
  )
}

// 44px square: the same size for every control in the row, so the layout is
// predictable at any width and each one is a comfortable touch target.
function IconButton({ onClick, label, children }) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-label={label}
      className="grid h-11 w-11 shrink-0 place-items-center rounded-full bg-chat-surface text-chat-muted hover:bg-chat-raised hover:text-chat-text"
    >
      {children}
    </button>
  )
}

// What you are about to reply to. Cancelling clears only the quote - the draft
// text stays, because throwing away someone's half-typed message to undo a
// mistapped reply button would be its own bug.
function ReplyPreview({ replyTo, self, peerName, onCancel }) {
  const label = replyTo.from === self ? 'You' : peerName
  return (
    <div className="mb-2 flex items-stretch gap-2 rounded-xl bg-chat-surface py-1.5 pl-1.5 pr-1">
      <span className="w-0.5 shrink-0 rounded-full bg-chat-accent" />
      <div className="min-w-0 flex-1">
        <p className="text-[11px] font-semibold text-chat-accent">
          Replying{label ? ` to ${label}` : ''}
        </p>
        <p className="truncate text-xs text-chat-muted">
          {cleanText(replyTo.text) || (replyTo.attachments?.length ? mediaLabel(replyTo.attachments[0].kind) : replyTo.widget ? widgetLabel(replyTo.widget) : '')}
        </p>
      </div>
      <button
        type="button"
        onClick={onCancel}
        aria-label="Cancel reply"
        className="grid w-8 shrink-0 place-items-center rounded-lg text-chat-muted hover:text-chat-text"
      >
        <XMarkIcon className="h-4 w-4" />
      </button>
    </div>
  )
}

// The photo picker takes the window's focus on a desktop and can hide the page
// on a phone, and choosing a photo takes longer than fifteen seconds - longer
// still when the phone offers its camera. So the away clock is held
// (awayHold.js) from the tap until the picker is done:
// a file chosen, the picker cancelled, or - for browsers with no `cancel`
// event - focus back on the page. Whichever comes first releases it, and ten
// minutes releases it regardless, so a picker left open is not a way to
// stay signed in.
function openPicker(input) {
  if (!input) return
  const release = holdAway()
  const wake = holdIdle() // a photo can take more than two idle minutes too
  const done = () => {
    clearTimeout(timer)
    input.removeEventListener('change', done)
    input.removeEventListener('cancel', done)
    window.removeEventListener('focus', late)
    release()
    wake()
  }
  // After useCovert's own focus handler has read the hold, not before it.
  const late = () => setTimeout(done, 0)
  const timer = setTimeout(done, 10 * 60 * 1000)
  input.addEventListener('change', done)
  input.addEventListener('cancel', done)
  window.addEventListener('focus', late)
  input.click()
}
