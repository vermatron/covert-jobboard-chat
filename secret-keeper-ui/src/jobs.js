// Static job listings. No backend needed; ships in the bundle.
export const jobs = [
  {
    id: 'sr-frontend-eng',
    title: 'Senior Frontend Engineer',
    company: 'Northwind Labs',
    location: 'Remote · US',
    type: 'Full-time',
    salary: '$150k – $190k',
    tags: ['React', 'TypeScript', 'Design Systems'],
    team: 'Product Engineering',
    posted: '2 days ago',
    summary:
      'Own the component library and design-system tooling powering our customer-facing apps.',
    about:
      'Northwind Labs builds analytics tooling used by thousands of small businesses. We are a remote-first team of 40 that ships every day and cares deeply about craft.',
    responsibilities: [
      'Lead architecture of our shared React component library',
      'Partner with design to turn Figma systems into accessible, themeable code',
      'Mentor engineers and raise the bar on frontend quality',
      'Drive performance budgets and Core Web Vitals across surfaces',
    ],
    requirements: [
      '6+ years building production web applications',
      'Deep React + TypeScript expertise',
      'Experience owning a design system or component library',
      'Strong eye for accessibility (WCAG) and performance',
    ],
    perks: ['Fully remote', 'Home-office stipend', '4-day release weeks', 'Equity'],
  },
  {
    id: 'backend-platform',
    title: 'Backend Platform Engineer',
    company: 'Harbor Data',
    location: 'New York, NY · Hybrid',
    type: 'Full-time',
    salary: '$160k – $205k',
    tags: ['Go', 'Kubernetes', 'Distributed Systems'],
    team: 'Platform',
    posted: '5 days ago',
    summary: 'Build the multi-tenant data plane that ingests billions of events a day.',
    about:
      'Harbor Data powers real-time pipelines for fintech customers. Reliability is the product; we obsess over latency, correctness, and clean abstractions.',
    responsibilities: [
      'Design and operate high-throughput ingestion services in Go',
      'Own reliability for the streaming data plane (SLOs, on-call, chaos testing)',
      'Improve developer experience with self-serve platform tooling',
    ],
    requirements: [
      '5+ years backend / distributed systems',
      'Production Go and Kubernetes experience',
      'Comfort with observability, load testing, and incident response',
    ],
    perks: ['Hybrid NYC', 'Learning budget', 'Paid on-call', 'Equity'],
  },
  {
    id: 'product-designer',
    title: 'Product Designer',
    company: 'Lantern',
    location: 'Remote · EU',
    type: 'Full-time',
    salary: '€70k – €95k',
    tags: ['Figma', 'UX Research', 'Prototyping'],
    team: 'Design',
    posted: '1 week ago',
    summary: 'Shape end-to-end product experiences from research through polished UI.',
    about:
      'Lantern helps nonprofits run their programs. Small team, big mission, and a designer-led culture.',
    responsibilities: [
      'Run discovery and usability research with real users',
      'Design flows and high-fidelity UI in Figma',
      'Maintain and evolve the design system alongside engineering',
    ],
    requirements: [
      '4+ years product design',
      'Strong portfolio across web and mobile',
      'Comfortable owning research and visual design',
    ],
    perks: ['Remote EU', 'Mission-driven', 'Conference budget', 'Flexible hours'],
  },
  {
    id: 'devops-sre',
    title: 'Site Reliability Engineer',
    company: 'Harbor Data',
    location: 'Remote · US',
    type: 'Full-time',
    salary: '$155k – $200k',
    tags: ['Terraform', 'AWS', 'Observability'],
    team: 'SRE',
    posted: '3 days ago',
    summary: 'Keep a demanding real-time platform fast, safe, and boring to operate.',
    about:
      'Join the SRE team keeping Harbor Data’s pipelines humming. We automate everything and treat toil as a bug.',
    responsibilities: [
      'Own infrastructure-as-code across AWS with Terraform',
      'Build observability and alerting that catches issues before customers do',
      'Lead blameless incident reviews and reliability improvements',
    ],
    requirements: [
      '4+ years SRE / DevOps',
      'Deep AWS + Terraform experience',
      'Strong scripting and automation instincts',
    ],
    perks: ['Remote', 'Paid on-call', 'Home-office stipend', 'Equity'],
  },
  {
    id: 'data-scientist',
    title: 'Data Scientist, Growth',
    company: 'Northwind Labs',
    location: 'Remote · US',
    type: 'Full-time',
    salary: '$140k – $180k',
    tags: ['Python', 'SQL', 'Experimentation'],
    team: 'Growth',
    posted: '6 days ago',
    summary: 'Turn product data into experiments that move activation and retention.',
    about:
      'Work at the intersection of product and data, designing experiments that shape our roadmap.',
    responsibilities: [
      'Design and analyze A/B experiments end to end',
      'Build models for activation, retention, and churn',
      'Partner with product to translate insight into roadmap',
    ],
    requirements: [
      '3+ years in data science / analytics',
      'Fluent in Python and SQL',
      'Solid grounding in statistics and experimentation',
    ],
    perks: ['Remote', 'Learning budget', 'Flexible hours', 'Equity'],
  },
  {
    id: 'mobile-eng',
    title: 'Mobile Engineer (iOS)',
    company: 'Lantern',
    location: 'Remote · Global',
    type: 'Contract',
    salary: '$90 – $130 / hr',
    tags: ['Swift', 'SwiftUI', 'iOS'],
    team: 'Mobile',
    posted: '4 days ago',
    summary: 'Ship a delightful iOS app that field teams rely on every day.',
    about:
      'Contract role with strong potential to convert. You’ll own the iOS app end to end.',
    responsibilities: [
      'Build and ship features in SwiftUI',
      'Improve offline-first reliability for field use',
      'Collaborate closely with design and backend',
    ],
    requirements: [
      '4+ years iOS development',
      'Strong Swift + SwiftUI',
      'Experience with offline sync and performance tuning',
    ],
    perks: ['Fully remote', 'Flexible contract', 'Path to full-time'],
  },
  {
    id: 'eng-manager-payments',
    title: 'Engineering Manager, Payments',
    company: 'Brightline',
    location: 'Chicago, IL · Hybrid',
    type: 'Full-time',
    salary: '$185k – $235k',
    tags: ['Leadership', 'Payments', 'Java'],
    team: 'Payments',
    posted: '1 day ago',
    summary: 'Lead a team of eight engineers building billing and payout infrastructure.',
    about:
      'Brightline makes invoicing and payout software for independent service businesses. We move real money, so we value careful design and calm launches.',
    responsibilities: [
      'Grow and coach a team of engineers across two product areas',
      'Set quarterly goals with product and finance partners',
      'Keep delivery predictable without burning people out',
    ],
    requirements: [
      '3+ years managing engineers',
      'Background in payments, billing, or ledgers',
      'Clear written communication',
    ],
    perks: ['Hybrid Chicago', 'Learning budget', 'Equity', '16 weeks parental leave'],
  },
  {
    id: 'support-engineer',
    title: 'Customer Support Engineer',
    company: 'Brightline',
    location: 'Remote · US',
    type: 'Full-time',
    salary: '$95k – $120k',
    tags: ['APIs', 'Debugging', 'Customer Success'],
    team: 'Support',
    posted: '3 days ago',
    summary: 'Help developers integrate our API and turn their feedback into fixes.',
    about:
      'The support engineering team is the front line for our API customers and a direct line into the product roadmap.',
    responsibilities: [
      'Debug integration issues with customers over email and video',
      'Write and maintain help articles and sample code',
      'Escalate and track bugs with the engineering team',
    ],
    requirements: [
      '2+ years in a technical support or developer role',
      'Comfortable reading logs and HTTP traces',
      'Patient, clear communicator',
    ],
    perks: ['Remote', 'Home-office stipend', 'Flexible hours'],
  },
  {
    id: 'ml-engineer',
    title: 'Machine Learning Engineer',
    company: 'Fieldwork',
    location: 'Remote · US',
    type: 'Full-time',
    salary: '$170k – $220k',
    tags: ['Python', 'PyTorch', 'MLOps'],
    team: 'Machine Learning',
    posted: '2 days ago',
    summary: 'Ship forecasting models that help crews plan their week.',
    about:
      'Fieldwork builds scheduling software for construction and trades. Our models predict job duration and materials so crews show up prepared.',
    responsibilities: [
      'Train, evaluate, and deploy forecasting models',
      'Build the pipelines that keep training data fresh',
      'Monitor model quality in production',
    ],
    requirements: [
      '4+ years applied machine learning',
      'Strong Python and PyTorch',
      'Experience running models in production',
    ],
    perks: ['Fully remote', 'Equity', 'Learning budget', 'Annual team offsite'],
  },
  {
    id: 'technical-writer',
    title: 'Technical Writer',
    company: 'Fieldwork',
    location: 'Remote · Global',
    type: 'Contract',
    salary: '$60 – $85 / hr',
    tags: ['Docs', 'API Reference', 'Markdown'],
    team: 'Documentation',
    posted: '1 week ago',
    summary: 'Rewrite our developer docs so a new integrator is productive in an afternoon.',
    about:
      'A six-month contract to overhaul our public documentation and API reference.',
    responsibilities: [
      'Audit existing docs and propose a new structure',
      'Write guides, tutorials, and reference pages',
      'Work with engineers to keep examples accurate',
    ],
    requirements: [
      '3+ years writing developer documentation',
      'Comfortable with Git and Markdown',
      'Portfolio of published technical writing',
    ],
    perks: ['Fully remote', 'Flexible contract', 'Possible extension'],
  },
]

const blurbs = {
  'Northwind Labs': 'Analytics tooling for small businesses. A remote-first team of 40 that ships every day.',
  'Harbor Data': 'Real-time data pipelines for fintech customers. Reliability is the product.',
  Lantern: 'Program management software for nonprofits. Small team, big mission.',
  Brightline: 'Invoicing and payout software for independent service businesses.',
  Fieldwork: 'Scheduling and forecasting software for construction and the trades.',
}

export const companies = Object.keys(blurbs).map((name) => {
  const open = jobs.filter((j) => j.company === name)
  return {
    name,
    slug: name.toLowerCase().replace(/\s+/g, '-'),
    blurb: blurbs[name],
    jobs: open,
    locations: [...new Set(open.map((j) => j.location))],
  }
})

export const getJob = (id) => jobs.find((j) => j.id === id)
