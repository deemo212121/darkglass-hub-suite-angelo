/**
 * GH Tracker (CsrGhTracker.tsx) — replaces the old CSR Self Service "+1"
 * counter with a real per-CSR log of phone numbers called/attempted for a
 * day, matching the reference spreadsheet's one-column-per-agent layout.
 * See migration 0317 for why this table's RLS is row-scoped (agents can
 * only ever see/write their own rows) rather than the "any company member"
 * pattern the rest of csr_daily_report_entries/csr_mistake_log_entries use.
 *
 * getGhCountsByProfileForRange feeds CSRTeamDailyReport.tsx's GH column —
 * GH is just how many numbers a CSR logged that day, no separate stored
 * total (same "computed, not typed" convention Schedule/Update/Total on
 * that page now follow).
 */

import { supabase } from "./client";

export interface CsrGhTrackerEntry {
  id: string;
  profileId: string;
  entryDate: string; // "YYYY-MM-DD"
  phoneNumber: string;
  note: string | null;
  /** One of GH_STATUSES (migration 0495); null on older rows. */
  status: string | null;
  direction: GhDirection | null;
  ticketNumber: string | null;
  createdAt: string;
}

export type GhDirection = "inbound" | "outbound" | "gen_update";

/** The Status choices on GH Tracker. */
export const GH_STATUSES = [
  "CL-Need Cancel",
  "CL-Parts Back Ordered",
  "CL-Ready to Complete",
  "CSR-Left Message for Cx",
  "OP-Ready for Service",
  "OP-UPDATE HOLD",
  "OP-Waiting for Part",
  "PT-Need PreAuthorization",
  "TR-Need PO",
  "TR-Need Triage",
  "GEN INQUIRY",
  "GEN COMPLAIN",
] as const;

const SELECT_OLD = "id, profile_id, entry_date, phone_number, note, created_at";
const SELECT = `${SELECT_OLD}, status, direction, ticket_number`;
/** True once migration 0495 is known to be missing — reads fall back to the old columns. */
let noStatusColumns = false;
const missing0495 = (msg: string) => /status|direction|ticket_number/i.test(msg) && /column|schema/i.test(msg);
export const GH_STATUS_MIGRATION_MSG = "Run migration 0495 in Supabase first (it adds Status, Inbound / Outbound and Ticket #).";

/** Runs a read with the new columns, or the old ones when 0495 isn't in yet. */
async function readRows(run: (cols: string) => PromiseLike<{ data: unknown[] | null; error: { message: string } | null }>): Promise<CsrGhTrackerEntry[]> {
  if (!noStatusColumns) {
    const { data, error } = await run(SELECT);
    if (!error) return (data ?? []).map(fromRow);
    if (!missing0495(error.message)) throw new Error(error.message);
    noStatusColumns = true;
  }
  const { data, error } = await run(SELECT_OLD);
  if (error) throw new Error(error.message);
  return (data ?? []).map(fromRow);
}
/** Whether the Status / Inbound-Outbound / Ticket # columns are there (after a read). */
export const ghStatusColumnsReady = () => !noStatusColumns;

function fromRow(r: any): CsrGhTrackerEntry {
  return {
    id: r.id,
    profileId: r.profile_id,
    entryDate: r.entry_date,
    phoneNumber: r.phone_number,
    note: r.note,
    status: r.status ?? null,
    direction: r.direction === "inbound" || r.direction === "outbound" || r.direction === "gen_update" ? r.direction : null,
    ticketNumber: r.ticket_number ?? null,
    createdAt: r.created_at,
  };
}

/** One CSR's own entries for one date (the agent-facing "simple" view). */
export async function getMyGhTrackerEntries(profileId: string, entryDate: string): Promise<CsrGhTrackerEntry[]> {
  return readRows((cols) =>
    supabase.from("csr_gh_tracker_entries").select(cols).eq("profile_id", profileId).eq("entry_date", entryDate).order("created_at", { ascending: true }),
  );
}

/**
 * Every CSR's entries for a date range — RLS silently narrows this to just
 * the caller's own rows unless they're CSR_MANAGER/Admin/company-superadmin
 * (see migration 0317), so this same call is safe to reuse from both the
 * manager's aggregated view and anywhere else that might need it; a plain
 * agent calling it just gets their own rows back, same as
 * getMyGhTrackerEntries would.
 */
export async function getCompanyGhTrackerEntries(startDate: string, endDate: string): Promise<CsrGhTrackerEntry[]> {
  return readRows((cols) =>
    supabase.from("csr_gh_tracker_entries").select(cols).gte("entry_date", startDate).lte("entry_date", endDate).order("created_at", { ascending: true }),
  );
}

/** GH = count of entries per CSR for the range — what CSRTeamDailyReport.tsx's GH column reads. */
/**
 * Comparable form of a logged phone number: digits only, with a leading US
 * country code "1" dropped from 11-digit numbers — so "(901) 555-0101",
 * "901.555.0101" and "+1 901 555 0101" all match as the same number.
 */
export function normalizeGhPhone(phone: string): string {
  const digits = String(phone ?? "").replace(/\D/g, "");
  return digits.length === 11 && digits.startsWith("1") ? digits.slice(1) : digits;
}

/** GH per CSR = every number they logged in the range — duplicates included (they're only flagged on GH Tracker, not dropped). */
export async function getGhCountsByProfileForRange(startDate: string, endDate: string): Promise<Map<string, number>> {
  const rows = await getCompanyGhTrackerEntries(startDate, endDate);
  const counts = new Map<string, number>();
  for (const r of rows) counts.set(r.profileId, (counts.get(r.profileId) ?? 0) + 1);
  return counts;
}

export interface GhEntryExtras {
  status?: string | null;
  direction?: GhDirection | null;
  ticketNumber?: string | null;
}

const extrasRow = (x: GhEntryExtras) => {
  const r: Record<string, unknown> = {};
  if ("status" in x) r.status = x.status || null;
  if ("direction" in x) r.direction = x.direction || null;
  if ("ticketNumber" in x) r.ticket_number = x.ticketNumber?.trim() || null;
  return r;
};
const hasExtras = (x: GhEntryExtras) => !!(x.status || x.direction || x.ticketNumber?.trim());

export async function addGhTrackerEntry(profileId: string, entryDate: string, phoneNumber: string, note: string | null, extras: GhEntryExtras = {}): Promise<CsrGhTrackerEntry> {
  const base = { profile_id: profileId, entry_date: entryDate, phone_number: phoneNumber, note: note || null };
  if (!noStatusColumns) {
    const { data, error } = await supabase.from("csr_gh_tracker_entries").insert({ ...base, ...extrasRow(extras) }).select(SELECT).single();
    if (!error) return fromRow(data);
    if (!missing0495(error.message)) throw new Error(error.message);
    noStatusColumns = true;
  }
  if (hasExtras(extras)) throw new Error(GH_STATUS_MIGRATION_MSG);
  const { data, error } = await supabase.from("csr_gh_tracker_entries").insert(base).select(SELECT_OLD).single();
  if (error) throw new Error(error.message);
  return fromRow(data);
}

export async function updateGhTrackerEntry(id: string, fields: { phoneNumber?: string; note?: string | null } & GhEntryExtras): Promise<void> {
  const patch: Record<string, unknown> = {};
  if ("phoneNumber" in fields) patch.phone_number = fields.phoneNumber;
  if ("note" in fields) patch.note = fields.note;
  const extras = noStatusColumns ? {} : extrasRow(fields);
  const { error } = await supabase.from("csr_gh_tracker_entries").update({ ...patch, ...extras }).eq("id", id);
  if (error && missing0495(error.message)) {
    noStatusColumns = true;
    if (hasExtras(fields)) throw new Error(GH_STATUS_MIGRATION_MSG);
    const r = await supabase.from("csr_gh_tracker_entries").update(patch).eq("id", id);
    if (r.error) throw new Error(r.error.message);
    return;
  }
  if (error) throw new Error(error.message);
}

export async function deleteGhTrackerEntry(id: string): Promise<void> {
  const { error } = await supabase.from("csr_gh_tracker_entries").delete().eq("id", id);
  if (error) throw new Error(error.message);
}
