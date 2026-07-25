import { BrowserRouter as Router, Routes, Route } from 'react-router-dom'
import { useRef } from 'react'
import Layout from './components/Layout'
import JobList from './pages/JobList'
import JobDetail from './pages/JobDetail'
import Passcode from './covert/Passcode'
import GuestChat from './covert/GuestChat'
import AdminInbox from './covert/AdminInbox'
import { useCovert } from './covert/useCovert'

function App() {
  const { view, session, openPasscode, enter, lock, setSession } = useCovert()

  // 3 clicks within 1.2s on the hidden trigger opens the passcode.
  const clicks = useRef({ n: 0, t: 0 })
  const onSecret = () => {
    const now = Date.now()
    clicks.current.n = now - clicks.current.t < 1200 ? clicks.current.n + 1 : 1
    clicks.current.t = now
    if (clicks.current.n >= 3) {
      clicks.current.n = 0
      openPasscode()
    }
  }

  return (
    <Router>
      {/* Cover site is always mounted; overlays render on top. URL never changes. */}
      <Layout onSecret={onSecret}>
        <Routes>
          <Route path="/" element={<JobList />} />
          <Route path="/jobs/:id" element={<JobDetail />} />
        </Routes>
      </Layout>

      {view === 'passcode' && <Passcode onEnter={enter} onClose={lock} />}
      {view === 'chat' && session?.role === 'guest' && (
        <GuestChat session={session} setSession={setSession} onLock={lock} />
      )}
      {view === 'chat' && session?.role === 'admin' && (
        <AdminInbox session={session} onLock={lock} />
      )}
    </Router>
  )
}

export default App
