-- =====================================================================
-- 0506 — Changing Qty on a Shipped eBay order updates Truck Stock.
--
-- Run AFTER 0505. Safe to rerun. Changes no existing order, listing or
-- Truck Stock row by itself — only later edits behave differently.
--
-- Until now (0499 / 0505) a Shipped order took its Qty off Truck Stock once;
-- editing the order's Qty afterwards (1 → 2, or 2 → 1) changed nothing on
-- Truck Stock. Now, for an order that took its units straight off Truck
-- Stock (an Independent order — not sold through a listing):
--   * Qty changed → what it took goes back, then the new Qty is taken
--     (never below 0; flagged on Truck Stock → Sold when there isn't enough),
--     and its Truck Stock → Sold line shows the new Qty.
-- An order sold through a listing is left alone: the listing's own Qty is
-- what came off Truck Stock (0477). A Qty change never makes an order pick
-- up a listing it wasn't tied to.
-- Everything else is exactly as in 0505.
-- =====================================================================

create or replace function ebay_order_sells_listing()
returns trigger language plpgsql set search_path = public as $$
declare
  v_listing  uuid;
  v_moved    boolean := false;
  v_qty      boolean := false;
  v_check    boolean := true;
begin
  if tg_op = 'DELETE' then
    update ebay_listings set status = 'Listed' where sold_order_id = old.id and status = 'Sold';
    perform ebay_order_unsold(old.id);
    return old;
  end if;

  if tg_op = 'UPDATE' then
    v_moved := ebay_part_key(new.part_no) is distinct from ebay_part_key(old.part_no)
            or chain_norm_branch(new.branch) is distinct from chain_norm_branch(old.branch)
            or new.listing_id is distinct from old.listing_id
            or new.no_listing is distinct from old.no_listing;
    -- Qty changed on an order that took its units straight off Truck Stock (no listing).
    v_qty := new.quantity is distinct from old.quantity
         and not exists (select 1 from ebay_listings where sold_order_id = new.id and status = 'Sold');
    -- No longer a sale (or now for a different part / branch / listing / Qty): put its listing / stock back.
    if old.status = 'Shipped' and (new.status <> 'Shipped' or v_moved or v_qty) then
      perform ebay_order_unsold(new.id);
      update ebay_listings set status = 'Listed' where sold_order_id = new.id and status = 'Sold';
    end if;
    -- Only the Qty changed on a Shipped order: take the new Qty the same way, no listing search.
    if v_qty and not v_moved and old.status = 'Shipped' and new.status = 'Shipped' then
      perform ebay_order_to_sold(new.id);
      return null;
    end if;
    -- Only look again when it just became Shipped or its part / branch / date / listing changed.
    v_check := old.status is distinct from 'Shipped' or v_moved or new.order_date is distinct from old.order_date;
  end if;

  if v_check and new.status = 'Shipped' then
    if exists (select 1 from ebay_listings where sold_order_id = new.id)
       or exists (select 1 from truck_stock_status_lines where ebay_order_id = new.id) then
      null; -- already sold through a listing / already on Truck Stock → Sold
    elsif new.listing_id is not null then
      -- The listing picked when the order was added ("Yes, that one sold").
      select l.id into v_listing from ebay_listings l
      where l.id = new.listing_id and l.company_id = new.company_id and l.status = 'Listed'
      for update;
    elsif not new.no_listing
          and new.order_date >= date '2026-11-25'
          and ebay_part_key(new.part_no) is not null then
      -- No choice made: the oldest Listed listing at its branch, as before (0477 / 0499).
      select l.id into v_listing from ebay_listings l
      where l.company_id = new.company_id
        and l.status = 'Listed'
        and chain_norm_branch(l.branch) = chain_norm_branch(new.branch)
        and ebay_part_key(l.part_no) = ebay_part_key(new.part_no)
        and l.listed_date <= new.order_date
      order by l.listed_date, l.created_at
      limit 1
      for update;
    end if;
    if v_listing is not null then
      update ebay_listings set status = 'Sold', sold_order_id = new.id, stock_skip = false where id = v_listing;
    end if;
    perform ebay_order_to_sold(new.id);
  end if;
  return null;
end;
$$;

notify pgrst, 'reload schema';

-- Result (Results grid): the function now has the Qty check.
select position('v_qty' in prosrc) > 0 as qty_change_handled
from pg_proc where proname = 'ebay_order_sells_listing';
