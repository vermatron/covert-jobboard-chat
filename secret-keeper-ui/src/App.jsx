import { BrowserRouter as Router, Routes, Route } from 'react-router-dom'
import Layout from './components/Layout'
import JobList from './pages/JobList'
import JobDetail from './pages/JobDetail'
import Passcode from './covert/Passcode'
import Note from './covert/Note'
import GuestChat from './covert/GuestChat'
import AdminInbox from './covert/AdminInbox'
import { useCovert } from './covert/useCovert'
import { useTripleTap } from './covert/tripleTap'

function App() {
  const { view, session, openPasscode, openNote, enter, lock, dropped, setSession } = useCovert()

  // 3 clicks within 1.2s on the hidden trigger opens the passcode.
  const onSecret = useTripleTap(openPasscode)

  // 3 clicks on the footer's brand name opens the one-way note box. It is a
  // view like the chat, so the same idle and away clocks close it and sending
  // lands back on the cover site.
  const onNote = useTripleTap(openNote)

  return (
    <Router>
      {/* Cover site is always mounted; overlays render on top. URL never changes. */}
      <Layout onSecret={onSecret} onNote={onNote}>
        <Routes>
          <Route path="/" element={<JobList />} />
          <Route path="/jobs/:id" element={<JobDetail />} />
        </Routes>
      </Layout>

      {view === 'note' && <Note onClose={lock} />}
      {view === 'passcode' && <Passcode onEnter={enter} onClose={lock} />}
      {view === 'chat' && session?.role === 'guest' && (
        <GuestChat session={session} setSession={setSession} onLock={lock} onDropped={dropped} />
      )}
      {view === 'chat' && session?.role === 'admin' && (
        <AdminInbox session={session} onLock={lock} onDropped={dropped} />
      )}
    </Router>
  )
}

export default App
