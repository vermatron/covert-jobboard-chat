import { useEffect } from 'react'

// Centered dialog with a dimmed backdrop. Closes on backdrop click and Escape.
export default function Modal({ title, onClose, children }) {
  useEffect(() => {
    const onKey = (e) => { if (e.key === 'Escape') onClose() }
    document.addEventListener('keydown', onKey)
    return () => document.removeEventListener('keydown', onKey)
  }, [onClose])

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 px-4"
      onMouseDown={(e) => { if (e.target === e.currentTarget) onClose() }}
    >
      <div role="dialog" aria-modal="true" aria-label={title} className="bg-white rounded-xl shadow-xl w-full max-w-md p-6">
        <div className="flex items-start justify-between mb-4">
          <h2 className="text-xl font-bold text-alibaba-gray-800">{title}</h2>
          <button type="button" onClick={onClose} aria-label="Close" className="text-alibaba-gray-400 hover:text-alibaba-gray-700 text-2xl leading-none">&times;</button>
        </div>
        {children}
      </div>
    </div>
  )
}

export const inputClass =
  'w-full px-3 py-2 rounded-lg border border-alibaba-gray-300 text-alibaba-gray-800 outline-none focus:border-alibaba-orange'
