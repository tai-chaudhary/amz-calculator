-- 150 — Replacement requests: duplicates, and labels already in Dispatch (v2.115.0, 3 Dec 2026)
--
-- From the audit of 3 Dec 2026:
--   1. An order got two requests (RP-0013, RP-0017) and a label for each: nothing said the order already had one.
--   2. A label uploaded straight into Dispatch (RP-0010, RP-0018) was never tied to its request, which kept asking.
-- Three read/link functions for the portal, and one correction to which labels a request shows. No data is changed.

-- 1. What an order already has: its other replacement requests, and every label marked as a replacement for it.
create or replace function public.care_order_replacements(p_order_ref text, p_except uuid default null)
returns jsonb language plpgsql stable security definer set search_path to 'public' as $$
begin
  if not public.can_open('customer-care') then return jsonb_build_object('requests', '[]'::jsonb, 'labels', '[]'::jsonb); end if;
  if coalesce(public.inv_norm(p_order_ref), '') = '' then return jsonb_build_object('requests', '[]'::jsonb, 'labels', '[]'::jsonb); end if;
  return jsonb_build_object(
    'requests', coalesce((
      select jsonb_agg(jsonb_build_object('id', q.id, 'ref', q.ref, 'status', q.status, 'requested_at', q.requested_at, 'requested_by', q.requested_by,
               'decided_at', q.decided_at, 'decided_by', q.decided_by, 'upload_code', q.upload_code, 'label_uploaded_at', q.label_uploaded_at, 'items', q.items) order by q.requested_at)
        from replacement_requests q
       where public.inv_norm(q.order_ref) = public.inv_norm(p_order_ref) and q.status <> 'declined' and q.id is distinct from p_except), '[]'::jsonb),
    'labels', coalesce((
      select jsonb_agg(jsonb_build_object('id', l.id, 'upload_id', l.upload_id, 'code', u.code, 'ship_date', u.ship_date, 'status', l.status, 'created_at', l.created_at,
               'printed_at', l.printed_at, 'dispatched_at', l.dispatched_at, 'label_name', l.label_name,
               'request_ref', (select q.ref from replacement_requests q where q.upload_id = l.upload_id limit 1),
               'request_id', (select q.id from replacement_requests q where q.upload_id = l.upload_id limit 1)) order by l.created_at)
        from dispatch_labels l join dispatch_uploads u on u.id = l.upload_id
       where l.reason = 'replacement' and l.status <> 'cancelled' and public.inv_norm(l.original_ref) = public.inv_norm(p_order_ref)), '[]'::jsonb));
end $$;
grant execute on function public.care_order_replacements(text, uuid) to authenticated;

-- 2. Labels already in Dispatch that look like this request's: uploaded around the request, not marked as a
--    replacement, not the order's own first label, and going to the same postcode or the same customer (or the upload
--    was named after the request or the order). A suggestion for a person to confirm, never linked by itself: the
--    postcode on a picture label is sometimes misread.
create or replace function public.care_replacement_candidates(p_request uuid)
returns jsonb language plpgsql stable security definer set search_path to 'public' as $$
declare q replacement_requests%rowtype; pc text; cust text;
begin
  if not public.can_open('customer-care') then return '[]'::jsonb; end if;
  select * into q from replacement_requests where id = p_request;
  if q.id is null then return '[]'::jsonb; end if;
  select upper(regexp_replace(coalesce(h.postcode, ''), '\s', '', 'g')) into pc from helm_orders h where h.ref = q.order_ref limit 1;
  select coalesce(nullif(pc, ''), upper(regexp_replace(coalesce(o.postcode, ''), '\s', '', 'g'))), lower(regexp_replace(coalesce(o.customer, ''), '[^a-zA-Z]', '', 'g'))
    into pc, cust
    from (select 1) one left join lateral (
      select l.postcode, l.customer from dispatch_labels l
       where public.inv_norm(l.channel_ref) = public.inv_norm(q.order_ref) and coalesce(l.reason, '') = '' order by l.created_at limit 1) o on true;
  return coalesce((
    select jsonb_agg(to_jsonb(c) order by c.score desc, c.created_at desc) from (
      select l.id, l.upload_id, u.code, u.ship_date, u.title, l.created_at, u.uploaded_by_name uploaded_by, l.status, l.label_name, l.tracking, l.carrier,
             (select count(*) from dispatch_labels x where x.upload_id = l.upload_id and x.status <> 'cancelled' and x.id <> l.id) others_in_upload,
             m.same_postcode, m.same_customer, m.same_product, m.named,
             (case when m.same_postcode then 3 else 0 end + case when m.same_customer then 3 else 0 end + case when m.same_product then 2 else 0 end + case when m.named then 4 else 0 end) score
        from dispatch_labels l join dispatch_uploads u on u.id = l.upload_id
        cross join lateral (select
            coalesce(pc, '') <> '' and upper(regexp_replace(coalesce(l.postcode, ''), '\s', '', 'g')) = pc same_postcode,
            length(coalesce(cust, '')) >= 5 and lower(regexp_replace(coalesce(l.customer, ''), '[^a-zA-Z]', '', 'g')) = cust same_customer,
            exists (select 1 from jsonb_array_elements(coalesce(l.items, '[]'::jsonb)) li, jsonb_array_elements(coalesce(q.items, '[]'::jsonb)) qi
                     where public.inv_norm(li->>'code') <> '' and public.inv_norm(li->>'code') = public.inv_norm(qi->>'code')) same_product,
            (u.title ilike '%' || q.ref || '%' or (length(coalesce(q.order_ref, '')) >= 8 and u.title ilike '%' || q.order_ref || '%')) named) m
       where l.created_at >= date_trunc('day', q.requested_at) - interval '1 day'
         and l.status <> 'cancelled' and coalesce(l.reason, '') = ''
         and coalesce(public.inv_norm(l.channel_ref), '') <> public.inv_norm(q.order_ref)
         and (m.same_postcode or m.same_customer or m.named)
       limit 12) c), '[]'::jsonb);
end $$;
grant execute on function public.care_replacement_candidates(uuid) to authenticated;

-- 3. Tie a label that is already in Dispatch to its request: exactly what the upload on the request does when it
--    saves. The label is marked as a replacement for the order; the request and its case record it. Admins only.
create or replace function public.care_link_replacement_label(p_request uuid, p_label uuid, p_by text)
returns jsonb language plpgsql security definer set search_path to 'public' as $$
declare q replacement_requests%rowtype; l dispatch_labels%rowtype; u dispatch_uploads%rowtype; what text; who text := coalesce(nullif(trim(p_by), ''), 'Someone');
  ts text := to_char(now() at time zone 'utc', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"');
begin
  if not public.is_admin() then raise exception 'Only an admin can add the replacement''s label'; end if;
  select * into q from replacement_requests where id = p_request for update;
  if q.id is null then raise exception 'That replacement request is not there any more'; end if;
  if q.status <> 'approved' then raise exception 'Approve the request before adding its label'; end if;
  select * into l from dispatch_labels where id = p_label for update;
  if l.id is null or l.status = 'cancelled' then raise exception 'That label is not in Dispatch any more'; end if;
  if coalesce(l.reason, '') = 'replacement' and public.inv_norm(l.original_ref) <> public.inv_norm(q.order_ref) then
    raise exception 'That label is already the replacement for another order (%)', l.original_ref; end if;
  if exists (select 1 from replacement_requests x where x.upload_id = l.upload_id and x.id <> q.id)
     and (select count(*) from dispatch_labels x where x.upload_id = l.upload_id and x.status <> 'cancelled') = 1 then
    raise exception 'That label already belongs to another replacement request'; end if;
  select * into u from dispatch_uploads where id = l.upload_id;
  update dispatch_labels set reason = 'replacement', original_ref = q.order_ref,
         note = left('Replacement ' || q.ref || ' for ' || q.order_ref || coalesce(' — ' || nullif(q.note, ''), ''), 240)
   where id = l.id;
  what := 'Replacement label linked — batch ' || coalesce(u.code, '?') || ', already in Dispatch (uploaded '
          || to_char(l.created_at at time zone 'Europe/London', 'DD-MM-YYYY HH24:MI') || coalesce(' by ' || nullif(u.uploaded_by_name, ''), '') || ')';
  update replacement_requests set
         upload_id = coalesce(upload_id, l.upload_id), upload_code = coalesce(upload_code, u.code),
         label_uploaded_at = coalesce(label_uploaded_at, l.created_at), label_uploaded_by = coalesce(label_uploaded_by, nullif(u.uploaded_by_name, ''), who),
         updated_at = now(), history = coalesce(history, '[]'::jsonb) || jsonb_build_array(jsonb_build_object('at', ts, 'by', who, 'what', what))
   where id = q.id returning * into q;
  if q.complaint_id is not null then
    update complaints set replacement_ref = coalesce(replacement_ref, q.ref), updated_at = now(),
           history = coalesce(history, '[]'::jsonb) || jsonb_build_array(jsonb_build_object('at', ts, 'by', who, 'what', 'Replacement ' || q.ref || ': label linked — batch ' || coalesce(u.code, '?')))
     where id = q.complaint_id;
  end if;
  return to_jsonb(q);
end $$;
grant execute on function public.care_link_replacement_label(uuid, uuid, text) to authenticated;

-- 4. A request shows its own labels. It used to show ANY replacement label for the same order uploaded after it was
--    asked for, so two requests for one order each showed both labels. A label that belongs to another request's
--    upload is now left to that request.
do $$
declare d text; old text := 'and l.created_at >= q.requested_at))'; new text := 'and l.created_at >= q.requested_at' || chr(10)
  || '          and not exists (select 1 from replacement_requests q2 where q2.upload_id = l.upload_id and q2.id <> q.id)))';
begin
  select pg_get_functiondef(p.oid) into d from pg_proc p join pg_namespace ns on ns.oid = p.pronamespace where ns.nspname = 'public' and p.proname = 'care_replacement_labels';
  if position('q2.upload_id = l.upload_id' in d) > 0 then return; end if;
  if (length(d) - length(replace(d, old, ''))) / length(old) <> 1 then raise exception '150: care_replacement_labels is not as expected'; end if;
  execute replace(d, old, new);
end $$;
