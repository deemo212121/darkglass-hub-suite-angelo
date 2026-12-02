-- ============================================================================
-- 0487 — History + Revert for bulk deletes and imports.
-- (Angelo's 0485, renumbered: 0485 here is payroll_lock_scoped_reopen.)
--
-- bulk_change_history: one row per bulk change, with a copy of every row it
--   touched (before and after), so Revert can undo it:
--     * Daily Mileage → ticked trips → Delete
--     * Daily Mileage → Import (days swapped for the file's trips)
--     * Truck Stock → Import (stock + Used rows added / updated / removed)
--   entries = [{ "table": "...", "id": "...", "before": {row}|null, "after": {row}|null }]
--     before null = the change added it; after null = the change removed it.
--   Revert only touches rows that are still exactly as the change left them;
--   anything edited since is skipped and listed (revert_note).
--
-- Run once in the Supabase SQL Editor. Only creates a new table; nothing that
-- exists is changed. Safe to rerun.
-- ============================================================================

create table if not exists bulk_change_history (
  id               uuid primary key default gen_random_uuid(),
  company_id       uuid not null references companies(id) on delete cascade,
  -- 'daily-mileage' | 'truck-stock'
  module           text not null,
  -- 'delete' | 'import'
  action           text not null,
  label            text not null default '',
  entries          jsonb not null default '[]'::jsonb,
  added            integer not null default 0,
  updated          integer not null default 0,
  removed          integer not null default 0,
  changed_by       uuid references profiles(id) on delete set null,
  changed_by_name  text,
  changed_at       timestamptz not null default now(),
  reverted_at      timestamptz,
  reverted_by_name text,
  revert_note      text
);
create index if not exists idx_bulk_change_history_module on bulk_change_history(company_id, module, changed_at desc);

create or replace function bulk_change_history_stamp()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  if new.company_id is null then
    new.company_id := auth_company_id();
  end if;
  if tg_op = 'INSERT' then
    new.changed_by := coalesce(new.changed_by, auth_profile_id());
  end if;
  return new;
end;
$$;
drop trigger if exists trg_bulk_change_history_stamp on bulk_change_history;
create trigger trg_bulk_change_history_stamp before insert or update on bulk_change_history
  for each row execute function bulk_change_history_stamp();

alter table bulk_change_history enable row level security;
alter table bulk_change_history force row level security;

drop policy if exists bulk_change_history_select on bulk_change_history;
create policy bulk_change_history_select on bulk_change_history
  for select using (company_id = auth_company_id() or is_superadmin());
drop policy if exists bulk_change_history_insert on bulk_change_history;
create policy bulk_change_history_insert on bulk_change_history
  for insert with check (company_id = auth_company_id() or is_superadmin());
drop policy if exists bulk_change_history_update on bulk_change_history;
create policy bulk_change_history_update on bulk_change_history
  for update using (company_id = auth_company_id() or is_superadmin())
              with check (company_id = auth_company_id() or is_superadmin());
-- No delete policy: the history is kept.
