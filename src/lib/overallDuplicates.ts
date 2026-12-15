/**
 * Overall Expenses' duplicate check: is any money in the total twice? Runs by itself when the page opens, over every
 * bill and every Other Expenses entry, whatever dates are picked.
 *
 * An Other Expenses entry that's already in a bill isn't looked for here: placeOtherExpenses leaves it out of the total
 * before this runs. This finds what that can't see — the same thing entered twice on the same side, and the car rental
 * charges it wasn't sure about. It only reports;
 * nothing is removed or changed. Pure — the page loads the rows and hands them in.
 */
import { BRANCH_EXPENSE_LABEL, PAYROLL_CATEGORIES, type BranchExpense } from "./branchExpenses";
import type { CompanyExpense } from "./companyExpenses";
import { branchLabel, branchMatchKey } from "./branchName";
import type { RentalGuess } from "./overallOtherExpenses";
import { billKey, entryKey, lineKeys, sourceKey, type TakeOut } from "./overallRemoved";

type Bill = Pick<BranchExpense, "id" | "branch" | "category" | "otherLabel" | "vendor" | "accountNumber" | "amount" | "expenseDate" | "periodStart" | "periodEnd" | "lineItems">;
type Entry = Pick<CompanyExpense, "id" | "amount" | "expenseDate" | "category" | "branch" | "memo" | "account" | "importSource" | "createdAt" | "overallDecision">;

export type DuplicateKind = "line" | "bill" | "payroll" | "entry" | "request" | "rental";
/** Where an item really comes from: what its Open button goes to. */
export type OpenAt =
  | { at: "request"; id: string }
  /** `pay` = the one payslip (payrollSourceId without "payroll:"); none = the whole pay period. */
  | { at: "payroll"; start: string; end: string; pay?: string; who?: string }
  | { at: "mileage" }
  | { at: "entry"; id: string }
  /** Typed or imported on this page, or made of many records: the bill itself. `records` = how many it's made of. */
  | { at: "bill"; id: string; records: number };
export interface DuplicateItem {
  open: OpenAt;
  billId?: string;
  entryId?: string;
  title: string;
  detail: string;
  amount: number;
  /** What "Remove" leaves out of the total (lib/overallRemoved.ts). An Other Expenses entry has its own Leave out. */
  take?: TakeOut[];
}
/** What was opened, and the copies it goes with, so the opened page can flip between them. */
export interface OpenedPair {
  items: Pick<DuplicateItem, "open" | "title" | "detail" | "amount">[];
  at: number;
}
/** The next copy that can be shown in Expense Records or Other Expenses; -1 = none (a payslip, a typed bill, or the same record). */
export function nextCopy({ items, at }: OpenedPair): number {
  for (let step = 1; step < items.length; step++) {
    const i = (at + step) % items.length;
    const o = items[i].open;
    const now = items[at].open;
    if ((o.at === "request" || o.at === "entry") && !(o.at === now.at && "id" in now && o.id === now.id)) return i;
  }
  return -1;
}
export interface DuplicateGroup {
  /** Stays the same between visits, so "Not a duplicate" is remembered. */
  key: string;
  kind: DuplicateKind;
  why: string;
  items: DuplicateItem[];
  /** How much would be counted twice. */
  extra: number;
  /** What to do about it, when it isn't plain. */
  hint?: string;
}
export interface DuplicateCheck {
  groups: DuplicateGroup[];
  /** How many of each were looked at. */
  bills: number;
  lines: number;
  entries: number;
}

const cents = (n: number) => Math.round((Number(n) || 0) * 100);
const money = (c: number) => Math.round(c) / 100;
const clean = (s: string | null | undefined) => (s ?? "").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
/** The same, or not filled in on one of them. */
const fits = (a: string | null | undefined, b: string | null | undefined) => !clean(a) || !clean(b) || clean(a) === clean(b);
const day = (ymd: string) => new Date(`${ymd.slice(0, 10)}T00:00:00Z`).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric", timeZone: "UTC" });
const month = (ymd: string) => new Date(`${ymd.slice(0, 7)}-01T00:00:00Z`).toLocaleDateString("en-US", { month: "short", year: "numeric", timeZone: "UTC" });
const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;

const titleOf = (b: Bill) => `${branchLabel(b.branch)} · ${BRANCH_EXPENSE_LABEL[b.category] ?? b.category} · ${month(b.expenseDate)}`;
const periodOf = (b: Bill) => (b.periodStart && b.periodEnd ? `${day(b.periodStart)} – ${day(b.periodEnd)}` : "");
const billItem = (b: Bill, amount = b.amount, detail = [b.vendor, periodOf(b)].filter(Boolean).join(" · "), lines = b.lineItems): DuplicateItem => ({ open: rootOf(b, lines), billId: b.id, title: titleOf(b), detail, amount });
/** Where the bill, or just these lines of it, comes from. */
export function rootOf(b: Pick<Bill, "id" | "category" | "periodStart" | "periodEnd" | "lineItems">, lines: Bill["lineItems"] = b.lineItems): OpenAt {
  const ids = [...new Set(lines.flatMap((l) => (l.sourceId ? [l.sourceId] : [])))];
  const one = ids.length === 1 && lines.length === 1;
  if (ids.length && PAYROLL_CATEGORIES.has(b.category) && b.periodStart && b.periodEnd)
    return { at: "payroll", start: b.periodStart, end: b.periodEnd, ...(one ? { pay: ids[0].replace(/^payroll:/, ""), who: lines[0].driver } : {}) };
  if (ids.length && /mileage/.test(b.category)) return { at: "mileage" };
  return one ? { at: "request", id: ids[0] } : { at: "bill", id: b.id, records: ids.length };
}
/** The same, for something taken out by hand (lib/overallRemoved.ts keys). null = it's gone. */
export function rootOfKeys(bills: Bill[], keys: string[]): OpenAt | null {
  const want = new Set(keys);
  for (const b of bills) {
    if (want.has(billKey(b))) return rootOf(b);
    const own = lineKeys(b);
    const lines = b.lineItems.filter((l, i) => want.has(own[i]) || (!!l.sourceId && want.has(sourceKey(l.sourceId))));
    if (lines.length) return rootOf(b, lines);
  }
  return null;
}
/** Filled in by a sync or Auto-fill (its lines point to the records), not typed. */
const isSynced = (b: Bill) => b.lineItems.some((l) => l.sourceId);

/** Rows that are linked to each other, two or more. */
function linked<T>(list: T[], same: (a: T, b: T) => boolean): T[][] {
  const left = [...list];
  const out: T[][] = [];
  while (left.length) {
    const group: T[] = left.splice(0, 1);
    for (let i = 0; i < group.length; i++)
      for (let j = left.length - 1; j >= 0; j--) if (same(group[i], left[j])) group.push(...left.splice(j, 1));
    if (group.length > 1) out.push(group);
  }
  return out;
}
function bucket<T>(list: T[], keyOf: (x: T) => string): T[][] {
  const m = new Map<string, T[]>();
  for (const x of list) { const k = keyOf(x); const g = m.get(k); if (g) g.push(x); else m.set(k, [x]); }
  return [...m.values()].filter((g) => g.length > 1);
}

/** The same fuel swipe (driver, day, time, amount) or the same record (a request, a trip, a person's pay) in two places. */
function sameLines(bills: Bill[]): DuplicateGroup[] {
  type Hit = { bill: Bill; l: Bill["lineItems"][number]; what: string; record: boolean; timed: boolean; c: number; key: string };
  const seen = new Map<string, Hit[]>();
  for (const bill of bills) for (const [i, l] of bill.lineItems.entries()) {
    const c = cents(l.amount);
    if (!c) continue;
    const swipe = bill.category === "cariq_transactions";
    if (!l.sourceId && !swipe) continue;
    const key = l.sourceId ? `r|${l.sourceId}` : ["s", clean(l.driver), l.date, l.time || clean(`${l.merchant} ${l.address}`), c].join("|");
    const hit = { bill, l, what: [l.driver, l.date && `${day(l.date)}${l.time ? ` ${l.time}` : ""}`, `$${money(c).toFixed(2)}`].filter(Boolean).join(", "), record: !!l.sourceId, timed: !!l.time, c, key: lineKeys(bill)[i] };
    const at = seen.get(key);
    if (at) at.push(hit); else seen.set(key, [hit]);
  }
  // A whole report imported twice is one finding, not one per swipe: put together by the bills they're in.
  const byBills = new Map<string, { bills: Bill[]; hits: Hit[][] }>();
  for (const hits of seen.values()) {
    if (hits.length < 2) continue;
    const own = [...new Map(hits.map((h) => [h.bill.id, h.bill])).values()];
    // No time on it: two fill-ups of the same amount on one day can be real, so only across two bills.
    if (own.length < 2 && !hits[0].record && !hits[0].timed) continue;
    const key = `${hits[0].record ? "record" : "swipe"}|${own.map((b) => b.id).sort().join("|")}`;
    const g = byBills.get(key) ?? { bills: own, hits: [] };
    g.hits.push(hits);
    byBills.set(key, g);
  }
  return [...byBills].map(([key, g]) => {
    const extra = money(g.hits.reduce((s, h) => s + h.slice(1).reduce((t, x) => t + x.c, 0), 0));
    const word = g.hits[0][0].record ? "record" : "swipe";
    const examples = `${g.hits.slice(0, 3).map((h) => h[0].what).join(" · ")}${g.hits.length > 3 ? ` · and ${g.hits.length - 3} more` : ""}`;
    return {
      key, kind: "line" as const, extra,
      why: g.bills.length > 1 ? `The same ${plural(g.hits.length, word)} in ${g.bills.length} bills` : `${plural(g.hits.length, word)} in this bill twice`,
      items: g.bills.map((b) => ({
        ...billItem(b, money(g.hits.reduce((s, h) => s + h.filter((x) => x.bill.id === b.id).reduce((t, x) => t + x.c, 0), 0)), examples, g.hits.flatMap((h) => h.filter((x) => x.bill.id === b.id).slice(0, 1).map((x) => x.l))),
        // Its copies in this bill, each against one that stays: in another bill, else the first one here.
        take: g.hits.flatMap((h) => {
          const stays = h.find((x) => x.bill.id !== b.id) ?? h[0];
          return h.filter((x) => x.bill.id === b.id && x !== stays).map((x) => ({ key: x.key, twin: stays.key, amount: money(x.c) }));
        }),
      })),
    };
  });
}

/** A bill typed twice, or typed by hand when the sync already has it. */
function sameBills(bills: Bill[], found: Set<string>): DuplicateGroup[] {
  const out: DuplicateGroup[] = [];
  const whole = (b: Bill, twin: string): TakeOut[] => [{ key: billKey(b), twin, amount: b.amount }];
  const add = (a: Bill[], why: string, extra: number, items = a.map((b, i): DuplicateItem => ({ ...billItem(b), take: whole(b, billKey(a[i ? 0 : 1])) }))) => {
    const key = `bill|${a.map((b) => b.id).sort().join("|")}`;
    if (found.has(key)) return;
    found.add(key);
    out.push({ key, kind: "bill", why, items, extra });
  };
  const days = (b: Bill) => (b.periodStart ? `${b.periodStart}|${b.periodEnd ?? ""}` : b.expenseDate.slice(0, 7));
  const line = (b: Bill) => `${branchMatchKey(b.branch)}|${b.category}|${b.category === "other" ? clean(b.otherLabel) : ""}`;
  const real = bills.filter((b) => cents(b.amount) > 0 && b.category !== "cariq_transactions");
  for (const g of bucket(real, (b) => `${line(b)}|${days(b)}|${cents(b.amount)}`)) {
    // Two synced bills are made of different records (sameLines checks those); equal totals are a coincidence.
    for (const same of linked(g, (a, b) => (isSynced(a) !== isSynced(b)) || (!isSynced(a) && fits(a.vendor, b.vendor) && fits(a.accountNumber, b.accountNumber))))
      add(same, same.some(isSynced) ? "Typed by hand and also synced, same amount" : "The same bill entered twice", money(cents(same[0].amount) * (same.length - 1)));
  }
  // A typed bill that is one record of a synced one (a hotel typed in, and its approved request).
  const typed = real.filter((b) => !b.lineItems.length && !PAYROLL_CATEGORIES.has(b.category));
  for (const t of typed) for (const s of real) {
    if (!isSynced(s) || line(s) !== line(t) || s.expenseDate.slice(0, 7) !== t.expenseDate.slice(0, 7) || s.lineItems.length < 2) continue;
    const l = s.lineItems.find((x) => x.sourceId && cents(x.amount) === cents(t.amount));
    if (l) add([t, s], "Typed by hand and also synced from a request, same amount", t.amount, [
      { ...billItem(t), take: whole(t, sourceKey(l.sourceId!)) },
      { ...billItem(s, Number(l.amount) || 0, [l.driver, l.date && day(l.date), l.service].filter(Boolean).join(" · "), [l]), take: [{ key: sourceKey(l.sourceId!), twin: billKey(t), amount: money(cents(l.amount)) }] },
    ]);
  }
  return out;
}

/** One branch's payroll twice for the same days: synced from the payroll runs and typed by hand with other dates. */
function samePayroll(bills: Bill[], found: Set<string>): DuplicateGroup[] {
  const out: DuplicateGroup[] = [];
  const pay = bills.filter((b) => PAYROLL_CATEGORIES.has(b.category) && cents(b.amount) > 0);
  for (const g of bucket(pay, (b) => `${branchMatchKey(b.branch)}|${b.category}`))
    for (const s of g.filter(isSynced)) for (const t of g) {
      if (isSynced(t)) continue;
      const both = s.periodStart && s.periodEnd && t.periodStart && t.periodEnd;
      const overlap = both ? s.periodStart! <= t.periodEnd! && t.periodStart! <= s.periodEnd! : s.expenseDate.slice(0, 7) === t.expenseDate.slice(0, 7);
      const key = `bill|${[s.id, t.id].sort().join("|")}`;
      if (!overlap || found.has(key)) continue;
      found.add(key);
      out.push({ key, kind: "payroll", why: "Typed by hand and also synced from payroll, same days", items: [{ ...billItem(t), take: [{ key: billKey(t), twin: billKey(s), amount: t.amount }] }, { ...billItem(s), take: [{ key: billKey(s), twin: billKey(t), amount: s.amount }] }], extra: Math.min(s.amount, t.amount) });
    }
  return out;
}

/**
 * A person paid twice for the same days by two payroll runs, or the same amount twice in one pay period. Custom-date runs
 * that only repeat a real pay period are already left out (splitCustomRuns); this is what it couldn't be sure about.
 */
function paidTwice(bills: Bill[]): DuplicateGroup[] {
  type Pay = { bill: Bill; l: Bill["lineItems"][number]; c: number };
  const byPerson = new Map<string, Pay[]>();
  for (const bill of bills) if (PAYROLL_CATEGORIES.has(bill.category) && bill.periodStart && bill.periodEnd) for (const l of bill.lineItems) {
    const key = `${bill.category}|${clean(l.driver)}`;
    if (l.sourceId?.startsWith("payroll:") && clean(l.driver) && cents(l.amount) > 0) byPerson.set(key, [...(byPerson.get(key) ?? []), { bill, l, c: cents(l.amount) }]);
  }
  // Two runs are one finding, not one per person.
  const runs = new Map<string, { a: Pay[]; b: Pay[] }>();
  for (const pays of byPerson.values()) for (let i = 0; i < pays.length; i++) for (let j = i + 1; j < pays.length; j++) {
    const [a, b] = [pays[i], pays[j]].sort((x, y) => periodOf(x.bill) === periodOf(y.bill) ? 0 : x.bill.periodStart!.localeCompare(y.bill.periodStart!) || x.bill.periodEnd!.localeCompare(y.bill.periodEnd!));
    if (a.l.sourceId === b.l.sourceId) continue;
    const samePeriod = periodOf(a.bill) === periodOf(b.bill);
    if (samePeriod ? a.c !== b.c : !(a.bill.periodStart! <= b.bill.periodEnd! && b.bill.periodStart! <= a.bill.periodEnd!)) continue;
    const key = [a.bill.category, a.bill.periodStart, a.bill.periodEnd, b.bill.periodStart, b.bill.periodEnd].join("|");
    const g = runs.get(key) ?? { a: [], b: [] };
    g.a.push(a); g.b.push(b);
    runs.set(key, g);
  }
  return [...runs].map(([key, g]) => {
    const people = [...new Set(g.a.map((x) => x.l.driver))];
    const item = (side: Pay[], other: Pay[]): DuplicateItem => ({
      open: rootOf(side[0].bill, side.map((x) => x.l)),
      take: side.map((x, i) => ({ key: sourceKey(x.l.sourceId!), twin: sourceKey(other[i].l.sourceId!), amount: money(x.c) })),
      billId: side[0].bill.id, title: `${BRANCH_EXPENSE_LABEL[side[0].bill.category]} · ${periodOf(side[0].bill)}`, detail: `${people.slice(0, 3).join(", ")}${people.length > 3 ? ` and ${people.length - 3} more` : ""}`, amount: money(side.reduce((s, x) => s + x.c, 0)) });
    return {
      key: `runs|${key}|${g.a.map((x, i) => [x.l.sourceId, g.b[i].l.sourceId].sort().join("+")).sort().join(",")}`, kind: "payroll" as const,
      why: periodOf(g.a[0].bill) === periodOf(g.b[0].bill) ? `${people.length === 1 ? "Paid" : `${people.length} people paid`} the same amount twice in one pay period` : `${people.length === 1 ? "1 person" : `${people.length} people`} paid twice for the same days`,
      hint: "If it's one pay, remove one. It only leaves this page's total; Payroll itself has to be corrected in Accounting → Payroll History.",
      items: [item(g.a, g.b), item(g.b, g.a)], extra: money(g.a.reduce((s, x, i) => s + Math.min(x.c, g.b[i].c), 0)),
    };
  });
}

/** Lines added together by one import. Two equal charges in one bank file are two real charges (markAlreadySaved keeps both). */
const sameImport = (a: Entry, b: Entry) => !!a.importSource && a.importSource === b.importSource && Math.abs(Date.parse(a.createdAt) - Date.parse(b.createdAt)) < 5 * 60_000;

/** The same Other Expenses entry twice: typed and also imported, or typed two times. `isCounted` = it's in the total. */
function sameEntries(entries: Entry[], isCounted: (id: string) => boolean): DuplicateGroup[] {
  // "Add to total" was Accounting saying it's its own cost.
  const inTotal = entries.filter((e) => cents(e.amount) && e.overallDecision !== "add" && isCounted(e.id));
  return bucket(inTotal, (e) => `${e.expenseDate}|${cents(e.amount)}|${branchMatchKey(e.branch)}`).flatMap((g) =>
    linked(g, (a, b) => !sameImport(a, b) && fits(a.account, b.account) && (fits(a.memo, b.memo) || ((!!a.importSource || !!b.importSource) && clean(a.category) === clean(b.category)))).map((same) => ({
      key: `entry|${same.map((e) => e.id).sort().join("|")}`, kind: "entry" as const,
      why: same.some((e) => e.importSource) && same.some((e) => !e.importSource) ? "Typed by hand and also imported from the bank file" : "The same Other Expenses entry twice",
      items: same.map((e) => ({ open: { at: "entry" as const, id: e.id }, entryId: e.id, title: `${e.branch} · ${e.category} · ${day(e.expenseDate)}`, detail: [e.memo, e.account && `Account ${e.account}`, e.importSource ? "Imported" : "Typed"].filter(Boolean).join(" · "), amount: e.amount })),
      extra: money(cents(same[0].amount) * (same.length - 1)),
    })),
  );
}

/** One request entered twice: the same person, amount and days. Two records, so the sync rightly has both. */
function sameRequests(bills: Bill[]): DuplicateGroup[] {
  type Req = { bill: Bill; l: Bill["lineItems"][number]; who: string; c: number; from: string; to: string };
  const all: Req[] = bills.flatMap((bill) =>
    bill.category !== "rental_car" && bill.category !== "travel_lodging" ? [] : bill.lineItems.flatMap((l): Req[] => {
      const c = cents(l.amount);
      if (!l.sourceId || c <= 0) return [];
      const [from, to] = [...(l.address ?? "").matchAll(/\d{4}-\d{2}-\d{2}/g)].map((m) => m[0]);
      return [{ bill, l, who: clean(l.driver), c, from: from ?? l.date, to: to && from && to >= from ? to : from ?? l.date }];
    })
  );
  const same = (a: Req, b: Req) =>
    a.l.sourceId !== b.l.sourceId && (a.who
      && a.who === b.who ? a.from <= b.to && b.from <= a.to
      // One car under two names. (Two people with the same hotel price is just two rooms.)
      : a.bill.category === "rental_car" && b.bill.category === "rental_car" && a.from === b.from && a.to === b.to && a.to > a.from && branchMatchKey(a.bill.branch) === branchMatchKey(b.bill.branch));
  return bucket(all, (x) => String(x.c)).flatMap((g) => linked(g, same)).map((g) => {
    const kinds = new Set(g.map((x) => x.bill.category));
    const people = new Set(g.map((x) => x.who));
    return {
      key: `request|${g.map((x) => x.l.sourceId).sort().join("|")}`, kind: "request" as const,
      why: people.size > 1 ? "The same car rental under two people" : kinds.size > 1 ? "The same amount as a car rental and as a hotel" : `The same ${kinds.has("rental_car") ? "car rental" : "hotel"} request entered ${g.length === 2 ? "twice" : `${g.length} times`}`,
      hint: kinds.size > 1 ? "One of them probably has the wrong amount or type. If it's one expense, remove the wrong one." : "If it's one request, remove the extra one.",
      items: g.map((x, i) => ({
        ...billItem(x.bill, money(x.c), [x.l.driver, x.to > x.from ? `${day(x.from)} – ${day(x.to)}` : day(x.from), x.l.service].filter(Boolean).join(" · "), [x.l]),
        take: [{ key: sourceKey(x.l.sourceId!), twin: sourceKey(g[i ? 0 : 1].l.sourceId!), amount: money(x.c) }],
      })),
      extra: money(g[0].c * (g.length - 1)),
    };
  });
}

/** Car rental charges from the bank that may be a request already here, but the amounts differ. */
function unsureRentals(bills: Bill[], entries: Entry[], maybe: (entryId: string) => RentalGuess | undefined): DuplicateGroup[] {
  const byId = new Map(bills.map((b) => [b.id, b]));
  return entries.flatMap((e): DuplicateGroup[] => {
    const m = maybe(e.id);
    const bill = m && byId.get(m.billId);
    if (!m || !bill) return [];
    return [{
      key: `rental|${e.id}|${m.record}`, kind: "rental", why: "May be the same car rental",
      hint: "If it's the same rental, remove the request: the bank charge is what was really paid.",
      items: [
        { open: { at: "entry", id: e.id }, entryId: e.id, title: `${e.branch} · bank charge · ${day(e.expenseDate)}`, detail: [e.memo, e.account && `Account ${e.account}`].filter(Boolean).join(" · "), amount: e.amount },
        { ...billItem(bill, m.amount, `Request by ${m.person} · ${m.days}`, bill.lineItems.filter((l) => l.sourceId === m.record)), take: [{ key: sourceKey(m.record), twin: entryKey(e.id), amount: m.amount }] },
      ],
      extra: money(Math.min(cents(e.amount), cents(m.amount))),
    }];
  });
}

export function findDuplicates({ bills, entries, isCounted, maybeRental = () => undefined }: { bills: Bill[]; entries: Entry[]; isCounted: (entryId: string) => boolean; maybeRental?: (entryId: string) => RentalGuess | undefined }): DuplicateCheck {
  const found = new Set<string>();
  const groups = [...sameLines(bills), ...sameBills(bills, found), ...samePayroll(bills, found), ...paidTwice(bills), ...sameEntries(entries, isCounted), ...sameRequests(bills), ...unsureRentals(bills, entries, maybeRental)];
  return { groups: groups.sort((a, b) => Math.abs(b.extra) - Math.abs(a.extra)), bills: bills.length, lines: bills.reduce((s, b) => s + b.lineItems.length, 0), entries: entries.length };
}
