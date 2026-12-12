/**
 * A listing's log, ready to show (v2.120.0).
 *
 * From migration 157 the database writes a row for every change to a listing — what changed, from what, to what, and
 * who was signed in (source 'auto'). Those rows carry their changes in `detail`, one "Field: old → new" after another,
 * joined by " · ". The portal's own rows (went live, sent for review, approved…) carry a sentence. Before the log
 * existed (22 Sep 2026) a listing only has the stamps kept on it: created, sent for review, approved, went live.
 */
import { timeline } from './readiness.js'

const SAME_MOMENT = 15000
// The portal used to log these itself with no values; the database now logs the same save with them
const SUPERSEDED = new Set(['Edited', 'Renamed', 'Price changed'])

/** "Products: a → b · Name: c → d" → [{ field, from, to }] ; a plain sentence → [{ text }] */
export function changesOf(entry) {
  const detail = String(entry?.detail || '').trim()
  if (!detail) return []
  if (entry.source !== 'auto') return [{ text: detail }]
  return detail.split(' · ').map(part => {
    const m = part.match(/^([^:]{1,40}): ([\s\S]*) → ([\s\S]*)$/)
    return m ? { field: m[1], from: m[2], to: m[3] } : { text: part }
  })
}

/** Every entry for one listing, newest first: [{ at, action, by, changes, auto }] */
export function listingLog(activity = [], p = {}, row = null) {
  const rows = (activity || []).filter(e => e && e.at)
  const autos = rows.filter(e => e.source === 'auto')
  const kept = rows.filter(e => e.source === 'auto' || !SUPERSEDED.has(e.action)
    || !autos.some(a => Math.abs(new Date(a.at) - new Date(e.at)) < SAME_MOMENT))
  const recorded = kept.map(e => ({ at: e.at, action: e.action || 'Changed', by: e.user_name || null, changes: changesOf(e), auto: e.source === 'auto' }))
  // stamps from before the log existed, unless the log has the same event within two minutes
  const stamps = timeline(p || {}, row)
    .filter(t => !recorded.some(r => r.action === t.label && Math.abs(new Date(r.at) - new Date(t.at)) < 120000))
    .map(t => ({ at: t.at, action: t.label, by: t.by || null, changes: t.note ? [{ text: t.note }] : [], auto: false, stamp: true }))
  return [...recorded, ...stamps].sort((a, b) => new Date(b.at) - new Date(a.at))
}

export const logWhen = (at) => new Date(at).toLocaleString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' })
