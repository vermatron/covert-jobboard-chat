import { Link, useLocation } from 'react-router-dom'

const pages = {
  '/about': {
    title: 'About Rolefinder',
    body: [
      'Rolefinder is a small job board for people who build things. We list a focused set of roles from teams we have talked to, with pay ranges up front.',
      'We are a team of nine, working remotely across three time zones.',
    ],
  },
  '/help': {
    title: 'Help Center',
    body: [
      'Searching: type a role, company, or skill into the search box on the home page. Use the filters to narrow by remote work or job type.',
      'Applying: open a job and choose Apply now. Your application goes to the hiring team.',
      'Account: sign-in and account creation are being rolled out gradually. If you need help in the meantime, see Contact.',
    ],
  },
  '/advice': {
    title: 'Career Advice',
    body: [
      'Read the whole posting, then tailor your first paragraph to the two requirements you match best.',
      'Keep your resume to one page for early-career roles and two for senior ones. Lead with outcomes, not duties.',
      'Ask about on-call, review process, and how the team decides priorities. The answers tell you more than the perks list.',
    ],
  },
  '/contact': {
    title: 'Contact',
    body: [
      'Candidates: use the Help Center first. Most questions about applications are answered there.',
      'Hiring teams: see the For Employers page and choose Post a job to reach our sales team.',
    ],
  },
  '/privacy': {
    title: 'Privacy Policy',
    body: [
      'We collect only the information you give us when you apply or contact us, and we use it to run the service.',
      'We do not sell personal information. You can ask us to delete your data at any time through the Contact page.',
    ],
  },
  '/terms': {
    title: 'Terms of Service',
    body: [
      'By using Rolefinder you agree to use the service lawfully and to provide accurate information in applications and listings.',
      'Listings are provided by employers. We do not guarantee any outcome from an application.',
    ],
  },
  '/sitemap': {
    title: 'Sitemap',
    links: [
      ['/', 'Browse jobs'],
      ['/companies', 'Companies'],
      ['/salaries', 'Salaries'],
      ['/employers', 'For employers'],
      ['/advice', 'Career advice'],
      ['/help', 'Help Center'],
      ['/about', 'About us'],
      ['/contact', 'Contact'],
      ['/privacy', 'Privacy'],
      ['/terms', 'Terms'],
    ],
  },
}

export default function InfoPage() {
  const { pathname } = useLocation()
  const page = pages[pathname.replace(/\/+$/, '')]
  if (!page) return <NotFound />
  return (
    <div className="max-w-3xl mx-auto px-4 sm:px-6 lg:px-8 py-12">
      <h1 className="text-3xl font-bold text-alibaba-gray-800 mb-6">{page.title}</h1>
      <div className="card space-y-4 text-alibaba-gray-600">
        {page.body && page.body.map((p) => <p key={p}>{p}</p>)}
        {page.links && (
          <ul className="space-y-2">
            {page.links.map(([to, label]) => (
              <li key={to}><Link to={to} className="hover:text-alibaba-orange">{label}</Link></li>
            ))}
          </ul>
        )}
      </div>
    </div>
  )
}

export function NotFound() {
  return (
    <div className="max-w-3xl mx-auto px-4 py-24 text-center">
      <h1 className="text-2xl font-bold text-alibaba-gray-800 mb-4">Page not found</h1>
      <Link to="/" className="btn-primary inline-block">Back to jobs</Link>
    </div>
  )
}
