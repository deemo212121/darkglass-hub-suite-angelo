import { supabase } from "./client";
import { LOCATIONS_DATA } from "@/lib/zipCoverage";
import { TECHNICIAN_PAY_ROLES, isEligibleForTechnicianFormChecklist, normalizeRole } from "@/lib/roleLabels";
import { addDaysISO } from "@/lib/localDate";
import type { BranchExpense } from "@/lib/branchExpenses";
import { finalPay, mileageInBills, type PayrollGroup, type PayrollPay, type PayrollRunLine } from "@/lib/branchPayroll";
import { getPayrollReviewBreakdownsInRange, reviewBreakdownTotal } from "./payrollReviewBreakdowns";
import type { ProfileRow } from "./users";

/** Overall Expenses: payroll runs and technicians' reviewed reports → each person's Grand Total per pay period (lib/branchPayroll.ts). Reads only. */

const PH_BRANCHES = new Set(LOCATIONS_DATA.filter((l) => l.isPhilippines).map((l) => l.location));
const MX_BRANCHES = new Set(LOCATIONS_DATA.filter((l) => l.isMexico).map((l) => l.location));

/** Same groups as New Hires: PH / Mexico by branch, then technicians, else US office. */
export function payrollGroupOf(p: Pick<ProfileRow, "assigned_branch" | "role" | "extra_roles">): PayrollGroup {
  const branch = p.assigned_branch ?? "";
  if (PH_BRANCHES.has(branch)) return "PH";
  if (MX_BRANCHES.has(branch)) return "MX";
  if (isEligibleForTechnicianFormChecklist(p.role ?? "", p.extra_roles ?? null)) return "TECH";
  return "US";
}

/**
 * Everyone's pay for the periods that end between `from` and `to`: the saved runs, and technicians' reviewed reports
 * (finalPay). `bills` = what's in Overall Expenses, so mileage its Mileage lines already have isn't counted again here.
 * Any failed load throws: a missing half must never look like "nobody was paid" and take bills out.
 */
export async function getPayrollPays(from: string, to: string, people: ProfileRow[], bills: Pick<BranchExpense, "category" | "lineItems">[]): Promise<PayrollPay[]> {
  const [{ data: runs, error: runErr }, reports] = await Promise.all([
    // Also the periods next to these dates: a run with custom dates (Oct 26 – 30) is checked against the real period
    // around it (Oct 25 – Nov 7), which can end in the next month. Only periods ending in from–to are returned.
    supabase.from("payroll_runs").select("id, period_start, period_end").gte("period_end", addDaysISO(from, -60)).lte("period_start", to),
    // This one filters on the start date, so begin early enough to catch periods that only end in range.
    getPayrollReviewBreakdownsInRange(addDaysISO(from, -60), to),
  ]);
  if (runErr) throw new Error(runErr.message);
  const runById = new Map(((runs ?? []) as { id: string; period_start: string; period_end: string }[]).map((r) => [r.id, r]));
  const byProfile = new Map(people.map((p) => [p.id, p]));
  const lines: PayrollRunLine[] = [];
  for (let at = 0; runById.size; at += 1000) {
    const { data, error } = await supabase
      .from("payroll_line_items")
      .select("id, payroll_run_id, profile_id, gross_pay, extra_pay")
      .in("payroll_run_id", [...runById.keys()])
      .order("id")
      .range(at, at + 999);
    if (error) throw new Error(error.message);
    for (const li of (data ?? []) as { id: string; payroll_run_id: string; profile_id: string | null; gross_pay: number | null; extra_pay: number | null }[]) {
      const run = runById.get(li.payroll_run_id);
      if (!run || !li.profile_id) continue;
      lines.push({ id: li.id, profileId: li.profile_id, periodStart: run.period_start, periodEnd: run.period_end, gross: Number(li.gross_pay) || 0, extra: Number(li.extra_pay) || 0 });
    }
    if (!data || data.length < 1000) break;
  }
  const nameOf = (p: ProfileRow) => p.display_name || p.email || "Unknown";
  const mileage = mileageInBills(bills);
  const pays = finalPay(
    lines,
    reports.map((r) => ({ id: r.id, profileId: r.profileId, periodStart: r.periodStart, periodEnd: r.periodEnd, total: reviewBreakdownTotal(r), reimbursement: r.mileageOtherReimb })),
    (id) => TECHNICIAN_PAY_ROLES.has(normalizeRole(byProfile.get(id)?.role)),
    (id, start, end) => { const p = byProfile.get(id); return p ? mileage(nameOf(p), start, end) : 0; },
  );
  return pays.filter((x) => x.periodEnd >= from && x.periodEnd <= to).flatMap((x): PayrollPay[] => {
    const person = byProfile.get(x.profileId);
    return person ? [{ ...x, name: nameOf(person), branch: person.assigned_branch || "", group: payrollGroupOf(person) }] : [];
  });
}
