/**
 * Branch Commission, per technician (migration 0417). Finance types each
 * technician's Completion % / LTP % / completed tickets for a pay period and
 * can mark them as a trainee for it. A branch's numbers come from its
 * technicians (rollUpBranch: no trainees, no Condition 4) and feed the same Condition policy (branchManagerCommission.ts
 * resolveCommissionTier) for whoever manages it.
 */
import { supabase } from "./client";
import { resolveCommissionTier, type CommissionRules, type CommissionTierResult } from "./branchManagerCommission";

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

/** Completion % / LTP % are kept, compared and shown to 2 decimals. */
export const roundPct = (n: number) => Math.round(n * 100) / 100;
export const pctText = (n: number) => `${n.toFixed(2)}%`;

/**
 * The Condition one technician's own numbers fall into. Condition 4 leaves
 * them out of the branch (rollUpBranch); otherwise it's shown for
 * reference — the commission is paid on the branch's Condition. Null for a trainee, or
 * until a Completion % is typed in (blank would otherwise read as 0% = Condition 4).
 */
export function techCondition(t: { completionPct: number; ltpPct: number; isTrainee: boolean }): CommissionTierResult | null {
  return t.isTrainee || t.completionPct <= 0 ? null : resolveCommissionTier(t.completionPct, t.ltpPct);
}

/**
 * Since then a Condition 4 technician is left out of their branch, each
 * technician counts the same in its % and those are kept to 2 decimals. The amount isn't stored when a branch is marked Paid,
 * so branches paid before it are still worked out the old way — what was
 * paid doesn't change on screen.
 */
export const CONDITION4_LEFT_OUT_SINCE = "2026-12-21T20:30:00Z";
/** Since then Condition 3 is "both targets missed" (Dec 22 policy): exactly 50% LTP or 35% Completion count too. */
export const CONDITION3_BOTH_MISSED_SINCE = "2026-12-22T14:00:00Z";
export const rulesPaidWith = (paidAt: string | null | undefined): CommissionRules => {
  const at = paidAt ? Date.parse(paidAt) : NaN;
  if (Number.isNaN(at)) return 2;
  return at < Date.parse(CONDITION4_LEFT_OUT_SINCE) ? 0 : at < Date.parse(CONDITION3_BOTH_MISSED_SINCE) ? 1 : 2;
};

export type TechNumbers = { completionPct: number; ltpPct: number; completedTickets: number; isTrainee: boolean };

/**
 * One technician's tickets at the rate of their own Condition. For reference —
 * a branch is paid at its own Condition, so these don't add up to its commission.
 * Null without a Condition or tickets.
 */
export function techTotal(t: TechNumbers): number | null {
  const own = techCondition(t);
  return own && t.completedTickets > 0 ? own.ratePerTicket * t.completedTickets : null;
}

export interface BranchRollUp {
  completionPct: number;
  ltpPct: number;
  completedTickets: number;
  /** Technicians counted (no trainees, no Condition 4). */
  counted: number;
  trainees: number;
  /** Condition 4 technicians left out, and the tickets typed in for them. */
  condition4: number;
  condition4Tickets: number;
  /** Everyone with numbers is Condition 4: the % are theirs, the branch earns nothing. */
  allCondition4: boolean;
}

/**
 * Tickets summed; % averaged with every tech counting the same (`oldWay`: by
 * their tickets). Techs without tickets don't count in the % unless nobody has any.
 */
function averagePool<T extends TechNumbers>(techs: T[]): T[] {
  // Nobody has tickets (e.g. the branch's tickets are kept per branch): only
  // techs with a % typed in, so a listed-but-blank tech doesn't drag it down.
  return techs.some((t) => t.completedTickets > 0)
    ? techs.filter((t) => t.completedTickets > 0)
    : techs.filter((t) => t.completionPct > 0 || t.ltpPct > 0);
}

function averages(techs: TechNumbers[], oldWay: boolean) {
  const round = oldWay ? (n: number) => Math.round(n * 10) / 10 : roundPct;
  const completedTickets = techs.reduce((sum, t) => sum + t.completedTickets, 0);
  const pool = averagePool(techs);
  const weight = (t: TechNumbers) => (oldWay && completedTickets > 0 ? t.completedTickets : 1);
  const totalWeight = pool.reduce((sum, t) => sum + weight(t), 0);
  const avg = (pick: (t: TechNumbers) => number) =>
    totalWeight === 0 ? 0 : round(pool.reduce((sum, t) => sum + pick(t) * weight(t), 0) / totalWeight);
  return { completionPct: avg((t) => t.completionPct), ltpPct: avg((t) => t.ltpPct), completedTickets };
}

/**
 * Who counts in a branch: trainees out, Condition 4 out (not for a branch paid
 * the old way); `source` gives the % and tickets, `pool` is who the % are averaged over.
 */
export function splitBranch<T extends TechNumbers>(techs: T[], oldWay = false) {
  const regular = techs.filter((t) => !t.isTrainee);
  const isOut = (t: T) => !oldWay && techCondition(t)?.tier === 4;
  const left = regular.filter(isOut);
  const counted = regular.filter((t) => !isOut(t));
  const allCondition4 = left.length > 0 && !counted.some((t) => t.completionPct > 0 || t.ltpPct > 0 || t.completedTickets > 0);
  const source = allCondition4 ? left : counted;
  return { regular, left, counted, allCondition4, source, pool: averagePool(source) };
}

/**
 * A branch's numbers from its technicians: trainees and Condition 4
 * technicians are left out completely (% and tickets). Each one left counts
 * the same in the %, so one with many tickets can't carry the branch to a
 * better Condition on their own (Atlanta 12/6: 48.33%, not 51.69%).
 */
export function rollUpBranch(techs: TechNumbers[], oldWay = false): BranchRollUp {
  const { regular, left, counted, allCondition4, source } = splitBranch(techs, oldWay);
  return {
    ...averages(source, oldWay),
    ...(allCondition4 ? { completedTickets: 0 } : {}),
    counted: counted.length,
    trainees: techs.length - regular.length,
    condition4: left.length,
    condition4Tickets: left.reduce((sum, t) => sum + t.completedTickets, 0),
    allCondition4,
  };
}

/** One branch, one week: its numbers, Condition and commission. A branch ticket total typed in replaces the technicians' tickets. */
export function branchCommission(techs: TechNumbers[], ticketsOverride: number | null = null, paidAt: string | null = null) {
  const rules = rulesPaidWith(paidAt);
  const rolled = rollUpBranch(techs, rules === 0);
  const roll = ticketsOverride === null ? rolled : { ...rolled, completedTickets: ticketsOverride };
  const tier = roll.allCondition4 ? resolveCommissionTier(0, 0) : resolveCommissionTier(roll.completionPct, roll.ltpPct, rules);
  return { ...roll, ...tier, ticketsFromBranch: ticketsOverride !== null, earned: roll.counted === 0 ? 0 : tier.ratePerTicket * roll.completedTickets };
}
