import { useRef, useState } from 'react'
import { Link, useLocation } from 'react-router-dom'
import { BriefcaseIcon, MagnifyingGlassIcon, BellIcon, UserCircleIcon } from '@heroicons/react/24/outline'
import { MagnifyingGlassIcon as MagnifyingGlassSolid } from '@heroicons/react/24/solid'
import LampRow from './Lamps'
import { readSignal } from './signals'
import { usePrefs } from './prefs'
import SignInModal from './SignInModal'
import NotificationMenu from './NotificationMenu'
// The gesture only - nothing chat-related comes with it.
import { useTripleTap } from '../covert/tripleTap'

// Job-board cover shell. The footer copyright "·" is the hidden 3-click trigger
// (onStaff). Nothing here references a chat.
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

const footerCols = [
  { title: 'For Candidates', links: [
    { label: 'Browse Jobs', path: '/' },
    { label: 'Salary Guide', path: '/salaries' },
    { label: 'Career Advice', path: '/advice' },
  ] },
  { title: 'For Employers', links: [
    { label: 'Post a Job', path: '/employers' },
    { label: 'Pricing', path: '/employers' },
    { label: 'Browse Companies', path: '/companies' },
  ] },
  { title: 'Company', links: [
    { label: 'About Us', path: '/about' },
    { label: 'Help Center', path: '/help' },
    { label: 'Contact', path: '/contact' },
  ] },
]

export default function Layout({ children, onStaff, onNote }) {
  const location = useLocation()
  const [prefs, togglePref] = usePrefs()
  const red = prefs.red
  const onSearch = useTripleTap(() => togglePref('red'))
  const [signIn, setSignIn] = useState(false)
  const [bell, setBell] = useState(false)
  const bellRef = useRef(null)
  const nav = [
    { path: '/', label: 'Jobs' },
    { path: '/companies', label: 'Companies' },
    { path: '/salaries', label: 'Salaries' },
    { path: '/employers', label: 'For Employers' },
  ]
  const isActive = (path) =>
    path === '/'
      ? location.pathname === '/' || location.pathname.startsWith('/jobs')
      : location.pathname.startsWith(path)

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
              {nav.map((l) => (
                <Link key={l.label} to={l.path} aria-current={isActive(l.path) ? 'page' : undefined} className={`px-4 py-2 rounded-lg text-sm font-medium ${
                  red
                    ? `text-white hover:bg-red-700 ${isActive(l.path) ? 'bg-red-700' : ''}`
                    : isActive(l.path)
                      ? 'text-alibaba-orange bg-alibaba-gray-100'
                      : 'text-alibaba-gray-700 hover:bg-alibaba-gray-100'}`}>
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
              <div className="relative">
                <button ref={bellRef} type="button" onClick={() => setBell((v) => !v)} className={`p-2 rounded-lg ${red ? 'hover:bg-red-700' : 'hover:bg-alibaba-gray-100'}`}>
                  <BellIcon className={`w-5 h-5 ${red ? 'text-white' : 'text-alibaba-gray-600'}`} />
                </button>
                {bell && <NotificationMenu anchorRef={bellRef} onClose={() => setBell(false)} />}
              </div>
              <button type="button" onClick={() => setSignIn(true)} className="hidden sm:block btn-primary py-2 px-4 text-sm">Sign in</button>
              <button type="button" onClick={() => setSignIn(true)} className="sm:hidden">
                <UserCircleIcon className={`w-8 h-8 ${red ? 'text-red-200' : 'text-alibaba-gray-400'}`} />
              </button>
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
          {footerCols.map((col) => (
            <div key={col.title}>
              <h3 className="font-semibold mb-4">{col.title}</h3>
              <ul className="space-y-2 text-sm text-alibaba-gray-400">
                {col.links.map((l) => (
                  <li key={l.label}><Link to={l.path} className="hover:text-alibaba-orange">{l.label}</Link></li>
                ))}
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
                onClick={onStaff}
                className="cursor-default select-none px-1"
                aria-hidden="true"
              >·</span>{' '}
              <Link to="/privacy" className="hover:text-alibaba-orange">Privacy</Link> ·{' '}
              <Link to="/terms" className="hover:text-alibaba-orange">Terms</Link> ·{' '}
              <Link to="/sitemap" className="hover:text-alibaba-orange">Sitemap</Link>
            </p>
          </LampRow>
        </div>
      </footer>
      {signIn && <SignInModal onClose={() => setSignIn(false)} />}
    </div>
  )
}
