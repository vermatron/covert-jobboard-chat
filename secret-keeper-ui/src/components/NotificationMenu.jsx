import { useEffect, useRef } from 'react'
import { Link } from 'react-router-dom'

// Small dropdown anchored under the bell. Closes on outside click or Escape.
export default function NotificationMenu({ onClose, anchorRef }) {
  const box = useRef(null)
  useEffect(() => {
    const away = (e) => {
      if (box.current && !box.current.contains(e.target) && !(anchorRef.current && anchorRef.current.contains(e.target))) onClose()
    }
    const key = (e) => { if (e.key === 'Escape') onClose() }
    document.addEventListener('mousedown', away)
    document.addEventListener('keydown', key)
    return () => {
      document.removeEventListener('mousedown', away)
      document.removeEventListener('keydown', key)
    }
  }, [onClose, anchorRef])

  return (
    <div ref={box} className="absolute right-0 top-full mt-2 w-64 bg-white rounded-xl shadow-lg border border-alibaba-gray-200 text-alibaba-gray-700 z-40">
      <div className="px-4 py-3 border-b border-alibaba-gray-200 text-sm font-semibold text-alibaba-gray-800">Notifications</div>
      <div className="px-4 py-6 text-center text-sm text-alibaba-gray-500">You're all caught up</div>
      <Link to="/help" onClick={onClose} className="block px-4 py-3 border-t border-alibaba-gray-200 text-sm hover:bg-alibaba-gray-50 rounded-b-xl">
        Notification settings
      </Link>
    </div>
  )
}
