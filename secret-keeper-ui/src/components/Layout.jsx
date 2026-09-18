import { Link, useLocation } from 'react-router-dom'
import { BriefcaseIcon, MagnifyingGlassIcon, BellIcon, UserCircleIcon } from '@heroicons/react/24/outline'
import { MagnifyingGlassIcon as MagnifyingGlassSolid } from '@heroicons/react/24/solid'
import LampRow from './Lamps'
import { readSignal } from './signals'

// Job-board cover shell. The footer copyright "·" is the hidden 3-click trigger
// (onSecret). Nothing here references a chat.

// Read the two opaque signal bits the server injected into index.html at
// serve time, once at module load. No fetch, no timer, no re-check - the page
// reflects the moment it was served, same as every other visitor's copy.
// Absent tags (fail-open: rebuilt index.html, or dev server with no
// injection) just leave both false - icons render their normal color.
//
// The footer lamps (x-c / x-d) arrive the same way but are NOT read here: they
// can change after load, so LampRow holds them in state instead of a const.
const mailWaiting = readSignal('x-a')  // search icon
const unopened = readSignal('x-b')     // briefcase icon

export default function Layout({ children, onSecret }) {
  const location = useLocation()
  const nav = [
    { path: '/', label: 'Jobs' },
    { path: '/', label: 'Companies' },
    { path: '/', label: 'Salaries' },
    { path: '/', label: 'For Employers' },
  ]

  return (
    <div className="min-h-screen flex flex-col bg-alibaba-gray-50">
      <header className="bg-white shadow-sm sticky top-0 z-30">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8">
          <div className="flex justify-between items-center py-3">
            <Link to="/" className="flex items-center space-x-2">
              <BriefcaseIcon className={`w-7 h-7 ${unopened ? 'text-green-600' : 'text-alibaba-orange'}`} />
              <span className="text-2xl font-bold text-alibaba-gray-800">Rolefinder</span>
            </Link>
            <nav className="hidden md:flex space-x-1">
              {nav.map((l, i) => (
                <Link key={i} to={l.path} className="px-4 py-2 rounded-lg text-sm font-medium text-alibaba-gray-700 hover:bg-alibaba-gray-100">
                  {l.label}
                </Link>
              ))}
            </nav>
            <div className="flex items-center space-x-3">
              {/* Signalling state fills the whole button green with a solid
                  glyph. A recolored outline icon was too thin to notice at a
                  glance, which defeats the point - it has to read from across
                  a room, without becoming a control that does anything. Still
                  no onClick, title, or tooltip: this is paint only, and a
                  filled search button is ordinary job-board furniture. */}
              <button
                className={mailWaiting
                  ? 'p-2 rounded-lg bg-green-600 hover:bg-green-700'
                  : 'p-2 rounded-lg hover:bg-alibaba-gray-100'}
              >
                {mailWaiting
                  ? <MagnifyingGlassSolid className="w-5 h-5 text-white" />
                  : <MagnifyingGlassIcon className="w-5 h-5 text-alibaba-gray-600" />}
              </button>
              <button className="p-2 hover:bg-alibaba-gray-100 rounded-lg"><BellIcon className="w-5 h-5 text-alibaba-gray-600" /></button>
              <button className="hidden sm:block btn-primary py-2 px-4 text-sm">Sign in</button>
              <UserCircleIcon className="w-8 h-8 text-alibaba-gray-400 sm:hidden" />
            </div>
          </div>
        </div>
      </header>

      <main className="flex-grow">{children}</main>

      <footer className="bg-alibaba-gray-800 text-white mt-16">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-12 grid grid-cols-2 md:grid-cols-4 gap-8">
          <div>
            <h3 className="text-lg font-bold mb-4">Rolefinder</h3>
            <p className="text-alibaba-gray-400 text-sm">Where great people meet great teams.</p>
          </div>
          {['For Candidates', 'For Employers', 'Company'].map((h) => (
            <div key={h}>
              <h3 className="font-semibold mb-4">{h}</h3>
              <ul className="space-y-2 text-sm text-alibaba-gray-400">
                <li><a href="#" className="hover:text-alibaba-orange">Browse Jobs</a></li>
                <li><a href="#" className="hover:text-alibaba-orange">Career Advice</a></li>
                <li><a href="#" className="hover:text-alibaba-orange">Help Center</a></li>
              </ul>
            </div>
          ))}
        </div>
        <div className="border-t border-alibaba-gray-700 py-6 text-sm text-alibaba-gray-400">
          {/* Last row: a lamp at each edge, the copyright between them. */}
          <LampRow>
            {/* hidden trigger: the middle dot. 3 clicks. */}
            <p>
              &copy; 2026 Rolefinder, Inc.{' '}
              <span
                onClick={onSecret}
                className="cursor-default select-none px-1"
                aria-hidden="true"
              >·</span>{' '}
              Privacy · Terms · Sitemap
            </p>
          </LampRow>
        </div>
      </footer>
    </div>
  )
}
