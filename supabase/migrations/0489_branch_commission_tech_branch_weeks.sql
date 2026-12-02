-- ============================================================================
-- 0489 — Branch Commission: a technician's branch is picked per week.
-- (Angelo's 0487, renumbered: 0487 here is bulk_change_history.)
--
-- branch_commission_tech_branch_weeks: one row per person per week (Sunday
--   date) where their branch was set on Accounting → Branch Commission. A
--   week uses the newest row on or before it, so a move made this week
--   carries into later weeks, and earlier weeks keep what they had (a move
--   made on a past week also pins the week after it to the old branch, so
--   only that week changes).
--     branch_key null = their Assigned Branch (profile)
--     branch_key ''   = not on the list that week (people added by hand)
--     otherwise       = the branch they count under
--   Before a person's first row, the old one-pick-for-every-week table
--   (branch_commission_tech_branches, 0476) still applies, so nothing moves
--   when this is run.
--
-- Run once in the Supabase SQL Editor. Only creates a new table; nothing that
-- exists is changed. Safe to rerun.
-- ============================================================================

create table if not exists branch_commission_tech_branch_weeks (
  id          uuid primary key default gen_random_uuid(),
  company_id  uuid not null references companies(id) on delete cascade,
  profile_id  uuid not null references profiles(id) on delete cascade,
  week_start  date not null,
  branch_key  text,
  branch      text,
  set_by_name text,
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now(),
  unique (company_id, profile_id, week_start)
);
create index if not exists idx_bc_tech_branch_weeks_company on branch_commission_tech_branch_weeks(company_id, profile_id, week_start);

drop trigger if exists trg_branch_commission_tech_branch_weeks_stamp on branch_commission_tech_branch_weeks;
create trigger trg_branch_commission_tech_branch_weeks_stamp before insert or update on branch_commission_tech_branch_weeks
  for each row execute function branch_commission_assignment_stamp();

alter table branch_commission_tech_branch_weeks enable row level security;
alter table branch_commission_tech_branch_weeks force row level security;

drop policy if exists bc_tech_branch_weeks_select on branch_commission_tech_branch_weeks;
create policy bc_tech_branch_weeks_select on branch_commission_tech_branch_weeks
  for select using (company_id = auth_company_id() or is_superadmin());
drop policy if exists bc_tech_branch_weeks_insert on branch_commission_tech_branch_weeks;
create policy bc_tech_branch_weeks_insert on branch_commission_tech_branch_weeks
  for insert with check (company_id = auth_company_id() or is_superadmin());
drop policy if exists bc_tech_branch_weeks_update on branch_commission_tech_branch_weeks;
create policy bc_tech_branch_weeks_update on branch_commission_tech_branch_weeks
  for update using (company_id = auth_company_id() or is_superadmin())
              with check (company_id = auth_company_id() or is_superadmin());
drop policy if exists bc_tech_branch_weeks_delete on branch_commission_tech_branch_weeks;
create policy bc_tech_branch_weeks_delete on branch_commission_tech_branch_weeks
  for delete using (company_id = auth_company_id() or is_superadmin());

notify pgrst, 'reload schema';
