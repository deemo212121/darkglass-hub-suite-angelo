/**
 * Overall Expenses → the three payroll lines filled from the generated
 * payroll runs (Accounting Dashboard → Generate payroll): each person's
 * Grand Total for a pay period (gross pay + Extra — not net, so
 * reimbursements and deductions aren't counted here), under their branch:
 *
 *   Technicians → Tech Payroll · US office staff → US Office Payroll ·
 *   Philippines staff → PH Office Payroll (Mexico has no line).
 *
 * A pay period counts in the month it ENDS in (it's paid after it ends), so a
 * period that crosses months (Oct 26 – Nov 8) lands once, in November —
 * never in both. One row per pay period. Every person's pay is saved with
 * the bill (its line items), so the same payslip is never counted twice.
 * Pure — the form loads the runs and hands them in.
 */

import type { BranchExpenseCategory, BranchExpenseLine } from "./branchExpenses";

export type PayrollGroup = "TECH" | "US" | "PH" | "MX";
export type PayrollCategory = Extract<BranchExpenseCategory, "tech_payroll" | "us_office_payroll" | "ph_office_payroll">;
export const PAYROLL_FILL_CATEGORIES: PayrollCategory[] = ["tech_payroll", "us_office_payroll", "ph_office_payroll"];

export const payrollCategoryOf = (g: PayrollGroup): PayrollCategory | null =>
  g === "TECH" ? "tech_payroll" : g === "US" ? "us_office_payroll" : g === "PH" ? "ph_office_payroll" : null;

export interface PayrollPay {
  /** payroll_line_items.id */
  id: string;
  periodStart: string;
  periodEnd: string;
  profileId: string;
  name: string;
  branch: string;
  group: PayrollGroup;
  /** Grand Total: gross pay + Extra (USD). */
  amount: number;
}

export interface PayrollPeriodFill {
  start: string;
  end: string;
  total: number;
  pays: PayrollPay[];
}

const cents = (n: number) => Math.round(n * 100) / 100;
export const payrollSourceId = (p: Pick<PayrollPay, "id">) => `payroll:${p.id}`;

/** Each payroll line's pay periods for one branch and month — periods ending in that month, oldest first. */
export function buildPayrollFill(
  pays: PayrollPay[],
  branch: string,
  month: string,
  usedIds: Set<string>,
): Record<PayrollCategory, PayrollPeriodFill[]> {
  const out: Record<PayrollCategory, PayrollPeriodFill[]> = { tech_payroll: [], us_office_payroll: [], ph_office_payroll: [] };
  const want = branch.trim().toLowerCase();
  for (const p of pays) {
    const cat = payrollCategoryOf(p.group);
    if (!cat || !(p.amount > 0) || p.periodEnd.slice(0, 7) !== month) continue;
    if (p.branch.trim().toLowerCase() !== want || usedIds.has(payrollSourceId(p))) continue;
    let period = out[cat].find((x) => x.start === p.periodStart && x.end === p.periodEnd);
    if (!period) { period = { start: p.periodStart, end: p.periodEnd, total: 0, pays: [] }; out[cat].push(period); }
    period.pays.push(p);
    period.total = cents(period.total + p.amount);
  }
  for (const c of PAYROLL_FILL_CATEGORIES) {
    out[c].sort((a, b) => a.start.localeCompare(b.start));
    for (const x of out[c]) x.pays.sort((a, b) => a.name.localeCompare(b.name));
  }
  return out;
}

/** One person's pay as a line of the bill — shown when the line is opened. */
export function payrollBillLine(p: PayrollPay): BranchExpenseLine {
  return {
    date: p.periodEnd,
    time: "",
    driver: p.name,
    vehicle: "",
    service: "Gross pay + Extra",
    merchant: `Pay period ${p.periodStart} – ${p.periodEnd}`,
    address: "",
    amount: p.amount,
    sourceId: payrollSourceId(p),
  };
}

export const payrollNote = (x: Pick<PayrollPeriodFill, "pays">) => `From payroll: ${x.pays.length} ${x.pays.length === 1 ? "person" : "people"}`;

/* ---------------------------------------------------------------------------
 * Automatic sync (Overall Expenses, when the page opens): one bill per
 * branch × payroll line × pay period (cut-off), filed in the month the period
 * ends. The sync only ever changes its own bills (vendor AHS_PAYROLL_VENDOR):
 * it adds new ones, refreshes their people / amounts when the payroll run
 * changes, and removes one whose run is gone (only when no file is on it).
 * A period someone already entered by hand (or with Auto-fill) for that
 * branch and line is left alone, so nothing is counted twice.
 * ------------------------------------------------------------------------- */

export const AHS_PAYROLL_VENDOR = "AHS Payroll";

export interface PayrollSyncGroup {
  branch: string;
  category: PayrollCategory;
  start: string;
  end: string;
  total: number;
  pays: PayrollPay[];
}

export interface PayrollSyncPlan {
  create: PayrollSyncGroup[];
  update: (PayrollSyncGroup & { billId: string })[];
  remove: string[];
  /** Periods already entered by hand for that branch and line — not synced. */
  manual: PayrollSyncGroup[];
  /** Pays with no branch on the person — can't be placed. */
  noBranch: PayrollPay[];
}

interface SyncBill {
  id: string;
  branch: string;
  category: string;
  vendor: string;
  amount: number;
  expenseDate: string;
  periodStart: string | null;
  periodEnd: string | null;
  receipts: unknown[];
  lineItems: BranchExpenseLine[];
}

const lineSig = (lines: Pick<BranchExpenseLine, "sourceId" | "driver" | "amount">[]) =>
  lines.map((l) => `${l.driver}|${Number(l.amount).toFixed(2)}`).sort().join(";");

export function planPayrollSync(pays: PayrollPay[], existing: SyncBill[]): PayrollSyncPlan {
  const lc = (s: string) => s.trim().toLowerCase();
  const groups = new Map<string, PayrollSyncGroup>();
  const noBranch: PayrollPay[] = [];
  for (const p of pays) {
    const cat = payrollCategoryOf(p.group);
    if (!cat || !(p.amount > 0)) continue;
    if (!p.branch.trim()) { noBranch.push(p); continue; }
    const k = `${lc(p.branch)}|${cat}|${p.periodStart}|${p.periodEnd}`;
    let g = groups.get(k);
    if (!g) { g = { branch: p.branch.trim(), category: cat, start: p.periodStart, end: p.periodEnd, total: 0, pays: [] }; groups.set(k, g); }
    g.pays.push(p);
    g.total = cents(g.total + p.amount);
  }
  const payroll = existing.filter((e) => (PAYROLL_FILL_CATEGORIES as string[]).includes(e.category));
  const own = payroll.filter((e) => e.vendor === AHS_PAYROLL_VENDOR);
  const others = payroll.filter((e) => e.vendor !== AHS_PAYROLL_VENDOR);
  const plan: PayrollSyncPlan = { create: [], update: [], remove: [], manual: [], noBranch };
  const kept = new Set<string>();
  for (const g of groups.values()) {
    g.pays.sort((a, b) => a.name.localeCompare(b.name));
    const sameLine = (e: SyncBill) => lc(e.branch) === lc(g.branch) && e.category === g.category;
    // Entered by hand / Auto-fill: same cut-off, or a bill for the whole month with no period on it.
    const ids = new Set(g.pays.map(payrollSourceId));
    const handled = others.some((e) => sameLine(e) && (
      (e.periodStart === g.start && e.periodEnd === g.end) ||
      (!e.periodStart && !e.periodEnd && e.expenseDate.slice(0, 7) === g.end.slice(0, 7)) ||
      e.lineItems.some((l) => l.sourceId && ids.has(l.sourceId))
    ));
    if (handled) { plan.manual.push(g); continue; }
    const mine = own.find((e) => sameLine(e) && e.periodStart === g.start && e.periodEnd === g.end && !kept.has(e.id));
    if (!mine) { plan.create.push(g); continue; }
    kept.add(mine.id);
    const lines = g.pays.map(payrollBillLine);
    if (Math.abs(mine.amount - g.total) >= 0.005 || lineSig(mine.lineItems) !== lineSig(lines)) plan.update.push({ ...g, billId: mine.id });
  }
  for (const e of own) if (!kept.has(e.id) && !e.receipts.length) plan.remove.push(e.id);
  return plan;
}

export const payrollSyncNote = (g: Pick<PayrollSyncGroup, "pays" | "start" | "end">) =>
  `From payroll (synced) · pay period ${g.start} – ${g.end} · ${g.pays.length} ${g.pays.length === 1 ? "person" : "people"}`;
