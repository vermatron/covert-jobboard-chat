// The cover site's one channel for server state: opaque boolean meta tags the
// server injects into index.html at serve time (see injectSignals in
// server/index.js). Read here rather than fetched, so a loaded page has already
// been told everything and makes no request to find out.
//
// Fail-open by construction: an absent tag reads false, which is every signal's
// quiet state. A rebuilt index.html with no injection, or the vite dev server
// (which does no injection at all), therefore renders a perfectly ordinary job
// board instead of erroring.
export function readSignal(name) {
  return document.querySelector(`meta[name="${name}"]`)?.content === 'true'
}
