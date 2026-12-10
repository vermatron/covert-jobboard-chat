import { useState } from 'react'
import { Link, useParams } from 'react-router-dom'
import { MapPinIcon, BriefcaseIcon, CurrencyDollarIcon, CheckIcon } from '@heroicons/react/24/outline'
import { getJob } from '../jobs'
import ApplyModal from '../components/ApplyModal'

export default function JobDetail() {
  const { id } = useParams()
  const job = getJob(id)
  const [applying, setApplying] = useState(false)
  const [saved, setSaved] = useState(false)

  if (!job) {
    return (
      <div className="max-w-3xl mx-auto px-4 py-24 text-center">
        <h1 className="text-2xl font-bold text-alibaba-gray-800 mb-4">Job not found</h1>
        <Link to="/" className="btn-primary inline-block">Back to jobs</Link>
      </div>
    )
  }

  return (
    <div className="max-w-4xl mx-auto px-4 sm:px-6 lg:px-8 py-10">
      <Link to="/" className="text-sm text-alibaba-gray-500 hover:text-alibaba-orange">← All jobs</Link>

      <div className="card mt-4">
        <div className="flex items-start gap-4">
          <div className="w-14 h-14 rounded-xl bg-alibaba-gray-100 flex items-center justify-center text-2xl font-bold text-alibaba-orange">
            {job.company[0]}
          </div>
          <div className="flex-1">
            <h1 className="text-2xl md:text-3xl font-bold text-alibaba-gray-800">{job.title}</h1>
            <p className="text-alibaba-gray-500">{job.company} · {job.team}</p>
            <div className="flex flex-wrap gap-4 mt-3 text-sm text-alibaba-gray-600">
              <span className="flex items-center gap-1"><MapPinIcon className="w-4 h-4" />{job.location}</span>
              <span className="flex items-center gap-1"><BriefcaseIcon className="w-4 h-4" />{job.type}</span>
              <span className="flex items-center gap-1"><CurrencyDollarIcon className="w-4 h-4" />{job.salary}</span>
            </div>
          </div>
          <button type="button" onClick={() => setApplying(true)} className="btn-primary hidden sm:block">Apply now</button>
        </div>
        <div className="flex flex-wrap gap-1.5 mt-4">
          {job.tags.map((t) => (
            <span key={t} className="px-2.5 py-1 rounded-md bg-alibaba-gray-100 text-alibaba-gray-600 text-xs">{t}</span>
          ))}
        </div>
      </div>

      <div className="grid md:grid-cols-3 gap-6 mt-6">
        <div className="md:col-span-2 space-y-6">
          <section className="card">
            <h2 className="section-subtitle font-semibold text-alibaba-gray-800 mb-2">About the role</h2>
            <p className="text-alibaba-gray-600">{job.about}</p>
          </section>
          <section className="card">
            <h2 className="font-semibold text-alibaba-gray-800 mb-3">What you'll do</h2>
            <ul className="space-y-2">
              {job.responsibilities.map((r) => (
                <li key={r} className="flex gap-2 text-alibaba-gray-600"><CheckIcon className="w-5 h-5 text-alibaba-orange shrink-0" />{r}</li>
              ))}
            </ul>
          </section>
          <section className="card">
            <h2 className="font-semibold text-alibaba-gray-800 mb-3">What we're looking for</h2>
            <ul className="space-y-2">
              {job.requirements.map((r) => (
                <li key={r} className="flex gap-2 text-alibaba-gray-600"><CheckIcon className="w-5 h-5 text-alibaba-orange shrink-0" />{r}</li>
              ))}
            </ul>
          </section>
        </div>

        <aside className="space-y-6">
          <div className="card">
            <h3 className="font-semibold text-alibaba-gray-800 mb-3">Perks</h3>
            <ul className="space-y-2 text-sm text-alibaba-gray-600">
              {job.perks.map((p) => <li key={p} className="flex gap-2"><span className="text-alibaba-orange">•</span>{p}</li>)}
            </ul>
            <button type="button" onClick={() => setApplying(true)} className="btn-primary w-full mt-4">Apply now</button>
            <button type="button" onClick={() => setSaved((v) => !v)} className="btn-secondary w-full mt-2">{saved ? 'Saved' : 'Save job'}</button>
          </div>
          <div className="card text-sm text-alibaba-gray-500">
            <p className="font-medium text-alibaba-gray-700 mb-1">{job.company}</p>
            <p>{job.about.slice(0, 90)}…</p>
          </div>
        </aside>
      </div>
      {applying && <ApplyModal job={job} onClose={() => setApplying(false)} />}
    </div>
  )
}
