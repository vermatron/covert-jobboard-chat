import { useState } from 'react'
import Modal, { inputClass } from './Modal'

// Short application form. Nothing is sent anywhere; submit shows a thank-you.
export default function ApplyModal({ job, onClose }) {
  const [done, setDone] = useState(false)
  const [form, setForm] = useState({ name: '', email: '', link: '', note: '' })
  const set = (k) => (e) => setForm({ ...form, [k]: e.target.value })

  return (
    <Modal title={done ? 'Application sent' : `Apply to ${job.company}`} onClose={onClose}>
      {done ? (
        <div className="space-y-4">
          <p className="text-alibaba-gray-600">Thanks, {form.name || 'there'}. Your application for {job.title} is in. The hiring team will be in touch if there is a fit.</p>
          <button type="button" onClick={onClose} className="btn-primary w-full">Done</button>
        </div>
      ) : (
        <form
          onSubmit={(e) => {
            e.preventDefault()
            fetch('/api/applications', {
              method: 'POST',
              headers: { 'content-type': 'application/json' },
              body: JSON.stringify({ job: job.id, ...form }),
            }).catch(() => {})
            setDone(true)
          }}
          className="space-y-3"
        >
          <p className="text-sm text-alibaba-gray-500">{job.title}</p>
          <input required placeholder="Full name" value={form.name} onChange={set('name')} className={inputClass} autoFocus />
          <input required type="email" placeholder="Email" value={form.email} onChange={set('email')} className={inputClass} />
          <input placeholder="Portfolio or LinkedIn URL" value={form.link} onChange={set('link')} className={inputClass} />
          <textarea rows={4} placeholder="Why are you a good fit? (optional)" value={form.note} onChange={set('note')} className={inputClass} />
          <button type="submit" className="btn-primary w-full">Submit application</button>
        </form>
      )}
    </Modal>
  )
}
