-- 149 — DPD: the label's parcel number and HELM's consignment number are the same parcel (v2.114.1, 3 Dec 2026)
--
-- A DPD label's tracking number is its 14-digit parcel number ("1550 5991 3068 44"). HELM records the same parcel
-- under its Consignment number, which is that number without its first four digits ("5991306844"). The portal keeps
-- the label's own number (the owner, 3 Dec 2026), so wherever a Dispatch label is matched to HELM's parcel by
-- tracking number the two have to be treated as one. Nothing changes for any other carrier.
--
-- NOT changed: returns_suggest. It was tried and put straight back: with the helper on the label side the planner can
-- no longer reach labels by their tracking index. (That function already takes 10 to 14 seconds as it stands, longer
-- than the API allows; it needs its own fix.) Until then a DPD parcel coming back is not suggested from its label.

-- The number HELM holds for a label's parcel
create or replace function public.helm_track(p_carrier text, p_tracking text) returns text
language sql immutable as $$
  select case when upper(coalesce(p_carrier, '')) = 'DPD' and p_tracking ~ '^[0-9]{14}$' then right(p_tracking, 10) else p_tracking end
$$;
grant execute on function public.helm_track(text, text) to authenticated, service_role;

do $$
declare
  r record; d text; n text; hits int;
begin
  for r in select * from (values
      ('care_find_order',         'hp.tracking = l.tracking',  'hp.tracking = public.helm_track(l.carrier, l.tracking)'),
      ('care_replacement_labels', ' p.tracking = l.tracking',  ' p.tracking = public.helm_track(l.carrier, l.tracking)'),
      ('order_audit',             'rp.tracking = r.tracking',  'rp.tracking = public.helm_track(r.carrier, r.tracking)'),
      -- HELM's tracking check: a DPD label whose parcel number ends in HELM's consignment number is the right label,
      -- so it is marked verified and keeps its own number instead of being "corrected" to HELM's.
      ('dispatch_apply_helm_tracking_run',
         'and upper(regexp_replace(_m.tracking, ''[^A-Za-z0-9]'', '''', ''g'')) in',
         'and public.helm_track(d.carrier, upper(regexp_replace(_m.tracking, ''[^A-Za-z0-9]'', '''', ''g''))) in')
    ) as t(fn, old, new)
  loop
    select pg_get_functiondef(p.oid) into d from pg_proc p join pg_namespace ns on ns.oid = p.pronamespace
     where ns.nspname = 'public' and p.proname = r.fn;
    if d is null then raise exception '149: function % not found', r.fn; end if;
    if position(r.new in d) > 0 then continue; end if;                          -- already done
    hits := (length(d) - length(replace(d, r.old, ''))) / length(r.old);
    if hits <> 1 then raise exception '149: expected one place to change in %, found %', r.fn, hits; end if;
    n := replace(d, r.old, r.new);
    execute n;
  end loop;
end $$;
