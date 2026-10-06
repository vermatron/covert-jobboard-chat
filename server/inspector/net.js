// Address rules for the inspector's bind and its callers.
//
// The inspector defaults to loopback. When it is deliberately opened to a LAN
// (INSPECTOR_HOST), the bind stops being the control that keeps every archived
// conversation off the internet, so a second one takes over: the client's
// address itself must be private. That holds even if the port is later
// forwarded on a router or fronted by a tunnel, because neither of those can
// make a public client look like it came from 192.168.x.
//
// Both checks read the socket's own address only. An X-Forwarded-For header
// would be trivial to fake, and trusting one would hand back exactly the
// property this file exists to keep.

// `::ffff:192.168.1.5` (v4-mapped v6) and `fe80::1%eth0` (scoped v6) are the two
// shapes Node hands back that a plain string compare gets wrong.
export function normalizeAddr(addr) {
  if (!addr) return ''
  let a = String(addr).toLowerCase()
  if (a.startsWith('::ffff:')) a = a.slice(7)
  const pct = a.indexOf('%')
  return pct === -1 ? a : a.slice(0, pct)
}

export function isLoopback(addr) {
  const a = normalizeAddr(addr)
  return a === '::1' || a === 'localhost' || /^127\./.test(a)
}

// RFC1918, v4 link-local, v6 unique-local (fc00::/7) and v6 link-local
// (fe80::/10). Deliberately not CGNAT (100.64/10): that range reaches things
// like Tailscale, and "my VPN can see it" is a different decision than "my
// house can see it".
export function isPrivate(addr) {
  const a = normalizeAddr(addr)
  if (!a) return false
  if (isLoopback(a)) return true
  if (/^10\./.test(a)) return true
  if (/^192\.168\./.test(a)) return true
  if (/^172\.(1[6-9]|2[0-9]|3[01])\./.test(a)) return true
  if (/^169\.254\./.test(a)) return true
  if (/^f[cd][0-9a-f]{2}:/.test(a)) return true
  if (/^fe[89ab][0-9a-f]:/.test(a)) return true
  return false
}

// A bind address that is not loopback means other machines can reach the port.
// `0.0.0.0` and `::` are every interface, so they count too.
export function bindIsOpen(host) {
  const h = normalizeAddr(host)
  return !(isLoopback(h) || h === '')
}
