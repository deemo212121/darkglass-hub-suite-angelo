-- =====================================================================
-- 0491 — Payroll Locks: extend a running reopen.
-- (John Oliver's 0486, renumbered: 0486 here is oow_payments.)
--
-- Admin → Payroll Locks can now push a reopen's end time later while it's
-- still running (Extend: + hours / minutes), keeping its reason, areas,
-- editors and employees — instead of letting it run out and filing a whole
-- new reopen.
--
-- The app only moves reopened_until, which 0485's stamp already logged —
-- but as another "reopened". This records it as 'extended' instead when:
--   * the reopen was still running (old.reopened_until > now()), and
--   * the new end is later, and
--   * reason, areas, editors and employees are unchanged.
-- Anything else is logged exactly as before.
--
-- Safe to run again. Run once in the Supabase SQL Editor, after 0485.
-- Before it's run, Extend still works; History just says "Reopened".
-- =====================================================================

alter table payroll_period_lock_history drop constraint if exists payroll_period_lock_history_action_check;
alter table payroll_period_lock_history add constraint payroll_period_lock_history_action_check
  check (action in ('set', 'moved', 'reopened', 'extended', 'relocked', 'removed'));

-- 0485's stamp, plus the 'extended' case.
create or replace function payroll_period_locks_stamp()
returns trigger language plpgsql security definer set search_path = public as $$
declare
  me uuid := auth_profile_id();
  my_name text := (select coalesce(nullif(display_name, ''), email) from profiles where id = auth_profile_id());
  act text;
  r payroll_period_locks;
begin
  if tg_op = 'DELETE' then
    r := old;
    act := 'removed';
  else
    new.company_id := coalesce(new.company_id, auth_company_id());
    new.updated_by := me;
    new.updated_by_name := coalesce(my_name, new.updated_by_name);
    new.updated_at := now();
    if new.reopened_until is null then
      new.reopen_reason := null;
      new.reopen_areas := null;
      new.reopen_editors := null;
      new.reopen_employees := null;
    end if;
    -- Empty lists mean "all": store them as null.
    if cardinality(new.reopen_areas) = 0 then new.reopen_areas := null; end if;
    if cardinality(new.reopen_editors) = 0 then new.reopen_editors := null; end if;
    if cardinality(new.reopen_employees) = 0 then new.reopen_employees := null; end if;
    r := new;
    act := case
      when tg_op = 'INSERT' then 'set'
      when new.reopened_until is not null
        and old.reopened_until is not null and old.reopened_until > now()
        and new.reopened_until > old.reopened_until
        and new.reopen_reason is not distinct from old.reopen_reason
        and new.reopen_areas is not distinct from old.reopen_areas
        and new.reopen_editors is not distinct from old.reopen_editors
        and new.reopen_employees is not distinct from old.reopen_employees
        then 'extended'
      when new.reopened_until is not null and (
        new.reopened_until is distinct from old.reopened_until
        or new.reopen_areas is distinct from old.reopen_areas
        or new.reopen_editors is distinct from old.reopen_editors
        or new.reopen_employees is distinct from old.reopen_employees
      ) then 'reopened'
      when new.reopened_until is null and old.reopened_until is not null then 'relocked'
      else 'moved'
    end;
  end if;
  insert into payroll_period_lock_history (company_id, period_start, period_end, action, lock_at, reopened_until, reason, by_profile, by_name,
                                           reopen_areas, reopen_editors, reopen_employees)
  values (r.company_id, r.period_start, r.period_end, act, r.lock_at, r.reopened_until, r.reopen_reason, me, my_name,
          r.reopen_areas, r.reopen_editors, r.reopen_employees);
  return case when tg_op = 'DELETE' then old else new end;
end;
$$;

notify pgrst, 'reload schema';
