/**
 * Overall Expenses ← Expense Records, automatically: every Expense Record not in a
 * bill yet (Hotel, Food / Flash Tech Allowance, Car Rental, Gas, Office Supplies, and
 * the rest under "Other — Employee requests"; a request the employee sent, once it's approved) is saved into Branch Bills — one bill per
 * branch × month × line, Flash Tech trips under their destination branch
 * (lib/branchAutoFill.ts → planExpenseRecordSync). A request edited, rejected or
 * deleted afterwards is followed (planRecordChanges).
 *
 * The first time in a browser (`follow` false) it only adds new records, as before,
 * and hands back what following would change — nothing of that is saved until
 * Accounting applies it on the page.
 *
 * Runs when Accounting opens the page. It reads the bills fresh right before planning,
 * and a record already in a bill (its id on a line) is never added twice — so running
 * it again, or on two screens, only picks up what's new.
 */

import { getCompanyExpenses, getExistingExpenseIds, isSelfFiledExpense, recordTabOf } from "./expenses";
import { getCompanyUsers } from "./users";
import { addBranchExpense, appendBranchExpenseLines, deleteBranchExpense, getBranchExpenses } from "./branchExpenses";
import { getCompanyFlashTechTrips } from "./flashTechTrips";
import type { BranchExpense } from "@/lib/branchExpenses";
import {
  EXPENSE_RECORDS_VENDOR,
  REQUESTS_LABEL,
  autoFillNote,
  planExpenseRecordSync,
  planRecordChanges,
  toBillLine,
  usedRecordIds,
  type AutoFillRecord,
  type RecordChange,
  type RecordChangePlan,
  type SyncGroup,
  type SyncPlan,
  type TripWindow,
} from "@/lib/branchAutoFill";

/** Everything on file, as the plans need it. */
async function loadRecords(): Promise<{ records: AutoFillRecord[]; trips: TripWindow[] }> {
  const [expenses, users, tripRows] = await Promise.all([getCompanyExpenses(), getCompanyUsers(), getCompanyFlashTechTrips().catch(() => [])]);
  // Reimbursements sent during a Flash Tech trip are charged to the trip's destination (matched by dates).
  const trips: TripWindow[] = tripRows
    .filter((t) => t.technicianProfileId)
    .map((t) => ({ profileId: t.technicianProfileId!, origin: t.originLocation, destination: t.destinationLocation, start: t.startDate, end: t.endDate }));
  const byId = new Map(users.map((u) => [u.id, u]));
  const records = expenses.map((e): AutoFillRecord => {
    const p = byId.get(e.profileId);
    return {
      id: e.id, category: e.category, reimbursementType: e.reimbursementType, otherText: e.reimbursementOther, status: e.status, selfFiled: isSelfFiledExpense(e), expenseDate: e.expenseDate,
      amount: e.amount, branch: p?.assigned_branch || "", destination: e.toLocation, person: p?.display_name || p?.email || "Unknown",
      description: e.description || "", fromLocation: e.fromLocation, toLocation: e.toLocation, pickupDate: e.pickupDate, returnDate: e.returnDate,
      flashTechTripId: e.flashTechTripId,
      profileId: e.profileId,
      recordTab: recordTabOf(e),
    };
  });
  return { records, trips };
}

const NOTHING: Omit<RecordChangePlan, "after"> = { changes: [], updates: [], remove: [], byHand: [] };
/** What following edits and deletions would change. Deleted = not in the list AND confirmed gone by a direct read. */
async function planFollow(existing: BranchExpense[], records: AutoFillRecord[], trips: TripWindow[], knownBranches: string[]): Promise<RecordChangePlan> {
  // Nothing loaded: an error, not "everyone's requests were deleted".
  if (!records.length) return { ...NOTHING, after: existing };
  const have = new Set(records.map((r) => r.id));
  const gone = [...usedRecordIds(existing.filter((b) => !/mileage|payroll/.test(b.category)))].filter((id) => !have.has(id));
  const still = gone.length ? await getExistingExpenseIds(gone) : new Set<string>();
  return planRecordChanges(records, existing, knownBranches, trips, new Set(gone.filter((id) => !still.has(id))));
}

async function saveFollow(plan: RecordChangePlan): Promise<number> {
  for (const u of plan.updates) await appendBranchExpenseLines(u.billId, u.amount, u.lineItems, u.notes);
  for (const id of plan.remove) await deleteBranchExpense(id);
  return plan.updates.length + plan.remove.length;
}

async function saveExpenseRecordSync(plan: SyncPlan, existing: Pick<BranchExpense, "id" | "amount" | "lineItems">[]): Promise<number> {
  let done = 0;
  for (const g of plan.create) {
    await addBranchExpense({
      branch: g.branch, category: g.category, otherLabel: g.category === "other" ? REQUESTS_LABEL : "", vendor: EXPENSE_RECORDS_VENDOR, amount: g.total,
      expenseDate: `${g.month}-01`, periodStart: null, periodEnd: null, notes: autoFillNote(g), receipts: [],
    }, g.records.map(toBillLine));
    done++;
  }
  for (const g of plan.append) {
    const bill = existing.find((b) => b.id === g.billId);
    if (!bill) continue;
    const lines = [...bill.lineItems, ...g.records.map(toBillLine)];
    const records = lines.filter((l) => l.sourceId).length;
    await appendBranchExpenseLines(g.billId, bill.amount + g.total, lines, autoFillNote({ records: new Array(records) }));
    done++;
  }
  return done;
}

export interface AutoSyncResult {
  /** Bills made or added to this time. */
  saved: number;
  /** Records added this time. */
  records: number;
  /** Saved amounts corrected because their request was edited, rejected, deleted or moved. */
  followed: number;
  /** Waiting for Accounting's Apply; null = nothing waiting. */
  preview: FollowPreview | null;
  /** The bill's amount was corrected by hand and no longer matches its requests — left as it is. */
  byHand: RecordChangePlan["byHand"];
  /** Left alone: the line was typed in by hand for that branch and month. */
  manual: SyncPlan["manual"];
  /** Can't be placed: destination / branch isn't a branch. */
  stray: SyncPlan["stray"];
  /** Requests not approved yet, so not in the total. */
  waiting: SyncPlan["waiting"];
}

/** What following the requests would change, before it's saved. */
export interface FollowPreview {
  changes: RecordChange[];
  /** Requests that were never added: types with no line of their own (Other, Travel, Meals). */
  added: SyncGroup[];
}

/** Fresh bills → plan → save. */
export async function autoSyncExpenseRecords(knownBranches: string[], follow: boolean): Promise<AutoSyncResult> {
  const [existing, { records, trips }] = await Promise.all([getBranchExpenses(), loadRecords()]);
  const changes = await planFollow(existing, records, trips, knownBranches);
  const all = planExpenseRecordSync(records, changes.after, knownBranches, trips, true);
  // Not followed yet: what it would change, minus what's added anyway.
  const added = follow ? [] : [...all.create, ...all.append].filter((g) => g.category === "other" || g.records.some((r) => r.category === "Travel" || r.category === "Meals"));
  const waiting = !follow && (changes.changes.length > 0 || added.length > 0);
  let saved = 0;
  if (!waiting) saved += await saveFollow(changes);
  const bills = waiting ? existing : changes.after;
  const plan = waiting ? planExpenseRecordSync(records, existing, knownBranches, trips) : all;
  saved += await saveExpenseRecordSync(plan, bills as BranchExpense[]);
  return {
    saved,
    records: [...plan.create, ...plan.append].reduce((s, g) => s + g.records.length, 0),
    followed: waiting ? 0 : changes.changes.length,
    preview: waiting ? { changes: changes.changes, added } : null,
    manual: plan.manual,
    stray: plan.stray,
    waiting: plan.waiting,
    byHand: changes.byHand,
  };
}
