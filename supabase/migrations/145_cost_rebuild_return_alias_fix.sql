-- 145: the nightly cost recalculation failed every night from 20 Nov 2026 ("column reference l.seq is ambiguous").
-- Applied 23 Nov 2026, 13:50. In the customer-return costing added by migration 142, the layers table was given the
-- short name "l", which is also a variable in cost_rebuild. Only that short name changes here (l -> ly); nothing else
-- in the routine does.
do $$
declare d text; n text;
begin
  select pg_get_functiondef(p.oid) into d from pg_proc p where p.proname = 'cost_rebuild' and p.pronamespace = 'public'::regnamespace;
  n := replace(d,
    'rc := (select sum(d.units * l.unit_cost) / nullif(sum(d.units), 0) from _draw d join _ly l on l.seq = d.seq',
    'rc := (select sum(d.units * ly.unit_cost) / nullif(sum(d.units), 0) from _draw d join _ly ly on ly.seq = d.seq');
  if n = d then raise notice 'cost_rebuild: the line is already corrected'; return; end if;
  execute n;
end $$;
