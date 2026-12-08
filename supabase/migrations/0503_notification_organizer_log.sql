-- =====================================================================
-- 0503 — Notification Organizer: delivery log (Phase 1, view-only)
--
-- Admin → Notification Organizer reads this table. It is ADD-ONLY: no
-- existing table, policy or sender changes behaviour.
--
--  * notification_log — one row per notification per recipient per
--    channel: generated / queued / sent / delivered / read / failed, with
--    errors, attempts and timestamps.
--  * A recorder on `notifications` (the in-app bell table) logs every row
--    as it is inserted (status sent), marks it read / unread when read_at
--    changes, and notes when the recipient deletes it — so every bell
--    notification shows up, including senders not moved to the registry yet.
--    The recorder can never block a notification: if logging fails, the
--    notification still goes through (a WARNING is raised).
--  * Browser senders that don't use `notifications` (the older Firebase
--    bell, HR form DMs) insert their own rows, sent or failed.
--  * Existing bell notifications are copied in once (backfill), so the
--    page has history from day one. Safe to rerun.
--
-- Who can read it: Admin and above of the same company (message previews
-- can be private). Nobody can edit or delete log rows from the app.
--
-- Run once in the Supabase SQL Editor, after 0502.
-- =====================================================================

create table if not exists notification_log (
  id                   uuid primary key default gen_random_uuid(),
  company_id           uuid not null references companies(id) on delete cascade,
  -- notifications.id for bell rows (no FK — people delete their notifications; the log stays).
  notification_id      uuid,
  -- Registry event key when the sender passes one (Phase 3). Empty = the page matches it by text / link.
  event_key            text,
  channel              text not null check (channel in ('in_app', 'in_app_firebase', 'dm', 'email')),
  status               text not null check (status in ('generated', 'queued', 'sent', 'delivered', 'read', 'failed')),
  recipient_id         uuid references profiles(id) on delete set null,
  -- Firebase uid (older Firebase bell) or email address when there is no profile id.
  recipient_ref        text,
  sender_id            uuid,
  sender_name          text,
  -- First 300 characters only; empty for sensitive events.
  body_preview         text,
  link_to              text,
  error                text,
  attempts             int not null default 1,
  is_test              boolean not null default false,
  idempotency_key      text,
  -- Where the row came from: bell-recorder, backfill, firebase-sender, hr-dm-sender …
  source               text not null default 'bell-recorder',
  created_at           timestamptz not null default now(),
  sent_at              timestamptz,
  read_at              timestamptz,
  failed_at            timestamptz,
  recipient_deleted_at timestamptz
);

create index if not exists idx_notification_log_company_created on notification_log(company_id, created_at desc);
create index if not exists idx_notification_log_recipient on notification_log(recipient_id, created_at desc);
create unique index if not exists uq_notification_log_notification on notification_log(notification_id) where notification_id is not null;
create unique index if not exists uq_notification_log_idempotency on notification_log(company_id, idempotency_key) where idempotency_key is not null;

-- Rows inserted from the browser get the caller's company.
create or replace function notification_log_stamp()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  if new.company_id is null then
    new.company_id := auth_company_id();
  end if;
  return new;
end;
$$;

drop trigger if exists trg_notification_log_stamp on notification_log;
create trigger trg_notification_log_stamp before insert on notification_log
  for each row execute function notification_log_stamp();

alter table notification_log enable row level security;
alter table notification_log force row level security;

drop policy if exists notification_log_select on notification_log;
create policy notification_log_select on notification_log
  for select using (
    is_superadmin()
    or (company_id = auth_company_id() and (is_admin() or is_company_superadmin()))
  );

-- Browser senders (Firebase bell, HR DMs) log their own sends for their own company.
drop policy if exists notification_log_insert on notification_log;
create policy notification_log_insert on notification_log
  for insert with check (
    (company_id = auth_company_id() or is_superadmin())
    and source <> 'bell-recorder'
    and source <> 'backfill'
  );
-- No update / delete policies: only the recorder below changes rows.

-- ---------- Recorder on the bell table ----------
create or replace function notification_log_record()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  begin
    if tg_op = 'INSERT' then
      insert into notification_log (company_id, notification_id, channel, status, recipient_id, sender_id, sender_name, body_preview, link_to, source, created_at, sent_at)
      values (new.company_id, new.id, 'in_app', 'sent', new.recipient_id, new.sender_id, new.sender_name, left(new.body, 300), new.link_to, 'bell-recorder', new.created_at, new.created_at)
      on conflict do nothing;
    elsif tg_op = 'UPDATE' then
      if new.read_at is distinct from old.read_at then
        update notification_log
           set status = case when new.read_at is not null then 'read' else 'sent' end,
               read_at = new.read_at
         where notification_id = new.id;
      end if;
    elsif tg_op = 'DELETE' then
      update notification_log set recipient_deleted_at = now() where notification_id = old.id;
    end if;
  exception when others then
    -- Never block the notification itself because of the log.
    raise warning 'notification_log_record failed: %', sqlerrm;
  end;
  if tg_op = 'DELETE' then
    return old;
  end if;
  return new;
end;
$$;

drop trigger if exists trg_notification_log_record on notifications;
create trigger trg_notification_log_record after insert or update of read_at or delete on notifications
  for each row execute function notification_log_record();

-- ---------- Backfill: existing bell notifications ----------
insert into notification_log (company_id, notification_id, channel, status, recipient_id, sender_id, sender_name, body_preview, link_to, source, created_at, sent_at, read_at)
select n.company_id, n.id, 'in_app', case when n.read_at is not null then 'read' else 'sent' end,
       n.recipient_id, n.sender_id, n.sender_name, left(n.body, 300), n.link_to, 'backfill', n.created_at, n.created_at, n.read_at
  from notifications n
on conflict do nothing;

-- Result (the SQL Editor shows only the last query):
select count(*) as log_rows, count(*) filter (where source = 'backfill') as backfilled, min(created_at) as oldest
  from notification_log;
