import React, { useState, useEffect } from 'react'
import { Icon, SearchInput, EmptyState, Modal, StatusBadge, Flag, SegmentedControl } from './UI'
import { findOffshoreOrder, addCare } from '../lib/db'
import { smartFilter, hay } from '../lib/match'
import { exportRowsToCsv, stampedName } from '../lib/csv'
import { day, itemsText, money } from './CareParts'

/**
 * Off Shore refunds (v2.112.0, the owner 27 Nov 2026). An order to a remote postcode that was marked despatched but
 * never actually sent, because of the extra delivery charge: the customer gets their money back in full.
 *   • the order is found from HELM by its number (it may never have had a label), with what the customer paid
 *   • an admin approves it like any refund; on approval the stock the portal took off for it goes back on the shelf it
 *     came from (database trigger refunds_offshore_restock, migration 148)
 *   • it's a refund of reason 'offshore': it shows in Refunds with an "Off Shore" mark, and in its own tab
 */
export const OFFSHORE_NOTE = 'Off shore — never sent because of the extra delivery charge'
const STATUS = { requested: { label: 'Waiting for approval', tone: 'warn' }, approved: { label: 'Approved — to refund', tone: 'info' }, declined: { label: 'Declined', tone: 'quiet' }, paid: { label: 'Refunded', tone: 'live' } }

/** The Off Shore mark on a refund, wherever refunds are listed */
export function OffshoreFlag({ r }) {
  return <Flag tone="amber" icon="pin">Off Shore{r?.district ? ` · ${r.district}` : ''}</Flag>
}

/** What happens (or happened) to the stock — for the form, the list and the drawer */
export function stockLine(r) {
  if (r.restocked_at) return Number(r.restock?.units) > 0 ? `${Number(r.restock.units)} back in stock (${(r.restock.lines || []).map(l => l.location).filter(Boolean).join(', ')})` : 'No stock to put back'
  if (r.status === 'requested') return 'Stock goes back when it’s approved'
  return null
}

export function OffshoreRefund({ me, showToast, initialRef = '', onClose, onSaved }) {
  const [q, setQ] = useState(initialRef)
  const [found, setFound] = useState([])
  const [busy, setBusy] = useState(false)
  const [order, setOrder] = useState(null)
  const [amount, setAmount] = useState('')
  const [note, setNote] = useState('')
  const [saving, setSaving] = useState(false)
  useEffect(() => {
    if (order) return
    const k = q.replace(/[^A-Za-z0-9]/g, '')
    if (k.length < 5) { setFound([]); return }
    setBusy(true)
    const t = setTimeout(() => findOffshoreOrder(q).then(r => {
      const list = Array.isArray(r) ? r : []
      setFound(list)
      // arriving with an order number (the Off Shore page): pick it straight away when it is the only match
      if (initialRef && list.length === 1 && q === initialRef) pick(list[0])
    }).catch(() => setFound([])).finally(() => setBusy(false)), 300)
    return () => clearTimeout(t)
  }, [q, order]) // eslint-disable-line react-hooks/exhaustive-deps
  const pick = (o) => { setOrder(o); setAmount(o.order_total != null ? Number(o.order_total).toFixed(2) : '') }
  const already = (order?.refunds || []).filter(r => r.status !== 'declined')
  const ok = order && Number(amount) > 0 && !already.length

  const save = async () => {
    setSaving(true)
    try {
      const items = (order.items || []).map(i => ({ code: i.code, name: i.name, qty: i.qty, product_id: i.product_id || null }))
      const row = await addCare('refunds', {
        order_ref: order.order_ref, tracking: order.tracking || null, carrier: order.carrier || null, channel: order.channel || null, parcel_id: order.parcel_id || null,
        items, ordered: items, reason: 'offshore', kind: 'full', amount: Number(amount), order_total: order.order_total ?? null,
        recommendation: 'give', recommendation_note: note.trim() ? `${OFFSHORE_NOTE}. ${note.trim()}` : OFFSHORE_NOTE,
        requested_by: me?.name || null, status: 'requested', district: order.district || null,
      }, me?.name)
      showToast?.(`${row.ref} — Off Shore refund requested, waiting for an admin`)
      onSaved(row)
    } catch (e) { showToast?.(`Couldn't save — ${e?.message || 'try again'}`, 'error'); setSaving(false) }
  }

  return (
    <Modal title="Off Shore refund" description="For an order to a remote postcode that was never sent because of the extra delivery charge. The customer gets back everything they paid." onClose={onClose} maxWidth="max-w-lg">
      <div className="space-y-3">
        {!order ? (
          <div className="space-y-2">
            <SearchInput value={q} onChange={e => setQ(e.target.value)} placeholder="Order number" className="w-full" autoFocus />
            {busy && <div className="text-xs text-ink/45">Looking…</div>}
            {!busy && q.replace(/[^A-Za-z0-9]/g, '').length >= 5 && !found.length && <div className="text-xs text-ink/55">No HELM order found for that number.</div>}
            {found.length > 0 && (
              <div className="border border-rule rounded-[6px] divide-y divide-rule/70 max-h-60 overflow-y-auto bg-white">
                {found.map(o => (
                  <button key={o.helm_id} type="button" className="w-full text-left px-3 py-2 hover:bg-paper" onClick={() => pick(o)}>
                    <div className="text-sm font-medium text-ink">{o.order_ref}{o.channel ? ` · ${o.channel}` : ''}{o.district ? ` · ${o.district}` : ''}</div>
                    <div className="text-xs text-ink/55 truncate">{itemsText(o.items)}</div>
                    <div className="text-[11px] text-ink/40">ordered {day(o.order_date)}{o.order_total != null ? ` · paid ${money(o.order_total)}` : ''}{o.despatched ? ' · marked despatched' : ''}</div>
                  </button>
                ))}
              </div>
            )}
          </div>
        ) : (
          <>
            <div className="surface-sky p-3 text-sm flex items-start justify-between gap-2" data-offshore-order>
              <div className="min-w-0">
                <div className="flex items-center gap-2 flex-wrap"><b>{order.order_ref}</b>{order.channel && <span className="text-ink/60">· {order.channel}</span>}
                  {order.district && <Flag tone="amber" icon="pin">{order.district}</Flag>}
                  {order.despatched ? <Flag tone="grey">Marked despatched</Flag> : <Flag tone="blue">Still open in HELM</Flag>}</div>
                <div className="text-xs text-ink/60 mt-0.5">ordered {day(order.order_date)}{order.carrier ? ` · ${String(order.carrier).split(' ')[0]}` : ''}{order.tracking ? ` · ${order.tracking}` : ''}</div>
                <div className="text-sm text-ink mt-1">{itemsText(order.items) || 'Products not known'}</div>
              </div>
              {!initialRef && <button type="button" className="btn btn-ghost btn-xs" onClick={() => { setOrder(null); setFound([]) }}>Change</button>}
            </div>
            {already.length > 0 && (
              <div className="panel-alert text-sm px-3 py-2.5">This order already has a refund: {already.map(r => `${r.ref} (${STATUS[r.status]?.label || r.status})`).join(', ')}. Open that one instead.</div>
            )}
            <div><label className="label" htmlFor="os-a">Refund £ (full)</label>
              <input id="os-a" type="number" step="0.01" className="input w-40 text-base sm:text-sm" value={amount} onChange={e => setAmount(e.target.value)} />
              <div className="text-[11px] text-ink/45 mt-1">{order.order_total != null ? `What the customer paid, from HELM: ${money(order.order_total)}` : 'HELM has no total for this order — check what the customer paid on the marketplace'}</div></div>
            <div className="text-xs text-ink/60" data-offshore-stock>
              <Icon name="box" size={13} className="inline -mt-0.5 mr-1" />
              {Number(order.stock_taken) > 0 ? `When it’s approved, the ${Number(order.stock_taken)} unit${Number(order.stock_taken) === 1 ? '' : 's'} Dispatch took off go back on the shelf.` : 'Dispatch never took stock off for this order, so there’s nothing to put back.'}
            </div>
            <div><label className="label" htmlFor="os-n">Note (optional)</label>
              <input id="os-n" className="input text-base sm:text-sm" value={note} onChange={e => setNote(e.target.value)} placeholder="e.g. DHL Zone D, £23 extra" /></div>
            <button className="btn btn-primary w-full justify-center" disabled={saving || !ok} onClick={save}>{saving ? 'Saving…' : 'Request the refund'}</button>
            <div className="text-[11px] text-ink/45 text-center">An admin approves it once it has been refunded on {order.channel || 'the marketplace'}.</div>
          </>
        )}
      </div>
    </Modal>
  )
}

/** The Off Shore tab: every Off Shore refund */
export function OffshoreList({ list, onOpen, onAdd }) {
  const mine = list.filter(r => r.reason === 'offshore')
  const n = (s) => mine.filter(r => r.status === s).length
  const [view, setView] = useState(n('requested') ? 'requested' : n('approved') ? 'approved' : 'all')
  const [q, setQ] = useState('')
  const shown = smartFilter(mine.filter(r => view === 'all' || r.status === view), q, r => hay(r.ref, r.order_ref, r.district, itemsText(r.items), r.requested_by), { keepOrder: true })
  const total = shown.reduce((t, r) => t + (Number(r.status === 'paid' ? r.paid_amount : r.amount) || 0), 0)
  const exportCsv = () => exportRowsToCsv(stampedName('offshore-refunds'), shown, [
    { header: 'Refund', value: r => r.ref }, { header: 'Requested', value: r => r.requested_at?.slice(0, 10) }, { header: 'By', value: r => r.requested_by },
    { header: 'Status', value: r => STATUS[r.status]?.label }, { header: 'Order', value: r => r.order_ref }, { header: 'Postcode area', value: r => r.district },
    { header: 'Products', value: r => itemsText(r.items) }, { header: 'Amount £', value: r => r.amount ?? '' }, { header: 'Refunded £', value: r => r.paid_amount ?? '' },
    { header: 'Refunded on', value: r => r.paid_at?.slice(0, 10) || '' }, { header: 'Stock', value: r => stockLine(r) || '' },
  ])
  return (
    <>
      <div className="filter-bar">
        <SegmentedControl value={view} onChange={setView} label="Show" items={[
          { id: 'requested', label: `Waiting for approval ${n('requested')}` }, ...(n('approved') ? [{ id: 'approved', label: `To refund ${n('approved')}` }] : []),
          { id: 'paid', label: 'Refunded' }, { id: 'declined', label: 'Declined' }, { id: 'all', label: 'All' }]} />
        <button className="btn btn-secondary btn-sm" onClick={exportCsv} disabled={!shown.length}><Icon name="download" size={14} /> Export</button>
        <SearchInput value={q} onChange={e => setQ(e.target.value)} placeholder="Refund, order, postcode area…" className="w-full sm:w-64 sm:ml-auto" />
      </div>
      {shown.length > 0 && <div className="text-xs text-ink/55 mb-2">{shown.length} refund{shown.length === 1 ? '' : 's'} · {money(total)}</div>}
      {!shown.length ? <div className="surface"><EmptyState icon="pin" title="No Off Shore refunds here" sub="For an order to a remote postcode that was never sent because of the extra charge."
        action={<button className="btn btn-primary btn-sm" onClick={onAdd}><Icon name="plus" size={14} /> Off Shore refund</button>} /></div> : (
        <div className="card p-0 overflow-hidden">{shown.map(r => (
          <button key={r.id} className="w-full text-left px-4 py-3 border-b border-rule last:border-0 hover:bg-paper/70" onClick={() => onOpen(r.id)} data-offshore-row>
            <div className="flex items-start justify-between gap-3">
              <div className="min-w-0">
                <div className="flex items-center gap-2 flex-wrap"><span className="font-semibold text-sm">{r.ref}</span><OffshoreFlag r={r} /></div>
                <div className="text-sm text-ink mt-0.5 truncate">{itemsText(r.items) || r.order_ref}</div>
                <div className="text-xs text-ink/50">{[r.order_ref, r.channel, r.requested_by && `asked by ${r.requested_by}`, day(r.requested_at)].filter(Boolean).join(' · ')}</div>
                {stockLine(r) && <div className="text-xs text-ink/60 mt-0.5">{stockLine(r)}</div>}
              </div>
              <div className="flex flex-col items-end gap-1 shrink-0">
                <StatusBadge tone={STATUS[r.status]?.tone}>{STATUS[r.status]?.label}</StatusBadge>
                <span className="text-sm font-semibold tabular-nums">{money(r.status === 'paid' ? r.paid_amount : r.amount)}</span>
              </div>
            </div>
          </button>
        ))}</div>
      )}
    </>
  )
}
