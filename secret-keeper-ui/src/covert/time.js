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
