-- =====================================================================
-- 0528 — Clocking in clears the Absent List mark for that day.
--
-- HR marks someone "Sick" (Vacation, Personal, Unnoticed …) on the Absent
-- List, then the person comes in and clocks in. Both stayed saved: the sick
-- day was still taken off their balance, the Time Off Calendar still showed
-- Sick, the late / under time warnings were hidden for the day, and HR
-- couldn't undo it because someone who clocked in is no longer on the list.
--
-- Now, when a day on timecard_entries is saved with a clock-in, that day's
-- mark is cleared. The history keeps it: "Sick" → "Clocked in", with the
-- time and who saved the punch. Covers every way a clock-in is saved (the
-- employee, a manager, an approved time correction, an approved trainee day).
--
--   * Cleared: Vacation, Sick, Personal, Holiday, Unpaid, Bereavement,
--     Unnoticed / Absent.
--   * Never touched: Present (No Clock-In), Admin, Resigned, Terminated,
--     Not yet Started, the manager's note and the attachment.
--   * A day covered by an APPROVED leave request keeps its mark: the request
--     decides that day (0423). Cancel the request to change it.
--   * Can NEVER block a clock-in: if the mark can't be cleared (for example
--     a locked payroll period), the clock-in still saves.
--
-- No pay, time card or past day is changed by running this.
--
-- Run once in the Supabase SQL Editor. Safe to run again.
-- =====================================================================

create or replace function clock_in_clears_absent_mark()
returns trigger language plpgsql security definer set search_path = public as $$
declare
  v_mark text;
begin
  if new.profile_id is null or nullif(btrim(new.check_in), '') is null then
    return null;
  end if;

  begin
    select n.hr_note into v_mark
      from attendance_notes n
     where n.profile_id = new.profile_id
       and n.note_date = new.work_date
       and btrim(n.hr_note) in ('Vacation', 'Sick', 'Personal', 'Holiday', 'Unpaid', 'Bereavement', 'Unnoticed', 'Absent')
       for update;
    if v_mark is null then return null; end if;

    if exists (
      select 1 from pto_requests r
       where r.profile_id = new.profile_id
         and r.status = 'approved'
         and new.work_date between r.start_date and r.end_date
    ) then
      return null;
    end if;

    update attendance_notes
       set hr_note = null
     where profile_id = new.profile_id
       and note_date = new.work_date;

    -- Shows in the same day history as HR's own changes (found by target_id).
    -- Its own target_type, so Analytics' Team Activity doesn't count the
    -- employee as someone who sets HR statuses.
    insert into hr_activity_log (company_id, action, target_type, target_id, target_label, details)
    values (
      new.company_id,
      'attendance_hr_status_changed',
      'attendance_clock_in',
      new.profile_id::text || '|' || new.work_date::text,
      coalesce((select coalesce(nullif(btrim(display_name), ''), email) from profiles where id = new.profile_id), new.profile_id::text)
        || ' — ' || new.work_date::text,
      jsonb_build_object('from', v_mark, 'to', 'Clocked in')
    );
  exception when others then
    -- Never block a punch because the mark couldn't be cleared.
    raise warning 'clock_in_clears_absent_mark skipped: %', sqlerrm;
  end;
  return null;
end;
$$;

drop trigger if exists trg_clock_in_clears_absent_mark on timecard_entries;
create trigger trg_clock_in_clears_absent_mark
  after insert or update on timecard_entries
  for each row execute function clock_in_clears_absent_mark();
