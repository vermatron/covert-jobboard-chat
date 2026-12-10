import { Link, useLocation } from 'react-router-dom'
import { BriefcaseIcon, MagnifyingGlassIcon, BellIcon, UserCircleIcon } from '@heroicons/react/24/outline'
import { MagnifyingGlassIcon as MagnifyingGlassSolid } from '@heroicons/react/24/solid'
import LampRow from './Lamps'
import { readSignal } from './signals'
import { usePrefs } from './prefs'
// The gesture only - nothing chat-related comes with it.
import { useTripleTap } from '../covert/tripleTap'

// Job-board cover shell. The footer copyright "·" is the hidden 3-click trigger
// (onSecret). Nothing here references a chat.
//
// Triple-tapping the search button paints the header red for everyone, and it
// stays red until somebody triple-taps it again. The bit is shared and stored on
// the server alongside the footer lamps (see prefs.js and server/lamps.js).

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

export default function Layout({ children, onSecret, onNote }) {
  const location = useLocation()
  const [prefs, togglePref] = usePrefs()
  const red = prefs.red
  const onSearch = useTripleTap(() => togglePref('red'))
  const nav = [
    { path: '/', label: 'Jobs' },
    { path: '/', label: 'Companies' },
    { path: '/', label: 'Salaries' },
    { path: '/', label: 'For Employers' },
  ]

  return (
    <div className="min-h-screen flex flex-col bg-alibaba-gray-50">
      <header className={`${red ? 'bg-red-600' : 'bg-white'} shadow-sm sticky top-0 z-30 transition-colors duration-500`}>
        <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8">
          <div className="flex justify-between items-center py-3">
            <Link to="/" className="flex items-center space-x-2">
              {/* On red, the orange brand mark would vanish, so it goes white; the
                  green signal goes a lighter green so it still reads. */}
              <BriefcaseIcon className={`w-7 h-7 ${
                unopened ? (red ? 'text-green-300' : 'text-green-600') : (red ? 'text-white' : 'text-alibaba-orange')
              }`} />
              <span className={`text-2xl font-bold ${red ? 'text-white' : 'text-alibaba-gray-800'}`}>Rolefinder</span>
            </Link>
            <nav className="hidden md:flex space-x-1">
              {nav.map((l, i) => (
                <Link key={i} to={l.path} className={`px-4 py-2 rounded-lg text-sm font-medium ${
                  red ? 'text-white hover:bg-red-700' : 'text-alibaba-gray-700 hover:bg-alibaba-gray-100'}`}>
                  {l.label}
                </Link>
              ))}
            </nav>
            <div className="flex items-center space-x-3">
              {/* Signalling state fills the whole button green with a solid
                  glyph. A recolored outline icon was too thin to notice at a
                  glance, which defeats the point - it has to read from across
                  a room. No title or tooltip: a filled search button is
                  ordinary job-board furniture. Its only behaviour is hidden:
                  three quick taps toggle the shared red header. A single tap
                  does nothing, as before. */}
              <button
                type="button"
                onClick={onSearch}
                className={`p-2 rounded-lg touch-manipulation ${mailWaiting
                  ? 'bg-green-600 hover:bg-green-700'
                  : red ? 'hover:bg-red-700' : 'hover:bg-alibaba-gray-100'}`}
              >
                {mailWaiting
                  ? <MagnifyingGlassSolid className="w-5 h-5 text-white" />
                  : <MagnifyingGlassIcon className={`w-5 h-5 ${red ? 'text-white' : 'text-alibaba-gray-600'}`} />}
              </button>
              <button className={`p-2 rounded-lg ${red ? 'hover:bg-red-700' : 'hover:bg-alibaba-gray-100'}`}>
                <BellIcon className={`w-5 h-5 ${red ? 'text-white' : 'text-alibaba-gray-600'}`} />
              </button>
              <button className="hidden sm:block btn-primary py-2 px-4 text-sm">Sign in</button>
              <UserCircleIcon className={`w-8 h-8 sm:hidden ${red ? 'text-red-200' : 'text-alibaba-gray-400'}`} />
            </div>
          </div>
        </div>
      </header>

      <main className="flex-grow">{children}</main>

      <footer className="bg-alibaba-gray-800 text-white mt-16">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-12 grid grid-cols-2 md:grid-cols-4 gap-8">
          <div>
            {/* hidden trigger: the brand name. 3 clicks (onNote). */}
            <h3 onClick={onNote} className="text-lg font-bold mb-4 cursor-default select-none touch-manipulation">Rolefinder</h3>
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
          <LampRow state={prefs} onTap={togglePref}>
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
