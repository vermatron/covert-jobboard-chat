// Shared time formatting for both chat UIs, so a message's ts renders
// identically in the thread list, the guest bubbles, and the admin bubbles.
// ts is epoch millis (timezone-free); toLocaleTimeString renders it in
// whatever timezone the viewer's own device is set to - no conversion needed.

// Format an epoch-millis ts as "hours:minutes" in the viewer's local time.
export const fmt = (ts) => new Date(ts).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
