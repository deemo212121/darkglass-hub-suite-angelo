-- ============================================================================
-- 0490 — Branch Commission: one person, two branches in the same week.
-- (Angelo's 0488, renumbered: 0488 here is client_errors.)
--
-- branch_commission_tech_tally gets branch_key:
--   ''        = the person's own branch that week (every row there today)
--   otherwise = a second branch that week — a Flash Tech trip there (Flash
--               Tech Calendar) or one added by hand — with its own
--               Completion % / LTP % / Tickets, so each branch counts only
--               the work done there.
-- The one-row-per-person-per-week rule becomes one row per person per week
-- per branch. Existing rows become '' (their own branch) — nothing moves.
--
-- Run once in the Supabase SQL Editor, after 0489. Safe to rerun.
-- ============================================================================

alter table branch_commission_tech_tally add column if not exists branch_key text not null default '';

-- Drop the old unique (company_id, profile_id, period_start, period_end), whatever it's named.
do $$
declare
  c record;
begin
  for c in
    select con.conname
    from pg_constraint con
    join pg_class rel on rel.oid = con.conrelid
    where rel.relname = 'branch_commission_tech_tally'
      and con.contype = 'u'
      and (
        select array_agg(att.attname::text order by att.attname)
        from unnest(con.conkey) k
        join pg_attribute att on att.attrelid = con.conrelid and att.attnum = k
      ) = array['company_id', 'period_end', 'period_start', 'profile_id']
  loop
    execute format('alter table branch_commission_tech_tally drop constraint %I', c.conname);
  end loop;
end;
$$;

do $$
begin
  if not exists (
    select 1 from pg_constraint where conname = 'branch_commission_tech_tally_person_week_branch_key'
  ) then
    alter table branch_commission_tech_tally
      add constraint branch_commission_tech_tally_person_week_branch_key
      unique (company_id, profile_id, period_start, period_end, branch_key);
  end if;
end;
$$;

notify pgrst, 'reload schema';
