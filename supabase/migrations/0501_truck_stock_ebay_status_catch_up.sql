-- 0501: Catch-up for Truck Stock Status EBAY (same rule as 0482).
--
-- Why: 0482 turns an IN STOCK row into EBAY (automatic) when its Listed eBay
-- listings cover every unit. It re-checks a row when a listing is added /
-- changed / removed, or when the row's Qty / Part # / Branch changes. A row
-- whose Status was set back to IN STOCK by hand (page or Import) after its
-- listing already existed is never re-checked, so it can stay IN STOCK while
-- every unit is listed (On eBay = Qty, Available 0).
--
-- What this does (once, safe to rerun):
--   IN STOCK rows with Qty > 0 whose Listed listings cover every unit
--   -> EBAY, marked automatic (so they go back to IN STOCK by themselves when
--   a listing is Ended / Undone). Quantities are not changed. The listing ->
--   row match is the same one a sale uses (ebay_truck_stock_row, 0481).
-- Every change shows in the row's History (0464). Raises a notice with the count.

set lock_timeout = '5s';

do $$
declare
  v_n integer;
begin
  perform set_config('ahs.ebay_status_sync', 'on', true);
  with per_row as (
    select ebay_truck_stock_row(l.company_id, l.branch, l.part_no) as row_id,
           sum(greatest(l.quantity, 0)) as units
    from ebay_listings l
    where l.status = 'Listed'
    group by 1
  )
  update truck_stock t
     set status = 'ebay',
         status_auto_ebay = true
    from per_row p
   where t.id = p.row_id
     and t.status = 'in_stock'
     and t.quantity > 0
     and p.units >= t.quantity;
  get diagnostics v_n = row_count;
  perform set_config('ahs.ebay_status_sync', 'off', true);
  raise notice '0501: % IN STOCK row(s) set to EBAY (every unit listed).', v_n;
end;
$$;

reset lock_timeout;

-- Check (shown in the Results grid — the SQL Editor hides the notice above):
-- rows set EBAY automatically, and IN STOCK rows still fully listed (should be 0).
with per_row as (
  select ebay_truck_stock_row(l.company_id, l.branch, l.part_no) as row_id,
         sum(greatest(l.quantity, 0)) as units
  from ebay_listings l
  where l.status = 'Listed'
  group by 1
)
select
  (select count(*) from truck_stock where status = 'ebay' and status_auto_ebay) as ebay_automatic_rows,
  (select count(*) from truck_stock t join per_row p on p.row_id = t.id
    where t.status = 'in_stock' and t.quantity > 0 and p.units >= t.quantity) as still_in_stock_fully_listed;
