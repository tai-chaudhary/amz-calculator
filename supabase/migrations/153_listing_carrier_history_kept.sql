-- 153 (07-12-2026): a listing remembers which carrier it was on before it was moved.
-- data.carrierHistory = [{ to, carrierId, carrierCatId, serviceLevel }]: "up to and including `to` it shipped on this".
-- The P&L (v2.118.0) costs an order with no label on the carrier of the order's day, so moving a listing to another
-- carrier no longer re-costs its past orders.
-- This trigger only KEEPS that history: a screen that loaded the listing before the history was written sends the
-- listing back without it, and that must not wipe it. Sending an empty list on purpose still clears it.
-- Nothing writes history by itself: a carrier corrected on a listing still corrects its past orders, as before.
create or replace function public.saved_products_keep_carrier_history() returns trigger
language plpgsql set search_path = public as $$
begin
  if new.data is not null and old.data is not null and (old.data ? 'carrierHistory') and not (new.data ? 'carrierHistory') then
    new.data := new.data || jsonb_build_object('carrierHistory', old.data -> 'carrierHistory');
  end if;
  return new;
end $$;

drop trigger if exists keep_carrier_history on public.saved_products;
create trigger keep_carrier_history before update of data on public.saved_products
  for each row execute function public.saved_products_keep_carrier_history();

-- Data changed the same day, by hand, at the owner's instruction (recorded in the activity log, not run from here):
--   1. Cost Settings → carrierSurcharges: DPD "Peak surcharge" £0.30 a parcel, 2026-12-01 to 2027-01-04.
--   2. The 24 active listings on DHL (every listing with a parcel over 15kg) moved to DPD Next Day Parcel
--      (carrierId 'dpd', carrierCatId 'c1781172604152', serviceLevel 'nextday'), each with
--      carrierHistory [{ to: '2026-12-06', carrierId: 'carrier_1785263738510', carrierCatId: 'c1785263747894', serviceLevel: 'nextday' }].
