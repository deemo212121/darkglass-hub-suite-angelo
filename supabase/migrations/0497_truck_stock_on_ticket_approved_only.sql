-- =====================================================================
-- 0497 — Truck Stock On Ticket: a pull from the ticket shows up only once
--        it's APPROVED (not while pending).
--
-- 0496 added a pull to On Ticket the moment it was requested. While it's
-- pending it already shows in Truck Stock Requests, so it was listed twice,
-- and marking the part Used on the ticket before approval moved it to Used
-- even though the request could still be rejected (stock given back too).
--
-- Now:
--   * Pending  → only in Truck Stock Requests.
--   * Approved → added to On Ticket. If the ticket's part is already marked
--                Used, it goes straight to the Used list instead.
--   * Rejected → removed from On Ticket (if it was there).
--   * Received → stays as it is (added if it somehow isn't there yet).
-- Lines set to TICKET from the Stock tab are not affected.
--
-- Also removes the On Ticket lines of pulls that are still pending (they
-- come back when approved). Run once in the Supabase SQL Editor after 0496.
-- Safe to rerun.
-- =====================================================================

create or replace function truck_stock_on_ticket_from_pull()
returns trigger language plpgsql security definer set search_path = public as $$
declare
  t      record;
  v_used boolean;
  v_qty  integer := greatest(1, coalesce(new.quantity, 1)::integer);
begin
  if new.status = 'rejected' then
    if tg_op = 'UPDATE' and old.status is distinct from 'rejected' then
      delete from truck_stock_on_ticket where pull_request_id = new.id;
    end if;
    return new;
  end if;

  -- Only on reaching approved / received (from pending, or inserted that way).
  if new.status not in ('approved', 'received') then
    return new;
  end if;
  if tg_op = 'UPDATE' and old.status in ('approved', 'received') then
    return new;
  end if;
  if exists (select 1 from truck_stock_on_ticket where pull_request_id = new.id) then
    return new;
  end if;

  select ticket_no, technician, company_id into t from tickets where id = new.ticket_id;
  if t.ticket_no is null then
    return new;
  end if;
  select upper(btrim(coalesce(status, ''))) = 'USED' into v_used from parts where id = new.part_id;

  if coalesce(v_used, false) then
    -- Already used on the ticket: straight to the Used list.
    insert into truck_stock_used (company_id, branch, part_no, ticket_no, quantity, used_date, tech, storage_location, notes)
    values (t.company_id, new.branch, new.part_no, t.ticket_no, v_qty, current_date, nullif(btrim(t.technician), ''), new.storage_location,
            'Pulled on the ticket · Auto: already marked Used on the ticket when the pull was approved')
    on conflict (company_id, branch, part_no, ticket_no) do update
      set quantity = truck_stock_used.quantity + excluded.quantity,
          used_date = excluded.used_date,
          tech = coalesce(truck_stock_used.tech, excluded.tech),
          notes = left(concat_ws(' · ', nullif(truck_stock_used.notes, ''), excluded.notes), 500);
  else
    insert into truck_stock_on_ticket (company_id, pull_request_id, part_id, branch, part_no, ticket_no, quantity, tech, storage_location, notes, taken_by)
    values (t.company_id, new.id, new.part_id, new.branch, new.part_no, t.ticket_no, v_qty,
            nullif(btrim(t.technician), ''), new.storage_location, 'Pulled on the ticket', new.requested_by)
    on conflict (pull_request_id) do nothing;
  end if;
  return new;
end;
$$;

drop trigger if exists trg_truck_stock_on_ticket_from_pull on truck_stock_pull_requests;
create trigger trg_truck_stock_on_ticket_from_pull after insert or update of status on truck_stock_pull_requests
  for each row execute function truck_stock_on_ticket_from_pull();

-- Pulls still pending come off On Ticket (they're added again when approved).
delete from truck_stock_on_ticket o
using truck_stock_pull_requests p
where o.pull_request_id = p.id and p.status = 'pending';

notify pgrst, 'reload schema';
