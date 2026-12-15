/**
 * Overall Expenses: a Car IQ invoice (one bulk payment in Flash Tech → Other
 * Expenses, its lines read from the PDF) against the CarIQ Transactions bills
 * (one per branch, from the transactions Excel).
 *
 * Every invoice line is paired with its own swipe — same driver and amount, on
 * the day it posted — and a swipe is used once. So the fuel that's already in a
 * branch's bill isn't added again, and a line that's in no bill can't go missing.
 * Pure — the page loads the rows and hands them in.
 */
import type { CompanyExpense } from "./companyExpenses";
import type { BranchExpense, BranchExpenseLine } from "./branchExpenses";
import { matchRealDates } from "./carIqRealDates";
import { branchLabel, branchMatchKey, sameBranch } from "./branchName";
import { techAreaFinder, type AreaPerson, type TechTrip } from "./carIqBranch";

/** How Import Car IQ transactions names an invoice's fee / rebate lines (CompanyExpensesPanel). */
export const CAR_IQ_FEE_LINE = "Invoice fee / rebate";

type Payment = Pick<CompanyExpense, "id" | "amount" | "expenseDate" | "category" | "memo" | "breakdown">;
type Bill = Pick<BranchExpense, "id" | "branch" | "category" | "lineItems">;

/** A Car IQ / Element Pay payment: by its memo, category, or the invoice read into its breakdown. */
export const isCarIqPayment = (r: Pick<Payment, "memo" | "category" | "breakdown">) =>
  /car\s*iq|element\s*pay/i.test(`${r.memo} ${r.category}`) || r.breakdown?.source?.kind === "car-iq-invoice";

const isDay = (s: string | null | undefined): s is string => !!s && /^\d{4}-\d{2}-\d{2}/.test(s);
const cents = (n: number) => Math.round(n * 100) / 100;

/** "11/02/2026" or "2026-11-02" → "2026-11-02"; "" when it isn't a date. */
export function isoDay(text: string | undefined): string {
  const t = (text ?? "").trim();
  const us = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(t);
  if (us) return `${us[3]}-${us[1].padStart(2, "0")}-${us[2].padStart(2, "0")}`;
  return isDay(t) ? t.slice(0, 10) : "";
}

/** One fuel card swipe in a branch's CarIQ Transactions bill. */
export interface CarIqSwipe {
  key: string;
  branch: string;
  /** The day they fueled. */
  date: string;
  time: string;
  /** The day it posted — the invoice's date. "" when the Excel was imported without it. */
  posted: string;
  driver: string;
  amount: number;
  merchant: string;
  address: string;
}

/** One fuel line of an uploaded invoice. */
export interface CarIqInvoiceLine {
  invoiceId: string;
  posted: string;
  driver: string;
  amount: number;
  branch: string;
  location: string;
  /** Its swipe in CarIQ Transactions; null = in no bill. */
  swipe: CarIqSwipe | null;
}

export interface CarIqInvoiceCheck {
  id: string;
  invoiceNo: string;
  lines: CarIqInvoiceLine[];
  /** Platform fee less rebates. */
  fees: number;
  /** First and last posted day on it. */
  from: string;
  to: string;
  /** Its fuel and fees add up to the payment. */
  addsUp: boolean;
  /** The same invoice and amount was already entered on another line. */
  repeat: boolean;
}

export interface CarIqCheck {
  invoices: Map<string, CarIqInvoiceCheck>;
  swipes: CarIqSwipe[];
  /** Swipes on an uploaded invoice. */
  used: Set<string>;
}

export function carIqSwipes(bills: Bill[]): CarIqSwipe[] {
  return bills
    .filter((b) => b.category === "cariq_transactions")
    .flatMap((b) => b.lineItems.map((l, i) => ({
      key: `${b.id}#${i}`, branch: b.branch, date: (l.date || "").slice(0, 10), time: l.time || "", posted: (l.posted || "").slice(0, 10),
      driver: l.driver || "", amount: Number(l.amount) || 0, merchant: l.merchant || "", address: l.address || "",
    })))
    .filter((s) => isDay(s.date));
}

/** The branch of a breakdown line: its Branch column. The page hands in one that also knows stations and drivers. */
const branchColumn = (columns: string[], cells: string[]) => {
  const i = columns.findIndex((c) => /branch/i.test(c));
  const b = i >= 0 ? (cells[i] ?? "").trim() : "";
  return /^unassigned$/i.test(b) ? "" : b;
};

/** Every uploaded Car IQ invoice, its lines paired with the swipes in the bills. Payments with no lines read in aren't in the result. */
export function checkCarIqInvoices(rows: Payment[], bills: Bill[], branchOf: (columns: string[], cells: string[]) => string = branchColumn): CarIqCheck {
  const swipes = carIqSwipes(bills);
  const usedBy = new Map<string, string>();
  const invoices = new Map<string, CarIqInvoiceCheck>();
  const seen = new Set<string>();
  const dayNo = (d: string) => Math.round(Date.parse(`${d}T00:00:00Z`) / 864e5);
  for (const r of [...rows].sort((a, b) => a.expenseDate.localeCompare(b.expenseDate) || a.id.localeCompare(b.id))) {
    const b = r.breakdown;
    if (!b?.lines.length || !isCarIqPayment(r)) continue;
    const col = (re: RegExp) => b.columns.findIndex((c) => re.test(c.trim()));
    const postedCol = col(/^posted$/i) >= 0 ? col(/^posted$/i) : col(/date/i);
    const driverCol = col(/driver|employee|name/i);
    const placeCol = col(/location|station|where/i);
    const isFee = (cells: string[]) => cells.some((c) => c.trim() === CAR_IQ_FEE_LINE);
    const fuel = b.lines.filter((l) => !isFee(l.cells));
    const lines: CarIqInvoiceLine[] = fuel.map((l) => ({
      invoiceId: r.id, posted: isoDay(l.cells[postedCol]), driver: (l.cells[driverCol] ?? "").trim(), amount: l.amount,
      branch: branchOf(b.columns, l.cells), location: (l.cells[placeCol] ?? "").trim(), swipe: null,
    }));
    // Typed by hand without dates: nothing to pair.
    if (!lines.length || lines.some((l) => !l.posted)) continue;
    const days = lines.map((l) => l.posted).sort();
    const [from, to] = [days[0], days[days.length - 1]];
    const invoiceNo = b.source?.invoiceNo ?? "";
    const tag = `${invoiceNo}|${r.amount}`;
    const repeat = !!invoiceNo && seen.has(tag);
    seen.add(tag);
    // This invoice's swipes: bought from four days before its first day, not on another invoice.
    const near = swipes.filter((s) => {
      const owner = usedBy.get(s.key);
      return (!owner || (repeat && owner === tag)) && dayNo(s.date) >= dayNo(from) - 4 && dayNo(s.date) <= dayNo(to);
    });
    const taken = new Set<string>();
    const pair = (line: CarIqInvoiceLine, s: CarIqSwipe) => { line.swipe = s; taken.add(s.key); usedBy.set(s.key, tag); };
    matchRealDates(lines.map((l) => ({ date: l.posted, driver: l.driver, amount: l.amount, location: l.location })), near)
      .forEach((m, i) => { if (m.purchase) pair(lines[i], m.purchase as CarIqSwipe); });
    // The driver is written differently on the two reports: same amount, posted within a day.
    for (const line of lines) {
      if (line.swipe) continue;
      const day = dayNo(line.posted);
      const s = near
        .filter((x) => !taken.has(x.key) && Math.abs(x.amount - line.amount) < 0.005 && (x.posted ? Math.abs(dayNo(x.posted) - day) <= 1 : day - dayNo(x.date) >= 0 && day - dayNo(x.date) <= 3))
        .sort((a, z) => Number(branchMatchKey(z.branch) === branchMatchKey(line.branch)) - Number(branchMatchKey(a.branch) === branchMatchKey(line.branch)) || Math.abs(dayNo(a.posted || a.date) - day) - Math.abs(dayNo(z.posted || z.date) - day))[0];
      if (s) pair(line, s);
    }
    invoices.set(r.id, {
      id: r.id, invoiceNo, lines, from, to, repeat,
      fees: cents(b.lines.filter((l) => isFee(l.cells)).reduce((s, l) => s + l.amount, 0)),
      addsUp: Math.abs(b.lines.reduce((s, l) => s + l.amount, 0) - r.amount) < 0.05,
    });
  }
  return { invoices, swipes, used: new Set(usedBy.keys()) };
}

/** The day a swipe counts on: the day it posted, as on the invoice; the day they fueled when that isn't known. */
export const carIqDayOf = (l: { date: string; posted?: string }) => (l.posted || l.date).slice(0, 10);

/** Where a driver worked on a day: the branch of the Flash Tech trip they were on ("" = no trip), and their own branch ("" = not known). */
export type WorkedAt = (driver: string, day: string) => { trip: string; home: string };

/** `branchOf` = a place name → our branch (null = not one of ours; the swipe then stays where it was). */
export function whereTheyWorked(people: AreaPerson[], trips: TechTrip[], branchOf: (name: string) => string | null): WorkedAt {
  const areaOf = techAreaFinder(people, trips);
  const memo = new Map<string, { trip: string; home: string }>();
  return (driver, day) => {
    const key = `${driver}|${day}`;
    let v = memo.get(key);
    if (!v) {
      const a = areaOf(driver, day);
      v = { trip: a.source === "flash" ? branchLabel(branchOf(a.branch)) : "", home: a.original ? branchLabel(branchOf(a.original) ?? a.original) : "" };
      memo.set(key, v);
    }
    return v;
  };
}

/** A swipe as shown. `homeBranch` = the branch its saved bill is under, when a trip shows it somewhere else. */
export type PlacedLine = BranchExpenseLine & { homeBranch?: string };
/** A bill as shown, its swipes under the branch each driver was working in. */
export type PlacedBill = BranchExpense & {
  /** Swipes of this saved bill that are shown under the branch of a trip. */
  movedOut?: { amount: number; n: number; branches: string[] };
  /** Swipes from other branches' saved bills, bought on a trip here. */
  movedIn?: { amount: number; n: number; branches: string[] };
  /** Duplicates taken out of this bill by hand (lib/overallRemoved.ts). */
  takenOut?: { n: number; amount: number };
  /** This branch has no saved bill that month: only trips' fuel, so there's nothing to edit or delete. */
  shownOnly?: boolean;
};

/**
 * CarIQ Transactions under the branch each driver was working in on the day they fueled: a swipe bought on a Flash
 * Tech trip goes to the trip's branch. For showing only — the saved bills (one per driver's own branch) aren't
 * touched. What leaves a bill is what the other one gets, so the total is always the same, also for a bill whose
 * amount was changed by hand. `all` = every bill, to find the trip branch's own bill when none of it is in `bills`.
 */
export function moveTripSwipes(bills: BranchExpense[], at: WorkedAt, all: BranchExpense[] = bills): PlacedBill[] {
  const isFuel = (b: BranchExpense) => b.category === "cariq_transactions" && b.lineItems.length > 0;
  const slotOf = (branch: string, b: BranchExpense) => `${branchMatchKey(branch)}|${b.expenseDate.slice(0, 7)}`;
  const out = new Map<string, PlacedBill>(bills.map((b) => [b.id, b]));
  const own = new Map<string, BranchExpense>();
  for (const b of all) if (isFuel(b) && !own.has(slotOf(b.branch, b))) own.set(slotOf(b.branch, b), b);
  const note = (m: PlacedBill["movedIn"], amount: number, branch: string) => ({ amount: cents((m?.amount ?? 0) + amount), n: (m?.n ?? 0) + 1, branches: [...new Set([...(m?.branches ?? []), branch])] });
  const touched = new Set<string>();
  for (const b of bills) {
    if (!isFuel(b)) continue;
    for (const l of b.lineItems) {
      const trip = at(l.driver, l.date).trip;
      if (!trip || sameBranch(trip, b.branch)) continue;
      const amount = Number(l.amount) || 0;
      const from = out.get(b.id)!;
      out.set(b.id, { ...from, lineItems: from.lineItems.filter((x) => x !== l), amount: cents(from.amount - amount), movedOut: note(from.movedOut, amount, trip) });
      const bill = own.get(slotOf(trip, b));
      const id = bill?.id ?? `trip|${slotOf(trip, b)}`;
      const to: PlacedBill = out.get(id) ?? (bill
        ? { ...bill, branch: branchLabel(bill.branch), lineItems: [], amount: 0 }
        : { ...b, id, branch: trip, lineItems: [], amount: 0, receipts: [], notes: "Fuel bought on Flash Tech trips here", shownOnly: true });
      const line: PlacedLine = { ...l, homeBranch: branchLabel(b.branch) };
      out.set(id, { ...to, lineItems: [...to.lineItems, line], amount: cents(to.amount + amount), movedIn: note(to.movedIn, amount, branchLabel(b.branch)) });
      touched.add(id);
    }
  }
  for (const id of touched) {
    const b = out.get(id)!;
    out.set(id, { ...b, lineItems: [...b.lineItems].sort((x, y) => `${x.date} ${x.time}`.localeCompare(`${y.date} ${y.time}`)) });
  }
  return [...out.values()];
}

/**
 * The invoice check with the same branches: a swipe under the trip it was bought on, its invoice line with it, and a
 * line with no swipe under the branch the driver was in (else the station's). Only branches change here — which line
 * goes with which swipe, and so what's in the total, stays as checkCarIqInvoices found it.
 */
export function checkWhereTheyWorked(check: CarIqCheck, at: WorkedAt): CarIqCheck {
  const swipes = check.swipes.map((s) => ({ ...s, branch: at(s.driver, s.date).trip || s.branch }));
  const byKey = new Map(swipes.map((s) => [s.key, s]));
  const placed = (l: CarIqInvoiceLine): CarIqInvoiceLine => {
    const swipe = l.swipe ? byKey.get(l.swipe.key) ?? l.swipe : null;
    if (swipe) return { ...l, swipe, branch: swipe.branch };
    const a = at(l.driver, l.posted);
    return { ...l, branch: a.trip || a.home || l.branch };
  };
  return { ...check, swipes, invoices: new Map([...check.invoices].map(([id, i]) => [id, { ...i, lines: i.lines.map(placed) }])) };
}

/** Swipes in the dates with no posted date saved, oldest first: they count on the day they fueled, until their file is imported again. */
export const swipesWithoutPosted = (swipes: CarIqSwipe[], from: string, to: string): CarIqSwipe[] =>
  swipes.filter((s) => !s.posted && (!from || s.date >= from) && (!to || s.date <= to)).sort((a, b) => `${a.date} ${a.time}`.localeCompare(`${b.date} ${b.time}`));

/** One branch of the comparison. */
export interface CarIqCompareRow {
  branch: string;
  invoice: { amount: number; n: number };
  ours: { amount: number; n: number };
  /** Invoice − ours. */
  diff: number;
  /** On the invoice, in no bill. */
  missing: CarIqInvoiceLine[];
  /** In a bill for the invoice's days, on no invoice. */
  extra: CarIqSwipe[];
}
export interface CarIqCompare {
  rows: CarIqCompareRow[];
  total: Pick<CarIqCompareRow, "invoice" | "ours" | "diff">;
  invoices: CarIqInvoiceCheck[];
  fees: number;
}

/** Uploaded invoices vs CarIQ Transactions for the same days, per branch, between two dates ("" = no limit; by posted day). */
export function compareCarIq(check: CarIqCheck, from: string, to: string, labelOf: (branch: string) => string): CarIqCompare {
  const inDates = (d: string) => (!from || d >= from) && (!to || d <= to);
  const invoices = [...check.invoices.values()].filter((i) => !i.repeat && i.lines.some((l) => inDates(l.posted))).sort((a, b) => a.from.localeCompare(b.from));
  const rows = new Map<string, CarIqCompareRow>();
  const rowOf = (branch: string) => {
    const label = labelOf(branch);
    const key = branchMatchKey(label);
    let r = rows.get(key);
    if (!r) { r = { branch: label, invoice: { amount: 0, n: 0 }, ours: { amount: 0, n: 0 }, diff: 0, missing: [], extra: [] }; rows.set(key, r); }
    return r;
  };
  const add = (x: { amount: number; n: number }, amount: number) => { x.amount = cents(x.amount + amount); x.n++; };
  for (const inv of invoices) for (const l of inv.lines) {
    if (!inDates(l.posted)) continue;
    // The same swipe is in one branch on both sides, so what's left is really missing on one of them.
    const r = rowOf(l.swipe?.branch || l.branch);
    add(r.invoice, l.amount);
    if (l.swipe) add(r.ours, l.swipe.amount);
    else r.missing.push(l);
  }
  for (const s of check.swipes) {
    const day = s.posted || s.date;
    if (check.used.has(s.key) || !inDates(day) || !invoices.some((i) => day >= i.from && day <= i.to)) continue;
    const r = rowOf(s.branch);
    add(r.ours, s.amount);
    r.extra.push(s);
  }
  const list = [...rows.values()];
  for (const r of list) r.diff = cents(r.invoice.amount - r.ours.amount);
  list.sort((a, b) => a.branch.localeCompare(b.branch));
  const sum = (pick: (r: CarIqCompareRow) => { amount: number; n: number }) => list.reduce((s, r) => ({ amount: cents(s.amount + pick(r).amount), n: s.n + pick(r).n }), { amount: 0, n: 0 });
  const invoice = sum((r) => r.invoice);
  const ours = sum((r) => r.ours);
  return { rows: list, total: { invoice, ours, diff: cents(invoice.amount - ours.amount) }, invoices, fees: cents(invoices.reduce((s, i) => s + i.fees, 0)) };
}
