import { sortKey, guessUnits, normRef, splitPrime, helmClashMap } from './dispatch'
import { supabase } from './supabase'
import { DEFAULT_CARRIERS, DEFAULT_PACKAGING, DEFAULT_ROUTING_RULES } from './defaults'
import { runningForPlan } from './overheads'

// ── Settings ──────────────────────────────────────────────────────────────────

export async function loadSettings() {
  const { data, error } = await supabase
    .from('settings')
    .select('*')
    .eq('key', 'app_settings')
    .single()

  if (error || !data) {
    // Warehouse-only people can't read cost settings — just the dispatch part
    let dispatch
    try { const r = await supabase.rpc('dispatch_settings'); dispatch = r.data || undefined } catch { /* defaults */ }
    return {
      carriers: DEFAULT_CARRIERS,
      packaging: DEFAULT_PACKAGING,
      routingRules: DEFAULT_ROUTING_RULES,
      ...(dispatch && Object.keys(dispatch).length ? { dispatch } : {}),
    }
  }
  return data.value
}

export async function saveSettings(settings, expectedUpdatedAt) {
  if (expectedUpdatedAt) {
    const { data, error } = await supabase.from('settings').update({ value: settings })
      .eq('key', 'app_settings').eq('updated_at', expectedUpdatedAt).select().maybeSingle()
    if (error) throw error
    if (!data) {
      const { data: latest } = await supabase.from('settings').select('*').eq('key', 'app_settings').maybeSingle()
      throw new EditConflict(latest)
    }
    return data
  }
  const { data, error } = await supabase.from('settings')
    .upsert({ key: 'app_settings', value: settings }, { onConflict: 'key' }).select().maybeSingle()
  if (error) throw error
  return data
}

export async function loadSettingsRow() {
  const { data } = await supabase.from('settings').select('updated_at').eq('key', 'app_settings').maybeSingle()
  return data
}


// ── Reports: sales ledger ──────────────────────────────────────────────────────
export async function loadSalesReport(from, to, group = 'month', channel = null) {
  const { data, error } = await supabase.rpc('report_sales', { p_from: from, p_to: to, p_group: group, p_channel: channel })
  if (error) throw error
  return data || []
}
/** Every sale / refund in the dates with its listing, the parcels HELM booked per order, and Amazon's other charges */
export async function loadPlLines(from, to, channel = null) {
  const { data, error } = await supabase.rpc('report_pl_lines', { p_from: from, p_to: to, p_channel: channel })
  if (error) throw error
  return data || { lines: [], parcels: {}, amazon_charges: 0 }
}
/**
 * More to cost shipping with (migration 119): the portal's own labels HELM does not know about, the weight of orders
 * that have no listing, and how each listing and quantity has really shipped. Never stops the P&L: without it the
 * figures are worked out as they were before.
 */
/** Finance → Checks (migration 120): what does not add up, counted and listed. Admins only, read-only */
export async function loadChecks(from = '2026-08-01') {
  const { data, error } = await supabase.rpc('report_checks', { p_from: from })
  if (error) throw error
  return data || { checks: [] }
}
/** eBay and TikTok listings as they would be set up (migration 122) — a proposal to review; nothing is created */
export async function loadListingProposals() {
  const { data, error } = await supabase.rpc('report_channel_listing_proposals')
  if (error) throw error
  return data || { rows: [] }
}
export async function loadPlShip(from, to, channel = null) {
  const { data, error } = await supabase.rpc('report_pl_ship', { p_from: from, p_to: to, p_channel: channel })
  if (error) throw error
  return data || {}
}
/** v2.109.0 — each order's postcode district ({ ref: 'AB51' }) for the carriers' remote zones: the Amazon report's, else HELM's, else the label's */
export async function loadOrderDistricts(from, to) {
  const { data, error } = await supabase.rpc('report_order_districts', { p_from: from, p_to: to })
  if (error) throw error
  return data || {}
}
/** v2.109.0 — keep the districts of an Amazon report's orders ({ ref: district }); returns how many were saved */
export async function saveOrderDistricts(map) {
  if (!map || !Object.keys(map).length) return 0
  const { data, error } = await supabase.rpc('order_districts_save', { p: map })
  if (error) throw error
  return data || 0
}
/** v2.109.0 — the open HELM orders to remote postcodes with the cheapest active carrier for each (offshore-check edge
 *  function, the same engine as the ClickUp alert). £ figures only come back for people who see costs. */
export async function loadOffshoreOrders() {
  const { data, error } = await supabase.functions.invoke('offshore-check', { body: { view: true } })
  if (error) { let msg = error.message; try { msg = (await error.context?.json())?.error || msg } catch { /* keep */ } throw new Error(msg) }
  if (!data?.ok) throw new Error(data?.error || 'Could not load the orders')
  return data
}
/** v2.109.0 — the courier changes made in HELM from the portal in the last 14 days */
export const loadHelmCourierChanges = () => rpc('helm_courier_recent')
/** v2.109.0 — set an open order's courier service in HELM (helm-courier edge function). Returns { ok, error? } */
export async function setHelmCourier(orderId, serviceId, ref) {
  const { data, error } = await supabase.functions.invoke('helm-courier', { body: { order_id: orderId, courier_service_id: serviceId, ref } })
  if (error) { let msg = error.message; try { msg = (await error.context?.json())?.error || msg } catch { /* keep */ } return { ok: false, error: msg } }
  return data || { ok: false, error: 'No answer' }
}
/** Stock on hand at a date, by where it came from, and the pre-live stock section (people who see costs). */
export async function loadStockReport(date = null) {
  const { data, error } = await supabase.rpc('report_stock', { p_date: date })
  if (error) throw error
  return data
}
/** What the P&L holds outside any one order, by day: other charges and credits (by channel), replacements, stock losses (admins) */
export async function loadPlDays(from, to, channel = null) {
  const { data, error } = await supabase.rpc('report_pl_days', { p_from: from, p_to: to, p_channel: channel })
  if (error) throw error
  return data || { charges: [], replacements: [], losses: [] }
}
/** The orders open in HELM right now — not despatched yet — as P&L lines dated today, every figure an estimate (admins) */
export async function loadPlOpen(channel = null) {
  const { data, error } = await supabase.rpc('report_pl_open', { p_channel: channel })
  if (error) throw error
  return data || { lines: [], orders: 0 }
}
/** HELM's order tags for the orders despatched from..to: { tagged: { order ref: [tags] }, known_from, names } (admins) */
export async function loadOrderTags(from, to, channel = null) {
  const { data, error } = await supabase.rpc('report_order_tags', { p_from: from, p_to: to, p_channel: channel })
  if (error) throw error
  return data || { tagged: {}, known_from: null, names: [] }
}
/** Finance → Uploads: the log of report uploads, and how far each channel's report reaches (admins) */
export async function loadReportUploads() {
  const { data, error } = await supabase.rpc('report_uploads_list')
  if (error) throw error
  return data || { uploads: [], covered: [] }
}
/** Add an upload to the log. Never stops an import: the lines are already in when this is called. */
export async function logReportUpload({ source, file, from, to, lines, added, by }) {
  const { error } = await supabase.rpc('report_upload_log', { p_source: source, p_file: file || null, p_from: from || null, p_to: to || null, p_lines: lines || 0, p_new: added || 0, p_by: by || null })
  return !error
}
/** Re-run the costing now (admins): after a report upload, so the P&L's cost of goods sold includes the new sales. */
export async function refreshCosting() {
  const { data, error } = await supabase.rpc('cost_refresh')
  if (error) throw error
  return data
}
/** Amazon transaction report lines, in batches; returns { new, lines } */
export async function importAmazonSales(lines, by, onProgress) {
  let added = 0
  for (let i = 0; i < lines.length; i += 1000) {
    const { data, error } = await supabase.rpc('sales_import_amazon', { p_rows: lines.slice(i, i + 1000), p_by: by })
    if (error) throw error
    added += data?.new || 0
    onProgress?.(Math.min(lines.length, i + 1000))
  }
  return { new: added, lines: lines.length }
}
/** eBay or TikTok report lines (source 'ebay_report' | 'tiktok_report'), in batches; returns { new, lines } */
export async function importReportSales(source, lines, by, onProgress) {
  if (source === 'amazon_report') return importAmazonSales(lines, by, onProgress)
  let added = 0
  for (let i = 0; i < lines.length; i += 1000) {
    const { data, error } = await supabase.rpc('sales_import_report', { p_source: source, p_rows: lines.slice(i, i + 1000), p_by: by })
    if (error) throw error
    added += data?.new || 0
    onProgress?.(Math.min(lines.length, i + 1000))
  }
  return { new: added, lines: lines.length }
}

// ── Launch board ───────────────────────────────────────────────────────────────
// Approved listings that aren't live yet, and where their stock is (worked out by the database)
export async function loadLaunchBoard() {
  const { data, error } = await supabase.rpc('listing_launch_board')
  if (error) throw error
  return data || []
}

// ── Dated cost versions ────────────────────────────────────────────────────────
// Each saved change to a cost is a version with the date it applies from; the P&L
// uses the version in force on each order's date, so a change never rewrites the past.
export async function loadCostVersions(kind) {
  const { data, error } = await supabase.from('cost_versions').select('*').eq('kind', kind)
    .order('effective_from', { ascending: false }).order('created_at', { ascending: false })
  if (error) throw error
  return data || []
}

export async function addCostVersions(rows) {
  if (!rows.length) return []
  const { data, error } = await supabase.from('cost_versions').insert(rows).select()
  if (error) throw error
  return data || []
}

/** Move the date a version applies from (admin only — the database checks). Logged on the version. */
export async function setCostVersionDate(version, date, by) {
  const history = [...(version.history || []), { at: new Date().toISOString(), by, from: version.effective_from, to: date }]
  const { data, error } = await supabase.from('cost_versions').update({ effective_from: date, history })
    .eq('id', version.id).select().maybeSingle()
  if (error) throw error
  return data
}

// ── Activity log ───────────────────────────────────────────────────────────────

/** Records what happened. Never blocks or fails the action it describes. */
export async function logActivity(entry) {
  try { await supabase.from('activity_log').insert(entry) } catch { /* the log must never break the work */ }
}

export async function loadActivity({ entityId, limit = 200 } = {}) {
  let q = supabase.from('activity_log').select('*').order('at', { ascending: false }).limit(limit)
  if (entityId) q = q.eq('entity_id', String(entityId))
  const { data, error } = await q
  if (error) return []
  return data || []
}

// ── Saved Products ─────────────────────────────────────────────────────────────

export async function loadProducts() {
  const { data, error } = await supabase
    .from('saved_products')
    .select('*')
    .order('created_at', { ascending: false })
  if (error) throw error
  return data || []
}

export async function saveProduct(product) {
  const { data, error } = await supabase
    .from('saved_products')
    .insert({ name: product.name, data: product })
    .select()
    .single()
  if (error) throw error
  return data
}

/** Raised when someone else saved the same thing after you opened it. */
export class EditConflict extends Error {
  constructor(latest) { super('Changed by someone else while you were editing'); this.conflict = true; this.latest = latest }
}

/**
 * Saves a listing. Pass the updated_at you loaded it with, and the save is
 * refused if anyone has saved it since — instead of silently overwriting them.
 */
export async function updateProduct(id, product, expectedUpdatedAt) {
  let q = supabase.from('saved_products').update({ name: product.name, data: product }).eq('id', id)
  if (expectedUpdatedAt) q = q.eq('updated_at', expectedUpdatedAt)
  const { data, error } = await q.select().maybeSingle()
  if (error) throw error
  if (!data && expectedUpdatedAt) {
    const { data: latest } = await supabase.from('saved_products').select('*').eq('id', id).maybeSingle()
    throw new EditConflict(latest)
  }
  return data
}

export async function deleteProduct(id) {
  const { error } = await supabase
    .from('saved_products')
    .delete()
    .eq('id', id)
  if (error) throw error
}

// ── Overheads ──────────────────────────────────────────────────────────────────
// v2.82.0: overheads are dated and live in their own tables (migration 104); every figure is worked out by the
// database, by days. The undated list in settings ('overheads') is no longer read.

/** The Overheads page: every overhead, its amounts and history, and what each costs between two dates. */
export async function loadOverheadsList(from = null, to = null) {
  const { data, error } = await supabase.rpc('overheads_list', { p_from: from, p_to: to })
  if (error) throw error
  return data || { items: [], total: 0, running_monthly: 0, by_category: {} }
}
/** What Build a Month starts from: the overheads running today (empty for people without the Overheads page). */
export async function loadOverheads() {
  try { return runningForPlan((await loadOverheadsList()).items || []) } catch { return [] }
}
const overheadCall = async (fn, args) => {
  const { data, error } = await supabase.rpc(fn, args)
  if (error) throw error
  return data
}
export const saveOverhead = (p) => overheadCall('overhead_save', { p })
// p_monthly is the amount for whatever frequency is given (the name is kept from v2.82.0); every null = keep the frequency
export const setOverheadAmount = (id, from, amount, every = null) => overheadCall('overhead_set_amount', { p_id: id, p_from: from, p_monthly: amount, p_every: every })
export const removeOverheadAmount = (amountId) => overheadCall('overhead_remove_amount', { p_amount_id: amountId })
/** How much of this overhead is a cost of fulfilment, 0 to 100, FROM a date (migrations 127 and 128). Earlier days keep
 *  the share they had. Logged in its history. */
export const setOverheadFulfilment = (id, share, from) => overheadCall('overhead_set_fulfilment', { p_id: id, p_share: share, p_from: from || null })
/** Take out a dated share entered by mistake. */
export const removeOverheadFulfilment = (rowId) => overheadCall('overhead_remove_fulfilment', { p_row_id: rowId })
export const endOverhead = (id, end) => overheadCall('overhead_end', { p_id: id, p_end: end })
export const removeOverhead = (id, reason) => overheadCall('overhead_remove', { p_id: id, p_reason: reason || null })
/** The P&L: overheads between two dates as a total and by category (no names). Null when this person may not see it. */
export async function loadOverheadsForPl(from, to) {
  const { data, error } = await supabase.rpc('overheads_for_pl', { p_from: from, p_to: to })
  if (error) return null
  return data
}

// ── Months ─────────────────────────────────────────────────────────────────────

export async function loadMonths() {
  const { data, error } = await supabase
    .from('months')
    .select('*')
    .order('created_at', { ascending: false })
  if (error) throw error
  return data || []
}

export async function saveMonth(month) {
  const { data, error } = await supabase
    .from('months')
    .insert({ name: month.name, data: month })
    .select()
    .single()
  if (error) throw error
  return data
}

export async function updateMonth(id, month) {
  const { error } = await supabase
    .from('months')
    .update({ name: month.name, data: month })
    .eq('id', id)
  if (error) throw error
}

export async function deleteMonth(id) {
  const { error } = await supabase
    .from('months')
    .delete()
    .eq('id', id)
  if (error) throw error
}

// ── Live Products ──────────────────────────────────────────────────────────────

export async function loadLiveProducts() {
  const { data, error } = await supabase
    .from('live_products')
    .select('*')
    .order('went_live_at', { ascending: false })
  if (error) return []   // table may not exist yet — don't break the app
  return data || []
}

export async function pushProductLive(savedProductId) {
  const { data, error } = await supabase
    .from('live_products')
    .insert({ saved_product_id: savedProductId, status: 'live', went_live_at: new Date().toISOString() })
    .select()
    .single()
  if (error) throw error
  return data
}

export async function updateLiveProductStatus(id, status) {
  const { error } = await supabase
    .from('live_products')
    .update({ status })
    .eq('id', id)
  if (error) throw error
}

export async function removeLiveProduct(id) {
  const { error } = await supabase
    .from('live_products')
    .delete()
    .eq('id', id)
  if (error) throw error
}

// ── Price History ──────────────────────────────────────────────────────────────

export async function loadPriceHistory() {
  const { data, error } = await supabase
    .from('price_history')
    .select('*')
    .order('changed_at', { ascending: false })
    .limit(1000)
  if (error) return []   // table may not exist yet
  return data || []
}

export async function logPriceChange(entry) {
  const { data, error } = await supabase
    .from('price_history')
    .insert(entry)
    .select()
    .single()
  if (error) return null // never block a price change because logging failed
  return data
}

// ── Cost History ───────────────────────────────────────────────────────────────

export async function loadCostHistory() {
  const { data, error } = await supabase
    .from('cost_history')
    .select('*')
    .order('changed_at', { ascending: false })
    .limit(1000)
  if (error) return []
  return data || []
}

export async function logCostChange(entry) {
  const { data, error } = await supabase
    .from('cost_history')
    .insert(entry)
    .select()
    .single()
  if (error) return null
  return data
}

// ── Products (parent products) ──────────────────────────────────────────────

export async function loadStockItems() {
  const { data, error } = await supabase
    .from('stock_items')
    .select('*')
    .order('name', { ascending: true })
  if (error) return []
  return data || []
}

export async function saveStockItem(item) {
  const { data, error } = await supabase
    .from('stock_items')
    .insert({ name: item.name, data: item })
    .select()
    .single()
  if (error) throw error
  return data
}

export async function updateStockItem(id, item, expectedUpdatedAt) {
  let q = supabase.from('stock_items').update({ name: item.name, data: item }).eq('id', id)
  if (expectedUpdatedAt) q = q.eq('updated_at', expectedUpdatedAt)
  const { data, error } = await q.select().maybeSingle()
  if (error) throw error
  if (!data && expectedUpdatedAt) {
    const { data: latest } = await supabase.from('stock_items').select('*').eq('id', id).maybeSingle()
    throw new EditConflict(latest)
  }
  return data
}

export async function deleteStockItem(id) {
  const { error } = await supabase.from('stock_items').delete().eq('id', id)
  if (error) throw error
}

// ── Profiles ───────────────────────────────────────────────────────────────────

export async function loadProfiles() {
  const { data, error } = await supabase.from('profiles').select('*')
  if (error) return []
  return data || []
}

export async function upsertProfile(id, displayName, role = 'member') {
  const { data, error } = await supabase
    .from('profiles')
    .upsert({ id, display_name: displayName, role }, { onConflict: 'id' })
    .select()
    .single()
  if (error) return null
  return data
}

// ── Suppliers & price lists ────────────────────────────────────────────────────

export async function loadSuppliers() {
  const { data, error } = await supabase.from('suppliers').select('*').order('name')
  if (error) return []
  return data || []
}

/** A company you pay: a stock supplier, a carrier, an agency, an accountant. */
export async function createSupplier(name, data) {
  const { data: row, error } = await supabase.from('suppliers').insert({ name, data }).select().single()
  if (error) throw error
  return row
}

export async function updateSupplier(id, data) {
  const { error } = await supabase.from('suppliers').update({ data }).eq('id', id)
  if (error) throw error
}

/** Loads every stored price-list line. Paged, since lists run to thousands of rows. */
export async function loadSupplierProducts() {
  const all = []
  const size = 1000
  for (let from = 0; ; from += size) {
    const { data, error } = await supabase
      .from('supplier_products')
      .select('id, supplier_id, supplier_sku, barcode, name, unit_cost, data, list_date')
      .range(from, from + size - 1)
    if (error) return all
    all.push(...(data || []))
    if (!data || data.length < size) break
  }
  return all
}

/** Upserts a parsed price list in batches, keyed on supplier + supplier SKU. */
export async function saveSupplierProducts(supplierId, rows, listDate, onProgress) {
  // The database refuses to update the same row twice in one statement
  const unique = [...new Map(rows.map(r => [r.sku.toLowerCase(), r])).values()]
  rows = unique
  const batch = 500
  for (let i = 0; i < rows.length; i += batch) {
    const chunk = rows.slice(i, i + batch).map(r => ({
      supplier_id: supplierId,
      supplier_sku: r.sku,
      barcode: r.barcode || null,
      name: r.name,
      unit_cost: r.unitCost,
      data: r.data,
      list_date: listDate,
      updated_at: new Date().toISOString(),
    }))
    const { error } = await supabase.from('supplier_products').upsert(chunk, { onConflict: 'supplier_id,supplier_sku' })
    if (error) throw error
    onProgress?.(Math.min(i + batch, rows.length), rows.length)
  }
}

export async function logPriceListImport(entry) {
  const { data, error } = await supabase.from('price_list_imports').insert(entry).select().single()
  if (error) return null
  return data
}

export async function loadPriceListImports() {
  const { data, error } = await supabase.from('price_list_imports').select('*').order('created_at', { ascending: false }).limit(50)
  if (error) return []
  return data || []
}

// ── Proposed changes ──────────────────────────────────────────────────────────

export async function loadProposedChanges() {
  const { data, error } = await supabase
    .from('proposed_changes').select('*')
    .order('created_at', { ascending: false }).limit(1000)
  if (error) return []
  return data || []
}

/**
 * Adds proposals, skipping any already raised — including ones you rejected,
 * so the same suggestion doesn't keep coming back.
 */
export async function addProposedChanges(list) {
  if (!list.length) return []
  const { data, error } = await supabase
    .from('proposed_changes')
    .upsert(list, { onConflict: 'dedupe_key', ignoreDuplicates: true })
    .select()
  if (error) throw error
  return data || []
}

export async function decideProposedChanges(ids, status, decidedBy) {
  const { error } = await supabase
    .from('proposed_changes')
    .update({ status, decided_by: decidedBy, decided_at: new Date().toISOString() })
    .in('id', ids)
  if (error) throw error
}

// ── Product hunter ─────────────────────────────────────────────────────────────

/**
 * Every row of a large table. The first page also says how many rows there
 * are, so the rest are fetched side by side rather than one after another.
 * A page that fails is left out, as the page-by-page version used to.
 */
/**
 * Every row a query matches, however many. The database hands back at most 1,000 rows at a time, so a bigger
 * answer used to be cut off without a word. The first page says how many there are; the rest come side by side,
 * so it's no slower than before for small answers. build(q) adds the filters and order to a fresh query.
 */
export async function allRows(table, columns, build, size = 1000) {
  const page = (i, opts) => build(supabase.from(table).select(columns, opts)).range(i * size, (i + 1) * size - 1)
  const first = await page(0, { count: 'exact' })
  if (first.error) return first
  const data = [...(first.data || [])]
  const total = first.count ?? data.length
  if (data.length < size || total <= size) return { data, error: null }
  const rest = await Promise.all(Array.from({ length: Math.ceil(total / size) - 1 }, (_, i) => page(i + 1)))
  const bad = rest.find(r => r.error)
  if (bad) return bad
  return { data: data.concat(...rest.map(r => r.data || [])), error: null }
}

async function loadAllPages(table, columns, orderBy, size = 1000) {
  const page = (i, opts) => supabase.from(table).select(columns, opts).order(orderBy).range(i * size, (i + 1) * size - 1)
  const first = await page(0, { count: 'exact' })
  if (first.error) return []
  const all = [...(first.data || [])]
  const total = first.count ?? all.length
  if (all.length < size || total <= size) return all
  const rest = await Promise.all(
    Array.from({ length: Math.ceil(total / size) - 1 }, (_, i) => page(i + 1).then(r => r.error ? [] : (r.data || []))))
  return all.concat(...rest)
}

export async function loadMarketListings() {
  return loadAllPages('market_listings', '*', 'asin')
}

export async function saveMarketListings(rows) {
  for (let i = 0; i < rows.length; i += 500) {
    const chunk = [...new Map(rows.slice(i, i + 500).map(r => [r.asin, r])).values()]
    const { error } = await supabase.from('market_listings').upsert(chunk, { onConflict: 'asin' })
    if (error) throw error
  }
}

export async function loadAsinMatches() {
  const { data, error } = await supabase.from('asin_matches').select('*')
  if (error) return []
  return data || []
}

export async function saveAsinMatch(entry) {
  const { data, error } = await supabase.from('asin_matches').upsert(entry, { onConflict: 'asin' }).select().single()
  if (error) throw error
  return data
}

export async function deleteAsinMatch(asin) {
  const { error } = await supabase.from('asin_matches').delete().eq('asin', asin)
  if (error) throw error
}

// ── Hunts ──────────────────────────────────────────────────────────────────────

export async function loadHunts() {
  const { data, error } = await supabase.from('hunts').select('*').order('created_at', { ascending: false })
  if (error) return []
  return data || []
}

export async function createHunt(hunt, items) {
  const { data, error } = await supabase.from('hunts').insert(hunt).select().single()
  if (error) throw error
  const rows = items.map(i => ({ ...i, hunt_id: data.id }))
  for (let k = 0; k < rows.length; k += 500) {
    const { error: e2 } = await supabase.from('hunt_items').insert(rows.slice(k, k + 500))
    if (e2) throw e2
  }
  return data
}

export async function updateHunt(id, patch) {
  const { error } = await supabase.from('hunts').update({ ...patch, updated_at: new Date().toISOString() }).eq('id', id)
  if (error) throw error
}

export async function loadHuntItems() {
  return loadAllPages('hunt_items', 'id, hunt_id, asin, disposition, reason, note, saved_product_id, decided_by, decided_at', 'id')
}

/** Updates many items at once; each keeps its own id. */
export async function updateHuntItems(ids, patch) {
  for (let k = 0; k < ids.length; k += 200) {
    const { error } = await supabase.from('hunt_items').update(patch).in('id', ids.slice(k, k + 200))
    if (error) throw error
  }
}

// ── Online supplier sync ───────────────────────────────────────────────────────

export async function loadSyncStatus() {
  const [st, runs] = await Promise.all([
    supabase.from('sync_state').select('supplier_id, state, updated_at'),
    supabase.from('sync_runs').select('*').order('finished_at', { ascending: false }).limit(60),
  ])
  return { states: st.data || [], runs: runs.data || [] }
}

/** Runs one chunk of a supplier's sync now. The scheduled job carries on from there. */
export async function triggerSupplierSync(supplierName) {
  const { data, error } = await supabase.functions.invoke('supplier-sync', {
    body: { supplier: supplierName, force: true },
  })
  if (error) throw error
  return data
}

// ── Catalogue slices ───────────────────────────────────────────────────────────
// The full supplier catalogue runs to tens of thousands of lines. The portal
// only ever needs the lines that match something specific, so it asks for those.

const CATALOGUE_COLS = 'id, supplier_id, supplier_sku, barcode, name, unit_cost, data, list_date'

async function inChunks(column, values, extra = (q) => q) {
  const out = []
  const list = [...new Set(values.filter(Boolean))]
  for (let i = 0; i < list.length; i += 150) {
    const { data, error } = await extra(supabase.from('supplier_products').select(CATALOGUE_COLS).in(column, list.slice(i, i + 150)))
    if (error) throw error
    out.push(...(data || []))
  }
  return out
}
const uniqueById = (rows) => [...new Map(rows.map(r => [r.id, r])).values()]

/** Catalogue lines for the products you stock — by supplier code and by barcode. */
export async function loadCatalogueForStock(stockItems) {
  const skus = stockItems.map(s => String(s.data?.supplierSku || '').trim()).filter(Boolean)
  const barcodes = stockItems.map(s => s.data?.barcode).filter(Boolean)
  const [bySku, byBarcode] = await Promise.all([inChunks('supplier_sku', skus), inChunks('barcode', barcodes)])
  return uniqueById([...bySku, ...byBarcode])
}

/** Catalogue lines a hunt could match: its barcodes, and its brands' products by name. */
export async function loadCatalogueForHunt(listings) {
  const barcodes = listings.flatMap(l => l.data?.barcodes || [])
  const brands = [...new Set(listings.map(l => String(l.brand || '').trim()).filter(b => b.length >= 3))]
  const byBarcode = await inChunks('barcode', barcodes)
  const byBrand = []
  for (const b of brands) {
    for (let from = 0; ; from += 1000) {
      const { data, error } = await supabase.from('supplier_products').select(CATALOGUE_COLS)
        .ilike('name', `%${b.replace(/[%_]/g, '')}%`).range(from, from + 999)
      if (error) throw error
      byBrand.push(...(data || []))
      if (!data || data.length < 1000) break
    }
  }
  return uniqueById([...byBarcode, ...byBrand])
}

export async function loadCatalogueStats() {
  const { data, error } = await supabase.rpc('supplier_catalogue_stats')
  if (error) return []
  return data || []
}

// ── People and access ──────────────────────────────────────────────────────────
// Creating accounts and changing access needs a privileged key, so it happens
// on the server. The portal only ever asks; the server checks you're an admin.

export async function adminUsers(payload) {
  const { data, error } = await supabase.functions.invoke('admin-users', { body: payload })
  if (error) {
    // The function's own message (e.g. "only the last admin") is in the response body
    const detail = await error.context?.json?.().catch(() => null)
    throw new Error(detail?.error || error.message || 'Could not reach the server')
  }
  if (data?.error) throw new Error(data.error)
  return data
}

// ── Purchase orders ────────────────────────────────────────────────────────────

export async function loadPurchaseOrders() {
  const [orders, items, issues] = await Promise.all([
    supabase.from('purchase_orders').select('*').order('created_at', { ascending: false }),
    supabase.from('purchase_order_items').select('*'),
    supabase.from('purchase_issues').select('*').order('reported_at', { ascending: false }),
  ])
  const byPo = {}
  ;(items.data || []).forEach(i => { (byPo[i.po_id] = byPo[i.po_id] || []).push(i) })
  return {
    orders: (orders.data || []).map(o => ({ ...o, items: byPo[o.id] || [] })),
    issues: issues.data || [],
  }
}

export async function nextPoNumber() {
  const { data, error } = await supabase.rpc('next_po_number')
  if (error) throw error
  return data
}

/** Saves an order and its lines together, so the two can't drift apart. */
export async function nextCreditNumber() {
  const { data, error } = await supabase.rpc('next_credit_number')
  if (error) throw error
  return data
}

/**
 * Saves an order and its lines in one database step (po_save): never half-saved, and every change to a live order
 * goes in its history. Received quantities aren't touched here — they only come from Goods In.
 */
export async function savePurchaseOrder(po, items, by = null) {
  const { items: _drop, ...row } = po
  const clean = items ? items.map(({ key: _k, po_id: _p, created_at: _c, qty_received: _q, ...i }) => i) : null
  const { data, error } = await supabase.rpc('po_save', { p_po: row, p_items: clean, p_by: by })
  if (error) throw error
  return data
}

/** Cancel an order, with the reason (a paid one is then flagged "Credit note awaited"). */
export async function cancelPurchaseOrder(id, reason, by = null) {
  const { data, error } = await supabase.rpc('po_cancel', { p_po: id, p_reason: reason, p_by: by })
  if (error) throw error
  return data
}

export async function updatePurchaseOrder(id, patch) {
  const { data, error } = await supabase.from('purchase_orders').update(patch).eq('id', id).select().single()
  if (error) throw error
  return data
}

export async function updatePoItem(id, patch) {
  const { data, error } = await supabase.from('purchase_order_items').update(patch).eq('id', id).select().single()
  if (error) throw error
  return data
}

export async function saveIssue(issue) {
  const { data, error } = await supabase.from('purchase_issues').upsert(issue).select().single()
  if (error) throw error
  return data
}

// Proformas and invoices live in a private store; links are short-lived
export async function uploadPurchaseDoc(file, poNumber, kind) {
  const safe = String(file.name || 'file').replace(/[^\w.\-]+/g, '_').slice(-60)
  const path = `${poNumber}/${kind}-${Date.now()}-${safe}`
  const { error } = await supabase.storage.from('purchase-docs').upload(path, file, { upsert: false })
  if (error) throw error
  return path
}

export async function purchaseDocUrl(path) {
  if (!path) return null
  const { data, error } = await supabase.storage.from('purchase-docs').createSignedUrl(path, 60 * 30)
  if (error) return null
  return data?.signedUrl || null
}

// ── Stock requests ────────────────────────────────────────────────────────────
// The warehouse asks for stock; the office orders it. Nothing here carries a price.

export async function loadStockRequests() {
  const [r, e, p] = await Promise.all([
    supabase.from('stock_requests').select('*').order('created_at', { ascending: false }),
    supabase.from('stock_request_events').select('*').order('at', { ascending: true }),
    supabase.rpc('request_progress'),
  ])
  if (r.error) throw r.error
  const events = {}
  ;(e.data || []).forEach(x => { (events[x.request_id] = events[x.request_id] || []).push(x) })
  const progress = {}
  ;(p.data || []).forEach(x => { progress[x.request_id] = x })
  return (r.data || []).map(x => ({ ...x, events: events[x.id] || [], progress: progress[x.id] || null }))
}

/** Products to ask for: names and codes, never prices. */
export async function loadRequestProducts() {
  const { data, error } = await supabase.rpc('request_products')
  if (error) return []
  return data || []
}

export async function createStockRequest(row) {
  const { data, error } = await supabase.from('stock_requests').insert(row).select().single()
  if (error) throw error
  return data
}

export async function updateStockRequest(id, patch) {
  const { data, error } = await supabase.from('stock_requests').update(patch).eq('id', id).select().single()
  if (error) throw error
  return data
}

export async function addRequestEvent(request_id, by_name, action, detail = null) {
  try { await supabase.from('stock_request_events').insert({ request_id, by_name, action, detail }) } catch { /* the timeline must never block the work */ }
}

export async function requestsOnPo(poId) {
  const { data } = await supabase.from('stock_requests').select('id, ref, po_id, po_item_id, status').eq('po_id', poId)
  return data || []
}

export async function uploadRequestPhoto(file) {
  const safe = String(file.name || 'photo.jpg').replace(/[^\w.\-]+/g, '_').slice(-60)
  const path = `${new Date().toISOString().slice(0, 10)}/${Date.now()}-${safe}`
  const { error } = await supabase.storage.from('request-photos').upload(path, file, { upsert: false })
  if (error) throw error
  return path
}

export async function requestPhotoUrl(path) {
  if (!path) return null
  const { data, error } = await supabase.storage.from('request-photos').createSignedUrl(path, 60 * 30)
  if (error) return null
  return data?.signedUrl || null
}

// ── ClickUp messages ──────────────────────────────────────────────────────────

/** Queue a message for ClickUp. Fire and forget: a message never blocks the work. */
export function queueNotification(event, payload) {
  supabase.rpc('queue_notification', { p_event: event, p_payload: payload }).then(() => {}, () => {})
}

export async function notifyAdmin(payload) {
  const { data, error } = await supabase.functions.invoke('notify', { body: payload })
  if (error) {
    const detail = await error.context?.json?.().catch(() => null)
    throw new Error(detail?.error || error.message || 'Could not reach the server')
  }
  if (data?.error) throw new Error(data.error)
  return data
}

export async function setClickupToken(token) {
  const { data, error } = await supabase.rpc('set_clickup_token', { p_token: token })
  if (error) throw error
  return data
}

export async function loadNotificationRules() {
  const { data, error } = await supabase.from('notification_rules').select('*')
  if (error) throw error
  return data || []
}

export async function saveNotificationRule(event, patch) {
  const { error } = await supabase.from('notification_rules').update({ ...patch, updated_at: new Date().toISOString() }).eq('event', event)
  if (error) throw error
}

export async function loadNotificationLog(limit = 25) {
  const { data } = await supabase.from('notification_outbox').select('*').order('created_at', { ascending: false }).limit(limit)
  return data || []
}

// ── Goods in ──────────────────────────────────────────────────────────────────
// Orders come through a function that hands back names, quantities and
// confirmed dates only — the warehouse can't read purchase orders directly.

export async function loadGoodsIn() {
  const since = new Date(Date.now() - 60 * 86400000).toISOString()
  const [o, d] = await Promise.all([
    supabase.rpc('goods_in_orders'),
    supabase.from('goods_in_deliveries').select('*')
      .or(`received_at.gte."${since}",office_status.eq.open,put_away_at.is.null`)
      .order('received_at', { ascending: false }),
  ])
  if (o.error) throw o.error
  return { orders: o.data || [], deliveries: d.data || [] }
}

export async function bookInDelivery(poId, lines, delivery) {
  const { data, error } = await supabase.rpc('book_in_delivery', { p_po_id: poId, p_lines: lines, p_delivery: delivery })
  if (error) throw error
  return data
}

export async function logUnexpectedDelivery(row) {
  const { data, error } = await supabase.from('goods_in_deliveries')
    .insert({ ...row, kind: 'unexpected', has_problems: true, office_status: 'open' }).select().single()
  if (error) throw error
  return data
}

export async function updateDelivery(id, patch) {
  const { data, error } = await supabase.from('goods_in_deliveries').update(patch).eq('id', id).select().single()
  if (error) throw error
  return data
}

export async function uploadGoodsInPhoto(file, kind = 'photo') {
  const safe = String(file.name || 'photo.jpg').replace(/[^\w.\-]+/g, '_').slice(-60)
  const path = `${new Date().toISOString().slice(0, 10)}/${kind}-${Date.now()}-${safe}`
  const { error } = await supabase.storage.from('goods-in-photos').upload(path, file, { upsert: false })
  if (error) throw error
  return path
}

export async function goodsInPhotoUrl(path) {
  if (!path) return null
  const { data, error } = await supabase.storage.from('goods-in-photos').createSignedUrl(path, 60 * 30)
  if (error) return null
  return data?.signedUrl || null
}

// ── Dispatch ──────────────────────────────────────────────────────────────────

export async function loadDispatchMappings() {
  const { data, error } = await supabase.from('dispatch_mappings').select('*').order('label_name')
  if (error) throw error
  return data || []
}

export async function saveDispatchMapping(mapping) {
  const row = { ...mapping, updated_at: new Date().toISOString() }
  const { data, error } = await supabase.from('dispatch_mappings').upsert(row, { onConflict: 'item_key' }).select().single()
  if (error) throw error
  return data
}

export async function deleteDispatchMapping(id) {
  const { error } = await supabase.from('dispatch_mappings').delete().eq('id', id)
  if (error) throw error
}

/** Batches for a run of days, newest first, each with how many of its labels are dispatched. */
export async function loadDispatchBatches({ from, to } = {}) {
  let q = supabase.from('dispatch_batches')
    .select('*, upload:dispatch_uploads(id, code, ship_date, picker, title, file_name, uploaded_by_name, created_at, storage_path)')
    .order('ship_date', { ascending: false }).order('created_at', { ascending: false }).limit(500)
  if (from) q = q.gte('ship_date', from)
  if (to) q = q.lte('ship_date', to)
  const { data, error } = await q
  if (error) throw error
  return data || []
}

export async function loadBatchLabels(batchIds) {
  const ids = [].concat(batchIds).filter(Boolean)
  if (!ids.length) return []
  const { data, error } = await supabase.from('dispatch_labels').select('*, file:dispatch_uploads!dispatch_labels_upload_id_fkey(storage_path)').in('batch_id', ids).order('seq')
  if (error) throw error
  return data || []
}

/** Each group's totals as the database has them right now (v2.112.2), for printing. Empty if it can't be read. */
export async function loadBatchCounts(batchIds) {
  const ids = [].concat(batchIds).filter(Boolean)
  if (!ids.length) return []
  const { data, error } = await supabase.from('dispatch_batches').select('id, label_count, order_count').in('id', ids)
  return error ? [] : data || []
}

/** Every label of one upload (its batch and anything from it on hold), for cancelling a whole batch. */
export async function loadUploadLabels(uploadId) {
  if (!uploadId) return []
  // …and labels fixed from another batch's hold that joined this one
  const { data: groups } = await supabase.from('dispatch_batches').select('id').eq('upload_id', uploadId)
  const ids = (groups || []).map(g => g.id)
  let q = supabase.from('dispatch_labels').select('*')
  q = ids.length ? q.or(`upload_id.eq.${uploadId},batch_id.in.(${ids.join(',')})`) : q.eq('upload_id', uploadId)
  const { data, error } = await q.order('page_index').limit(5000)
  if (error) throw error
  return data || []
}

export async function loadHeldLabels() {
  const { data, error } = await supabase.from('dispatch_labels')
    .select('*, upload:dispatch_uploads(id, code, file_name, storage_path, uploaded_by_name, created_at)')
    .eq('status', 'held').order('created_at', { ascending: false }).order('page_index').limit(1000)
  if (error) throw error
  return data || []
}

export async function loadDispatchUploads({ limit = 100 } = {}) {
  const { data, error } = await supabase.from('dispatch_uploads').select('*').order('created_at', { ascending: false }).limit(limit)
  if (error) throw error
  return data || []
}

/** The menu's count of batches still to print today — small, so it can refresh every couple of minutes. */
export async function loadMenuBatches() {
  const since = new Date(Date.now() - 14 * 86400_000).toISOString()
  const { data, error } = await allRows('dispatch_batches', 'id, code, ship_date, label_name, carrier, service, label_count, printed_at',
    q => q.gte('created_at', since).order('created_at', { ascending: false }).order('id'))
  if (error) throw error
  return data || []
}

/** Labels for ⌘K: anything from the last fortnight, plus anything still waiting. Heavy — only loaded when ⌘K opens. */
export async function loadDispatchIndex() {
  const since = new Date(Date.now() - 14 * 86400_000).toISOString()
  const cols = 'id, batch_id, seq, channel_ref, helm_order, postcode, customer, tracking, label_name, status, created_at'
  const [recent, waiting, batches] = await Promise.all([
    allRows('dispatch_labels', cols, q => q.gte('created_at', since).order('created_at', { ascending: false }).order('id')),
    allRows('dispatch_labels', cols, q => q.in('status', ['held', 'ready']).lt('created_at', since).order('id')),
    allRows('dispatch_batches', 'id, code, ship_date, label_name, carrier, service, label_count, printed_at',
      q => q.gte('created_at', since).order('created_at', { ascending: false }).order('id')),
  ])
  const helm = await supabase.rpc('helm_search_index').then(r => r.data || []).catch(() => [])
  return { labels: [...(recent.data || []), ...(waiting.data || [])], batches: batches.data || [], helm }
}

/**
 * Which of these orders has HELM tagged Prime (v2.87.0)? → { refs: Set, postcodes: Set, checked: true }. Order numbers
 * as read off the slips; postcodes only for labels with no order number. Throws if it can't be checked — the caller
 * carries on without it.
 */
export async function loadPrimeOrders(refs = [], postcodes = []) {
  const out = { refs: new Set(), postcodes: new Set(), checked: true }
  const r = [...new Set(refs.filter(Boolean))], pc = [...new Set(postcodes.filter(Boolean))]
  if (!r.length && !pc.length) return out
  const { data, error } = await supabase.rpc('dispatch_prime_orders', { p_refs: r, p_postcodes: pc })
  if (error) throw error
  for (const k of data?.refs || []) out.refs.add(k)
  for (const k of data?.postcodes || []) out.postcodes.add(k)
  return out
}

/**
 * Which of these orders has HELM tagged Premium (v2.110.0)? The same shape and rules as loadPrimeOrders; an order HELM
 * has tagged Prime is never counted here (Prime wins).
 */
export async function loadPremiumOrders(refs = [], postcodes = []) {
  const out = { refs: new Set(), postcodes: new Set(), checked: true }
  const r = [...new Set(refs.filter(Boolean))], pc = [...new Set(postcodes.filter(Boolean))]
  if (!r.length && !pc.length) return out
  const { data, error } = await supabase.rpc('dispatch_premium_orders', { p_refs: r, p_postcodes: pc })
  if (error) throw error
  for (const k of data?.refs || []) out.refs.add(k)
  for (const k of data?.postcodes || []) out.postcodes.add(k)
  return out
}

/** Amazon Buy Shipping (v2.89.0): what HELM, or failing that the portal's listings, say is in these orders → { ref: { helm, listing } } */
export const loadAmazonOrders = (asks) => rpc('dispatch_amazon_orders', { p: asks })

/** Labels with no packing slip (v2.94.0): the unlabelled HELM orders at these postcodes → { postcode as asked: [orders] } */
export const loadNoSlipOrders = (postcodes) => rpc('dispatch_no_slip_orders', { p_postcodes: [...new Set((postcodes || []).filter(Boolean))] })

export async function downloadDispatchFile(path) {
  const { data, error } = await supabase.storage.from('dispatch-labels').download(path)
  if (error) throw error
  return new Uint8Array(await data.arrayBuffer())
}

/** Product groups inside a batch: they all carry the batch's number. */
async function insertGroups(shipDate, groups) {
  const rows = groups.map(g => ({
    upload_id: g.uploadId, code: g.code, ship_date: shipDate, label_name: g.label_name, contents: g.contents,
    carrier: g.carrier, service: g.service, label_count: g.labels.length, order_count: g.orderCount,
    ...(g.prime ? { prime: true } : g.premium ? { premium: true } : {}),
    sort_key: g.sort_key || sortKey({ carrier: g.carrier, service: g.service, label_name: g.label_name, items: g.labels?.[0]?.items || [] }),
  }))
  if (!rows.length) return []
  const { data, error } = await supabase.from('dispatch_batches').insert(rows).select()
  if (error) throw error
  return data
}

/**
 * Saves an upload: the file itself, every label (batched or held), and the
 * batches. If anything fails part-way the upload is removed again, so a file
 * is either fully in or not at all.
 */
export async function saveDispatchUpload({ file, bytes, pageCount, batches, held, me, shipDate, picker, title }) {
  const safe = String(file.name || 'labels.pdf').replace(/[^\w.\-]+/g, '_').slice(-80)
  const path = `${shipDate}/${Date.now()}-${safe}`
  const { error: upErr } = await supabase.storage.from('dispatch-labels')
    .upload(path, new Blob([bytes], { type: 'application/pdf' }), { upsert: false, contentType: 'application/pdf' })
  if (upErr) throw upErr

  // Prime orders get a batch of their own, even from a mixed file (v2.87.0): Prime first, then the rest — two numbers,
  // one stored file (as when held labels are released into a new batch). A file with only one kind saves as the one
  // batch it always has.
  const parts = splitPrime(batches, held)
  const done = []
  try {
    for (const part of parts) done.push(await insertBatch({ path, file, pageCount, batches: part.batches, held: part.held, prime: part.prime, premium: !!part.premium, me, shipDate, picker, title }))
  } catch (e) {
    // All or nothing: a part that did save is taken out again
    for (const d of done) await supabase.from('dispatch_uploads').delete().eq('id', d.upload.id)
    throw e
  }
  for (const d of done) await afterBatchSaved(d, { me, shipDate, picker }).catch(() => {})
  const label = done.length > 1 || done[0].upload.prime || done[0].upload.premium
    ? done.map(d => `${d.upload.code}${d.upload.prime ? ' PRIME' : d.upload.premium ? ' PREMIUM' : ''}`).join(done.length > 2 ? ', ' : ' and ').replace(/, ([^,]*)$/, ' and $1') : null
  return { upload: done[0].upload, batches: done.flatMap(d => d.batches), uploads: done.map(d => d.upload), ...(label ? { label } : {}) }
}

/** One numbered batch of an uploaded file: its row, its product groups and every label. Takes itself out again if anything fails. */
async function insertBatch({ path, file, pageCount, batches, held, prime = false, premium = false, me, shipDate, picker, title }) {
  const labelCount = batches.reduce((s, b) => s + b.labels.length, 0) + held.reduce((s, o) => s + Math.max(1, o.labels.length), 0)
  // The file is the batch: it takes the next number for the day (B1, B2…)
  let upload = null
  for (let attempt = 0; attempt < 4 && !upload; attempt++) {
    const { data: code, error: codeErr } = await supabase.rpc('next_dispatch_upload_code', { d: shipDate })
    if (codeErr) throw codeErr
    const { data, error } = await supabase.from('dispatch_uploads').insert({
      file_name: file.name, storage_path: path, pages: pageCount, code, ship_date: shipDate,
      picker: picker || null, title: title || null,
      orders: batches.reduce((s, b) => s + b.orders.length, 0) + held.length,
      labels: labelCount, held: held.length, uploaded_by: me?.id || null, uploaded_by_name: me?.name || null,
      ...(prime ? { prime: true } : premium ? { premium: true } : {}),
    }).select().single()
    if (!error) upload = data
    else if (error.code !== '23505') throw error   // someone took that number a moment ago — take the next
  }
  if (!upload) throw new Error('Couldn\'t number the batch — try again')

  try {
    const saved = await insertGroups(shipDate, batches.map(b => ({ ...b, uploadId: upload.id, code: upload.code, orderCount: b.orders.length })))
    const rowFor = (o, l, extra) => ({
      upload_id: upload.id, page_index: l.pageIndex, order_key: o.orderKey, slip_page: o.slip?.pageIndex ?? null,
      channel_ref: o.slip?.channelRef || null, helm_order: o.slip?.helmOrder || null, slip_id: o.slip?.slipId || null,
      label_ref: l.ref || null, carrier: l.carrier || null, service: l.service || null, tracking: l.tracking || null,
      customer: l.customer || o.slip?.customer || null, postcode: l.postcode || o.slip?.postcode || null,
      items: o.slip?.items || [], stamp: l.stamp || {},
      ...(o.slip?.manual ? { reason: o.slip.reason || 'manual', note: o.slip.note || null, original_ref: o.slip.originalRef || null } : {}),
      ...(o.prime ? { prime: true, prime_source: o.primeSource || 'upload' } : o.premium ? { premium: true, premium_source: o.premiumSource || 'upload' } : {}),
      ...extra,
    })
    const rows = []
    batches.forEach((b, i) => b.labels.forEach(l => rows.push(rowFor(l.order, l, {
      batch_id: saved[i].id, seq: l.seq, label_name: b.label_name, status: 'ready',
    }))))
    for (const o of held) {
      const reason = o.holdReason || o.problems.map(p => p.text).join('; ') || 'Held back at upload'
      const labels = o.labels.length ? o.labels : [{ pageIndex: o.slip?.pageIndex ?? 0, noLabel: true }]
      labels.forEach(l => rows.push(rowFor(o, l, {
        status: 'held', hold_reason: reason, label_name: o.mapping?.label_name || null,
        ...(l.noLabel ? { stamp: { noLabel: true } } : {}),
      })))
    }
    for (let i = 0; i < rows.length; i += 500) {
      const { error: e } = await supabase.from('dispatch_labels').insert(rows.slice(i, i + 500))
      if (e) throw e
    }
    return { upload, batches: saved, groups: batches, held }
  } catch (e) {
    await supabase.from('dispatch_uploads').delete().eq('id', upload.id)
    throw e
  }
}

/** What follows a saved batch: first guesses at new codes' units, older held copies stood down, the team told. Never undoes the save. */
async function afterBatchSaved({ upload, groups: batches, held }, { me, shipDate, picker }) {
  // Item codes seen for the first time get a first guess at their units
  await ensureItemUnits([...batches.flatMap(b => b.orders.flatMap(o => o.slip?.items || [])), ...held.flatMap(o => o.slip?.items || [])], me).catch(() => {})
  // Orders held from an earlier upload and uploaded again now: the new copy takes over
  const refs = [...new Set(batches.flatMap(b => b.orders.flatMap(o => [o.slip?.channelRef, o.slip?.helmOrder, o.slip?.slipId])).filter(Boolean))]
  for (let i = 0; i < refs.length; i += 150) {
    const quoted = refs.slice(i, i + 150).map(r => `"${String(r).replace(/"/g, '')}"`).join(',')
    await supabase.from('dispatch_labels').update({ status: 'cancelled', hold_reason: `Uploaded again in ${upload.code}` })
      .eq('status', 'held').neq('upload_id', upload.id)
      .or(`channel_ref.in.(${quoted}),helm_order.in.(${quoted}),slip_id.in.(${quoted})`)
  }
  // Tell the team in ClickUp (never holds up the upload)
  queueNotification('batch_uploaded', {
    code: upload.code, ship_date: shipDate, orders: upload.orders, labels: upload.labels, held: held.length,
    by: me?.name || null, picker: picker || null,
    stamps: batches.map(b => ({ name: b.label_name, orders: b.orders.length })).sort((a, b) => b.orders - a.orders),
  })
}

/**
 * Held labels back into their own batch, once fixed. If that batch already has
 * the same product waiting to print, they join it; if it's been printed, they
 * go in as a new product line under the same batch number, so only the new
 * labels print.
 */
/**
 * Where fixed labels go (warehouse feedback, Oct 2026): back into their own batch only if that batch
 * hasn't been printed. If it has, into the newest batch of the day still waiting to print — never into a
 * batch nobody will look at again — and if there's none, into a new batch made for them.
 */
async function releaseTarget(uploadId, shipDate, cache, by) {
  if (cache.has(uploadId)) return cache.get(uploadId)
  const { data: own } = await supabase.from('dispatch_batches').select('id, printed_at, upload_id, code').eq('upload_id', uploadId)
  const ownPrinted = (own || []).length > 0 && own.every(b => b.printed_at)
  let target = null
  if (!ownPrinted && (own || []).length) target = { id: uploadId, code: own[0].code }
  if (!target && cache.has('__latest')) target = cache.get('__latest')
  if (!target) {
    // The newest batch of the day with something still to print
    const { data: day } = await supabase.from('dispatch_batches').select('upload_id, code, printed_at, upload:dispatch_uploads(created_at)')
      .eq('ship_date', shipDate).limit(2000)
    const byUpload = new Map()
    for (const b of day || []) {
      if (!byUpload.has(b.upload_id)) byUpload.set(b.upload_id, { id: b.upload_id, code: b.code, at: b.upload?.created_at || '', open: false })
      if (!b.printed_at) byUpload.get(b.upload_id).open = true
    }
    target = [...byUpload.values()].filter(u => u.open && u.id !== uploadId).sort((a, b) => String(b.at).localeCompare(String(a.at)))[0] || null
    if (!target) {
      // Nothing waiting to print today: a new batch just for these
      const { data: src } = await supabase.from('dispatch_uploads').select('storage_path, file_name, pages').eq('id', uploadId).maybeSingle()
      for (let attempt = 0; attempt < 4 && !target; attempt++) {
        const { data: code, error: codeErr } = await supabase.rpc('next_dispatch_upload_code', { d: shipDate })
        if (codeErr) throw codeErr
        const { data, error } = await supabase.from('dispatch_uploads').insert({
          file_name: src?.file_name || 'Back from hold', storage_path: src?.storage_path, pages: src?.pages || 0, code, ship_date: shipDate,
          title: 'Back from hold', orders: 0, labels: 0, held: 0, uploaded_by_name: by || null,
        }).select().single()
        if (!error) target = { id: data.id, code: data.code, fresh: true }
        else if (error.code !== '23505') throw error
      }
      if (!target) throw new Error('Couldn\'t make a batch for them — try again')
    }
    cache.set('__latest', target)
  }
  cache.set(uploadId, target)
  return target
}

export async function releaseHeldLabels(groups, shipDate, { by } = {}) {
  const saved = []
  const cache = new Map()
  for (const g0 of groups) {
    const t = await releaseTarget(g0.uploadId, shipDate, cache, by)
    const g = { ...g0, uploadId: t.id, code: t.code, from: g0.code }
    const { data: open } = await supabase.from('dispatch_batches').select('*')
      .eq('upload_id', g.uploadId).eq('label_name', g.label_name).eq('carrier', g.carrier).eq('service', g.service)
      .is('printed_at', null).limit(1)
    let target = open?.[0]
    let first = 1
    if (target) {
      first = (target.label_count || 0) + 1
      const { data, error } = await supabase.from('dispatch_batches')
        .update({ label_count: target.label_count + g.labels.length, order_count: (target.order_count || 0) + g.orderCount })
        .eq('id', target.id).select().single()
      if (error) throw error
      target = data
    } else {
      const [made] = await insertGroups(shipDate, [g])
      target = made
    }
    for (const [i, l] of g.labels.entries()) {
      const stamp = { ...(l.stamp || {}) }
      const { error } = await supabase.from('dispatch_labels').update({
        batch_id: target.id, seq: first + i, label_name: g.label_name, status: 'ready', hold_reason: null,
        carrier: g.carrier, service: g.service, stamp,
        // A label with no slip, now told what it is
        ...(l.newItems ? { items: l.newItems, reason: l.reason || 'manual', note: l.note || null, original_ref: l.original_ref || null, ...(l.channel_ref ? { channel_ref: l.channel_ref } : {}) } : {}),
      }).eq('id', l.id).eq('status', 'held')
      if (error) throw error
    }
    saved.push({ ...target, movedFrom: g.from !== target.code ? g.from : null })
  }
  return saved
}

/**
 * Cancels whole orders (every label of each order the ids belong to). Kept on record with who and
 * why; stops holding stock; can be uploaded again. Orders with a dispatched label are skipped.
 * Returns { labels, orders, skipped }.
 */
export const cancelDispatchLabels = (ids, reason, by) =>
  rpc('dispatch_cancel_labels', { p_ids: [...new Set(ids)], p_reason: reason || 'Cancelled', p_by: by || 'someone' })

/**
 * Records a print against the batch and its labels; the first print is the one
 * that counts as "printed". person is who's printing it — the one who'll pick,
 * pack and dispatch those labels — asked at the printer because the warehouse
 * shares one login.
 */
export async function markBatchesPrinted(batches, me, person = null) {
  const now = new Date().toISOString()
  const who = person || me?.name || null
  for (const b of batches) {
    const patch = { print_count: (b.print_count || 0) + 1 }
    if (!b.printed_at) Object.assign(patch, { printed_at: now, printed_by_name: who })
    await supabase.from('dispatch_batches').update(patch).eq('id', b.id)
  }
  const ids = batches.map(b => b.id)
  if (ids.length) {
    await supabase.from('dispatch_labels').update({ printed_at: now, printed_by_name: who })
      .in('batch_id', ids).is('printed_at', null)
    // The person printing takes on any labels nobody has yet
    if (person) await supabase.from('dispatch_labels').update({ packer: person }).in('batch_id', ids).is('packer', null)
    // …and becomes the batch's picker, if nobody is yet
    const uploads = [...new Set(batches.map(b => b.upload_id).filter(Boolean))]
    if (person && uploads.length) await supabase.from('dispatch_uploads').update({ picker: person }).in('id', uploads).is('picker', null)
  }
  return now
}

export async function loadDispatchLabel(id) {
  const { data, error } = await supabase.from('dispatch_labels').select('*').eq('id', id).maybeSingle()
  if (error) throw error
  return data
}

// file: the upload the label's page is in — not always its batch's, once a fixed label joins a later batch
const LABEL_WITH_BATCH = '*, file:dispatch_uploads!dispatch_labels_upload_id_fkey(storage_path), batch:dispatch_batches(id, code, ship_date, label_name, contents, carrier, service, label_count, order_count, printed_at, upload:dispatch_uploads(storage_path, uploaded_by_name, file_name))'

/** How far each batch has got: labels still to go, gone, and cancelled. */
export async function loadBatchStats(batchIds) {
  const ids = [].concat(batchIds).filter(Boolean)
  const stats = new Map(ids.map(id => [id, { ready: 0, packed: 0, dispatched: 0, cancelled: 0 }]))
  for (let i = 0; i < ids.length; i += 100) {
    const { data, error } = await allRows('dispatch_labels', 'batch_id, status, packed_at', q => q.in('batch_id', ids.slice(i, i + 100)).order('id'))
    if (error) throw error
    for (const r of data || []) {
      const s = stats.get(r.batch_id)
      if (!s || !(r.status in s)) continue
      s[r.status]++
      if (r.status === 'ready' && r.packed_at) s.packed++
    }
  }
  return stats
}

/** Every label still waiting to go, with its batch — Close day and Delayed Dispatch read from this. */
export async function loadOpenLabels() {
  const { data, error } = await allRows('dispatch_labels', LABEL_WITH_BATCH,
    q => q.eq('status', 'ready').not('batch_id', 'is', null).order('created_at').order('id'))
  if (error) throw error
  return (data || []).filter(l => l.batch)
}

/**
 * Marks a batch dispatched, all but the label numbers left over. Only labels
 * still waiting are touched, so running it twice changes nothing.
 */
export async function dispatchBatch(batchId, leftover = [], me) {
  let q = supabase.from('dispatch_labels')
    .update({ status: 'dispatched', dispatched_at: new Date().toISOString(), dispatched_by_name: me?.name || null })
    .eq('batch_id', batchId).eq('status', 'ready')
  if (leftover.length) q = q.not('seq', 'in', `(${leftover.join(',')})`)
  const { data, error } = await q.select('id')
  if (error) throw error
  return (data || []).length
}

export async function dispatchLabelIds(ids, me) {
  if (!ids.length) return 0
  const { data, error } = await supabase.from('dispatch_labels')
    .update({ status: 'dispatched', dispatched_at: new Date().toISOString(), dispatched_by_name: me?.name || null })
    .in('id', ids).eq('status', 'ready').select('id')
  if (error) throw error
  return (data || []).length
}

/** Finding one label: order reference, postcode, customer or tracking number. */
export async function searchDispatchLabels(query) {
  const q = String(query || '').trim().replace(/[%,()*]/g, ' ').trim()
  if (q.length < 2) return []
  const pc = q.replace(/\s+/g, '')
  const like = `%${q}%`
  const ors = ['channel_ref', 'helm_order', 'customer', 'tracking', 'label_ref', 'slip_id'].map(c => `${c}.ilike.${like}`)
  ors.push(`postcode.ilike.%${pc.length > 4 ? `${pc.slice(0, -3)}%${pc.slice(-3)}` : pc}%`)
  const { data, error } = await supabase.from('dispatch_labels').select(LABEL_WITH_BATCH)
    .or(ors.join(',')).neq('status', 'held').order('created_at', { ascending: false }).limit(40)
  if (error) throw error
  return data || []
}

export async function markLabelReprinted(label, reason, me, person = null) {
  const { error } = await supabase.from('dispatch_labels').update({
    reprint_count: (label.reprint_count || 0) + 1, last_reprinted_at: new Date().toISOString(),
    last_reprinted_by_name: person || me?.name || null, last_reprint_reason: reason || null,
    ...(person && !label.packer ? { packer: person } : {}),
  }).eq('id', label.id)
  if (error) throw error
}

/** Every label in a day's batches, for the export. */
export async function loadDayLabels(shipDate) {
  const { data: batches, error } = await supabase.from('dispatch_batches').select('id').eq('ship_date', shipDate)
  if (error) throw error
  const ids = (batches || []).map(b => b.id)
  if (!ids.length) return []
  const { data, error: e2 } = await allRows('dispatch_labels', LABEL_WITH_BATCH, q => q.in('batch_id', ids).order('batch_id').order('seq').order('id'))
  if (e2) throw e2
  return data || []
}

/** Orders from a new file that are already in an earlier batch, so nothing ships twice. */
export async function findExistingOrders(refs, tracking = []) {
  const found = []
  const run = async (list, cols) => {
    for (let i = 0; i < list.length; i += 150) {
      const chunk = list.slice(i, i + 150)
      const quoted = chunk.map(r => `"${String(r).replace(/"/g, '')}"`).join(',')
      const { data, error } = await supabase.from('dispatch_labels')
        .select('channel_ref, helm_order, slip_id, tracking, tracking_read, status, carrier, upload:dispatch_uploads(code, ship_date, file_name)')
        .or(cols.map(c => `${c}.in.(${quoted})`).join(','))
        .not('status', 'in', '(cancelled,held)').limit(2000)
      if (error) throw error
      found.push(...(data || []))
    }
  }
  await run([...new Set(refs.filter(Boolean))], ['channel_ref', 'helm_order', 'slip_id'])
  // Labels already uploaded with the same tracking number (as read, or as HELM corrected it)
  const tracks = [...new Set(tracking.filter(Boolean).map(t => String(t).trim()).filter(t => t.replace(/[^A-Za-z0-9]/g, '').length >= 8))]
  await run(tracks, ['tracking', 'tracking_read'])
  return found
}

/**
 * Ready for dispatch: packed, labelled and waiting for collection — all of a
 * product's labels except any numbers not packed yet. Only printed labels
 * still waiting are touched.
 */
export async function packBatch(batchId, notPacked = [], me) {
  let q = supabase.from('dispatch_labels')
    .update({ packed_at: new Date().toISOString(), packed_by_name: me?.name || null })
    .eq('batch_id', batchId).eq('status', 'ready').is('packed_at', null).not('printed_at', 'is', null)
  if (notPacked.length) q = q.not('seq', 'in', `(${notPacked.join(',')})`)
  const { data, error } = await q.select('id')
  if (error) throw error
  return (data || []).length
}

// ── Units and the dashboard ───────────────────────────────────────────────────

export async function loadItemUnits() {
  const { data, error } = await supabase.from('dispatch_item_units').select('*').order('base_product')
  if (error) throw error
  return data || []
}

// v2.119.0 — our Product SKUs that HELM uses for a product with a different name (migrations 154 and 156)
/** { list: [{ code, helm_name, portal_name, product_id, source }], read_at, from: 'helm' | 'export' } */
export const loadHelmMismatches = () => rpc('helm_code_mismatches')
/** The same list as the Map the upload checks use: code key → { code, helm, ours } */
export async function loadHelmClashes() {
  const r = await rpc('helm_code_mismatches')
  return helmClashMap(r?.list)
}
/** What HELM calls this code, when it is a different product from `name`; null when they agree or HELM has no such code */
export const helmCodeMeaning = (code, name) => rpc('helm_code_meaning', { p_code: code, p_name: name })
/** An admin says HELM's product and ours under this SKU are the same product */
export const helmCodeSame = (code, by) => rpc('helm_code_same', { p_code: code, p_by: by || null })

export async function saveItemUnits(rows, me) {
  const list = rows.map(r => ({
    code_key: r.code_key || normRef(r.code), code: r.code, name: r.name || null,
    base_product: String(r.base_product || r.code).trim(), units: Math.max(1, parseInt(r.units, 10) || 1),
    confirmed: r.confirmed !== false, updated_by_name: me?.name || null, updated_at: new Date().toISOString(),
    ...(r.components ? { components: r.components } : {}), ...(r.source ? { source: r.source } : {}),
  }))
  if (!list.length) return []
  const out = []
  for (let i = 0; i < list.length; i += 200) {
    const { data, error } = await supabase.from('dispatch_item_units').upsert(list.slice(i, i + 200), { onConflict: 'code_key' }).select()
    if (error) throw error
    out.push(...(data || []))
  }
  return out
}
/** First sight of an item code: store a guess (marked unconfirmed) so the dashboard can count it. */
export async function ensureItemUnits(items, me) {
  const seen = new Map()
  for (const it of items) {
    const k = normRef(it.code)
    if (!k || seen.has(k)) continue
    const g = guessUnits(it)
    seen.set(k, { code_key: k, code: it.code, name: it.name || null, base_product: g.base_product, units: g.units, confirmed: false, updated_by_name: me?.name || null })
  }
  if (!seen.size) return
  await supabase.from('dispatch_item_units').upsert([...seen.values()], { onConflict: 'code_key', ignoreDuplicates: true })
}

/** Every label in batches dispatching between two days, with what the dashboard needs. */
export async function loadDashboardLabels({ from, to }) {
  const { data: groups, error } = await allRows('dispatch_batches', 'id, code, ship_date, carrier, upload:dispatch_uploads(picker)',
    q => q.gte('ship_date', from).lte('ship_date', to).order('id'))
  if (error) throw error
  const byId = new Map((groups || []).map(g => [g.id, g]))
  const ids = [...byId.keys()]
  const out = []
  for (let i = 0; i < ids.length; i += 150) {
    const { data, error: e } = await allRows('dispatch_labels',
      'id, batch_id, upload_id, order_key, status, items, carrier, reason, reprint_count, printed_at, dispatched_at, created_at, packer, label_name, printed_by_name',
      q => q.in('batch_id', ids.slice(i, i + 150)).order('id'))
    if (e) throw e
    for (const l of data || []) out.push({ ...l, batch: byId.get(l.batch_id), upload: byId.get(l.batch_id)?.upload })
  }
  return out
}

/** Every label for one ship day, for the Orders tab: where each order is up to. */
export async function loadDayOrders(date) {
  const { data: groups, error } = await allRows('dispatch_batches', 'id, code, label_name', q => q.eq('ship_date', date).order('id'))
  if (error) throw error
  const byId = new Map((groups || []).map(g => [g.id, g]))
  const ids = [...byId.keys()]
  const out = []
  for (let i = 0; i < ids.length; i += 150) {
    const { data, error: e } = await allRows('dispatch_labels',
      'id, batch_id, upload_id, order_key, status, items, label_name, customer, postcode, channel_ref, helm_order, seq, packer, printed_at, packed_at, dispatched_at, kept_back, kept_back_by, reason',
      q => q.in('batch_id', ids.slice(i, i + 150)).order('id'))
    if (e) throw e
    for (const l of data || []) out.push({ ...l, batch: byId.get(l.batch_id) })
  }
  return out
}

/** How far back an earlier order can be and still be offered as "Replacement for …". */
export const REPLACEMENT_WINDOW_DAYS = 45

/**
 * Who's been sent what before at these postcodes — replacements are nearly always for someone we've shipped to.
 * Only the last 45 days: an order older than that isn't treated as the one being replaced.
 */
export async function findCustomerHistory(postcodes, { days = REPLACEMENT_WINDOW_DAYS } = {}) {
  const list = [...new Set(postcodes.filter(Boolean))]
  if (!list.length) return []
  const since = new Date(Date.now() - days * 86400000).toISOString()
  const { data, error } = await supabase.from('dispatch_labels')
    .select('postcode, customer, items, label_name, channel_ref, created_at, status, upload:dispatch_uploads(code, ship_date)')
    .in('postcode', list).neq('status', 'cancelled').not('items', 'eq', '[]').gte('created_at', since)
    .order('created_at', { ascending: false }).limit(500)
  if (error) throw error
  return data || []
}

// ── Inventory ─────────────────────────────────────────────────────────────────
// Stock only changes through database functions, so every change carries a
// name and, when it's done by hand, a reason. No prices anywhere.

const rpc = async (fn, args = {}) => {
  const { data, error } = await supabase.rpc(fn, args)
  if (error) throw new Error(error.message || 'Something went wrong')
  return data
}

// The sales-by-day and goods-in layers change slowly: fetched at most every 10 minutes, after the inventory
let planCache = { at: 0, data: null, pending: null }
async function planning() {
  if (planCache.data && Date.now() - planCache.at < 10 * 60e3) return planCache.data
  if (!planCache.pending) {
    planCache.pending = rpc('inv_planning').then(d => { planCache = { at: Date.now(), data: d || [], pending: null }; return planCache.data })
      .catch(() => { planCache.pending = null; return planCache.data || [] })
  }
  return planCache.pending
}
export async function loadInventory() {
  // The inventory first, on its own — nothing else may slow it down or stop it loading
  const inv = await rpc('inv_overview')
  let plan = planCache.data
  if (!plan || Date.now() - planCache.at > 10 * 60e3) {
    // Wait a moment for it; if it's slow the inventory shows now and spikes join on the next refresh
    plan = await Promise.race([planning(), new Promise(r => setTimeout(() => r(planCache.data || []), 2500))])
  }
  const byId = new Map((plan || []).map(x => [x.id, x]))
  if (inv?.products && byId.size) inv.products = inv.products.map(p => { const x = byId.get(p.id); return x ? { ...p, recent: x.recent, last_sale: x.last_sale, ins: x.ins } : p })
  return inv
}
export const loadProductOrders = (productId) => rpc('inv_product_orders', { p_product: productId })
export const loadDespatchDays = (from, to) => rpc('inv_despatch_days', { p_from: from, p_to: to })

// v2.91.0: `offset` pages back through the history ("View more") — newest first, the id settling changes made at the same moment
export async function loadMovements({ productId, location, kinds, since, limit = 200, offset = 0 } = {}) {
  let q = supabase.from('inv_movements').select('*, product:inv_products(id, code, name)').order('at', { ascending: false }).order('id', { ascending: false }).range(offset, offset + limit - 1)
  if (productId) q = q.eq('product_id', productId)
  if (location) q = q.eq('location', location)
  if (kinds?.length) q = q.in('kind', kinds)
  if (since) q = q.gte('at', since)
  const { data, error } = await q
  if (error) throw error
  return data || []
}

export const invMove = ({ productId, from, to, qty, by, note = null, toPickable = null, taskId = null }) =>
  rpc('inv_move', { p_product: productId, p_from: from || '', p_to: to, p_qty: qty, p_by: by, p_note: note, p_to_pickable: toPickable, p_task: taskId })
export const invAdjust = ({ productId, location, qty, reason, note, by, pickable = null }) =>
  rpc('inv_adjust', { p_product: productId, p_location: location || '', p_qty: qty, p_reason: reason, p_note: note || '', p_by: by, p_pickable: pickable })
export const invSetCount = ({ productId, location, counted, note, by }) =>
  rpc('inv_set_count', { p_product: productId, p_location: location, p_counted: counted, p_note: note || '', p_by: by })
export const invAssign = ({ productId, location, assign, by }) =>
  rpc('inv_assign', { p_product: productId, p_location: location, p_assign: assign, p_by: by })
export const invSaveLocation = ({ code, pickable, note, by }) =>
  rpc('inv_save_location', { p_code: code, p_pickable: pickable, p_note: note || '', p_by: by })
export const invSaveProduct = (id, fields, by) => rpc('inv_save_product', { p_id: id || null, p: fields, p_by: by })
/** The office checks a product the warehouse added: its name, SKU and stamp name; then it's live */
export const invApproveProduct = (id, code, name, stamp, by) => rpc('inv_approve_product', { p_id: id, p_code: code, p_name: name, p_stamp: stamp || null, p_by: by })
export const invDismissTask = (id, note, by) => rpc('inv_dismiss_task', { p_task: id, p_note: note || '', p_by: by })
export const invPutAwayPlan = (deliveryId) => rpc('inv_put_away_plan', { p_delivery: deliveryId })
export const invPutAway = (deliveryId, lines, by, finish = false) => rpc('inv_put_away', { p_delivery: deliveryId, p_lines: lines, p_by: by, p_finish: !!finish })
export const invImportCount = (rows, countedAt, by) => rpc('inv_import_count', { p_rows: rows, p_counted_at: countedAt, p_by: by })
export const invImportSales = (source, rows, skus, by) => rpc('inv_import_sales', { p_source: source, p_rows: rows, p_skus: skus, p_by: by })
export const invSaveSku = (source, sku, items, by) => rpc('inv_save_sku', { p_source: source, p_sku: sku, p_items: items, p_by: by })
export const loadHelmItems = () => rpc('inv_helm_items')

/** Slip items of dispatched orders, by marketplace order number (normalised). */
export async function loadSlipsByRef(refs) {
  const out = {}
  for (let i = 0; i < refs.length; i += 500) Object.assign(out, await rpc('inv_orders_by_ref', { p_refs: refs.slice(i, i + 500) }) || {})
  return out
}

export async function loadChannelSkus(source = 'amazon') {
  const { data, error } = await supabase.from('inv_channel_skus').select('*').eq('source', source).order('sku')
  if (error) throw error
  return data || []
}

export async function loadChannelSkuTotals(source = 'amazon') {
  const { data, error } = await allRows('inv_channel_sales', 'sku, units, day', q => q.eq('source', source).order('day').order('sku'))
  if (error) throw error
  const m = new Map()
  let from = null, to = null
  for (const r of data || []) {
    m.set(r.sku, (m.get(r.sku) || 0) + Number(r.units))
    if (!from || r.day < from) from = r.day
    if (!to || r.day > to) to = r.day
  }
  return { totals: m, from, to }
}

// Damages, cycle counts, value
export const invReportDamage = ({ productId, location, qty, reason, note, photo, by }) =>
  rpc('inv_report_damage', { p_product: productId, p_location: location || '', p_qty: qty, p_reason: reason, p_note: note || '', p_photo: photo || '', p_by: by })
export const invResolveDamage = (id, action, location, note, by) =>
  rpc('inv_resolve_damage', { p_id: id, p_action: action, p_location: location || '', p_note: note || '', p_by: by })
export async function loadDamages({ since, status } = {}) {
  let q = supabase.from('inv_damages').select('*, product:inv_products(id, code, name)').order('reported_at', { ascending: false }).limit(500)
  if (since) q = q.gte('reported_at', since)
  if (status) q = q.eq('status', status)
  const { data, error } = await q
  if (error) throw error
  return data || []
}
export const invCountShelf = (location, counts, note, by, taskId = null) =>
  rpc('inv_count_shelf', { p_location: location, p_counts: counts, p_note: note || '', p_by: by, p_task: taskId })
export const invSetCountPlan = (perDay) => rpc('inv_set_count_plan', { p_per_day: perDay })
export const loadInventoryValue = () => rpc('inv_value')
export const invSetCost = (productId, cost, by) => rpc('inv_set_cost', { p_product: productId, p_cost: cost, p_by: by })

// ── HELM orders (read every minute by the helm-sync function) ──
export const loadHelmNewOrders = () => rpc('helm_new_orders')
export const clearHelmOrder = (id, by) => rpc('helm_clear_order', { p_id: id, p_by: by || null })
export const setHelmCutoffs = (cutoffs, by) => rpc('helm_set_cutoffs', { p_cutoffs: cutoffs, p_by: by || null })

// ── Pick lists and substitutes ──
/** Products to pick for these batches (labels still to go, or dispatched too), with their shelves and any substitutes. */
export const loadPickList = (batchIds, { includeDispatched = false } = {}) =>
  rpc('dispatch_pick_list', { p_batches: batchIds, p_all: includeDispatched })
/** Every active product, for choosing what was sent instead. */
export const loadProductPicker = () => rpc('inv_product_picker')
/**
 * Record what went instead of `productId` on these orders ([{ upload_id, order_key }]).
 * `ratio` is substitute units per unit ordered. A null `subId` takes the substitute back off.
 */
export const setSubstitute = (orders, productId, subId, ratio, by, note = null) =>
  rpc('dispatch_set_substitute', { p_orders: orders, p_product: productId, p_sub: subId, p_ratio: ratio, p_by: by || null, p_note: note })
export async function loadSubstitutes({ from, to, uploadIds } = {}) {
  let q = supabase.from('dispatch_substitutes').select('*').order('created_at', { ascending: false }).limit(2000)
  if (from) q = q.gte('created_at', `${from}T00:00:00`)
  if (to) q = q.lt('created_at', `${to}T23:59:59.999`)
  if (uploadIds?.length) q = q.in('upload_id', uploadIds)
  const { data, error } = await q
  if (error) throw error
  return data || []
}

// ── Delivery tracking (helm_parcels, filled by the helm-tracking edge function) ──
const PARCEL_COLUMNS = 'id, shipment_id, order_id, order_ref, channel, items, carrier, service, shipment_status, parcel_no, parcels, tracking, tracking_url, status, shipped_at, expected_at, collected_at, delivered_at, problem_at, returned_at, last_event_at, last_event, events'

/**
 * Every parcel booked since `from`, in one request (migration 053): no scan history, just the
 * statuses each parcel has been through (`event_codes`). The history loads when a parcel is opened.
 * Falls back to the old paged read if the database function isn't there.
 */
export async function loadParcels({ from } = {}) {
  const { data, error } = await supabase.rpc('tracking_parcels', { p_from: from ? `${from}T00:00:00` : null })
  if (!error && Array.isArray(data)) return data
  return loadParcelsPaged({ from })
}

/** One parcel's scan history, for its drawer. */
export async function loadParcelEvents(id) {
  const { data, error } = await supabase.from('helm_parcels').select('events').eq('id', id).maybeSingle()
  if (error) throw error
  return data?.events || []
}

async function loadParcelsPaged({ from } = {}) {
  const size = 1000
  const page = (i, opts) => {
    let q = supabase.from('helm_parcels').select(PARCEL_COLUMNS, opts).order('shipped_at', { ascending: false }).range(i * size, (i + 1) * size - 1)
    if (from) q = q.gte('shipped_at', `${from}T00:00:00`)
    return q
  }
  const first = await page(0, { count: 'exact' })
  if (first.error) throw first.error
  const all = [...(first.data || [])]
  const total = first.count ?? all.length
  if (total <= size) return all
  const rest = await Promise.all(Array.from({ length: Math.ceil(total / size) - 1 }, (_, i) => page(i + 1).then(r => r.error ? [] : (r.data || []))))
  return all.concat(...rest)
}

/** Parcels still on their way, enough to count the late ones for the menu. */
export async function loadOpenParcels() {
  const since = new Date(Date.now() - 30 * 864e5).toISOString()
  const { data, error } = await supabase.from('helm_parcels')
    .select('id, shipment_status, tracking, status, shipped_at, delivered_at')
    .gte('shipped_at', since).not('status', 'in', '(7,12,14)')
  if (error) return []
  return data || []
}

export async function loadTrackingSync() {
  const { data } = await supabase.from('helm_tracking_sync').select('*').eq('id', 1).maybeSingle()
  return data || null
}

// ── Item codes: every slip code is one of our SKUs, or what a person verified it to be ──
/** What each code is: Map(normRef(code) → { status: own|verified|unverified|unknown|broken, items, kind, wanted_name, … }) */
export async function loadCodeInfo(codes) {
  const list = [...new Set((codes || []).filter(Boolean).map(String))]
  const out = new Map()
  for (let i = 0; i < list.length; i += 500) {
    const rows = await rpc('dispatch_code_info', { p_codes: list.slice(i, i + 500) })
    for (const r of rows || []) out.set(normRef(r.code), r)
  }
  // Stamps use a product's nickname where it has one: the warehouse reads the stamps
  try {
    const { loadNicknames, nickForCode } = await import('./nicknames.js')
    await loadNicknames()
    for (const r of out.values()) for (const it of r.items || []) { const n = nickForCode(it.code); if (n) it.stamp = n }
  } catch { /* stamps keep the full name */ }
  return out
}

// ── Nicknames ────────────────────────────────────────────────────────────────
/** Office: give a product its nickname (empty removes it). Must be unique. */
export const setNickname = (stockItemId, nickname, by) => rpc('item_set_nickname', { p_item: stockItemId, p_nick: nickname || '', p_by: by || null })

// ── Claims ───────────────────────────────────────────────────────────────────
/** For Claims without cost access: carriers' claim time limits and live listing sell prices only */
/** The PO's lines for Edit booking: names and quantities only, never a price */
export async function loadGoodsInPoLines(deliveryId) {
  const { data, error } = await supabase.rpc('goods_in_po_lines', { p_delivery: deliveryId })
  if (error) throw error
  return data || []
}
export async function loadClaimContext() {
  const { data, error } = await supabase.rpc('claim_context')
  if (error) throw error
  return { carriers: data?.carriers || [], listings: data?.listings || [] }
}
export async function loadClaims() {
  await supabase.rpc('claims_scan').then(() => {}, () => {})
  const { data, error } = await allRows('claims', '*', q => q.order('created_at', { ascending: false }).order('id'))
  if (error) throw error
  return data || []
}
export async function saveClaim(id, patch, { what, by } = {}, history = []) {
  const row = { ...patch, updated_at: new Date().toISOString() }
  if (what) row.history = [...(history || []), { at: new Date().toISOString(), by: by || 'Someone', what }]
  const { data, error } = await supabase.from('claims').update(row).eq('id', id).select().single()
  if (error) throw error
  return data
}
export async function addClaim(row, by) {
  const { data, error } = await supabase.from('claims').insert({
    ...row, auto: false, history: [{ at: new Date().toISOString(), by: by || 'Someone', what: 'Added by hand' }],
  }).select().single()
  if (error) throw error
  return data
}
export async function uploadClaimPhoto(claimId, file) {
  const path = `${claimId}/${Date.now()}-${String(file.name || 'photo').replace(/[^A-Za-z0-9._-]/g, '_')}`
  const { error } = await supabase.storage.from('claim-photos').upload(path, file, { upsert: false })
  if (error) throw error
  return path
}
export async function claimPhotoUrl(path) {
  const { data, error } = await supabase.storage.from('claim-photos').createSignedUrl(path, 60 * 30)
  if (error) throw error
  return data?.signedUrl
}
/** Parcels with this order ref or tracking, to start a claim by hand (e.g. damaged in transit). */
export async function findParcelsFor(text) {
  const t = String(text || '').trim()
  if (t.length < 4) return []
  const like = `%${t.replace(/[%_,()]/g, '')}%`
  const { data, error } = await supabase.from('helm_parcels')
    .select('id, order_id, order_ref, tracking, carrier, service, channel, items, shipped_at, status')
    .or(`order_ref.ilike.${like},tracking.ilike.${like}`).order('shipped_at', { ascending: false }).limit(10)
  if (error) return []
  return data || []
}
/**
 * Admins only. dry = true says what would happen: { outcome: deleted | archived | blocked, on_hand, links, open_orders }.
 * No history → gone completely; history but no stock → out of Inventory, history kept, SKU freed; stock → refused.
 */
export const invDeleteProduct = (id, by, dry = false) => rpc('inv_delete_product', { p_id: id, p_by: by || null, p_dry: dry })
// One product, two views: Inventory (SKU, shelves, stock) and Products (cost, supplier, weight), one to one
/** Office: every inventory product with its Products link, stock, open orders and available. */
export const loadItemStock = () => rpc('inv_item_stock')
/** Office: link an inventory product to a Products entry (the Inventory name becomes the one name). */
export const invLinkStockItem = (productId, stockItemId, by) => rpc('inv_link_stock_item', { p_product: productId, p_item: stockItemId, p_by: by || null })
/** Office: undo a link (the Products entry gets back the name and SKU it had before). */
export const invUnlinkStockItem = (productId, by) => rpc('inv_unlink_stock_item', { p_product: productId, p_by: by || null })
/** Office: make the Products entry for inventory products that have none (details filled in later). */
export const invPairNewItems = (productIds, by) => rpc('inv_pair_new_items', { p_products: productIds, p_by: by || null })
/** Office: put a Products entry in Inventory with its SKU. kind: product | packaging */
export const invAddFromStockItem = (stockItemId, code, kind, by) => rpc('inv_add_from_stock_item', { p_item: stockItemId, p_code: code, p_kind: kind, p_by: by || null })
// The Product page (office): sales from despatch, every PO line, and one timeline
export const loadProductSales = (stockItemId, days = 90) => rpc('product_sales', { p_item: stockItemId, p_days: days })
export const loadProductPurchases = (stockItemId) => rpc('product_purchases', { p_item: stockItemId })
export const loadProductTimeline = (stockItemId, limit = 300) => rpc('product_timeline', { p_item: stockItemId, p_limit: limit })
/** Office: who already has this SKU (Inventory or Products)? null when it's free. */
export const itemSkuOwner = (code, stockItemId = null) => rpc('item_sku_owner', { p_code: code, p_item: stockItemId })
/** Office: our SKU for a product not stocked yet (given when its first listing is approved). */
export const itemSetSku = (stockItemId, code, by) => rpc('item_set_sku', { p_item: stockItemId, p_code: code, p_by: by || null })
/** Office: a product's details on Products (supplier, cost, weight…) when it's added from Inventory. */
export const itemSetDetails = (productId, details) => rpc('item_set_details', { p_product: productId, p_details: details })
/** Office: product or packaging. */
export const invSetKind = (productId, kind) => rpc('inv_set_kind', { p_product: productId, p_kind: kind })
/** Products a code can be linked to: SKU, name, shelves, stock. */
export const loadLinkCandidates = () => rpc('inv_link_candidates')
/** Every verified code. */
export const loadCodeLinks = () => rpc('inv_code_links')
export async function loadCodeLog(limit = 200) {
  const { data, error } = await supabase.from('inv_code_log').select('*').order('at', { ascending: false }).limit(limit)
  if (error) throw error
  return data || []
}
/** Verify (or change) what a code is. items: [{ code: our SKU, qty }]; kind: 'same' | 'substitute' */
export const linkCode = (code, name, items, kind, wanted, by) =>
  rpc('inv_link_code', { p_code: code, p_name: name || null, p_items: items, p_kind: kind, p_wanted: wanted || null, p_by: by })
/** A code made up to a total: per = units in one ordered item (6), unit = what they are ('rolls'); per null turns it off. */
export const setCodeFill = (code, per, unit, by) => rpc('inv_set_code_fill', { p_code: code, p_per: per || null, p_unit: unit || null, p_by: by || null })
export async function loadCodeFill(code) {
  const { data } = await supabase.from('inv_channel_skus').select('sku, fill_per, fill_unit').eq('source', 'portal').eq('how', 'person').ilike('sku', String(code || '').trim()).limit(1)
  return data?.[0] || null
}
/** The cheapest exact combination of packs [{ code, units }] for a total. */
export const fillCombo = (packs, total) => rpc('inv_fill', { p_packs: packs, p_total: total })
export async function loadDespatchErrors() {
  const { data, error } = await supabase.from('inv_despatch_errors').select('*').is('resolved_at', null).order('at', { ascending: false }).limit(100)
  if (error) return []
  return data || []
}
/** Codes on open orders that aren't our SKUs and nobody has verified, with how many orders wait on each. */
export const loadCodesToVerify = () => rpc('inv_codes_to_verify')

// ── Dispatch day tools (migration 055) ───────────────────────────────────────
/** Keep parcels back at Ready for dispatch (by the numbers stamped on them), with why; empty reason undoes it. */
export async function keepBackLabels(batchId, seqs, reason, by) {
  if (!seqs?.length) return 0
  const { data, error } = await supabase.from('dispatch_labels').select('id').eq('batch_id', batchId).in('seq', seqs).eq('status', 'ready')
  if (error) throw error
  if (!data?.length) return 0
  return rpc('dispatch_keep_back', { p_ids: data.map(l => l.id), p_reason: reason || '', p_by: by || null })
}
/** Today's labels HELM has made that aren't in Dispatch yet. */
export const loadLabelsNotUploaded = () => rpc('helm_labels_not_uploaded')
export async function saveCollection({ date, carrier, parcels, driver, note, by, signature }) {
  let path = null
  if (signature) {
    path = `${date}/${String(carrier).replace(/[^A-Za-z0-9]+/g, '-')}-${Date.now()}.png`
    const { error } = await supabase.storage.from('collection-signatures').upload(path, signature, { contentType: 'image/png', upsert: false })
    if (error) throw error
  }
  const { data, error } = await supabase.from('dispatch_collections').insert({
    ship_date: date, carrier, parcels: parcels || 0, driver_name: driver || null, note: note || null, by_name: by || null, signature_path: path,
  }).select().single()
  if (error) throw error
  return data
}
export async function loadCollections(date) {
  const { data, error } = await supabase.from('dispatch_collections').select('*').eq('ship_date', date).order('signed_at')
  if (error) return []
  return data || []
}
export async function signatureUrl(path) {
  const { data } = await supabase.storage.from('collection-signatures').createSignedUrl(path, 60 * 30)
  return data?.signedUrl || null
}
export async function saveDaySummary(date, summary, by) {
  const { error } = await supabase.from('dispatch_days').upsert({ ship_date: date, closed_at: new Date().toISOString(), closed_by: by || null, summary })
  if (error) throw error
}
export async function loadDaySummary(date) {
  const { data } = await supabase.from('dispatch_days').select('*').eq('ship_date', date).maybeSingle()
  return data || null
}

/** Labels of one product in a batch, by the numbers stamped on them (for reprinting). */
export async function loadLabelsBySeq(batchId, seqs) {
  const { data, error } = await supabase.from('dispatch_labels').select(LABEL_WITH_BATCH).eq('batch_id', batchId).in('seq', seqs).neq('status', 'cancelled').order('seq')
  if (error) throw error
  return data || []
}

// ── Customer care (migration 056) ────────────────────────────────────────────
export const findCareOrder = (text) => rpc('care_find_order', { p_text: text })
/** v2.112.0 — an order for an Off Shore refund, from HELM itself (it may never have had a label): items, what the customer paid, the stock Dispatch took off */
export const findOffshoreOrder = (text) => rpc('offshore_refund_order', { p_text: text })
export async function loadCare() {
  await supabase.rpc('returns_scan').then(() => {}, () => {})
  const [c, r, f] = await Promise.all([
    allRows('complaints', '*', q => q.order('created_at', { ascending: false }).order('id')),
    allRows('returns', '*', q => q.order('created_at', { ascending: false }).order('id')),
    allRows('refunds', '*', q => q.order('created_at', { ascending: false }).order('id')),
  ])
  // v2.106.0 — replacement requests and what Dispatch holds for them. Before migration 137 neither exists: an empty list
  const [q, labels] = await Promise.all([
    allRows('replacement_requests', '*', x => x.order('created_at', { ascending: false }).order('id')).then(d => d.data || [], () => []),
    supabase.rpc('care_replacement_labels').then(d => (d.error ? [] : d.data || []), () => []),
  ])
  // Someone with Returns only sees no cases or refunds (the database leaves them out)
  return { complaints: c.data || [], returns: r.data || [], refunds: f.data || [], replacement_requests: q, replacement_labels: labels }
}
export async function uploadCarePhotos(id, files) {
  const out = []
  for (const f of files) out.push(await uploadCarePhoto(id, f))
  return out
}
const stamp = (by, what) => ({ at: new Date().toISOString(), by: by || 'Someone', what })
// Replacement requests (v2.115.0, migration 150). Each answers empty if the database step is not there yet.
/** What the order already has: { requests: [...], labels: [...] } (its other requests, every replacement label) */
export const loadOrderReplacements = (orderRef, exceptId = null) =>
  rpc('care_order_replacements', { p_order_ref: orderRef, p_except: exceptId }).then(d => d || { requests: [], labels: [] }, () => ({ requests: [], labels: [] }))
/** Labels already in Dispatch that look like this request's (same postcode or customer): suggestions to confirm */
export const loadReplacementCandidates = (requestId) => rpc('care_replacement_candidates', { p_request: requestId }).then(d => d || [], () => [])
/** Tie a label that is already in Dispatch to its request. Returns the request. Admins only. */
export const linkReplacementLabel = (requestId, labelId, by) => rpc('care_link_replacement_label', { p_request: requestId, p_label: labelId, p_by: by || null })

export async function addCare(table, row, by) {
  const { data, error } = await supabase.from(table).insert({ ...row, created_by: by || null, history: [stamp(by, 'Logged')] }).select().single()
  if (error) throw error
  return data
}
export async function saveCare(table, rec, patch, what, by) {
  const row = { ...patch, updated_at: new Date().toISOString() }
  if (what) row.history = [...(rec.history || []), stamp(by, what)]
  const { data, error } = await supabase.from(table).update(row).eq('id', rec.id).select().single()
  if (error) throw error
  return data
}
export async function uploadCarePhoto(id, file) {
  const path = `${id}/${Date.now()}-${String(file.name || 'photo').replace(/[^A-Za-z0-9._-]/g, '_')}`
  const { error } = await supabase.storage.from('care-photos').upload(path, file, { upsert: false })
  if (error) throw error
  return path
}
export async function carePhotoUrl(path) {
  const { data } = await supabase.storage.from('care-photos').createSignedUrl(path, 60 * 30)
  return data?.signedUrl || null
}

// ── Returns rebuilt (migration 141, v2.111.0) ───────────────────────────────
/**
 * Everything the Returns page works from: the boxes logged (`returns`), Amazon's return requests (`amazon_returns`,
 * the last 150 days) and the SAFE-T / carrier claims tied to returns. Claims need the Claims page; without it the
 * list is simply empty. Before migration 141 there are no Amazon requests: an empty list, never an error.
 */
export async function loadReturnsData() {
  await supabase.rpc('returns_scan').then(() => {}, () => {})
  const since = new Date(Date.now() - 150 * 864e5).toISOString()
  const [r, a, c] = await Promise.all([
    allRows('returns', '*', q => q.order('created_at', { ascending: false }).order('id')),
    allRows('amazon_returns', '*', q => q.gte('request_date', since).order('request_date', { ascending: false }).order('rma')).then(d => d, () => ({ data: [] })),
    allRows('claims', 'id, ref, kind, return_id, rma, order_ref, status, safet_claim_id, deadline, outcome_amount, created_at, reason', q => q.or('kind.eq.safet,return_id.not.is.null,reason.eq.damaged').order('created_at', { ascending: false })).then(d => d, () => ({ data: [] })),
  ])
  if (r.error) throw r.error
  return { returns: r.data || [], amazon: a.error ? [] : a.data || [], claims: c.error ? [] : c.data || [] }
}
/** Upload Amazon's returns report (rows read by lib/returnsReport.js); upserted by RMA and logged in Uploads. */
export const uploadAmazonReturns = (rows, file, by) => rpc('amazon_returns_upsert', { p_rows: rows, p_file: file || null, p_by: by || null })
/** What a scanned / typed code is: a box already logged, Amazon requests, orders it could be (carrier returns). */
export const returnsLookup = (code) => rpc('returns_lookup', { p_code: code })
/** Suggested orders for a box that matched nothing, best first, each with its reasons. */
export const returnsSuggest = (productIds, carrier, qty, excludeId, arrivedAt) =>
  rpc('returns_suggest', { p_products: productIds, p_carrier: carrier || null, p_qty: qty || null, p_exclude: excludeId || null, p_arrived: arrivedAt || null })
/** The Returns dashboards' figures for from..to: units sold per product (everyone), money (admins only) */
export const loadReturnsStats = (from, to) => rpc('returns_stats', { p_from: from, p_to: to })
/** A product's returns over `days` (its page): sold, asked back, reasons, how they came back — no money */
export const loadProductReturns = (productId, days = 90) => rpc('returns_product', { p_product: productId, p_days: days })
/** The Amazon returns report uploads, newest first (anyone with Returns or Cases & Refunds — Uploads is admins only) */
export const loadReturnsUploads = () => rpc('returns_uploads')
/** A SAFE-T claim for a logged Amazon return: in Claims, with the return's photos copied over as its evidence. */
export async function addSafetClaim({ ret, amazon, value, deadline, by }) {
  const { data, error } = await supabase.from('claims').insert({
    kind: 'safet', return_id: ret.id, rma: ret.rma || amazon?.rma || null, order_ref: ret.order_ref || amazon?.order_ref || null,
    channel: 'Amazon', carrier: 'Amazon SAFE-T', items: ret.items || [], reason: 'safet', status: 'to_raise', auto: false,
    value: value ?? amazon?.order_amount ?? null, value_source: value != null ? 'typed' : amazon?.order_amount != null ? 'order' : null,
    deadline: deadline || null, photos: [], notes: `From return ${ret.ref}`,
    history: [{ at: new Date().toISOString(), by: by || 'Someone', what: `SAFE-T claim started from return ${ret.ref}` }],
  }).select().single()
  if (error) throw error
  return data
}

// ── Removing held labels (migration 059) ─────────────────────────────────────
/** Take held labels off (a packing slip, a cancelled order, a wrong label) — kept, marked removed, with why. */
export const removeHeldLabels = (ids, kind, reason, by) =>
  rpc('dispatch_remove_held', { p_ids: [...new Set(ids)], p_kind: kind, p_reason: reason, p_by: by })
/** Everything removed or cancelled in the last `days` days, newest first, with its batch and file. */
export async function loadRemovedLabels(days = 60) {
  const since = new Date(Date.now() - days * 864e5).toISOString()
  const { data, error } = await supabase.from('dispatch_labels').select(LABEL_WITH_BATCH)
    .eq('status', 'cancelled').gte('cancelled_at', since).order('cancelled_at', { ascending: false }).limit(1000)
  if (error) throw error
  return data || []
}

// ── Undo (migration 060) ─────────────────────────────────────────────────────
export const loadUndoable = () => rpc('my_undoable')
export const undoAction = (txid) => rpc('undo_action', { p_txid: txid })

/** The supplier price lists, searched (migration 061): one supplier's, or all of them. */
export async function searchCatalogue(q, supplierId = null) {
  const { data, error } = await supabase.rpc('catalogue_search', { p_q: q, p_supplier: supplierId || null, p_limit: 60 })
  if (error) throw error
  return data || []
}

/** Batches sent to the Print Station: still to print until it has printed them. */
export async function markBatchesSent(batches, job, by) {
  const ids = batches.map(b => b.id)
  if (!ids.length || !job?.id) return
  await supabase.from('dispatch_batches').update({ print_job_id: job.id, print_sent_at: new Date().toISOString(), print_sent_by: by || null, print_sent_by_id: job.sent_by_id || null }).in('id', ids)
}

/**
 * ⌘K's lookup (migration 126): any order by its number, HELM number or tracking number, whatever its age and whether
 * or not the portal holds a label for it; channel item codes; returns and cases by their number; finished tasks.
 * Nothing about customers and no money. What comes back is already limited to what this person may open.
 */
export const commandSearch = (q) => rpc('command_search', { p_q: q })

// ── Order audit (migration 068) ──────────────────────────────────────────────
export const searchOrderAudit = (q, from, to) => rpc('order_audit_search', { p_q: q || null, p_from: from || null, p_to: to || null })
export const loadOrderAudit = (uploadId, orderKey) => rpc('order_audit', { p_upload: uploadId, p_order_key: orderKey })
/** The rest of an order's story (migration 121): every stock movement, its other parcels, corrections, and — for people who see costs — its money */
export const loadOrderAuditMore = (uploadId, orderKey) => rpc('order_audit_more', { p_upload: uploadId, p_order_key: orderKey })

/** An upload's labels are a replacement for an earlier order: shown on that order in Order Audit. */
export async function markReplacement(uploadId, originalRef, note) {
  const { error } = await supabase.from('dispatch_labels').update({ reason: 'replacement', original_ref: originalRef, ...(note ? { note } : {}) })
    .eq('upload_id', uploadId).neq('status', 'cancelled')
  if (error) throw error
}

// ── Editing a Goods In booking / correcting a put-away (migration 072) ────────
export const editGoodsIn = (deliveryId, fields, lines, by) => rpc('goods_in_edit', { p_delivery: deliveryId, p_fields: fields, p_lines: lines, p_by: by })
export const correctPutAway = (deliveryId, index, location, units, reason, by, pickable = null) =>
  rpc('inv_put_away_correct', { p_delivery: deliveryId, p_index: index, p_location: location, p_units: units, p_reason: reason, p_by: by, p_pickable: pickable })


// ── Health (migration 077) ───────────────────────────────────────────────────
/** Tell Taimoor (ClickUp DM) the portal hit an error — the database groups repeats and limits how often. */
export const reportClientError = (message, stack, page, version, extra = {}) =>
  supabase.rpc('report_client_error', { p_message: message, p_stack: stack || null, p_page: page || null, p_version: version || null, p_extra: extra })
/** Run every database check (admins): [{ name, ok, detail }]. Scenario checks are undone afterwards. */
export async function runDbChecks() {
  const { data, error } = await supabase.rpc('db_selftest')
  if (error) throw error
  return data || []
}

/** Put a delivery that came with no order onto a PO: lines linked, the PO's received counts and status follow (080). */
export async function matchGoodsIn(deliveryId, poId, by = null) {
  const { data, error } = await supabase.rpc('goods_in_match', { p_delivery: deliveryId, p_po: poId, p_by: by })
  if (error) throw error
  return data
}

/** Where a delivery's stock actually went: every shelf movement made from it (put away in parts, or corrected). */
export async function loadDeliveryPlaces(deliveryId) {
  const { data, error } = await supabase.from('inv_movements').select('qty, location, kind, by_name, at, product:inv_products(name, code)')
    .eq('ref_id', deliveryId).order('at')
  if (error) throw error
  // One row per product and shelf, net of corrections
  const map = new Map()
  for (const m of data || []) {
    const k = `${m.product?.code || ''}|${m.location}`
    const r = map.get(k) || { name: m.product?.name || 'Product', code: m.product?.code || '', location: m.location, units: 0, by: new Set(), at: m.at }
    r.units += Number(m.qty) || 0; if (m.by_name) r.by.add(m.by_name); r.at = m.at
    map.set(k, r)
  }
  return [...map.values()].filter(r => r.units !== 0).map(r => ({ ...r, by: [...r.by].join(', ') }))
}

// ── Pallet carriers and bulk orders ────────────────────────────────────────────
/** The cheapest way to send a bulk order (all parcels, or a pallet + one tracked parcel). Money only comes back for people who see costs. */
export async function bulkShipOptions({ code, units, postcode, tracked = true, perParcel = 1, service = null, unitKg = null }) {
  const { data, error } = await supabase.rpc('bulk_ship_options', { p_code: code, p_units: units, p_postcode: postcode,
    p_tracked: tracked, p_per_parcel: perParcel, p_service: service, p_unit_kg: unitKg })
  if (error) throw error
  return data
}
/** What a pallet of this weight costs to this postcode (Cost Settings — people who see costs only) */
export async function palletQuote(postcode, kg, service = null) {
  const { data, error } = await supabase.rpc('pallet_quote', { p_postcode: postcode, p_kg: kg, p_service: service })
  if (error) throw error
  return data
}

/** At upload: which of these orders are bulk orders (one parcel + the rest by pallet), and the parcel's share */
export const bulkUploadCheck = (orders) => rpc('bulk_upload_check', { p_orders: orders })
/** A channel order before its pallet is made: HELM's order, any parcel label already in Dispatch, any bulk order already there */
export const bulkOrderLookup = (ref) => rpc('bulk_order_lookup', { p_ref: ref })
/** Save a bulk order (Stone & Surfaces, Bulk, or Salt 4 U Bulk): pallets, costs and price are worked out in the database */
export const saveBulkOrder = (order) => rpc('bulk_order_save', { p: order })
export const cancelBulkOrder = (id, reason) => rpc('bulk_order_cancel', { p_id: id, p_reason: reason || null })
export const loadBulkOrders = (days = 60) => rpc('bulk_orders_list', { p_days: days })
/** Open orders (no label yet) heavy enough for a pallet: which way is cheaper. Money only for people who see costs */
export const loadBulkCheck = () => rpc('bulk_check_open')

/** What each channel charges, dated (people who see costs): { today, rules: [...] } */
export async function loadChannelFees() {
  const { data, error } = await supabase.rpc('channel_fees_list')
  if (error) throw error
  return data || { rules: [] }
}
/** A new dated fee for a channel, or for one listing on it (admins). Orders not yet in a report are re-estimated from the date. */
export async function setChannelFee({ channel, listingId = null, from = null, pct, perOrder = null, perOrderSmall = null, smallMax = null, note = '' }) {
  const { data, error } = await supabase.rpc('channel_fee_set', { p_channel: channel, p_listing: listingId, p_from: from, p_pct: pct,
    p_per_order: perOrder, p_per_order_small: perOrderSmall, p_small_max: smallMax, p_note: note || null })
  if (error) throw error
  return data
}
export async function removeChannelFee(id) {
  const { data, error } = await supabase.rpc('channel_fee_remove', { p_id: id })
  if (error) throw error
  return data
}

/** Each product's "packaging when sent on its own", dated: { today, rows: [...] } (migration 136) */
export async function loadProductPackaging() {
  const { data, error } = await supabase.rpc('product_packaging_list')
  if (error) throw error
  return data || { rows: [] }
}
export async function setProductPackaging({ stockItemId, packagingId = null, own = false, from = null, note = '' }) {
  const { data, error } = await supabase.rpc('product_packaging_set', { p_item: stockItemId, p_packaging: packagingId, p_own: !!own, p_from: from, p_note: note || null })
  if (error) throw error
  return data
}
export async function removeProductPackaging(id) {
  const { data, error } = await supabase.rpc('product_packaging_remove', { p_id: id })
  if (error) throw error
  return data
}

/** The replacement requests for one order, oldest first — for Order Audit (empty where the person cannot see them) */
export async function loadReplacementRequestsFor(orderRef) {
  if (!orderRef) return []
  const { data, error } = await supabase.from('replacement_requests').select('*').eq('order_ref', orderRef).order('created_at')
  return error ? [] : data || []
}
