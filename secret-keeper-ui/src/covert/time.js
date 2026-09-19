// Shared time formatting for both chat UIs, so a message's ts renders
// identically in the thread list, the guest bubbles, and the admin bubbles.
// ts is epoch millis (timezone-free); toLocaleTimeString renders it in
// whatever timezone the viewer's own device is set to - no conversion needed.

// Format an epoch-millis ts as "hours:minutes" in the viewer's local time.
export const fmt = (ts) => new Date(ts).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })

// Round an epoch-millis ts to the nearest 15 minutes. Used for the admin
// last-seen shown to guests: a bare 14:15 reads as UI furniture, an exact
// 14:17:43 reads as telemetry. Pass through fmt() for the actual display.
const QUARTER_HOUR = 15 * 60 * 1000
export const roundToQuarterHour = (ts) => Math.round(ts / QUARTER_HOUR) * QUARTER_HOUR

// Local midnight for a date. Day differences are counted between these rather
// than by dividing a millisecond gap by 86400000, which is off by an hour across
// a DST change and would label yesterday as today twice a year.
const startOfDay = (d) => new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime()

// How a thread is named in the admin's history panel: "Today", "Yesterday", or
// "Sun 14 Sep", with the year only when it is not the current one. A sessionId
// labels a row for the machine; this is the part a person recognises.
export function dayLabel(ts) {
  const d = new Date(ts)
  const now = new Date()
  const days = Math.round((startOfDay(now) - startOfDay(d)) / 86400000)
  if (days === 0) return 'Today'
  if (days === 1) return 'Yesterday'
  const opts = { weekday: 'short', day: 'numeric', month: 'short' }
  if (d.getFullYear() !== now.getFullYear()) opts.year = 'numeric'
  return d.toLocaleDateString([], opts)
}

// "9:12 PM - 10:40 PM" for a thread, collapsed to a single time when it holds one
// message or none. This is what separates two threads that happened on the same
// day, which is the case the CLI's single last-activity stamp cannot resolve.
export const span = (from, to) => {
  if (from == null) return ''
  return to == null || to === from ? fmt(from) : `${fmt(from)} - ${fmt(to)}`
}
