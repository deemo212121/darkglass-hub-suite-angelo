/**
 * Other Expenses → Add branch expenses → "Auto-fill from AHS": the sheet
 * lines AHS already has the numbers for, taken from Expense Records for one
 * branch and month:
 *
 *   Flash Tech Travel / Lodging  ← Hotel
 *   Flash Tech Food Reimbursement ← Reimbursement Food / Flash Tech Allowance
 *   Rental Car                   ← Car Rental
 *   Gas                          ← Reimbursement Gas (employee paid, paid back)
 *   Equipment / Office Supplies  ← Office Supply / Supplies
 *
 * A record counts in the month of its date (the same date Expense Records
 * filters on), under the branch it was spent for: a Flash Tech trip's
 * destination branch (the tech was covering it), else the employee's branch. Rejected and $0.00 records are
 * left out, and so is a request the employee sent until it's approved. Hotels and rentals Accounting or a
 * Flash Tech trip booked count right away: nobody approves those, they stay Pending for good.
 *
 * No double counting: every record pulled is saved with the bill (its id in
 * the bill's line items), and a record already in a saved bill is skipped.
 * Pure — the form loads the records and hands them in.
 */

import type { BranchExpenseCategory, BranchExpenseLine } from "./branchExpenses";
import { BRANCH_ABBREV } from "./branchDisplay";
import { branchMatchKey } from "./branchName";

export type AutoFillCategory = Extract<BranchExpenseCategory, "travel_lodging" | "food" | "rental_car" | "gas" | "equipment_supplies">;
export const AUTO_FILL_CATEGORIES: AutoFillCategory[] = ["travel_lodging", "food", "rental_car", "gas", "equipment_supplies"];

export interface AutoFillRecord {
  id: string;
  /** Expense Records category: "Hotel", "Car Rental", "Reimbursement Form" … */
  category: string;
  /** Reimbursement Form type: "Gas", "Food", "Flash Tech Allowance", "Other". */
  reimbursementType: string | null;
  status: string;
  /** Sent by the employee themselves (isSelfFiledExpense), so it only counts once approved. */
  selfFiled?: boolean;
  /** "YYYY-MM-DD" */
  expenseDate: string;
  amount: number;
  /** The employee's own branch. */
  branch: string;
  /** Flash Tech trip destination (Destination Branch) — the branch the money is charged to when set. */
  destination?: string | null;
  person: string;
  description: string;
  fromLocation: string | null;
  toLocation: string | null;
  pickupDate: string | null;
  returnDate: string | null;
  /** The Flash Tech trip it came from, if any — so a record that can't be placed links to the trip to fix. */
  flashTechTripId?: string | null;
  /** The Expenses tab that lists it — where "Edit" jumps to. */
  recordTab?: "flashTech" | "employeeRequests";
  /** Type "Other": the employee's own words ("Parking"). */
  otherText?: string | null;
  /** The employee — to find their Flash Tech trips. */
  profileId?: string;
  /** Set by the sync when the branch came from a Flash Tech trip the dates fall in ("Trip Columbus → Savannah, Nov 8 – Nov 14"). */
  tripNote?: string;
}

/** A Flash Tech trip, as the sync needs it. */
export interface TripWindow {
  profileId: string;
  origin: string;
  destination: string;
  /** "YYYY-MM-DD" */
  start: string;
  end: string;
}

/** "11/8", "11/14/26", "2026-11-08" → "YYYY-MM-DD" (year from `ref` when not typed; a date far after `ref` is last year's). */
export function looseDate(text: string | null | undefined, ref: string): string | null {
  const t = (text ?? "").trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(t)) return t;
  const m = /^(\d{1,2})[/-](\d{1,2})(?:[/-](\d{2,4}))?$/.exec(t);
  if (!m) return null;
  const mo = Number(m[1]);
  const d = Number(m[2]);
  if (mo < 1 || mo > 12 || d < 1 || d > 31) return null;
  let y = m[3] ? Number(m[3].length === 2 ? `20${m[3]}` : m[3]) : Number(ref.slice(0, 4));
  const iso = (yy: number) => `${yy}-${String(mo).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
  if (!m[3] && iso(y) > ref && Number(iso(y).slice(5, 7)) - Number(ref.slice(5, 7)) > 6) y -= 1;
  return iso(y);
}

const DAY = 86400000;
const dayNum = (ymd: string) => Date.UTC(Number(ymd.slice(0, 4)), Number(ymd.slice(5, 7)) - 1, Number(ymd.slice(8, 10))) / DAY;
const short = (ymd: string) => new Date(dayNum(ymd) * DAY).toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "UTC" });

/** The days a record covers: the dates typed in From / To (employees put "11/8" → "11/14" there), else its own date. */
export function recordDays(r: Pick<AutoFillRecord, "expenseDate" | "fromLocation" | "toLocation">): { start: string; end: string } {
  const a = looseDate(r.fromLocation, r.expenseDate);
  const b = looseDate(r.toLocation, r.expenseDate);
  if (a && b) return a <= b ? { start: a, end: b } : { start: b, end: a };
  const one = a ?? b ?? r.expenseDate;
  return { start: one, end: one };
}

/**
 * The Flash Tech trip a reimbursement belongs to: the employee's trip whose dates
 * overlap the record's days the most (and whose destination is a branch). null when
 * none overlaps, or two different destinations overlap equally (can't tell).
 */
export function tripFor(
  r: Pick<AutoFillRecord, "profileId" | "expenseDate" | "fromLocation" | "toLocation">,
  trips: TripWindow[],
  knownBranches: string[],
): { branch: string; trip: TripWindow } | null {
  if (!r.profileId) return null;
  const days = recordDays(r);
  let best: { branch: string; trip: TripWindow; overlap: number } | null = null;
  let tie = false;
  for (const t of trips) {
    if (t.profileId !== r.profileId || !t.start) continue;
    const overlap = Math.min(dayNum(days.end), dayNum(t.end || t.start)) - Math.max(dayNum(days.start), dayNum(t.start)) + 1;
    if (overlap < 1) continue;
    const branch = matchBranch(t.destination, knownBranches);
    if (!branch) continue;
    if (!best || overlap > best.overlap) { best = { branch, trip: t, overlap }; tie = false; }
    else if (overlap === best.overlap && branch !== best.branch) tie = true;
  }
  return best && !tie ? { branch: best.branch, trip: best.trip } : null;
}

const isDateText = (s: string | null | undefined) => !!s && /^\d{1,2}[/-]\d{1,2}([/-]\d{2,4})?$/.test(s.trim());

/** "Jackson, MS" / "Jackson,MS" / "jackson ms" → "jacksonms" — spacing, commas and case never matter. */
export const branchKey = (name: string) => branchMatchKey(name);

function editDistance(a: string, b: string): number {
  const row = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    let prev = row[0];
    row[0] = i;
    for (let j = 1; j <= b.length; j++) {
      const cur = row[j];
      row[j] = Math.min(row[j] + 1, row[j - 1] + 1, prev + (a[i - 1] === b[j - 1] ? 0 : 1));
      prev = cur;
    }
  }
  return row[b.length];
}

/**
 * The branch a typed name means: same letters ignoring spacing / commas / case
 * ("Jackson, MS" = "Jackson,MS"), else one clear near-miss typo ("Talahasse" →
 * Tallahassee, "Hunstville" → Huntsville — up to 2 letters off, names of 6+
 * letters, and only when no other branch is as close). null when it isn't one.
 */
export function matchBranch(name: string | null | undefined, knownBranches: string[]): string | null {
  const key = branchKey(name ?? "");
  if (!key) return null;
  const exact = knownBranches.find((b) => branchKey(b) === key);
  if (exact) return exact;
  // The company's branch codes (Parts pages' table): "SV" = Savannah, "WM" = Wilmington, "JS" = Jackson, MS…
  const coded = Object.entries(BRANCH_ABBREV).find(([, code]) => code.toLowerCase() === key);
  if (coded) return knownBranches.find((b) => branchKey(b) === branchKey(coded[0])) ?? null;
  if (key.length < 6) return null;
  let best: string | null = null;
  let bestD = 3;
  let tie = false;
  for (const b of knownBranches) {
    const d = editDistance(key, branchKey(b));
    if (d < bestD) { best = b; bestD = d; tie = false; }
    else if (d === bestD) tie = true;
  }
  return best && !tie ? best : null;
}

/** Why a record can't be placed — shown next to it in What's new → Can't place. */
export function strayReason(r: Pick<AutoFillRecord, "branch" | "destination">): { field: "destination" | "branch"; text: string } {
  const dest = r.destination?.trim();
  if (dest) {
    if (/^\d{1,2}[/-]\d{1,2}([/-]\d{2,4})?$/.test(dest)) return { field: "destination", text: `Destination is a date ("${dest}"), not a branch` };
    return { field: "destination", text: `Destination "${dest}" isn't one of our branches` };
  }
  if (!r.branch?.trim()) return { field: "branch", text: "No destination, and the employee has no branch" };
  return { field: "branch", text: `Employee's branch "${r.branch}" isn't one of our branches` };
}

/** The branch a record's money goes to: the trip's destination, else the employee's branch. */
export const chargedBranchOf = (r: Pick<AutoFillRecord, "branch" | "destination">) => r.destination?.trim() || r.branch;

/** Which sheet line an Expense Record belongs on, if any. */
export function autoFillCategoryOf(r: Pick<AutoFillRecord, "category" | "reimbursementType">): AutoFillCategory | null {
  if (r.category === "Hotel") return "travel_lodging";
  if (r.category === "Car Rental") return "rental_car";
  if (r.category === "Office Supply" || r.category === "Supplies") return "equipment_supplies";
  if (r.reimbursementType === "Gas") return "gas";
  if (r.reimbursementType === "Food" || r.reimbursementType === "Flash Tech Allowance") return "food";
  return null;
}

/** What the sync can put a record on: a sheet line, or "other" (under REQUESTS_LABEL). */
export type SyncCategory = AutoFillCategory | "other";
/** The name of the "Other" bill that holds a branch's requests with no line of their own (parking, tools…). */
export const REQUESTS_LABEL = "Employee requests";
/** Every Expense Record has a place: its sheet line, else "other" — also the old Travel / Meals / Other types. */
export function syncCategoryOf(r: Pick<AutoFillRecord, "category" | "reimbursementType">): SyncCategory {
  return autoFillCategoryOf(r) ?? (r.category === "Travel" ? "travel_lodging" : r.category === "Meals" ? "food" : "other");
}

export interface AutoFillLine {
  total: number;
  records: AutoFillRecord[];
  /** Requests left out because they aren't approved yet. */
  waiting: number;
  /** Records skipped because a saved bill already has them. */
  alreadyUsed: number;
}

const cents = (n: number) => Math.round(n * 100) / 100;
/** A request the employee sent that nobody approved yet. Booked hotels and rentals are Pending too, but there's nothing to approve. */
export const isUnapproved = (r: Pick<AutoFillRecord, "status" | "selfFiled">) => r.status === "Pending" && !!r.selfFiled;
const same = (a: string, b: string) => branchKey(a) === branchKey(b);

/** The four lines for one branch and month ("2026-11"); `usedIds` = records already in a saved bill. */
export function buildAutoFill(
  records: AutoFillRecord[],
  branch: string,
  month: string,
  usedIds: Set<string>,
): Record<AutoFillCategory, AutoFillLine> {
  const empty = (): AutoFillLine => ({ total: 0, records: [], waiting: 0, alreadyUsed: 0 });
  const out: Record<AutoFillCategory, AutoFillLine> = { travel_lodging: empty(), food: empty(), rental_car: empty(), gas: empty(), equipment_supplies: empty() };
  for (const r of records) {
    const cat = autoFillCategoryOf(r);
    if (!cat || r.status === "Rejected" || !(r.amount > 0)) continue;
    if (!same(chargedBranchOf(r), branch) || (r.expenseDate || "").slice(0, 7) !== month) continue;
    const line = out[cat];
    if (usedIds.has(r.id)) { line.alreadyUsed++; continue; }
    if (isUnapproved(r)) { line.waiting++; continue; }
    line.records.push(r);
    line.total = cents(line.total + r.amount);
  }
  for (const c of AUTO_FILL_CATEGORIES) out[c].records.sort((a, b) => a.expenseDate.localeCompare(b.expenseDate) || a.person.localeCompare(b.person));
  return out;
}

/** Every Expense Record id already pulled into a saved bill. */
export function usedRecordIds(bills: { lineItems: BranchExpenseLine[] }[]): Set<string> {
  const ids = new Set<string>();
  for (const b of bills) for (const l of b.lineItems) if (l.sourceId) ids.add(l.sourceId);
  return ids;
}

const typeText = (r: AutoFillRecord) =>
  r.reimbursementType === "Other" && r.otherText?.trim() ? `Other — ${r.otherText.trim()}`
  : r.category === "Reimbursement Form" || r.reimbursementType ? (r.reimbursementType === "Flash Tech Allowance" ? "Flash Tech Allowance" : r.reimbursementType || r.category) : r.category;

/** A pulled record as one line of the bill — shown when the branch is opened in Branch Bills. */
export function toBillLine(r: AutoFillRecord): BranchExpenseLine {
  const where = r.tripNote || (r.fromLocation || r.toLocation ? [r.fromLocation, r.toLocation].filter(Boolean).join(" → ") : "");
  const dates = r.pickupDate || r.returnDate ? `${r.pickupDate ?? "…"} – ${r.returnDate ?? "…"}` : "";
  return {
    date: r.expenseDate,
    time: "",
    driver: r.person,
    vehicle: "",
    service: typeText(r),
    merchant: r.description,
    address: [where, dates].filter(Boolean).join(" · "),
    amount: r.amount,
    sourceId: r.id,
  };
}

/** Bills made from Expense Records carry this as their vendor. */
export const EXPENSE_RECORDS_VENDOR = "AHS Expense Records";

/** Lines saved before unapproved requests were left out say "Hotel (pending)"; what's in a bill now never is. */
const PENDING_TEXT = / \((?:\d+ )?pending\)$/;
/** A bill as shown: without that old text (the saved one is left as it is). */
export function withoutPendingText<B extends { vendor: string; notes: string; lineItems: BranchExpenseLine[] }>(b: B): B {
  if (b.vendor !== EXPENSE_RECORDS_VENDOR) return b;
  return { ...b, notes: b.notes.replace(PENDING_TEXT, ""), lineItems: b.lineItems.map((l) => (PENDING_TEXT.test(l.service) ? { ...l, service: l.service.replace(PENDING_TEXT, "") } : l)) };
}

export interface SyncGroup {
  branch: string;
  /** "2026-11" */
  month: string;
  category: SyncCategory;
  records: AutoFillRecord[];
  total: number;
}

/** A request left out of the total until it's approved. */
export interface WaitingRequest { id: string; date: string; amount: number; branch: string; category: SyncCategory }

export interface SyncPlan {
  /** New bills to save — one per branch × month × line. */
  create: SyncGroup[];
  /** New records for a bill that came from Expense Records before — added to that bill. */
  append: (SyncGroup & { billId: string; billAmount: number })[];
  /** Branch × month × line already typed in by hand — left alone so it isn't counted twice. */
  manual: (SyncGroup & { billAmounts: number[] })[];
  /** Trip records whose destination isn't a branch — can't be placed. */
  stray: AutoFillRecord[];
  /** Not approved yet, so not in any bill. */
  waiting: WaitingRequest[];
}

type SyncBill = { id: string; branch: string; category: string; expenseDate: string; amount: number; vendor: string; lineItems: BranchExpenseLine[]; receipts?: unknown[] };

/**
 * The branch that pays for a record, and how it was found; null = can't be placed.
 *  1. "typed": a destination typed that is a branch (or a branch code / near-miss) → that branch;
 *  2. "trip": a Flash Tech trip of the employee's that the record's days fall in → the trip's destination
 *     (Food / Gas sent with "11/8" → "11/14" in From / To while on a trip);
 *  3. "home": nothing real was typed (empty or a date) → the employee's own branch.
 */
function placeRecord(r: AutoFillRecord, knownBranches: string[], trips: TripWindow[]): { branch: string; by: "typed" | "trip" | "home"; record: AutoFillRecord } | null {
  if (r.flashTechTripId) {
    const branch = matchBranch(chargedBranchOf(r), knownBranches);
    return branch ? { branch, by: r.destination?.trim() ? "typed" : "home", record: r } : null;
  }
  const typed = matchBranch(r.destination, knownBranches);
  if (typed) return { branch: typed, by: "typed", record: r };
  const hit = tripFor(r, trips, knownBranches);
  if (hit) return { branch: hit.branch, by: "trip", record: { ...r, tripNote: `Flash Tech trip ${hit.trip.origin || "?"} → ${hit.trip.destination}, ${short(hit.trip.start)} – ${short(hit.trip.end || hit.trip.start)}` } };
  if (r.destination?.trim() && !isDateText(r.destination)) return null;
  const home = matchBranch(r.branch, knownBranches);
  return home ? { branch: home, by: "home", record: r } : null;
}

/** Rejected and $0.00 records aren't an expense, and a request isn't one until it's approved. */
const counts = (r: AutoFillRecord) => r.status !== "Rejected" && !isUnapproved(r) && r.amount > 0 && !!r.expenseDate;

/**
 * Every Expense Record not in a bill yet, grouped by the branch it's charged
 * to, its month and its sheet line — what "Sync Expense Records" saves into
 * Other Expenses. Records already in a bill are skipped, so running it again
 * only picks up what's new. A branch × month × line that someone typed in by
 * hand is left alone (and listed) instead of being counted twice.
 * `everything`: also the types with no sheet line of their own (syncCategoryOf).
 */
export function planExpenseRecordSync(records: AutoFillRecord[], bills: SyncBill[], knownBranches: string[], trips: TripWindow[] = [], everything = false): SyncPlan {
  const used = usedRecordIds(bills);
  const groups = new Map<string, SyncGroup>();
  const stray: AutoFillRecord[] = [];
  const waiting: WaitingRequest[] = [];
  for (const rec of records) {
    if (isUnapproved(rec) && rec.amount > 0 && rec.expenseDate && !used.has(rec.id))
      waiting.push({ id: rec.id, date: rec.expenseDate, amount: rec.amount, branch: placeRecord(rec, knownBranches, trips)?.branch ?? rec.branch, category: syncCategoryOf(rec) });
    const category = everything ? syncCategoryOf(rec) : autoFillCategoryOf(rec);
    if (!category || !counts(rec) || used.has(rec.id)) continue;
    const place = placeRecord(rec, knownBranches, trips);
    if (!place) { stray.push(rec); continue; }
    const { branch, record: r } = place;
    const month = r.expenseDate.slice(0, 7);
    const key = `${branch}|${month}|${category}`;
    const g = groups.get(key) ?? { branch, month, category, records: [], total: 0 };
    g.records.push(r);
    g.total = cents(g.total + r.amount);
    groups.set(key, g);
  }
  const plan: SyncPlan = { create: [], append: [], manual: [], stray, waiting };
  for (const g of groups.values()) {
    g.records.sort((a, b) => a.expenseDate.localeCompare(b.expenseDate) || a.person.localeCompare(b.person));
    const same = bills.filter((b) => b.category === g.category && b.expenseDate.slice(0, 7) === g.month && branchKey(b.branch) === branchKey(g.branch));
    const synced = same.find((b) => b.vendor === EXPENSE_RECORDS_VENDOR);
    // "Other" bills typed by hand are each their own thing (pest control…), never these requests.
    if (g.category === "other" && !synced) { plan.create.push(g); continue; }
    if (synced) plan.append.push({ ...g, billId: synced.id, billAmount: synced.amount });
    else if (same.length) plan.manual.push({ ...g, billAmounts: same.map((b) => b.amount) });
    else plan.create.push(g);
  }
  const lineOrder = (c: SyncCategory) => [...AUTO_FILL_CATEGORIES, "other"].indexOf(c);
  const order = (a: SyncGroup, b: SyncGroup) => a.month.localeCompare(b.month) || a.branch.localeCompare(b.branch) || lineOrder(a.category) - lineOrder(b.category);
  plan.create.sort(order);
  plan.append.sort(order);
  plan.manual.sort(order);
  return plan;
}

/** One saved amount that no longer matches its request. */
export interface RecordChange {
  billId: string;
  branch: string;
  /** "2026-11" */
  month: string;
  category: string;
  person: string;
  /** The line as saved ("Hotel"). */
  type: string;
  date: string;
  from: number;
  /** 0 when it's taken out of this bill. */
  to: number;
  /** "unapproved": copied in before its approval, or the approval was undone. */
  why: "edited" | "rejected" | "deleted" | "moved" | "unapproved";
  /** Moved: where it's counted now ("Savannah · Nov 2026 · Rental Car" parts). */
  movedTo?: { branch: string; month: string; category: string };
}
export interface RecordUpdate { billId: string; amount: number; lineItems: BranchExpenseLine[]; notes: string }
export interface RecordChangePlan {
  /** What changes in money, for the list shown before it's saved. */
  changes: RecordChange[];
  /** Bills to save (also when only a status or a description changed). */
  updates: RecordUpdate[];
  /** Bills with nothing left in them and no file — removed. */
  remove: string[];
  /** The amount was corrected by hand on the bill, so it's left alone: the bill says one thing, its requests another. */
  byHand: { billId: string; branch: string; month: string; category: SyncCategory; billAmount: number; recordsTotal: number; records: number }[];
  /** The bills as they'll be, for planExpenseRecordSync to place what moved. */
  after: SyncBill[];
}

/**
 * The requests already copied into bills, checked against what they say now: an edited amount is updated, a rejected or
 * deleted one (or one not approved yet) is taken out, one whose date, type or destination changed is taken out here and placed again by the sync.
 *
 * `deleted` = the ids confirmed gone. A record that's only missing from `records` (a failed or partial load) is never
 * touched. An employee who changed branch doesn't move old requests: they stay where they were charged.
 */
export function planRecordChanges(records: AutoFillRecord[], bills: SyncBill[], knownBranches: string[], trips: TripWindow[], deleted: Set<string>): RecordChangePlan {
  const byId = new Map(records.map((r) => [r.id, r]));
  const plan: RecordChangePlan = { changes: [], updates: [], remove: [], byHand: [], after: [] };
  const sumOf = (lines: BranchExpenseLine[]) => cents(lines.reduce((s, l) => s + (Number(l.amount) || 0), 0));
  const text = (l: BranchExpenseLine) => [l.date, l.driver, l.service.replace(PENDING_TEXT, ""), l.merchant, l.address, l.amount.toFixed(2)].join("|");
  for (const b of bills) {
    const mine = (AUTO_FILL_CATEGORIES as string[]).includes(b.category) || b.category === "other";
    if (!mine || !b.lineItems.some((l) => l.sourceId)) { plan.after.push(b); continue; }
    const month = b.expenseDate.slice(0, 7);
    const changes: RecordChange[] = [];
    const lines: BranchExpenseLine[] = [];
    let touched = false;
    for (const l of b.lineItems) {
      const r = l.sourceId ? byId.get(l.sourceId) : undefined;
      const change = (to: number, why: RecordChange["why"], movedTo?: RecordChange["movedTo"]) =>
        changes.push({ billId: b.id, branch: b.branch, month, category: b.category, person: l.driver, type: l.service.replace(PENDING_TEXT, ""), date: l.date, from: l.amount, to, why, ...(movedTo ? { movedTo } : {}) });
      if (!l.sourceId || (!r && !deleted.has(l.sourceId))) { lines.push(l); continue; }
      if (!r) { change(0, "deleted"); continue; }
      if (!counts(r)) { change(0, r.status === "Rejected" ? "rejected" : isUnapproved(r) ? "unapproved" : "edited"); continue; }
      const place = placeRecord(r, knownBranches, trips);
      const category = syncCategoryOf(r);
      const otherBranch = !!place && place.by !== "home" && branchKey(place.branch) !== branchKey(b.branch);
      if (place && (category !== b.category || r.expenseDate.slice(0, 7) !== month || otherBranch)) {
        change(0, "moved", { branch: place.branch, month: r.expenseDate.slice(0, 7), category });
        continue;
      }
      // A trip note stays as it was when the trip can't be told any more.
      const next = toBillLine(place?.record ?? r);
      const line = place?.by === "home" && / → /.test(l.address) && !next.address ? { ...next, address: l.address } : next;
      if (Math.abs(line.amount - l.amount) >= 0.005) change(line.amount, "edited");
      else if (text(line) !== text(l)) touched = true;
      lines.push(text(line) === text(l) ? l : line);
    }
    if (!changes.length && !touched) { plan.after.push(b); continue; }
    const [was, now] = [sumOf(b.lineItems), sumOf(lines)];
    const typedOver = Math.abs(b.amount - was) >= 0.005;
    if (typedOver && Math.abs(b.amount - now) >= 0.005) {
      if (changes.length) plan.byHand.push({ billId: b.id, branch: b.branch, month, category: b.category as SyncCategory, billAmount: b.amount, recordsTotal: now, records: lines.length });
      plan.after.push(b);
      continue;
    }
    // Corrected by hand to what the requests say now: only its lines are behind, the amount doesn't change.
    if (!typedOver) plan.changes.push(...changes);
    if (!lines.length && !b.receipts?.length) { plan.remove.push(b.id); continue; }
    const notes = autoFillNote({ records: new Array(lines.filter((l) => l.sourceId).length) });
    plan.updates.push({ billId: b.id, amount: now, lineItems: lines, notes });
    plan.after.push({ ...b, amount: now, lineItems: lines });
  }
  return plan;
}

/** The line's note: "From AHS Expense Records: 4 records". */
export function autoFillNote(line: Pick<AutoFillLine, "records">): string {
  const n = line.records.length;
  return `From AHS Expense Records: ${n} record${n === 1 ? "" : "s"}`;
}
