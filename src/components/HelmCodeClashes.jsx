import React, { useState, useEffect, useCallback } from 'react'
import { loadHelmMismatches, helmCodeMeaning, helmCodeSame } from '../lib/db'

const when = (iso) => (iso ? new Date(iso).toLocaleString('en-GB', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }) : '')

/**
 * v2.119.0 — what HELM calls a code, when that is a different product from `name` (null when they agree, when HELM
 * has no such code, or while it is being looked up). For the SKU fields: a warning as the code is typed.
 */
export function useHelmMeaning(code, name) {
  const [found, setFound] = useState(null)
  useEffect(() => {
    const c = String(code || '').trim(), n = String(name || '').trim()
    if (!c || !n || c.toUpperCase().startsWith('NEW-')) { setFound(null); return }
    let live = true
    const t = setTimeout(() => helmCodeMeaning(c, n).then(r => { if (live) setFound(r?.helm_name ? r : null) }).catch(() => { if (live) setFound(null) }), 400)
    return () => { live = false; clearTimeout(t) }
  }, [code, name])
  return found
}

/** The warning under a SKU field */
export function HelmCodeWarning({ code, name }) {
  const found = useHelmMeaning(code, name)
  if (!found) return null
  return (
    <div className="text-xs text-loss mt-1" role="alert">
      <b>HELM uses this code for a different product:</b> “{found.helm_name}”. Orders with it will be held at upload until the code is changed, or an admin confirms in Item codes that they are the same product.
    </div>
  )
}

/**
 * Inventory → Item codes: our Product SKUs that HELM uses for a product with a different name. Orders with one of
 * them are held at upload (the Clear glue sent as Washable, Dec 2026). An admin can say the two are the same product;
 * if they are not, the product's SKU has to change.
 */
export default function HelmCodeClashes({ me, showToast }) {
  const [data, setData] = useState(null)
  const [busy, setBusy] = useState('')
  const admin = me?.role === 'admin'
  const load = useCallback(() => { loadHelmMismatches().then(setData).catch(() => setData(null)) }, [])
  useEffect(() => { load() }, [load])
  const list = Array.isArray(data?.list) ? data.list : []
  if (!list.length) return null
  const same = async (m) => {
    if (!window.confirm(`Are these the same product?\n\nHELM: ${m.helm_name}\nPortal: ${m.portal_name}\n\nOrders with ${m.code} will no longer be held. If either name changes, it will ask again.`)) return
    setBusy(m.code)
    try { await helmCodeSame(m.code, me?.name || me?.email); showToast?.(`${m.code}: marked as the same product`); load() }
    catch (e) { showToast?.(e?.message || 'Couldn\'t save it', 'error') }
    finally { setBusy('') }
  }
  return (
    <div className="panel-alert text-sm" role="alert">
      <div className="font-semibold text-ink">
        {list.length === 1 ? 'HELM uses one of our Product SKUs for a different product' : `HELM uses ${list.length} of our Product SKUs for different products`}
      </div>
      <div className="text-xs text-ink/60 mt-1">
        Orders with {list.length === 1 ? 'this code' : 'these codes'} are held at upload until it is sorted, so the wrong product is not sent.
        If they really are the same product, an admin says so here. If they are not, change the product’s SKU in Inventory so it no longer matches HELM’s.
      </div>
      <div className="mt-3 divide-y divide-rule border-y border-rule">
        {list.map(m => (
          <div key={m.code} className="py-2.5 flex flex-wrap items-start justify-between gap-x-4 gap-y-2">
            <div className="min-w-0">
              <div className="font-mono text-xs text-ink break-all">{m.code}</div>
              <div className="mt-1 grid grid-cols-[4.5rem_1fr] gap-x-2 gap-y-0.5 text-sm">
                <span className="text-ink/50">HELM</span><span className="text-ink break-words">{m.helm_name}</span>
                <span className="text-ink/50">Portal</span><span className="text-ink break-words">{m.portal_name}</span>
              </div>
            </div>
            {admin
              ? <button type="button" className="btn btn-secondary btn-xs shrink-0" disabled={busy === m.code} onClick={() => same(m)}>{busy === m.code ? 'Saving…' : 'Same product'}</button>
              : <span className="text-xs text-ink/50 shrink-0">An admin decides</span>}
          </div>
        ))}
      </div>
      <div className="text-xs text-ink/50 mt-2">
        {data?.from === 'helm' ? `HELM’s product list was read ${when(data.read_at)}. It is read every hour.` : 'HELM could not be read in the last 3 hours, so this is from the last product export.'}
      </div>
    </div>
  )
}
