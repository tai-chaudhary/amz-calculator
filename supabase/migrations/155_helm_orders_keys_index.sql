-- 155 (07-12-2026): the database was restarting every five minutes.
-- Two jobs run every five minutes to copy HELM's Prime and Premium tags onto labels not yet dispatched
-- (dispatch_follow_helm_prime / _premium). For each such label they looked through every HELM order to find the one
-- with the same order number, because nothing let the database go straight to it. With 789 labels not marked
-- dispatched and 13,362 HELM orders that was over ten million checks a run, in two jobs at once; the server ran out
-- of memory about 50 seconds in and restarted. This index lets it find a HELM order by any of its numbers directly.
-- It adds nothing else and changes no result.
create index if not exists helm_orders_keys_gin on public.helm_orders using gin (keys);
analyze public.helm_orders;
