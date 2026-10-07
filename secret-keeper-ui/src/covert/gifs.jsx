import { useEffect, useMemo, useRef, useState } from 'react'

// Gif picker: a sheet above the composer with one tab per set the server sent.
//
// Tabs, not a mode. A mode would REPLACE the general set, so switching the
// curated shelf on would take gifs away; tabs only ever add one. It also means
// the guest's selected tab is their own, so the admin toggling activation
// mid-scroll cannot change what the guest's next tap sends.
//
// Nothing here is called `lock`. useCovert.js already owns that word for the
// inverse thing - burning the token and dropping to the job board - so a second
// lock button in the same view would be actively misleading.
//
// Scoping is entirely the server's: `sets` contains only the shelves this client
// is entitled to, and a shelf it is not entitled to is absent rather than empty.
// One tab per key received means a single-set payload renders with no visible
// seam - no greyed-out tab hinting at something you were not given.

const PAGE = 12 // grid page size; "More" appends another page

// Stable tab order, with any future shelf falling in after the two known ones.
const ORDER = ['general', 'curated']
const orderSets = (sets) => Object.keys(sets || {}).sort((a, b) => {
  const ia = ORDER.indexOf(a), ib = ORDER.indexOf(b)
  return (ia < 0 ? ORDER.length : ia) - (ib < 0 ? ORDER.length : ib) || a.localeCompare(b)
})

// Composer trigger. Dim but always drawn, never hover-revealed: hover does not
// fire on a phone, so a hover-only affordance would be invisible AND untappable
// there - the same reasoning behind the always-visible reaction ⊕.
//
// Sized to the same 44px square as every other control in the composer row, so
// the row's width is the sum of three fixed buttons plus whatever the text field
// takes - which is what keeps it inside a 320px screen.
export function GifButton({ onClick, active }) {
  return (
    <button
      type="button"
      onClick={onClick}
      className={`grid h-11 w-11 shrink-0 place-items-center rounded-full text-[11px] font-bold tracking-wide ${
        active ? 'bg-chat-raised text-chat-text' : 'bg-chat-surface text-chat-muted hover:bg-chat-raised hover:text-chat-text'
      }`}
      aria-label="Choose a gif"
      aria-expanded={!!active}
    >
      GIF
    </button>
  )
}

// `onTab` reports the visible tab back to the caller: the admin files a fresh
// upload under whichever shelf they were looking at.
export function GifPicker({ sets, token, onPick, onClose, onTab }) {
  const tabs = useMemo(() => orderSets(sets), [sets])
  const [tab, setTab] = useState(tabs[0] || 'general')
  const [limit, setLimit] = useState(PAGE)

  // The curated tab can vanish under the guest mid-scroll (the admin switches
  // it off and the server pushes a narrower payload). Fall back rather than
  // rendering an empty pane for a shelf that is no longer there.
  useEffect(() => {
    if (tabs.length && !tabs.includes(tab)) setTab(tabs[0])
  }, [tabs, tab])

  useEffect(() => { setLimit(PAGE); onTab?.(tab) }, [tab]) // eslint-disable-line react-hooks/exhaustive-deps

  const gifs = sets?.[tab] || []
  const shown = gifs.slice(0, limit)

  return (
    <div className="border-t border-chat-line bg-chat-panel">
      <div className="flex items-center gap-1 px-3 pt-2">
        {tabs.map((name) => (
          <button
            key={name}
            type="button"
            onClick={() => setTab(name)}
            className={`rounded-full px-3 py-1 text-xs capitalize ${
              name === tab ? 'bg-chat-raised text-chat-text' : 'text-chat-muted hover:text-chat-text'
            }`}
          >
            {name}
          </button>
        ))}
        <span className="flex-1" />
        <button
          type="button"
          onClick={onClose}
          className="rounded-full px-2 py-1 text-sm text-chat-muted hover:text-chat-text"
          aria-label="Close gif picker"
        >
          ✕
        </button>
      </div>

      {/* Search's slot in the layout, held open but with no control in it. Tags
          are written empty on every catalogue entry and the fold understands a
          retag record, so keyword search can land here without moving either
          the schema or this sheet. */}
      <div className="px-3 pt-2 text-xs text-chat-muted/50">🔍 search coming later</div>

      <div className="max-h-56 overflow-y-auto p-3">
        {gifs.length === 0 ? (
          <p className="py-6 text-center text-xs text-chat-muted">
            Nothing here yet. Gifs you send join the {tab} set.
          </p>
        ) : (
          <>
            <div className="grid grid-cols-3 gap-2 sm:grid-cols-4">
              {shown.map((g) => (
                <LazyGif key={g.gifId} gif={g} token={token} onPick={onPick} />
              ))}
            </div>
            {gifs.length > shown.length && (
              <button
                type="button"
                onClick={() => setLimit((n) => n + PAGE)}
                className="mt-2 w-full rounded-lg bg-chat-surface py-1.5 text-xs text-chat-muted hover:bg-chat-raised hover:text-chat-text"
              >
                More ({gifs.length - shown.length} left)
              </button>
            )}
          </>
        )}
      </div>
    </div>
  )
}

// One tile. Each tile asks for `size=sm`, a small animated copy the server
// derives from the original gif, not the full-size blob: a bubble pulls one
// image, a grid pulls a dozen at once, and full-size gifs at that count were
// what made the picker look broken. The paging above and the observer here
// still matter on top of that: bytes are only requested once a tile is near
// the viewport, and only a page at a time.
function LazyGif({ gif, token, onPick }) {
  const ref = useRef(null)
  const [visible, setVisible] = useState(false)

  useEffect(() => {
    const el = ref.current
    if (!el) return
    if (typeof IntersectionObserver !== 'function') { setVisible(true); return } // load eagerly rather than not at all
    const io = new IntersectionObserver((entries) => {
      if (entries.some((e) => e.isIntersecting)) { setVisible(true); io.disconnect() }
    }, { rootMargin: '200px' })
    io.observe(el)
    return () => io.disconnect()
  }, [])

  return (
    <button
      ref={ref}
      type="button"
      onClick={() => onPick(gif)}
      className="aspect-square overflow-hidden rounded-lg bg-white/5 active:scale-95"
      aria-label={`Send ${gif.name || 'gif'}`}
    >
      {visible && (
        <img
          src={`/api/blob/${gif.blobId}?token=${token}&size=sm`}
          alt=""
          loading="lazy"
          decoding="async"
          className="h-full w-full object-cover"
        />
      )}
    </button>
  )
}
