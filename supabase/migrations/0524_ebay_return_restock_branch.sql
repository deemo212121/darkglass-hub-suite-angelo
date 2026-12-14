-- =====================================================================
-- 0524 — A returned eBay part goes back on the branch it was mailed to
--        (Atlanta), not the branch that shipped it.
--
-- Run AFTER 0516 / 0521. Safe to rerun. Changes no existing order or
-- Truck Stock row by itself — only returns saved from now on.
--
-- Every eBay return is mailed to Atlanta. Before, "Part came back … put it
-- back on Truck Stock" (0516) added the unit to the row the sale came off
-- (e.g. Memphis), so Memphis showed a part it doesn't have.
--
-- Now a return can say where the part is back (return_restock_branch; the
-- eBay page picks Atlanta by default):
--   * the unit goes on that branch's row for the part (same Part #, or the
--     Part # with a description after it), an IN STOCK row first;
--   * if that branch has no row for the part, a new IN STOCK row is added
--     (Part #, description, brand and cost copied from the row the sale came
--     off; note "eBay return of order …");
--   * if its only row is marked SOLD / USED / … by hand and still holds
--     units, nothing is guessed: it says so, and the unit is put back by hand.
--   No branch given (blank) = as before: the row that sale came off.
--   Deleting the return, unticking, or changing its Qty / Status / branch
--   takes exactly what it put back off again (a row it added stays, at 0).
-- =====================================================================

set lock_timeout = '5s';

-- Where the returned part is back (blank = the row that sale came off).
alter table ebay_orders add column if not exists return_restock_branch text;

create or replace function ebay_order_return_restock()
returns trigger language plpgsql set search_path = public as $$
declare
  o        ebay_orders;  -- the order being returned
  t        truck_stock;
  src      truck_stock;  -- the row that sale came off (copied for a new row)
  v_row    uuid;
  v_sale   uuid;
  v_branch text;
  v_others integer;
  v_want   integer;
  v_order  text;
begin
  -- Only these change what a return puts back.
  if tg_op = 'UPDATE' then
    if new.return_of is not distinct from old.return_of
       and new.return_restock is not distinct from old.return_restock
       and new.return_restock_branch is not distinct from old.return_restock_branch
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

  -- Never more back than the order sold, counting its other returns.
  select coalesce(sum(return_restocked_qty), 0) into v_others
  from ebay_orders where return_of = o.id and id <> new.id;
  v_want := least(greatest(coalesce(new.quantity, 1), 1), greatest(coalesce(o.quantity, 1), 1) - v_others);
  if v_want <= 0 then
    raise exception 'Order % already has returns that put all % back on Truck Stock. Untick "put it back on Truck Stock".', v_order, o.quantity;
  end if;

  -- The row that sale came off: its Truck Stock → Sold line, else its listing's row, else the branch's row for the part.
  select truck_stock_id into v_sale from truck_stock_status_lines
  where ebay_order_id = o.id and truck_stock_id is not null limit 1;
  if v_sale is null then
    select stock_row_id into v_sale from ebay_listings
    where sold_order_id = o.id and stock_row_id is not null limit 1;
  end if;
  if v_sale is null and ebay_part_key(o.part_no) is not null then
    v_sale := ebay_truck_stock_row(o.company_id, o.branch, o.part_no);
  end if;

  v_branch := nullif(btrim(coalesce(new.return_restock_branch, '')), '');
  if v_branch is null then
    -- As before (0516): back on the row that sale came off.
    v_row := v_sale;
    if v_row is null then
      raise exception 'Can''t put it back: % isn''t on %''s Truck Stock. Untick "put it back on Truck Stock" and add the unit on Truck Stock by hand.',
        coalesce(nullif(btrim(o.part_no), ''), '(no part #)'), o.branch;
    end if;
  else
    if ebay_part_key(o.part_no) is null then
      raise exception 'Can''t put it back: order % has no Part #. Untick "put it back on Truck Stock" and add the unit on Truck Stock by hand.', v_order;
    end if;
    -- The branch the part is back at: its row for the part — the same Part # first, an IN STOCK row first,
    -- and a row marked SOLD / USED / … by hand only when it's empty.
    select x.id into v_row from truck_stock x
    where x.company_id = o.company_id
      and chain_norm_branch(x.branch) = chain_norm_branch(v_branch)
      and (ebay_part_key(x.part_no) = ebay_part_key(o.part_no) or ebay_part_first(x.part_no) = ebay_part_key(o.part_no))
    order by (x.status_auto_ebay or x.status in ('in_stock', 'ebay') or x.quantity <= 0) desc,
             (ebay_part_key(x.part_no) = ebay_part_key(o.part_no)) desc,
             case when x.status = 'in_stock' then 0 when x.status_auto_ebay then 1 when x.status = 'ebay' then 2 else 3 end,
             x.quantity desc, x.created_at, x.id
    limit 1;

    if v_row is null then
      -- No row for the part there: add one, like the row the sale came off.
      if v_sale is not null then
        select * into src from truck_stock where id = v_sale;
      end if;
      insert into truck_stock (company_id, branch, part_no, description, manufacturer, unit_cost, quantity, status, notes)
      values (
        o.company_id,
        -- The branch as Truck Stock already spells it, if it has any rows.
        coalesce((select x.branch from truck_stock x
                   where x.company_id = o.company_id and chain_norm_branch(x.branch) = chain_norm_branch(v_branch)
                   group by x.branch order by count(*) desc limit 1), v_branch),
        coalesce(nullif(btrim(src.part_no), ''), btrim(o.part_no)),
        src.description,
        src.manufacturer,
        src.unit_cost,
        v_want,
        'in_stock',
        'eBay return of order ' || v_order
      )
      returning id into v_row;
      new.return_restocked_row := v_row;
      new.return_restocked_qty := v_want;
      return new;
    end if;
  end if;

  select * into t from truck_stock where id = v_row for update;
  if t.id is null then
    raise exception 'Can''t put it back: the Truck Stock row is gone. Untick "put it back on Truck Stock" and add the unit by hand.';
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

reset lock_timeout;

notify pgrst, 'reload schema';

-- Result (Results grid): the new column and the trigger are there.
select
  (select count(*) from information_schema.columns
    where table_name = 'ebay_orders' and column_name = 'return_restock_branch') as new_column_of_1,
  (select count(*) from pg_trigger where tgname = 'trg_ebay_orders_return_restock') as trigger_of_1;
