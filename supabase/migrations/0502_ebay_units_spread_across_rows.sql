-- =====================================================================
-- 0502 — eBay listings spread over a part's rows (like the Truck Stock page),
--        and a sale takes from a row that still has stock.
--
-- Run AFTER 0482 / 0499 / 0501. Safe to rerun.
--
-- The problem: a branch can have two rows for one part # — e.g. Columbus
-- "5304527168 ICE CONTAINER ASSEMBLY" (1) and "5304527168 ICE CONTAINER
-- ASSY" (1), with 2 units Listed. The Truck Stock page puts 1 listed unit on
-- each row (On eBay 1 / 1). The database counted both units against the
-- first row only, so:
--   * only the first row turned EBAY; the second stayed IN STOCK although
--     its unit is listed;
--   * a Shipped order took the first row again even when it was already at
--     0 ("eBay · row was 0" on Truck Stock → Sold) while the other row
--     still had the unit.
--
-- Now:
--   1. ebay_truck_stock_row (the row a sale / listing is for) prefers a row
--      that still has stock: Qty > 0 first, then EBAY, IN STOCK, other, then
--      the most units (same order the page uses).
--   2. ebay_listed_units_for_row: a part's Listed units fill its rows at that
--      branch in that order, each up to its Qty — this row's share (same as
--      the page's On eBay).
--   3. When a listing or a row changes, every row of that part at that branch
--      is re-checked (not just one), so all of them turn EBAY / back.
--   4. Catch-up: every row that has Listed listings, or is EBAY (automatic),
--      is re-checked once. Quantities are not changed.
--   The last SELECT shows the result in the Results grid.
-- =====================================================================

set lock_timeout = '5s';

-- ---------- 1. The row a sale / listing is for: a row with stock first ----------
create or replace function ebay_truck_stock_row(p_company uuid, p_branch text, p_part text)
returns uuid language plpgsql stable set search_path = public as $$
declare
  v_row uuid;
  v_n   integer;
begin
  -- 1. Own branch, same part #.
  select t.id into v_row from truck_stock t
  where t.company_id = p_company
    and chain_norm_branch(t.branch) = chain_norm_branch(p_branch)
    and ebay_part_key(t.part_no) = ebay_part_key(p_part)
  order by (t.quantity > 0) desc, case t.status when 'ebay' then 0 when 'in_stock' then 1 else 2 end, t.quantity desc, t.created_at, t.id
  limit 1;
  if v_row is not null then
    return v_row;
  end if;

  -- 2. Own branch, the part # with a description after it ("5304531011 HEATER").
  select t.id into v_row from truck_stock t
  where t.company_id = p_company
    and chain_norm_branch(t.branch) = chain_norm_branch(p_branch)
    and ebay_part_first(t.part_no) = ebay_part_key(p_part)
  order by (t.quantity > 0) desc, case t.status when 'ebay' then 0 when 'in_stock' then 1 else 2 end, t.quantity desc, t.created_at, t.id
  limit 1;
  if v_row is not null then
    return v_row;
  end if;

  -- 3. None there: the part's one EBAY row at another branch.
  select count(*), min(t.id::text)::uuid into v_n, v_row from truck_stock t
  where t.company_id = p_company
    and t.status = 'ebay'
    and ebay_part_key(t.part_no) = ebay_part_key(p_part);
  return case when v_n = 1 then v_row else null end;
end;
$$;

-- ---------- 2. This row's share of its part's Listed units ----------
create or replace function ebay_listed_units_for_row(p_row uuid)
returns integer language plpgsql stable set search_path = public as $$
declare
  t        truck_stock;
  v_branch text;
  k_exact  text;
  k_first  text;
  g        record;
  v_exact  boolean;
  v_before integer;
  v_share  integer := 0;
begin
  select * into t from truck_stock where id = p_row;
  if not found or t.quantity <= 0 then
    return 0;
  end if;
  v_branch := chain_norm_branch(t.branch);
  k_exact  := ebay_part_key(t.part_no);
  k_first  := ebay_part_first(t.part_no);

  -- Listings at this row's branch, per listing part #.
  for g in
    select el.part_key as k, sum(greatest(coalesce(el.quantity, 0), 0))::integer as units
    from ebay_listings el
    where el.company_id = t.company_id
      and el.status = 'Listed'
      and el.part_key in (k_exact, k_first)
      and chain_norm_branch(el.branch) = v_branch
    group by el.part_key
  loop
    -- Which rows that part # fills: the exact part # rows if the branch has any, else the "part # + description" rows.
    v_exact := exists (
      select 1 from truck_stock x
      where x.company_id = t.company_id and chain_norm_branch(x.branch) = v_branch and ebay_part_key(x.part_no) = g.k
    );
    if (v_exact and k_exact is distinct from g.k) or (not v_exact and k_first is distinct from g.k) then
      continue;
    end if;
    -- Units the rows ahead of this one take first (same order as ebay_truck_stock_row).
    with c as (
      select x.id, greatest(x.quantity, 0) as q,
             row_number() over (order by (x.quantity > 0) desc, case x.status when 'ebay' then 0 when 'in_stock' then 1 else 2 end, x.quantity desc, x.created_at, x.id) as rn
      from truck_stock x
      where x.company_id = t.company_id
        and chain_norm_branch(x.branch) = v_branch
        and (case when v_exact then ebay_part_key(x.part_no) else ebay_part_first(x.part_no) end) = g.k
    )
    select coalesce(sum(q) filter (where rn < (select rn from c where id = t.id)), 0)::integer into v_before from c;
    v_share := v_share + least(t.quantity, greatest(g.units - v_before, 0));
  end loop;

  -- Listings at another branch that has no row for the part: they count against the part's one EBAY row.
  if t.status = 'ebay' and k_exact is not null then
    select v_share + coalesce(sum(greatest(coalesce(el.quantity, 0), 0)), 0)::integer into v_share
    from ebay_listings el
    where el.company_id = t.company_id
      and el.status = 'Listed'
      and el.part_key = k_exact
      and chain_norm_branch(el.branch) <> v_branch
      and ebay_truck_stock_row(el.company_id, el.branch, el.part_no) = t.id;
  end if;

  return least(v_share, t.quantity);
end;
$$;

-- ---------- 3. Re-check every row of a part at a branch ----------
create or replace function ebay_sync_part_rows(p_company uuid, p_branch text, p_part text)
returns void language plpgsql set search_path = public as $$
declare
  k_exact text := ebay_part_key(p_part);
  k_first text := ebay_part_first(p_part);
  r record;
begin
  if p_company is null or k_exact is null then
    return;
  end if;
  for r in
    select x.id from truck_stock x
    where x.company_id = p_company
      and chain_norm_branch(x.branch) = chain_norm_branch(p_branch)
      and (ebay_part_key(x.part_no) in (k_exact, k_first) or ebay_part_first(x.part_no) in (k_exact, k_first))
  loop
    perform ebay_sync_row_status(r.id);
  end loop;
  -- The other-branch EBAY row a listing can fall back to.
  perform ebay_sync_row_status(ebay_truck_stock_row(p_company, p_branch, p_part));
end;
$$;

-- A listing added / changed / removed: re-check its part's rows (old and new).
create or replace function ebay_listing_sync_stock_status()
returns trigger language plpgsql set search_path = public as $$
begin
  if tg_op = 'UPDATE'
     and new.status is not distinct from old.status
     and new.quantity is not distinct from old.quantity
     and new.branch is not distinct from old.branch
     and new.part_no is not distinct from old.part_no then
    return null;
  end if;
  if tg_op in ('UPDATE', 'DELETE') then
    perform ebay_sync_part_rows(old.company_id, old.branch, old.part_no);
    if old.stock_row_id is not null then
      perform ebay_sync_row_status(old.stock_row_id);
    end if;
  end if;
  if tg_op in ('INSERT', 'UPDATE') then
    if tg_op = 'INSERT' or new.branch is distinct from old.branch or new.part_no is distinct from old.part_no then
      perform ebay_sync_part_rows(new.company_id, new.branch, new.part_no);
    end if;
    if new.stock_row_id is not null then
      perform ebay_sync_row_status(new.stock_row_id);
    end if;
  end if;
  return null;
end;
$$;

-- A row's Qty / Part # / Branch changed (or a row added): re-check it and the part's other rows there.
create or replace function truck_stock_sync_ebay_status()
returns trigger language plpgsql set search_path = public as $$
begin
  if tg_op = 'UPDATE' and new.quantity is not distinct from old.quantity
     and new.part_no is not distinct from old.part_no and new.branch is not distinct from old.branch then
    return null;
  end if;
  perform ebay_sync_row_status(new.id);
  perform ebay_sync_part_rows(new.company_id, new.branch, coalesce(ebay_part_first(new.part_no), new.part_no));
  if tg_op = 'UPDATE' and (new.part_no is distinct from old.part_no or new.branch is distinct from old.branch) then
    perform ebay_sync_part_rows(old.company_id, old.branch, coalesce(ebay_part_first(old.part_no), old.part_no));
  end if;
  return null;
end;
$$;

notify pgrst, 'reload schema';

-- ---------- 4. Catch up ----------
do $$
declare
  r record;
begin
  for r in
    select distinct x.id
    from ebay_listings el
    join truck_stock x
      on x.company_id = el.company_id
     and chain_norm_branch(x.branch) = chain_norm_branch(el.branch)
     and ebay_part_key(x.part_no) = el.part_key
    where el.status = 'Listed'
    union
    select x.id
    from ebay_listings el
    join truck_stock x
      on x.company_id = el.company_id
     and chain_norm_branch(x.branch) = chain_norm_branch(el.branch)
     and ebay_part_first(x.part_no) = el.part_key
    where el.status = 'Listed'
    union
    select x.id from truck_stock x where x.status_auto_ebay
  loop
    perform ebay_sync_row_status(r.id);
  end loop;
end;
$$;

reset lock_timeout;

-- Result (Results grid): EBAY (automatic) rows now, and IN STOCK rows whose every unit is listed (should be 0).
select
  (select count(*) from truck_stock where status = 'ebay' and status_auto_ebay) as ebay_automatic_rows,
  (select count(*)
     from truck_stock x
    where x.status = 'in_stock' and x.quantity > 0
      and exists (select 1 from ebay_listings el
                   where el.company_id = x.company_id and el.status = 'Listed'
                     and chain_norm_branch(el.branch) = chain_norm_branch(x.branch)
                     and el.part_key in (ebay_part_key(x.part_no), ebay_part_first(x.part_no)))
      and ebay_listed_units_for_row(x.id) >= x.quantity) as still_in_stock_fully_listed;
