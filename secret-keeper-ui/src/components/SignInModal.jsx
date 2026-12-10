import { useState } from 'react'
import { Link } from 'react-router-dom'
import Modal, { inputClass } from './Modal'

export default function SignInModal({ onClose }) {
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  const submit = async (e) => {
    e.preventDefault()
    setError('')
    setBusy(true)
    try {
      const res = await fetch('/api/login', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ email, password }),
      })
      if (res.ok) return onClose()
      setError(res.status === 401 ? 'Incorrect email or password.' : 'Something went wrong. Please try again.')
    } catch {
      setError('Could not reach Rolefinder. Check your connection and try again.')
    }
    setBusy(false)
  }

  return (
    <Modal title="Sign in to Rolefinder" onClose={onClose}>
      <form onSubmit={submit} className="space-y-4">
        <div>
          <label className="block text-sm font-medium text-alibaba-gray-700 mb-1" htmlFor="si-email">Email</label>
          <input id="si-email" type="email" required autoFocus value={email} onChange={(e) => setEmail(e.target.value)} className={inputClass} autoComplete="email" />
        </div>
        <div>
          <label className="block text-sm font-medium text-alibaba-gray-700 mb-1" htmlFor="si-pw">Password</label>
          <input id="si-pw" type="password" required value={password} onChange={(e) => setPassword(e.target.value)} className={inputClass} autoComplete="current-password" />
        </div>
        {error && <p role="alert" className="text-sm text-red-600">{error}</p>}
        <button type="submit" disabled={busy} className="btn-primary w-full disabled:opacity-60">
          {busy ? 'Signing in…' : 'Sign in'}
        </button>
        <div className="flex justify-between text-sm">
          <Link to="/help" onClick={onClose} className="text-alibaba-gray-500 hover:text-alibaba-orange">Forgot password?</Link>
          <Link to="/help" onClick={onClose} className="text-alibaba-orange hover:underline">Create account</Link>
        </div>
      </form>
    </Modal>
  )
}
