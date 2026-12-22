/**
 * Overall Expenses → the three payroll lines filled from payroll: the generated
 * runs (Accounting Dashboard → Generate payroll) and, for technicians, their
 * reviewed report (Tech Activity Report → Done) — finalPay below. Each person's
 * Grand Total for a pay period (gross pay + Extra, not net), under their branch:
 *
 *   Technicians → Tech Payroll · US office staff → US Office Payroll ·
 *   Philippines staff → PH Office Payroll · Mexico staff → US Office Payroll,
 *   under their Mexico branch.
 *
 * A pay period counts in the month it ENDS in (it's paid after it ends), so a
 * period that crosses months (Oct 26 – Nov 8) lands once, in November —
 * never in both. One row per pay period. Every person's pay is saved with
 * the bill (its line items), so the same payslip is never counted twice.
 * Pure — the form loads the runs and hands them in.
 */

import type { BranchExpenseCategory, BranchExpenseLine } from "./branchExpenses";
import { branchMatchKey } from "./branchName";
import { addDaysISO } from "./localDate";
import { isPayPeriod, payPeriodContaining } from "./payPeriods";

const cents = (n: number) => Math.round(n * 100) / 100;

export type PayrollGroup = "TECH" | "US" | "PH" | "MX";
export type PayrollCategory = Extract<BranchExpenseCategory, "tech_payroll" | "us_office_payroll" | "ph_office_payroll">;
export const PAYROLL_FILL_CATEGORIES: PayrollCategory[] = ["tech_payroll", "us_office_payroll", "ph_office_payroll"];

export const payrollCategoryOf = (g: PayrollGroup): PayrollCategory =>
  g === "TECH" ? "tech_payroll" : g === "PH" ? "ph_office_payroll" : "us_office_payroll";

export interface PayrollPay {
  /** payroll_line_items.id */
  id: string;
  periodStart: string;
  periodEnd: string;
  profileId: string;
  name: string;
  branch: string;
  group: PayrollGroup;
  /** Grand Total: gross pay + Extra (USD), less `mileage`. */
  amount: number;
  /** Mileage reimbursement in a technician's pay that the Mileage lines already have, so it's taken out here. */
  mileage?: number;
}

/** A payslip saved by Generate Payroll. */
export interface PayrollRunLine { id: string; profileId: string; periodStart: string; periodEnd: string; gross: number; extra: number }
/** A technician's pay as Finance reviewed it (Done, or added on Reviewed Periods). */
export interface ReviewedPay {
  id: string;
  profileId: string;
  periodStart: string;
  periodEnd: string;
  total: number;
  /** The mileage and other reimbursements inside `total`. */
  reimbursement: number;
}

/**
 * Splits off the runs generated with custom dates (Oct 26 – 30) whose days are already paid in the real pay periods
 * (Oct 25 – Nov 7), so nobody's week counts twice. Person by person: a custom run only goes when that person has pay in
 * every real period it touches (the saved run, or a technician's reviewed report) and that pay is at least as much.
 * Otherwise it's their only pay for those days, so it stays.
 */
export function splitCustomRuns(
  lines: PayrollRunLine[],
  reviews: ReviewedPay[],
  isTech: (profileId: string) => boolean,
): { lines: PayrollRunLine[]; repeated: PayrollRunLine[] } {
  const real = new Map<string, number>();
  const keyOf = (id: string, start: string) => `${id}|${start}`;
  for (const l of lines) if (isPayPeriod(l.periodStart, l.periodEnd)) real.set(keyOf(l.profileId, l.periodStart), (real.get(keyOf(l.profileId, l.periodStart)) ?? 0) + l.gross + l.extra);
  // For someone in the office the report is only their technician work, so it doesn't stand for their whole pay.
  for (const r of reviews) if (r.total > 0 && isTech(r.profileId) && isPayPeriod(r.periodStart, r.periodEnd)) real.set(keyOf(r.profileId, r.periodStart), Math.max(real.get(keyOf(r.profileId, r.periodStart)) ?? 0, r.total));
  const isRepeat = (l: PayrollRunLine) => {
    if (isPayPeriod(l.periodStart, l.periodEnd) || l.periodEnd < l.periodStart) return false;
    let total = 0;
    for (let p = payPeriodContaining(l.periodStart); p.start <= l.periodEnd; p = payPeriodContaining(addDaysISO(p.end, 1))) {
      const pay = real.get(keyOf(l.profileId, p.start)) ?? 0;
      if (!(pay > 0)) return false;
      total += pay;
    }
    return cents(total) >= cents(l.gross + l.extra);
  };
  return { lines: lines.filter((l) => !isRepeat(l)), repeated: lines.filter(isRepeat) };
}

/**
 * Everyone's pay per pay period, the same way Payroll History shows it: a technician's reviewed report is the final
 * pay. The run can be missing them (it only saves who was ticked) or have an amount from before the report was done.
 *
 * `isTech`: their whole pay is the report. Someone in the office who also did technician work has two payslips, and the
 * report is only one of them, so their run stays as saved.
 * `mileageIn`: how much of that person's mileage for those days is already in the Mileage lines.
 * Custom-date runs that repeat a real pay period are left out first (splitCustomRuns).
 */
export function finalPay(
  allLines: PayrollRunLine[],
  reviews: ReviewedPay[],
  isTech: (profileId: string) => boolean,
  mileageIn: (profileId: string, start: string, end: string) => number,
): { id: string; profileId: string; periodStart: string; periodEnd: string; amount: number; mileage: number }[] {
  const { lines } = splitCustomRuns(allLines, reviews, isTech);
  const keyOf = (x: { profileId: string; periodStart: string; periodEnd: string }) => `${x.profileId}|${x.periodStart}|${x.periodEnd}`;
  const saved = new Map<string, PayrollRunLine[]>();
  const byPerson = new Map<string, PayrollRunLine[]>();
  const runs = new Set<string>();
  for (const l of lines) {
    saved.set(keyOf(l), [...(saved.get(keyOf(l)) ?? []), l]);
    byPerson.set(l.profileId, [...(byPerson.get(l.profileId) ?? []), l]);
    runs.add(`${l.periodStart}|${l.periodEnd}`);
  }
  const out: ReturnType<typeof finalPay> = [];
  const reviewed = new Set<string>();
  for (const r of reviews) {
    const own = saved.get(keyOf(r)) ?? [];
    // $0 = no pay worked out yet. Below $0 (deductions over the pay) is still their pay, taken off like Payroll History does.
    if (Math.abs(r.total) < 0.005 || (own.length && !isTech(r.profileId))) continue;
    if (!own.length) {
      // A report saved for odd dates isn't a payslip, and days already paid in another run aren't paid again.
      if (!isPayPeriod(r.periodStart, r.periodEnd) && !runs.has(`${r.periodStart}|${r.periodEnd}`)) continue;
      if ((byPerson.get(r.profileId) ?? []).some((l) => l.periodStart <= r.periodEnd && l.periodEnd >= r.periodStart)) continue;
    }
    reviewed.add(keyOf(r));
    const mileage = cents(Math.max(0, Math.min(r.reimbursement, r.total, mileageIn(r.profileId, r.periodStart, r.periodEnd))));
    out.push({
      id: own[0]?.id ?? `review:${r.id}`, profileId: r.profileId, periodStart: r.periodStart, periodEnd: r.periodEnd,
      amount: cents(r.total + own.reduce((s, l) => s + l.extra, 0) - mileage), mileage,
    });
  }
  for (const l of lines)
    if (!reviewed.has(keyOf(l))) out.push({ id: l.id, profileId: l.profileId, periodStart: l.periodStart, periodEnd: l.periodEnd, amount: cents(l.gross + l.extra), mileage: 0 });
  return out;
}

/** The mileage already in Overall Expenses' Mileage lines, by the person's name and the trip's date. */
export function mileageInBills(bills: { category: string; lineItems: Pick<BranchExpenseLine, "driver" | "date" | "amount">[] }[]): (name: string, start: string, end: string) => number {
  const byName = new Map<string, { date: string; amount: number }[]>();
  for (const b of bills) {
    if (b.category !== "cariq_mileage" && b.category !== "non_cariq_mileage") continue;
    for (const l of b.lineItems) {
      const k = l.driver.trim().toLowerCase();
      if (k) byName.set(k, [...(byName.get(k) ?? []), { date: l.date, amount: Number(l.amount) || 0 }]);
    }
  }
  return (name, start, end) => cents((byName.get(name.trim().toLowerCase()) ?? []).filter((x) => x.date >= start && x.date <= end).reduce((s, x) => s + x.amount, 0));
}

export interface PayrollPeriodFill {
  start: string;
  end: string;
  total: number;
  pays: PayrollPay[];
}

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
    if (!cat || Math.abs(p.amount) < 0.005 || p.periodEnd.slice(0, 7) !== month) continue;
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
    service: p.mileage ? `Gross pay + Extra, less $${p.mileage.toFixed(2)} mileage (in the Mileage lines)` : "Gross pay + Extra",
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
  /** A branch's pay for a period that comes to less than $0 (deductions over the pay) — a bill can't be below $0. */
  belowZero: PayrollSyncGroup[];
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
    // Below $0 counts too (it lowers the branch's bill), so the bills add up to Payroll History.
    if (!cat || Math.abs(p.amount) < 0.005) continue;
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
  const plan: PayrollSyncPlan = { create: [], update: [], remove: [], manual: [], noBranch, belowZero: [] };
  const kept = new Set<string>();
  for (const g of groups.values()) {
    g.pays.sort((a, b) => a.name.localeCompare(b.name));
    const sameLine = (e: SyncBill) => lc(e.branch) === lc(g.branch) && e.category === g.category;
    // Entered by hand / Auto-fill: same cut-off, or a bill for the whole month with no period on it.
    const ids = new Set(g.pays.map(payrollSourceId));
    const handled = others.some((e) => e.category === g.category && branchMatchKey(e.branch) === branchMatchKey(g.branch) && (
      (e.periodStart === g.start && e.periodEnd === g.end) ||
      (!e.periodStart && !e.periodEnd && e.expenseDate.slice(0, 7) === g.end.slice(0, 7)) ||
      e.lineItems.some((l) => l.sourceId && ids.has(l.sourceId))
    ));
    if (handled) { plan.manual.push(g); continue; }
    // No bill for $0, and none can be below $0: an old one for it goes (below).
    if (g.total < 0.005) { if (g.total <= -0.005) plan.belowZero.push(g); continue; }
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
