import { useEffect, useState } from 'react'
import { onSyncState, describeSync } from '../lib/syncEngine'

/**
 * "Synced · 10:45 AM" / "Offline · last synced 18 minutes ago".
 *
 * Deliberately quiet. A till that synced a minute ago is not a situation
 * anyone needs to read about, so the healthy state is grey, small, and says
 * only the time. It turns amber when the server cannot be reached, because
 * that is the one case where the figures on screen might not be current and
 * the person at the counter should know before they quote a price.
 *
 * It renders nothing at all until the first check has happened, so a cold
 * start does not flash a status nobody asked for.
 */
export default function SyncStatus({ className = '' }) {
  const [state, setState] = useState(null)
  // Re-render on a timer so "18 minutes ago" keeps counting while offline,
  // rather than freezing at whatever it said when the check failed.
  const [, tick] = useState(0)

  useEffect(() => onSyncState(setState), [])
  useEffect(() => {
    const i = setInterval(() => tick((n) => n + 1), 30000)
    return () => clearInterval(i)
  }, [])

  const text = describeSync(state)
  if (!text) return null

  const offline = state?.status === 'offline'

  return (
    <span
      title={offline ? 'The till is showing the last catalogue it confirmed.' : 'Catalogue is current.'}
      className={`inline-flex items-center gap-1.5 text-[11px] leading-none whitespace-nowrap ${
        offline ? 'text-amber-600 font-semibold' : 'text-stone-400'
      } ${className}`}
    >
      <span
        aria-hidden="true"
        className={`inline-block w-1.5 h-1.5 rounded-full flex-shrink-0 ${
          offline ? 'bg-amber-500' : 'bg-emerald-500'
        }`}
      />
      {text}
    </span>
  )
}
