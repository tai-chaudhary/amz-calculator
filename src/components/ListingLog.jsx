// The log of one listing (v2.120.0): every change, who made it and when, with what it was and what it became.
// Opened from "View log" on Live Products, in the Calculator and in a saved listing's drawer.
import React, { useEffect, useState } from 'react'
import { Modal, Icon } from './UI'
import { listingLog, logWhen } from '../lib/listingLog'

export default function ListingLog({ row, onLoadActivity, onClose }) {
  const [activity, setActivity] = useState(null)
  useEffect(() => {
    let on = true
    setActivity(null)
    Promise.resolve(onLoadActivity?.({ entityId: row.id, limit: 300 })).then(r => on && setActivity(r || [])).catch(() => on && setActivity([]))
    return () => { on = false }
  }, [row.id])
  const p = row.data || {}
  const entries = activity ? listingLog(activity, p, row) : []
  const codes = [p.listingSku, p.asin && `ASIN ${p.asin}`, p.itemId && `Item ${p.itemId}`].filter(Boolean).join(' · ')
  return (
    <Modal title={`Log: ${row.name}`} description={codes || undefined} onClose={onClose} maxWidth="max-w-2xl">
      {!activity ? <div className="text-sm text-ink/50 py-6 text-center">Loading the log…</div>
        : entries.length === 0 ? <div className="text-sm text-ink/50 py-6 text-center">Nothing has been recorded for this listing yet.</div>
        : (
          <ol className="relative border-l border-rule ml-1.5 space-y-4" data-listing-log>
            {entries.map((e, i) => (
              <li key={i} className="pl-4 relative">
                <span className="absolute -left-[5px] top-1.5 w-2.5 h-2.5 rounded-full bg-royal-400" />
                <div className="flex items-baseline justify-between gap-3 flex-wrap">
                  <div className="text-sm font-semibold text-ink">{e.action}{e.by ? <span className="font-normal text-ink/60"> by {e.by}</span> : ''}</div>
                  <div className="text-xs text-ink/50 tabular-nums">{logWhen(e.at)}</div>
                </div>
                {e.changes.length > 0 && (
                  <ul className="mt-1.5 space-y-1.5">
                    {e.changes.map((c, j) => c.field ? (
                      <li key={j} className="text-sm leading-snug">
                        <span className="text-ink/55">{c.field}: </span>
                        <span className="text-ink/60 line-through decoration-ink/25 break-words">{c.from}</span>
                        <Icon name="arrowRight" size={12} className="inline mx-1.5 text-ink/35 align-[-1px]" />
                        <span className="text-ink font-medium break-words">{c.to}</span>
                      </li>
                    ) : <li key={j} className="text-sm text-ink/65 leading-snug break-words">{c.text}</li>)}
                  </ul>
                )}
              </li>
            ))}
          </ol>
        )}
      <p className="text-xs text-ink/45 mt-5 pt-3 border-t border-rule">
        Every change to a listing is recorded automatically from 8 Dec 2026, with what it was and what it became. Earlier entries show what the portal recorded at the time.
      </p>
    </Modal>
  )
}
