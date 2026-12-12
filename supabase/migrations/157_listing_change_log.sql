-- 157 (08-12-2026): every change to a listing is logged by the database itself, with what it was and what it became.
--
-- Why: the portal logged "Edited" with the names of the fields that changed, but not their values; pausing a listing or
-- setting it live again was not logged at all; and a change made from any other screen (or straight in the database)
-- was only logged if that screen remembered to. The owner (8 Dec): "make sure we are logging each edit and everything".
--
-- Now a trigger writes one activity_log row for every change to saved_products that changes something meaningful:
--   action   'Renamed' | 'Products changed' | 'Price changed' | 'Edited'
--   detail   "Products: 3 × Pyrex Glass Measuring Jug 1L → 1 × … 250ml + 1 × … 500ml + 1 × … 1L · Name: … → …"
--   before / after   the old and new value of each field that changed (the whole value, not cut short)
--   user_name        the signed-in person; or app.actor when the change is made in the database; else 'Database change'
-- and a second trigger logs 'Paused' / 'Set live again' on live_products.
-- From v2.120.0 the portal no longer writes its own 'Edited', 'Renamed' and 'Price changed' rows (these replace them).
--
-- Neither trigger can stop a save: any error inside is swallowed. Nothing here changes a listing.

-- Who is making the change: the signed-in person; else app.actor (set by whoever changes the database by hand); else
-- 'Database change'. Never fails: a session with no sign-in details at all still gets a name.
create or replace function public.log_actor() returns text
language plpgsql stable security definer set search_path = public as $$
declare who text;
begin
  begin
    select display_name into who from profiles where id = auth.uid();
  exception when others then who := null;
  end;
  return coalesce(nullif(who, ''), nullif(current_setting('app.actor', true), ''), 'Database change');
end $$;

-- "3 × Pyrex Glass Measuring Jug 1L + 1 × …" from a listing's components
create or replace function public.listing_products_text(p jsonb) returns text
language sql stable set search_path = public as $$
  select coalesce(string_agg(coalesce(nullif(c->>'qty', ''), '1') || ' × ' || coalesce(si.name, 'a product no longer in the portal'), ' + ' order by ord), 'none')
  from jsonb_array_elements(case when jsonb_typeof(p) = 'array' then p else '[]'::jsonb end) with ordinality t(c, ord)
  left join stock_items si on si.id::text = c->>'stockItemId'
$$;

-- A listing field's value in words (packaging, carrier and weight band by their names)
create or replace function public.listing_value_text(k text, v jsonb) returns text
language plpgsql stable set search_path = public as $$
declare st jsonb; t text; s text;
begin
  if v is null or v in ('null'::jsonb, '""'::jsonb, '[]'::jsonb, '{}'::jsonb) then return 'blank'; end if;
  if k = 'components' then return public.listing_products_text(v); end if;
  if jsonb_typeof(v) = 'boolean' then return case when v = 'true'::jsonb then 'yes' else 'no' end; end if;
  if k in ('carrierHistory', 'productsHistory') and jsonb_typeof(v) = 'array' then
    return jsonb_array_length(v) || case when jsonb_array_length(v) = 1 then ' dated entry' else ' dated entries' end
      || ' (up to ' || coalesce((select string_agg(x->>'to', ', ' order by x->>'to') from jsonb_array_elements(v) x), '?') || ')';
  end if;
  if jsonb_typeof(v) in ('array', 'object') then return v::text; end if;
  s := v #>> '{}';
  if k in ('packagingId', 'carrierId', 'carrierCatId') then
    select value into st from settings where key = 'app_settings';
    if k = 'packagingId' and jsonb_typeof(st->'packaging') = 'array' then
      select p->>'name' into t from jsonb_array_elements(st->'packaging') p where p->>'id' = s limit 1;
    elsif k = 'carrierId' and jsonb_typeof(st->'carriers') = 'object' then
      t := st->'carriers'->s->>'name';
    elsif k = 'carrierCatId' and jsonb_typeof(st->'carriers') = 'object' then
      select c->>'name' into t from jsonb_each(st->'carriers') ca, jsonb_array_elements(case when jsonb_typeof(ca.value->'categories') = 'array' then ca.value->'categories' else '[]'::jsonb end) c
        where c->>'id' = s limit 1;
    end if;
    return coalesce(t, s);
  end if;
  if k = 'serviceLevel' then return case s when 'nextday' then 'Next Day' when 'standard' then 'Standard' when 'prime' then 'Prime' else s end; end if;
  if k in ('sellPrice', 'adCost', 'costPrice', 'costPerItem', 'deliveryCharged') and s ~ '^-?[0-9]+(\.[0-9]+)?$' then
    return '£' || case when s::numeric = round(s::numeric, 2) then to_char(s::numeric, 'FM999999990.00') else rtrim(s::numeric::text, '0') end;
  end if;
  if k in ('refFee', 'returnsPct') and s ~ '^-?[0-9]+(\.[0-9]+)?$' then return s || '%'; end if;
  if k in ('weightKg', 'weightPerItem') and s ~ '^-?[0-9]+(\.[0-9]+)?$' then return s || 'kg'; end if;
  return s;
end $$;

-- The name people know each field by
create or replace function public.listing_field_label(k text) returns text
language sql immutable as $$
  select case k
    when 'components' then 'Products' when 'sellPrice' then 'Sell price' when 'packagingId' then 'Packaging' when 'carrierId' then 'Carrier'
    when 'carrierCatId' then 'Weight band' when 'serviceLevel' then 'Service' when 'listingSku' then 'Listing SKU' when 'asin' then 'ASIN'
    when 'itemId' then 'Item number' when 'refFee' then 'Fee' when 'feeCategory' then 'Fee category' when 'feeVerified' then 'Fee verified'
    when 'adCost' then 'Ad cost' when 'bundleQty' then 'Pack size' when 'weightKg' then 'Weight' when 'weightOverride' then 'Weight typed in'
    when 'weightPerItem' then 'Weight each' when 'costPrice' then 'Cost' when 'costPerItem' then 'Cost each' when 'channel' then 'Channel'
    when 'fulfilment' then 'Fulfilment' when 'brand' then 'Brand' when 'notes' then 'Notes' when 'vatZero' then 'Zero-rated VAT'
    when 'parcelSplit' then 'Split into parcels' when 'numParcels' then 'Parcels' when 'parcelWeights' then 'Parcel weights'
    when 'parcelWeightsOverride' then 'Parcel weights typed in' when 'parcelPackaging' then 'Packaging for each parcel'
    when 'supplierName' then 'Supplier' when 'supplierSku' then 'Supplier code' when 'supplierUrl' then 'Supplier link' when 'productUrl' then 'Product link'
    when 'monthlyVolume' then 'Monthly volume' when 'returnsPct' then 'Returns' when 'otherCodes' then 'Other codes' when 'ownPackaging' then 'Ships in its own packaging'
    when 'letterbox' then 'Letterbox' when 'barcode' then 'Barcode' when 'archived' then 'Archived' when 'useComponents' then 'Made from products'
    when 'deliveryCharged' then 'Delivery charged' when 'carrierHistory' then 'Earlier carriers (dated)' when 'productsHistory' then 'Earlier products (dated)'
    else k end
$$;

create or replace function public.listing_change_log() returns trigger
language plpgsql security definer set search_path = public as $$
declare
  -- who-did-what stamps the portal logs in their own words ("Sent for review", "Approved", "Went live"), and housekeeping
  skip text[] := array['name', 'lastEditedBy', 'lastEditedByName', 'submittedBy', 'submittedByName', 'submittedAt', 'reviewedBy', 'reviewedByName',
    'reviewedAt', 'reviewNote', 'reviewStatus', 'liveBy', 'liveByName', 'liveAt', 'createdBy', 'createdByName', 'createdAt', 'archivedAt', 'legacyPerItem', 'hunter'];
  pri text[] := array['components', 'sellPrice', 'packagingId', 'parcelPackaging', 'carrierId', 'carrierCatId', 'serviceLevel', 'listingSku', 'asin', 'itemId',
    'refFee', 'feeCategory', 'adCost', 'bundleQty', 'weightKg', 'parcelSplit', 'numParcels', 'parcelWeights', 'channel', 'archived'];
  od jsonb := coalesce(old.data, '{}'::jsonb);
  nd jsonb := coalesce(new.data, '{}'::jsonb);
  k text; ot text; nt text; parts text[] := '{}'; changed text[] := '{}';
  b jsonb := '{}'; a jsonb := '{}'; who text; act text; shown int := 8; cut int;
begin
  if old.name is distinct from new.name then
    parts := parts || ('Name: ' || coalesce(nullif(old.name, ''), 'blank') || ' → ' || coalesce(nullif(new.name, ''), 'blank'));
    changed := changed || 'name'::text;
    b := b || jsonb_build_object('name', old.name); a := a || jsonb_build_object('name', new.name);
  end if;
  for k in
    select u.fld from (select jsonb_object_keys(od) fld union select jsonb_object_keys(nd)) u
    where not (u.fld = any(skip)) and (od -> u.fld) is distinct from (nd -> u.fld)
    order by array_position(pri, u.fld) nulls last, u.fld
  loop
    ot := public.listing_value_text(k, od -> k); nt := public.listing_value_text(k, nd -> k);
    continue when ot = nt;   -- the same thing written another way ("3" and 3, blank and missing)
    -- product names are never cut short; anything else long (notes, links) is, and is whole in before/after
    cut := case when k = 'components' then 100000 else 200 end;
    parts := parts || (public.listing_field_label(k) || ': ' || case when length(ot) > cut then left(ot, cut - 2) || '…' else ot end
      || ' → ' || case when length(nt) > cut then left(nt, cut - 2) || '…' else nt end);
    changed := changed || k;
    b := b || jsonb_build_object(k, od -> k); a := a || jsonb_build_object(k, nd -> k);
  end loop;
  if coalesce(array_length(changed, 1), 0) = 0 then return new; end if;

  act := case when changed = array['name'] then 'Renamed'
              when 'components' = any(changed) then 'Products changed'
              when changed = array['sellPrice'] then 'Price changed'
              else 'Edited' end;
  who := public.log_actor();
  insert into activity_log (user_name, entity_type, entity_id, entity_name, action, detail, before, after, source)
  values (who, 'listing', new.id::text, new.name, act,
    array_to_string(parts[1:shown], ' · ') || case when array_length(parts, 1) > shown then ' · and ' || (array_length(parts, 1) - shown) || ' more' else '' end,
    b, a, 'auto');
  return new;
exception when others then
  return new;   -- the log must never stop a save
end $$;

create or replace trigger log_listing_changes after update on public.saved_products
  for each row when (old.data is distinct from new.data or old.name is distinct from new.name)
  execute function public.listing_change_log();

-- Pausing a live listing, and setting it live again (going live the first time and removing are logged by the portal)
create or replace function public.live_status_log() returns trigger
language plpgsql security definer set search_path = public as $$
declare who text; nm text;
begin
  if old.status is not distinct from new.status or not (old.status in ('live', 'paused') and new.status in ('live', 'paused')) then return new; end if;
  select name into nm from saved_products where id = new.saved_product_id;
  who := public.log_actor();
  insert into activity_log (user_name, entity_type, entity_id, entity_name, action, detail, before, after, source)
  values (who, 'listing', new.saved_product_id::text, nm, case when new.status = 'paused' then 'Paused' else 'Set live again' end, null,
    jsonb_build_object('status', old.status), jsonb_build_object('status', new.status), 'auto');
  return new;
exception when others then
  return new;
end $$;

create or replace trigger log_live_status after update of status on public.live_products
  for each row execute function public.live_status_log();

-- A listing's earlier products are kept the same way its earlier carriers are (migration 153): a screen that loaded the
-- listing before the history was written sends it back without it, and that must not wipe it.
-- data.productsHistory = [{ to, components, bundleQty }]: "up to and including `to` this listing was made of these".
-- The P&L (v2.120.0) weighs and costs an order on or before that day by what the listing was made of then.
-- Nothing writes this history by itself.
create or replace function public.saved_products_keep_carrier_history() returns trigger
language plpgsql set search_path = public as $$
begin
  if new.data is not null and old.data is not null then
    if (old.data ? 'carrierHistory') and not (new.data ? 'carrierHistory') then
      new.data := new.data || jsonb_build_object('carrierHistory', old.data -> 'carrierHistory');
    end if;
    if (old.data ? 'productsHistory') and not (new.data ? 'productsHistory') then
      new.data := new.data || jsonb_build_object('productsHistory', old.data -> 'productsHistory');
    end if;
  end if;
  return new;
end $$;

-- Data changed the same day, at the owner's instruction (logged by the triggers above, not run from here):
--   Amazon listings PYREX-3JUGS-03-X01-ND and PYREX-3JUGS-03-X001-ND: "Pyrex Glass Measuring Jug 1L - Pack of 3" (3 × 1L)
--   → "Pyrex Glass Measuring Jug Set 250ml + 500ml + 1L" (1 × 250ml + 1 × 500ml + 1 × 1L), each with
--   productsHistory [{ to: '2026-12-08', components: [3 × 1L], bundleQty: '3' }] so the eight orders already sent as
--   3 × 1L keep their weight (and so their postage band).
