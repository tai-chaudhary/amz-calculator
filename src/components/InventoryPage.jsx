import React, { useState, useMemo, useEffect } from 'react'
import { smartFilter, matches, hay } from '../lib/match'
import { PageHeader, Icon, StatusBadge, SegmentedControl, SearchInput, EmptyState, Drawer, MetricCard, CoverFlag } from './UI'
import { StockChange, PickBadge, HelmFlag, LocationInput, WhoSelect, useWho, num, DamageReport, CountShelf } from './InventoryParts'
import { DamagesView, ValueView } from './InventoryReports'
import { AskForm } from './StockRequestsPage'
import InventorySetup from './InventorySetup'
import ItemCodes from './ItemCodes'
import AddProductSheet from './AddProductSheet'
import DeleteProduct from './DeleteProduct'
import SkuField from './SkuField'
import { HelmCodeWarning } from './HelmCodeClashes'
import {
  AISLES, baysIn, parseLocation, byLocation, shelfLabel, cleanLocation, stockState, STATE_LABEL, needsRestock,
  fmtUnits, fmtDays, productText, MOVEMENT_LABEL, requestPrefill,
} from '../lib/inventory'
import { loadMovements, loadProductOrders, loadDespatchDays, invSaveLocation, invSaveProduct, invAssign, loadCodesToVerify, invApproveProduct } from '../lib/db'
import { canApproveProducts } from '../lib/access'
import { stampName } from '../lib/dispatch'

// HELM orders not uploaded to Dispatch yet
const ORDER_PHASE = { new: 'new order in HELM', labelled: 'labelled, not uploaded', backorder: 'back order in HELM', hold: 'on hold in HELM' }

const when = (d) => (d ? new Date(d).toLocaleString('en-GB', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }) : '')
const dayName = (d) => new Date(`${d}T12:00:00`).toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short' })
const todayLondon = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/London' }).format(new Date())
const addDays = (ymd, n) => { const d = new Date(`${ymd}T12:00:00Z`); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10) }

const FILTERS = [
  { id: 'all', label: 'All' },
  { id: 'verify', label: 'Office to verify', test: (p) => p.status === 'pending', hideEmpty: true },
  { id: 'restock', label: 'Need ordering', test: (p) => needsRestock(p.st) },
  { id: 'pick', label: 'Pick shelf low', test: (p, tasks) => tasks.some(t => t.product_id === p.id && t.status === 'open') },
  { id: 'helm', label: 'Not in HELM', test: (p) => !p.in_helm },
  { id: 'check', label: 'Needs a count', test: (p) => p.on_hand < 0 || (p.locations || []).some(l => l.qty < 0) || p.nowhere !== 0 },
  { id: 'noloc', label: 'No location', test: (p) => !(p.locations || []).length },
  { id: 'noshelf', label: 'No pick shelf', test: (p) => !(p.locations || []).some(l => l.pickable) },
]

/**
 * Stock: how much of everything there is, where it is, and how long it'll
 * last. Open orders hold stock from the moment their labels are uploaded,
 * and units come off the shelf when they're despatched.
 */
export default function InventoryPage({ me, inventory, people = [], focusId, office = false, canEdit = false, stockItems = [], showToast, onRefresh, onNavigate, onStockItemsChanged,
  canRequest = false, canOrder = false, requests = [], requestProducts = [], onRaise }) {
  const [view, setView] = useState('stock')
  const [codesToVerify, setCodesToVerify] = useState(null)
  useEffect(() => { loadCodesToVerify().then(r => setCodesToVerify((r || []).length)).catch(() => {}) }, [])
  const [search, setSearch] = useState('')
  const [filter, setFilter] = useState('all')
  const [sort, setSort] = useState('name')
  const [openId, setOpenId] = useState(null)
  const [openShelf, setOpenShelf] = useState(null)
  const [change, setChange] = useState(null)      // { mode, product, from, to }
  const [damage, setDamage] = useState(null)      // { product, from }
  const [counting, setCounting] = useState(null)  // shelf code
  const [damageKey, setDamageKey] = useState(0)
  const [asking, setAsking] = useState(null)      // stock request prefill
  const [adding, setAdding] = useState(false)     // the Add product sheet
  // Phones show the list a page at a time: hundreds of cards make it slow to scroll and easy to lose your place
  const PAGE = 40
  const [limit, setLimit] = useState(PAGE)
  useEffect(() => { setLimit(PAGE) }, [search, filter, sort, view])

  useEffect(() => {
    onRefresh?.()
    const t = setInterval(() => onRefresh?.(), 60000)
    return () => clearInterval(t)
  }, []) // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (!focusId) return
    if (String(focusId).startsWith('shelf:')) { setView('shelves'); setOpenShelf(focusId.slice(6)) }
    else setOpenId(focusId)
  }, [focusId])

  const tasks = inventory?.tasks || []
  const locations = inventory?.locations || []
  const products = useMemo(() => (inventory?.products || []).map(p => ({ ...p, st: stockState(p) })), [inventory])
  const started = !!inventory?.meta?.started_at
  // Packaging (boxes, mailers) has its own tab: shelves and counts like any product, but not sold
  const packaging = view === 'packaging'
  const listed = useMemo(() => products.filter(p => (p.kind === 'packaging') === packaging), [products, packaging])
  const packCount = useMemo(() => products.filter(p => p.kind === 'packaging').length, [products])

  const shown = useMemo(() => {
    const f = FILTERS.find(x => x.id === filter)
    // Typed words find the product in any order, closest first (team review, Oct 2026)
    const list = smartFilter(listed, search, productText).filter(p => !f?.test || f.test(p, tasks))
    if (search.trim() && sort === 'name') return list
    if (sort === 'days') return list.sort((a, b) => (a.st.cover ?? 1e9) - (b.st.cover ?? 1e9) || a.name.localeCompare(b.name))
    if (sort === 'stock') return list.sort((a, b) => b.on_hand - a.on_hand)
    // No location: the ones holding stock first — that stock needs a shelf
    if (filter === 'noloc') return list.sort((a, b) => (b.on_hand > 0) - (a.on_hand > 0) || a.name.localeCompare(b.name))
    return list
  }, [listed, search, filter, sort, tasks])

  const totals = useMemo(() => listed.reduce((t, p) => ({
    onHand: t.onHand + Math.max(0, p.on_hand), open: t.open + p.open_orders, available: t.available + Math.max(0, p.available),
    restock: t.restock + (needsRestock(p.st) ? 1 : 0), helm: t.helm + (p.in_helm ? 0 : 1),
  }), { onHand: 0, open: 0, available: 0, restock: 0, helm: 0 }), [listed])
  const openTasks = tasks.filter(t => t.status === 'open').length

  const open = products.find(p => p.id === openId)
  const counts = Object.fromEntries(FILTERS.map(f => [f.id, f.test ? listed.filter(p => f.test(p, tasks)).length : listed.length]))
  const filters = FILTERS.filter(f => (office || !f.office) && (!f.hideEmpty || counts[f.id] > 0 || filter === f.id))
  const VIEWS = [
    { id: 'stock', label: 'Stock', count: null },
    ...(packCount || office ? [{ id: 'packaging', label: 'Packaging', count: packCount || null }] : []),
    { id: 'shelves', label: 'Shelves', count: null },
    { id: 'despatched', label: 'Despatched', count: null },
    { id: 'damages', label: 'Damages', count: inventory?.meta?.damages_open || null },
    { id: 'history', label: 'History', count: null },
    { id: 'codes', label: 'Item codes', count: codesToVerify || null },
    ...(office ? [{ id: 'value', label: 'Value', count: null }, { id: 'setup', label: 'Set up', count: null }] : []),
  ]
  const common = { me, people, office, locations, products, showToast }

  if (inventory && !started && view !== 'setup') {
    return (
      <div>
        <PageHeader eyebrow="Warehouse / inventory" title="Inventory" description="Stock by product and shelf, kept up to date by Goods In and Dispatch." />
        <EmptyState icon="box" title="No stock loaded yet"
          sub={office ? 'Start by importing your stock count — the HELM “Stock by Location” sheet.' : 'The office needs to import the opening stock count first.'}
          action={office && <button className="btn btn-primary btn-sm" onClick={() => setView('setup')}><Icon name="upload" size={14} /> Import the stock count</button>} />
      </div>
    )
  }

  return (
    <div>
      <PageHeader
        eyebrow="Warehouse / inventory"
        title="Inventory"
        description="What’s in stock, where it is, and how long it’ll last."
        actions={canEdit && (
          <div className="flex gap-2 w-full sm:w-auto">
            <button className="btn btn-secondary flex-1 sm:flex-none justify-center py-3 sm:py-2" onClick={() => setAdding(true)}>
              <Icon name="plus" size={16} /> Add product
            </button>
            <button className="btn btn-primary flex-1 sm:flex-none justify-center py-3 sm:py-2" onClick={() => setChange({ mode: null })}>
              <Icon name="layers" size={16} /> Move, add or count
            </button>
          </div>
        )}
      />

      <div className="overflow-x-auto max-w-full -mx-1 px-1 mb-4">
        <SegmentedControl label="Show" value={view} onChange={setView} items={VIEWS} />
      </div>

      {(view === 'stock' || packaging) && (
        <>
          <div className="grid grid-cols-2 lg:grid-cols-5 gap-2.5 mb-4">
            <MetricCard label="On the shelves" value={fmtUnits(totals.onHand)} sub={`${listed.length} ${packaging ? 'packaging items' : 'products'}`} />
            <MetricCard label="In open orders" value={fmtUnits(totals.open)} sub="in HELM or uploaded, not gone yet" />
            <MetricCard label="Available" value={fmtUnits(totals.available)} sub="on the shelves minus open orders" />
            <MetricCard label="Need ordering" value={totals.restock} color={totals.restock ? 'text-loss' : 'text-ink'} sub="under 25 days’ stock" onClick={() => setFilter('restock')} />
            <MetricCard label="Pick shelves to top up" value={openTasks} color={openTasks ? 'text-warn' : 'text-ink'} sub="tasks for the warehouse" onClick={() => onNavigate?.('tasks')} />
          </div>

          {/* Stays in view on phones while scrolling the list, under the top bar */}
          <div className="flex gap-3 flex-wrap items-center justify-between mb-3 sticky top-14 lg:static z-[5] -mx-4 px-4 sm:-mx-7 sm:px-7 py-2 lg:mx-0 lg:px-0 lg:py-0 bg-paper/95 backdrop-blur-sm lg:bg-transparent lg:backdrop-blur-none">
            <SearchInput value={search} onChange={e => setSearch(e.target.value)} placeholder="Product, Product SKU or shelf" className="w-full sm:w-80" autoFocus={false}
              type="search" enterKeyHint="search" autoComplete="off" autoCorrect="off" spellCheck={false} aria-label="Search stock" />
            <div className="flex gap-2 items-center">
              <label className="text-xs text-ink/50" htmlFor="inv-sort">Sort</label>
              <select id="inv-sort" className="input py-1.5 text-sm w-auto" value={sort} onChange={e => setSort(e.target.value)}>
                <option value="name">Name</option>
                <option value="days">Days left</option>
                <option value="stock">Most stock</option>
              </select>
            </div>
          </div>
          <div className="flex gap-1.5 flex-wrap mb-4">
            {filters.map(f => (
              <button key={f.id} onClick={() => setFilter(f.id)}
                className={`px-3 py-1.5 rounded-full border text-xs ${filter === f.id ? 'border-royal-500 bg-royal-500 text-white' : 'border-rule bg-white text-ink/70 hover:border-royal-300'}`}>
                {f.label} <span className={filter === f.id ? 'text-white/70' : 'text-ink/35'}>{counts[f.id]}</span>
              </button>
            ))}
          </div>

          {office && (inventory?.unmatched_open?.length > 0) && filter === 'all' && !search && (
            <div className="text-xs text-ink/60 mb-3 px-3 py-2 rounded-[6px] bg-coral/10 border border-coral/25">
              {inventory.unmatched_open.length} item code{inventory.unmatched_open.length === 1 ? ' is' : 's are'} on open orders but not in inventory
              ({inventory.unmatched_open.slice(0, 3).map(u => u.code).join(', ')}{inventory.unmatched_open.length > 3 ? '…' : ''}).
              {office ? ' Add them under Set up.' : ' The office can add them.'}
            </div>
          )}

          {shown.length === 0 ? (
            <EmptyState icon="box" title="Nothing matches" sub="Try a different search or filter." />
          ) : (
            <>
              {/* Phones: a card each */}
              <div className="space-y-2 md:hidden">
                {shown.slice(0, limit).map(p => <ProductCard key={p.id} p={p} office={office} onOpen={() => setOpenId(p.id)} />)}
                {shown.length > limit && (
                  <button className="btn btn-secondary w-full justify-center py-3" onClick={() => setLimit(l => l + PAGE)}>
                    Show {Math.min(PAGE, shown.length - limit)} more · {fmtUnits(shown.length - limit)} not shown
                  </button>
                )}
              </div>
              {/* Wider: a table */}
              <div className="hidden md:block table-shell overflow-x-auto">
                <table className="data-table">
                  <thead><tr>
                    <th>Product</th><th>Shelves</th><th className="text-right">On shelves</th><th className="text-right">Open orders</th>
                    <th className="text-right">Available</th><th className="text-right">Sells / day</th><th className="text-right">Lasts</th><th></th>
                  </tr></thead>
                  <tbody>
                    {shown.map(p => (
                      <tr key={p.id} className="cursor-pointer" onClick={() => setOpenId(p.id)}>
                        <td className="max-w-[320px]">
                          <div className="text-ink font-medium leading-snug">{p.name}</div>
                          <div className="text-xs flex items-center gap-1.5 mt-0.5 flex-wrap"><Sku code={p.code} /> <PendingFlag p={p} /> <HelmFlag p={p} /></div>
                        </td>
                        <td className="text-xs tabular-nums"><ShelfList p={p} /></td>
                        <td className={`text-right tabular-nums ${p.on_hand < 0 ? 'text-loss' : ''}`}>{fmtUnits(p.on_hand)}</td>
                        <td className="text-right tabular-nums text-ink/60">{p.open_orders ? fmtUnits(p.open_orders) : '—'}</td>
                        <td className={`text-right tabular-nums font-semibold ${p.available <= 0 ? 'text-loss' : 'text-ink'}`}>{fmtUnits(p.available)}</td>
                        <td className="text-right tabular-nums text-ink/60">{p.st.daily > 0 ? p.st.daily.toFixed(p.st.daily < 10 ? 1 : 0) : '—'}</td>
                        <td className="text-right"><CoverFlag st={p.st} prefix="" /></td>
                        <td><StateBadge p={p} /></td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </>
          )}
        </>
      )}

      {view === 'shelves' && <ShelvesView {...common} onOpenShelf={setOpenShelf} onOpenProduct={setOpenId} />}
      {view === 'despatched' && <DespatchedView onOpenProduct={setOpenId} />}
      {view === 'history' && <HistoryView products={products} onOpenProduct={setOpenId} />}
      {view === 'codes' && <ItemCodes me={me} showToast={showToast} onCount={setCodesToVerify} />}
      {view === 'damages' && <DamagesView {...common} refreshKey={damageKey} onReport={() => setDamage({})} onOpenProduct={setOpenId} onRefresh={onRefresh} />}
      {view === 'value' && office && <ValueView me={me} products={products} showToast={showToast} onOpenProduct={setOpenId} />}
      {view === 'setup' && office && <InventorySetup {...common} inventory={inventory} stockItems={stockItems} onRefresh={onRefresh} onStockItemsChanged={onStockItemsChanged} onDone={() => { onRefresh?.(); setView('stock') }} />}

      {open && (
        <ProductDrawer p={open} {...common} canEdit={canEdit} stockItems={stockItems} tasks={tasks} onNavigate={onNavigate}
          onClose={() => setOpenId(null)} onChange={(c) => setChange({ ...c, product: open })} onRefresh={onRefresh}
          onDamage={() => setDamage({ product: open })}
          onAsk={canRequest ? () => setAsking(requestPrefill(open)) : null}
          onOpenRequest={canRequest ? (id) => onNavigate?.('requests', id) : null}
          onOpenShelf={(code) => { setOpenId(null); setView('shelves'); setOpenShelf(code) }} />
      )}
      {openShelf && (
        <ShelfDrawer code={openShelf} {...common} canEdit={canEdit} onClose={() => setOpenShelf(null)} onRefresh={onRefresh}
          onOpenProduct={(id) => { setOpenShelf(null); setOpenId(id) }}
          onChange={(c) => setChange(c)} onDamage={(p) => setDamage({ product: p, from: openShelf })}
          onCount={() => { setCounting(openShelf); setOpenShelf(null) }} />
      )}
      {damage && (
        <DamageReport {...common} product={damage.product ? products.find(p => p.id === damage.product.id) : null} from={damage.from}
          onClose={() => setDamage(null)} onDone={() => { setDamage(null); setDamageKey(k => k + 1); onRefresh?.() }} />
      )}
      {asking && (
        <AskForm me={me} people={people} products={requestProducts} requests={requests} canOrder={canOrder} prefill={asking}
          onClose={() => setAsking(null)}
          onShowExisting={(r) => { setAsking(null); onNavigate?.('requests', r.id) }}
          onSave={async (form) => { const row = await onRaise?.(form); if (row) { setAsking(null); showToast?.(`${row.ref || 'Request'} raised`); onRefresh?.() } }} />
      )}
      {counting && (
        <CountShelf {...common} location={counting} onClose={() => setCounting(null)} onDone={() => { setCounting(null); onRefresh?.() }} />
      )}
      {adding && (
        <AddProductSheet {...common} stockItems={stockItems} initial={packaging ? { kind: 'packaging' } : null} onClose={() => setAdding(false)}
          onDone={(id) => { setAdding(false); setView(packaging ? 'packaging' : 'stock'); setSearch(''); setFilter('all'); onRefresh?.(); onStockItemsChanged?.(); setOpenId(id) }} />
      )}
      {change && (
        <StockChange {...common} {...change} mode={change.mode || undefined}
          product={change.product ? products.find(p => p.id === change.product.id) : null}
          onClose={() => setChange(null)} onDone={() => { setChange(null); onRefresh?.() }} />
      )}
    </div>
  )
}

/** A product's SKU: there to read and search by, without shouting */
export function Sku({ code }) {
  if (!code) return null
  return <span className="font-mono text-[11px] text-ink/40 tracking-tight break-all"><span className="text-ink/30">Product SKU</span> {code}</span>
}

function PendingFlag({ p }) {
  if (p.status !== 'pending') return null
  return <StatusBadge tone="alert">Office to verify</StatusBadge>
}

/** A product the warehouse added: the office checks its name, gives it its SKU and stamp name */
function PendingPanel({ p, me, showToast, onDone }) {
  const office = canApproveProducts(me)
  const [f, setF] = useState({ name: p.name, code: p.code?.startsWith('NEW-') ? '' : p.code, stamp: p.stamp_name || null })
  // The stamp follows the name (fixed spelling included) until the office changes it
  const stamp = f.stamp ?? stampName(f.name)
  const [checked, setChecked] = useState(false)
  const [busy, setBusy] = useState(false)
  const approve = async () => {
    setBusy(true)
    try {
      await invApproveProduct(p.id, f.code.trim().toUpperCase(), f.name.trim(), stamp.trim(), me?.name)
      showToast?.(`${f.name.trim()} is live`); onDone?.()
    } catch (e) { showToast?.(e.message, 'error') } finally { setBusy(false) }
  }
  const asked = [p.requested_by && `Added by ${p.requested_by}`, p.requested_at && when(p.requested_at)].filter(Boolean).join(' · ')
  if (!office) return (
    <div className="text-sm px-3 py-2.5 rounded-[6px] bg-warn/10 border border-warn/30 text-ink/80">
      <b>Office to verify.</b> The office checks the name and gives it its Product SKU. Until then its stock counts as normal{asked && <span className="text-ink/50"> · {asked}</span>}.
    </div>
  )
  const code = f.code.trim().toUpperCase()
  return (
    <div className="rounded-[6px] bg-warn/5 border border-warn/30 p-3 space-y-2.5">
      <div className="text-sm text-ink/80"><b>New product — check it before it goes live.</b>{asked && <span className="text-ink/50"> {asked}.</span>}
        <div className="text-xs text-ink/55 mt-0.5">Item codes can only be linked to it once it’s live.</div></div>
      <div><label className="label" htmlFor="pp-name">Name, spelled as it should be</label>
        <input id="pp-name" className="input text-base sm:text-sm" value={f.name} onChange={e => setF(x => ({ ...x, name: e.target.value }))} /></div>
      <div><SkuField id="pp-code" name={f.name} value={f.code} onChange={(v) => setF(x => ({ ...x, code: v }))} check stockItemId={p.stock_item_id || null}
          suggest={!!p.code?.startsWith('NEW-')} />
        {code.startsWith('NEW-') && <div className="text-xs text-loss mt-1">Give it its real Product SKU — NEW-… is only a placeholder.</div>}</div>
      <div><label className="label" htmlFor="pp-stamp">Stamp name <span className="text-ink/40 font-normal">(from the name — change it if it’s wrong)</span></label>
        <input id="pp-stamp" className="input text-base sm:text-sm uppercase" value={stamp} onChange={e => setF(x => ({ ...x, stamp: e.target.value }))} />
        <div className="text-xs text-ink/50 mt-1">Label reads: <span className="font-mono">1 X {stampName(stamp || f.name).toUpperCase()}</span></div></div>
      <label className="flex items-start gap-2 text-sm"><input type="checkbox" className="mt-0.5" checked={checked} onChange={e => setChecked(e.target.checked)} />
        I’ve checked the name, Product SKU and stamp against the product</label>
      <button className="btn btn-primary w-full justify-center py-3 sm:py-2" disabled={busy || !checked || !f.name.trim() || !code || code.startsWith('NEW-')} onClick={approve}>
        {busy ? 'Approving…' : 'Approve — make it live'}</button>
    </div>
  )
}

function StateBadge({ p }) {
  const s = STATE_LABEL[p.st.state]
  if (!s || p.st.state === 'ok') return null
  return <StatusBadge tone={s.tone}>{s.label}</StatusBadge>
}

function ShelfList({ p, max = 3 }) {
  const shelves = [...(p.locations || [])].sort((a, b) => (b.pickable - a.pickable) || byLocation(a, b))
  if (!shelves.length) return <span className="text-loss">No location{p.nowhere > 0 ? ` · ${fmtUnits(p.nowhere)} not on a shelf` : ''}</span>
  return (
    <span>
      {shelves.slice(0, max).map((l, i) => (
        <span key={l.code}>{i > 0 && ', '}<span className={l.pickable ? 'font-semibold text-royal-600' : 'text-ink/60'}>{l.code}</span></span>
      ))}
      {shelves.length > max && <span className="text-ink/40"> +{shelves.length - max}</span>}
    </span>
  )
}

function ProductCard({ p, office, onOpen }) {
  return (
    <button className="card w-full text-left p-3.5 active:bg-sky/20" onClick={onOpen}>
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0">
          <div className="font-semibold text-ink leading-snug">{p.name}</div>
          <div className="mt-0.5"><Sku code={p.code} /></div>
        </div>
        <div className="text-right shrink-0">
          <div className={`text-xl font-semibold tabular-nums ${p.available <= 0 ? 'text-loss' : 'text-ink'}`}>{fmtUnits(p.available)}</div>
          <div className="text-[11px] text-ink/45">available</div>
        </div>
      </div>
      <div className="flex items-center justify-between gap-2 mt-2">
        <div className="text-xs tabular-nums"><ShelfList p={p} max={2} /></div>
        <div className="flex gap-1 flex-wrap justify-end"><PendingFlag p={p} /><HelmFlag p={p} /><StateBadge p={p} /></div>
      </div>
      {(p.open_orders > 0 || p.st.cover != null) && (
        <div className="text-xs text-ink/50 mt-1.5 flex items-center gap-1.5 flex-wrap">
          <span>{[`${fmtUnits(p.on_hand)} on shelves`, p.open_orders > 0 && `${fmtUnits(p.open_orders)} in open orders`].filter(Boolean).join(' · ')}</span>
          {p.st.cover != null && <CoverFlag st={p.st} />}
        </div>
      )}
    </button>
  )
}

// ── One product ──────────────────────────────────────────────────────────────

function ProductDrawer({ p, me, people, office, canEdit, locations, stockItems, tasks, showToast, onClose, onChange, onRefresh, onOpenShelf, onDamage, onAsk, onOpenRequest, onNavigate }) {
  const [deleting, setDeleting] = useState(false)
  const [orders, setOrders] = useState(null)
  const [editing, setEditing] = useState(false)
  const [assigning, setAssigning] = useState(false)
  useEffect(() => { setOrders(null) }, [p.id, p.on_hand])
  const shelves = [...(p.locations || [])].sort((a, b) => (b.pickable - a.pickable) || byLocation(a, b))
  const task = tasks.find(t => t.product_id === p.id && t.status === 'open')
  const s = p.st

  return (
    <>
    <Drawer title={p.name} description={<Sku code={p.code} />} onClose={onClose}
      footer={canEdit && (
        <div className={`grid ${office ? 'grid-cols-4' : 'grid-cols-3'} gap-2`}>
          <button className="btn btn-secondary justify-center py-3 sm:py-2" onClick={() => onChange({ mode: 'move' })}>Move</button>
          <button className="btn btn-secondary justify-center py-3 sm:py-2" onClick={() => onChange({ mode: 'add' })}>Add</button>
          {office && <button className="btn btn-secondary justify-center py-3 sm:py-2" onClick={() => onChange({ mode: 'remove' })}>Remove</button>}
          <button className="btn btn-secondary justify-center py-3 sm:py-2" onClick={() => onChange({ mode: 'count' })}>Count</button>
          <button className={`btn btn-secondary justify-center py-3 sm:py-2 text-loss ${office ? 'col-span-4' : 'col-span-3'}`} onClick={onDamage}>
            <Icon name="alert" size={14} /> Report damage
          </button>
        </div>
      )}>
      <div className="space-y-5">
        {p.status === 'pending' && <PendingPanel p={p} me={me} showToast={showToast} onDone={onRefresh} />}
        {!p.in_helm && p.status !== 'pending' && (
          <div className="text-sm px-3 py-2.5 rounded-[6px] bg-warn/10 border border-warn/30 text-ink/80">
            Not in HELM yet. Create it there with the code <b className="tabular-nums">{p.code}</b> so its orders take stock off automatically.
          </div>
        )}

        <div className="grid grid-cols-3 gap-2">
          <Stat label="On shelves" value={fmtUnits(p.on_hand)} bad={p.on_hand < 0} />
          <button className="text-left" onClick={() => p.open_orders > 0 && loadProductOrders(p.id).then(setOrders).catch(() => setOrders([]))}>
            <Stat label="Open orders" value={fmtUnits(p.open_orders)} sub={p.open_orders > 0 ? `${p.open_order_count} order${p.open_order_count === 1 ? '' : 's'} · show` : null} />
          </button>
          <Stat label="Available" value={fmtUnits(p.available)} bad={p.available <= 0} strong />
        </div>
        {p.damaged > 0 && (
          <div className="text-xs px-3 py-2 rounded-[6px] bg-coral/10 border border-coral/25">
            {fmtUnits(p.damaged)} damaged, waiting for the office to decide — not counted in stock.
          </div>
        )}
        {orders && (
          <div className="border border-rule rounded-[6px] divide-y divide-rule/70 text-sm">
            {orders.map((o, i) => (
              <div key={i} className="px-3 py-2 flex justify-between gap-2">
                <span className="tabular-nums text-ink/75">{o.ref || 'Order'}{o.status === 'held' && <span className="text-loss"> · on hold</span>}{ORDER_PHASE[o.status] && <span className="text-ink/45"> · {ORDER_PHASE[o.status]}</span>}</span>
                <span className="tabular-nums">{fmtUnits(o.units)} · {when(o.created_at)}</span>
              </div>
            ))}
            {!orders.length && <div className="px-3 py-2 text-ink/50">None now.</div>}
          </div>
        )}

        <section>
          <h3 className="title-case text-xs font-semibold text-ink/50 mb-2">How long it’ll last</h3>
          <div className="card p-3.5 text-sm space-y-1.5">
            <div className="flex justify-between"><span className="text-ink/60">Sold, last 7 days</span><span className="tabular-nums">{fmtUnits(p.units_7)}</span></div>
            <div className="flex justify-between"><span className="text-ink/60">Sold, last 28 days</span><span className="tabular-nums">{fmtUnits(p.units_28)}</span></div>
            <div className="flex justify-between"><span className="text-ink/60">Rate used</span>
              <span className="tabular-nums">{s.daily > 0 ? `${s.daily.toFixed(1)} a day` : '—'}{p.daily_override ? ' (set by hand)' : ''}</span></div>
            <div className="flex justify-between"><span className="text-ink/60">Available plus on order lasts</span><CoverFlag st={s} prefix="" /></div>
            <div className="flex justify-between"><span className="text-ink/60">Takes to arrive</span><span className="tabular-nums">{s.lead} days{p.lead_known ? '' : ' (a guess)'}</span></div>
            {p.on_order > 0 && <div className="flex justify-between"><span className="text-ink/60">On order</span><span className="tabular-nums">{fmtUnits(p.on_order)}</span></div>}
            <div className="pt-1.5 border-t border-rule/70 flex items-center justify-between gap-2">
              <StatusBadge tone={STATE_LABEL[s.state].tone}>{STATE_LABEL[s.state].label}</StatusBadge>
              {s.suggest > 0 && <span className="text-xs text-ink/70">Suggest ordering about <b>{fmtUnits(s.suggest)}</b></span>}
            </div>
            {p.request ? (
              <button className="btn btn-secondary w-full justify-center py-2.5 mt-1" disabled={!onOpenRequest} onClick={() => onOpenRequest?.(p.request.id)}>
                Already asked for — {p.request.ref} ({p.request.status})
              </button>
            ) : onAsk && (
              <button className={`btn w-full justify-center py-2.5 mt-1 ${needsRestock(s) ? 'btn-primary' : 'btn-secondary'}`} onClick={onAsk}>
                <Icon name="plus" size={15} /> Raise stock request
              </button>
            )}
            {s.learning && <div className="text-xs text-ink/45">Still learning — under two weeks of sales so far, so treat this as rough.</div>}
          </div>
        </section>

        <section>
          <div className="flex items-center justify-between mb-2">
            <h3 className="text-xs font-semibold text-ink/50">Shelves</h3>
            {canEdit && <button className="btn btn-ghost btn-xs" onClick={() => setAssigning(true)}><Icon name="plus" size={12} /> Give it a pick shelf</button>}
          </div>
          {task && (
            <div className="text-xs mb-2 px-3 py-2 rounded-[6px] bg-warn/10 border border-warn/30">
              {task.ref}: move {fmtUnits(task.qty)} from {task.from_location} to {task.to_location || 'a pick shelf'} — {task.why.toLowerCase()}.
            </div>
          )}
          <div className="border border-rule rounded-[6px] divide-y divide-rule/70 bg-white">
            {shelves.map(l => (
              <div key={l.code} className="px-3 py-2.5 flex items-center gap-2">
                <button className="font-semibold tabular-nums text-royal-600 hover:underline" onClick={() => onOpenShelf(l.code)}>{l.code}</button>
                <PickBadge pickable={l.pickable} />
                <span className={`ml-auto tabular-nums font-semibold ${l.qty < 0 ? 'text-loss' : ''}`}>{fmtUnits(l.qty)}</span>
                {canEdit && l.pickable && l.qty === 0 && (
                  <button className="btn btn-ghost btn-xs" title="This shelf is no longer for this product"
                    onClick={async () => { try { await invAssign({ productId: p.id, location: l.code, assign: false, by: me?.name }); onRefresh?.() } catch (e) { showToast?.(e.message, 'error') } }}>
                    Free it
                  </button>
                )}
              </div>
            ))}
            {p.nowhere !== 0 && (
              <div className="px-3 py-2.5 flex items-center gap-2 text-loss">
                <span>Not on a shelf</span><span className="ml-auto tabular-nums font-semibold">{fmtUnits(p.nowhere)}</span>
              </div>
            )}
            {!shelves.length && !p.nowhere && <div className="px-3 py-2.5 text-sm text-ink/50">Not on any shelf.</div>}
          </div>
          {(p.on_hand < 0 || shelves.some(l => l.qty < 0) || p.nowhere < 0) && (
            <div className="text-xs text-loss mt-1.5">More has gone out than was recorded here — count the shelves to put it right.</div>
          )}
        </section>

        {office && (
          <section>
            <div className="flex items-center justify-between mb-2">
              <h3 className="text-xs font-semibold text-ink/50">Settings</h3>
              {!editing && <button className="btn btn-ghost btn-xs" onClick={() => setEditing(true)}><Icon name="edit" size={12} /> Change</button>}
            </div>
            {editing ? (
              <>
                <ProductSettings p={p} me={me} office={office} stockItems={stockItems} showToast={showToast}
                  onClose={() => setEditing(false)} onSaved={() => { setEditing(false); onRefresh?.() }} />
                {me?.role === 'admin' && (
                  <button className="btn btn-ghost btn-sm text-loss mt-3" onClick={() => setDeleting(true)}>
                    <Icon name="trash" size={14} /> Delete this product
                  </button>
                )}
              </>
            ) : (
              <div className="card p-3.5 text-sm space-y-1.5">
                <Row label="Keep on the pick shelf" value={p.min_pick ? `at least ${p.min_pick}` : 'worked out from sales'} />
                <Row label="Sales rate" value={p.daily_override ? `${p.daily_override} a day${p.override_until ? ` until ${dayName(p.override_until)}` : ''}` : 'from sales'} />
                <Row label="Takes to arrive" value={p.lead_days ? `${p.lead_days} days` : 'from the supplier'} />
                {office && <Row label="Product" value={p.stock_item_id && onNavigate
                  ? <button className="text-royal-600 hover:underline text-right" onClick={() => onNavigate('stock', `p:${p.stock_item_id}`)}>Product page →</button>
                  : (stockItems.find(s => s.id === p.stock_item_id)?.name || 'Not linked')} />}
                {p.note && <Row label="Note" value={p.note} />}
              </div>
            )}
          </section>
        )}

        <section>
          <ChangesPanel productId={p.id} reloadKey={p.on_hand} />
        </section>
      </div>
      {assigning && (
        <AssignShelf p={p} me={me} people={people} office={office} locations={locations} showToast={showToast}
          onClose={() => setAssigning(false)} onDone={() => { setAssigning(false); onRefresh?.() }} />
      )}
    </Drawer>
      {deleting && (
        <DeleteProduct p={p} me={me} showToast={showToast} onClose={() => setDeleting(false)}
          onDone={() => { setDeleting(false); onClose?.(); onRefresh?.() }} />
      )}
    </>
  )
}

function Stat({ label, value, sub, bad, strong }) {
  return (
    <div className={`rounded-[6px] border px-3 py-2.5 ${strong ? 'border-royal-200 bg-sky/30' : 'border-rule bg-white'}`}>
      <div className="text-[11px] text-ink/50">{label}</div>
      <div className={`text-xl font-semibold tabular-nums ${bad ? 'text-loss' : 'text-ink'}`}>{value}</div>
      {sub && <div className="text-[11px] text-royal-600">{sub}</div>}
    </div>
  )
}

const Row = ({ label, value }) => (
  <div className="flex justify-between gap-3"><span className="text-ink/60">{label}</span><span className="text-right">{value}</span></div>
)

function ProductSettings({ p, me, office, stockItems, showToast, onClose, onSaved }) {
  // Only the office changes a name or SKU: verified item codes and stamps hang off them
  const owns = canApproveProducts(me)
  const [f, setF] = useState({
    name: p.name, code: p.code, stamp_name: p.stamp_name || '', in_helm: p.in_helm, min_pick: p.min_pick ?? '', daily_override: p.daily_override ?? '',
    override_until: p.override_until || '', lead_days: p.lead_days ?? '', note: p.note || '', stock_item_id: p.stock_item_id || '',
  })
  const [busy, setBusy] = useState(false)
  const set = (k) => (e) => setF(x => ({ ...x, [k]: e.target.type === 'checkbox' ? e.target.checked : e.target.value }))
  const save = async () => {
    setBusy(true)
    try {
      const out = { ...f }
      if (!office) delete out.stock_item_id
      if (!owns) { delete out.name; delete out.code; delete out.stamp_name }
      await invSaveProduct(p.id, out, me?.name)
      showToast?.('Saved'); onSaved()
    } catch (e) { showToast?.(e.message, 'error'); setBusy(false) }
  }
  return (
    <div className="card p-3.5 space-y-3">
      <div><label className="label" htmlFor="ps-name">Name</label><input id="ps-name" className="input" value={f.name} onChange={set('name')} disabled={!owns} /></div>
      {!owns && <div className="text-xs text-ink/45 -mt-1">Only the office changes a product’s name or Product SKU.</div>}
      {owns && p.status !== 'pending' && (
        <div><label className="label" htmlFor="ps-stamp">Stamp name <span className="text-ink/40 font-normal">(empty to use the name)</span></label>
          <input id="ps-stamp" className="input uppercase" value={f.stamp_name} onChange={set('stamp_name')} placeholder={stampName(f.name)} />
          <div className="text-xs text-ink/50 mt-1">Label reads: <span className="font-mono">1 X {stampName(f.stamp_name || f.name)}</span></div></div>
      )}
      {owns && f.code.trim().toUpperCase() !== p.code && <div className="text-xs text-warn">Changing the Product SKU moves every verified item code with it. It’s logged.</div>}
      <div className="grid grid-cols-2 gap-2">
        <div><label className="label" htmlFor="ps-code">Product SKU</label><input id="ps-code" className="input font-mono text-sm uppercase" value={f.code} onChange={set('code')} disabled={!owns || p.status === 'pending'} /></div>
        <label className="flex items-center gap-2 text-sm mt-6"><input type="checkbox" checked={f.in_helm} onChange={set('in_helm')} /> It’s in HELM</label>
      </div>
      {/* v2.119.0 — HELM uses this code for a different product */}
      {owns && <HelmCodeWarning code={f.code} name={f.name} />}
      <div className="grid grid-cols-2 gap-2">
        <div><label className="label" htmlFor="ps-min">Keep at least on the pick shelf</label>
          <input id="ps-min" type="number" min="0" className="input" value={f.min_pick} onChange={set('min_pick')} placeholder="from sales" /></div>
        <div><label className="label" htmlFor="ps-lead">Days to arrive once ordered</label>
          <input id="ps-lead" type="number" min="0" className="input" value={f.lead_days} onChange={set('lead_days')} placeholder="supplier’s" /></div>
      </div>
      <div className="grid grid-cols-2 gap-2">
        <div><label className="label" htmlFor="ps-rate">Sells a day (seasonal)</label>
          <input id="ps-rate" type="number" min="0" step="0.1" className="input" value={f.daily_override} onChange={set('daily_override')} placeholder="from sales" /></div>
        <div><label className="label" htmlFor="ps-until">Until</label>
          <input id="ps-until" type="date" className="input" value={f.override_until} onChange={set('override_until')} /></div>
      </div>
      <div className="text-xs text-ink/45 -mt-1">For things like de-icing salt, where last month’s sales don’t tell you about winter. Leave empty to use sales.</div>
      {office && (
        <div><label className="label" htmlFor="ps-si">Linked Product (for supplier, lead time and what’s on order)</label>
          <select id="ps-si" className="input" value={f.stock_item_id} onChange={set('stock_item_id')}>
            <option value="">Not linked</option>
            {stockItems.filter(s => !s.data?.archived).map(s => <option key={s.id} value={s.id}>{s.name}</option>)}
          </select></div>
      )}
      <div><label className="label" htmlFor="ps-note">Note</label><input id="ps-note" className="input" value={f.note} onChange={set('note')} /></div>
      <div className="flex gap-2">
        <button className="btn btn-secondary flex-1 justify-center" onClick={onClose} disabled={busy}>Cancel</button>
        <button className="btn btn-primary flex-1 justify-center" onClick={save} disabled={busy}>{busy ? 'Saving…' : 'Save'}</button>
      </div>
    </div>
  )
}

function AssignShelf({ p, me, people, office, locations, showToast, onClose, onDone }) {
  const [code, setCode] = useState('')
  const [who, setWho] = useWho(me, people, office)
  const [busy, setBusy] = useState(false)
  const clean = cleanLocation(code)
  return (
    <Drawer title="Give it a pick shelf" description={p.name} onClose={onClose}>
      <div className="space-y-4">
        <LocationInput value={code} onChange={setCode} locations={locations} autoFocus label="Pick shelf" />
        <div className="text-xs text-ink/50">The shelf becomes a pick shelf if it isn’t one already. Move stock onto it afterwards.</div>
        <WhoSelect people={people} value={who} onChange={setWho} office={office} me={me} />
        <button className="btn btn-primary w-full justify-center py-3 sm:py-2" disabled={!clean || !who || busy}
          onClick={async () => { setBusy(true); try { await invAssign({ productId: p.id, location: clean, assign: true, by: who }); showToast?.(`${clean} is now a pick shelf for it`); onDone() } catch (e) { showToast?.(e.message, 'error'); setBusy(false) } }}>
          Save
        </button>
      </div>
    </Drawer>
  )
}

/**
 * A product's or a shelf's changes, in tabs, with "View more" to keep going back (v2.91.0). Before, this was one short
 * list of everything — on a busy product a morning's despatches pushed the deliveries, moves and counts out of sight.
 */
export const CHANGE_TABS = [
  { id: 'all', label: 'All', kinds: null },
  { id: 'in', label: 'Stock in', kinds: ['goods_in', 'add', 'opening'] },
  { id: 'out', label: 'Dispatched', kinds: ['despatch', 'despatch_undo'] },
  { id: 'moves', label: 'Moves', kinds: ['move'] },
  { id: 'counts', label: 'Counts and corrections', kinds: ['count', 'remove', 'damage', 'damage_restock'] },
]
const CHANGES_PAGE = 30

export function ChangesPanel({ productId, location, reloadKey, showProduct = false, onOpenProduct, title = 'Changes' }) {
  const [tab, setTab] = useState('all')
  const [rows, setRows] = useState(null)
  const [more, setMore] = useState(false)
  const [busy, setBusy] = useState(false)
  const [failed, setFailed] = useState(false)
  const kinds = CHANGE_TABS.find(t => t.id === tab)?.kinds || undefined
  useEffect(() => {
    let live = true
    setRows(null); setMore(false); setFailed(false)
    loadMovements({ productId, location, kinds, limit: CHANGES_PAGE })
      .then(r => { if (live) { setRows(r); setMore(r.length === CHANGES_PAGE) } })
      .catch(() => { if (live) { setRows([]); setFailed(true) } })
    return () => { live = false }
  }, [tab, productId, location, reloadKey]) // eslint-disable-line react-hooks/exhaustive-deps
  const viewMore = async () => {
    setBusy(true)
    try {
      const next = await loadMovements({ productId, location, kinds, limit: CHANGES_PAGE, offset: rows.length })
      const seen = new Set(rows.map(m => m.id))
      setRows([...rows, ...next.filter(m => !seen.has(m.id))])
      setMore(next.length === CHANGES_PAGE)
    } catch { setFailed(true) }
    finally { setBusy(false) }
  }
  const oldest = rows?.length ? rows[rows.length - 1].at : null
  return (
    <div data-changes>
      <h3 className="title-case text-xs font-semibold text-ink/50 mb-2">{title}</h3>
      <div className="overflow-x-auto max-w-full -mx-1 px-1 mb-2.5">
        <SegmentedControl label="Show" value={tab} onChange={setTab} items={CHANGE_TABS.map(t => ({ id: t.id, label: t.label }))} />
      </div>
      {rows == null ? <div className="text-sm text-ink/45">Loading…</div>
        : failed && !rows.length ? <div className="text-sm text-loss">Couldn’t load the changes. Try again.</div>
        : !rows.length ? <div className="text-sm text-ink/45">{tab === 'all' ? 'Nothing yet.' : 'Nothing of this kind yet.'}</div>
        : <MovementList rows={rows} showProduct={showProduct} onOpenProduct={onOpenProduct} />}
      {rows?.length > 0 && (
        <div className="flex items-center justify-between gap-3 mt-2.5 flex-wrap">
          <div className="text-xs text-ink/50" data-changes-count>
            {rows.length} shown{oldest ? `, back to ${dayName(String(oldest).slice(0, 10))}` : ''}{!more ? ' — that is all of them' : ''}
          </div>
          {more && <button className="btn btn-secondary btn-sm" disabled={busy} onClick={viewMore} data-view-more>{busy ? 'Loading…' : 'View more'}</button>}
        </div>
      )}
      {failed && rows?.length > 0 && <div className="text-xs text-loss mt-1.5">Couldn’t load more. Try again.</div>}
    </div>
  )
}

export function MovementList({ rows, showProduct = false, onOpenProduct }) {
  if (!rows.length) return <div className="text-sm text-ink/45">Nothing yet.</div>
  return (
    <div className="border border-rule rounded-[6px] divide-y divide-rule/70 bg-white">
      {rows.map(m => (
        <div key={m.id} className="px-3 py-2.5 flex items-start gap-3 text-sm">
          <div className="min-w-0 flex-1">
            {showProduct && m.product && (
              <button className="text-ink font-medium hover:underline text-left" onClick={() => onOpenProduct?.(m.product.id)}>{m.product.name}</button>
            )}
            <div className={showProduct ? 'text-xs text-ink/60' : 'text-ink/80'}>
              {MOVEMENT_LABEL[m.kind] || m.kind}{m.location ? ` · ${m.location}` : ' · no shelf'}{m.reason && m.reason !== 'Opening count' && m.reason !== 'Counted' ? ` · ${m.reason}` : ''}
            </div>
            <div className="text-xs text-ink/45">{[m.ref, m.note, m.by_name, when(m.at)].filter(Boolean).join(' · ')}</div>
          </div>
          <div className={`tabular-nums font-semibold shrink-0 ${m.qty < 0 ? 'text-loss' : 'text-gain'}`}>{m.qty > 0 ? '+' : ''}{fmtUnits(m.qty)}</div>
        </div>
      ))}
    </div>
  )
}

// ── Shelves ──────────────────────────────────────────────────────────────────

function ShelvesView({ locations, products, onOpenShelf, onOpenProduct }) {
  const [aisle, setAisle] = useState('A')
  const [go, setGo] = useState('')
  const [only, setOnly] = useState('all')
  // What's on each shelf
  const contents = useMemo(() => {
    const m = new Map()
    for (const p of products) for (const l of p.locations || []) {
      if (!m.has(l.code)) m.set(l.code, [])
      m.get(l.code).push({ id: p.id, name: p.name, code: p.code, qty: l.qty })
    }
    return m
  }, [products])
  const inAisle = locations.filter(l => parseLocation(l.code)?.aisle === aisle)
    .filter(l => only === 'all' || (only === 'pick' ? l.pickable : !l.pickable))
  const bays = Array.from({ length: baysIn(aisle) }, (_, i) => i + 1)
  const perAisle = Object.fromEntries(AISLES.map(a => [a, locations.filter(l => l.code.startsWith(a + '-')).length]))
  const clean = cleanLocation(go)

  return (
    <div>
      <div className="flex gap-2 flex-wrap items-end mb-4">
        <div className="flex-1 min-w-[200px] max-w-xs">
          <label className="label" htmlFor="go-shelf">Go to a shelf</label>
          <div className="flex gap-2">
            <input id="go-shelf" className="input uppercase tabular-nums" value={go} onChange={e => setGo(e.target.value)} placeholder="e.g. D-11-2-4"
              onKeyDown={e => { if (e.key === 'Enter' && clean) onOpenShelf(clean) }} />
            <button className="btn btn-secondary" disabled={!clean} onClick={() => onOpenShelf(clean)}>Open</button>
          </div>
        </div>
        <select className="input w-auto" value={only} onChange={e => setOnly(e.target.value)} aria-label="Which shelves">
          <option value="all">All shelves</option><option value="pick">Pick shelves</option><option value="overflow">Overflow</option>
        </select>
      </div>
      <div className="flex gap-1.5 flex-wrap mb-4">
        {AISLES.map(a => (
          <button key={a} onClick={() => setAisle(a)}
            className={`w-12 h-12 rounded-[6px] border text-lg font-semibold ${aisle === a ? 'bg-royal-500 border-royal-500 text-white' : 'bg-white border-rule text-ink hover:border-royal-300'}`}>
            {a}<span className={`block text-[10px] font-normal -mt-1 ${aisle === a ? 'text-white/70' : 'text-ink/40'}`}>{perAisle[a]}</span>
          </button>
        ))}
      </div>
      <div className="space-y-4">
        {bays.map(bay => {
          const here = inAisle.filter(l => parseLocation(l.code).bay === bay).sort(byLocation)
          if (!here.length) return null
          return (
            <section key={bay}>
              <h2 className="text-xs font-semibold text-ink/50 mb-1.5">Aisle {aisle} · Bay {bay}</h2>
              <div className="border border-rule rounded-[6px] divide-y divide-rule/70 bg-white">
                {here.map(l => {
                  const c = contents.get(l.code) || []
                  const pl = parseLocation(l.code)
                  return (
                    <button key={l.code} className="w-full text-left px-3 py-2.5 flex items-start gap-3 hover:bg-sky/20" onClick={() => onOpenShelf(l.code)}>
                      <div className="w-[92px] shrink-0">
                        <div className="font-semibold tabular-nums text-ink">{l.code}</div>
                        <div className="text-[11px] text-ink/45">{shelfLabel(pl.shelf)} · sect. {pl.section}</div>
                      </div>
                      <div className="min-w-0 flex-1 text-sm">
                        {c.length ? c.map(x => (
                          <div key={x.id} className="flex justify-between gap-2"><span className="truncate text-ink/80">{x.name}</span><span className={`tabular-nums shrink-0 ${x.qty < 0 ? 'text-loss' : ''}`}>{fmtUnits(x.qty)}</span></div>
                        )) : <span className="text-ink/40">Empty</span>}
                      </div>
                      <PickBadge pickable={l.pickable} />
                    </button>
                  )
                })}
              </div>
            </section>
          )
        })}
        {!inAisle.length && <EmptyState icon="box" title={`Nothing recorded in aisle ${aisle}`} sub="Shelves appear here once stock is put on them." />}
      </div>
    </div>
  )
}

function ShelfDrawer({ code, me, people, office, canEdit, locations, products, showToast, onClose, onRefresh, onOpenProduct, onChange, onDamage, onCount }) {
  const loc = locations.find(l => l.code === code)
  const pl = parseLocation(code)
  const here = products.flatMap(p => (p.locations || []).filter(l => l.code === code).map(l => ({ p, qty: l.qty })))
  const [who, setWho] = useWho(me, people, office)
  const [busy, setBusy] = useState(false)
  const [note, setNote] = useState(loc?.note || '')

  const setPickable = async (pickable) => {
    if (!who) { showToast?.('Choose your name first', 'error'); return }
    setBusy(true)
    try { await invSaveLocation({ code, pickable, note, by: who }); showToast?.(`${code} is now ${pickable ? 'a pick shelf' : 'overflow'}`); onRefresh?.() }
    catch (e) { showToast?.(e.message, 'error') } finally { setBusy(false) }
  }

  return (
    <Drawer title={code} description={pl ? `Aisle ${pl.aisle} · Bay ${pl.bay} · ${shelfLabel(pl.shelf)} · Section ${pl.section}` : ''} onClose={onClose}
      footer={canEdit && (
        <div className="grid grid-cols-2 gap-2">
          <button className="btn btn-secondary justify-center py-3 sm:py-2" onClick={onCount}><Icon name="check" size={15} /> Count this shelf</button>
          <button className="btn btn-primary justify-center py-3 sm:py-2" onClick={() => onChange({ mode: 'add', from: code })}><Icon name="plus" size={15} /> Put stock here</button>
        </div>
      )}>
      <div className="space-y-5">
        <div className="flex items-center gap-2">
          {loc ? <PickBadge pickable={loc.pickable} /> : <StatusBadge tone="quiet">Not used yet</StatusBadge>}
          {loc?.updated_by && <span className="text-xs text-ink/45">last changed by {loc.updated_by}</span>}
        </div>
        <section>
          <h3 className="title-case text-xs font-semibold text-ink/50 mb-2">On this shelf</h3>
          <div className="border border-rule rounded-[6px] divide-y divide-rule/70 bg-white">
            {here.map(({ p, qty }) => (
              <div key={p.id} className="px-3 py-2.5 flex items-center gap-2">
                <button className="text-left min-w-0 flex-1" onClick={() => onOpenProduct(p.id)}>
                  <div className="text-sm text-ink truncate">{p.name}</div>
                  <div><Sku code={p.code} /></div>
                </button>
                <span className={`tabular-nums font-semibold ${qty < 0 ? 'text-loss' : ''}`}>{fmtUnits(qty)}</span>
                {canEdit && qty > 0 && <button className="btn btn-secondary btn-xs" onClick={() => onChange({ mode: 'move', product: p, from: code })}>Move</button>}
                {canEdit && qty > 0 && <button className="btn btn-ghost btn-xs text-loss" onClick={() => onDamage(p)}>Damaged</button>}
              </div>
            ))}
            {!here.length && <div className="px-3 py-2.5 text-sm text-ink/45">Empty.</div>}
          </div>
        </section>
        {canEdit && (
          <section className="space-y-3">
            <h3 className="text-xs font-semibold text-ink/50">This shelf</h3>
            <div><label className="label" htmlFor="sh-note">Note</label><input id="sh-note" className="input" value={note} onChange={e => setNote(e.target.value)} placeholder="e.g. top shelf, needs the ladder" /></div>
            <WhoSelect people={people} value={who} onChange={setWho} office={office} me={me} />
            <div className="grid grid-cols-2 gap-2">
              <button className={`btn justify-center py-3 sm:py-2 ${loc?.pickable ? 'btn-primary' : 'btn-secondary'}`} disabled={busy} onClick={() => setPickable(true)}>Pick shelf</button>
              <button className={`btn justify-center py-3 sm:py-2 ${loc && !loc.pickable ? 'btn-primary' : 'btn-secondary'}`} disabled={busy} onClick={() => setPickable(false)}>Overflow</button>
            </div>
            <div className="text-xs text-ink/45">Pick shelves are where orders are picked from; overflow holds extra stock. When a pick shelf runs low, a task asks for it to be topped up from overflow.</div>
          </section>
        )}
        <section>
          <ChangesPanel location={code} reloadKey={here.length} showProduct onOpenProduct={onOpenProduct} />
        </section>
      </div>
    </Drawer>
  )
}

// ── Close of day: what went out ──────────────────────────────────────────────

function DespatchedView({ onOpenProduct }) {
  const today = todayLondon()
  const RANGES = { today: [today, today], yesterday: [addDays(today, -1), addDays(today, -1)], week: [addDays(today, -6), today], month: [addDays(today, -29), today] }
  const [range, setRange] = useState('today')
  const [rows, setRows] = useState(null)
  useEffect(() => { setRows(null); loadDespatchDays(...RANGES[range]).then(setRows).catch(() => setRows([])) }, [range]) // eslint-disable-line react-hooks/exhaustive-deps
  const days = useMemo(() => {
    const m = new Map()
    for (const r of rows || []) { if (!m.has(r.day)) m.set(r.day, []); m.get(r.day).push(r) }
    return [...m.entries()]
  }, [rows])
  return (
    <div>
      <div className="overflow-x-auto max-w-full -mx-1 px-1 mb-4">
        <SegmentedControl label="When" value={range} onChange={setRange}
          items={[{ id: 'today', label: 'Today' }, { id: 'yesterday', label: 'Yesterday' }, { id: 'week', label: '7 days' }, { id: 'month', label: '30 days' }]} />
      </div>
      {rows == null ? <div className="text-sm text-ink/45">Loading…</div> : !days.length ? (
        <EmptyState icon="printer" title="Nothing despatched" sub="Units come off the shelves when their labels are marked dispatched — usually when the day is closed." />
      ) : (
        <div className="space-y-5">
          {days.map(([day, list]) => (
            <section key={day}>
              <h2 className="title-case text-sm font-semibold text-ink mb-1.5">{dayName(day)} <span className="text-ink/45 font-normal">· {fmtUnits(list.reduce((s, r) => s + num(r.units), 0))} units</span></h2>
              <div className="table-shell overflow-x-auto">
                <table className="data-table">
                  <thead><tr><th>Product</th><th className="text-right">Units</th><th className="text-right">Orders</th></tr></thead>
                  <tbody>
                    {list.map(r => (
                      <tr key={r.product_id} className="cursor-pointer" onClick={() => onOpenProduct(r.product_id)}>
                        <td><div className="text-ink">{r.name}</div><div className="text-xs text-ink/45 tabular-nums">{r.code}{num(r.replacements) ? ` · ${fmtUnits(r.replacements)} replacements` : ''}</div></td>
                        <td className="text-right tabular-nums font-semibold">{fmtUnits(r.units)}</td>
                        <td className="text-right tabular-nums text-ink/60">{r.orders}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </section>
          ))}
        </div>
      )}
    </div>
  )
}

// ── Every change ─────────────────────────────────────────────────────────────

const KIND_GROUPS = {
  all: null,
  manual: ['add', 'remove', 'count', 'damage', 'damage_restock'],
  moves: ['move'],
  goods_in: ['goods_in'],
  despatch: ['despatch', 'despatch_undo'],
}

const HISTORY_PAGE = 300

function HistoryView({ products, onOpenProduct }) {
  const [kind, setKind] = useState('manual')
  const [rows, setRows] = useState(null)
  const [q, setQ] = useState('')
  const [who, setWho] = useState('')
  const [more, setMore] = useState(false)
  const [busy, setBusy] = useState(false)
  useEffect(() => {
    let live = true
    setRows(null); setMore(false)
    loadMovements({ kinds: KIND_GROUPS[kind], limit: HISTORY_PAGE }).then(r => { if (live) { setRows(r); setMore(r.length === HISTORY_PAGE) } }).catch(() => { if (live) setRows([]) })
    return () => { live = false }
  }, [kind])
  // v2.91.0: "View more" keeps going back — the search and the "who" filter work over everything loaded so far
  const viewMore = async () => {
    setBusy(true)
    try {
      const next = await loadMovements({ kinds: KIND_GROUPS[kind], limit: HISTORY_PAGE, offset: rows.length })
      const seen = new Set(rows.map(m => m.id))
      setRows([...rows, ...next.filter(m => !seen.has(m.id))])
      setMore(next.length === HISTORY_PAGE)
    } catch { /* the button stays: try again */ }
    finally { setBusy(false) }
  }
  const names = [...new Set((rows || []).map(m => m.by_name).filter(Boolean))].sort()
  const shown = smartFilter((rows || []).filter(m => !who || m.by_name === who), q,
    m => hay(m.product?.name, m.product?.code, m.location, m.reason, m.note, m.by_name, m.ref), { keepOrder: true, closest: false })
  return (
    <div>
      <div className="flex gap-3 flex-wrap items-center justify-between mb-4">
        <div className="overflow-x-auto max-w-full -mx-1 px-1">
          <SegmentedControl label="Show" value={kind} onChange={setKind}
            items={[{ id: 'manual', label: 'By hand' }, { id: 'moves', label: 'Moves' }, { id: 'goods_in', label: 'Goods in' }, { id: 'despatch', label: 'Despatched' }, { id: 'all', label: 'Everything' }]} />
        </div>
        <div className="flex gap-2 w-full sm:w-auto">
          <select className="input w-auto" value={who} onChange={e => setWho(e.target.value)} aria-label="Who">
            <option value="">Everyone</option>
            {names.map(n => <option key={n} value={n}>{n}</option>)}
          </select>
          <SearchInput value={q} onChange={e => setQ(e.target.value)} placeholder="Product, shelf or reason" className="flex-1 sm:w-64" />
        </div>
      </div>
      <div className="text-xs text-ink/50 mb-3">Every change is kept with who did it and when, and can’t be edited or deleted.</div>
      {rows == null ? <div className="text-sm text-ink/45">Loading…</div> : <MovementList rows={shown} showProduct onOpenProduct={onOpenProduct} />}
      {rows?.length > 0 && (
        <div className="flex items-center justify-between gap-3 mt-3 flex-wrap">
          <div className="text-xs text-ink/50">
            {rows.length} changes loaded, back to {dayName(String(rows[rows.length - 1].at).slice(0, 10))}{!more ? ' — that is all of them' : ''}
            {shown.length !== rows.length ? ` · ${shown.length} match` : ''}
          </div>
          {more && <button className="btn btn-secondary btn-sm" disabled={busy} onClick={viewMore}>{busy ? 'Loading…' : 'View more'}</button>}
        </div>
      )}
    </div>
  )
}
