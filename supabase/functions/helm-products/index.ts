// helm-products v1 (07-12-2026): keeps HELM's own product list (helm_products) — every product's id, code, name,
// whether it is a bundle, and whether it is archived — so the portal can tell when one of our Product SKUs means a
// different product in HELM (the Clear glue sent as Washable, 3 and 4 Dec 2026).
//
// A job of its own, every hour, so nothing in helm-sync (which Dispatch depends on every minute) changed. It only
// READS from HELM (GET /inventory with each product's meta, where the name lives) and writes to helm_products through
// helm_products_set(). If HELM can't be reached it changes nothing: the warning then falls back to the product export.
import { createClient } from 'npm:@supabase/supabase-js@2'

const TOKEN = Deno.env.get('HELM_API_TOKEN') || ''
const COMPANY = Deno.env.get('HELM_COMPANY_ID') || '1932'
const BASE = `https://app-api.helmwms.app/api/v2/companies/${COMPANY}`

const db = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!, { auth: { persistSession: false } })
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })
const sleep = (ms: number) => new Promise(r => setTimeout(r, ms))

async function helm(params: Record<string, string | number>): Promise<any> {
  const url = new URL(`${BASE}/inventory`)
  for (const [k, v] of Object.entries(params)) url.searchParams.set(k, String(v))
  for (let attempt = 0; attempt < 3; attempt++) {
    const res = await fetch(url, { headers: { Authorization: `Bearer ${TOKEN}`, Accept: 'application/json' } })
    if (res.status === 429) { await sleep(Math.min(10, parseInt(res.headers.get('Retry-After') || '2', 10)) * 1000); continue }
    const text = await res.text()
    if (!res.ok) throw new Error(`HELM ${res.status}: ${text.slice(0, 160)}`)
    return text ? JSON.parse(text) : null
  }
  throw new Error('HELM is busy (too many requests)')
}

async function run() {
  if (!TOKEN) throw new Error('HELM_API_TOKEN is not set in the function secrets')
  const started = Date.now()
  const seen = new Map<number, { id: number; code: string; name: string; is_group: boolean; archived: boolean }>()
  let cursor = '', page = 1, pages = 0
  // Cursor paging where HELM gives a cursor, numbered pages where it does not; 40 pages (10,000 products) at most
  for (let i = 0; i < 40; i++) {
    const r = await helm({ per_page: 250, includes: 'meta', ...(cursor ? { cursor } : { page }) })
    const rows: any[] = Array.isArray(r?.data) ? r.data : []
    pages++
    let fresh = 0
    for (const o of rows) {
      const id = Number(o?.id)
      const code = String(o?.code ?? '').trim()
      if (!id || !code || seen.has(id)) continue
      fresh++
      seen.set(id, {
        id, code, name: String(o?.meta?.name ?? o?.name ?? '').trim().slice(0, 300),
        is_group: Number(o?.inventory_type_id) === 2 || /group/i.test(String(o?.inventory_type_name || '')),
        archived: !!o?.archived_at,
      })
    }
    cursor = r?.meta?.next_cursor || ''
    if (cursor) continue
    const last = Number(r?.meta?.last_page) || 0
    // no cursor: stop when the page was short, added nothing new, or was the last numbered page
    if (rows.length < 250 || !fresh || (last && page >= last)) break
    page++
  }
  const list = [...seen.values()]
  // Nothing read, or no names at all: HELM answered in a shape this does not know. Say so, and change nothing
  if (!list.length) throw new Error('HELM returned no products')
  if (!list.some(p => p.name)) throw new Error('HELM returned products without names')
  let saved = 0
  for (let i = 0; i < list.length; i += 500) {
    const { data, error } = await db.rpc('helm_products_set', { p: list.slice(i, i + 500) })
    if (error) throw new Error(`Saving products: ${error.message}`)
    saved += Number(data) || 0
  }
  return { read: list.length, saved, named: list.filter(p => p.name).length, bundles: list.filter(p => p.is_group).length, archived: list.filter(p => p.archived).length, pages, ms: Date.now() - started }
}

Deno.serve(async (req) => {
  const key = req.headers.get('x-notify-key')
  const { data: real } = await db.rpc('notify_key')
  if (!key || !real || key !== real) return json({ error: 'Not allowed' }, 403)
  try { return json({ ok: true, ...(await run()) }) }
  catch (e) { return json({ ok: false, error: String((e as Error)?.message || e).slice(0, 500) }, 500) }
})
