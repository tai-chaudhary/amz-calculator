-- 154 (07-12-2026): the same code, a different product in HELM and in the portal.
-- On 3 and 4 Dec three Clear glue orders went out as Washable: HELM's code for the Clear glue was the Product SKU of
-- the Washable glue here, and a packing-slip code that is one of our SKUs is taken as that product with nobody
-- checking. v2.119.0 holds such an order at upload. This migration is the database side:
--   * helm_code_mismatches(): every one of our live products whose SKU HELM uses for a product with a different name
--     (HELM's names come from its product export, kept in dispatch_item_units with source 'helm').
--   * helm_code_meaning(code, name): the same question for one code, for the product forms.
--   * helm_code_same(code, by): an admin says the two ARE the same product. The portal's name at that moment is kept
--     (same_as), so renaming the product later asks again.
--   * the morning database check also reports any mismatch (to the same place its other failures go).
-- Nothing existing changes except db_selftest_daily, which gains the extra lines.

alter table public.dispatch_item_units
  add column if not exists same_as text,
  add column if not exists same_by text,
  add column if not exists same_at timestamptz;

create or replace function public.helm_code_mismatch_list() returns jsonb
language sql stable security definer set search_path = public as $$
  select coalesce(jsonb_agg(jsonb_build_object('code', p.code, 'helm_name', u.name, 'portal_name', p.name, 'product_id', p.id) order by p.code), '[]'::jsonb)
  from dispatch_item_units u join inv_products p on p.code_key = u.code_key
  where u.source = 'helm' and p.active
    -- HELM's own single product under this code (a bundle is something else)
    and jsonb_array_length(coalesce(u.components, '[]'::jsonb)) = 1
    and public.inv_norm(u.components -> 0 ->> 'code') = u.code_key
    and coalesce(nullif(u.components -> 0 ->> 'units', '')::numeric, 1) = 1
    and coalesce(u.name, '') <> ''
    and public.inv_norm(u.name) <> public.inv_norm(p.name)
    and (u.same_as is null or public.inv_norm(u.same_as) <> public.inv_norm(p.name))
$$;
revoke all on function public.helm_code_mismatch_list() from public, anon, authenticated;

create or replace function public.helm_code_mismatches() returns jsonb
language sql stable security definer set search_path = public as $$
  select case when public.is_active_user() then public.helm_code_mismatch_list() else '[]'::jsonb end
$$;
revoke all on function public.helm_code_mismatches() from public, anon;
grant execute on function public.helm_code_mismatches() to authenticated;

create or replace function public.helm_code_meaning(p_code text, p_name text) returns jsonb
language sql stable security definer set search_path = public as $$
  select (
    select jsonb_build_object('code', u.code, 'helm_name', u.name)
    from dispatch_item_units u
    where public.is_active_user() and u.code_key = public.inv_norm(p_code) and u.source = 'helm'
      and jsonb_array_length(coalesce(u.components, '[]'::jsonb)) = 1
      and public.inv_norm(u.components -> 0 ->> 'code') = u.code_key
      and coalesce(nullif(u.components -> 0 ->> 'units', '')::numeric, 1) = 1
      and coalesce(u.name, '') <> '' and coalesce(btrim(p_name), '') <> ''
      and public.inv_norm(u.name) <> public.inv_norm(p_name)
      and (u.same_as is null or public.inv_norm(u.same_as) <> public.inv_norm(p_name))
    limit 1)
$$;
revoke all on function public.helm_code_meaning(text, text) from public, anon;
grant execute on function public.helm_code_meaning(text, text) to authenticated;

create or replace function public.helm_code_same(p_code text, p_by text) returns jsonb
language plpgsql security definer set search_path = public as $$
declare k text := public.inv_norm(p_code); p inv_products%rowtype; u dispatch_item_units%rowtype;
begin
  if not public.is_admin() then raise exception 'Only an admin can say two products are the same'; end if;
  select * into p from inv_products where code_key = k;
  if p.id is null then raise exception 'No product with SKU %', p_code; end if;
  select * into u from dispatch_item_units where code_key = k and source = 'helm';
  if u.code_key is null then raise exception 'HELM''s product list has no %', p_code; end if;
  update dispatch_item_units set same_as = p.name, same_by = p_by, same_at = now() where code_key = k;
  insert into activity_log (user_name, entity_type, entity_id, entity_name, action, detail, source)
  values (p_by, 'product', p.id::text, p.name, 'Same product as HELM',
          'HELM has ' || p.code || ' as "' || coalesce(u.name, '') || '". Confirmed as the same product as "' || p.name || '".', 'item codes');
  return jsonb_build_object('ok', true);
end $$;
revoke all on function public.helm_code_same(text, text) from public, anon;
grant execute on function public.helm_code_same(text, text) to authenticated;

-- The morning check: its own tests as before, plus any code HELM and the portal disagree on
create or replace function public.db_selftest_daily() returns void language plpgsql security definer set search_path = public as $$
declare r jsonb; bad jsonb; clash jsonb;
begin
  r := public.db_selftest();
  select jsonb_agg(x) into bad from jsonb_array_elements(r) x where not (x ->> 'ok')::boolean;
  select jsonb_agg(jsonb_build_object('name', 'HELM and the portal mean different products by ' || (m ->> 'code'), 'ok', false,
           'detail', 'HELM: ' || (m ->> 'helm_name') || ' · portal: ' || (m ->> 'portal_name') || '. Orders with it are held at upload. Inventory → Item codes'))
    into clash from jsonb_array_elements(public.helm_code_mismatch_list()) m;
  if clash is not null then bad := coalesce(bad, '[]'::jsonb) || clash; end if;
  if bad is not null then perform public.queue_event('db_check_failed', jsonb_build_object('failed', bad, 'total', jsonb_array_length(r) + 1)); end if;
end $$;
revoke all on function public.db_selftest_daily() from public, anon, authenticated;
