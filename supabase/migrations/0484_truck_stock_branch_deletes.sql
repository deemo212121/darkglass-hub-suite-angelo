-- ============================================================================
-- 0484 — Truck Stock: delete a whole branch's list (clean reset), with history
-- and Revert.
--
-- truck_stock_branch_deletes: one row per "Delete branch stock" on
--   Logistics → Truck Stock. Keeps a full copy of every row it removed
--   (stock, and Used / Missing when "Everything" was picked), so Revert can
--   put them back. Admin and above only (checked in the app, plus the
--   person's own login password every time).
--
-- Run once in the Supabase SQL Editor. Only creates a new table; nothing that
-- exists is changed.
-- ============================================================================

create table if not exists truck_stock_branch_deletes (
  id               uuid primary key default gen_random_uuid(),
  company_id       uuid not null references companies(id) on delete cascade,
  branch           text not null,
  -- 'stock' = Truck Stock rows only (Used / Missing stay); 'all' = stock + Used + Missing.
  mode             text not null check (mode in ('stock', 'all')),
  stock_rows       jsonb not null default '[]'::jsonb,
  used_rows        jsonb not null default '[]'::jsonb,
  missing_rows     jsonb not null default '[]'::jsonb,
  parts            integer not null default 0,
  units            integer not null default 0,
  -- What the preview warned about at the time (open pulls / transfers / eBay listings).
  warnings         jsonb not null default '[]'::jsonb,
  deleted_by       uuid references profiles(id) on delete set null,
  deleted_by_name  text,
  deleted_at       timestamptz not null default now(),
  reverted_at      timestamptz,
  reverted_by_name text,
  revert_note      text
);
create index if not exists idx_truck_stock_branch_deletes_company on truck_stock_branch_deletes(company_id, deleted_at desc);

create or replace function truck_stock_branch_deletes_stamp()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  if new.company_id is null then
    new.company_id := auth_company_id();
  end if;
  if tg_op = 'INSERT' then
    new.deleted_by := coalesce(new.deleted_by, auth_profile_id());
  end if;
  return new;
end;
$$;
drop trigger if exists trg_truck_stock_branch_deletes_stamp on truck_stock_branch_deletes;
create trigger trg_truck_stock_branch_deletes_stamp before insert or update on truck_stock_branch_deletes
  for each row execute function truck_stock_branch_deletes_stamp();

alter table truck_stock_branch_deletes enable row level security;
alter table truck_stock_branch_deletes force row level security;

drop policy if exists truck_stock_branch_deletes_select on truck_stock_branch_deletes;
create policy truck_stock_branch_deletes_select on truck_stock_branch_deletes
  for select using (company_id = auth_company_id() or is_superadmin());
drop policy if exists truck_stock_branch_deletes_insert on truck_stock_branch_deletes;
create policy truck_stock_branch_deletes_insert on truck_stock_branch_deletes
  for insert with check (company_id = auth_company_id() or is_superadmin());
drop policy if exists truck_stock_branch_deletes_update on truck_stock_branch_deletes;
create policy truck_stock_branch_deletes_update on truck_stock_branch_deletes
  for update using (company_id = auth_company_id() or is_superadmin())
              with check (company_id = auth_company_id() or is_superadmin());
-- No delete policy: the history is kept.
