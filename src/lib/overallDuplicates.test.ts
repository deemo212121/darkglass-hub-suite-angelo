import { describe, expect, it } from "vitest";
import { findDuplicates, nextCopy, rootOf, rootOfKeys, type OpenAt } from "./overallDuplicates";

type Input = Parameters<typeof findDuplicates>[0];
type Bill = Input["bills"][number];
type Entry = Input["entries"][number];
const bill = (id: string, category: Bill["category"], amount: number, o: Partial<Bill> = {}): Bill => ({
  id, category, amount, branch: "Memphis", otherLabel: "", vendor: "", accountNumber: "", expenseDate: "2026-11-01", periodStart: null, periodEnd: null, lineItems: [], ...o,
});
const line = (date: string, amount: number, o: Partial<Bill["lineItems"][number]> = {}) => ({ date, time: "", driver: "Evan Ford", vehicle: "", service: "", merchant: "", address: "", amount, ...o });
const entry = (id: string, amount: number, o: Partial<Entry> = {}): Entry => ({
  id, amount, expenseDate: "2026-11-05", category: "Car Loan", branch: "Company", memo: "Car Loan", account: "3510", importSource: "Nov.xlsx", createdAt: "2026-12-10T10:00:00Z", overallDecision: null, ...o,
});
const check = (bills: Bill[], entries: Entry[] = [], isCounted: Input["isCounted"] = () => true) => findDuplicates({ bills, entries, isCounted });
const found = (bills: Bill[], entries: Entry[] = []) => check(bills, entries).groups.map((g) => [g.kind, g.extra, g.items.length]);

describe("Overall Expenses duplicate check", () => {
  it("a normal month has none, and says how much was checked", () => {
    const bills = [
      bill("l1", "lease", 2500, { vendor: "Cherry Rd LLC" }), bill("l2", "lease", 2500, { vendor: "Cherry Rd LLC", expenseDate: "2026-12-01" }), bill("l3", "lease", 2500, { vendor: "Cherry Rd LLC", branch: "Mobile" }),
      // Two internet lines and two landlords with the same price are real.
      bill("i1", "internet", 100, { vendor: "AT&T", accountNumber: "111" }), bill("i2", "internet", 100, { vendor: "AT&T", accountNumber: "222" }),
      bill("l4", "lease", 900, { vendor: "Oak LLC", branch: "Savannah" }), bill("l5", "lease", 900, { vendor: "Pine LLC", branch: "Savannah" }),
      // Back-to-back pay periods.
      bill("p1", "tech_payroll", 5000, { periodStart: "2026-11-08", periodEnd: "2026-11-21", lineItems: [line("2026-11-21", 5000, { sourceId: "payroll:1" })] }),
      bill("p2", "tech_payroll", 5000, { periodStart: "2026-11-22", periodEnd: "2026-12-05", lineItems: [line("2026-12-05", 5000, { sourceId: "payroll:2" })] }),
      // Two fill-ups on one day: other times.
      bill("c", "cariq_transactions", 80, { lineItems: [line("2026-11-02", 40, { time: "07:00" }), line("2026-11-02", 40, { time: "18:00" })] }),
    ];
    // Two equal car loans in one bank file are two loans.
    const entries = [entry("e1", 655.1), entry("e2", 655.1, { createdAt: "2026-12-10T10:00:02Z" }), entry("e3", 50, { memo: "Soap", importSource: null }), entry("e4", 50, { memo: "Paper", importSource: null })];
    expect(check(bills, entries)).toEqual({ groups: [], bills: 10, lines: 4, entries: 4 });
  });

  it("the same swipe or record in two bills; a report imported twice is one finding", () => {
    const swipes = Array.from({ length: 97 }, (_, i) => line("2026-11-03", 10 + i, { time: "07:00", driver: `Driver ${i}` }));
    const total = swipes.reduce((s, l) => s + l.amount, 0);
    const twice = check([bill("a", "cariq_transactions", total, { lineItems: swipes }), bill("b", "cariq_transactions", total, { branch: "Mobile", lineItems: swipes.map((l) => ({ ...l })) })]).groups;
    expect(twice.map((g) => [g.kind, g.extra, g.why])).toEqual([["line", total, "The same 97 swipes in 2 bills"]]);
    // A person's pay left in their old branch's bill.
    const pay = (id: string, branch: string) => bill(id, "us_office_payroll", 2100, { branch, periodStart: "2026-11-08", periodEnd: "2026-11-21", lineItems: [line("2026-11-21", 2100, { sourceId: "payroll:9" })] });
    expect(found([pay("o", "Columbus"), pay("n", "Savannah")])).toEqual([["line", 2100, 2]]);
    // Twice in one bill: only when the time says so.
    expect(found([bill("c", "cariq_transactions", 80, { lineItems: [line("2026-11-02", 40, { time: "07:00" }), line("2026-11-02", 40, { time: "07:00" })] })])).toEqual([["line", 40, 1]]);
    expect(found([bill("c", "cariq_transactions", 80, { lineItems: [line("2026-11-02", 40), line("2026-11-02", 40)] })])).toEqual([]);
  });

  it("a bill typed twice, or typed and also synced", () => {
    expect(found([bill("a", "utility", 210.5, { vendor: "MLGW" }), bill("b", "utility", 210.5, { vendor: "mlgw." })])).toEqual([["bill", 210.5, 2]]);
    expect(found([bill("a", "lease", 900, { vendor: "Oak" }), bill("b", "lease", 900, { branch: "memphis" }), bill("c", "lease", 900, { vendor: "Oak" })])).toEqual([["bill", 1800, 3]]);
    const synced = bill("s", "rental_car", 760, { vendor: "AHS Expense Records", lineItems: [line("2026-11-03", 380, { sourceId: "x1" }), line("2026-11-08", 380, { sourceId: "x2" })] });
    expect(found([synced, bill("t", "rental_car", 760, { vendor: "Enterprise" })])).toEqual([["bill", 760, 2]]);
    expect(found([synced, bill("t", "rental_car", 380, { vendor: "Enterprise" })])).toEqual([["bill", 380, 2]]);
    expect(found([synced, bill("t", "rental_car", 381, { vendor: "Enterprise" })])).toEqual([]);
  });

  it("payroll typed by hand over the same days as the synced one", () => {
    const synced = bill("s", "tech_payroll", 8200, { periodStart: "2026-11-22", periodEnd: "2026-12-05", expenseDate: "2026-12-01", lineItems: [line("2026-12-05", 8200, { sourceId: "payroll:1" })] });
    expect(found([synced, bill("t", "tech_payroll", 8000, { periodStart: "2026-11-22", periodEnd: "2026-12-04" })])).toEqual([["payroll", 8000, 2]]);
    expect(found([synced, bill("t", "tech_payroll", 8200, { periodStart: "2026-11-22", periodEnd: "2026-12-05", expenseDate: "2026-12-01" })])).toEqual([["bill", 8200, 2]]);
    expect(found([synced, bill("t", "tech_payroll", 8000, { periodStart: "2026-11-08", periodEnd: "2026-11-21" })])).toEqual([]);
    expect(found([synced, bill("t", "us_office_payroll", 8000, { periodStart: "2026-11-22", periodEnd: "2026-12-05" })])).toEqual([]);
  });

  it("an Other Expenses entry typed and also imported, or typed twice", () => {
    const typed = (id: string, o: Partial<Entry> = {}) => entry(id, 655.1, { importSource: null, createdAt: "2026-12-01T09:00:00Z", memo: "Van loan", account: "", ...o });
    expect(check([], [entry("i", 655.1), typed("t")]).groups.map((g) => [g.extra, g.why])).toEqual([[655.1, "Typed by hand and also imported from the bank file"]]);
    expect(found([], [typed("a"), typed("b", { memo: "van loan" })])).toEqual([["entry", 655.1, 2]]);
    // Imported again after its memo was changed here.
    expect(found([], [entry("i", 655.1), entry("j", 655.1, { memo: "Van 12 loan", createdAt: "2026-12-12T10:00:00Z" })])).toEqual([["entry", 655.1, 2]]);
    // Another account, branch or day; left out already; or added by hand: nothing to report.
    expect(found([], [entry("i", 655.1), typed("t", { account: "0297" }), typed("u", { branch: "Memphis, TN" }), typed("v", { expenseDate: "2026-11-06" }), typed("w", { overallDecision: "add" })])).toEqual([]);
    expect(check([], [entry("i", 655.1), typed("t")], (id) => id !== "t").groups.length).toBe(0);
  });
});

describe("requests entered twice, and rentals that can't be told for sure", () => {
  const rec = (id: string, driver: string, amount: number, from: string, to: string) => ({ date: from, time: "", driver, vehicle: "", service: "Car Rental", merchant: "", address: `${from} – ${to}`, amount, sourceId: id });
  const b = (id: string, category: "rental_car" | "travel_lodging", branch: string, lineItems: ReturnType<typeof rec>[]) => ({
    id, branch, category, otherLabel: "", vendor: "AHS Expense Records", accountNumber: "", amount: lineItems.reduce((s, l) => s + l.amount, 0), expenseDate: "2026-11-01", periodStart: null, periodEnd: null, lineItems,
  });
  const check = (bills: ReturnType<typeof b>[]) => findDuplicates({ bills, entries: [], isCounted: () => true }).groups.map((g) => [g.why, g.extra]);

  it("the same person, amount and days is one request entered twice", () => {
    expect(check([b("1", "rental_car", "Wilmington", [rec("x", "Avery", 443.72, "2026-11-15", "2026-11-25"), rec("y", "Avery", 443.72, "2026-11-15", "2026-11-25")])])).toEqual([["The same car rental request entered twice", 443.72]]);
    const three = [b("1", "rental_car", "Richmond", [rec("x", "Jamie", 408.97, "2026-12-14", "2026-12-22")]), b("2", "rental_car", "Savannah", [rec("y", "Jamie", 408.97, "2026-12-14", "2026-12-22"), rec("z", "Jamie", 408.97, "2026-12-14", "2026-12-22")])];
    expect(check(three)).toEqual([["The same car rental request entered 3 times", 817.94]]);
    expect(check([b("1", "rental_car", "St. Louis", [rec("x", "Cole", 775.99, "2026-10-24", "2026-11-06")]), b("2", "travel_lodging", "St. Louis", [rec("y", "Cole", 775.99, "2026-10-25", "2026-11-06")])])).toEqual([["The same amount as a car rental and as a hotel", 775.99]]);
  });
  it("one car under two names is flagged; two hotel rooms or another week aren't", () => {
    expect(check([b("1", "rental_car", "Wilmington", [rec("x", "Quinn", 283.49, "2026-11-16", "2026-11-20"), rec("y", "Parker", 283.49, "2026-11-16", "2026-11-20")])])).toEqual([["The same car rental under two people", 283.49]]);
    expect(check([b("1", "travel_lodging", "Savannah", [rec("x", "Taylor", 892.77, "2026-11-05", "2026-11-14"), rec("y", "Jamie", 892.77, "2026-11-05", "2026-11-14")])])).toEqual([]);
    expect(check([b("1", "rental_car", "Memphis", [rec("x", "Lane", 300, "2026-11-02", "2026-11-06"), rec("y", "Lane", 300, "2026-11-09", "2026-11-13")])])).toEqual([]);
  });
  it("lists a rental charge with the request it may be", () => {
    const entry = { id: "e", amount: 1381.53, expenseDate: "2026-11-16", category: "Travel", branch: "Huntsville, AL", memo: "Car Rental", account: "0297", importSource: "bank", createdAt: "2026-12-01T00:00:00Z", overallDecision: null };
    const out = findDuplicates({
      bills: [b("1", "rental_car", "Huntsville", [rec("x", "Morgan", 634.37, "2026-10-19", "2026-11-14")])], entries: [entry], isCounted: () => true,
      maybeRental: () => ({ billId: "1", record: "x", person: "Morgan", branch: "Huntsville", days: "Oct 19 – Nov 14", amount: 634.37 }),
    });
    expect(out.groups.map((g) => [g.kind, g.extra, g.key, g.items.map((i) => i.amount)])).toEqual([["rental", 634.37, "rental|e|x", [1381.53, 634.37]]]);
  });
});

describe("paid twice by payroll", () => {
  const pays = (id: string, start: string, end: string, people: [string, number][]) => ({
    id, branch: "Memphis", category: "us_office_payroll" as const, otherLabel: "", vendor: "AHS Payroll", accountNumber: "", amount: people.reduce((s, p) => s + p[1], 0), expenseDate: `${end.slice(0, 7)}-01`, periodStart: start, periodEnd: end,
    lineItems: people.map(([driver, amount], i) => ({ date: end, time: "", driver, vehicle: "", service: "", merchant: "", address: "", amount, sourceId: `payroll:${id}${i}` })),
  });
  const check = (...bills: ReturnType<typeof pays>[]) => findDuplicates({ bills, entries: [], isCounted: () => true }).groups.map((g) => [g.why, g.extra]);
  it("two runs over the same days are one finding; the next pay period isn't", () => {
    const real = pays("a", "2026-10-25", "2026-11-07", [["Robin", 1277.39], ["Drew", 1461.28]]);
    expect(check(real, pays("b", "2026-10-26", "2026-10-30", [["Robin", 653.25], ["Drew", 732.24]]))).toEqual([["2 people paid twice for the same days", 1385.49]]);
    expect(check(real, pays("c", "2026-11-08", "2026-11-21", [["Robin", 1277.39], ["Drew", 1461.28]]))).toEqual([]);
  });
  it("the same amount twice in one period; two different payslips are fine", () => {
    expect(check(pays("a", "2026-09-27", "2026-10-10", [["Pat", 576.92], ["Pat", 576.92]]))).toEqual([["Paid the same amount twice in one pay period", 576.92]]);
    expect(check(pays("a", "2026-09-27", "2026-10-10", [["Pat", 900], ["Pat", 300]]))).toEqual([]);
  });
});

describe("Open goes to where an item comes from", () => {
  const opens = (bills: Bill[], entries: Entry[] = []) => check(bills, entries).groups.flatMap((g) => g.items.map((x) => x.open));
  const rental = (id: string) => line("2026-11-03", 380, { sourceId: id, address: "2026-11-03 – 2026-11-10" });

  it("a request, a payslip, a bank entry, or the bill when it was typed or imported here", () => {
    expect(opens([bill("a", "rental_car", 380, { lineItems: [rental("x1")] }), bill("b", "rental_car", 380, { expenseDate: "2026-12-01", lineItems: [rental("x2")] })])).toEqual([{ at: "request", id: "x1" }, { at: "request", id: "x2" }]);
    const days = { periodStart: "2026-11-08", periodEnd: "2026-11-21" };
    const two = bill("p", "ph_office_payroll", 1153.84, { ...days, lineItems: [line("2026-11-21", 576.92, { sourceId: "payroll:li1" }), line("2026-11-21", 576.92, { sourceId: "payroll:review:r2" })] });
    expect(opens([two])).toEqual([{ at: "payroll", start: "2026-11-08", end: "2026-11-21", pay: "li1", who: "Evan Ford" }, { at: "payroll", start: "2026-11-08", end: "2026-11-21", pay: "review:r2", who: "Evan Ford" }]);
    expect(opens([], [entry("i", 655.1), entry("t", 655.1, { importSource: null, createdAt: "2026-12-01T09:00:00Z" })])).toEqual([{ at: "entry", id: "i" }, { at: "entry", id: "t" }]);
    expect(opens([bill("u1", "utility", 210, { vendor: "MLGW" }), bill("u2", "utility", 210, { vendor: "MLGW" })])).toEqual([{ at: "bill", id: "u1", records: 0 }, { at: "bill", id: "u2", records: 0 }]);
    const swipe = [line("2026-11-02", 40, { time: "07:00" })];
    expect(opens([bill("c1", "cariq_transactions", 40, { lineItems: swipe }), bill("c2", "cariq_transactions", 40, { lineItems: [...swipe] })])).toEqual([{ at: "bill", id: "c1", records: 0 }, { at: "bill", id: "c2", records: 0 }]);
  });

  it("a typed payroll is its bill, the synced one is the whole pay period; a bill of many requests is the bill", () => {
    const synced = bill("s", "tech_payroll", 8200, { periodStart: "2026-11-22", periodEnd: "2026-12-05", lineItems: [line("2026-12-05", 5000, { sourceId: "payroll:1" }), line("2026-12-05", 3200, { driver: "Ann", sourceId: "payroll:2" })] });
    expect(opens([synced, bill("t", "tech_payroll", 8000, { periodStart: "2026-11-22", periodEnd: "2026-12-04" })])).toEqual([{ at: "bill", id: "t", records: 0 }, { at: "payroll", start: "2026-11-22", end: "2026-12-05" }]);
    expect(rootOf(bill("m", "rental_car", 760, { lineItems: [rental("x1"), rental("x2")] }))).toEqual({ at: "bill", id: "m", records: 2 });
    expect(rootOf(bill("g", "cariq_mileage", 20, { lineItems: [line("2026-11-03", 20, { sourceId: "trip1" })] }))).toEqual({ at: "mileage" });
  });

  it("flips to the next copy that can be shown, not to a payslip, a typed bill or the same record", () => {
    const next = (at: number, ...open: OpenAt[]) => nextCopy({ at, items: open.map((o) => ({ open: o, title: "", detail: "", amount: 1 })) });
    const [a, b, bank, typed]: OpenAt[] = [{ at: "request", id: "a" }, { at: "request", id: "b" }, { at: "entry", id: "a" }, { at: "bill", id: "t", records: 0 }];
    expect([next(0, a, b), next(1, a, b), next(0, bank, a), next(0, a, typed), next(0, a, a), next(0, a)]).toEqual([1, 0, 1, -1, -1, -1]);
    expect([next(0, a, typed, b), next(2, a, typed, b)]).toEqual([2, 0]);
  });

  it("something removed by hand can still be opened, until it's gone", () => {
    const bills = [bill("a", "rental_car", 760, { lineItems: [rental("x1"), rental("x2")] }), bill("u", "utility", 210)];
    expect(rootOfKeys(bills, ["src:x2"])).toEqual({ at: "request", id: "x2" });
    expect(rootOfKeys(bills, ["line:a|x1#1"])).toEqual({ at: "request", id: "x1" });
    expect(rootOfKeys(bills, ["bill:u"])).toEqual({ at: "bill", id: "u", records: 0 });
    expect(rootOfKeys(bills, ["src:gone"])).toBe(null);
  });
});
