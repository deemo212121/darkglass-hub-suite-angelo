-- ============================================================================
-- 0493 — Branch Commission: a branch's BM is picked per week.
-- (Angelo's 0489, renumbered: 0489 here is branch_commission_tech_branch_weeks.)
--
-- branch_commission_branch_manager_weeks: one row per branch per week (Sunday
--   date) where its BM was set on Accounting → Branch Commission. A week uses
--   the newest row on or before it, so a change carries into later weeks and
--   earlier weeks keep what they had. Lets a past period show who really ran
--   the branch then (e.g. a Senior Branch Manager who later became Technical
--   Director keeps their branches for the weeks before the change).
--     profile_id null = back to Assigned Branch + Approval Chain
--     otherwise       = the person the branch counts toward that week
--   Before a branch's first row, the old one-pick-for-every-week table
--   (branch_commission_branch_managers, 0476) still applies, so nothing moves
--   when this is run.
--
-- Run once in the Supabase SQL Editor. Only creates a new table; nothing that
-- exists is changed. Safe to rerun.
-- ============================================================================

create table if not exists branch_commission_branch_manager_weeks (
  id          uuid primary key default gen_random_uuid(),
  company_id  uuid not null references companies(id) on delete cascade,
  branch_key  text not null,
  branch      text,
  week_start  date not null,
  profile_id  uuid references profiles(id) on delete cascade,
  set_by_name text,
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now(),
  unique (company_id, branch_key, week_start)
);
create index if not exists idx_bc_bm_weeks_company on branch_commission_branch_manager_weeks(company_id, branch_key, week_start);

drop trigger if exists trg_branch_commission_bm_weeks_stamp on branch_commission_branch_manager_weeks;
create trigger trg_branch_commission_bm_weeks_stamp before insert or update on branch_commission_branch_manager_weeks
  for each row execute function branch_commission_assignment_stamp();

alter table branch_commission_branch_manager_weeks enable row level security;
alter table branch_commission_branch_manager_weeks force row level security;

drop policy if exists bc_bm_weeks_select on branch_commission_branch_manager_weeks;
create policy bc_bm_weeks_select on branch_commission_branch_manager_weeks
  for select using (company_id = auth_company_id() or is_superadmin());
drop policy if exists bc_bm_weeks_insert on branch_commission_branch_manager_weeks;
create policy bc_bm_weeks_insert on branch_commission_branch_manager_weeks
  for insert with check (company_id = auth_company_id() or is_superadmin());
drop policy if exists bc_bm_weeks_update on branch_commission_branch_manager_weeks;
create policy bc_bm_weeks_update on branch_commission_branch_manager_weeks
  for update using (company_id = auth_company_id() or is_superadmin())
              with check (company_id = auth_company_id() or is_superadmin());
drop policy if exists bc_bm_weeks_delete on branch_commission_branch_manager_weeks;
create policy bc_bm_weeks_delete on branch_commission_branch_manager_weeks
  for delete using (company_id = auth_company_id() or is_superadmin());

notify pgrst, 'reload schema';
