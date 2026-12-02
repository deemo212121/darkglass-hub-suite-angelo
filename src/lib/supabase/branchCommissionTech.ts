/**
 * Branch Commission, per technician (migration 0417). Finance types each
 * technician's Completion % / LTP % / completed tickets for a pay period and
 * can mark them as a trainee for it. A branch's numbers come from its
 * non-trainee technicians (rollUpBranch) and feed the same Condition policy
 * (branchManagerCommission.ts resolveCommissionTier) for whoever manages it.
 */
import { supabase } from "./client";

export interface TechCommissionRow {
  id: string;
  profileId: string;
  periodStart: string;
  periodEnd: string;
  completionPct: number;
  ltpPct: number;
  completedTickets: number;
  isTrainee: boolean;
  updatedAt: string;
  /** "" = the person's own branch that week; otherwise a second branch that week (migration 0490). */
  branchKey: string;
}

const COLUMNS_0417 = "id, profile_id, period_start, period_end, completion_pct, ltp_pct, completed_tickets, is_trainee, updated_at";
const COLUMNS = `${COLUMNS_0417}, branch_key`;

/** False once a read shows migration 0490 isn't in yet — then only own-branch rows are read / written. */
let hasBranchColumn = true;
const isBranchColumnMissing = (message: string) => /branch_key/i.test(message) && /does not exist|schema cache|could not find/i.test(message);
export function tallyHasBranchColumn(): boolean {
  return hasBranchColumn;
}

/** The row key used everywhere: person + branch slot. */
export const tallyKey = (profileId: string, branchKey = "") => `${profileId}|${branchKey}`;

async function selectTally(build: (columns: string) => PromiseLike<{ data: any[] | null; error: any }>): Promise<any[]> {
  let { data, error } = await build(hasBranchColumn ? COLUMNS : COLUMNS_0417);
  if (error && hasBranchColumn && isBranchColumnMissing(error.message)) {
    hasBranchColumn = false;
    ({ data, error } = await build(COLUMNS_0417));
  }
  if (error) throw new Error(error.message);
  return data ?? [];
}

function mapRow(row: any): TechCommissionRow {
  return {
    id: row.id,
    profileId: row.profile_id,
    periodStart: row.period_start,
    periodEnd: row.period_end,
    completionPct: Number(row.completion_pct) || 0,
    ltpPct: Number(row.ltp_pct) || 0,
    completedTickets: Number(row.completed_tickets) || 0,
    isTrainee: !!row.is_trainee,
    updatedAt: row.updated_at,
    branchKey: row.branch_key ?? "",
  };
}

/** True when migration 0417 hasn't been run — the tab says so. */
export function isTechTallyMissingError(message: string): boolean {
  return /branch_commission_tech_tally|does not exist|schema cache/i.test(message);
}

/** Every technician row for one period. Throws so the tab can show a missing-migration note. */
export async function getTechCommissionTally(periodStart: string, periodEnd: string): Promise<TechCommissionRow[]> {
  const data = await selectTally((columns) =>
    supabase.from("branch_commission_tech_tally").select(columns).eq("period_start", periodStart).eq("period_end", periodEnd)
  );
  return data.map(mapRow);
}

/** Every technician row whose period falls inside [rangeStart, rangeEnd] — the Trend chart. */
export async function getTechCommissionTallyInRange(rangeStart: string, rangeEnd: string): Promise<TechCommissionRow[]> {
  try {
    const data = await selectTally((columns) =>
      supabase.from("branch_commission_tech_tally").select(columns).gte("period_start", rangeStart).lte("period_end", rangeEnd).order("period_start", { ascending: true })
    );
    return data.map(mapRow);
  } catch (err) {
    console.error("getTechCommissionTallyInRange error:", err instanceof Error ? err.message : err);
    return [];
  }
}

export type TechCommissionFields = Partial<Pick<TechCommissionRow, "completionPct" | "ltpPct" | "completedTickets" | "isTrainee">>;

/** Create-or-update one technician's row for one period; returns the row id. */
export async function upsertTechCommissionTally(
  profileId: string,
  periodStart: string,
  periodEnd: string,
  fields: TechCommissionFields,
  branchKey = ""
): Promise<string> {
  if (branchKey && !hasBranchColumn) throw new Error("Run migration 0490_branch_commission_tech_tally_branch.sql in Supabase first — a second branch in the same week needs it.");
  const patch: Record<string, unknown> = { profile_id: profileId, period_start: periodStart, period_end: periodEnd };
  if (hasBranchColumn) patch.branch_key = branchKey;
  if ("completionPct" in fields) patch.completion_pct = fields.completionPct;
  if ("ltpPct" in fields) patch.ltp_pct = fields.ltpPct;
  if ("completedTickets" in fields) patch.completed_tickets = fields.completedTickets;
  if ("isTrainee" in fields) patch.is_trainee = fields.isTrainee;
  let { data, error } = await supabase
    .from("branch_commission_tech_tally")
    .upsert(patch, { onConflict: hasBranchColumn ? "company_id,profile_id,period_start,period_end,branch_key" : "company_id,profile_id,period_start,period_end" })
    .select("id")
    .single();
  // 0490 not run yet: the column or the new unique rule is missing — save the own-branch row the old way.
  if (error && hasBranchColumn && !branchKey && (isBranchColumnMissing(error.message) || /no unique or exclusion constraint/i.test(error.message))) {
    hasBranchColumn = false;
    delete patch.branch_key;
    ({ data, error } = await supabase
      .from("branch_commission_tech_tally")
      .upsert(patch, { onConflict: "company_id,profile_id,period_start,period_end" })
      .select("id")
      .single());
  }
  if (error) throw new Error(error.message);
  return data!.id;
}

/** Remove one person's row for a week (own branch "" or a second branch). */
export async function deleteTechCommissionTally(profileId: string, periodStart: string, periodEnd: string, branchKey = ""): Promise<void> {
  let q = supabase.from("branch_commission_tech_tally").delete().eq("profile_id", profileId).eq("period_start", periodStart).eq("period_end", periodEnd);
  if (hasBranchColumn) q = q.eq("branch_key", branchKey);
  else if (branchKey) return;
  const { error } = await q;
  if (error) throw new Error(error.message);
}

export interface BranchRollUp {
  completionPct: number;
  ltpPct: number;
  completedTickets: number;
  /** Non-trainee technicians counted. */
  counted: number;
  trainees: number;
}

/**
 * A branch's numbers from its technicians: trainees left out, tickets summed,
 * Completion % / LTP % averaged weighted by each tech's tickets (a plain
 * average when nobody has tickets yet).
 */
export function rollUpBranch(techs: { completionPct: number; ltpPct: number; completedTickets: number; isTrainee: boolean }[]): BranchRollUp {
  const counted = techs.filter((t) => !t.isTrainee);
  const trainees = techs.length - counted.length;
  const completedTickets = counted.reduce((sum, t) => sum + t.completedTickets, 0);
  if (counted.length === 0) return { completionPct: 0, ltpPct: 0, completedTickets: 0, counted: 0, trainees };
  // Plain average (nobody has tickets — e.g. the branch's tickets are kept per
  // branch): only techs with a % typed in, so a listed-but-blank tech doesn't drag it down.
  const entered = counted.filter((t) => t.completionPct > 0 || t.ltpPct > 0);
  const pool = completedTickets > 0 || entered.length === 0 ? counted : entered;
  const weight = (t: (typeof counted)[number]) => (completedTickets > 0 ? t.completedTickets : 1);
  const totalWeight = pool.reduce((sum, t) => sum + weight(t), 0);
  const avg = (pick: (t: (typeof counted)[number]) => number) =>
    totalWeight === 0 ? 0 : Math.round((pool.reduce((sum, t) => sum + pick(t) * weight(t), 0) / totalWeight) * 10) / 10;
  return { completionPct: avg((t) => t.completionPct), ltpPct: avg((t) => t.ltpPct), completedTickets, counted: counted.length, trainees };
}
