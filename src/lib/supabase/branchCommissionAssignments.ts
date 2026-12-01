/**
 * Branch Commission only (migration 0476): which manager a branch counts
 * toward, and which branch a technician's numbers count under — picked on
 * the Accounting Dashboard's Branch Commission tab. Nothing else reads
 * these; profiles' Assigned Branch and the Approval Chain stay as they are.
 */
import { supabase } from "./client";
import { branchMatchKey } from "@/lib/branchName";

export interface BranchManagerPick { branchKey: string; branch: string; profileId: string }
export interface TechBranchPick { profileId: string; branchKey: string; branch: string }

/** True when migration 0476 hasn't been run yet. */
export function isAssignmentsMissingError(message: string): boolean {
  return /branch_commission_(branch_managers|tech_branches)|does not exist|schema cache/i.test(message);
}

export async function getBranchManagerPicks(): Promise<BranchManagerPick[]> {
  const { data, error } = await supabase.from("branch_commission_branch_managers").select("branch_key, branch, profile_id");
  if (error) throw new Error(error.message);
  return (data ?? []).map((r: any) => ({ branchKey: r.branch_key, branch: r.branch, profileId: r.profile_id }));
}

export async function getTechBranchPicks(): Promise<TechBranchPick[]> {
  const { data, error } = await supabase.from("branch_commission_tech_branches").select("profile_id, branch_key, branch");
  if (error) throw new Error(error.message);
  return (data ?? []).map((r: any) => ({ profileId: r.profile_id, branchKey: r.branch_key, branch: r.branch }));
}

/** Pick the manager a branch counts toward; null puts it back to Assigned Branch + Approval Chain. */
export async function setBranchManagerPick(branch: string, profileId: string | null): Promise<void> {
  const branchKey = branchMatchKey(branch);
  if (profileId === null) {
    const { error } = await supabase.from("branch_commission_branch_managers").delete().eq("branch_key", branchKey);
    if (error) throw new Error(error.message);
    return;
  }
  const { error } = await supabase
    .from("branch_commission_branch_managers")
    .upsert({ branch_key: branchKey, branch, profile_id: profileId }, { onConflict: "company_id,branch_key" });
  if (error) throw new Error(error.message);
}

/** Move a technician's numbers to another branch; null puts them back under their Assigned Branch. */
export async function setTechBranchPick(profileId: string, branch: string | null): Promise<void> {
  if (branch === null) {
    const { error } = await supabase.from("branch_commission_tech_branches").delete().eq("profile_id", profileId);
    if (error) throw new Error(error.message);
    return;
  }
  const { error } = await supabase
    .from("branch_commission_tech_branches")
    .upsert({ profile_id: profileId, branch_key: branchMatchKey(branch), branch }, { onConflict: "company_id,profile_id" });
  if (error) throw new Error(error.message);
}

/**
 * Per-week branch picks (migration 0487): a week uses the newest row on or
 * before it. branchKey null = Assigned Branch, "" = not on the list that week.
 */
export interface TechBranchWeek { profileId: string; weekStart: string; branchKey: string | null; branch: string | null }

export function isTechBranchWeeksMissing(message: string): boolean {
  return /branch_commission_tech_branch_weeks/i.test(message) && /does not exist|schema cache|could not find/i.test(message);
}

export async function getTechBranchWeeks(): Promise<TechBranchWeek[]> {
  const { data, error } = await supabase
    .from("branch_commission_tech_branch_weeks")
    .select("profile_id, week_start, branch_key, branch")
    .order("week_start");
  if (error) throw new Error(error.message);
  return (data ?? []).map((r: any) => ({ profileId: r.profile_id, weekStart: r.week_start, branchKey: r.branch_key, branch: r.branch }));
}

/** Set one person's branch from this week on. branch null = Assigned Branch, "" = off the list. */
export async function setTechBranchWeek(profileId: string, weekStart: string, branch: string | null, byName: string): Promise<TechBranchWeek> {
  const branchKey = branch === null ? null : branch === "" ? "" : branchMatchKey(branch);
  const { error } = await supabase
    .from("branch_commission_tech_branch_weeks")
    .upsert(
      { profile_id: profileId, week_start: weekStart, branch_key: branchKey, branch: branch || null, set_by_name: byName },
      { onConflict: "company_id,profile_id,week_start" },
    );
  if (error) throw new Error(error.message);
  return { profileId, weekStart, branchKey, branch: branch || null };
}

/**
 * Per-week BM picks for a branch (migration 0489): a week uses the newest row
 * on or before it. profileId null = back to Assigned Branch + Approval Chain.
 */
export interface BranchManagerWeek { branchKey: string; branch: string | null; weekStart: string; profileId: string | null }

/** Rows dated this early stand for "every week before" (no real period starts before it). */
export const BM_WEEKS_EARLIEST = "2000-01-02";

export function isBranchManagerWeeksMissing(message: string): boolean {
  return /branch_commission_branch_manager_weeks/i.test(message) && /does not exist|schema cache|could not find/i.test(message);
}

export async function getBranchManagerWeeks(): Promise<BranchManagerWeek[]> {
  const { data, error } = await supabase
    .from("branch_commission_branch_manager_weeks")
    .select("branch_key, branch, week_start, profile_id")
    .order("week_start");
  if (error) throw new Error(error.message);
  return (data ?? []).map((r: any) => ({ branchKey: r.branch_key, branch: r.branch, weekStart: r.week_start, profileId: r.profile_id }));
}

/** Set a branch's BM from weekStart on. profileId null = back to Assigned Branch + Approval Chain. */
export async function setBranchManagerWeek(branch: string, weekStart: string, profileId: string | null, byName: string): Promise<BranchManagerWeek> {
  const branchKey = branchMatchKey(branch);
  const { error } = await supabase
    .from("branch_commission_branch_manager_weeks")
    .upsert(
      { branch_key: branchKey, branch, week_start: weekStart, profile_id: profileId, set_by_name: byName },
      { onConflict: "company_id,branch_key,week_start" },
    );
  if (error) throw new Error(error.message);
  return { branchKey, branch, weekStart, profileId };
}

export async function deleteBranchManagerWeek(branchKey: string, weekStart: string): Promise<void> {
  const { error } = await supabase.from("branch_commission_branch_manager_weeks").delete().eq("branch_key", branchKey).eq("week_start", weekStart);
  if (error) throw new Error(error.message);
}
