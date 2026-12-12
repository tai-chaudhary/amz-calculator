import React, { useMemo, useState } from 'react'
import { smartFilter, matches, hay } from '../lib/match'
import { calcProduct, fmt, fmtSigned, pct } from '../lib/calc'
import { readiness } from '../lib/readiness'
import { listingLog } from '../lib/listingLog'
import { ListingConnections, AmazonLink, ProductLink, PoLink, useLinks } from './Links'
import {
  EmptyState, ResultRow, ProductImage, PageHeader, Icon, Drawer,
  SearchInput, StatusBadge, IconButton, Input, ChannelChip, channelChipName,
} from './UI'
import { exportRowsToCsv, stampedName } from '../lib/csv'
import { SERVICE_LABELS } from '../lib/defaults'
import { channelOf, channelLabel, otherCodesOf } from '../lib/listing'
import { feeName } from '../lib/channelFees'
import { useLaunch, stageInfo, isLate, daysSince } from '../lib/launch'
import { LISTING_CHANNEL_IDS } from '../lib/channels'

const SORT_OPTIONS = [
  { value: 'latest', label: 'Latest saved' },
  { value: 'oldest', label: 'Oldest saved' },
  { value: 'margin_desc', label: 'Highest margin' },
  { value: 'margin_asc', label: 'Lowest margin' },
  { value: 'profit_desc', label: 'Highest profit' },
  { value: 'profit_asc', label: 'Lowest profit' },
  { value: 'price_desc', label: 'Highest price' },
  { value: 'price_asc', label: 'Lowest price' },
  { value: 'name_asc', label: 'Name A–Z' },
]

export default function SavedPage({
  savedProducts, stockItems = [], settings, focusId, liveProducts = [],
  onDelete, onLoad, onRename, onPushLive, onSendReview, onLoadActivity, onOrderStock,
}) {
  const [detailProduct, setDetailProduct] = useState(null)
  // Where each approved listing is in its launch (ordered, arriving, ready…)
  const { byId: launchById, reload: reloadLaunch } = useLaunch(savedProducts.length)
  const [sort, setSort] = useState('latest')
  const [search, setSearch] = useState('')
  const [view, setView] = useState('all')
  const [chan, setChan] = useState('')   // '' = every channel

  // Saved Listings is deliberately the pre-live workspace. Records remain in the
  // database for history, but once a listing has gone live it moves out of this view.
  const everLiveIds = useMemo(
    () => new Set(liveProducts.filter(lp => lp.status !== 'removed').map(lp => lp.saved_product_id)),
    [liveProducts]
  )
  const preLive = useMemo(() => savedProducts.filter(row => !everLiveIds.has(row.id)), [savedProducts, everLiveIds])

  // how many pre-live listings each channel has, in the order the channels are always shown
  const channelCounts = useMemo(() => {
    const m = new Map()
    for (const row of preLive) m.set(channelOf(row.data), (m.get(channelOf(row.data)) || 0) + 1)
    const order = LISTING_CHANNEL_IDS
    return [...m.entries()].sort((a, b) => (order.indexOf(a[0]) + 1 || 99) - (order.indexOf(b[0]) + 1 || 99))
  }, [preLive])
  const rows = useMemo(() => {
    const q = search.trim().toLowerCase()
    let filtered = preLive.filter(row => {
      const status = row.data?.reviewStatus || 'none'
      if (view === 'draft' && status !== 'none') return false
      if (view === 'review' && status !== 'review') return false
      if (view === 'approved' && status !== 'approved') return false
      if (chan && channelOf(row.data) !== chan) return false
      return true
    })
    filtered = smartFilter(filtered, q, row => hay(row.name, row.data?.listingSku, otherCodesOf(row.data).join(' '), row.data?.brand, row.data?.asin, row.data?.itemId, row.data?.supplierSku, row.data?.supplierName))

    return [...filtered].sort((a, b) => {
      const ra = calcProduct(a.data, settings.carriers, settings.packaging, stockItems)
      const rb = calcProduct(b.data, settings.carriers, settings.packaging, stockItems)
      switch (sort) {
        case 'latest': return new Date(b.created_at) - new Date(a.created_at)
        case 'oldest': return new Date(a.created_at) - new Date(b.created_at)
        case 'margin_desc': return rb.margin - ra.margin
        case 'margin_asc': return ra.margin - rb.margin
        case 'profit_desc': return rb.netProfit - ra.netProfit
        case 'profit_asc': return ra.netProfit - rb.netProfit
        case 'price_desc': return (parseFloat(b.data.sellPrice) || 0) - (parseFloat(a.data.sellPrice) || 0)
        case 'price_asc': return (parseFloat(a.data.sellPrice) || 0) - (parseFloat(b.data.sellPrice) || 0)
        case 'name_asc': return a.name.localeCompare(b.name)
        default: return 0
      }
    })
  }, [preLive, search, view, chan, sort, settings, stockItems])

  const reviewCount = preLive.filter(row => (row.data?.reviewStatus || 'none') === 'review').length
  const approvedCount = preLive.filter(row => row.data?.reviewStatus === 'approved').length
  const draftCount = preLive.length - reviewCount - approvedCount

  React.useEffect(() => {
    if (!focusId) return
    const match = preLive.find(row => row.id === focusId)
    if (match) setDetailProduct(match)
  }, [focusId, preLive])

  const exportCurrent = () => exportRowsToCsv(stampedName('saved-listings'), rows, [
    { header: 'Listing', value: row => row.name },
    { header: 'Brand', value: row => row.data?.brand || '' },
    { header: 'Channel', value: row => channelOf(row.data) },
    { header: 'Listing SKU', value: row => row.data?.listingSku || '' },
    { header: 'ASIN', value: row => row.data?.asin || '' },
    { header: 'Fulfilment', value: row => channelOf(row.data) === 'Amazon' ? (row.data?.fulfilment || 'FBM') : '' },
    { header: 'Supplier', value: row => row.data?.supplierName || '' },
    { header: 'Supplier SKU', value: row => row.data?.supplierSku || '' },
    { header: 'Sell Price', value: row => calcProduct(row.data, settings.carriers, settings.packaging, stockItems).sellPrice.toFixed(2) },
    { header: 'Cost Price', value: row => calcProduct(row.data, settings.carriers, settings.packaging, stockItems).costPrice.toFixed(2) },
    { header: 'Net Profit', value: row => calcProduct(row.data, settings.carriers, settings.packaging, stockItems).netProfit.toFixed(2) },
    { header: 'Margin %', value: row => calcProduct(row.data, settings.carriers, settings.packaging, stockItems).margin.toFixed(1) },
    { header: 'Status', value: row => ({ review: 'In review', approved: 'Approved' })[row.data?.reviewStatus] || 'Draft' },
    { header: 'Saved', value: row => new Date(row.created_at).toLocaleDateString('en-GB') },
  ])

  return (
    <div className="page-shell">
      <PageHeader
        eyebrow="Listings / pre-live"
        title="Saved Listings"
        description="Calculated listings that have not gone live yet. Use this as the working area between modelling, review and launch."
        meta={<><span>{preLive.length} pre-live</span><span>{draftCount} draft</span><span>{reviewCount} in review</span></>}
        actions={(
          <button className="btn btn-secondary" disabled={!rows.length} onClick={exportCurrent}>
            <Icon name="download" size={15} /> Export CSV
          </button>
        )}
      >
        <div className="mt-6 tab-row">
          <button className={`tab ${view === 'all' ? 'tab-active' : ''}`} onClick={() => setView('all')}>All <span className="text-ink/35 ml-1">{preLive.length}</span></button>
          <button className={`tab ${view === 'draft' ? 'tab-active' : ''}`} onClick={() => setView('draft')}>Draft <span className="text-ink/35 ml-1">{draftCount}</span></button>
          <button className={`tab ${view === 'review' ? 'tab-active' : ''}`} onClick={() => setView('review')}>In review <span className="text-ink/35 ml-1">{reviewCount}</span></button>
          <button className={`tab ${view === 'approved' ? 'tab-active' : ''}`} onClick={() => setView('approved')}>Approved <span className="text-ink/35 ml-1">{approvedCount}</span></button>
        </div>
        {channelCounts.length > 1 && (
          <div className="mt-3 flex items-center gap-2 flex-wrap" role="group" aria-label="Sales channel" data-channel-filter>
            <span className="text-xs text-ink/50 mr-1">Channel</span>
            <button className={`inline-flex items-center gap-1.5 rounded-[5px] border px-2 py-1 text-xs font-semibold ${chan === '' ? 'border-ink bg-ink text-white' : 'border-rule bg-white text-ink/70 hover:border-ink/40'}`}
              aria-pressed={chan === ''} onClick={() => setChan('')}>All <span className={chan === '' ? 'text-white/70' : 'text-ink/40'}>{preLive.length}</span></button>
            {channelCounts.map(([c, n]) => (
              <button key={c} aria-pressed={chan === c} onClick={() => setChan(chan === c ? '' : c)} data-channel-pick={c}
                className={`inline-flex items-center gap-1.5 rounded-[5px] border px-1.5 py-1 text-xs font-semibold ${chan === c ? 'border-ink ring-1 ring-ink bg-white' : 'border-rule bg-white hover:border-ink/40'}`}>
                <ChannelChip channel={c} /> <span className="text-ink/50">{n}</span>
              </button>
            ))}
          </div>
        )}
      </PageHeader>

      {preLive.length === 0 ? (
        <div className="surface">
          <EmptyState icon="bookmark" title="No saved listings" sub="New calculations will stay here until they are sent to review or pushed live." />
        </div>
      ) : (
        <>
          <div className="filter-bar mb-4">
            <SearchInput className="w-full sm:w-[340px]" value={search} onChange={e => setSearch(e.target.value)} placeholder="Search listing, ASIN, brand or supplier…" />
            <div className="sm:ml-auto flex items-center gap-2">
              <span className="text-xs font-semibold text-ink/45">Sort</span>
              <select className="input text-xs min-w-[155px]" value={sort} onChange={e => setSort(e.target.value)}>
                {SORT_OPTIONS.map(o => <option key={o.value} value={o.value}>{o.label}</option>)}
              </select>
            </div>
          </div>

          <ListingTable rows={rows} settings={settings} stockItems={stockItems} launchById={launchById}
            onOpen={row => setDetailProduct(row)} onLoad={onLoad}
            rowAction={(row, launch) => <LaunchAction row={row} launch={launch} stockItems={stockItems} onPushLive={onPushLive} onOrderStock={onOrderStock} onDone={reloadLaunch} />}
            empty={<EmptyState icon="search" title="No listings match" sub="Change your search or switch to another saved-listing view." />} />
        </>
      )}

      {detailProduct && (savedProducts.find(r => r.id === detailProduct.id) || detailProduct) && (
        <ListingDrawer
          onOrderStock={onOrderStock}
          onLoadActivity={onLoadActivity}
          row={savedProducts.find(r => r.id === detailProduct.id) || detailProduct}
          launch={launchById.get(detailProduct.id)}
          onLaunchChanged={reloadLaunch}
          isLive={liveProducts.some(lp => lp.saved_product_id === detailProduct.id && lp.status !== 'removed')}
          settings={settings}
          stockItems={stockItems}
          onClose={() => setDetailProduct(null)}
          onLoad={() => onLoad(savedProducts.find(r => r.id === detailProduct.id) || detailProduct)}
          onRename={onRename}
          onDelete={onDelete}
          onPushLive={onPushLive}
          onSendReview={onSendReview}
        />
      )}
    </div>
  )
}

/** The approval status, and for an approved listing that isn't live, where it is in its launch */
export function ListingStatus({ p, launch }) {
  const review = (p.reviewStatus || 'none') === 'review'
  const st = p.reviewStatus === 'approved' && launch ? stageInfo(launch.stage) : null
  return (
    <div className="flex flex-wrap items-center gap-1.5 [&>span]:whitespace-nowrap">
      <StatusBadge tone={p.reviewStatus === 'approved' ? 'success' : review ? 'brand' : 'quiet'} dot>{p.reviewStatus === 'approved' ? 'Approved' : review ? 'In review' : 'Draft'}</StatusBadge>
      {st && <StatusBadge tone={st.tone}>{st.label}</StatusBadge>}
    </div>
  )
}

/** The next step for an approved listing, from its launch stage: Go live when the stock is in, Order when nothing is */
export function LaunchAction({ row, launch, stockItems = [], onPushLive, onOrderStock, onDone }) {
  const [busy, setBusy] = useState(false)
  const { openPo } = useLinks()
  if (!launch) return null
  // Already on a draft order: finish that one rather than starting another
  const draft = launch.stage === 'needs_order' && (launch.products || []).flatMap(x => x.enough || x.ordered ? [] : x.pos || []).find(o => o.status === 'draft')
  if (draft && openPo) return (
    <button className="btn btn-secondary btn-xs whitespace-nowrap" title={`${draft.po_number} is a draft that hasn't been sent to the supplier`} onClick={e => { e.stopPropagation(); openPo(draft.po_id) }}>
      <Icon name="receipt" size={13} /> Open draft order
    </button>
  )
  if (launch.stage === 'ready' && onPushLive) return (
    <button className="btn btn-success btn-xs whitespace-nowrap" disabled={busy}
      onClick={async e => { e.stopPropagation(); setBusy(true); try { await onPushLive(row.id, row.name); await onDone?.() } finally { setBusy(false) } }}>
      <Icon name="send" size={13} /> {busy ? 'Going live…' : 'Go live'}
    </button>
  )
  const missing = (launch.products || []).filter(x => !x.enough && !x.ordered)
    .map(x => ({ si: stockItems.find(s => s.id === x.stock_item_id), qty: x.need })).filter(x => x.si)
  if (launch.stage === 'needs_order' && onOrderStock && missing.length) return (
    <button className="btn btn-secondary btn-xs whitespace-nowrap" onClick={e => { e.stopPropagation(); onOrderStock(missing) }}>
      <Icon name="briefcase" size={13} /> Order
    </button>
  )
  return null
}

/** Stock on hand and what's on order, for a listing's products */
function StockCell({ launch, stockItems }) {
  if (!launch) return <span className="text-ink/35">—</span>
  return (
    <div className="space-y-1">
      {launch.products.map(x => {
        const po = (x.pos || []).find(o => o.status !== 'draft') || (x.pos || [])[0]
        const nm = launch.products.length > 1 ? `${(stockItems.find(s => s.id === x.stock_item_id)?.name || x.name || '').slice(0, 22)}: ` : ''
        return (
          <div key={x.stock_item_id} className="text-xs whitespace-nowrap">
            <span className="text-ink/55">{nm}</span>
            <span className={x.enough ? 'text-gain font-semibold' : 'text-ink/60'}>{x.on_hand} in stock</span>
            {po && <span className={po.status === 'draft' ? 'text-warn' : 'text-ink/50'}> · {po.po_number}{po.status === 'draft' ? ' (draft)' : po.due ? ` due ${new Date(po.due).toLocaleDateString('en-GB', { day: 'numeric', month: 'short' })}` : ''}</span>}
          </div>
        )
      })}
    </div>
  )
}

/**
 * The listings table — the same row wherever listings are shown before they go live (Saved, Approvals → Launch).
 * `showStock` adds the stock / on-order column; `actions(row)` adds buttons before Edit and Open.
 */
export function ListingTable({ rows, settings, stockItems = [], launchById = new Map(), onOpen, onLoad, showStock = false, showSupplier = true, rowAction, dateLabel = 'Saved', dateOf, empty }) {
  return (
    <div className="table-shell overflow-x-auto">
      <table className={`w-full ${showStock ? 'min-w-[1100px]' : 'min-w-[980px]'} border-collapse`}>
        <thead className="table-head">
          <tr>
            <th className="th text-left">Listing</th>
            <th className="th text-left">Status</th>
            <th className="th text-right">Sell</th>
            <th className="th text-right">Cost</th>
            <th className="th text-right">Profit</th>
            <th className="th text-right">Margin</th>
            {showStock && <th className="th text-left">Stock &amp; orders</th>}
            {showSupplier && <th className="th text-left">Supplier</th>}
            <th className="th text-left">{dateLabel}</th>
            <th className="th w-[82px]">Actions</th>
          </tr>
        </thead>
        <tbody>
          {rows.map(row => {
            const p = row.data || {}
            const r = calcProduct(p, settings.carriers, settings.packaging, stockItems)
            const launch = launchById.get(row.id)
            // Warn when the weight genuinely isn't known — a bundle built from
            // products gets its weight from them, so it needs no typed figure
            const weightCheck = parseInt(p.bundleQty) > 1 && !(r.weightPerUnit > 0) && !p.weightOverride
            const when = dateOf ? dateOf(row) : row.created_at
            const late = launch && isLate(launch)
            return (
              <tr key={row.id} className="table-row cursor-pointer" role="button" tabIndex={0} onKeyDown={e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); onOpen(row) } }} onClick={() => onOpen(row)}>
                <td className="td">
                  <div className="flex items-center gap-3 min-w-[280px]">
                    <div className="w-10 h-10 border border-rule bg-white rounded-[4px] overflow-hidden flex-shrink-0">
                      <ProductImage asin={p.asin} manualImage={p.productImage} alt={row.name} className="object-contain w-full h-full p-1" placeholderSize="text-xl" />
                    </div>
                    <div className="min-w-0">
                      <div className="flex items-center gap-2 min-w-0">
                        <ChannelChip channel={channelOf(p)} className="flex-shrink-0" />
                        <div className="text-sm font-semibold text-ink truncate max-w-[280px]" title={row.name}>{row.name}</div>
                      </div>
                      <div className="text-xs text-ink/42 mt-0.5 flex items-center gap-1.5 whitespace-nowrap">
                        {p.listingSku && <span className="font-medium text-ink/60 truncate max-w-[340px]" title={`Listing SKU ${p.listingSku}`}>{p.listingSku}</span>}
                        {p.listingSku && (p.brand || p.asin) && <span>·</span>}
                        {p.brand && <span>{p.brand}</span>}
                        {p.brand && p.asin && <span>·</span>}
                        {p.asin && <span>{p.asin}</span>}
                        {parseInt(p.bundleQty) > 1 && <><span>·</span><span>{p.bundleQty} pack</span></>}
                        <AmazonLink asin={p.asin} />
                      </div>
                    </div>
                  </div>
                </td>
                <td className="td">
                  <div className="flex flex-col items-start gap-1.5 min-w-[205px]">
                    <ListingStatus p={p} launch={launch} />
                    {!showStock && rowAction && <div onClick={e => e.stopPropagation()}>{rowAction(row, launch)}</div>}
                    {weightCheck && <StatusBadge tone="alert">Check weight</StatusBadge>}
                    {late ? (
                      <span className="text-xs text-warn">{daysSince(launch.approved_at)} days since approval</span>
                    ) : (() => { const rd = readiness(p, r); return (
                      <span className={`text-xs ${rd.done >= 4 ? 'text-gain' : 'text-ink/50'}`} title={rd.steps.filter(x => !x.done).map(x => x.label).join(', ')}>
                        {rd.done} of {rd.total} ready
                      </span>) })()}
                  </div>
                </td>
                <td className="td text-right font-medium">{fmt(r.sellPrice)}</td>
                <td className="td text-right text-ink/60">{fmt(r.costPrice)}</td>
                <td className={`td text-right font-semibold ${r.incomplete ? 'text-ink/40' : r.netProfit >= 0 ? 'text-gain' : 'text-loss'}`}>{r.incomplete ? '—' : fmtSigned(r.netProfit)}</td>
                <td className={`td text-right font-semibold ${r.incomplete ? 'text-warn' : r.margin >= 10 ? 'text-ink' : 'text-loss'}`} title={r.incomplete ? r.issues.map(i => i.text).join('; ') : undefined}>{r.incomplete ? 'Incomplete' : pct(r.margin)}</td>
                {showStock && (
                  <td className="td" onClick={e => e.stopPropagation()}>
                    <StockCell launch={launch} stockItems={stockItems} />
                    {rowAction && <div className="mt-1.5">{rowAction(row, launch)}</div>}
                  </td>
                )}
                {showSupplier && <td className="td text-ink/60 max-w-[150px] truncate">{p.supplierName || '—'}</td>}
                <td className="td text-ink/45 text-xs whitespace-nowrap">{when ? new Date(when).toLocaleDateString('en-GB') : '—'}</td>
                <td className="td" onClick={e => e.stopPropagation()}>
                  <div className="flex items-center justify-end gap-1">
                    <IconButton icon="edit" label="Edit in calculator" onClick={() => onLoad(row)} />
                    <IconButton icon="chevronRight" label="Open details" onClick={() => onOpen(row)} />
                  </div>
                </td>
              </tr>
            )
          })}
        </tbody>
      </table>
      {!rows.length && empty}
    </div>
  )
}

/** In the listing's drawer: where it is in its launch, its products' stock and the orders they're on */
function LaunchSection({ launch, stockItems }) {
  const st = stageInfo(launch.stage)
  const d = daysSince(launch.approved_at)
  return (
    <div className="card py-3 my-5">
      <div className="flex items-center justify-between gap-2 flex-wrap mb-1">
        <div className="title-case text-sm font-semibold text-ink">Launch</div>
        {st && <StatusBadge tone={st.tone} dot>{st.label}</StatusBadge>}
      </div>
      <div className={`text-xs mb-3 ${isLate(launch) ? 'text-warn' : 'text-ink/55'}`}>
        {st?.hint}{d != null ? ` · approved ${d} day${d !== 1 ? 's' : ''} ago` : ''}
      </div>
      <div className="space-y-2.5">
        {launch.products.map(x => (
          <div key={x.stock_item_id} className="flex items-start justify-between gap-3 flex-wrap">
            <div className="min-w-0 flex flex-col items-start gap-1">
              <ProductLink id={x.stock_item_id} name={stockItems.find(s => s.id === x.stock_item_id)?.name || x.name} qty={x.need} />
              <div className="flex flex-wrap gap-1.5">
                {(x.pos || []).map(o => (
                  <PoLink key={o.po_id} id={o.po_id} number={o.po_number}
                    detail={o.status === 'draft' ? 'draft, not sent' : [o.due && `due ${new Date(o.due).toLocaleDateString('en-GB', { day: 'numeric', month: 'short' })}`, o.received > 0 && `${o.received} in`].filter(Boolean).join(' · ') || 'on order'} />
                ))}
              </div>
            </div>
            <div className="text-right shrink-0">
              <div className={`text-sm font-semibold tabular-nums ${x.enough ? 'text-gain' : 'text-ink/60'}`}>{x.on_hand} in stock</div>
              <div className="text-xs text-ink/45">needs {x.need} per sale</div>
            </div>
          </div>
        ))}
      </div>
    </div>
  )
}

export function ListingDrawer({ row, isLive = false, launch, onLaunchChanged, settings, stockItems, onClose, onLoad, onRename, onDelete, onPushLive, onSendReview, onLoadActivity, onOrderStock }) {
  const [busy, setBusy] = useState(null)
  const [activity, setActivity] = useState([])
  React.useEffect(() => {
    let live = true
    onLoadActivity?.({ entityId: row.id, limit: 100 }).then(r => live && setActivity(r || []))
    return () => { live = false }
  }, [row.id]) // eslint-disable-line react-hooks/exhaustive-deps
  const p = row.data || {}
  const r = calcProduct(p, settings.carriers, settings.packaging, stockItems)
  const [units, setUnits] = useState(p.monthlyVolume || '')
  const [renaming, setRenaming] = useState(false)
  const [name, setName] = useState(row.name)
  React.useEffect(() => setName(row.name), [row.name])
  const carrier = p.carrierId ? settings.carriers[p.carrierId] : null
  const carrierCat = carrier?.categories?.find(c => c.id === p.carrierCatId)
  const packagingItem = p.packagingId ? settings.packaging.find(x => x.id === p.packagingId) : null
  const review = (p.reviewStatus || 'none') === 'review'
  const volume = parseFloat(units) || 0

  const saveRename = () => {
    const next = name.trim()
    if (next && next !== row.name) onRename(row.id, next)
    setRenaming(false)
  }

  const footer = (
    <div className="flex gap-2 flex-wrap">
      <button className="btn btn-primary flex-1 min-w-[170px]" onClick={onLoad}><Icon name="edit" size={15} /> Edit in calculator</button>
      {onOrderStock && (p.components || []).length > 0 && (
        <button className="btn btn-secondary" title="Raise a purchase order for the products this is made of"
          onClick={() => onOrderStock(((launch && launch.stage === 'needs_order')
            ? launch.products.filter(x => !x.enough && !x.ordered).map(x => ({ si: stockItems.find(s => s.id === x.stock_item_id), qty: x.need }))
            : (p.components || []).map(c => ({ si: stockItems.find(s => s.id === c.stockItemId), qty: parseInt(c.qty) || 1 }))).filter(x => x.si))}>
          <Icon name="briefcase" size={15} /> {launch?.stage === 'needs_order' ? 'Order what’s missing' : 'Order stock'}
        </button>
      )}
      {isLive ? (
        <button className="btn btn-secondary" disabled><Icon name="live" size={15} /> Live</button>
      ) : p.reviewStatus === 'approved' ? (
        <button className="btn btn-secondary" disabled><Icon name="check" size={15} /> Approved{p.reviewedByName ? ` by ${p.reviewedByName}` : ''}</button>
      ) : review ? (
        <button className="btn btn-secondary" disabled title={p.submittedAt ? `Sent ${new Date(p.submittedAt).toLocaleString('en-GB')}` : ''}>
          <Icon name="check" size={15} /> Sent for review{p.submittedByName ? ` by ${p.submittedByName}` : ''}
        </button>
      ) : (
        <button className="btn btn-secondary" disabled={busy === 'review'}
          onClick={async () => { setBusy('review'); await onSendReview?.(row.id, name.trim() || row.name); setBusy(null) }}>
          <Icon name="review" size={15} /> {busy === 'review' ? 'Sending…' : 'Send to review'}
        </button>
      )}
      {!isLive && (
        <button className="btn btn-success" disabled={busy === 'live'}
          onClick={async () => { setBusy('live'); await onPushLive?.(row.id, name.trim() || row.name); setBusy(null); onLaunchChanged?.() }}>
          <Icon name="send" size={15} /> {busy === 'live' ? 'Going live…' : p.reviewStatus === 'approved' ? 'Go live' : 'Go live without approval'}
        </button>
      )}
    </div>
  )

  return (
    <Drawer title={name || row.name} description={<span className="inline-flex items-center gap-2 flex-wrap"><ChannelChip channel={channelOf(row.data || {})} /><span>Saved listing · pre-live workspace</span></span>} onClose={onClose} footer={footer}>
      <ListingConnections p={p} stockItems={stockItems} className="mb-4" />
      <div className="flex items-start gap-4 pb-5 border-b border-rule">
        <div className="w-20 h-20 bg-white border border-rule rounded-[5px] overflow-hidden flex-shrink-0">
          <ProductImage asin={p.asin} manualImage={p.productImage} alt={row.name} className="object-contain w-full h-full p-2" placeholderSize="text-3xl" />
        </div>
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-2 mb-2">
            <ListingStatus p={p} launch={isLive ? null : launch} />
            {parseInt(p.bundleQty) > 1 && <StatusBadge tone="brand">Bundle ×{p.bundleQty}</StatusBadge>}
          </div>
          {renaming ? (
            <div className="flex gap-2">
              <input className="input" value={name} onChange={e => setName(e.target.value)} onKeyDown={e => { if (e.key === 'Enter') saveRename(); if (e.key === 'Escape') setRenaming(false) }} autoFocus />
              <button className="btn btn-primary btn-sm" onClick={saveRename}>Save</button>
            </div>
          ) : (
            <button className="text-xs text-royal-600 font-semibold flex items-center gap-1.5" onClick={() => setRenaming(true)}><Icon name="edit" size={13} /> Rename listing</button>
          )}
        </div>
      </div>

      {!isLive && p.reviewStatus === 'approved' && launch && <LaunchSection launch={launch} stockItems={stockItems} />}

      {(() => {
        const rd = readiness(p, r)
        // Recorded events, plus lifecycle stamps from before the log existed. v2.120.0: the same log "View log" shows
        // elsewhere — each change the database recorded on its own line, with what it was and what it became
        const tl = listingLog(activity, p, row).reverse()
          .map(e => ({ at: e.at, label: e.action, by: e.by, changes: e.changes }))
        return (
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 my-5">
            <div className="card py-3">
              <div className="title-case text-sm font-semibold text-ink mb-2">{rd.done} of {rd.total} ready</div>
              <ul className="space-y-1.5">
                {rd.steps.map(st => (
                  <li key={st.key} className="flex items-start gap-2 text-sm">
                    <span className={`mt-0.5 w-4 h-4 rounded-full flex items-center justify-center flex-shrink-0 ${st.done ? 'bg-gain text-white' : 'border border-ink/25'}`}>
                      {st.done && <Icon name="check" size={10} />}
                    </span>
                    <span>
                      <span className={st.done ? 'text-ink' : 'text-ink/60'}>{st.label}</span>
                      {!st.done && <span className="block text-xs text-ink/45">{st.hint}</span>}
                    </span>
                  </li>
                ))}
              </ul>
            </div>
            <div className="card py-3">
              <div className="title-case text-sm font-semibold text-ink mb-2">History</div>
              {tl.length === 0 ? <div className="text-sm text-ink/50">No history recorded.</div> : (
                <ol className="relative border-l border-rule ml-1.5 space-y-2.5">
                  {tl.map((e, i) => (
                    <li key={i} className="pl-3">
                      <span className="absolute -left-[5px] w-2.5 h-2.5 rounded-full bg-royal-400 mt-1.5" />
                      <div className="text-sm text-ink">{e.label}{e.by ? <span className="text-ink/55"> by {e.by}</span> : ''}</div>
                      <div className="text-xs text-ink/45">{new Date(e.at).toLocaleString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' })}</div>
                      {e.changes.map((c, j) => c.field
                        ? <div key={j} className="text-xs mt-0.5 text-ink/55 break-words">{c.field}: <span className="line-through decoration-ink/25">{c.from}</span> → <span className="text-ink font-medium">{c.to}</span></div>
                        : <div key={j} className={`text-xs mt-0.5 break-words ${e.label === 'Sent back' ? 'text-loss' : 'text-ink/55'}`}>{e.label === 'Sent back' ? `"${c.text}"` : c.text}</div>)}
                    </li>
                  ))}
                </ol>
              )}
            </div>
          </div>
        )
      })()}

      <div className="grid grid-cols-2 gap-3 my-5">
        <div className="metric-card"><div className="metric-label">Net profit</div><div className={`figure text-[25px] ${r.netProfit >= 0 ? 'text-gain' : 'text-loss'}`}>{fmtSigned(r.netProfit)}</div></div>
        <div className="metric-card"><div className="metric-label">Margin</div><div className="figure text-[25px]">{pct(r.margin)}</div></div>
        <div className="metric-card"><div className="metric-label">Break-even</div><div className="metric-value">{fmt(r.breakEven)}</div></div>
        <div className="metric-card"><div className="metric-label">VAT / unit</div><div className="metric-value text-royal-600">{fmt(r.vatAmount)}</div></div>
      </div>

      <div className="mb-5">
        <div className="section-kicker mb-2">Product</div>
        <ResultRow label="Sales channel" value={channelLabel(channelOf(p))} />
        <ResultRow label="Listing SKU" value={p.listingSku || 'Not set yet'} />
        {otherCodesOf(p).length > 0 && <ResultRow label="Also sold as" value={<span className="break-words" data-other-codes>{otherCodesOf(p).join(', ')}</span>} />}
        {p.brand && <ResultRow label="Brand" value={p.brand} />}
        {p.asin && <ResultRow label="ASIN" value={p.asin} />}
        {p.itemId && <ResultRow label="Item ID" value={p.itemId} />}
        {channelOf(p) === 'Amazon' && <ResultRow label="Fulfilment" value={p.fulfilment === 'FBA' ? 'FBA' : 'FBM'} />}
        {p.supplierName && <ResultRow label="Supplier" value={p.supplierName} />}
        {p.supplierSku && <ResultRow label="Supplier SKU" value={p.supplierSku} />}
        {p.productUrl && <div className="result-row"><span className="text-ink/55" style={{ textTransform: 'none' }}>{channelChipName(channelOf(p))} listing</span><a href={p.productUrl} target="_blank" rel="noopener noreferrer" className="text-royal-600 text-xs font-semibold inline-flex items-center gap-1">Open <Icon name="external" size={12} /></a></div>}
      </div>

      <div className="mb-5">
        <div className="section-kicker mb-2">Commercial model</div>
        <ResultRow label="Sell price" value={fmt(r.sellPrice)} />
        {r.deliveryCharged > 0 && <ResultRow label="Delivery the customer pays" value={`+${fmt(r.deliveryCharged)}`} />}
        <ResultRow label="Product cost" value={fmt(r.costPrice)} />
        <ResultRow label={r.feeBasis === 'channel' ? `${feeName(p)} (${(r.referralRate || 0).toFixed(2)}%)` : `Amazon fee (${p.refFee || 0}%)`} value={`-${fmt(r.referralFee)}`} valueClass="text-loss" />
        <ResultRow label={r.shippingSurcharge > 0 ? `Shipping, with the carrier's ${fmt(r.shippingSurcharge)} surcharge` : 'Shipping'} value={`-${fmt(r.shippingCost)}`} valueClass="text-loss" />
        <ResultRow label="Packaging" value={`-${fmt(r.packCost)}`} valueClass="text-loss" />
        <ResultRow label="Advertising" value={`-${fmt(r.adCost)}`} valueClass="text-loss" />
      </div>

      <div className="mb-5">
        <div className="section-kicker mb-2">Fulfilment</div>
        <ResultRow label="Weight" value={`${parseFloat(p.weightKg) || 0} kg`} />
        <ResultRow label="Service" value={SERVICE_LABELS[p.serviceLevel] || p.serviceLevel || '—'} />
        <ResultRow label="Carrier" value={carrier?.name || '—'} />
        <ResultRow label="Weight category" value={carrierCat?.name || '—'} />
        <ResultRow label="Packaging" value={packagingItem ? `${packagingItem.name} (${fmt(packagingItem.cost)})` : '—'} />
      </div>

      <div className="surface-sky p-4 mb-5">
        <div className="section-kicker mb-2">Volume scenario</div>
        <Input label="Units / month" type="number" value={units} onChange={e => setUnits(e.target.value)} placeholder="e.g. 250" />
        {volume > 0 && (
          <div className="grid grid-cols-3 gap-3 mt-4">
            <div><div className="metric-label">Profit</div><div className={`text-sm font-semibold ${r.netProfit * volume >= 0 ? 'text-gain' : 'text-loss'}`}>{fmtSigned(r.netProfit * volume)}</div></div>
            <div><div className="metric-label">Revenue</div><div className="text-sm font-semibold">{fmt(r.sellPrice * volume)}</div></div>
            <div><div className="metric-label">VAT</div><div className="text-sm font-semibold text-royal-600">{fmt(r.vatAmount * volume)}</div></div>
          </div>
        )}
      </div>

      <button className="text-xs text-loss font-semibold inline-flex items-center gap-1.5" onClick={() => { if (window.confirm(`Delete “${name || row.name}”?`)) { onDelete(row.id); onClose() } }}>
        <Icon name="trash" size={13} /> Delete saved listing
      </button>
    </Drawer>
  )
}
