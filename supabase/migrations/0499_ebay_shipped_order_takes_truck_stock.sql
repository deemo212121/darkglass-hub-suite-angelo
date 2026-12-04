-- =====================================================================
-- 0499 — Every Shipped eBay order is Sold on Truck Stock.
--
-- Run AFTER 0498 (truck_stock_status_lines).
--
-- Until now (0477) a Shipped order on Parts Daily Report eBAY only changed
-- Truck Stock when the part had a matching Listed listing. Most sales don't,
-- so Truck Stock never showed them and staff marked SOLD by hand.
--
-- Now every Shipped order (the parts sold come from Truck Stock):
--   * with a matching Listed listing (orders dated 11/25 on, 0477) → sold as
--     before, the listing takes the stock;
--   * otherwise → its Qty comes straight off that branch's Truck Stock row
--     (the same row a listing would use, ebay_truck_stock_row), never below 0;
--   * either way it gets a line on Truck Stock → Sold ("eBay order …"). When
--     nothing could be taken the line is FLAGGED: the part # isn't on that
--     branch's Truck Stock, its row was already at 0, or the order has no
--     part #. So the Sold tab has one eBay line per Shipped order.
-- The order going back to Cancelled / Pending / Returned / Refunded, moving
-- to another part / branch, or being deleted puts back exactly what it took
-- and removes the Sold line. What was taken is kept on the Sold line
-- (ebay_took_stock), so the orders themselves are never edited.
--
-- The LAST block catches up every order already Shipped, all dates: same as
-- above. A sale already taken out of a branch's count by hand comes off
-- again unless its row is at 0 — run the PREVIEW query first.
--
-- Run once in the Supabase SQL Editor. Safe to rerun (an order that already
-- has its Sold line is skipped).
-- =====================================================================

alter table truck_stock_status_lines add column if not exists ebay_order_id uuid unique references ebay_orders(id) on delete set null;
-- true = this line took the units off Truck Stock itself (no listing), so undo gives them back.
alter table truck_stock_status_lines add column if not exists ebay_took_stock boolean not null default false;

-- Earlier drafts of this migration — not used.
drop function if exists ebay_order_give_back(uuid);
drop function if exists ebay_order_give_back(uuid, uuid, integer, boolean);
drop function if exists ebay_order_history_line(uuid);

-- The Sold tab line for one order. p_take = units taken off (0 = flagged: the order's Qty, and p_why says why).
create or replace function ebay_order_sold_line(o ebay_orders, p_row uuid, p_take integer, p_took boolean, p_why text)
returns void language plpgsql set search_path = public as $$
declare
  v_branch text;
  v_part   text;
  v_desc   text;
  v_bin    text;
begin
  if p_row is not null then
    select branch, part_no, description, storage_location into v_branch, v_part, v_desc, v_bin from truck_stock where id = p_row;
  end if;
  insert into truck_stock_status_lines (company_id, truck_stock_id, kind, branch, part_no, quantity, description, storage_location, notes, ebay_order_id, ebay_took_stock, created_at)
  values (o.company_id, p_row, 'sold', coalesce(v_branch, o.branch), coalesce(v_part, nullif(btrim(o.part_no), ''), '(no part #)'),
          case when p_take > 0 then p_take else greatest(coalesce(o.quantity, 1), 1) end,
          v_desc, v_bin,
          left(concat_ws(' · ', 'eBay order' || coalesce(' ' || nullif(btrim(o.order_ext_id), ''), ''), nullif(btrim(o.sales_account), ''),
                         'order date ' || to_char(o.order_date, 'MM/DD/YYYY'), p_why), 500),
          o.id, p_took and p_take > 0, coalesce(o.created_at, now()))
  on conflict (ebay_order_id) do nothing;
end;
$$;

-- One Shipped order → Sold. Returns the units taken (0 = flagged: not found / row at 0).
create or replace function ebay_order_to_sold(p_order uuid)
returns integer language plpgsql set search_path = public as $$
declare
  o       ebay_orders;
  v_row   uuid;
  v_have  integer;
  v_take  integer := 0;
  v_took  boolean := false;
begin
  select * into o from ebay_orders where id = p_order;
  if o.id is null or o.status <> 'Shipped' then
    return 0;
  end if;
  if exists (select 1 from truck_stock_status_lines where ebay_order_id = o.id) then
    return 0;
  end if;

  -- Sold through a listing (0477): that listing already took the stock.
  select stock_taken, stock_row_id into v_take, v_row from ebay_listings where sold_order_id = o.id and status = 'Sold' limit 1;
  if not found then
    v_take := 0;
    v_row := case when ebay_part_key(o.part_no) is null then null else ebay_truck_stock_row(o.company_id, o.branch, o.part_no) end;
    if v_row is not null then
      select quantity into v_have from truck_stock where id = v_row for update;
      v_take := least(greatest(coalesce(o.quantity, 1), 1), greatest(coalesce(v_have, 0), 0));
      if v_take > 0 then
        update truck_stock set quantity = quantity - v_take where id = v_row;
        v_took := true;
      end if;
    end if;
  end if;

  perform ebay_order_sold_line(o, v_row, coalesce(v_take, 0), v_took,
    case when coalesce(v_take, 0) > 0 then null
         when ebay_part_key(o.part_no) is null then 'NO PART # on the order'
         when v_row is null then 'NOT FOUND on this branch''s Truck Stock'
         else 'not taken off: the Truck Stock row was already at 0' end);
  return coalesce(v_take, 0);
end;
$$;

-- Undo: remove the Sold line, and give back what it took itself (a listing gives its own back via 0477).
create or replace function ebay_order_unsold(p_order uuid)
returns void language plpgsql set search_path = public as $$
declare
  l truck_stock_status_lines;
begin
  for l in select * from truck_stock_status_lines where ebay_order_id = p_order for update loop
    if l.ebay_took_stock and l.truck_stock_id is not null then
      update truck_stock set quantity = quantity + l.quantity where id = l.truck_stock_id;
    end if;
    delete from truck_stock_status_lines where id = l.id;
  end loop;
end;
$$;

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
            or chain_norm_branch(new.branch) is distinct from chain_norm_branch(old.branch);
    -- No longer a sale (or now for a different part / branch): put its listing / stock back.
    if old.status = 'Shipped' and (new.status <> 'Shipped' or v_moved) then
      perform ebay_order_unsold(new.id);
      update ebay_listings set status = 'Listed' where sold_order_id = new.id and status = 'Sold';
    end if;
    -- Only look again when it just became Shipped or its part / branch / date changed.
    v_check := old.status is distinct from 'Shipped' or v_moved or new.order_date is distinct from old.order_date;
  end if;

  if v_check and new.status = 'Shipped' then
    -- A Listed listing first (0477 takes the stock when it turns Sold) — orders dated 11/25 on, as before.
    if new.order_date >= date '2026-11-25'
       and ebay_part_key(new.part_no) is not null
       and not exists (select 1 from ebay_listings where sold_order_id = new.id)
       and not exists (select 1 from truck_stock_status_lines where ebay_order_id = new.id) then
      select l.id into v_listing from ebay_listings l
      where l.company_id = new.company_id
        and l.status = 'Listed'
        and chain_norm_branch(l.branch) = chain_norm_branch(new.branch)
        and ebay_part_key(l.part_no) = ebay_part_key(new.part_no)
        and l.listed_date <= new.order_date
      order by l.listed_date, l.created_at
      limit 1
      for update;
      if v_listing is not null then
        update ebay_listings set status = 'Sold', sold_order_id = new.id, stock_skip = false where id = v_listing;
      end if;
    end if;
    perform ebay_order_to_sold(new.id);
  end if;
  return null;
end;
$$;

drop trigger if exists trg_ebay_orders_sell_listing on ebay_orders;
create trigger trg_ebay_orders_sell_listing
  after insert or update on ebay_orders
  for each row execute function ebay_order_sells_listing();

drop trigger if exists trg_ebay_orders_unsell_listing on ebay_orders;
create trigger trg_ebay_orders_unsell_listing
  before delete on ebay_orders
  for each row execute function ebay_order_sells_listing();

-- ---------- Catch up: every order already Shipped ----------
do $$
declare
  r record;
  n integer := 0;
  u integer := 0;
  f integer := 0;
  v integer;
begin
  for r in
    select id from ebay_orders
    where status = 'Shipped'
    order by order_date, created_at
  loop
    if exists (select 1 from truck_stock_status_lines where ebay_order_id = r.id) then
      continue;
    end if;
    v := ebay_order_to_sold(r.id);
    if v > 0 then
      n := n + 1;
      u := u + v;
    else
      f := f + 1;
    end if;
  end loop;
  raise notice 'Shipped orders taken off Truck Stock: % (% units). Flagged (part not found / row at 0): %', n, u, f;
end;
$$;

notify pgrst, 'reload schema';
