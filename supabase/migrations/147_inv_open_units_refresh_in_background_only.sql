-- 147: the second cause of the Inventory page coming back empty (23 Nov 2026). Applied 23 Nov 2026, 14:00. The page
-- keeps a list of open orders that it treated as good for 3 minutes, while the background job refreshed it only every
-- 10. For the other 7 minutes the page worked the list out itself as it loaded. That normally takes 2 to 4 seconds; on
-- 23 Nov it took 7 to 14, and a page request is allowed 8, so the page failed. Now the job runs every 3 minutes and the
-- page uses the list it has (it only works it out itself if the list is over 15 minutes old: the job has stopped).
do $$
declare d text; n text;
begin
  select pg_get_functiondef(p.oid) into d from pg_proc p where p.proname = 'inv_open_units_cached' and p.pronamespace = 'public'::regnamespace;
  n := replace(d, 'at > now() - interval ''3 minutes''', 'at > now() - interval ''15 minutes''');
  if n <> d then execute n; end if;
  perform cron.alter_job((select jobid from cron.job where jobname = 'inv-open-units'), schedule := '*/3 * * * *');
end $$;
