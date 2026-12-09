import { cleanText } from './links.js'
import { dayLabel, span } from './time.js'
import { mediaLabel } from './media.jsx'

// Every thread one person has ever had, live and archived together, newest
// first. Admin only, reached from the open thread's header.
//
// A layer INSIDE the admin overlay, positioned absolute rather than fixed: the
// overlay is sized to the visual viewport, so with the keyboard up the two are
// different heights and a fixed child would cover the wrong rectangle (see
// viewport.js). Nothing here navigates - no route, no href, no portal - because
// the whole app dies the moment the tab loses focus.
export function SessionHistory({ nickname, rows, openId, onOpen, onRestore, onArchive, onClose }) {
  return (
    <div className="absolute inset-0 z-[60] flex flex-col bg-chat-bg">
      <header className="flex items-center justify-between gap-2 border-b border-chat-line bg-chat-panel px-3 py-2.5">
        <div className="min-w-0">
          <p className="truncate font-semibold">{nickname}</p>
          <p className="text-xs text-chat-muted">
            {rows ? `${rows.length} ${rows.length === 1 ? 'chat' : 'chats'}` : 'Loading…'}
          </p>
          {/* Said before the button is pressed, not after. Restore is also what
              shares a conversation - it turns up in the other person's scroll
              while they are looking at it - and a control with an effect on
              someone else's screen has to name that effect. */}
          {rows?.length > 0 && (
            <p className="mt-0.5 text-xs text-chat-muted">Restoring a chat shows it to them again</p>
          )}
        </div>
        <button onClick={onClose} className="shrink-0 text-chat-muted hover:text-chat-text" aria-label="Close history">
          ✕
        </button>
      </header>

      <div className="flex-1 overflow-y-auto">
        {rows?.length === 0 && <p className="px-4 py-6 text-sm text-chat-muted">No chats.</p>}
        {rows?.map((r) => (
          <Row
            key={r.sessionId}
            r={r}
            current={r.sessionId === openId}
            onOpen={() => onOpen(r)}
            onRestore={() => onRestore(r)}
            onArchive={() => onArchive(r)}
          />
        ))}
      </div>
    </div>
  )
}

// One thread. Four facts identify it - the day, the span it ran, how many
// messages, and the last thing said - and the sessionId is none of them: it is
// carried in the payload as the handle for open/restore/archive and never drawn.
function Row({ r, current, onOpen, onRestore, onArchive }) {
  // firstTs is null on a thread nobody typed in (admin "+ New", never used), so
  // fall back to when it was created rather than rendering an empty span.
  const from = r.firstTs ?? r.createdAt
  const last = r.lastMedia && !r.lastText ? mediaLabel(r.lastMediaKind) : cleanText(r.lastText)
  const who = r.lastFrom === 'admin' ? 'You' : r.nickname

  return (
    <div className={`flex items-start gap-2 border-b border-chat-line px-4 py-3 ${current ? 'bg-white/10' : ''}`}>
      <button onClick={onOpen} className="min-w-0 flex-1 text-left">
        <p className="flex items-center gap-2">
          <span className="font-medium">{dayLabel(r.lastActivityAt)}</span>
          {r.archived
            ? <Badge>Archived</Badge>
            : r.restored ? <Badge accent>Restored</Badge> : <Badge accent>Live</Badge>}
        </p>
        <p className="mt-0.5 text-xs text-chat-muted">
          {span(from, r.lastTs)} · {r.count} {r.count === 1 ? 'message' : 'messages'}
        </p>
        {last && <p className="mt-0.5 truncate text-xs text-chat-muted">{who}: {last}</p>}
        {/* The state of the row, restated as its consequence: a restored thread
            is one the other person is reading. Archive is how it goes away
            again, which is the button beside this line. */}
        {!r.archived && r.restored && (
          <p className="mt-0.5 text-xs text-chat-accent">{r.nickname} can read this one</p>
        )}
      </button>
      {/* One action per row, the one its state allows. 44px tall for the same
          reason every other control in the chat is: a thumb, on a phone. */}
      <button
        onClick={r.archived ? onRestore : onArchive}
        className={`h-11 shrink-0 rounded-full px-3 text-xs ${
          r.archived
            ? 'bg-chat-accent text-white hover:bg-chat-accentHi'
            : 'bg-chat-surface text-red-300 hover:bg-red-500/20'
        }`}
      >
        {r.archived ? 'Restore' : 'Archive'}
      </button>
    </div>
  )
}

function Badge({ accent, children }) {
  return (
    <span
      className={`rounded-full px-1.5 py-0.5 text-[10px] uppercase tracking-wide ${
        accent ? 'bg-chat-accent/20 text-chat-accent' : 'bg-white/10 text-chat-muted'
      }`}
    >
      {children}
    </span>
  )
}
