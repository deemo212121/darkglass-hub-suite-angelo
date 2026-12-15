/**
 * Overall Expenses ← Flash Tech → Other Expenses (company expenses from the
 * bank accounts), merged into the one list and total.
 *
 * Nothing is copied: the bank lines are read live and shown next to the branch
 * bills, so an edit there always shows here. Every line is shown, and the app
 * decides on its own which ones go in the total — nobody has to check them:
 *
 *   counted  the same money is already here, so it's shown but not added:
 *            · payroll and Car IQ payments, when that pay period's payroll / those days' swipes are in
 *            · a bill or record with the same amount around the same date (also one a
 *              few cents off, two or three records paid together, or one bill paid in parts)
 *            · a car rental charge that is an employee's rental request: same branch, charged around the car's return
 *            · credit card payments — the purchases on the card are the expense
 *   added    everything else. No bill or record here has that amount, so it's its own cost.
 *
 * Accounting can still overrule a line (migration 0529).
 * Pure — the page loads the rows and hands them in.
 */
import { COMPANY_BRANCH, type CompanyExpense } from "./companyExpenses";
import { ALL_BRANCH_EXPENSE_CATEGORIES, BRANCH_EXPENSE_LABEL, BRANCH_EXPENSE_PROVIDERS, MERGED_OTHER_EXPENSES, PAYROLL_CATEGORIES, type BranchExpense, type BranchExpenseCategory } from "./branchExpenses";
import { branchLabel, branchMatchKey } from "./branchName";
import { carIqDayOf, checkCarIqInvoices, isCarIqPayment as isCarIq, type CarIqCheck } from "./carIqOverall";
import { LOCATIONS_DATA } from "./zipCoverage";

export type OverallStatus = "added" | "counted";
export interface OverallPlacement {
  status: OverallStatus;
  /** Why it's not in the total, in plain words ("" when it's simply added). */
  reason: string;
  /** Accounting picked it by hand. */
  byHand: boolean;
  /**
   * A Car IQ invoice, line by line: the parts no bill here has, so they ARE added — swipes missing from
   * CarIQ Transactions (under their branch), and the platform fee less rebates (the swipes are only the fuel).
   */
  extra?: ExtraPart[];
  /** A car rental charge that may be this rental request, but the amounts are too far apart to be sure. Still in the total. */
  maybe?: RentalGuess;
}
export interface RentalGuess {
  billId: string;
  /** The request's own id (or its place in the bill), so an answer to it is remembered. */
  record: string;
  person: string;
  branch: string;
  /** "Oct 19 – Nov 14" */
  days: string;
  amount: number;
}
export interface ExtraPart {
  branch: string;
  amount: number;
  /** Platform fee less rebates; else fuel. */
  fees: boolean;
  /** How many swipes. */
  swipes: number;
}

export { CAR_IQ_FEE_LINE } from "./carIqOverall";

type Bill = Pick<BranchExpense, "id" | "branch" | "category" | "expenseDate" | "periodStart" | "periodEnd" | "amount" | "lineItems">;
type BankRow = Pick<CompanyExpense, "id" | "amount" | "expenseDate" | "category" | "branch" | "memo" | "breakdown" | "overallDecision">;

/** "Columbus, GA" (Other Expenses) → "Columbus" (Overall Expenses). Company, a state or an unknown place → "Company". */
const BRANCH_BY_KEY = new Map<string, string>();
for (const l of LOCATIONS_DATA) {
  if (!l.location) continue;
  BRANCH_BY_KEY.set(branchMatchKey(l.location), l.location);
  if (l.state) BRANCH_BY_KEY.set(branchMatchKey(`${l.location.split(",")[0]}, ${l.state}`), l.location);
}
export function overallBranchOf(branch: string): string {
  return BRANCH_BY_KEY.get(branchMatchKey(branch)) ?? COMPANY_BRANCH;
}

const letters = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();

interface Overlap {
  /** The lines here that could already have the money. */
  lines: Set<BranchExpenseCategory>;
  /** Counted centrally (payroll runs, trips, fuel cards), so any branch's bill counts; else only the same branch's. */
  anyBranch: boolean;
  /** These lines hold it whatever the amount (people's pay, fuel swipes). */
  sure: boolean;
  /** A card payment, not a purchase. */
  card: boolean;
}

const PROVIDERS: [BranchExpenseCategory, string[]][] = (["utility", "internet"] as const).map((c) => [
  c,
  (BRANCH_EXPENSE_PROVIDERS[c] ?? []).flatMap((g) => g.names).map(letters),
]);

/** Which lines of Overall Expenses could already hold this bank line. */
function overlapOf(r: BankRow): Overlap {
  const out: Overlap = { lines: new Set(), anyBranch: false, sure: false, card: false };
  const add = (...c: BranchExpenseCategory[]) => c.forEach((x) => out.lines.add(x));
  if (isCarIq(r)) { add("cariq_transactions"); out.anyBranch = true; out.sure = true; return out; }
  const cat = letters(r.category);
  const memo = letters(r.memo);
  const both = `${cat} ${memo}`;
  if (cat === "payroll") {
    add(...PAYROLL_CATEGORIES);
    out.anyBranch = true;
    // Payroll taxes and service fees aren't in the payroll runs.
    out.sure = !/\b(tax|taxes|fee|fees|941|940|unemployment|withholding)\b/.test(memo);
    return out;
  }
  if (/\bcredit card\b/.test(cat)) { out.card = true; return out; }
  if (cat === "gas") { add("gas", "cariq_transactions"); out.anyBranch = true; }
  if (cat === "travel" || /\b(hotel|lodging|car rental|rental car|rent a car)\b/.test(both)) { add("travel_lodging", "rental_car", "food"); out.anyBranch = true; }
  if (cat === "food drink") { add("food"); out.anyBranch = true; }
  if (cat === "bills utilities") add("utility", "internet", "phone");
  if (cat === "insurance expense" || cat === "car loan" || cat === "automotive") add("auto_insurance");
  if (cat === "office shipping" || cat === "office equipment") add("equipment_supplies");
  if (cat === "operating expense") add("operation");
  if (/\b(lease|leases|rent)\b/.test(both) && !/\brent a car\b/.test(both)) add("lease");
  if (/\b(internet|wifi)\b/.test(both)) add("internet");
  if (/\b(electric|electricity|water|sewer|waste|trash)\b/.test(both)) add("utility");
  for (const [c, names] of PROVIDERS) if (names.some((n) => ` ${memo} `.includes(` ${n} `))) add(c);
  return out;
}

/**
 * The sheet line a bank line belongs on, so it sits with the bills of its kind: "Internet Expense" → Internet,
 * "Lease Expense" → Lease, "Car Rental" → Rental Car. "other_expenses" when the sheet has no line for it
 * (taxes, bank charges, legal fees…) — then it keeps its own name.
 */
export function sheetLineOf(r: BankRow): BranchExpenseCategory {
  if (isCarIq(r)) return "cariq_transactions";
  const cat = letters(r.category);
  const memo = letters(r.memo);
  const has = (re: RegExp) => re.test(memo) || re.test(cat);
  if (cat === "payroll") return /\b(tax|taxes|fee|fees|941|940|unemployment|withholding)\b/.test(memo) ? "other_expenses" : overallBranchOf(r.branch) === COMPANY_BRANCH ? "us_office_payroll" : "tech_payroll";
  if (has(/\b(car rental|rental car|car rentals|rent a car|enterprise|hertz|avis)\b/)) return "rental_car";
  if (has(/\b(lease|leases|rent)\b/)) return "lease";
  if (has(/\b(internet|wifi)\b/)) return "internet";
  if (/\b(utility|electric|electricity|water|sewer|waste|trash)\b/.test(memo) || (cat === "bills utilities" && (!memo || memo === cat || memo === "utilities"))) return "utility";
  for (const [c, list] of PROVIDERS) if (list.some((n) => ` ${memo} `.includes(` ${n} `))) return c;
  if (cat === "travel" || has(/\b(hotel|hotels|lodging)\b/)) return "travel_lodging";
  if (cat === "car loan" || (cat === "insurance expense" && /\b(auto|car|vehicle|van|vans|truck)\b/.test(memo))) return "auto_insurance";
  if (cat === "gas") return "gas";
  if (cat === "office shipping" || cat === "office equipment") return "equipment_supplies";
  if (cat === "operating expense") return "operation";
  return "other_expenses";
}

const DAY = 86400000;
const dayNum = (ymd: string) => Math.round(Date.parse(`${ymd.slice(0, 10)}T00:00:00Z`) / DAY);
const monthNum = (ymd: string) => Number(ymd.slice(0, 4)) * 12 + Number(ymd.slice(5, 7));
const isDay = (s: string | null | undefined): s is string => !!s && /^\d{4}-\d{2}-\d{2}/.test(s);
const shortDay = (ymd: string) => new Date(`${ymd.slice(0, 10)}T00:00:00Z`).toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "UTC" });
const centsOf = (n: number) => Math.round(n * 100);

const RENTAL = /\b(car rentals?|rental cars?|rent a car|enterprise|hertz|avis)\b/;
const isRental = (r: Pick<BankRow, "category" | "memo">) => RENTAL.test(letters(`${r.category} ${r.memo}`));
/** Who a rental charge says it's for ("Car Rental - YUJUNG YONG"), else "". */
const rentalPerson = (memo: string) => {
  const rest = letters(memo).replace(new RegExp(RENTAL, "g"), " ").replace(/\b(for|the|expense|expenses|payment|charge|trip)\b/g, " ").trim().split(/\s+/).filter((w) => /^[a-z]{2,}$/.test(w));
  return rest.length > 1 ? rest.join(" ") : "";
};
/** A rental's own days, "2026-10-03 – 2026-10-17" in its line (the request's date can be weeks off). */
const RENTAL_DAYS = /(\d{4}-\d{2}-\d{2}|…) – (\d{4}-\d{2}-\d{2}|…)/;
/** Every amount written in a request's note: "… 9/22 to 10/2 — 560.31" → 56031. */
const amountsIn = (note: string) => [...note.matchAll(/(?<![\d.,/])\$?(\d{1,3}(?:,\d{3})+|\d+)\.(\d{2})(?![\d/])/g)].map((m) => Number(m[1].replace(/,/g, "")) * 100 + Number(m[2]));

/** Lines made of real single payments (a hotel, a rental) — each record is matched on its own. */
const RECORD_LINES = new Set<BranchExpenseCategory>(["travel_lodging", "rental_car", "food", "gas", "equipment_supplies", "other"]);
/** Sums of many swipes, trips or people — never one payment, so their totals aren't matched by amount. */
const NOT_A_PAYMENT = new Set<BranchExpenseCategory>([...PAYROLL_CATEGORIES, "cariq_transactions", "cariq_mileage", "non_cariq_mileage"]);

/** One amount already in Overall Expenses: a bill, or one record inside it. */
interface Paid {
  key: string;
  billId: string;
  category: BranchExpenseCategory;
  branch: string;
  cents: number;
  /** A single dated record (hotel, rental…); else a whole bill, which only has its month or period. */
  record: boolean;
  /** Its own days: the record's date, or the bill's period / month. */
  from: number;
  to: number;
  label: string;
  /** A rental car request: who, which days, and the amounts in its note. */
  rental?: { id: string; person: string; returned: boolean; days: string; noted: number[] };
}

function paidOf(bills: Bill[]): Paid[] {
  const out: Paid[] = [];
  for (const b of bills) {
    if (NOT_A_PAYMENT.has(b.category)) continue;
    const records = RECORD_LINES.has(b.category) ? b.lineItems.filter((l) => isDay(l.date)) : [];
    records.forEach((l, i) => {
      const own = { key: `${b.id}#${i}`, billId: b.id, category: b.category, branch: b.branch, cents: centsOf(Number(l.amount) || 0), record: true };
      if (b.category === "rental_car") {
        const m = RENTAL_DAYS.exec(l.address ?? "");
        const start = m && isDay(m[1]) ? m[1] : l.date;
        const end = m && isDay(m[2]) && m[2] >= start ? m[2] : start;
        out.push({
          ...own, from: dayNum(start), to: dayNum(end), label: shortDay(start),
          rental: { id: l.sourceId || own.key, person: l.driver, returned: !!m && isDay(m[2]), days: end > start ? `${shortDay(start)} – ${shortDay(end)}` : shortDay(start), noted: amountsIn(l.merchant ?? "") },
        });
        return;
      }
      const day = dayNum(l.date);
      out.push({ ...own, from: day, to: day, label: shortDay(l.date) });
    });
    if (records.length === 1) continue; // the record above is the whole bill
    const days = [b.periodStart, b.periodEnd, ...records.map((l) => l.date)].filter(isDay).map(dayNum);
    // No period: the bill's month.
    if (!days.length && isDay(b.expenseDate)) days.push(dayNum(`${b.expenseDate.slice(0, 7)}-01`), dayNum(`${b.expenseDate.slice(0, 7)}-01`) + 30);
    if (!days.length) continue;
    out.push({ key: b.id, billId: b.id, category: b.category, branch: b.branch, cents: centsOf(b.amount), record: false, from: Math.min(...days), to: Math.max(...days), label: shortDay(b.periodStart || b.expenseDate) });
  }
  return out.filter((x) => x.cents > 0);
}

/** A bill's own days: its period, else its month. */
function spanOf(b: Bill): [number, number] {
  if (isDay(b.periodStart) || isDay(b.periodEnd)) return [dayNum(b.periodStart || b.periodEnd!), dayNum(b.periodEnd || b.periodStart!)];
  const first = `${b.expenseDate.slice(0, 7)}-01`;
  const m = monthNum(first);
  return [dayNum(first), Math.round(Date.UTC(Math.floor((m - 1) / 12), ((m - 1) % 12) + 1, 0) / DAY)];
}
/** Pay periods are two weeks and paid after they end, so a payment is for the one that ended in the 14 days before it. */
const PAID_WITHIN = 14;
/**
 * Is the pay period this payment is for in Overall Expenses? A branch's payroll ("Birmingham Payroll") needs that
 * branch's own payroll there; Company's is any branch's. Another period's payroll doesn't count: then this
 * payment is the only record of that money.
 */
function hasPayroll(bills: Bill[], day: number, branches: string[]): boolean {
  const central = !branches.length || branches.includes(COMPANY_BRANCH);
  const keys = new Set(branches.map(branchMatchKey));
  return bills.some((b) => {
    if (!PAYROLL_CATEGORIES.has(b.category) || (!central && !keys.has(branchMatchKey(b.branch)))) return false;
    const [from, to] = spanOf(b);
    // A whole month typed as one bill was also paid during it.
    return day >= (to - from > 16 ? from : to) && day <= to + PAID_WITHIN;
  });
}
/** Are the swipes this Car IQ payment is for in Overall Expenses? Its invoice wasn't read in, so: any swipe in the two weeks before it. */
function hasSwipes(bills: Bill[], r: BankRow): boolean {
  const to = dayNum(r.expenseDate);
  const from = to - PAID_WITHIN;
  return bills.some((b) => {
    if (b.category !== "cariq_transactions") return false;
    const swipes = b.lineItems.map((l) => l.posted || l.date).filter(isDay).map(dayNum);
    if (swipes.length) return swipes.some((d) => d >= from && d <= to);
    const [a, z] = spanOf(b);
    return a <= to && z >= from;
  });
}
/** A Car IQ invoice with its lines read in: each line is already in a branch's bill, or it's added. */
function placeInvoice(r: BankRow, check: CarIqCheck, bills: Bill[]): OverallPlacement | null {
  const inv = check.invoices.get(r.id);
  if (!inv) return null;
  if (inv.repeat) return { status: "counted", reason: `Car IQ invoice ${inv.invoiceNo} is entered twice — counted once`, byHand: false };
  // A month typed as one amount has no swipes to pair, but the fuel is in it.
  const typed = bills.filter((b) => b.category === "cariq_transactions" && !b.lineItems.length).map(spanOf);
  const isIn = (l: (typeof inv.lines)[number]) => !!l.swipe || typed.some(([a, z]) => dayNum(l.posted) >= a && dayNum(l.posted) <= z);
  const found = inv.lines.filter(isIn);
  // The lines don't add up to the payment → nothing is guessed, it's all in or all out.
  if (!inv.addsUp) return found.length ? { status: "counted", reason: "Already in CarIQ Transactions", byHand: false } : null;
  const groups = new Map<string, ExtraPart>();
  for (const l of inv.lines) {
    if (isIn(l)) continue;
    const at = overallBranchOf(l.branch);
    const g = groups.get(at) ?? { branch: at, amount: 0, fees: false, swipes: 0 };
    g.amount = Math.round((g.amount + l.amount) * 100) / 100;
    g.swipes++;
    groups.set(at, g);
  }
  const extra = [...groups.values()].filter((g) => g.amount);
  // Cents of rounding between the lines and the payment stay with the fees.
  const fees = Math.round((r.amount - inv.lines.reduce((s, l) => s + l.amount, 0)) * 100) / 100;
  if (fees) extra.push({ branch: COMPANY_BRANCH, amount: fees, fees: true, swipes: 0 });
  if (!found.length) return { status: "added", reason: "", byHand: false, extra };
  const missing = inv.lines.length - found.length;
  return {
    status: "counted", byHand: false, extra,
    reason: missing ? `${found.length} of ${inv.lines.length} swipes are already in CarIQ Transactions; the other ${missing} ${missing === 1 ? "is" : "are"} added` : `Already in CarIQ Transactions, all ${found.length} swipes`,
  };
}

/**
 * Where each bank line goes. `branchesOf` = the branches a split expense belongs
 * to (Other Expenses' names); by default its own one. `carIq` = the Car IQ invoices paired with their swipes.
 * One bill explains one payment: two payments of $380 and one $380 rental → only one of them is already counted.
 */
export function placeOtherExpenses<R extends BankRow>(rows: R[], bills: Bill[], branchesOf: (r: R) => string[] = (r) => [r.branch], carIq: CarIqCheck = checkCarIqInvoices(rows, bills)): Map<string, OverallPlacement> {
  const out = new Map<string, OverallPlacement>();
  const paid = paidOf(bills);
  const used = new Set<string>();
  const take = (p: Paid) => {
    used.add(p.key);
    // A whole bill paid at once takes its records with it, and the other way around.
    for (const x of paid) if (x.billId === p.billId && x.record !== p.record) used.add(x.key);
  };
  const free = (p: Paid) => !used.has(p.key);
  const counted = (r: R, reason: string) => out.set(r.id, { status: "counted", reason, byHand: false });
  const where = (p: Paid) => `${BRANCH_EXPENSE_LABEL[p.category]} — ${p.branch}, ${p.label}`;

  const left: { r: R; cents: number; day: number; lines: Set<BranchExpenseCategory>; central: boolean; keys: Set<string>; rental: boolean; person: string }[] = [];
  // A rental charge the bank gave back in full costs nothing, so it isn't anyone's rental.
  const refunds = rows.filter((r) => r.amount < 0 && isRental(r)).map((r) => ({ cents: -centsOf(r.amount), day: dayNum(r.expenseDate), key: branchMatchKey(r.branch) }));
  const refunded = (r: R) => {
    const i = refunds.findIndex((x) => x.cents === centsOf(r.amount) && x.key === branchMatchKey(r.branch) && x.day >= dayNum(r.expenseDate) && x.day <= dayNum(r.expenseDate) + 45);
    if (i >= 0) refunds.splice(i, 1);
    return i >= 0;
  };
  for (const r of [...rows].sort((a, b) => a.expenseDate.localeCompare(b.expenseDate) || a.id.localeCompare(b.id))) {
    if (r.overallDecision) {
      out.set(r.id, r.overallDecision === "add"
        ? { status: "added", reason: "Added to the total by hand", byHand: true }
        : { status: "counted", reason: "Left out by hand — already counted", byHand: true });
      continue;
    }
    const o = overlapOf(r);
    if (o.card) { counted(r, "Card payment — the purchases on the card are the expense, not the payment"); continue; }
    const branches = branchesOf(r).map(overallBranchOf);
    const invoice = isCarIq(r) ? placeInvoice(r, carIq, bills) : null;
    if (invoice) { out.set(r.id, invoice); continue; }
    if (o.sure && (isCarIq(r) ? hasSwipes(bills, r) : hasPayroll(bills, dayNum(r.expenseDate), branches))) {
      counted(r, isCarIq(r) ? "Already in CarIQ Transactions" : "Already in the payroll runs");
      continue;
    }
    // Its own cost unless a match is found below. A refund never has a bill here, so it just lowers the total.
    out.set(r.id, { status: "added", reason: "", byHand: false });
    if (r.amount <= 0) continue;
    const rental = isRental(r);
    if (rental && refunded(r)) continue;
    left.push({
      r, cents: centsOf(r.amount), day: dayNum(r.expenseDate), rental, person: rental ? rentalPerson(r.memo) : "",
      // A car rental is only ever a car rental: $271.53 must not be a month of food that comes to $271.92.
      lines: rental ? new Set<BranchExpenseCategory>(["rental_car"]) : o.lines,
      central: o.anyBranch || !branches.length || branches.includes(COMPANY_BRANCH),
      keys: new Set(branches.map(branchMatchKey)),
    });
  }
  type Left = (typeof left)[number];
  const open = (x: Left) => out.get(x.r.id)!.status === "added";
  const branchFits = (x: Left, p: Paid) => x.central || x.keys.has(branchMatchKey(p.branch));
  /** Days between the payment and the bill's own days (0 = inside them). */
  const gap = (x: Left, p: Paid) => Math.max(p.from - x.day, x.day - p.to, 0);
  /** Paid up to a month before, or a month and a half after. */
  const inDates = (x: Left, p: Paid) => x.day >= p.from - 31 && x.day <= p.to + 45;
  /** Every pair that fits, closest dates first — so a monthly $100 bill goes with its own month's payment. */
  const pass = (fits: (x: Left, p: Paid) => boolean, text: string) => {
    const pairs = left.flatMap((x) => (open(x) ? paid.filter((p) => free(p) && inDates(x, p) && fits(x, p)).map((p) => ({ x, p, gap: gap(x, p) })) : []));
    pairs.sort((a, b) => a.gap - b.gap);
    for (const { x, p } of pairs) {
      if (!open(x) || !free(p)) continue;
      take(p);
      counted(x.r, `Already in ${where(p)}, ${text}`);
    }
  };

  // 0. Car rentals. The bank charges a rental a few days after the car is back, so its own days count, not the request's
  // date. The request is often an estimate, so the amount can be a little off.
  const sameBranch = (x: Left, p: Paid) => x.keys.has(branchMatchKey(p.branch));
  const samePerson = (x: Left, p: Paid) => !!x.person && letters(p.rental!.person).split(" ").filter((w) => w.length > 1 && ` ${x.person} `.includes(` ${w} `)).length > 1;
  /** The charge names someone else. */
  const otherPerson = (x: Left, p: Paid) => !!x.person && !samePerson(x, p);
  const chargedBy = (p: Paid, days: number) => p.to + (p.rental!.returned ? days : 45);
  const rentalPass = (fits: (x: Left, p: Paid) => boolean) => {
    const pairs = left.flatMap((x) => (x.rental && open(x) ? paid.filter((p) => p.rental && free(p) && !otherPerson(x, p) && fits(x, p)).map((p) => ({ x, p, away: sameBranch(x, p) || samePerson(x, p) ? 0 : 1, off: Math.abs(x.cents - p.cents), gap: Math.abs(x.day - p.to) })) : []));
    pairs.sort((a, b) => a.away - b.away || a.off - b.off || a.gap - b.gap);
    for (const { x, p } of pairs) {
      if (!open(x) || !free(p)) continue;
      take(p);
      const asked = p.cents === x.cents ? "same amount" : `$${(p.cents / 100).toLocaleString("en-US", { minimumFractionDigits: 2 })} on the request`;
      counted(x.r, `Already in Rental Car — ${p.branch}: ${p.rental!.person}, ${p.rental!.days}, ${asked}`);
    }
  };
  // The same amount (a cent or two of rounding), whatever branch the bank list has it under.
  rentalPass((x, p) => Math.abs(x.cents - p.cents) <= 2 && x.day >= p.from - 7 && x.day <= p.to + 45);
  // The real amount is written in the request's note.
  rentalPass((x, p) => p.rental!.noted.includes(x.cents) && x.day >= p.from - 7 && x.day <= p.to + 45);
  // Within 2%, for the same branch (or the person it names), charged while it was out or within two weeks of its return.
  rentalPass((x, p) => Math.abs(x.cents - p.cents) <= x.cents * 0.02 && (sameBranch(x, p) || samePerson(x, p)) && x.day >= p.from && x.day <= chargedBy(p, 14));

  // 1. The same amount, on a line that holds this kind of cost. A trip's hotel or rental can be under another branch.
  // (A rental charge and a rental request were compared above, with the rental's days and person.)
  pass((x, p) => p.cents === x.cents && x.lines.has(p.category) && !(x.rental && p.rental) && (p.record || branchFits(x, p)), "same amount");
  // 2. The same amount ($100 or more) under another kind — a lease the bank list calls Operating Expense.
  pass((x, p) => x.cents >= 10000 && p.cents === x.cents && (x.rental ? !p.record && sameBranch(x, p) : branchFits(x, p)), "same amount");
  // 3. Almost the same: a bill typed within $1, or a record within 1% (up to $5) paid within 10 days.
  pass((x, p) => {
    if (!x.lines.has(p.category) || !branchFits(x, p)) return false;
    if (x.rental && (p.record || !sameBranch(x, p))) return false; // rentals were matched above
    const off = Math.abs(p.cents - x.cents);
    return p.record ? off <= Math.min(500, x.cents * 0.01) && gap(x, p) <= 10 : off <= Math.min(100, x.cents * 0.01);
  }, "almost the same amount");
  // 4. Two or three records paid together.
  for (const x of left) {
    if (!open(x)) continue;
    const near = paid.filter((p) => free(p) && p.record && x.lines.has(p.category) && branchFits(x, p) && p.cents < x.cents && gap(x, p) <= 10);
    let found: Paid[] | null = null;
    for (let i = 0; i < near.length && !found; i++)
      for (let j = i + 1; j < near.length && !found; j++) {
        if (near[i].billId !== near[j].billId) continue;
        const two = near[i].cents + near[j].cents;
        if (two === x.cents) { found = [near[i], near[j]]; break; }
        const third = near.find((p, k) => k > j && p.billId === near[i].billId && two + p.cents === x.cents);
        if (third) found = [near[i], near[j], third];
      }
    if (!found) continue;
    found.forEach(take);
    counted(x.r, `Already in ${BRANCH_EXPENSE_LABEL[found[0].category]} — ${found[0].branch}, ${found.length} records paid together (${found.map((p) => p.label).join(", ")})`);
  }
  // 5. One bill typed once, paid in parts: the branch's payments of that kind in a month add up to it.
  for (const p of paid) {
    if (p.record || !free(p)) continue;
    const parts = left.filter((x) => open(x) && x.lines.has(p.category) && !x.central && x.keys.has(branchMatchKey(p.branch)) && inDates(x, p));
    const months = new Map<string, Left[]>();
    for (const x of parts) { const m = x.r.expenseDate.slice(0, 7); months.set(m, [...(months.get(m) ?? []), x]); }
    const group = [...months.values()].find((g) => g.length > 1 && g.reduce((sum, x) => sum + x.cents, 0) === p.cents);
    if (!group) continue;
    take(p);
    for (const x of group) counted(x.r, `Already in ${where(p)}, paid in ${group.length} parts`);
  }
  // 6. Car rentals that could be a request still without a charge, but can't be told for sure: they stay in the total and
  // the duplicate check lists them. Same branch and charged right after the return, even at twice the amount (a request
  // keeps its first estimate when the rental is extended); or another branch with a close amount.
  const twins = new Set(paid.filter((p) => p.rental && !free(p)).map((p) => `${branchMatchKey(p.branch)}|${p.cents}|${p.from}|${p.to}`));
  const maybe = left.flatMap((x) => (x.rental && open(x) ? paid.filter((p) => p.rental && free(p) && !otherPerson(x, p) && !twins.has(`${branchMatchKey(p.branch)}|${p.cents}|${p.from}|${p.to}`)).flatMap((p) => {
    const home = sameBranch(x, p) || samePerson(x, p);
    const off = Math.abs(x.cents - p.cents) / Math.max(x.cents, p.cents);
    const afterReturn = p.rental!.returned && x.day >= p.to - 1 && x.day <= p.to + 10;
    const during = x.day >= p.from && x.day <= chargedBy(p, 14);
    const soon = p.rental!.returned && x.day >= p.to - 1 && x.day <= p.to + 5;
    return (home && ((afterReturn && off <= 0.65) || (during && off <= 0.5))) || (afterReturn && off <= 0.05) ? [{ x, p, home, off, soon }] : [];
  }) : []));
  maybe.sort((a, b) => Number(b.home) - Number(a.home) || Number(b.soon) - Number(a.soon) || a.off - b.off);
  for (const { x, p } of maybe) {
    const at = out.get(x.r.id)!;
    if (at.maybe || !free(p)) continue;
    used.add(p.key);
    at.maybe = { billId: p.billId, record: p.rental!.id, person: p.rental!.person, branch: p.branch, days: p.rental!.days, amount: p.cents / 100 };
  }
  return out;
}

/** One Flash Tech → Other Expenses entry (or a branch's part of it) inside a row of the list. */
export interface BankEntry {
  /** The Other Expenses line. */
  id: string;
  date: string;
  /** Its own category there ("Bills & Utilities"). */
  type: string;
  memo: string;
  account: string;
  amount: number;
  status: OverallStatus;
  reason: string;
  /** Accounting picked it by hand. */
  byHand: boolean;
  /** The whole entry's amount, when this is one part of it (a branch's share, or a part of a Car IQ invoice). */
  whole: number | null;
  /** The added part of an entry whose main part is already counted (a Car IQ invoice's fees or missing swipes). */
  part: boolean;
  /** What that part is, in plain words. */
  note: string;
  /** Where it was entered for, when that isn't a branch ("North Carolina") — it sits under Company. */
  place: string;
  addedBy: string;
}
/**
 * A row of the list: a branch bill, or Other Expenses entries (`bank`) — grouped by branch, month and
 * category when they're in the total, one by one when they're already counted in a bill.
 */
export type ListRow = BranchExpense & { bank?: { status: OverallStatus; entries: BankEntry[] } };
/** Is the row's money in the totals? Every bill is; Other Expenses only when it isn't already in a bill. */
export const inTotal = (e: ListRow) => !e.bank || e.bank.status === "added";
/** Vendor shown on a grouped row. */
const BANK_VENDOR = "Bank accounts";
/** "Utility Expense ×2, Internet Expense" */
function memoSummary(entries: BankEntry[]): string {
  const n = new Map<string, number>();
  for (const x of entries) { const k = x.memo || x.type; n.set(k, (n.get(k) ?? 0) + 1); }
  return Array.from(n, ([k, c]) => (c > 1 ? `${k} ×${c}` : k)).join(", ");
}
const CATEGORY_ORDER = new Map(ALL_BRANCH_EXPENSE_CATEGORIES.map((c, i) => [c, i]));
/** Newest month first, then branch A → Z (Company last), then the sheet's category order; a bill before the bank entries of its kind. */
export const byBranchOrder = (a: ListRow, b: ListRow) =>
  b.expenseDate.slice(0, 7).localeCompare(a.expenseDate.slice(0, 7)) ||
  Number(a.branch === COMPANY_BRANCH) - Number(b.branch === COMPANY_BRANCH) ||
  a.branch.localeCompare(b.branch) ||
  (CATEGORY_ORDER.get(a.category) ?? 99) - (CATEGORY_ORDER.get(b.category) ?? 99) ||
  a.otherLabel.localeCompare(b.otherLabel) ||
  Number(!!a.bank) - Number(!!b.bank) ||
  b.expenseDate.localeCompare(a.expenseDate);

const monthDays = (ym: string): [string, string] => [`${ym}-01`, `${ym}-${String(new Date(Date.UTC(Number(ym.slice(0, 4)), Number(ym.slice(5, 7)), 0)).getUTCDate()).padStart(2, "0")}`];
/**
 * The bills between two dates ("" = no limit). A bill is saved on the 1st of its month, so it's matched by what's inside it:
 * bills with dated transactions keep only the ones in the dates (amount = their sum); bills without (rent, utilities,
 * payroll…) count when their billing period — else their month — touches the dates. Car IQ swipes go by the day they
 * posted, as on Car IQ's invoice; everything else by its own date.
 */
export function billsBetween(bills: BranchExpense[], from: string, to: string): BranchExpense[] {
  const out: BranchExpense[] = [];
  const lo = from || "0000-01-01";
  const hi = to || "9999-12-31";
  for (const b of bills) {
    // One branch, one spelling: "Jackson,MS" and "Jackson, MS" are the same row.
    const e = { ...b, branch: branchLabel(b.branch) };
    const dated = e.lineItems.filter((l) => isDay(l.date));
    if (dated.length && dated.length === e.lineItems.length) {
      const keep = e.lineItems.filter((l) => { const d = carIqDayOf(l); return d >= lo && d <= hi; });
      if (!keep.length) continue;
      if (keep.length < e.lineItems.length) out.push({ ...e, lineItems: keep, amount: Math.round(keep.reduce((s, l) => s + (Number(l.amount) || 0), 0) * 100) / 100 });
      else out.push(e);
      continue;
    }
    const [first, last] = monthDays(e.expenseDate.slice(0, 7));
    const start = e.periodStart || first;
    const end = e.periodEnd || (e.periodStart ? e.periodStart : last);
    if (start <= hi && end >= lo) out.push(e);
  }
  return out;
}

/**
 * The Other Expenses entries between two dates ("" = no limit), as rows of the list: the ones in the total grouped
 * by branch × month × category, the already counted ones one by one. Every entry in the dates is in exactly one
 * place and its parts add up to its amount, whatever the dates. `placements` comes from placeOtherExpenses over
 * ALL the entries and bills, so picking other dates never changes whether an entry is in the total.
 */
export function otherExpenseRows({ rows: bankRows, bills, placements, partsOf, from, to }: {
  rows: CompanyExpense[];
  bills: Pick<BranchExpense, "branch">[];
  placements: Map<string, OverallPlacement>;
  /** A split expense's part per branch; itself when it isn't split. */
  partsOf: (r: CompanyExpense) => CompanyExpense[];
  from: string;
  to: string;
}): ListRow[] {
  // Same branch, same spelling as its bills ("Jackson, MS" = "Jackson,MS").
  const spelling = new Map(bills.map((e) => [branchMatchKey(e.branch), branchLabel(e.branch)]));
  const out: ListRow[] = [];
  const groups = new Map<string, ListRow>();
  const row = (id: string, branchName: string, cat: BranchExpenseCategory, r: CompanyExpense, entry: BankEntry): ListRow => ({
    id, branch: branchName, category: cat, otherLabel: cat === MERGED_OTHER_EXPENSES ? r.category : "",
    vendor: "", accountNumber: "", amount: 0, expenseDate: r.expenseDate, periodStart: null, periodEnd: null, notes: "", receipts: [], lineItems: [],
    createdByName: r.createdByName, createdAt: r.createdAt, updatedByName: r.updatedByName, updatedAt: r.createdAt, bank: { status: entry.status, entries: [] },
  });
  for (const r of bankRows) {
    if ((from && r.expenseDate < from) || (to && r.expenseDate > to)) continue;
    const place = placements.get(r.id);
    if (!place) continue;
    const files = r.receipts.map((f) => ({ url: f.url, path: f.path ?? "", name: f.name }));
    const put = (p: CompanyExpense, part: Pick<BankEntry, "status" | "reason" | "byHand" | "whole" | "part" | "note">, fees = false) => {
      const at = overallBranchOf(p.branch);
      const branchName = spelling.get(branchMatchKey(at)) ?? branchLabel(at);
      const entry: BankEntry = {
        id: r.id, date: r.expenseDate, type: r.category, memo: r.memo, account: r.account, amount: p.amount, addedBy: r.createdByName ?? "",
        place: at === COMPANY_BRANCH && p.branch !== COMPANY_BRANCH ? p.branch : "", ...part,
      };
      if (entry.status === "counted") {
        // Listed one by one (the list "already in a bill"), each with where its money already is.
        const one = row(`bank:${r.id}`, branchName, MERGED_OTHER_EXPENSES, r, entry);
        one.bank!.entries.push(entry);
        out.push({ ...one, vendor: r.memo, accountNumber: r.account, amount: entry.amount, notes: entry.reason, receipts: files });
        return;
      }
      const cat = fees ? MERGED_OTHER_EXPENSES : sheetLineOf({ ...r, branch: p.branch });
      const label = fees ? "Car IQ fees" : cat === MERGED_OTHER_EXPENSES ? r.category : "";
      const key = `bank:${branchMatchKey(branchName)}|${r.expenseDate.slice(0, 7)}|${cat}|${label.toLowerCase()}`;
      const g = groups.get(key) ?? { ...row(key, branchName, cat, r, entry), otherLabel: label, vendor: BANK_VENDOR };
      g.bank!.entries.push(entry);
      g.amount = Math.round((g.amount + entry.amount) * 100) / 100;
      g.receipts = [...g.receipts, ...files];
      if (r.createdAt > g.createdAt) g.createdAt = r.createdAt;
      groups.set(key, g);
    };
    const main = { status: place.status, reason: place.reason, byHand: place.byHand, part: false, note: "" };
    if (place.extra) {
      // A Car IQ invoice: the swipes already here stay one row; the rest goes to each branch, the fees to Company.
      const rest = Math.round((r.amount - place.extra.reduce((s, x) => s + x.amount, 0)) * 100) / 100;
      const part = place.status === "counted";
      const whole = place.extra.length > 1 || rest ? r.amount : null;
      if (rest) put({ ...r, amount: rest }, { ...main, whole });
      for (const x of place.extra) {
        const note = x.fees ? "fees less rebates" : `${x.swipes} swipe${x.swipes === 1 ? "" : "s"} not in CarIQ Transactions`;
        put({ ...r, branch: x.branch, amount: x.amount }, { ...main, status: "added", reason: part ? `Car IQ ${note}` : "", whole, part, note }, x.fees);
      }
      continue;
    }
    // Split by branch only when it counts; an entry left out stays one row.
    const parts = place.status === "added" ? partsOf(r) : [r];
    for (const p of parts) put(p, { ...main, whole: parts.length > 1 ? r.amount : null });
  }
  for (const g of groups.values()) {
    const list = g.bank!.entries.sort((a, b) => b.date.localeCompare(a.date) || b.amount - a.amount);
    g.accountNumber = Array.from(new Set(list.map((x) => x.account).filter(Boolean))).sort().join(", ");
    g.createdByName = Array.from(new Set(list.map((x) => x.addedBy).filter(Boolean))).join(", ") || null;
    g.notes = memoSummary(list);
    out.push(g);
  }
  return out;
}
