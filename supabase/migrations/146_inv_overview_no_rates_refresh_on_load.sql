-- 146: the Inventory page came back empty (every figure 0) whenever the sales rates were marked for recalculation,
-- e.g. after saving a SKU link (23 Nov 2026, 12:34 to 12:45). Applied 23 Nov 2026, 13:57. inv_overview recalculated
-- the rates while the page loaded; that takes about 50 seconds and a page request is allowed 8. The rates are
-- recalculated every half hour by the "inv-rates" job, so the page no longer does it: it shows the rates it has.
do $$
declare d text; n text;
begin
  select pg_get_functiondef(p.oid) into d from pg_proc p where p.proname = 'inv_overview' and p.pronamespace = 'public'::regnamespace;
  n := replace(d,
    E'  if m.started_at is not null and (m.rates_at is null or m.rates_at < now() - interval ''3 hours'') then\n    perform public.inv_refresh_rates();\n    select * into m from inv_meta where id = 1;\n  end if;\n',
    E'  -- sales rates are recalculated by the half-hourly "inv-rates" job, never while the page loads (migration 146)\n');
  if n = d then raise notice 'inv_overview: already changed'; return; end if;
  execute n;
end $$;
