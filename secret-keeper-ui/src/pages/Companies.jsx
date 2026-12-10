import { Link } from 'react-router-dom'
import { companies } from '../jobs'

export default function Companies() {
  return (
    <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-12">
      <h1 className="text-3xl font-bold text-alibaba-gray-800 mb-2">Companies hiring now</h1>
      <p className="text-alibaba-gray-500 mb-8">{companies.length} teams with open roles</p>
      <div className="grid gap-4 md:grid-cols-2 lg:grid-cols-3">
        {companies.map((c) => (
          <div key={c.slug} className="card flex flex-col">
            <div className="flex items-center gap-3 mb-3">
              <div className="w-11 h-11 rounded-lg bg-alibaba-gray-100 flex items-center justify-center font-bold text-alibaba-orange">{c.name[0]}</div>
              <div>
                <h2 className="font-bold text-alibaba-gray-800 text-lg leading-tight">{c.name}</h2>
                <p className="text-xs text-alibaba-gray-400">{c.locations.join(' / ')}</p>
              </div>
            </div>
            <p className="text-sm text-alibaba-gray-600 mb-4">{c.blurb}</p>
            <p className="text-sm font-medium text-alibaba-gray-700 mb-2">{c.jobs.length} open {c.jobs.length === 1 ? 'role' : 'roles'}</p>
            <ul className="space-y-1 text-sm mt-auto">
              {c.jobs.map((j) => (
                <li key={j.id}><Link to={`/jobs/${j.id}`} className="text-alibaba-gray-600 hover:text-alibaba-orange">{j.title}</Link></li>
              ))}
            </ul>
          </div>
        ))}
      </div>
    </div>
  )
}
