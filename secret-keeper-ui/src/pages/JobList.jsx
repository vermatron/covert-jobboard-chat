import { Link } from 'react-router-dom'
import { useState } from 'react'
import { MapPinIcon, BriefcaseIcon, CurrencyDollarIcon } from '@heroicons/react/24/outline'
import { jobs } from '../jobs'

export default function JobList() {
  const [q, setQ] = useState('')
  const filtered = jobs.filter(
    (j) => (j.title + j.company + j.tags.join(' ')).toLowerCase().includes(q.toLowerCase()),
  )

  return (
    <div>
      {/* Hero */}
      <section className="bg-gradient-to-br from-alibaba-gray-800 to-alibaba-gray-900 text-white">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-16 text-center">
          <h1 className="text-4xl md:text-5xl font-bold mb-4">Find your next role</h1>
          <p className="text-alibaba-gray-300 mb-8 text-lg">{jobs.length} open positions at fast-growing teams</p>
          <div className="max-w-2xl mx-auto flex bg-white rounded-xl overflow-hidden shadow-lg">
            <input
              value={q}
              onChange={(e) => setQ(e.target.value)}
              placeholder="Search by role, company, or skill"
              className="flex-1 px-5 py-4 text-alibaba-gray-800 outline-none"
            />
            <button className="bg-alibaba-orange px-8 font-semibold">Search</button>
          </div>
        </div>
      </section>

      {/* Listing */}
      <section className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-12">
        <div className="flex items-center justify-between mb-6">
          <h2 className="text-2xl font-bold text-alibaba-gray-800">{filtered.length} jobs</h2>
          <div className="flex gap-2 text-sm">
            {['All', 'Remote', 'Full-time', 'Contract'].map((f) => (
              <span key={f} className="px-3 py-1.5 rounded-full bg-alibaba-gray-100 text-alibaba-gray-600 cursor-default">{f}</span>
            ))}
          </div>
        </div>

        <div className="grid gap-4 md:grid-cols-2 lg:grid-cols-3">
          {filtered.map((j) => (
            <Link key={j.id} to={`/jobs/${j.id}`} className="card block hover:border-alibaba-orange">
              <div className="flex items-start justify-between mb-3">
                <div className="w-11 h-11 rounded-lg bg-alibaba-gray-100 flex items-center justify-center font-bold text-alibaba-orange">
                  {j.company[0]}
                </div>
                <span className="text-xs text-alibaba-gray-400">{j.posted}</span>
              </div>
              <h3 className="font-bold text-alibaba-gray-800 text-lg">{j.title}</h3>
              <p className="text-alibaba-gray-500 text-sm mb-3">{j.company}</p>
              <p className="text-sm text-alibaba-gray-600 mb-4 line-clamp-2">{j.summary}</p>
              <div className="flex flex-wrap gap-3 text-xs text-alibaba-gray-500 mb-3">
                <span className="flex items-center gap-1"><MapPinIcon className="w-4 h-4" />{j.location}</span>
                <span className="flex items-center gap-1"><BriefcaseIcon className="w-4 h-4" />{j.type}</span>
                <span className="flex items-center gap-1"><CurrencyDollarIcon className="w-4 h-4" />{j.salary}</span>
              </div>
              <div className="flex flex-wrap gap-1.5">
                {j.tags.map((t) => (
                  <span key={t} className="px-2 py-1 rounded-md bg-alibaba-gray-100 text-alibaba-gray-600 text-xs">{t}</span>
                ))}
              </div>
            </Link>
          ))}
        </div>
      </section>
    </div>
  )
}
