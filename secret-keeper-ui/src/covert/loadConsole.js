// Fetches what is behind the sign-in. In a build that is one file at a fixed
// path which the server answers only for a live token, so it cannot be read by
// someone who merely knows the address. The dev server has no such gate and no
// such file, so there it is an ordinary import.
//
// Kept after the first load: locking and signing in again must not depend on
// the network, and a module cannot be un-loaded anyway.
let loaded = null

export function loadConsole(token) {
  if (!loaded) {
    const mod = import.meta.env.DEV
      ? import('./console.jsx')
      : import(/* @vite-ignore */ `/assets/console.js?t=${encodeURIComponent(token)}`)
    loaded = mod.then((m) => m.default).catch((e) => { loaded = null; throw e })
  }
  return loaded
}
