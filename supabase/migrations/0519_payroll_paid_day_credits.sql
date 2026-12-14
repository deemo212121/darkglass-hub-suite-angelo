-- =====================================================================
-- 0519 — Paid Day credits: count a day as a paid day without clock times.
--
-- Accounting can mark one employee's day (with no time on it) as a paid
-- day, with a reason. It counts toward the "X of 10 paid days" that size:
--   * a technician's guaranteed minimum salary (the salary match), and
--   * fixed-salary / mixed-pay staff's cutoff salary.
-- It adds no hours, no overtime and no clock in / out — the timecard and
-- the attendance / absence reports stay as they are. Hourly-only pay
-- doesn't change.
--
-- Removing a credit keeps the row (removed_at / removed_by) so the history
-- of who added and removed it, and why, stays. One live credit per
-- employee per day.
--
-- Covered by the payroll lock as a Timecard change (enforce_payroll_lock,
-- area 'timecard'), against the employee's own payroll (0518).
--
-- Run once in the Supabase SQL Editor, after 0518. Safe to run again.
-- =====================================================================

create table if not exists payroll_paid_day_credits (
  id               uuid primary key default uuid_generate_v4(),
  company_id       uuid not null references companies(id) on delete cascade,
  profile_id       uuid not null references profiles(id) on delete cascade,
  work_date        date not null,
  reason           text not null check (length(btrim(reason)) > 0),
  added_by         uuid references profiles(id) on delete set null,
  added_by_name    text,
  added_at         timestamptz not null default now(),
  removed_at       timestamptz,
  removed_by       uuid references profiles(id) on delete set null,
  removed_by_name  text
);

create unique index if not exists uq_payroll_paid_day_credits_live
  on payroll_paid_day_credits (company_id, profile_id, work_date) where removed_at is null;
create index if not exists idx_payroll_paid_day_credits_company_date
  on payroll_paid_day_credits (company_id, work_date);

-- Who / when stamped by the database. Only a removal can change a credit.
create or replace function payroll_paid_day_credits_stamp()
returns trigger language plpgsql security definer set search_path = public as $$
declare
  me uuid := auth_profile_id();
  my_name text := (select coalesce(nullif(display_name, ''), email) from profiles where id = auth_profile_id());
begin
  if tg_op = 'INSERT' then
    new.company_id := coalesce(new.company_id, auth_company_id());
    new.added_by := me;
    new.added_by_name := coalesce(my_name, new.added_by_name);
    new.added_at := now();
    new.removed_at := null;
    new.removed_by := null;
    new.removed_by_name := null;
    return new;
  end if;
  if old.removed_at is not null then
    raise exception 'This paid day credit was already removed.';
  end if;
  if new.profile_id is distinct from old.profile_id or new.work_date is distinct from old.work_date
     or new.reason is distinct from old.reason or new.company_id is distinct from old.company_id then
    raise exception 'A paid day credit can''t be changed — remove it and add a new one.';
  end if;
  new.added_by := old.added_by;
  new.added_by_name := old.added_by_name;
  new.added_at := old.added_at;
  if new.removed_at is not null then
    new.removed_at := now();
    new.removed_by := me;
    new.removed_by_name := coalesce(my_name, new.removed_by_name);
  end if;
  return new;
end;
$$;

drop trigger if exists trg_payroll_paid_day_credits_stamp on payroll_paid_day_credits;
create trigger trg_payroll_paid_day_credits_stamp before insert or update on payroll_paid_day_credits
  for each row execute function payroll_paid_day_credits_stamp();

-- Payroll lock: a Timecard change on work_date.
drop trigger if exists trg_payroll_lock on payroll_paid_day_credits;
create trigger trg_payroll_lock before insert or update or delete on payroll_paid_day_credits
  for each row execute function enforce_payroll_lock('work_date', 'work_date', 'timecard');

-- ---------- RLS ----------
-- Same as payroll_hourly_ot_overrides (0289): company-wide read,
-- ADMIN / FINANCE / company SUPERADMIN write.
alter table payroll_paid_day_credits enable row level security;
alter table payroll_paid_day_credits force row level security;

drop policy if exists payroll_paid_day_credits_select on payroll_paid_day_credits;
create policy payroll_paid_day_credits_select on payroll_paid_day_credits
  for select using (company_id = auth_company_id() or is_superadmin());

drop policy if exists payroll_paid_day_credits_write on payroll_paid_day_credits;
create policy payroll_paid_day_credits_write on payroll_paid_day_credits
  for all
  using (
    (company_id = auth_company_id() and (is_admin() or is_finance() or is_company_superadmin()))
    or is_superadmin()
  )
  with check (
    (company_id = auth_company_id() and (is_admin() or is_finance() or is_company_superadmin()))
    or is_superadmin()
  );

notify pgrst, 'reload schema';
