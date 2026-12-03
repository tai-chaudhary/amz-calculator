-- 148 (v2.112.0, 27-11-2026): Off Shore refunds, and ClickUp reminders for replacements.
--
-- OFF SHORE REFUNDS (the owner, 27 Nov 2026): orders to remote postcodes that were marked despatched but never actually
-- sent because of the extra carrier charge — the customer is refunded in full. A refund of reason 'offshore':
--   • found by order number from the HELM order itself (offshore_refund_order) — it may never have had a label;
--     the amount is what the customer paid (helm_orders.order_total)
--   • approved by an admin like every refund (refunds_rules is unchanged)
--   • on approval, the stock the portal took off for it goes back where it came from (refunds_offshore_restock):
--     every Dispatch 'despatch' movement of that order is reversed with a 'despatch_undo' (same product, same shelf,
--     ref = the order), so the costing nets the order's units to nothing and charges it no cost of goods. If the portal
--     never took stock off for it (no label went through Dispatch), nothing changes and the refund says so.
--   refunds gains district (first half of the postcode only), restocked_at, restock (what went back).
--
-- REPLACEMENT REMINDERS (the owner, 27 Nov 2026): a ClickUp message in "Adrian Marsh" when a replacement is
-- requested, and at 9:00am and 2:00pm London, Monday to Saturday, the replacements still waiting — for approval, or
-- approved with no label uploaded.
--   trigger replacement_requests_notify → event replacement_requested
--   replacement_pending_reminder()      → event replacement_pending (nothing pending = no message)
--   cron 'replacement-reminders' at :00 of 8, 9, 13, 14 UTC Mon–Sat; the function only posts at 9 and 14 London time
--   (covers British Summer Time)

set lock_timeout = '10s';

alter table public.refunds add column if not exists district text;
alter table public.refunds add column if not exists restocked_at timestamptz;
alter table public.refunds add column if not exists restock jsonb;

-- ── finding the order ───────────────────────────────────────────────────
-- p_text: an order number (Amazon 206-…, eBay 19-…, HELM's own). Up to 8 HELM orders, newest first.
create or replace function public.offshore_refund_order(p_text text) returns jsonb
language sql stable security definer set search_path = public as $$
  with q as (select upper(regexp_replace(coalesce(p_text, ''), '[^A-Za-z0-9]', '', 'g')) k)
  select case when not public.can_open('customer-care') or length((select k from q)) < 5 then '[]'::jsonb else coalesce((
    select jsonb_agg(x order by (x ->> 'order_date') desc) from (
      select jsonb_build_object(
        'helm_id', o.id, 'order_ref', coalesce(nullif(o.ref, ''), o.order_number), 'order_number', o.order_number,
        'channel', o.channel, 'status', o.status, 'despatched', o.status = 8, 'order_date', o.order_date,
        'order_total', o.order_total, 'district', public.postcode_district(o.postcode),
        'carrier', coalesce(o.carrier, (select hp.carrier from helm_parcels hp where hp.order_id = o.id limit 1)),
        'tracking', coalesce(nullif(o.tracking[1], ''), (select hp.tracking from helm_parcels hp where hp.order_id = o.id order by hp.id limit 1)),
        'parcel_id', (select hp.id from helm_parcels hp where hp.order_id = o.id order by hp.id limit 1),
        'items', coalesce((select jsonb_agg(jsonb_build_object(
              'code', it ->> 'code', 'name', coalesce(s.name, it ->> 'name'), 'qty', coalesce(nullif(it ->> 'qty', '')::numeric, 1),
              'product_id', p.id))
            from jsonb_array_elements(case when jsonb_typeof(o.items) = 'array' then o.items else '[]'::jsonb end) it
            left join inv_products p on p.code_key = public.inv_norm(it ->> 'code')
            left join stock_items s on s.id = p.stock_item_id), '[]'::jsonb),
        -- what the portal's Dispatch took off the shelves for it (net of anything already put back)
        'stock_taken', coalesce((select sum(-m.qty) from inv_movements m
            where m.kind in ('despatch', 'despatch_undo') and split_part(coalesce(m.order_key, ''), '|', 2) = coalesce(nullif(o.ref, ''), o.order_number)), 0),
        'refunds', coalesce((select jsonb_agg(jsonb_build_object('ref', r.ref, 'status', r.status, 'reason', r.reason))
            from refunds r where r.order_ref = coalesce(nullif(o.ref, ''), o.order_number) and r.status <> 'declined'), '[]'::jsonb)
      ) x
      from helm_orders o
      where public.inv_norm(o.ref) like '%' || (select k from q) || '%' or public.inv_norm(o.order_number) like '%' || (select k from q) || '%'
      order by o.order_date desc limit 8) s), '[]'::jsonb) end
$$;
revoke all on function public.offshore_refund_order(text) from public, anon;
grant execute on function public.offshore_refund_order(text) to authenticated;

-- ── stock back on approval ──────────────────────────────────────────────
create or replace function public.refunds_offshore_restock() returns trigger
language plpgsql security definer set search_path = public as $$
declare m record; units numeric := 0; lines jsonb := '[]'::jsonb; what text;
begin
  if coalesce(current_setting('app.undoing', true), '') = 'on' then return null; end if;
  if new.reason <> 'offshore' or new.status <> 'approved' or old.status <> 'requested' or new.restocked_at is not null
     or coalesce(new.order_ref, '') = '' then return null; end if;
  for m in select mv.product_id, mv.location, mv.order_key, sum(mv.qty) qty
           from inv_movements mv
           where mv.kind in ('despatch', 'despatch_undo') and split_part(coalesce(mv.order_key, ''), '|', 2) = new.order_ref
           group by 1, 2, 3 having sum(mv.qty) < 0 loop
    insert into inv_movements (product_id, location, qty, kind, order_key, ref, note, by_name)
    values (m.product_id, m.location, -m.qty, 'despatch_undo', m.order_key, new.order_ref,
            'Off shore refund ' || new.ref || ' — never sent', coalesce(new.decided_by, 'Portal'));
    units := units - m.qty;
    lines := lines || jsonb_build_object('product_id', m.product_id, 'location', m.location, 'qty', -m.qty,
               'name', (select ip.name from inv_products ip where ip.id = m.product_id));
    perform public.inv_check_replenish(m.product_id);
  end loop;
  what := case when units > 0 then trim(to_char(units, 'FM999990.##')) || ' unit' || case when units = 1 then '' else 's' end || ' put back in stock (never sent)'
               else 'No stock to put back — the portal never took any off for this order' end;
  update refunds set restocked_at = now(), restock = jsonb_build_object('units', units, 'lines', lines),
         history = coalesce(history, '[]'::jsonb) || jsonb_build_array(jsonb_build_object('at', now(), 'by', 'Portal', 'what', what))
   where id = new.id;
  return null;
end $$;
drop trigger if exists refunds_offshore_restock on public.refunds;
create trigger refunds_offshore_restock after update of status on public.refunds
  for each row when (new.reason = 'offshore' and new.status = 'approved' and old.status = 'requested')
  execute function public.refunds_offshore_restock();

-- ── replacement messages ────────────────────────────────────────────────
create or replace function public.replacement_items_text(p jsonb) returns text language sql immutable as $$
  select coalesce(string_agg(case when coalesce(nullif(i ->> 'qty', '')::numeric, 1) > 1 then (i ->> 'qty') || ' × ' else '' end
                             || coalesce(i ->> 'name', i ->> 'code', '?'), ', '), '')
  from jsonb_array_elements(case when jsonb_typeof(p) = 'array' then p else '[]'::jsonb end) i
$$;

create or replace function public.replacement_requests_notify() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  perform public.queue_event('replacement_requested', jsonb_build_object(
    'id', new.id, 'ref', new.ref, 'order_ref', new.order_ref, 'channel', new.channel, 'reason', new.reason,
    'items', public.replacement_items_text(new.items), 'by', coalesce(new.requested_by, new.created_by), 'note', left(coalesce(new.note, ''), 200)));
  return null;
end $$;
drop trigger if exists replacement_requests_notify on public.replacement_requests;
create trigger replacement_requests_notify after insert on public.replacement_requests
  for each row execute function public.replacement_requests_notify();

-- Pending: waiting for approval, or approved with no label uploaded. p_force: post whatever the time (for a test)
create or replace function public.replacement_pending_reminder(p_force boolean default false) returns integer
language plpgsql security definer set search_path = public as $$
declare h int := extract(hour from now() at time zone 'Europe/London')::int; list jsonb; n int;
begin
  if not p_force and h not in (9, 14) then return 0; end if;
  select coalesce(jsonb_agg(jsonb_build_object(
           'ref', r.ref, 'order_ref', r.order_ref, 'reason', r.reason, 'items', public.replacement_items_text(r.items),
           'by', coalesce(r.requested_by, r.created_by), 'stage', case when r.status = 'requested' then 'approval' else 'label' end,
           'days', (now()::date - (case when r.status = 'requested' then r.requested_at else coalesce(r.decided_at, r.requested_at) end)::date))
         order by r.status desc, r.requested_at), '[]'::jsonb), count(*)
    into list, n
    from replacement_requests r
   where r.status = 'requested' or (r.status = 'approved' and r.upload_id is null and r.label_uploaded_at is null);
  if n = 0 then return 0; end if;
  perform public.queue_event('replacement_pending', jsonb_build_object('when', case when h < 12 then 'morning' else 'afternoon' end, 'items', list));
  return n;
end $$;
revoke all on function public.replacement_pending_reminder(boolean) from public, anon, authenticated;

insert into notification_rules (event, channel_name) values ('replacement_requested', 'Adrian Marsh'), ('replacement_pending', 'Adrian Marsh')
on conflict (event) do nothing;

select cron.unschedule('replacement-reminders') where exists (select 1 from cron.job where jobname = 'replacement-reminders');
select cron.schedule('replacement-reminders', '0 8,9,13,14 * * 1-6', $cron$ select public.replacement_pending_reminder() $cron$);
