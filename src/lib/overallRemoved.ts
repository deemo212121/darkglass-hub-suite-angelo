/**
 * Overall Expenses: duplicates Accounting took out of the total with "Remove" (migration 0529's overall_expense_removed).
 *
 * Nothing is deleted. The bills, the requests and payroll stay as saved, and the syncs don't know about it; the page just
 * doesn't count that line. Each removal names its other copy (`twin`): the line only stays out while that copy is still
 * counted and the amount is still the same. If the other one is deleted or the amount is corrected, it counts again, so a
 * removal can never make real money disappear. Pure — the page loads the rows and hands them in.
 */
import type { BranchExpense } from "./branchExpenses";

export interface TakeOut {
  /** The line or bill to leave out. */
  key: string;
  /** The copy that stays: another line or bill, or "entry:<id>" for an Other Expenses entry. */
  twin: string;
  amount: number;
}
export interface RemovedLine extends TakeOut {
  /** What it was, for the list of removed ones. */
  label: string;
  by: string;
  /** ISO time */
  at: string;
}

type Bill = Pick<BranchExpense, "id" | "amount" | "lineItems">;
const cents = (n: number) => Math.round((Number(n) || 0) * 100) / 100;

export const billKey = (b: Pick<Bill, "id">) => `bill:${b.id}`;
export const entryKey = (id: string) => `entry:${id}`;
/** A request, a trip or a person's pay, wherever it's saved. */
export const sourceKey = (sourceId: string) => `src:${sourceId}`;
/** Each line of a bill by what's on it (two equal lines: #1, #2), so it stays the same when the bill is saved again. */
export function lineKeys(b: Bill): string[] {
  const seen = new Map<string, number>();
  return b.lineItems.map((l) => {
    const core = l.sourceId || [l.driver, l.date, l.time, l.merchant, cents(l.amount).toFixed(2)].map((x) => String(x ?? "").trim().toLowerCase()).join("~");
    const n = (seen.get(core) ?? 0) + 1;
    seen.set(core, n);
    return `line:${b.id}|${core}#${n}`;
  });
}

/** `hasEntry`: that Other Expenses entry is still there and counted. */
export function takeOutRemoved<B extends Bill>(bills: B[], removed: RemovedLine[], hasEntry: (id: string) => boolean): { bills: (B & { takenOut?: { n: number; amount: number } })[]; active: RemovedLine[] } {
  if (!removed.length) return { bills, active: [] };
  /** `line` = its place in the bill; -1 = the whole bill. */
  interface Ref { bill: number; line: number; amount: number }
  const at = new Map<string, Ref>();
  const put = (key: string, ref: Ref) => { if (!at.has(key)) at.set(key, ref); };
  bills.forEach((b, bill) => {
    put(billKey(b), { bill, line: -1, amount: b.amount });
    const keys = lineKeys(b);
    b.lineItems.forEach((l, line) => {
      const ref = { bill, line, amount: Number(l.amount) || 0 };
      put(keys[line], ref);
      if (l.sourceId) put(sourceKey(l.sourceId), ref);
    });
  });
  const gone = new Set<string>();
  const isOut = (r: Pick<Ref, "bill" | "line">) => gone.has(`${r.bill}|-1`) || gone.has(`${r.bill}|${r.line}`);
  const active: RemovedLine[] = [];
  for (const r of [...removed].sort((a, b) => a.at.localeCompare(b.at) || a.key.localeCompare(b.key))) {
    const ref = at.get(r.key);
    if (!ref || isOut(ref) || Math.abs(ref.amount - r.amount) >= 0.005) continue;
    if (r.twin.startsWith("entry:")) { if (!hasEntry(r.twin.slice(6))) continue; }
    else {
      const twin = at.get(r.twin);
      if (!twin || isOut(twin) || twin === ref || (ref.line < 0 && twin.bill === ref.bill)) continue;
    }
    gone.add(`${ref.bill}|${ref.line}`);
    active.push(r);
  }
  const out = bills.flatMap((b, bill) => {
    if (isOut({ bill, line: -1 })) return [];
    const stays = b.lineItems.filter((_, line) => !isOut({ bill, line }));
    const n = b.lineItems.length - stays.length;
    if (!n) return [b];
    const amount = cents(b.lineItems.reduce((s, l, line) => s + (isOut({ bill, line }) ? Number(l.amount) || 0 : 0), 0));
    const left = cents(b.amount - amount);
    if (!stays.length && Math.abs(left) < 0.005) return [];
    return [{ ...b, lineItems: stays, amount: left, takenOut: { n, amount } }];
  });
  return { bills: out, active };
}
