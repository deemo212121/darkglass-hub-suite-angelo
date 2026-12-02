-- =====================================================================
-- 0486 — Claims → OOW Monthly Report: what out-of-warranty customers paid.
--
-- Claims' monthly "OOW - NOV 2026" sheets, in AHS. One row per payment
-- (a ticket usually has two: the diagnosis at the first visit, then
-- labor + parts at the repair):
--   Claimed · Date collected · Ticket # · Location · State ·
--   DX · Labor · Parts · Mileage · Tax · Total · Payment method · Remarks
--
-- claimed_date   : the sheet's CLAIMED date — decides the month.
-- collected_date : when the customer paid; blank when not known.
-- total          : what was collected. DX + Labor + Parts + Mileage + Tax
--                  when added on the page; an imported row keeps its
--                  sheet's TOTAL. A refund can be entered as negatives.
-- payment_method : 'cc' | 'check' | 'cash', or what the sheet said.
-- ticket_no      : as typed — not tied to tickets.id, so a payment for a
--                  ticket that isn't in AHS (or was renamed) still counts.
--
-- Access: Claims, Accounting (Finance), Admin, Super Admin.
--
-- New table and functions only — nothing else is changed, no data touched.
-- Safe to run again. Run once in the Supabase SQL Editor, after 0485.
-- =====================================================================

create or replace function oow_payments_can_access()
returns boolean language sql stable security definer set search_path = public as $$
  select is_claims() or is_finance() or is_admin() or is_company_superadmin() or is_superadmin();
$$;

create table if not exists oow_payments (
  id              uuid primary key default gen_random_uuid(),
  company_id      uuid not null references companies(id) on delete cascade,
  ticket_no       text not null check (btrim(ticket_no) <> ''),
  claimed_date    date not null,
  collected_date  date,
  location        text not null default '',
  state           text not null default '',
  dx              numeric(12,2) not null default 0,
  labor           numeric(12,2) not null default 0,
  parts           numeric(12,2) not null default 0,
  mileage         numeric(12,2) not null default 0,
  tax             numeric(12,2) not null default 0,
  total           numeric(12,2) not null default 0,
  payment_method  text not null default '',
  remarks         text not null default '',
  -- Set on rows that came from Import: the file name, so an import can be found later.
  import_source   text,
  created_by      uuid references profiles(id) on delete set null,
  created_by_name text,
  created_at      timestamptz not null default now(),
  updated_by_name text,
  updated_at      timestamptz not null default now()
);

create index if not exists idx_oow_payments_company_claimed on oow_payments(company_id, claimed_date desc);
create index if not exists idx_oow_payments_company_ticket on oow_payments(company_id, upper(ticket_no));

-- Who added / last changed it, from the signed-in profile (not trusted from the page).
create or replace function oow_payments_stamp()
returns trigger language plpgsql security definer set search_path = public as $$
declare
  v_name text := (select coalesce(nullif(btrim(display_name), ''), email) from profiles where id = auth_profile_id());
begin
  if tg_op = 'INSERT' then
    new.company_id := auth_company_id();
    new.created_by := auth_profile_id();
    new.created_by_name := v_name;
    new.created_at := now();
  else
    new.company_id := old.company_id;
    new.created_by := old.created_by;
    new.created_by_name := old.created_by_name;
    new.created_at := old.created_at;
    new.import_source := old.import_source;
  end if;
  new.updated_by_name := v_name;
  new.updated_at := now();
  return new;
end;
$$;

drop trigger if exists trg_oow_payments_stamp on oow_payments;
create trigger trg_oow_payments_stamp before insert or update on oow_payments
  for each row execute function oow_payments_stamp();

alter table oow_payments enable row level security;

drop policy if exists oow_payments_select on oow_payments;
create policy oow_payments_select on oow_payments
  for select using (company_id = auth_company_id() and oow_payments_can_access());

drop policy if exists oow_payments_insert on oow_payments;
create policy oow_payments_insert on oow_payments
  for insert with check (oow_payments_can_access());

drop policy if exists oow_payments_update on oow_payments;
create policy oow_payments_update on oow_payments
  for update using (company_id = auth_company_id() and oow_payments_can_access())
  with check (company_id = auth_company_id() and oow_payments_can_access());

drop policy if exists oow_payments_delete on oow_payments;
create policy oow_payments_delete on oow_payments
  for delete using (company_id = auth_company_id() and oow_payments_can_access());
