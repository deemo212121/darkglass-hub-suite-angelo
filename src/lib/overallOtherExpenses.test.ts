import { describe, expect, it } from "vitest";
import { billsBetween, inTotal, otherExpenseRows, overallBranchOf, placeOtherExpenses, sheetLineOf } from "./overallOtherExpenses";
import { emptyBreakdown, type CompanyExpense } from "./companyExpenses";
import { carIqSwipes, checkCarIqInvoices, checkWhereTheyWorked, compareCarIq, moveTripSwipes, swipesWithoutPosted, whereTheyWorked } from "./carIqOverall";
import type { BranchExpense } from "./branchExpenses";

type Row = Parameters<typeof placeOtherExpenses>[0][number];
type Bill = Parameters<typeof placeOtherExpenses>[1][number];
const row = (id: string, category: string, amount: number, o: Partial<Row> = {}): Row => ({
  id, category, amount, expenseDate: "2026-11-10", branch: "Company", memo: "", breakdown: emptyBreakdown(), overallDecision: null, ...o,
});
const bill = (id: string, category: Bill["category"], amount: number, o: Partial<Bill> = {}): Bill => ({
  id, category, amount, branch: "Memphis", expenseDate: "2026-11-01", periodStart: null, periodEnd: null, lineItems: [], ...o,
});
const line = (date: string, amount: number) => ({ date, time: "", driver: "A", vehicle: "", service: "", merchant: "", address: "", amount });
const status = (rows: Row[], bills: Bill[]) => Object.fromEntries([...placeOtherExpenses(rows, bills)].map(([id, p]) => [id, p.status]));

describe("Other Expenses in Overall Expenses", () => {
  it("every line gets a place — none is lost", () => {
    const rows = ["Payroll", "Gas", "Travel", "Credit Card", "Taxes & Licenses", "Bank Charge", "Something New"].map((c, i) => row(String(i), c, 100 + i));
    expect(placeOtherExpenses(rows, [bill("b", "tech_payroll", 5000)]).size).toBe(rows.length);
  });

  it("adds what no bill here covers", () => {
    expect(status([row("tax", "Taxes & Licenses", 812.4, { branch: "North Carolina" }), row("fee", "Bank Charge", 9.95), row("credit", "Merchandise & Inventory", -25.5)], [bill("b", "utility", 120)]))
      .toEqual({ tax: "added", fee: "added", credit: "added" });
  });

  it("payroll and Car IQ are never added on top of the payroll runs / fuel swipes", () => {
    const bills = [bill("p", "tech_payroll", 5000), bill("c", "cariq_transactions", 5012.78, { lineItems: [line("2026-11-02", 40), line("2026-11-05", 4972.78)] })];
    expect(status([row("pay", "Payroll", 14599.43, { branch: "Memphis, TN", memo: "Memphis Payroll" }), row("iq", "Travel", 5199.24, { memo: "Car IQ — invoice 2403002-261102" }), row("gasiq", "Gas", 5199.24, { memo: "CARIQ" })], bills))
      .toEqual({ pay: "counted", iq: "counted", gasiq: "counted" });
    // Payroll taxes aren't in the runs, so they're their own cost.
    expect(status([row("ptax", "Payroll", 900, { memo: "Payroll tax 941" })], bills)).toEqual({ ptax: "added" });
    // No payroll / Car IQ here around that date → the bank line is the only record.
    expect(status([row("pay", "Payroll", 14599.43), row("iq", "Travel", 5199.24, { memo: "Car IQ" })], [bill("u", "utility", 50)])).toEqual({ pay: "added", iq: "added" });
  });

  it("a Car IQ invoice's fees are added, its fuel isn't", () => {
    const bills = [bill("c", "cariq_transactions", 5012.78)];
    const lines = [{ cells: ["11/02/2026", "Shell"], amount: 5012.78 }, { cells: ["10/30/2026", "Invoice fee / rebate"], amount: 268 }, { cells: ["10/30/2026", "Invoice fee / rebate"], amount: -81.54 }];
    const iq = (amount: number) => row("iq", "Travel", amount, { memo: "Car IQ", breakdown: { columns: ["Date", "Station"], amountLabel: "Amount", lines } });
    expect(placeOtherExpenses([iq(5199.24)], bills).get("iq")).toMatchObject({ status: "counted", extra: [{ branch: "Company", amount: 186.46, fees: true, swipes: 0 }] });
    // The lines don't add up to the payment → nothing is guessed.
    expect(placeOtherExpenses([iq(6000)], bills).get("iq")!.extra).toBe(undefined);
  });

  it("the same amount on a matching bill is already counted, once per bill", () => {
    const rentals = bill("r", "rental_car", 760, { branch: "Savannah", lineItems: [line("2026-11-03", 380), line("2026-11-08", 380)] });
    const pay = (id: string, d: string) => row(id, "Travel", 380, { memo: "ENTERPRISE RENT A CAR", expenseDate: d });
    const out = placeOtherExpenses([pay("a", "2026-11-04"), pay("b", "2026-11-09"), pay("c", "2026-11-12")], [rentals]);
    expect(["a", "b", "c"].map((k) => out.get(k)!.status)).toEqual(["counted", "counted", "added"]);
    expect(out.get("a")!.reason).toContain("Rental Car — Savannah");
  });

  it("decides by the amount, never by asking: a different amount is a different cost", () => {
    const bills = [bill("u", "utility", 210.5), bill("h", "travel_lodging", 412, { lineItems: [line("2026-11-09", 412)] })];
    expect(status([row("same", "Bills & Utilities", 210.5, { branch: "Memphis, TN" })], bills)).toEqual({ same: "counted" });
    expect(status([row("cents", "Bills & Utilities", 210, { branch: "Memphis, TN" })], bills)).toEqual({ cents: "counted" });
    expect(status([row("other", "Bills & Utilities", 99, { branch: "Memphis, TN" })], bills)).toEqual({ other: "added" });
    expect(status([row("kx", "Bills & Utilities", 210.5, { branch: "Knoxville, TN" })], [bill("u", "utility", 210.5)])).toEqual({ kx: "added" });
    // The two from the first look: a small travel charge and a refund, with hotels around that date.
    expect(status([row("t", "Travel", 75.99), row("refund", "Travel", -23.83)], bills)).toEqual({ t: "added", refund: "added" });
    // Same amount but months later is another payment.
    expect(status([row("late", "Bills & Utilities", 210.5, { branch: "Memphis, TN", expenseDate: "2027-04-01" })], bills)).toEqual({ late: "added" });
  });

  it("a monthly bill goes with its own month's payment", () => {
    const bills = [bill("nov", "internet", 100), bill("dec", "internet", 100, { expenseDate: "2026-12-01" })];
    const pay = (id: string, d: string) => row(id, "Bills & Utilities", 100, { branch: "Memphis, TN", memo: "COMCAST", expenseDate: d });
    expect(status([pay("oct", "2026-10-28"), pay("nov", "2026-11-28"), pay("dec", "2026-12-28")], bills)).toEqual({ oct: "added", nov: "counted", dec: "counted" });
  });

  it("finds a hotel paid for a few cents more, rooms paid together, and a bill paid in parts", () => {
    const rooms = bill("h", "travel_lodging", 900, { lineItems: [line("2026-11-08", 300), line("2026-11-09", 250), line("2026-11-09", 350)] });
    expect(status([row("near", "Travel", 301.2)], [rooms])).toEqual({ near: "counted" });
    const two = placeOtherExpenses([row("two", "Travel", 600)], [rooms]).get("two")!;
    expect(two.status).toBe("counted");
    expect(two.reason).toContain("2 records paid together");
    expect(status([row("all", "Travel", 900)], [rooms])).toEqual({ all: "counted" });
    const mem = { branch: "Memphis, TN", memo: "MLGW" };
    expect(status([row("p1", "Bills & Utilities", 120, mem), row("p2", "Bills & Utilities", 90.5, { ...mem, expenseDate: "2026-11-20" })], [bill("u", "utility", 210.5)])).toEqual({ p1: "counted", p2: "counted" });
  });

  it("a lease filed under another name is found by its amount", () => {
    expect(status([row("rent", "Operating Expense", 2500, { branch: "Memphis, TN", memo: "Cherry Rd" })], [bill("l", "lease", 2500)])).toEqual({ rent: "counted" });
    // Small equal amounts of different kinds are just a coincidence.
    expect(status([row("fee", "Bank Charge", 50)], [bill("i", "internet", 50)])).toEqual({ fee: "added" });
  });

  it("card payments are left out: the purchases are the expense", () => {
    expect(status([row("cc", "Credit Card", 4000)], [])).toEqual({ cc: "counted" });
  });

  it("Accounting's choice wins", () => {
    const bills = [bill("p", "tech_payroll", 5000)];
    expect(status([row("a", "Payroll", 1, { overallDecision: "add" }), row("s", "Bank Charge", 1, { overallDecision: "skip" })], bills)).toEqual({ a: "added", s: "counted" });
  });

  it("a split expense is compared with each of its branches", () => {
    const r = row("s", "Car Loan", 500);
    const at = (branch: string) => placeOtherExpenses([r], [bill("a", "auto_insurance", 500, { branch })], () => ["Knoxville, TN", "Savannah, GA"]).get("s")!.status;
    expect(at("Savannah")).toBe("counted");
    expect(at("Mobile")).toBe("added");
  });

  it("branch names", () => {
    expect(overallBranchOf("Memphis, TN")).toBe("Memphis");
    expect(overallBranchOf("Company")).toBe("Company");
    expect(overallBranchOf("North Carolina")).toBe("Company");
    expect(overallBranchOf("Jackson, MS")).not.toBe(overallBranchOf("Jackson, TN"));
  });

  it("payroll is matched with its own pay period and branch, whatever month it's in", () => {
    // Only the Nov 8 – 21 payroll is in the app.
    const bills = [bill("p", "tech_payroll", 5000, { branch: "Birmingham", periodStart: "2026-11-08", periodEnd: "2026-11-21" })];
    const pay = (id: string, expenseDate: string, branch = "Birmingham, AL") => row(id, "Payroll", 9000, { branch, expenseDate, memo: "Payroll" });
    expect(status([pay("its", "2026-11-27"), pay("before", "2026-11-13"), pay("october", "2026-10-30"), pay("after", "2026-12-11"), pay("company", "2026-11-27", "Company"), pay("other", "2026-11-27", "Mobile, AL")], bills))
      .toEqual({ its: "counted", before: "added", october: "added", after: "added", company: "counted", other: "added" });
  });

  it("a Car IQ payment is matched with its own days' swipes", () => {
    const bills = [bill("c", "cariq_transactions", 90, { lineItems: [line("2026-11-03", 40), line("2026-11-05", 50)] })];
    const iq = (id: string, expenseDate: string, fuelDay?: string) =>
      row(id, "Travel", 50, { memo: "Car IQ", expenseDate, ...(fuelDay ? { breakdown: { columns: ["Date"], amountLabel: "Amount", lines: [{ cells: [fuelDay], amount: 50 }] } } : {}) });
    expect(status([iq("same", "2026-11-10"), iq("read", "2026-11-25", "11/05/2026"), iq("week before", "2026-11-04", "10/27/2026"), iq("october", "2026-10-20")], bills))
      .toEqual({ same: "counted", read: "counted", "week before": "added", october: "added" });
  });

  it("puts each entry on the sheet's own line", () => {
    const on = (category: string, memo: string, branch = "Memphis, TN") => sheetLineOf(row("x", category, 1, { memo, branch }));
    expect(on("Bills & Utilities", "Utility Expense")).toBe("utility");
    expect(on("Bills & Utilities", "Internet Expense")).toBe("internet");
    expect(on("Operating Expense", "Lease Expense")).toBe("lease");
    expect(on("Travel", "Car Rental")).toBe("rental_car");
    expect(on("Travel", "")).toBe("travel_lodging");
    expect(on("Car Loan", "Car Loan")).toBe("auto_insurance");
    expect(on("Payroll", "Birmingham Payroll", "Birmingham, AL")).toBe("tech_payroll");
    for (const [c, m] of [["Bills & Utilities", "ER Expense - BMS Subscriptions"], ["Accounting & Legal Fees", "Legal"], ["Bank Charge", "Monthly fee"], ["Taxes & Licenses", "NC sales tax"], ["Payroll", "Payroll tax 941"]]) expect(on(c, m)).toBe("other_expenses");
  });

  it("any dates: every entry is there once, with its full amount, and the dates add up", () => {
    // A year of made-up entries: every kind, refunds, odd cents, entries split over branches.
    let seed = 7;
    const rnd = (n: number) => (seed = (seed * 1103515245 + 12345) % 2147483648) % n;
    const kinds = ["Payroll", "Gas", "Travel", "Credit Card", "Taxes & Licenses", "Bank Charge", "Bills & Utilities", "Operating Expense", "Car Loan", "New Kind"];
    const places = ["Company", "Memphis, TN", "Birmingham, AL", "Savannah, GA", "North Carolina"];
    const dayOf = (n: number) => new Date(Date.UTC(2026, 0, 1 + n)).toISOString().slice(0, 10);
    const full = (r: Row): CompanyExpense => ({ account: "3510", receipts: [], importSource: null, createdByName: "F", createdAt: "2026-12-10T00:00:00Z", updatedByName: null, ...r }) as unknown as CompanyExpense;
    const rows = Array.from({ length: 900 }, (_, i) => full(row(`r${i}`, kinds[rnd(kinds.length)], (rnd(400000) - 20000) / 100, { expenseDate: dayOf(rnd(365)), branch: places[rnd(places.length)], memo: ["", "Car IQ", "Lease Expense", "Internet Expense"][rnd(4)] })));
    const bills = Array.from({ length: 200 }, (_, i) => {
      const like = rows[rnd(rows.length)];
      return bill(`b${i}`, (["utility", "lease", "tech_payroll", "internet", "auto_insurance"] as const)[rnd(5)], Math.abs(like.amount), { branch: ["Memphis", "Birmingham", "Savannah"][rnd(3)], expenseDate: `${like.expenseDate.slice(0, 7)}-01` });
    });
    const partsOf = (r: CompanyExpense) => {
      if (Number(r.id.slice(1)) % 7 || r.amount <= 0) return [r];
      const half = Math.round(r.amount * 50) / 100;
      return [{ ...r, branch: "Memphis, TN", amount: half }, { ...r, branch: "Savannah, GA", amount: Math.round((r.amount - half) * 100) / 100 }];
    };
    const placements = placeOtherExpenses(rows, bills, (r) => partsOf(r).map((p) => p.branch));
    const cents = (n: number) => Math.round(n * 100);
    const view = (from: string, to: string) => {
      const list = otherExpenseRows({ rows, bills, placements, partsOf, from, to });
      const total = (inIt: boolean) => list.filter((e) => inTotal(e) === inIt).reduce((s, e) => s + cents(e.amount), 0);
      const byId = new Map<string, number>();
      for (const x of list.flatMap((e) => e.bank!.entries)) byId.set(x.id, (byId.get(x.id) ?? 0) + cents(x.amount));
      // Each entry of the dates, once, with its whole amount — and nothing else.
      const want = rows.filter((r) => (!from || r.expenseDate >= from) && (!to || r.expenseDate <= to));
      expect(byId.size).toBe(want.length);
      expect(want.every((r) => byId.get(r.id) === cents(r.amount))).toBe(true);
      expect(total(true) + total(false)).toBe(want.reduce((s, r) => s + cents(r.amount), 0));
      expect(new Set(list.map((e) => e.id)).size).toBe(list.length);
      return { added: total(true), counted: total(false) };
    };
    const all = view("", "");
    expect(all.added !== 0 && all.counted !== 0).toBe(true);
    // Half months, months, odd cuts: the pieces always add up to the year.
    for (const step of [1, 7, 15, 31, 100]) {
      const sum = { added: 0, counted: 0 };
      for (let d = 0; d < 365; d += step) {
        const v = view(dayOf(d), dayOf(Math.min(364, d + step - 1)));
        sum.added += v.added;
        sum.counted += v.counted;
      }
      expect(sum).toEqual(all);
    }
    for (let i = 0; i < 60; i++) { const a = rnd(365), b = rnd(365); view(dayOf(Math.min(a, b)), dayOf(Math.max(a, b))); }
  });

  // A bulk invoice paid Nov 5 for Oct 30 – Nov 3: five swipes in three branches, and the fees.
  const COLS = ["Date", "Time", "Posted", "Date check", "Branch", "Driver", "Service", "Location"];
  const on = (posted: string, branch: string, driver: string, amount: number) => ({ cells: [posted, "", posted, "Same day", branch, driver, "", ""], amount });
  const INVOICE = [
    on("10/30/2026", "Columbus", "AARON B", 40), on("10/31/2026", "Memphis", "CARL D", 55.1), on("11/02/2026", "Columbus", "AARON B", 41.5),
    on("11/03/2026", "Memphis", "CARL D", 60), on("11/03/2026", "Savannah", "EVAN F", 35),
    { cells: ["11/03/2026", "", "11/03/2026", "Invoice fee / rebate", "Company", "", "Fee", ""], amount: 20 },
  ];
  const bulk = (over: Partial<Row> = {}) => row("inv", "Travel", 251.6, { memo: "Car IQ", expenseDate: "2026-11-05", breakdown: { columns: COLS, amountLabel: "Amount", lines: INVOICE, source: { kind: "car-iq-invoice", fileUrl: null, fileName: "", invoiceNo: "77" } }, ...over });
  const swipe = (date: string, posted: string, driver: string, amount: number) => ({ ...line(date, amount), driver, posted });
  const NOV = [
    bill("col", "cariq_transactions", 41.5, { branch: "Columbus", lineItems: [swipe("2026-11-01", "2026-11-02", "Aaron Brown", 41.5)] }),
    bill("mem", "cariq_transactions", 60, { branch: "Memphis", lineItems: [swipe("2026-11-02", "2026-11-03", "Carl Davis", 60)] }),
    bill("sav", "cariq_transactions", 35, { branch: "Savannah", lineItems: [swipe("2026-11-03", "2026-11-03", "Evan Ford", 35)] }),
  ];
  const added = (rows: Row[], bills: Bill[]) => {
    const placements = placeOtherExpenses(rows, bills);
    const list = otherExpenseRows({ rows: rows.map((r) => ({ account: "", receipts: [], createdByName: "", createdAt: "2026-12-10", updatedByName: null, ...r })) as unknown as CompanyExpense[], bills: bills as unknown as BranchExpense[], placements, partsOf: (r) => [r], from: "", to: "" });
    return list.filter(inTotal).map((e) => [e.branch, e.category, e.otherLabel, e.amount]).sort();
  };

  it("a bulk Car IQ invoice: swipes in a branch's bill aren't added again, missing ones are, under their branch", () => {
    // Only November's transactions were imported: the two October swipes are nowhere else.
    expect(placeOtherExpenses([bulk()], NOV).get("inv")).toMatchObject({ status: "counted", reason: "3 of 5 swipes are already in CarIQ Transactions; the other 2 are added" });
    expect(added([bulk()], NOV)).toEqual([["Columbus", "cariq_transactions", "", 40], ["Company", "other_expenses", "Car IQ fees", 20], ["Memphis", "cariq_transactions", "", 55.1]]);
    // October imported too → only the fees are left to add.
    const oct = [
      bill("col10", "cariq_transactions", 40, { branch: "Columbus", lineItems: [swipe("2026-10-29", "2026-10-30", "Aaron Brown", 40)] }),
      bill("mem10", "cariq_transactions", 55.1, { branch: "Memphis", lineItems: [swipe("2026-10-31", "2026-10-31", "Carl Davis", 55.1)] }),
    ];
    expect(added([bulk()], [...NOV, ...oct])).toEqual([["Company", "other_expenses", "Car IQ fees", 20]]);
    // No transactions at all → the whole invoice, split by branch.
    expect(added([bulk()], [])).toEqual([["Columbus", "cariq_transactions", "", 81.5], ["Company", "other_expenses", "Car IQ fees", 20], ["Memphis", "cariq_transactions", "", 115.1], ["Savannah", "cariq_transactions", "", 35]]);
    // Entered twice by mistake → counted once.
    expect(added([bulk(), { ...bulk(), id: "again" }], NOV)).toEqual(added([bulk()], NOV));
  });

  it("one swipe is on one invoice: two same-amount fill-ups need two swipes", () => {
    const two = bulk({ amount: 80, breakdown: { columns: COLS, amountLabel: "Amount", lines: [on("11/02/2026", "Memphis", "CARL D", 40), on("11/03/2026", "Memphis", "CARL D", 40)] } });
    const one = [bill("mem", "cariq_transactions", 40, { branch: "Memphis", lineItems: [swipe("2026-11-02", "2026-11-02", "Carl Davis", 40)] })];
    expect(added([two], one)).toEqual([["Memphis", "cariq_transactions", "", 40]]);
  });

  it("compares the invoice with our transactions per branch, for the picked dates", () => {
    const bills = [...NOV, bill("mob", "cariq_transactions", 12, { branch: "Mobile", lineItems: [swipe("2026-11-01", "2026-11-02", "Greg H", 12)] })];
    const check = checkCarIqInvoices([bulk()], bills);
    const all = compareCarIq(check, "", "", (b) => b);
    expect(all.rows.map((r) => [r.branch, r.invoice.amount, r.ours.amount, r.diff, r.missing.length, r.extra.length])).toEqual([
      ["Columbus", 81.5, 41.5, 40, 1, 0], ["Memphis", 115.1, 60, 55.1, 1, 0], ["Mobile", 0, 12, -12, 0, 1], ["Savannah", 35, 35, 0, 0, 0],
    ]);
    expect(all.total).toEqual({ invoice: { amount: 231.6, n: 5 }, ours: { amount: 148.5, n: 4 }, diff: 83.1 });
    expect(all.fees).toBe(20);
    // November only: the October lines are another month's.
    expect(compareCarIq(check, "2026-11-01", "2026-11-30", (b) => b).total).toEqual({ invoice: { amount: 136.5, n: 3 }, ours: { amount: 148.5, n: 4 }, diff: -12 });
  });

  it("Car IQ counts by the posted day; one spelling per branch", () => {
    const bills = [
      bill("a", "cariq_transactions", 100, { branch: "Jackson,MS", lineItems: [swipe("2026-10-31", "2026-11-02", "A", 30), swipe("2026-11-07", "2026-11-09", "A", 70)] }),
      bill("b", "lease", 900, { branch: "Jackson, MS" }),
    ] as unknown as BranchExpense[];
    expect(billsBetween(bills, "2026-11-02", "2026-11-08").filter((b) => b.category === "cariq_transactions").map((b) => b.amount)).toEqual([30]);
    expect([...new Set(billsBetween(bills, "", "").map((b) => b.branch))]).toEqual(["Jackson, MS"]);
    // Only the ones with no posted date, in the dates.
    const some = carIqSwipes([{ ...bills[0], lineItems: [swipe("2026-11-04", "", "A", 7), swipe("2026-11-03", "", "A", 5), swipe("2026-10-03", "", "A", 6), swipe("2026-11-05", "2026-11-06", "A", 8)] }] as unknown as BranchExpense[]);
    expect(swipesWithoutPosted(some, "2026-11-02", "2026-11-08").map((s) => s.amount)).toEqual([5, 7]);
  });

  // ── Fuel bought on a Flash Tech trip is shown under the trip's branch ──
  const PEOPLE = [
    { id: "p1", display_name: "Aaron Brown", assigned_branch: "Columbus" },
    { id: "p2", display_name: "Carl Davis", assigned_branch: "Memphis" },
    { id: "p3", display_name: "Evan Ford", assigned_branch: "Savannah" },
  ];
  const trip = (id: string, name: string, to: string, startDate: string, endDate: string, status = "Closed") => ({ technicianProfileId: id, technicianName: name, destinationLocation: to, startDate, endDate, status });
  const OURS = ["Asheville", "Columbus", "Memphis", "Mobile", "Savannah"];
  const branchOf = (n: string) => OURS.find((b) => b === n.replace(/, GA$/, "")) ?? null;
  const full = (id: string, branch: string, lines: ReturnType<typeof swipe>[], over: Partial<BranchExpense> = {}) =>
    ({ ...bill(id, "cariq_transactions", Math.round(lines.reduce((s, l) => s + l.amount, 0) * 100) / 100, { branch, lineItems: lines }), otherLabel: "", vendor: "CarIQ", accountNumber: "", notes: "", receipts: [{ url: "u", path: "p", name: "n" }], createdByName: "", createdAt: "2026-11-10", ...over }) as unknown as BranchExpense;
  const shown = (bills: BranchExpense[]) => bills.map((b) => [b.branch, b.amount, b.lineItems.length]).sort();
  const total = (bills: BranchExpense[]) => Math.round(bills.reduce((s, b) => s + b.amount, 0) * 100) / 100;

  it("fuel bought on a trip goes to the trip's branch, only on the trip's days; the total is the same", () => {
    const saved = [
      full("col", "Columbus", [swipe("2026-11-01", "2026-11-02", "Aaron Brow", 40), swipe("2026-11-05", "2026-11-06", "Aaron Brow", 50), swipe("2026-11-06", "2026-11-09", "Aaron Brow", 30)]),
      full("mem", "Memphis", [swipe("2026-11-05", "2026-11-05", "Carl Davis", 20)]),
      full("sav", "Savannah", [swipe("2026-11-05", "2026-11-05", "Evan Ford", 10)]),
    ];
    const before = JSON.stringify(saved);
    const at = whereTheyWorked(PEOPLE, [trip("p1", "Aaron Brown", "Memphis", "2026-11-04", "2026-11-06"), trip("p3", "Evan Ford", "Asheville", "2026-11-05", "2026-11-07"), trip("p2", "Carl Davis", "Savannah", "2026-11-01", "2026-11-30", "Cancelled")], branchOf);
    const out = moveTripSwipes(saved, at);
    expect(shown(out)).toEqual([["Asheville", 10, 1], ["Columbus", 40, 1], ["Memphis", 100, 3], ["Savannah", 0, 0]]);
    expect(total(out)).toBe(total(saved));
    // The saved bills aren't touched, and a branch with only trips' fuel has nothing to edit.
    expect(JSON.stringify(saved)).toBe(before);
    expect(out.filter((b) => b.shownOnly).map((b) => [b.branch, b.receipts.length])).toEqual([["Asheville", 0]]);
    const mem = out.find((b) => b.id === "mem")!;
    expect(mem.lineItems.map((l) => [l.date, (l as { homeBranch?: string }).homeBranch ?? ""])).toEqual([["2026-11-05", ""], ["2026-11-05", "Columbus"], ["2026-11-06", "Columbus"]]);
    expect(mem.movedIn).toEqual({ amount: 80, n: 2, branches: ["Columbus"] });
    expect(out.find((b) => b.id === "col")!.movedOut).toEqual({ amount: 80, n: 2, branches: ["Memphis"] });
    // No trips, a trip to their own branch or to a place that isn't ours: nothing moves.
    for (const t of [[], [trip("p1", "Aaron Brown", "Columbus, GA", "2026-11-01", "2026-11-30")], [trip("p1", "Aaron Brown", "Las Vegas", "2026-11-01", "2026-11-30")]])
      expect(shown(moveTripSwipes(saved, whereTheyWorked(PEOPLE, t, branchOf)))).toEqual(shown(saved));
  });

  it("trips never change the total, whatever the dates and also for a bill changed by hand", () => {
    const saved = [
      full("col", "Columbus", [swipe("2026-10-31", "2026-11-02", "Aaron Brown", 40.1), swipe("2026-11-05", "2026-11-06", "Aaron Brown", 50.22), swipe("2026-11-06", "2026-11-09", "Aaron Brown", 30.33)], { amount: 100 }),
      full("mem", "Memphis", [swipe("2026-11-02", "2026-11-03", "Carl Davis", 20.07), swipe("2026-11-12", "2026-11-13", "Carl Davis", 61)]),
      full("typed", "Savannah", [], { amount: 500 }),
    ];
    const at = whereTheyWorked(PEOPLE, [trip("p1", "Aaron Brown", "Memphis", "2026-10-30", "2026-11-05"), trip("p2", "Carl Davis", "Savannah", "2026-11-10", "2026-11-14"), trip("p1", "Aaron Brown", "Savannah", "2026-11-06", "2026-11-06")], branchOf);
    const days = Array.from({ length: 24 }, (_, i) => new Date(Date.UTC(2026, 9, 28 + i)).toISOString().slice(0, 10));
    for (const a of days) for (const z of days) {
      if (a > z) continue;
      const plain = billsBetween(saved, a, z);
      const moved = moveTripSwipes(plain, at, saved);
      expect(total(moved)).toBe(total(plain));
      expect(moved.reduce((s, b) => s + b.lineItems.length, 0)).toBe(plain.reduce((s, b) => s + b.lineItems.length, 0));
      expect(new Set(moved.map((b) => b.id)).size).toBe(moved.length);
    }
    // Memphis' own bill is used even when none of its own swipes are in the dates, so Edit still opens the right one.
    expect(moveTripSwipes(billsBetween(saved, "2026-11-06", "2026-11-06"), at, saved).map((b) => [b.id, b.branch, b.amount]).sort()).toEqual([["col", "Columbus", 0], ["mem", "Memphis", 50.22], ["typed", "Savannah", 500]]);
  });

  it("the invoice uses the same branch, so only swipes that are really missing are left, and the amount added is the same", () => {
    // The invoice goes by the station (Savannah, Mobile), our bills by the driver's own branch.
    const lines = [on("11/02/2026", "Mobile", "AARON B", 41.5), on("11/03/2026", "Savannah", "CARL D", 60), on("11/03/2026", "Mobile", "EVAN F", 35), on("11/03/2026", "Mobile", "AARON B", 12.25)];
    const inv = bulk({ amount: 148.75, breakdown: { columns: COLS, amountLabel: "Amount", lines } });
    const check = checkCarIqInvoices([inv], NOV);
    const at = whereTheyWorked(PEOPLE, [trip("p1", "Aaron Brown", "Asheville", "2026-10-31", "2026-11-04")], branchOf);
    const same = checkWhereTheyWorked(check, at);
    expect(compareCarIq(same, "", "", (b) => b).rows.map((r) => [r.branch, r.invoice.amount, r.ours.amount, r.missing.length, r.extra.length])).toEqual([
      ["Asheville", 53.75, 41.5, 1, 0], ["Memphis", 60, 60, 0, 0], ["Savannah", 35, 35, 0, 0],
    ]);
    const extra = (c: typeof check) => placeOtherExpenses([inv], NOV, (r) => [r.branch], c).get("inv")!.extra!.map((x) => [x.branch, x.amount, x.swipes]);
    expect(extra(check)).toEqual([["Mobile", 12.25, 1]]);
    expect(extra(same)).toEqual([["Asheville", 12.25, 1]]);
  });
});

describe("car rentals: the bank's charge and the employee's request", () => {
  const rent = (person: string, from: string, to: string, amount: number, note = "", date = from) => ({ ...line(date, amount), driver: person, merchant: note, address: `${from} – ${to}`, sourceId: `${person}${from}` });
  const rentals = (branch: string, ...lineItems: ReturnType<typeof rent>[]) => bill(`r-${branch}`, "rental_car", lineItems.reduce((s, l) => s + l.amount, 0), { branch, lineItems });
  const pay = (id: string, expenseDate: string, amount: number, branch: string, memo = "Car Rental") => row(id, "Travel", amount, { expenseDate, branch, memo });

  it("goes by the rental's days, not the day the request was made", () => {
    const out = placeOtherExpenses([pay("a", "2026-10-21", 1042.58, "Savannah, GA")], [rentals("Savannah", rent("Avery", "2026-10-03", "2026-10-17", 1039.2, "", "2026-09-01"))]);
    expect(out.get("a")!.status).toBe("counted");
    expect(out.get("a")!.reason).toBe("Already in Rental Car — Savannah: Avery, Oct 3 – Oct 17, $1,039.20 on the request");
  });
  it("picks the right rental when two are close, and a cent of rounding is fine", () => {
    const bills = [rentals("St. Louis", rent("Cole", "2026-10-24", "2026-11-06", 775.99)), rentals("Columbus", rent("Smith", "2026-10-08", "2026-10-23", 775.1))];
    expect(placeOtherExpenses([pay("a", "2026-10-27", 775.09, "Columbus, GA")], bills).get("a")!.reason).toContain("Smith");
  });
  it("never goes with food, a hotel, or a rental that hadn't started", () => {
    const food = bill("f", "food", 271.92, { branch: "Savannah", lineItems: [line("2026-11-16", 200), line("2026-11-17", 71.92)] });
    const hotel = bill("h", "travel_lodging", 271.53, { branch: "Chattanooga", lineItems: [line("2026-11-25", 271.53)] });
    expect(status([pay("a", "2026-11-26", 271.53, "Chattanooga, TN")], [food, hotel])).toEqual({ a: "added" });
    expect(status([pay("a", "2026-10-01", 793.97, "Savannah, GA")], [rentals("St. Louis", rent("Cole", "2026-10-10", "2026-10-24", 798.82))])).toEqual({ a: "added" });
  });
  it("reads the real amount from the request's note", () => {
    const bills = [rentals("Little Rock", rent("Blake", "2026-09-22", "2026-10-02", 490.53, "Car rental (Enterprise) — Brown — 9/22 to 10/2 — 560.31 final"))];
    expect(status([pay("a", "2026-10-04", 560.31, "Little Rock, AR")], bills)).toEqual({ a: "counted" });
  });
  it("too far apart to be sure: stays in the total and says which request it may be", () => {
    const out = placeOtherExpenses([pay("a", "2026-11-16", 1381.53, "Huntsville, AL"), pay("b", "2026-11-04", 2790.51, "St. Louis, MO")], [
      rentals("Huntsville", rent("Morgan", "2026-10-19", "2026-11-14", 634.37)), rentals("St. Louis", rent("Reese", "2026-10-26", "2026-10-30", 391.32)),
    ]);
    expect(out.get("a")).toMatchObject({ status: "added", maybe: { billId: "r-Huntsville", record: "Morgan2026-10-19", person: "Morgan", branch: "Huntsville", days: "Oct 19 – Nov 14", amount: 634.37 } });
    expect(out.get("b")).toEqual({ status: "added", reason: "", byHand: false });
  });
  it("one request covers one charge, a charge given back covers none", () => {
    const bills = [rentals("Wilmington", rent("Quinn", "2026-11-16", "2026-11-20", 283.49))];
    expect(Object.values(status([pay("a", "2026-11-23", 283.49, "Wilmington, NC"), pay("b", "2026-11-24", 283.49, "Wilmington, NC")], bills)).sort()).toEqual(["added", "counted"]);
    const out = placeOtherExpenses([pay("a", "2026-11-21", 283.49, "Wilmington, NC"), pay("back", "2026-11-21", -283.49, "Wilmington, NC"), pay("real", "2026-11-23", 283.49, "Wilmington, NC")], bills);
    expect(["a", "back", "real"].map((id) => out.get(id)!.status)).toEqual(["added", "added", "counted"]);
  });
  it("a charge with someone's name only goes with that person", () => {
    const bills = [rentals("Memphis", rent("Test Driver", "2026-10-05", "2026-10-16", 564.79))];
    expect(status([pay("a", "2026-10-18", 564.79, "Company", "Car Rental - SOMEONE ELSE")], bills)).toEqual({ a: "added" });
    expect(status([pay("a", "2026-10-18", 560, "Company", "Car Rental - TEST DRIVER")], bills)).toEqual({ a: "counted" });
  });
});
