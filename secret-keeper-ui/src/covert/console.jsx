import { useLayoutEffect, useMemo } from 'react'
// As a string, not a stylesheet: a linked .css file would be one more public
// URL. This way the styles ride inside this file, and this file is only served
// to a token (see serveStatic in server/index.js).
import css from './console.css?inline'
import GuestChat from './GuestChat'
import AdminInbox from './AdminInbox'

// Everything behind the sign-in, as one module. The public bundle holds none of
// it: App.jsx fetches this file after a code has been accepted, with the token
// it was just given (loadConsole.js). Nothing under src/covert/ except
// Passcode, Note, useCovert, tripleTap, viewport and loadConsole may be
// imported from outside this file, or it lands back in what every visitor
// downloads.
export default function Console({ session, setSession, onLock }) {
  // In before the first paint, out again on lock, so a locked page carries no
  // more of the console's styling than a page that never signed in.
  useLayoutEffect(() => {
    const el = document.createElement('style')
    el.textContent = css
    document.head.appendChild(el)
    return () => el.remove()
  }, [])

  // The public side keeps the sign-in response as it arrived and never names
  // its fields. This is where it becomes the session the two screens expect.
  const s = useMemo(() => ({
    token: session.token,
    role: session.admin ? 'admin' : 'guest',
    sessionId: session.sessionId,
    nickname: session.name,
  }), [session])
  // A guest starting a new thread gets a new token and thread id back.
  const update = (next) => setSession({ ...session, token: next.token, sessionId: next.sessionId })

  return s.role === 'admin'
    ? <AdminInbox session={s} onLock={onLock} />
    : <GuestChat session={s} setSession={update} onLock={onLock} />
}
