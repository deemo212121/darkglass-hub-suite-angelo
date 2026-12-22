import { describe, expect, it } from "vitest";
import { buildPayrollFill, finalPay, mileageInBills, payrollBillLine, payrollNote, planPayrollSync, splitCustomRuns, type PayrollPay, type PayrollRunLine, type ReviewedPay } from "./branchPayroll";

const pay = (id: string, over: Partial<PayrollPay> = {}): PayrollPay => ({
  id, periodStart: "2026-11-09", periodEnd: "2026-11-22", profileId: id, name: `P${id}`, branch: "Memphis", group: "TECH", amount: 1000, ...over,
});

describe("buildPayrollFill", () => {
  const pays = [
    pay("1"), pay("2", { amount: 500.5 }),
    pay("3", { periodStart: "2026-10-26", periodEnd: "2026-11-08" }),
    pay("4", { periodStart: "2026-10-12", periodEnd: "2026-10-25" }),
    pay("5", { group: "US", amount: 2000 }),
    pay("6", { group: "PH", amount: 300 }),
    pay("7", { group: "MX" }),
    pay("8", { branch: "Atlanta" }),
    pay("9", { amount: 0 }),
  ];
  it("groups each line by pay period, counting a period in the month it ends", () => {
    const out = buildPayrollFill(pays, "memphis", "2026-11", new Set());
    expect(out.tech_payroll.map((x) => [x.start, x.end, x.total, x.pays.length])).toEqual([
      ["2026-10-26", "2026-11-08", 1000, 1],
      ["2026-11-09", "2026-11-22", 1500.5, 2],
    ]);
    // US office staff, and Mexico staff under US Office Payroll too: 2000 + 1000.
    expect(out.us_office_payroll.map((x) => x.total)).toEqual([3000]);
    expect(out.ph_office_payroll.map((x) => x.total)).toEqual([300]);
    // Oct 26 – Nov 8 is November's only — October doesn't get it too.
    expect(buildPayrollFill(pays, "Memphis", "2026-10", new Set()).tech_payroll.map((x) => x.end)).toEqual(["2026-10-25"]);
  });
  it("skips pay already saved in a bill", () => {
    const used = new Set([payrollBillLine(pays[0]).sourceId!]);
    const out = buildPayrollFill(pays, "Memphis", "2026-11", used);
    expect(out.tech_payroll[1]).toMatchObject({ total: 500.5 });
    expect(payrollNote(out.tech_payroll[1])).toBe("From payroll: 1 person");
  });
});

describe("finalPay", () => {
  const P = { periodStart: "2026-11-22", periodEnd: "2026-12-05" };
  const line = (profileId: string, gross: number, over: Partial<PayrollRunLine> = {}): PayrollRunLine => ({ id: `li-${profileId}`, profileId, ...P, gross, extra: 0, ...over });
  const report = (profileId: string, total: number, over: Partial<ReviewedPay> = {}): ReviewedPay => ({ id: profileId, profileId, ...P, total, reimbursement: 0, ...over });
  const isTech = (id: string) => id.startsWith("t");
  const none = () => 0;
  const run = (lines: PayrollRunLine[], reviews: ReviewedPay[], mileage: (id: string, a: string, b: string) => number = none) =>
    finalPay(lines, reviews, isTech, mileage).map((p) => [p.id, p.amount, p.mileage]).sort((a, b) => String(a[0]).localeCompare(String(b[0])));

  it("technicians missing from the run come from their reviewed report; everyone else from the run", () => {
    expect(run([line("office", 800)], [report("t1", 1500), report("t2", 1200.5)])).toEqual([["li-office", 800, 0], ["review:t1", 1500, 0], ["review:t2", 1200.5, 0]]);
  });
  it("a saved technician uses the report once, not both", () => {
    expect(run([line("t1", 400, { extra: 50 })], [report("t1", 1500)])).toEqual([["li-t1", 1550, 0]]);
    expect(run([line("t1", 400)], [])).toEqual([["li-t1", 400, 0]]);
    expect(run([line("t1", 400)], [report("t1", 0)])).toEqual([["li-t1", 400, 0]]);
  });
  it("an office person's two payslips stay as saved", () => {
    expect(run([line("o1", 900, { id: "a" }), line("o1", 300, { id: "b" })], [report("o1", 310)])).toEqual([["a", 900, 0], ["b", 300, 0]]);
  });
  it("odd dates and days already paid in another run are left out", () => {
    expect(run([], [report("t1", 99, { periodStart: "2026-11-25", periodEnd: "2026-11-30" })])).toEqual([]);
    expect(run([line("t1", 700, { periodStart: "2026-11-29", periodEnd: "2026-12-12" })], [report("t1", 1500)])).toEqual([["li-t1", 700, 0]]);
  });
  it("takes out only the mileage the Mileage lines already have", () => {
    const bills = [
      { category: "cariq_mileage", lineItems: [{ driver: "T1", date: "2026-11-21", amount: 999 }, { driver: "t1 ", date: "2026-11-22", amount: 30 }] },
      { category: "non_cariq_mileage", lineItems: [{ driver: "T1", date: "2026-12-05", amount: 20.25 }, { driver: "T2", date: "2026-12-01", amount: 80 }] },
      { category: "gas", lineItems: [{ driver: "T1", date: "2026-12-01", amount: 40 }] },
    ];
    const inBills = mileageInBills(bills);
    expect(run([], [report("t1", 1500, { reimbursement: 70 }), report("t2", 1000, { reimbursement: 60 }), report("t3", 500, { reimbursement: 45 })], inBills))
      .toEqual([["review:t1", 1449.75, 50.25], ["review:t2", 940, 60], ["review:t3", 500, 0]]);
  });
  it("pay below $0 (deductions over the pay) counts, like Payroll History", () => {
    // Jackson, MS Nov 22 – Dec 5: the report came to -$44.99; no mileage is taken off a negative pay.
    expect(run([], [report("t1", -44.99, { reimbursement: 15 })], () => 15)).toEqual([["review:t1", -44.99, 0]]);
    // A saved technician whose report is below $0 uses the report, as Payroll History does.
    expect(run([line("t1", 400)], [report("t1", -44.99)])).toEqual([["li-t1", -44.99, 0]]);
  });
  it("a branch's bill takes the below-$0 pay off; a branch below $0 has no bill and is listed", () => {
    const p = (id: string, amount: number, branch = "Jackson, MS"): PayrollPay => ({ id, ...P, profileId: id, name: id, branch, group: "TECH", amount });
    const plan = planPayrollSync([p("a", 1850.73), p("b", -44.99), p("c", -10, "Norfolk"), p("d", 0, "Norfolk")], []);
    expect(plan.create.map((g) => [g.branch, g.total, g.pays.length])).toEqual([["Jackson, MS", 1805.74, 2]]);
    expect(plan.belowZero.map((g) => [g.branch, g.total])).toEqual([["Norfolk", -10]]);
    // Its old bill goes instead of keeping an amount Payroll History no longer has.
    const old = { id: "old", branch: "Norfolk", category: "tech_payroll", vendor: "AHS Payroll", amount: 90, expenseDate: "2026-12-01", ...P, receipts: [], lineItems: [] };
    expect(planPayrollSync([p("c", -10, "Norfolk")], [old]).remove).toEqual(["old"]);
    expect(buildPayrollFill([p("a", 1850.73), p("b", -44.99)], "Jackson, MS", "2026-12", new Set()).tech_payroll.map((x) => x.total)).toEqual([1805.74]);
  });
  it("Mexico staff go under US Office Payroll, in a Mexico branch bill", () => {
    const plan = planPayrollSync([{ id: "li-mx", ...P, profileId: "mx1", name: "MX1", branch: "Mexico", group: "MX", amount: 900 }], []);
    expect(plan.create.map((g) => [g.branch, g.category, g.total])).toEqual([["Mexico", "us_office_payroll", 900]]);
  });
  it("one bill per branch, and generating payroll later doesn't add a second one", () => {
    const pays = (id: string): PayrollPay[] => [{ id, ...P, profileId: "t1", name: "T1", branch: "Memphis", group: "TECH", amount: 1500 }];
    const first = planPayrollSync(pays("review:t1"), []);
    expect(first.create.map((g) => [g.branch, g.category, g.total])).toEqual([["Memphis", "tech_payroll", 1500]]);
    const bill = { id: "b", branch: "Memphis", category: "tech_payroll", vendor: "AHS Payroll", amount: 1500, expenseDate: "2026-12-01", ...P, receipts: [], lineItems: first.create[0].pays.map(payrollBillLine) };
    const next = planPayrollSync(pays("li-1"), [bill]);
    expect([next.create, next.update, next.remove]).toEqual([[], [], []]);
  });
});

describe("runs generated with custom dates", () => {
  const REAL = { periodStart: "2026-10-25", periodEnd: "2026-11-07" };
  const WEEK = { periodStart: "2026-10-26", periodEnd: "2026-10-30" };
  const line = (id: string, profileId: string, gross: number, dates = REAL): PayrollRunLine => ({ id, profileId, ...dates, gross, extra: 0 });
  const report = (profileId: string, total: number, dates = REAL): ReviewedPay => ({ id: profileId, profileId, ...dates, total, reimbursement: 0 });
  const isTech = (id: string) => id.startsWith("t");
  const paid = (lines: PayrollRunLine[], reviews: ReviewedPay[] = []) => finalPay(lines, reviews, isTech, () => 0).map((p) => [p.id, p.amount]).sort((a, b) => String(a[0]).localeCompare(String(b[0])));

  it("a week inside the real pay period isn't paid again", () => {
    expect(paid([line("a", "o1", 1277.39), line("a2", "o1", 653.25, WEEK), line("b", "o2", 1461.28), line("b2", "o2", 732.24, WEEK)])).toEqual([["a", 1277.39], ["b", 1461.28]]);
  });
  it("stays when it's the person's only pay for those days, or it's more than the real period", () => {
    expect(paid([line("a", "o1", 1277.39), line("b2", "o2", 732.24, WEEK)])).toEqual([["a", 1277.39], ["b2", 732.24]]);
    expect(paid([line("a", "o1", 0), line("a2", "o1", 653.25, WEEK)])).toEqual([["a", 0], ["a2", 653.25]]);
    expect(paid([line("a", "o1", 100), line("a2", "o1", 653.25, WEEK)])).toEqual([["a", 100], ["a2", 653.25]]);
  });
  it("a technician's full report replaces a few days' run", () => {
    const days = { periodStart: "2026-10-25", periodEnd: "2026-10-28" };
    expect(paid([line("x", "t1", 219.77, days)], [report("t1", 1824.49)])).toEqual([["review:t1", 1824.49]]);
    // In the office the report is only part of the pay, so their run stays and the report isn't added to it.
    expect(paid([line("x", "o1", 219.77, days)], [report("o1", 1824.49)])).toEqual([["x", 219.77]]);
  });
  it("one that touches two pay periods needs pay in both", () => {
    const long = { periodStart: "2026-10-11", periodEnd: "2026-10-25" };
    const before = { periodStart: "2026-10-11", periodEnd: "2026-10-24" };
    expect(splitCustomRuns([line("k", "p1", 238.94, long), line("k1", "p1", 234.05, before), line("k2", "p1", 458.38)], [], isTech).repeated.map((l) => l.id)).toEqual(["k"]);
    expect(splitCustomRuns([line("k", "p1", 238.94, long), line("k1", "p1", 234.05, before)], [], isTech).repeated).toEqual([]);
  });
  it("two payslips in one real pay period both stay", () => {
    expect(paid([line("a", "o1", 900), line("b", "o1", 300)])).toEqual([["a", 900], ["b", 300]]);
  });
});
