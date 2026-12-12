-- 151 — Refund requests: approving IS refunding (v2.116.0, the owner, 3 Dec 2026)
-- "Approved should automatically mean refunded: the approval only happens when the refund has been processed."
-- A request now goes from requested straight to paid in one step, by an admin. The old two steps still work for any
-- request already approved. An Off Shore refund's stock goes back on that one step too. No data is changed.
create or replace function public.refunds_rules() returns trigger
language plpgsql security definer set search_path to 'public' as $function$
begin
  if coalesce(current_setting('app.undoing', true), '') = 'on' then return new; end if;
  if new.status is distinct from old.status then
    if new.status in ('approved', 'declined') and not public.is_admin() then raise exception 'Only an admin can approve or decline a refund'; end if;
    if new.status = 'paid' and old.status = 'requested' and not public.is_admin() then raise exception 'Only an admin can approve a refund'; end if;
    if new.status = 'paid' and old.status not in ('approved', 'requested') then raise exception 'This refund has already been %', old.status; end if;
  end if;
  new.updated_at := now();
  return new;
end $function$;

-- The Off Shore restock: in the function...
do $$
declare d text; old text := 'or new.status <> ''approved'' or old.status <> ''requested'''; new text := 'or new.status not in (''approved'', ''paid'') or old.status <> ''requested''';
begin
  select pg_get_functiondef(p.oid) into d from pg_proc p join pg_namespace ns on ns.oid = p.pronamespace where ns.nspname = 'public' and p.proname = 'refunds_offshore_restock';
  if position(new in d) > 0 then return; end if;
  if (length(d) - length(replace(d, old, ''))) / length(old) <> 1 then raise exception '151: refunds_offshore_restock is not as expected'; end if;
  execute replace(d, old, new);
end $$;

-- ...and in the trigger's own WHEN clause, which named 'approved' only (found by the dry run)
drop trigger if exists refunds_offshore_restock on public.refunds;
create trigger refunds_offshore_restock after update of status on public.refunds for each row
  when (new.reason = 'offshore' and new.status in ('approved', 'paid') and old.status = 'requested')
  execute function public.refunds_offshore_restock();
