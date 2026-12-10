// Ways to stop the chat's two clocks (useCovert.js), for the few things the
// chat itself keeps someone busy with.
//
// AWAY. Fifteen seconds away closes the chat. That is right for "switched to
// another app" and wrong for "recording a video note" or "taking a photo with
// the camera the attach button opened": those are the chat being used, and
// they take as long as they take. While something holds this, time away is
// not counted. The fifteen seconds start when the last hold is let go, if the
// page is still away by then.
//
// IDLE. Two minutes without a touch closes the chat. A recording runs longer
// than that with nobody touching anything, and so does listening to one. While
// a recording is being made, uploaded or played, the idle clock does not run;
// it starts again from zero when the last hold is let go.
//
// Each is a count, not a switch, so two holders cannot release each other, and
// each holder gets its own release that only works once. Every holder is
// something with an end of its own - a recording has a maximum length, a note
// stops playing when it is over - so neither is a way to stay signed in.
function clock() {
  let holds = 0
  const listeners = new Set()
  return {
    hold() {
      holds += 1
      let released = false
      return () => {
        if (released) return
        released = true
        holds -= 1
        if (holds === 0) listeners.forEach((fn) => fn())
      }
    },
    held: () => holds > 0,
    // Calls `fn` each time the last hold is released. Returns the unsubscribe.
    onFree(fn) {
      listeners.add(fn)
      return () => listeners.delete(fn)
    },
  }
}

const away = clock()
const idle = clock()

export const holdAway = away.hold
export const awayHeld = away.held
export const onAwayFree = away.onFree
export const holdIdle = idle.hold
export const idleHeld = idle.held
export const onIdleFree = idle.onFree
