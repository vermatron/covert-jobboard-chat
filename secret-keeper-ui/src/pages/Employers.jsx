import { useState } from 'react'
import { CheckIcon } from '@heroicons/react/24/outline'
import Modal, { inputClass } from '../components/Modal'

const tiers = [
  { name: 'Starter', price: '$149', per: 'per listing', features: ['30 days live', 'Basic applicant inbox', 'Email support'] },
  { name: 'Growth', price: '$399', per: 'per month', features: ['Up to 5 active listings', 'Featured placement', 'Applicant tracking', 'Priority support'], highlight: true },
  { name: 'Scale', price: 'Custom', per: 'talk to us', features: ['Unlimited listings', 'Dedicated account manager', 'ATS integrations', 'Hiring analytics'] },
]

function ContactSales({ onClose }) {
  const [done, setDone] = useState(false)
  const [f, setF] = useState({ name: '', email: '', company: '', size: '', msg: '' })
  const set = (k) => (e) => setF({ ...f, [k]: e.target.value })
  return (
    <Modal title={done ? 'Thanks for reaching out' : 'Contact sales'} onClose={onClose}>
      {done ? (
        <div className="space-y-4">
          <p className="text-alibaba-gray-600">We received your request, {f.name || 'and'} a member of our team will email you within one business day.</p>
          <button type="button" onClick={onClose} className="btn-primary w-full">Close</button>
        </div>
      ) : (
        <form
          onSubmit={(e) => {
            e.preventDefault()
            fetch('/api/leads', {
              method: 'POST',
              headers: { 'content-type': 'application/json' },
              body: JSON.stringify(f),
            }).catch(() => {})
            setDone(true)
          }}
          className="space-y-3"
        >
          <input required placeholder="Your name" value={f.name} onChange={set('name')} className={inputClass} autoFocus />
          <input required type="email" placeholder="Work email" value={f.email} onChange={set('email')} className={inputClass} />
          <input required placeholder="Company" value={f.company} onChange={set('company')} className={inputClass} />
          <select value={f.size} onChange={set('size')} className={inputClass}>
            <option value="">Company size</option>
            <option>1-10</option>
            <option>11-50</option>
            <option>51-200</option>
            <option>201+</option>
          </select>
          <textarea rows={3} placeholder="Tell us about your hiring needs" value={f.msg} onChange={set('msg')} className={inputClass} />
          <button type="submit" className="btn-primary w-full">Send request</button>
        </form>
      )}
    </Modal>
  )
}

export default function Employers() {
  const [open, setOpen] = useState(false)
  return (
    <div>
      <section className="bg-gradient-to-br from-alibaba-gray-800 to-alibaba-gray-900 text-white">
        <div className="max-w-4xl mx-auto px-4 py-16 text-center">
          <h1 className="text-4xl font-bold mb-4">Hire people who fit your team</h1>
          <p className="text-alibaba-gray-300 text-lg mb-8">Reach engineers, designers, and operators actively looking for their next role.</p>
          <button type="button" onClick={() => setOpen(true)} className="btn-primary">Post a job</button>
        </div>
      </section>
      <section className="max-w-6xl mx-auto px-4 sm:px-6 lg:px-8 py-12">
        <div className="grid gap-6 md:grid-cols-3 mb-14">
          {[
            ['Qualified reach', 'Listings are shown to candidates searching by role, skill, and location.'],
            ['Simple review', 'Every applicant lands in one inbox with their profile and notes.'],
            ['Transparent pay', 'Published salary ranges earn more applications and fewer drop-offs.'],
          ].map(([t, d]) => (
            <div key={t} className="card"><h3 className="font-semibold text-alibaba-gray-800 mb-2">{t}</h3><p className="text-sm text-alibaba-gray-600">{d}</p></div>
          ))}
        </div>
        <h2 className="text-2xl font-bold text-alibaba-gray-800 mb-6 text-center">Pricing</h2>
        <div className="grid gap-6 md:grid-cols-3">
          {tiers.map((t) => (
            <div key={t.name} className={`card flex flex-col ${t.highlight ? 'border-alibaba-orange' : ''}`}>
              <h3 className="font-semibold text-alibaba-gray-800">{t.name}</h3>
              <p className="mt-2"><span className="text-3xl font-bold text-alibaba-gray-800">{t.price}</span> <span className="text-sm text-alibaba-gray-500">{t.per}</span></p>
              <ul className="space-y-2 my-5 text-sm text-alibaba-gray-600 flex-1">
                {t.features.map((x) => <li key={x} className="flex gap-2"><CheckIcon className="w-5 h-5 text-alibaba-orange shrink-0" />{x}</li>)}
              </ul>
              <button type="button" onClick={() => setOpen(true)} className={t.highlight ? 'btn-primary' : 'btn-secondary'}>Post a job</button>
            </div>
          ))}
        </div>
      </section>
      {open && <ContactSales onClose={() => setOpen(false)} />}
    </div>
  )
}
