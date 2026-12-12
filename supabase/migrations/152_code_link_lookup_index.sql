-- 152 (07-12-2026): New Orders in Dispatch stopped loading whenever there were many open orders.
-- Working out what's in each order looked through every linked code, one at a time, for every line
-- of every order: about 10 seconds with 500 open orders, and the screen is only allowed 8.
-- This index lets that lookup go straight to the code. It adds nothing else and changes no result.
create index if not exists inv_channel_skus_person_norm_idx
  on public.inv_channel_skus (public.inv_norm(sku))
  where source = 'portal' and how = 'person';
analyze public.inv_channel_skus;
