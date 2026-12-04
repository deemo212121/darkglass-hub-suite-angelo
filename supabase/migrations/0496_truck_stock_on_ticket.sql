-- =====================================================================
-- 0496 — Truck Stock: the On Ticket list, and Used set automatically
--        from the ticket.
--
-- Part Inventory → Truck Stock → On Ticket. A part taken off the truck for
-- a ticket sits here (branch, part #, ticket #, qty, tech) until it's used:
--   * Setting a Truck Stock row to TICKET asks for the ticket # and the qty;
--     those units come off the row onto this list (the app inserts them).
--   * A part pulled from Truck Stock on the ticket itself (Parts tab → pull,
--     truck_stock_pull_requests) is added here automatically, and removed
--     again if that pull is rejected (its stock is restored as before).
--
-- When that part's status on the ticket (parts.status) becomes USED —
-- from the ticket page, the tech app or Part Management — its On Ticket
-- line moves to the Used list (truck_stock_used, 0422) with the ticket #,
-- so nobody has to go back and set it by hand. Nothing is taken off stock
-- again: the units already came off when they went On Ticket.
--
-- Same company scoping / RLS as truck_stock_missing (0478). Run once in
-- the Supabase SQL Editor. Safe to rerun. Changes no existing row.
-- =====================================================================

create table if not exists truck_stock_on_ticket (
  id               uuid primary key default gen_random_uuid(),
  company_id       uuid not null references companies(id) on delete cascade,
  -- The stock row it came off (cleared if that row is removed).
  truck_stock_id   uuid references truck_stock(id) on delete set null,
  -- Set when it came from a pull on the ticket (one line per pull).
  pull_request_id  uuid unique references truck_stock_pull_requests(id) on delete cascade,
  -- The ticket's part line, when known (a pull knows it) — matched first when it turns Used.
  part_id          uuid,
  branch           text not null,
  part_no          text not null,
  ticket_no        text not null,
  quantity         integer not null check (quantity > 0),
  taken_date       date not null default current_date,
  tech             text,
  description      text,
  storage_location text,
  notes            text,
  taken_by         uuid references profiles(id) on delete set null,
  taken_by_name    text,
  created_at       timestamptz not null default now(),
  updated_at       timestamptz not null default now()
);
create index if not exists idx_truck_stock_on_ticket_company on truck_stock_on_ticket(company_id, branch);
create index if not exists idx_truck_stock_on_ticket_ticket on truck_stock_on_ticket(company_id, upper(btrim(ticket_no)));

create or replace function truck_stock_on_ticket_stamp()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  if new.company_id is null then
    new.company_id := auth_company_id();
  end if;
  if tg_op = 'INSERT' then
    new.taken_by := coalesce(new.taken_by, auth_profile_id());
    new.taken_by_name := coalesce(nullif(btrim(new.taken_by_name), ''),
      (select coalesce(nullif(btrim(display_name), ''), email) from profiles where id = new.taken_by));
  end if;
  new.updated_at := now();
  return new;
end;
$$;
drop trigger if exists trg_truck_stock_on_ticket_stamp on truck_stock_on_ticket;
create trigger trg_truck_stock_on_ticket_stamp before insert or update on truck_stock_on_ticket
  for each row execute function truck_stock_on_ticket_stamp();

alter table truck_stock_on_ticket enable row level security;
alter table truck_stock_on_ticket force row level security;

drop policy if exists truck_stock_on_ticket_select on truck_stock_on_ticket;
create policy truck_stock_on_ticket_select on truck_stock_on_ticket
  for select using (company_id = auth_company_id() or is_superadmin());
drop policy if exists truck_stock_on_ticket_insert on truck_stock_on_ticket;
create policy truck_stock_on_ticket_insert on truck_stock_on_ticket
  for insert with check (company_id = auth_company_id() or is_superadmin());
drop policy if exists truck_stock_on_ticket_update on truck_stock_on_ticket;
create policy truck_stock_on_ticket_update on truck_stock_on_ticket
  for update using (company_id = auth_company_id() or is_superadmin())
              with check (company_id = auth_company_id() or is_superadmin());
drop policy if exists truck_stock_on_ticket_delete on truck_stock_on_ticket;
create policy truck_stock_on_ticket_delete on truck_stock_on_ticket
  for delete using (company_id = auth_company_id() or is_superadmin());

-- ---------- A pull on the ticket → On Ticket (and off again if rejected) ----------
create or replace function truck_stock_on_ticket_from_pull()
returns trigger language plpgsql security definer set search_path = public as $$
declare
  t record;
begin
  if tg_op = 'UPDATE' and new.status = 'rejected' and old.status is distinct from 'rejected' then
    delete from truck_stock_on_ticket where pull_request_id = new.id;
    return new;
  end if;
  if tg_op = 'INSERT' and new.status <> 'rejected' then
    select ticket_no, technician, company_id into t from tickets where id = new.ticket_id;
    if t.ticket_no is null then
      return new;
    end if;
    insert into truck_stock_on_ticket (company_id, pull_request_id, part_id, branch, part_no, ticket_no, quantity, tech, storage_location, notes, taken_by)
    values (t.company_id, new.id, new.part_id, new.branch, new.part_no, t.ticket_no, greatest(1, coalesce(new.quantity, 1)::integer),
            nullif(btrim(t.technician), ''), new.storage_location, 'Pulled on the ticket', new.requested_by)
    on conflict (pull_request_id) do nothing;
  end if;
  return new;
end;
$$;
drop trigger if exists trg_truck_stock_on_ticket_from_pull on truck_stock_pull_requests;
create trigger trg_truck_stock_on_ticket_from_pull after insert or update of status on truck_stock_pull_requests
  for each row execute function truck_stock_on_ticket_from_pull();

-- ---------- The part turns USED on its ticket → On Ticket line moves to Used ----------
create or replace function truck_stock_on_ticket_part_used()
returns trigger language plpgsql security definer set search_path = public as $$
declare
  t      record;
  r      truck_stock_on_ticket;
  v_part text := upper(btrim(coalesce(new.part_no, '')));
  v_by   text;
begin
  if upper(btrim(coalesce(new.status, ''))) <> 'USED' then
    return new;
  end if;
  if tg_op = 'UPDATE' and upper(btrim(coalesce(old.status, ''))) = 'USED' then
    return new;
  end if;
  select ticket_no, technician into t from tickets where id = new.ticket_id;
  if t.ticket_no is null then
    return new;
  end if;
  v_by := (select coalesce(nullif(btrim(display_name), ''), email) from profiles where id = auth_profile_id());

  for r in
    select * from truck_stock_on_ticket o
    where o.company_id = new.company_id
      and upper(btrim(o.ticket_no)) = upper(btrim(t.ticket_no))
      and (
        o.part_id = new.id
        or (o.part_id is null and v_part <> '' and (upper(btrim(o.part_no)) = v_part or upper(btrim(o.part_no)) like v_part || ' %'))
      )
    for update
  loop
    insert into truck_stock_used (company_id, branch, part_no, ticket_no, quantity, used_date, tech, storage_location, description, notes)
    values (r.company_id, r.branch, r.part_no, r.ticket_no, r.quantity, current_date,
            coalesce(r.tech, nullif(btrim(t.technician), '')), r.storage_location, r.description,
            left(concat_ws(' · ', nullif(r.notes, ''), 'Auto: marked Used on the ticket' || coalesce(' by ' || v_by, '')), 500))
    on conflict (company_id, branch, part_no, ticket_no) do update
      set quantity = truck_stock_used.quantity + excluded.quantity,
          used_date = excluded.used_date,
          tech = coalesce(truck_stock_used.tech, excluded.tech),
          notes = left(concat_ws(' · ', nullif(truck_stock_used.notes, ''), excluded.notes), 500);
    delete from truck_stock_on_ticket where id = r.id;
  end loop;
  return new;
end;
$$;
drop trigger if exists trg_truck_stock_on_ticket_part_used on parts;
create trigger trg_truck_stock_on_ticket_part_used after insert or update of status on parts
  for each row execute function truck_stock_on_ticket_part_used();

notify pgrst, 'reload schema';
