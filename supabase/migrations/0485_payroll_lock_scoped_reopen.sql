-- =====================================================================
-- 0485 — Payroll Locks: reopen only what's needed, for whom it's needed.
-- (0484 in John Oliver's repo; renumbered here past 0484_truck_stock_branch_deletes.)
--
-- Reopen (Admin → Payroll Locks) can now be limited to:
--   * areas      — reopen_areas:     which kinds of change are allowed
--                  (timecard, taxes, custom lines, adjustments, review,
--                  mileage, pto, rates, paystubs). Empty = every area.
--   * editors    — reopen_editors:   who may make those changes.
--                  Empty = everyone who normally can.
--   * employees  — reopen_employees: whose payroll is reopened.
--                  Empty = everyone.
-- Anything outside all three stays locked during the reopen. A reopen made
-- before this migration (all three empty) behaves exactly as before.
--
-- Also locks paystubs (employee_files, migration 0418) like the rest:
-- upload, confirm, withdraw and replace are refused in a locked period
-- (by the stub's period, or its pay date when it has none), unless the
-- period is reopened for "Paystubs".
--
-- History keeps each reopen's areas / editors / employees.
--
-- Safe to run again. Run once in the Supabase SQL Editor, after 0469
-- (and 0418 for the paystub lock — skipped with a notice if missing).
-- =====================================================================

alter table payroll_period_locks add column if not exists reopen_areas     text[];
alter table payroll_period_locks add column if not exists reopen_editors   uuid[];
alter table payroll_period_locks add column if not exists reopen_employees uuid[];

alter table payroll_period_locks drop constraint if exists payroll_period_locks_reopen_areas_check;
alter table payroll_period_locks add constraint payroll_period_locks_reopen_areas_check
  check (reopen_areas is null or reopen_areas <@ array['timecard','taxes','custom_lines','adjustments','review','mileage','pto','rates','paystubs']::text[]);

alter table payroll_period_lock_history add column if not exists reopen_areas     text[];
alter table payroll_period_lock_history add column if not exists reopen_editors   uuid[];
alter table payroll_period_lock_history add column if not exists reopen_employees uuid[];

-- ── Stamp + history (0469's, now carrying the reopen scope) ──────────────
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

-- ── Area names for messages ──────────────────────────────────────────────
create or replace function payroll_lock_area_label(p_area text)
returns text language sql immutable as $$
  select case p_area
    when 'timecard'     then 'Timecard & attendance'
    when 'taxes'        then 'Taxes'
    when 'custom_lines' then 'Custom lines'
    when 'adjustments'  then 'Adjustments'
    when 'review'       then 'Review / Done'
    when 'mileage'      then 'Mileage'
    when 'pto'          then 'PTO'
    when 'rates'        then 'Pay rates'
    when 'paystubs'     then 'Paystubs'
    else p_area
  end;
$$;

-- ── Does a lock stop this change? ────────────────────────────────────────
-- A lock past its cutoff blocks, unless it's reopened right now for this
-- area AND this editor (the signed-in person) AND this employee. A missing
-- editor (server job) or employee only gets through when that list is empty.
create or replace function payroll_lock_blocking(p_company uuid, p_start date, p_end date, p_area text, p_employee uuid)
returns payroll_period_locks language sql stable security definer set search_path = public as $$
  select l.* from payroll_period_locks l
  where l.company_id = p_company
    and l.period_start <= p_end and l.period_end >= p_start
    and l.lock_at <= now()
    and not (
      l.reopened_until is not null and l.reopened_until > now()
      and (l.reopen_areas is null or coalesce(p_area = any(l.reopen_areas), false))
      and (l.reopen_editors is null or coalesce(auth_profile_id() = any(l.reopen_editors), false))
      and (l.reopen_employees is null or coalesce(p_employee = any(l.reopen_employees), false))
    )
  order by l.period_start
  limit 1;
$$;

-- ── Guard. Trigger args: start-date column, end-date column (or 'open' —
-- applies from then on, pay rates), area, and optionally a fallback date
-- column for rows without a start (paystubs without a period: pay_date).
create or replace function enforce_payroll_lock()
returns trigger language plpgsql security definer set search_path = public as $$
declare
  row_list jsonb[];
  r jsonb;
  c uuid;
  s date;
  e date;
  emp uuid;
  hit payroll_period_locks;
  start_col text := tg_argv[0];
  end_col text := case when tg_nargs > 1 then tg_argv[1] else tg_argv[0] end;
  area text := case when tg_nargs > 2 then tg_argv[2] else null end;
  fallback_col text := case when tg_nargs > 3 then tg_argv[3] else null end;
  scope text;
begin
  row_list := case tg_op
    when 'INSERT' then array[to_jsonb(new)]
    when 'DELETE' then array[to_jsonb(old)]
    else array[to_jsonb(old), to_jsonb(new)]
  end;
  foreach r in array row_list loop
    s := nullif(r ->> start_col, '')::date;
    if s is null and fallback_col is not null then s := nullif(r ->> fallback_col, '')::date; end if;
    continue when s is null;
    e := case when end_col = 'open' then 'infinity'::date else coalesce(nullif(r ->> end_col, '')::date, s) end;
    emp := nullif(r ->> 'profile_id', '')::uuid;
    c := coalesce(
      nullif(r ->> 'company_id', '')::uuid,
      (select company_id from profiles where id = emp),
      auth_company_id()
    );
    continue when c is null;
    hit := payroll_lock_blocking(c, s, e, area, emp);
    if hit.id is not null then
      scope := '';
      if hit.reopened_until is not null and hit.reopened_until > now() then
        scope := ' It''s reopened only for '
          || coalesce((select string_agg(payroll_lock_area_label(a), ', ') from unnest(hit.reopen_areas) a), 'every area')
          || case when hit.reopen_editors is not null
               then ', editable by ' || (select string_agg(coalesce(nullif(display_name, ''), email), ', ') from profiles where id = any(hit.reopen_editors))
               else '' end
          || case when hit.reopen_employees is not null
               then ', for ' || (select string_agg(coalesce(nullif(display_name, ''), email), ', ') from profiles where id = any(hit.reopen_employees))
               else '' end
          || ', until ' || to_char(hit.reopened_until at time zone 'America/Chicago', 'MM/DD/YYYY HH12:MI AM') || ' CT.';
      end if;
      raise exception 'Payroll for % – % is locked (cutoff passed %).%',
        to_char(hit.period_start, 'MM/DD/YYYY'), to_char(hit.period_end, 'MM/DD/YYYY'),
        to_char(hit.lock_at at time zone 'America/Chicago', 'MM/DD/YYYY HH12:MI AM') || ' CT',
        case when scope = '' then ' Ask an Admin to reopen it.' else scope end
        using errcode = 'P0001', hint = 'payroll_locked';
    end if;
  end loop;
  return case when tg_op = 'DELETE' then old else new end;
end;
$$;

-- ── Re-attach with each table's area (and add paystubs) ──────────────────
do $$
declare
  spec text[];
  specs text[][] := array[
    -- table,                         start,            end,          area,           fallback
    array['tech_custom_pay_items',       'period_start',   'period_end', 'custom_lines', ''],
    array['tech_manual_pay_items',       'period_start',   'period_end', 'custom_lines', ''],
    array['tech_category_overrides',     'period_start',   'period_end', 'custom_lines', ''],
    array['payroll_hourly_ot_overrides', 'period_start',   'period_end', 'custom_lines', ''],
    array['tech_tax_lines',              'period_start',   'period_end', 'taxes',        ''],
    array['payroll_adjustments',         'period_start',   'period_end', 'adjustments',  ''],
    array['payroll_review_breakdowns',   'period_start',   'period_end', 'review',       ''],
    array['payroll_review_marks',        'period_start',   'period_end', 'review',       ''],
    array['payroll_employee_notes',      'period_start',   'period_end', 'review',       ''],
    array['timecard_entries',            'work_date',      'work_date',  'timecard',     ''],
    array['trainee_timecard_entries',    'work_date',      'work_date',  'timecard',     ''],
    array['timecard_corrections',        'work_date',      'work_date',  'timecard',     ''],
    array['attendance_notes',            'note_date',      'note_date',  'timecard',     ''],
    array['tech_daily_mileage',          'work_date',      'work_date',  'mileage',      ''],
    array['mileage_entries',             'work_date',      'work_date',  'mileage',      ''],
    array['pto_requests',                'start_date',     'end_date',   'pto',          ''],
    array['salary_entries',              'effective_date', 'open',       'rates',        ''],
    array['employee_files',              'period_start',   'period_end', 'paystubs',     'pay_date']
  ];
begin
  foreach spec slice 1 in array specs loop
    if to_regclass('public.' || spec[1]) is null then
      raise notice 'payroll lock: % not found, skipped', spec[1];
      continue;
    end if;
    execute format('drop trigger if exists trg_payroll_lock on %I', spec[1]);
    if spec[5] = '' then
      execute format(
        'create trigger trg_payroll_lock before insert or update or delete on %I for each row execute function enforce_payroll_lock(%L, %L, %L)',
        spec[1], spec[2], spec[3], spec[4]
      );
    else
      execute format(
        'create trigger trg_payroll_lock before insert or update or delete on %I for each row execute function enforce_payroll_lock(%L, %L, %L, %L)',
        spec[1], spec[2], spec[3], spec[4], spec[5]
      );
    end if;
  end loop;
end;
$$;

-- 0469's helper, kept for anything that calls it: "locked for everything".
create or replace function payroll_locked_period(p_company uuid, p_start date, p_end date)
returns payroll_period_locks language sql stable security definer set search_path = public as $$
  select l.* from payroll_period_locks l
  where l.company_id = p_company
    and l.period_start <= p_end and l.period_end >= p_start
    and l.lock_at <= now()
    and (l.reopened_until is null or l.reopened_until <= now())
  order by l.period_start
  limit 1;
$$;

notify pgrst, 'reload schema';
