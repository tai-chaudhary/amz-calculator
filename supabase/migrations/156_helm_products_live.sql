-- 156 (07-12-2026): HELM's product list, read from HELM itself every hour.
-- The mismatch warning (154, v2.119.0) compared our Product SKUs with HELM's names from the product export last
-- imported on 16 Oct. The owner, 7 Dec 2026: "why are we not using the HELM's API to get the codes?" — so:
--   * helm_products: every HELM product (id, code, name, product or bundle, archived), refreshed hourly by the new
--     edge function helm-products. A table of its own: the order sync and the export import are not touched.
--   * the warning reads this table whenever it was refreshed in the last 3 hours, and falls back to the export
--     otherwise (the job has not run yet, or HELM could not be reached).
--   * "they are the same product" is kept in its own table (helm_code_same) with both names as they were, so a
--     rename on either side asks again. The three columns 154 added to dispatch_item_units for this go.

create table if not exists public.helm_products (
  id bigint primary key,
  code text not null,
  code_key text generated always as (public.inv_norm(code)) stored,
  name text,
  is_group boolean not null default false,
  archived boolean not null default false,
  seen_at timestamptz not null default now()
);
create index if not exists helm_products_code_key_idx on public.helm_products (code_key);
alter table public.helm_products enable row level security;
drop policy if exists "helm_products read" on public.helm_products;
create policy "helm_products read" on public.helm_products for select to authenticated using (public.is_active_user());

create table if not exists public.helm_code_same (
  code_key text primary key,
  code text not null,
  helm_name text not null,
  portal_name text not null,
  by_name text,
  at timestamptz not null default now()
);
alter table public.helm_code_same enable row level security;
drop policy if exists "helm_code_same read" on public.helm_code_same;
create policy "helm_code_same read" on public.helm_code_same for select to authenticated using (public.is_active_user());

alter table public.dispatch_item_units drop column if exists same_as, drop column if exists same_by, drop column if exists same_at;

-- The edge function saves what it read: [{ id, code, name, is_group, archived }]. Returns how many rows.
create or replace function public.helm_products_set(p jsonb) returns integer
language plpgsql security definer set search_path = public as $$
declare n integer;
begin
  insert into helm_products (id, code, name, is_group, archived, seen_at)
  select (x ->> 'id')::bigint, x ->> 'code', nullif(btrim(x ->> 'name'), ''), coalesce((x ->> 'is_group')::boolean, false), coalesce((x ->> 'archived')::boolean, false), now()
  from jsonb_array_elements(coalesce(p, '[]'::jsonb)) x
  where (x ->> 'id') ~ '^[0-9]+$' and coalesce(btrim(x ->> 'code'), '') <> ''
  on conflict (id) do update set code = excluded.code, name = excluded.name, is_group = excluded.is_group, archived = excluded.archived, seen_at = now();
  get diagnostics n = row_count;
  return n;
end $$;
revoke all on function public.helm_products_set(jsonb) from public, anon, authenticated;
grant execute on function public.helm_products_set(jsonb) to service_role;

-- HELM's single products by code: from HELM itself when read in the last 3 hours, else from the export
create or replace function public.helm_single_products() returns table (code_key text, code text, name text, src text)
language sql stable security definer set search_path = public as $$
  with fresh as (select exists (select 1 from helm_products where seen_at > now() - interval '3 hours') as ok)
  select hp.code_key, hp.code, hp.name, 'helm'::text
  from helm_products hp, fresh
  where fresh.ok and hp.seen_at > now() - interval '3 hours' and not hp.is_group and not hp.archived and coalesce(hp.name, '') <> ''
  union all
  select u.code_key, u.code, u.name, 'export'::text
  from dispatch_item_units u, fresh
  where not fresh.ok and u.source = 'helm' and coalesce(u.name, '') <> ''
    and jsonb_array_length(coalesce(u.components, '[]'::jsonb)) = 1
    and public.inv_norm(u.components -> 0 ->> 'code') = u.code_key
    and coalesce(nullif(u.components -> 0 ->> 'units', '')::numeric, 1) = 1
$$;
revoke all on function public.helm_single_products() from public, anon, authenticated;

-- Every live product of ours whose SKU HELM uses for a product with a different name (and nobody has said they
-- are the same). Where HELM has two products under one code, one with our name is enough.
create or replace function public.helm_code_mismatch_list() returns jsonb
language sql stable security definer set search_path = public as $$
  select coalesce(jsonb_agg(jsonb_build_object('code', m.code, 'helm_name', m.helm_name, 'portal_name', m.portal_name, 'product_id', m.id, 'source', m.src) order by m.code), '[]'::jsonb)
  from (
    select distinct on (p.id) p.id, p.code, p.name as portal_name, h.name as helm_name, h.src
    from inv_products p join public.helm_single_products() h on h.code_key = p.code_key
    where p.active and public.inv_norm(h.name) <> public.inv_norm(p.name)
      and not exists (select 1 from public.helm_single_products() h2 where h2.code_key = p.code_key and public.inv_norm(h2.name) = public.inv_norm(p.name))
      and not exists (select 1 from helm_code_same s where s.code_key = p.code_key
                        and public.inv_norm(s.helm_name) = public.inv_norm(h.name) and public.inv_norm(s.portal_name) = public.inv_norm(p.name))
    order by p.id, h.name
  ) m
$$;
revoke all on function public.helm_code_mismatch_list() from public, anon, authenticated;

create or replace function public.helm_code_meaning(p_code text, p_name text) returns jsonb
language sql stable security definer set search_path = public as $$
  select (
    select jsonb_build_object('code', h.code, 'helm_name', h.name)
    from public.helm_single_products() h
    where public.is_active_user() and h.code_key = public.inv_norm(p_code) and coalesce(btrim(p_name), '') <> ''
      and public.inv_norm(h.name) <> public.inv_norm(p_name)
      and not exists (select 1 from public.helm_single_products() h2 where h2.code_key = h.code_key and public.inv_norm(h2.name) = public.inv_norm(p_name))
      and not exists (select 1 from helm_code_same s where s.code_key = h.code_key
                        and public.inv_norm(s.helm_name) = public.inv_norm(h.name) and public.inv_norm(s.portal_name) = public.inv_norm(p_name))
    order by h.name limit 1)
$$;
revoke all on function public.helm_code_meaning(text, text) from public, anon;
grant execute on function public.helm_code_meaning(text, text) to authenticated;

create or replace function public.helm_code_same(p_code text, p_by text) returns jsonb
language plpgsql security definer set search_path = public as $$
declare k text := public.inv_norm(p_code); p inv_products%rowtype; hname text;
begin
  if not public.is_admin() then raise exception 'Only an admin can say two products are the same'; end if;
  select * into p from inv_products where code_key = k;
  if p.id is null then raise exception 'No product with SKU %', p_code; end if;
  select h.name into hname from public.helm_single_products() h where h.code_key = k and public.inv_norm(h.name) <> public.inv_norm(p.name) order by h.name limit 1;
  if hname is null then raise exception 'HELM and the portal already agree on %', p_code; end if;
  insert into helm_code_same (code_key, code, helm_name, portal_name, by_name, at) values (k, p.code, hname, p.name, p_by, now())
  on conflict (code_key) do update set code = excluded.code, helm_name = excluded.helm_name, portal_name = excluded.portal_name, by_name = excluded.by_name, at = now();
  insert into activity_log (user_name, entity_type, entity_id, entity_name, action, detail, source)
  values (p_by, 'product', p.id::text, p.name, 'Same product as HELM',
          'HELM has ' || p.code || ' as "' || hname || '". Confirmed as the same product as "' || p.name || '".', 'item codes');
  return jsonb_build_object('ok', true);
end $$;
revoke all on function public.helm_code_same(text, text) from public, anon;
grant execute on function public.helm_code_same(text, text) to authenticated;

-- When HELM's list was last read, for the screens
create or replace function public.helm_code_mismatches() returns jsonb
language sql stable security definer set search_path = public as $$
  select case when public.is_active_user() then jsonb_build_object(
    'list', public.helm_code_mismatch_list(),
    'read_at', (select max(seen_at) from helm_products),
    'from', case when exists (select 1 from helm_products where seen_at > now() - interval '3 hours') then 'helm' else 'export' end)
  else jsonb_build_object('list', '[]'::jsonb) end
$$;
revoke all on function public.helm_code_mismatches() from public, anon;
grant execute on function public.helm_code_mismatches() to authenticated;

-- Every hour, at 23 minutes past: read HELM's product list
do $$ begin
  if not exists (select 1 from cron.job where jobname = 'helm-products') then
    perform cron.schedule('helm-products', '23 * * * *', $cron$
  select net.http_post(
    url := 'https://amuqewxxvlggtsyzbyry.supabase.co/functions/v1/helm-products',
    headers := jsonb_build_object('Content-Type', 'application/json', 'x-notify-key', public.notify_key()),
    body := '{}'::jsonb,
    timeout_milliseconds := 50000)
$cron$);
  end if;
end $$;
