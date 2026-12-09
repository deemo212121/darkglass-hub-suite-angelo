-- =====================================================================
-- 0507 — A Returned / Refunded eBay order can say which order it returns,
-- and (when ticked) put the unit back on Truck Stock.
--
-- Run AFTER 0506. Safe to rerun. Changes no existing order, listing or
-- Truck Stock row by itself — only returns saved from now on.
--
-- Adding a Returned / Refunded order on Parts Daily Report eBAY now asks
-- "Is this the order being returned?" (Shipped orders with the same Order ID,
-- or the same Part #):
--   * Yes → the return is linked to that order (return_of). The original
--     stays Shipped (its sale still counts in Sales; the return counts in
--     Returns, as before).
--     With "Part came back — put it back on Truck Stock" ticked, the return's
--     Qty goes back IN STOCK on the Truck Stock row that sale came off (never
--     more than the order sold, counting its other returns). What was put
--     back is kept on the return (return_restocked_row / _qty), so:
--       - deleting the return, unticking, or changing its Qty / Status takes
--         exactly that back off again;
--     and while a return has put units back, the original order's Status,
--     Qty, Part #, Branch and listing can't change, and it can't be deleted
--     (that would give the same unit back twice) — delete the return first.
--   * No → an Independent return, as before (nothing linked, nothing moved).
-- =====================================================================

set lock_timeout = '5s';

alter table ebay_orders add column if not exists return_of uuid references ebay_orders(id) on delete set null;
-- Ticked "put it back on Truck Stock".
alter table ebay_orders add column if not exists return_restock boolean not null default false;
-- What was actually put back, and where (so it can be undone exactly).
alter table ebay_orders add column if not exists return_restocked_row uuid references truck_stock(id) on delete set null;
alter table ebay_orders add column if not exists return_restocked_qty integer not null default 0;

create index if not exists ebay_orders_return_of_idx on ebay_orders(return_of) where return_of is not null;

-- ---------- 1. The return: put back / take back its units ----------
create or replace function ebay_order_return_restock()
returns trigger language plpgsql set search_path = public as $$
declare
  o        ebay_orders;  -- the order being returned
  t        truck_stock;
  v_row    uuid;
  v_others integer;
  v_want   integer;
  v_order  text;
begin
  -- Only these change what a return puts back.
  if tg_op = 'UPDATE' then
    if new.return_of is not distinct from old.return_of
       and new.return_restock is not distinct from old.return_restock
       and new.status is not distinct from old.status
       and new.quantity is not distinct from old.quantity then
      return new;
    end if;
  end if;

  -- Take back what this return put back before.
  if tg_op <> 'INSERT' then
    if coalesce(old.return_restocked_qty, 0) > 0 and old.return_restocked_row is not null then
      update truck_stock set quantity = greatest(quantity - old.return_restocked_qty, 0) where id = old.return_restocked_row;
    end if;
    if tg_op = 'DELETE' then
      return old;
    end if;
  end if;
  new.return_restocked_qty := 0;
  new.return_restocked_row := null;

  if new.return_of is null or not new.return_restock or new.status not in ('Returned', 'Refunded') then
    return new;
  end if;
  -- (company_id may not be stamped yet on insert — trg_ebay_orders_stamp runs after this one.)
  select * into o from ebay_orders where id = new.return_of;
  if o.id is null or (new.company_id is not null and o.company_id <> new.company_id) then
    return new;
  end if;
  v_order := coalesce(nullif(btrim(o.order_ext_id), ''), '(no order ID)');

  -- The row that sale came off: its Truck Stock → Sold line, else its listing's row, else the branch's row for the part.
  select truck_stock_id into v_row from truck_stock_status_lines
  where ebay_order_id = o.id and truck_stock_id is not null limit 1;
  if v_row is null then
    select stock_row_id into v_row from ebay_listings
    where sold_order_id = o.id and stock_row_id is not null limit 1;
  end if;
  if v_row is null and ebay_part_key(o.part_no) is not null then
    v_row := ebay_truck_stock_row(o.company_id, o.branch, o.part_no);
  end if;
  if v_row is null then
    raise exception 'Can''t put it back: % isn''t on %''s Truck Stock. Untick "put it back on Truck Stock" and add the unit on Truck Stock by hand.',
      coalesce(nullif(btrim(o.part_no), ''), '(no part #)'), o.branch;
  end if;

  -- Never more back than the order sold, counting its other returns.
  select coalesce(sum(return_restocked_qty), 0) into v_others
  from ebay_orders where return_of = o.id and id <> new.id;
  v_want := least(greatest(coalesce(new.quantity, 1), 1), greatest(coalesce(o.quantity, 1), 1) - v_others);
  if v_want <= 0 then
    raise exception 'Order % already has returns that put all % back on Truck Stock. Untick "put it back on Truck Stock".', v_order, o.quantity;
  end if;

  select * into t from truck_stock where id = v_row for update;
  if t.id is null then
    raise exception 'Can''t put it back: the Truck Stock row that sale came off is gone. Untick "put it back on Truck Stock" and add the unit by hand.';
  end if;
  if not t.status_auto_ebay and t.status not in ('in_stock', 'ebay') then
    if t.quantity > 0 then
      raise exception 'The Truck Stock row for % at % holds % marked %. Untick "put it back on Truck Stock" and put the unit back by hand.',
        t.part_no, t.branch, t.quantity, upper(t.status);
    end if;
    -- An empty row marked SOLD / USED / … by hand: the unit is back, so it is IN STOCK again.
    update truck_stock set quantity = v_want, status = 'in_stock' where id = v_row;
  else
    update truck_stock set quantity = quantity + v_want where id = v_row;
  end if;

  new.return_restocked_row := v_row;
  new.return_restocked_qty := v_want;
  return new;
end;
$$;

drop trigger if exists trg_ebay_orders_return_restock on ebay_orders;
create trigger trg_ebay_orders_return_restock
  before insert or update or delete on ebay_orders
  for each row execute function ebay_order_return_restock();

-- ---------- 2. The original: locked while a return has put units back ----------
create or replace function ebay_order_guard_returned()
returns trigger language plpgsql set search_path = public as $$
declare
  v_n     integer;
  v_order text := coalesce(nullif(btrim(old.order_ext_id), ''), '(no order ID)');
begin
  select coalesce(sum(return_restocked_qty), 0) into v_n
  from ebay_orders where return_of = old.id and return_restocked_qty > 0;
  if v_n = 0 then
    return case when tg_op = 'DELETE' then old else new end;
  end if;
  if tg_op = 'DELETE' then
    raise exception 'Order % has a return that put % back on Truck Stock. Delete that return first.', v_order, v_n;
  end if;
  if new.status is distinct from old.status
     or new.quantity is distinct from old.quantity
     or ebay_part_key(new.part_no) is distinct from ebay_part_key(old.part_no)
     or chain_norm_branch(new.branch) is distinct from chain_norm_branch(old.branch)
     or new.listing_id is distinct from old.listing_id
     or new.no_listing is distinct from old.no_listing then
    raise exception 'Order % has a return that put % back on Truck Stock, so its Status, Qty, Part #, Branch and listing can''t change. Delete that return first.', v_order, v_n;
  end if;
  return new;
end;
$$;

drop trigger if exists trg_ebay_orders_guard_returned on ebay_orders;
create trigger trg_ebay_orders_guard_returned
  before update or delete on ebay_orders
  for each row execute function ebay_order_guard_returned();

reset lock_timeout;

notify pgrst, 'reload schema';

-- Result (Results grid): the new columns and both triggers are there.
select
  (select count(*) from information_schema.columns
    where table_name = 'ebay_orders'
      and column_name in ('return_of', 'return_restock', 'return_restocked_row', 'return_restocked_qty')) as new_columns_of_4,
  (select count(*) from pg_trigger
    where tgname in ('trg_ebay_orders_return_restock', 'trg_ebay_orders_guard_returned')) as triggers_of_2;
