-- =====================================================================
-- 0498 — Truck Stock: Sold / B2B / Return take "how many".
--
-- A branch has one Truck Stock row per part #, so a status like SOLD or
-- RETURN used to apply to the whole row. Now setting a row to SOLD, B2B or
-- RETURN asks how many: those units come off the row (the rest stay as they
-- were) and go on this list, shown on the Sold / B2B / Return tabs — the
-- same way Used (0422) and Missing (0478) work.
--   * Return keeps its type (RA - Defect / RA - DMG / RA - PNN /
--     RA - Qty Discrepancy) and is marked Returned when it goes back to the
--     vendor (kept as a record).
--   * Back to stock (in the app) puts the units back on the row.
-- eBay is not affected (Parts Daily Report eBay already counts listed units).
--
-- Same company scoping / RLS as truck_stock_on_ticket (0496). Run once in
-- the Supabase SQL Editor. Safe to rerun. Changes no existing row.
-- =====================================================================

create table if not exists truck_stock_status_lines (
  id               uuid primary key default gen_random_uuid(),
  company_id       uuid not null references companies(id) on delete cascade,
  truck_stock_id   uuid references truck_stock(id) on delete set null,
  kind             text not null check (kind in ('sold', 'b2b', 'return')),
  branch           text not null,
  part_no          text not null,
  quantity         integer not null check (quantity > 0),
  return_type      text,
  description      text,
  storage_location text,
  notes            text,
  created_by       uuid references profiles(id) on delete set null,
  created_by_name  text,
  -- Return: sent back to the vendor (null while still here).
  closed_at        timestamptz,
  closed_by_name   text,
  created_at       timestamptz not null default now(),
  updated_at       timestamptz not null default now()
);
create index if not exists idx_truck_stock_status_lines_company on truck_stock_status_lines(company_id, kind, branch);

create or replace function truck_stock_status_lines_stamp()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  if new.company_id is null then
    new.company_id := auth_company_id();
  end if;
  if tg_op = 'INSERT' then
    new.created_by := coalesce(new.created_by, auth_profile_id());
    new.created_by_name := coalesce(nullif(btrim(new.created_by_name), ''),
      (select coalesce(nullif(btrim(display_name), ''), email) from profiles where id = new.created_by));
  end if;
  new.updated_at := now();
  return new;
end;
$$;
drop trigger if exists trg_truck_stock_status_lines_stamp on truck_stock_status_lines;
create trigger trg_truck_stock_status_lines_stamp before insert or update on truck_stock_status_lines
  for each row execute function truck_stock_status_lines_stamp();

alter table truck_stock_status_lines enable row level security;
alter table truck_stock_status_lines force row level security;

drop policy if exists truck_stock_status_lines_select on truck_stock_status_lines;
create policy truck_stock_status_lines_select on truck_stock_status_lines
  for select using (company_id = auth_company_id() or is_superadmin());
drop policy if exists truck_stock_status_lines_insert on truck_stock_status_lines;
create policy truck_stock_status_lines_insert on truck_stock_status_lines
  for insert with check (company_id = auth_company_id() or is_superadmin());
drop policy if exists truck_stock_status_lines_update on truck_stock_status_lines;
create policy truck_stock_status_lines_update on truck_stock_status_lines
  for update using (company_id = auth_company_id() or is_superadmin())
              with check (company_id = auth_company_id() or is_superadmin());
drop policy if exists truck_stock_status_lines_delete on truck_stock_status_lines;
create policy truck_stock_status_lines_delete on truck_stock_status_lines
  for delete using (company_id = auth_company_id() or is_superadmin());

notify pgrst, 'reload schema';
