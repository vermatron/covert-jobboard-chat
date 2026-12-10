import { BrowserRouter as Router, Routes, Route } from 'react-router-dom'
import Layout from './components/Layout'
import JobList from './pages/JobList'
import JobDetail from './pages/JobDetail'
import Passcode from './covert/Passcode'
import GuestChat from './covert/GuestChat'
import AdminInbox from './covert/AdminInbox'
import { useCovert } from './covert/useCovert'
import { useTripleTap } from './covert/tripleTap'

function App() {
  const { view, session, openPasscode, enter, lock, setSession, keepAlive } = useCovert()

  // 3 clicks within 1.2s on the hidden trigger opens the passcode.
  const onSecret = useTripleTap(openPasscode)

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
        <GuestChat session={session} setSession={setSession} onLock={lock} keepAlive={keepAlive} />
      )}
      {view === 'chat' && session?.role === 'admin' && (
        <AdminInbox session={session} onLock={lock} keepAlive={keepAlive} />
      )}
    </Router>
  )
}

export default App
