-- ============================================================================
-- 0495 — GH Tracker: each logged number also keeps
--   status        — CL-Need Cancel, CSR-Left Message for Cx, GEN INQUIRY … (the list is in csrGhTracker.ts)
--   direction     — 'inbound', 'outbound' or 'gen_update'
--   ticket_number — the ticket the call was about (optional)
-- Older rows stay as they are (all three empty).
--
-- Run once in the Supabase SQL Editor. Only adds columns; safe to rerun.
-- ============================================================================

alter table csr_gh_tracker_entries add column if not exists status text;
alter table csr_gh_tracker_entries add column if not exists direction text;
alter table csr_gh_tracker_entries add column if not exists ticket_number text;

alter table csr_gh_tracker_entries drop constraint if exists csr_gh_tracker_entries_direction_check;
alter table csr_gh_tracker_entries add constraint csr_gh_tracker_entries_direction_check
  check (direction is null or direction in ('inbound', 'outbound', 'gen_update'));

notify pgrst, 'reload schema';
