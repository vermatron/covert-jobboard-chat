// Build the inspector's whole view of the data directory in one pass.
//
// The app's own model is session-first: a nickname has exactly one live thread,
// and "New session" or an archive ends it and starts another. That is the right
// model for chatting and the wrong one for looking back, because the history of
// one person is scattered across every session they ever had - some archived,
// some superseded by createSession, none of them visible together anywhere.
//
// So the inspector's unit is a PERSON, keyed by the same lowercased `guest`
// field the store keys sessions by, and their messages from every session are
// merged into one timeline ordered by `ts`. Sessions do not disappear in the
// merge: every message carries its sessionId, so the UI draws a boundary
// wherever the thread changed. Nothing is filtered - archived sessions and
// archived attachments are the point of this tool, not noise to hide.
//
// The image index is built by inverting the same scan: every attachment ref in
// every message becomes a usage row against its blobId. That is the only way to
// answer "where did this picture come from", and it's also what surfaces
// orphans - bytes on disk that no message and no catalogue entry reference.

// One scan of the data directory. Cheap enough to redo whenever the directory
// changes (see the fingerprint cache in index.js); the transcripts are small.
export async function buildSnapshot({ store, blobs, catalogue }) {
  const sessions = store.allSessions()

  // sessionId -> folded messages. Read once; both the people grouping and the
  // image index consume it.
  const bySession = new Map()
  for (const s of sessions) bySession.set(s.sessionId, await store.getSession(s.sessionId))

  const people = groupByGuest(sessions, bySession)
  const images = await indexImages({ blobs, catalogue, sessions, bySession })
  const gifs = await catalogue.all()

  return {
    builtAt: Date.now(),
    adminLastLoginAt: store.getAdminLastLoginAt(),
    people,
    images,
    gifs,
    totals: {
      people: people.length,
      sessions: sessions.length,
      archivedSessions: sessions.filter((s) => s.archived).length,
      messages: people.reduce((n, p) => n + p.messageCount, 0),
      images: images.length,
      orphanImages: images.filter((i) => !i.usages.length && !i.catalogue).length,
      bytes: images.reduce((n, i) => n + i.size, 0),
    },
  }
}

// Sessions grouped by guest, each with the merged timeline. `guest` is already
// lowercased by the auth path, so "Sam" and "sam" are one person here exactly
// as they are one person to the live server - the inspector inherits that
// identity rule rather than inventing a looser one.
function groupByGuest(sessions, bySession) {
  const byGuest = new Map()
  for (const s of sessions) {
    if (!byGuest.has(s.guest)) byGuest.set(s.guest, [])
    byGuest.get(s.guest).push(s)
  }

  const people = []
  for (const [guest, own] of byGuest) {
    own.sort((a, b) => a.createdAt - b.createdAt)

    const timeline = []
    for (const s of own) {
      for (const m of bySession.get(s.sessionId) || []) {
        timeline.push({ ...m, sessionArchived: !!s.archived })
      }
    }
    // Merge on timestamp. Sessions of one person normally don't overlap -
    // createSession archives the previous one - but an admin-started thread can
    // interleave with a resumed one, and when it does the honest rendering is
    // interleaved, with a boundary marker at each switch.
    timeline.sort((a, b) => a.ts - b.ts || a.sessionId.localeCompare(b.sessionId))

    const attachmentCount = timeline.reduce((n, m) => n + (m.attachments?.length || 0), 0)
    people.push({
      guest,
      // Casing can differ between sessions (the store keeps the typed form).
      // Show the most recent one; `guest` stays the identity.
      nickname: own[own.length - 1].nickname || guest,
      sessions: own.map((s) => ({
        sessionId: s.sessionId,
        nickname: s.nickname,
        createdAt: s.createdAt,
        lastActivityAt: s.lastActivityAt,
        archived: !!s.archived,
        curatedActive: !!s.curatedActive,
        messageCount: (bySession.get(s.sessionId) || []).length,
      })),
      sessionCount: own.length,
      archivedCount: own.filter((s) => s.archived).length,
      messageCount: timeline.length,
      attachmentCount,
      firstAt: timeline.length ? timeline[0].ts : own[0].createdAt,
      lastAt: Math.max(...own.map((s) => s.lastActivityAt)),
      timeline,
    })
  }
  return people.sort((a, b) => b.lastAt - a.lastAt)
}

// Every blob on disk, with every place it is used. Driven from the blob bag
// rather than from the messages, so bytes nothing points at still show up -
// that asymmetry is deliberate: content addressing means one blob can back many
// sends in many threads, and a send being archived says nothing about whether
// the bytes are still referenced elsewhere.
async function indexImages({ blobs, catalogue, sessions, bySession }) {
  const usages = new Map() // blobId -> usage[]
  const metaOf = new Map(sessions.map((s) => [s.sessionId, s]))

  for (const [sessionId, messages] of bySession) {
    const s = metaOf.get(sessionId)
    for (const m of messages) {
      for (const a of m.attachments || []) {
        if (!a?.blobId) continue
        if (!usages.has(a.blobId)) usages.set(a.blobId, [])
        usages.get(a.blobId).push({
          attachId: a.id,
          name: a.name,
          // Folded from the append-only tombstones by getSession. Shown, not
          // hidden: "who deleted what" is a question this tool exists to answer.
          archived: !!a.archived,
          sessionId,
          guest: s?.guest ?? null,
          nickname: s?.nickname ?? null,
          sessionArchived: !!s?.archived,
          messageId: m.id,
          from: m.from,
          text: m.text || '',
          ts: m.ts,
        })
      }
    }
  }

  // Retired entries included: a gif can be hidden from the picker and still be
  // the answer to "what is this file".
  const catalogued = new Map((await catalogue.all()).map((e) => [e.blobId, e]))

  const rows = []
  for (const b of await blobs.list()) {
    const used = (usages.get(b.blobId) || []).sort((x, y) => y.ts - x.ts)
    const entry = catalogued.get(b.blobId) || null
    rows.push({
      blobId: b.blobId,
      mime: b.mime,
      ext: b.ext,
      size: b.size,
      usages: used,
      sendCount: used.length,
      // Distinct people who have this in a thread - the shape you want when
      // scanning for a gif that spread versus a one-off photo.
      guests: [...new Set(used.map((u) => u.guest).filter(Boolean))],
      // True only when every send of these bytes has been archived. A blob is
      // not "removed" just because one thread deleted it.
      allArchived: used.length > 0 && used.every((u) => u.archived),
      catalogue: entry && {
        gifId: entry.gifId, set: entry.set, retired: !!entry.retired,
        by: entry.by, ts: entry.ts, tags: entry.tags || [],
      },
      firstAt: used.length ? used[used.length - 1].ts : null,
      lastAt: used.length ? used[0].ts : null,
    })
  }

  // Newest use first; bytes nothing references sink to the bottom, where they
  // read as the leftovers they are.
  return rows.sort((a, b) => (b.lastAt ?? -1) - (a.lastAt ?? -1))
}
