/**
 * Paid Day credits (migration 0523): Accounting marks one employee's day
 * (with no time on it) as a paid day, with a reason. It counts toward the
 * "X of 10 paid days" behind a technician's guaranteed minimum and a
 * fixed-salary cutoff — no hours, no overtime, no clock times. Removing one
 * keeps the row (removed_at) so the history stays.
 */
import { supabase } from "./client";

export interface PaidDayCredit {
  id: string;
  profileId: string;
  /** YYYY-MM-DD */
  date: string;
  reason: string;
  addedByName: string | null;
  addedAt: string;
  /** Set once removed; removed credits don't count. */
  removedAt: string | null;
  removedByName: string | null;
}

type Row = {
  id: string;
  profile_id: string;
  work_date: string;
  reason: string;
  added_by_name: string | null;
  added_at: string;
  removed_at: string | null;
  removed_by_name: string | null;
};

const fromRow = (r: Row): PaidDayCredit => ({
  id: r.id,
  profileId: r.profile_id,
  date: r.work_date,
  reason: r.reason,
  addedByName: r.added_by_name,
  addedAt: r.added_at,
  removedAt: r.removed_at,
  removedByName: r.removed_by_name,
});

/** Table not there yet (0523 not run) — callers treat it as "no credits". */
const isMissingTable = (message: string) => /payroll_paid_day_credits|relation .* does not exist|schema cache/i.test(message);
const NEEDS_MIGRATION = "Paid day credits need migration 0523 — run it in the Supabase SQL Editor first.";

/**
 * Credits dated from..to (inclusive), oldest first. Live ones only unless
 * `includeRemoved` (for the history list).
 */
export async function getPaidDayCredits(
  from: string,
  to: string,
  opts: { profileId?: string; includeRemoved?: boolean } = {},
): Promise<PaidDayCredit[]> {
  if (!from || !to || from > to) return [];
  let q = supabase
    .from("payroll_paid_day_credits")
    .select("id, profile_id, work_date, reason, added_by_name, added_at, removed_at, removed_by_name")
    .gte("work_date", from)
    .lte("work_date", to)
    .order("work_date", { ascending: true })
    .order("added_at", { ascending: true });
  if (opts.profileId) q = q.eq("profile_id", opts.profileId);
  if (!opts.includeRemoved) q = q.is("removed_at", null);
  const { data, error } = await q;
  if (error) {
    if (isMissingTable(error.message)) return [];
    throw new Error(error.message);
  }
  return ((data ?? []) as Row[]).map(fromRow);
}

export async function addPaidDayCredit(profileId: string, date: string, reason: string): Promise<void> {
  const text = reason.trim();
  if (!text) throw new Error("Add a reason for the paid day.");
  const { error } = await supabase.from("payroll_paid_day_credits").insert({ profile_id: profileId, work_date: date, reason: text });
  if (!error) return;
  if (isMissingTable(error.message)) throw new Error(NEEDS_MIGRATION);
  if (/uq_payroll_paid_day_credits_live|duplicate key/i.test(error.message)) throw new Error("This day is already marked as a paid day.");
  throw new Error(error.message);
}

export async function removePaidDayCredit(id: string): Promise<void> {
  // The database stamps the real time and who removed it.
  const { error } = await supabase.from("payroll_paid_day_credits").update({ removed_at: new Date().toISOString() }).eq("id", id);
  if (!error) return;
  if (isMissingTable(error.message)) throw new Error(NEEDS_MIGRATION);
  throw new Error(error.message);
}

/** profile id → the dates of their live credits. */
export function creditDatesByProfile(credits: PaidDayCredit[]): Map<string, Set<string>> {
  const out = new Map<string, Set<string>>();
  for (const c of credits) {
    if (c.removedAt) continue;
    const set = out.get(c.profileId) ?? new Set<string>();
    set.add(c.date);
    out.set(c.profileId, set);
  }
  return out;
}
