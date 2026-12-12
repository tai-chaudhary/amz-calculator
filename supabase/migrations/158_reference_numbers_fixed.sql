-- 158 · Reference numbers that never clash — v2.120.1, 09-12-2026
--
-- The team (8–9 Dec): "Couldn't save — duplicate key value violates unique constraint returns_ref_key" when logging
-- returns. Cause, found on 09-12:
--   1. Every reference (RT-, CL-, CP-, RF-, RP-, SR-, GI-, DM-, T-) was made as  prefix || lpad(nextval(...)::text, 4, '0').
--      Postgres's lpad CUTS a longer string to 4 characters: number 18702 became "1870", so RT-1870 — a number already
--      used. Once a counter passes 9,999 every new reference is a clash waiting to happen.
--   2. The returns and claims counters passed 9,999 with only 91 returns and 60 claims, because the half-hourly scans
--      (returns_scan, claims_scan) insert "... on conflict (parcel_id) do nothing": Postgres takes a number for every
--      parcel it tries, even the ones it then skips. returns_seq was at 18,701 and claims_seq at 99,291.
-- Fix:
--   - next_ref(prefix, sequence): never cuts — 4 digits minimum, more when needed. Every reference column uses it.
--   - The two scans skip parcels that already have a row before inserting, so they stop burning numbers.
--   - The returns and claims counters go back to just after the highest reference in use (RT-7580…, CL-9318…), so new
--     numbers stay 4 digits and can't clash with any existing one.
-- No existing reference changes.

create or replace function public.next_ref(p_prefix text, p_seq regclass) returns text language plpgsql volatile as $$
declare v bigint := nextval(p_seq);
begin
  return p_prefix || lpad(v::text, greatest(4, length(v::text)), '0');
end $$;

alter table public.returns              alter column ref set default public.next_ref('RT-', 'returns_seq');
alter table public.claims               alter column ref set default public.next_ref('CL-', 'claims_seq');
alter table public.complaints           alter column ref set default public.next_ref('CP-', 'complaints_seq');
alter table public.refunds              alter column ref set default public.next_ref('RF-', 'refunds_seq');
alter table public.replacement_requests alter column ref set default public.next_ref('RP-', 'replacement_requests_seq');
alter table public.stock_requests       alter column ref set default public.next_ref('SR-', 'stock_request_seq');
alter table public.goods_in_deliveries  alter column ref set default public.next_ref('GI-', 'goods_in_seq');
alter table public.inv_damages          alter column ref set default public.next_ref('DM-', 'inv_damage_seq');
alter table public.inv_tasks            alter column ref set default public.next_ref('T-',  'inv_task_seq');

-- Carrier returns: only parcels with no row yet (so no number is taken for a parcel that's skipped)
create or replace function public.returns_scan() returns int language plpgsql security definer set search_path = public as $$
declare added int;
begin
  insert into returns (parcel_id, order_ref, tracking, channel, carrier, items, expected_items, reason, source, auto, history)
  select p.id, p.order_ref, p.tracking, p.channel, p.carrier, coalesce(p.items, '[]'::jsonb), public.order_contents(coalesce(p.items, '[]'::jsonb)), 'returned_to_sender', 'carrier', true,
         jsonb_build_array(jsonb_build_object('at', now(), 'by', 'Portal', 'what', 'Expected back — the carrier is returning it to us'))
  from helm_parcels p
  where (p.status = 10 or p.returned_at is not null or coalesce(p.last_event, '') ilike 'RETURNED_TO_SENDER%')
    and p.shipped_at > now() - interval '90 days'
    and not exists (select 1 from returns r where r.order_ref = p.order_ref and r.status <> 'expected')
    and not exists (select 1 from returns r where r.parcel_id = p.id)
  on conflict (parcel_id) do nothing;
  get diagnostics added = row_count;
  return added;
end $$;

-- Claims: the same — rewrite claims_scan's insert so a parcel that already has a claim is skipped before a number is taken
do $do$
declare src text;
begin
  select prosrc into src from pg_proc where proname = 'claims_scan' and pronamespace = 'public'::regnamespace;
  if position('on conflict (parcel_id) do nothing' in src) = 0 then raise exception 'claims_scan is not the expected version — not changed'; end if;
  if position('c2.parcel_id = p.id' in src) = 0 then
    src := replace(src, 'on conflict (parcel_id) do nothing', 'and not exists (select 1 from claims c2 where c2.parcel_id = p.id)
  on conflict (parcel_id) do nothing');
    execute format('create or replace function public.claims_scan() returns integer language plpgsql security definer set search_path to %L as %s', 'public', quote_literal(src));
  end if;
end $do$;

-- Counters back to just after the highest number in use
select setval('returns_seq', greatest(1, (select coalesce(max(substring(ref from '(\d+)$')::bigint), 0) from returns)));
select setval('claims_seq',  greatest(1, (select coalesce(max(substring(ref from '(\d+)$')::bigint), 0) from claims)));

-- Check: the next numbers, without using them
select 'RT-' || lpad(((select last_value from returns_seq) + 1)::text, 4, '0') as next_return,
       'CL-' || lpad(((select last_value from claims_seq) + 1)::text, 4, '0') as next_claim;
