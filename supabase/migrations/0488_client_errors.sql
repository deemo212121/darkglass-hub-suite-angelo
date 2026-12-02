-- =====================================================================
-- 0488 — Screen errors: what went wrong on people's screens
-- (Angelo's 0486, renumbered: 0486 here is oow_payments.)
-- (AHS Server Status → Screen Errors).
--
-- Recorded quietly in the browser (src/lib/clientErrors.ts), nothing shown
-- to the person:
--   crash    — a page that failed to show ("This page didn't load")
--   error    — a script error on the page
--   promise  — an action that failed with nothing catching it
--   request  — a save / load the database or the app's server refused
--              (status 400+ or no connection)
--   toast    — a red error message the app showed
-- Each row: who, which page, what failed, details, browser / device, build.
-- The same error is sent once per few minutes per person, at most 30 a
-- session, so one broken page can't flood the table.
--
-- Who can do what:
--   anyone signed in : adds rows for themselves (the server fills in who and
--                      which company)
--   Admin and up     : read their company's rows
--   nobody           : edits or deletes; rows older than 30 days are cleared
--                      automatically now and then as new ones come in.
--
-- New table and functions only — nothing existing is changed.
-- Safe to rerun. Run once in the Supabase SQL Editor.
-- =====================================================================

create table if not exists client_errors (
  id           bigint generated always as identity primary key,
  company_id   uuid not null references companies(id) on delete cascade,
  profile_id   uuid references profiles(id) on delete set null,
  user_name    text check (length(user_name) <= 200),
  created_at   timestamptz not null default now(),
  kind         text not null check (kind in ('crash', 'error', 'promise', 'request', 'toast')),
  path         text not null check (length(path) between 1 and 300),
  message      text not null check (length(message) between 1 and 1000),
  details      text check (length(details) <= 4000),
  device       text check (length(device) <= 20),
  browser      text check (length(browser) <= 300),
  git_sha      text check (length(git_sha) <= 64)
);

create index if not exists idx_client_errors_company_created on client_errors(company_id, created_at desc);

-- Insert: the server says who and which company.
create or replace function client_errors_before_insert()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  new.profile_id := auth_profile_id();
  new.company_id := auth_company_id();
  new.created_at := now();
  return new;
end;
$$;

drop trigger if exists trg_client_errors_before_insert on client_errors;
create trigger trg_client_errors_before_insert
  before insert on client_errors
  for each row execute function client_errors_before_insert();

-- Every so often (about 1 insert in 50), clear rows older than 30 days.
create or replace function client_errors_trim()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  if random() < 0.02 then
    delete from client_errors where created_at < now() - interval '30 days';
  end if;
  return null;
end;
$$;

drop trigger if exists trg_client_errors_trim on client_errors;
create trigger trg_client_errors_trim
  after insert on client_errors
  for each statement execute function client_errors_trim();

alter table client_errors enable row level security;

drop policy if exists client_errors_insert on client_errors;
create policy client_errors_insert on client_errors
  for insert with check (
    profile_id = (select auth_profile_id())
    and company_id = (select auth_company_id())
  );

drop policy if exists client_errors_select on client_errors;
create policy client_errors_select on client_errors
  for select using (
    company_id = (select auth_company_id())
    and ((select is_admin()) or (select is_company_superadmin()) or (select is_superadmin()))
  );

-- No update or delete policy: rows are never edited, only trimmed above.
