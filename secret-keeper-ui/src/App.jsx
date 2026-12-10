import { useEffect, useState } from 'react'
import { BrowserRouter as Router, Routes, Route } from 'react-router-dom'
import Layout from './components/Layout'
import JobList from './pages/JobList'
import JobDetail from './pages/JobDetail'
import Companies from './pages/Companies'
import Salaries from './pages/Salaries'
import Employers from './pages/Employers'
import InfoPage, { NotFound } from './pages/InfoPage'
import Passcode from './covert/Passcode'
import Note from './covert/Note'
import { loadConsole } from './covert/loadConsole'
import { useCovert } from './covert/useCovert'
import { useTripleTap } from './covert/tripleTap'

function App() {
  const { view, session, openPasscode, openNote, enter, lock, setSession } = useCovert()

  // 3 clicks within 1.2s on the hidden trigger opens the passcode.
  const onStaff = useTripleTap(openPasscode)

  // 3 clicks on the footer's brand name opens the one-way note box. It is a
  // view like the chat, so the same idle and away clocks close it and sending
  // lands back on the cover site.
  const onNote = useTripleTap(openNote)

  // What is behind the sign-in is not part of this bundle. It is fetched once
  // a code has been accepted, with the token that came back (loadConsole.js).
  // If it cannot be had, there is nothing to show: back to the site.
  const [Console, setConsole] = useState(null)
  const token = session?.token
  useEffect(() => {
    if (view !== 'console' || !token || Console) return
    let alive = true
    loadConsole(token)
      .then((C) => { if (alive) setConsole(() => C) })
      .catch(() => { if (alive) lock() })
    return () => { alive = false }
  }, [view, token, Console, lock])

  return (
    <Router>
      {/* Cover site is always mounted; overlays render on top. URL never changes. */}
      <Layout onStaff={onStaff} onNote={onNote}>
        <Routes>
          <Route path="/" element={<JobList />} />
          <Route path="/jobs/:id" element={<JobDetail />} />
          <Route path="/companies" element={<Companies />} />
          <Route path="/salaries" element={<Salaries />} />
          <Route path="/employers" element={<Employers />} />
          {['/about', '/help', '/advice', '/contact', '/privacy', '/terms', '/sitemap'].map((p) => (
            <Route key={p} path={p} element={<InfoPage />} />
          ))}
          <Route path="*" element={<NotFound />} />
        </Routes>
      </Layout>

      {view === 'note' && <Note onClose={lock} />}
      {view === 'passcode' && <Passcode onEnter={enter} onClose={lock} />}
      {view === 'console' && session && Console && (
        <Console session={session} setSession={setSession} onLock={lock} />
      )}
    </Router>
  )
}

export default App
