-- 159 · Replacements in two steps, and every one logged — v2.122.0, 12-12-2026
--
-- The owner (12 Dec): approval and the label are two steps. An admin approves or declines a replacement request (with
-- comments if needed); once approved, the label is made and added on the request — by an admin OR the office
-- (Jignesh: Cases & Refunds plus Dispatch access). Every replacement must be logged wherever it was arranged:
--   - Order Audit's "Arrange a replacement" now opens a request (the screens; nothing here).
--   - A label marked as a replacement straight in Dispatch, with no request for that order, gets a request made by
--     itself (source 'dispatch'): it waits for an admin's approval like any other, already carrying its label.

alter table public.replacement_requests add column if not exists source text not null default 'request';

-- Who may add an approved replacement's label
create or replace function public.can_add_replacement_label() returns boolean language sql stable security definer set search_path to 'public' as $$
  select public.is_admin() or (public.can_open('customer-care') and public.can_open('dispatch'))
$$;
grant execute on function public.can_add_replacement_label() to authenticated;

create or replace function public.replacement_requests_rules() returns trigger
language plpgsql security definer set search_path to 'public' as $fn$
begin
  if tg_op = 'INSERT' then
    if new.status <> 'requested' then raise exception 'A replacement starts as a request'; end if;
    if jsonb_typeof(new.items) <> 'array' or jsonb_array_length(new.items) = 0 then raise exception 'Say what is to be sent'; end if;
    return new;
  end if;
  if new.status is distinct from old.status then
    if old.status <> 'requested' then raise exception 'This request has already been %', old.status; end if;
    if not public.is_admin() then raise exception 'Only an admin can approve or decline a replacement'; end if;
  end if;
  if (new.upload_id is distinct from old.upload_id or new.label_uploaded_at is distinct from old.label_uploaded_at) then
    if new.status <> 'approved' then raise exception 'The label goes on once the replacement is approved'; end if;
    if not public.can_add_replacement_label() then raise exception 'Only an admin or the office can add the replacement''s label'; end if;
  end if;
  new.updated_at := now();
  return new;
end $fn$;

-- Linking a label that is already in Dispatch: the same people
do $do$
declare src text;
begin
  select prosrc into src from pg_proc where proname = 'care_link_replacement_label' and pronamespace = 'public'::regnamespace;
  if position('if not public.is_admin() then raise exception ''Only an admin can add the replacement''''s label''; end if;' in src) = 0 then
    raise exception 'care_link_replacement_label is not the expected version — not changed';
  end if;
  src := replace(src, 'if not public.is_admin() then raise exception ''Only an admin can add the replacement''''s label''; end if;',
                      'if not public.can_add_replacement_label() then raise exception ''Only an admin or the office can add the replacement''''s label''; end if;');
  execute format('create or replace function public.care_link_replacement_label(p_request uuid, p_label uuid, p_by text) returns jsonb language plpgsql security definer set search_path to %L as %s', 'public', quote_literal(src));
end $do$;

-- A replacement label made straight in Dispatch, for an order with no replacement request: a request is made so it is logged
create or replace function public.replacement_from_dispatch() returns trigger
language plpgsql security definer set search_path to 'public' as $fn$
declare u dispatch_uploads%rowtype; car text; its jsonb;
begin
  if coalesce(new.reason, '') <> 'replacement' or coalesce(trim(new.original_ref), '') = '' or new.status = 'cancelled' then return new; end if;
  if tg_op = 'UPDATE' and coalesce(old.reason, '') = 'replacement' then return new; end if;
  -- Already logged: a request carries this upload, or the order has a live request (asked for, or approved) from the last 60 days
  if exists (select 1 from replacement_requests q where q.upload_id = new.upload_id) then return new; end if;
  if exists (select 1 from replacement_requests q where public.inv_norm(q.order_ref) = public.inv_norm(new.original_ref)
             and q.status <> 'declined' and q.requested_at > now() - interval '60 days') then return new; end if;
  select * into u from dispatch_uploads where id = new.upload_id;
  select b.carrier into car from dispatch_batches b where b.id = new.batch_id;
  select coalesce(jsonb_agg(jsonb_build_object('code', i->>'code', 'name', coalesce(i->>'name', i->>'code'), 'qty', greatest(1, coalesce(nullif(i->>'qty', '')::numeric, 1)))), '[]'::jsonb)
    into its from jsonb_array_elements(case when jsonb_typeof(new.items) = 'array' then new.items else '[]'::jsonb end) i;
  if jsonb_array_length(its) = 0 then its := jsonb_build_array(jsonb_build_object('code', null, 'name', coalesce(nullif(new.label_name, ''), 'Replacement'), 'qty', 1)); end if;
  insert into replacement_requests (order_ref, carrier, items, reason, note, status, source, requested_by, requested_at,
                                    upload_id, upload_code, label_uploaded_at, label_uploaded_by, created_by, history)
  values (new.original_ref, car, its, 'other',
          left('Label made in Dispatch without a request' || coalesce(' — ' || nullif(new.note, ''), ''), 500), 'requested', 'dispatch',
          coalesce(nullif(u.uploaded_by_name, ''), 'Dispatch'), now(), new.upload_id, u.code, new.created_at, nullif(u.uploaded_by_name, ''), 'Portal',
          jsonb_build_array(jsonb_build_object('at', to_char(now() at time zone 'utc', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'), 'by', 'Portal',
            'what', 'Logged by itself: a replacement label for ' || new.original_ref || ' was made in Dispatch (batch ' || coalesce(u.code, '?')
                    || coalesce(', by ' || nullif(u.uploaded_by_name, ''), '') || ') with no request. Waiting for an admin to approve it.')));
  return new;
exception when others then
  -- Logging must never stop a label being saved in Dispatch
  raise warning 'replacement_from_dispatch: % (label %)', sqlerrm, new.id;
  return new;
end $fn$;
drop trigger if exists replacement_from_dispatch on public.dispatch_labels;
create trigger replacement_from_dispatch after insert or update of reason on public.dispatch_labels
  for each row execute function public.replacement_from_dispatch();
