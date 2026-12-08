-- =====================================================================
-- 0504 — Notification Organizer: routing, audit trail, test sends
--         (Phases 2–6). Run after 0503.
--
-- ADD-ONLY. No existing row, policy or notification is changed or removed.
--
--  1. notifications gets three optional columns:
--       event_key       — which registry event sent it (set by the app)
--       is_test         — a test send from the Organizer (shown as TEST)
--       idempotency_key — the same alert can't land twice for one person
--                         (e.g. "API failing" fired by several open browsers)
--     The 0503 recorder is updated to copy event_key / is_test into the log.
--  2. notification_extra_recipients — specific people added to an alert on
--     top of its roles (Admin → Notification Organizer → Routing).
--  3. The two alerts that used to go to "Naveen, Ian, Tina" by first name
--     (API failing, Locked ticket part edit) now use roles + this list.
--     The list is pre-filled with the active people whose first name is
--     Naveen, Ian or Tina, so they keep getting them. Check the result at
--     the bottom and fix it in Routing if it picked the wrong person.
--  4. notification_config_audit — who changed which role / person / opt-out
--     and when. Written by triggers only; Admin and above can read it.
-- =====================================================================

-- ---------- 1. notifications: optional tags ----------
alter table notifications add column if not exists event_key text;
alter table notifications add column if not exists is_test boolean not null default false;
alter table notifications add column if not exists idempotency_key text;
create unique index if not exists uq_notifications_idempotency
  on notifications(recipient_id, idempotency_key) where idempotency_key is not null;

create or replace function notification_log_record()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  begin
    if tg_op = 'INSERT' then
      insert into notification_log (company_id, notification_id, event_key, is_test, channel, status, recipient_id, sender_id, sender_name, body_preview, link_to, source, created_at, sent_at)
      values (new.company_id, new.id, new.event_key, coalesce(new.is_test, false), 'in_app', 'sent', new.recipient_id, new.sender_id, new.sender_name, left(new.body, 300), new.link_to, 'bell-recorder', new.created_at, new.created_at)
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
    raise warning 'notification_log_record failed: %', sqlerrm;
  end;
  if tg_op = 'DELETE' then
    return old;
  end if;
  return new;
end;
$$;

-- ---------- 2. Extra people per alert ----------
create table if not exists notification_extra_recipients (
  id           uuid primary key default gen_random_uuid(),
  company_id   uuid not null references companies(id) on delete cascade,
  trigger_key  text not null,
  profile_id   uuid not null references profiles(id) on delete cascade,
  created_at   timestamptz not null default now(),
  unique (company_id, trigger_key, profile_id)
);
create index if not exists idx_notification_extra_recipients_company on notification_extra_recipients(company_id, trigger_key);

drop trigger if exists trg_notification_extra_recipients_stamp on notification_extra_recipients;
create trigger trg_notification_extra_recipients_stamp before insert on notification_extra_recipients
  for each row execute function notification_role_gates_stamp();

alter table notification_extra_recipients enable row level security;
alter table notification_extra_recipients force row level security;

-- Everyone in the company can read (senders need it to find recipients).
drop policy if exists notification_extra_recipients_select on notification_extra_recipients;
create policy notification_extra_recipients_select on notification_extra_recipients
  for select using (company_id = auth_company_id() or is_superadmin());

drop policy if exists notification_extra_recipients_insert on notification_extra_recipients;
create policy notification_extra_recipients_insert on notification_extra_recipients
  for insert with check (
    (company_id = auth_company_id() or is_superadmin())
    and (is_admin() or is_company_superadmin() or is_superadmin())
  );

drop policy if exists notification_extra_recipients_delete on notification_extra_recipients;
create policy notification_extra_recipients_delete on notification_extra_recipients
  for delete using (
    (company_id = auth_company_id() or is_superadmin())
    and (is_admin() or is_company_superadmin() or is_superadmin())
  );

-- ---------- 4. Audit trail for routing changes ----------
create table if not exists notification_config_audit (
  id              uuid primary key default gen_random_uuid(),
  company_id      uuid not null references companies(id) on delete cascade,
  -- role_gate | opt_out | extra_recipient
  kind            text not null,
  action          text not null check (action in ('added', 'removed')),
  trigger_key     text not null,
  -- the role code, firebase uid (opt-out) or profile id (extra person)
  target          text not null,
  target_name     text,
  changed_by      uuid,
  changed_by_name text,
  created_at      timestamptz not null default now()
);
create index if not exists idx_notification_config_audit_company on notification_config_audit(company_id, created_at desc);

alter table notification_config_audit enable row level security;
alter table notification_config_audit force row level security;

drop policy if exists notification_config_audit_select on notification_config_audit;
create policy notification_config_audit_select on notification_config_audit
  for select using (
    is_superadmin()
    or (company_id = auth_company_id() and (is_admin() or is_company_superadmin()))
  );
-- No insert / update / delete policies: only the triggers below write here.

create or replace function notification_config_audit_record()
returns trigger language plpgsql security definer set search_path = public as $$
declare
  r          record;
  v_kind     text;
  v_target   text;
  v_name     text;
  v_by       uuid;
  v_by_name  text;
begin
  begin
    if tg_op = 'DELETE' then r := old; else r := new; end if;
    if tg_table_name = 'notification_role_gates' then
      v_kind := 'role_gate';
      v_target := r.role;
      v_name := r.role;
    elsif tg_table_name = 'notification_user_opt_outs' then
      v_kind := 'opt_out';
      v_target := r.firebase_uid;
      select coalesce(display_name, email) into v_name from profiles where firebase_uid = r.firebase_uid limit 1;
    else
      v_kind := 'extra_recipient';
      v_target := r.profile_id::text;
      select coalesce(display_name, email) into v_name from profiles where id = r.profile_id;
    end if;
    select id, coalesce(display_name, email) into v_by, v_by_name from profiles where id = auth_profile_id();
    insert into notification_config_audit (company_id, kind, action, trigger_key, target, target_name, changed_by, changed_by_name)
    values (r.company_id, v_kind, case when tg_op = 'DELETE' then 'removed' else 'added' end, r.trigger_key, v_target, v_name, v_by,
            coalesce(v_by_name, case when auth_profile_id() is null then 'System (migration)' end));
  exception when others then
    raise warning 'notification_config_audit_record failed: %', sqlerrm;
  end;
  if tg_op = 'DELETE' then return old; end if;
  return new;
end;
$$;

drop trigger if exists trg_notification_role_gates_audit on notification_role_gates;
create trigger trg_notification_role_gates_audit after insert or delete on notification_role_gates
  for each row execute function notification_config_audit_record();

drop trigger if exists trg_notification_user_opt_outs_audit on notification_user_opt_outs;
create trigger trg_notification_user_opt_outs_audit after insert or delete on notification_user_opt_outs
  for each row execute function notification_config_audit_record();

drop trigger if exists trg_notification_extra_recipients_audit on notification_extra_recipients;
create trigger trg_notification_extra_recipients_audit after insert or delete on notification_extra_recipients
  for each row execute function notification_config_audit_record();

-- ---------- 3. Keep Naveen / Ian / Tina on the two name-based alerts ----------
insert into notification_extra_recipients (company_id, trigger_key, profile_id)
select p.company_id, k.trigger_key, p.id
  from profiles p
 cross join (values ('api_health_alert'), ('locked_ticket_part_edit')) as k(trigger_key)
 where p.is_active
   and lower(split_part(trim(coalesce(p.display_name, '')), ' ', 1)) in ('naveen', 'ian', 'tina')
on conflict do nothing;

-- "Candidate hired" had three people hard-coded by profile id (Naveen
-- Lakhani, Yujung Chris Yong, Lou Basco) — now Extra people, editable in Routing.
insert into notification_extra_recipients (company_id, trigger_key, profile_id)
select p.company_id, 'hr_candidate_hired', p.id
  from profiles p
 where p.id in ('bec83133-0de3-4fa6-8174-f6aa1b04d3e8', 'f4131c1f-0676-40e0-aa61-dc10ca620259', '17e098e0-f237-45dc-b8e0-13e34cf275fc')
on conflict do nothing;

-- Result: who was added as Extra people (fix in Routing if wrong).
select e.trigger_key, p.display_name, p.role
  from notification_extra_recipients e
  join profiles p on p.id = e.profile_id
 where e.trigger_key in ('api_health_alert', 'locked_ticket_part_edit', 'hr_candidate_hired')
 order by e.trigger_key, p.display_name;
