// Shared attachment helpers for both chat UIs.
// Upload goes over token-gated HTTP; the server returns a ref we echo back in
// the WS `send`. Rendering handles the "removed" placeholder for archived
// attachments (delete = archive, bytes retained server-side).

// POST a File to /api/upload; returns the attachment ref (or null on failure).
export async function uploadFile(token, file) {
  const res = await fetch('/api/upload', {
    method: 'POST',
    headers: {
      authorization: `Bearer ${token}`,
      'content-type': file.type,
      'x-filename': file.name,
    },
    body: file,
  })
  if (!res.ok) return null
  const data = await res.json()
  return data.meta // { id, kind, mime, name, size, blobId }
}

// Render a message's attachments. `token` authorizes the <img> src; `onDelete`
// (attachId) archives one. Archived attachments show a "removed" placeholder.
export function Attachments({ attachments, token, onDelete }) {
  if (!attachments?.length) return null
  return (
    <div className="mt-1 flex flex-col gap-1">
      {attachments.map((a) =>
        a.archived ? (
          <div key={a.id} className="rounded-lg bg-black/20 px-3 py-2 text-xs italic text-white/40">
            🗑 attachment removed
          </div>
        ) : (
          <div key={a.id} className="group relative">
            <img
              src={`/api/blob/${a.blobId}?token=${token}`}
              alt={a.name}
              className="max-h-60 max-w-full rounded-lg"
            />
            {onDelete && (
              <button
                onClick={() => onDelete(a.id)}
                className="absolute right-1 top-1 rounded-full bg-black/60 px-2 py-0.5 text-xs text-white opacity-0 transition-opacity group-hover:opacity-100"
                aria-label="Remove attachment"
              >
                🗑
              </button>
            )}
          </div>
        ),
      )}
    </div>
  )
}
