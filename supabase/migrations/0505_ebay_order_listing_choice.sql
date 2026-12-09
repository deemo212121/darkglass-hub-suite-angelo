-- =====================================================================
-- 0505 — eBay order: say which listing sold (or none).
--
-- Run AFTER 0499. Safe to rerun. Changes no existing order or listing.
--
-- Until now a Shipped order (dated 11/25 on) picked a listing by itself:
-- the oldest Listed listing with the same part # at the same branch. When
-- adding an order the page now asks "There's a current listing for this
-- part — is that the one that sold?":
--   * Yes → the order keeps that listing (ebay_orders.listing_id). When the
--           order is Shipped, exactly that listing turns Sold and takes the
--           stock (0477), whatever its branch / listed date. It stays in
--           Listings under Sold (kept for monitoring, not deleted —
--           deleting a Sold listing would put its stock back).
--   * No  → independent order (ebay_orders.no_listing): no listing is
--           touched; the Shipped order takes its Qty straight off Truck
--           Stock (0499) and the listing stays Listed.
-- Orders without a choice (older ones, Import) work exactly as before.
-- =====================================================================

alter table ebay_orders add column if not exists listing_id uuid references ebay_listings(id) on delete set null;
alter table ebay_orders add column if not exists no_listing boolean not null default false;

create or replace function ebay_order_sells_listing()
returns trigger language plpgsql set search_path = public as $$
declare
  v_listing uuid;
  v_moved   boolean := false;
  v_check   boolean := true;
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
    -- No longer a sale (or now for a different part / branch / listing): put its listing / stock back.
    if old.status = 'Shipped' and (new.status <> 'Shipped' or v_moved) then
      perform ebay_order_unsold(new.id);
      update ebay_listings set status = 'Listed' where sold_order_id = new.id and status = 'Sold';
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

-- Result (Results grid): the two new columns exist.
select column_name, data_type from information_schema.columns
where table_name = 'ebay_orders' and column_name in ('listing_id', 'no_listing');
