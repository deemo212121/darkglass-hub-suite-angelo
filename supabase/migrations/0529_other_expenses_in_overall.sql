-- =====================================================================
-- 0529 — Other Expenses merged into Overall Expenses: Accounting's choice.
--
-- Overall Expenses now shows every Other Expenses line (company_expenses) in
-- the same list. The app decides by itself which ones are already counted in a
-- bill there (shown, not added to the total). This column is only for when
-- Accounting wants to overrule it on a line:
--   'add'   count it in Overall Expenses' total
--   'skip'  leave it out, it's already counted
--   null    automatic (the default)
--
-- Part 2: the "Remove" button of the duplicate check. A duplicate inside the
-- bills (a request entered twice, a person paid twice) is written down in
-- overall_expense_removed and left out of the total. "Put back" deletes it from
-- that list again. The request, the payslip and the bill themselves stay.
--
-- New column and new table only. No amount, line or bill is changed or deleted.
-- The page works before this is run; only Add to total / Leave out / Remove need it.
--
-- Who can change it: same as the expenses themselves (Accounting, Admin, Super
-- Admin — the rules of migrations 0444 and 0483).
--
-- Run once in the Supabase SQL Editor. Safe to run again.
-- =====================================================================

alter table company_expenses add column if not exists overall_decision text;

alter table company_expenses drop constraint if exists company_expenses_overall_decision_check;
alter table company_expenses add constraint company_expenses_overall_decision_check
  check (overall_decision is null or overall_decision in ('add', 'skip'));

-- ── Part 2: duplicates taken out of the total ──────────────────────────────
create table if not exists overall_expense_removed (
  company_id      uuid not null references companies(id) on delete cascade,
  -- The line or bill left out, and the other copy that stays. It's only left out while that copy is there.
  key             text not null check (btrim(key) <> ''),
  twin            text not null check (btrim(twin) <> ''),
  amount          numeric(12,2) not null,
  label           text not null default '',
  removed_by_name text,
  removed_at      timestamptz not null default now(),
  primary key (company_id, key)
);

-- Company, who and when come from the signed-in profile (not trusted from the page).
create or replace function overall_expense_removed_stamp()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  new.company_id := auth_company_id();
  new.removed_by_name := (select coalesce(nullif(btrim(display_name), ''), email) from profiles where id = auth_profile_id());
  new.removed_at := now();
  return new;
end;
$$;

drop trigger if exists trg_overall_expense_removed_stamp on overall_expense_removed;
create trigger trg_overall_expense_removed_stamp before insert or update on overall_expense_removed
  for each row execute function overall_expense_removed_stamp();

alter table overall_expense_removed enable row level security;

drop policy if exists overall_expense_removed_select on overall_expense_removed;
create policy overall_expense_removed_select on overall_expense_removed
  for select using (company_id = auth_company_id() and branch_expenses_can_access());

drop policy if exists overall_expense_removed_insert on overall_expense_removed;
create policy overall_expense_removed_insert on overall_expense_removed
  for insert with check (company_id = auth_company_id() and branch_expenses_can_access());

drop policy if exists overall_expense_removed_update on overall_expense_removed;
create policy overall_expense_removed_update on overall_expense_removed
  for update using (company_id = auth_company_id() and branch_expenses_can_access())
  with check (company_id = auth_company_id() and branch_expenses_can_access());

drop policy if exists overall_expense_removed_delete on overall_expense_removed;
create policy overall_expense_removed_delete on overall_expense_removed
  for delete using (company_id = auth_company_id() and branch_expenses_can_access());

notify pgrst, 'reload schema';
