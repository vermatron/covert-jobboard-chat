import { useState } from 'react'
import { Link } from 'react-router-dom'
import { jobs } from '../jobs'

const sorts = {
  team: (a, b) => a.team.localeCompare(b.team) || a.title.localeCompare(b.title),
  company: (a, b) => a.company.localeCompare(b.company) || a.title.localeCompare(b.title),
  title: (a, b) => a.title.localeCompare(b.title),
}

export default function Salaries() {
  const [by, setBy] = useState('team')
  const rows = [...jobs].sort(sorts[by])
  const th = (key, label) => (
    <th className="text-left px-4 py-3 font-semibold">
      <button type="button" onClick={() => setBy(key)} className={by === key ? 'text-alibaba-orange' : 'hover:text-alibaba-orange'}>{label}</button>
    </th>
  )
  return (
    <div className="max-w-5xl mx-auto px-4 sm:px-6 lg:px-8 py-12">
      <h1 className="text-3xl font-bold text-alibaba-gray-800 mb-2">Salaries</h1>
      <p className="text-alibaba-gray-500 mb-8">Pay ranges published by teams with open roles. Click a column to sort.</p>
      <div className="card p-0 overflow-x-auto">
        <table className="w-full text-sm">
          <thead className="bg-alibaba-gray-50 text-alibaba-gray-700">
            <tr>
              {th('title', 'Role')}
              {th('team', 'Team')}
              {th('company', 'Company')}
              <th className="text-left px-4 py-3 font-semibold">Type</th>
              <th className="text-left px-4 py-3 font-semibold">Range</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((j) => (
              <tr key={j.id} className="border-t border-alibaba-gray-200">
                <td className="px-4 py-3"><Link to={`/jobs/${j.id}`} className="text-alibaba-gray-800 hover:text-alibaba-orange font-medium">{j.title}</Link></td>
                <td className="px-4 py-3 text-alibaba-gray-600">{j.team}</td>
                <td className="px-4 py-3 text-alibaba-gray-600">{j.company}</td>
                <td className="px-4 py-3 text-alibaba-gray-600">{j.type}</td>
                <td className="px-4 py-3 text-alibaba-gray-800 whitespace-nowrap">{j.salary}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  )
}
