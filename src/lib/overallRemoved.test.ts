import { describe, expect, it } from "vitest";
import { findDuplicates, type DuplicateItem } from "./overallDuplicates";
import { billKey, entryKey, lineKeys, sourceKey, takeOutRemoved, type RemovedLine } from "./overallRemoved";
import type { BranchExpense, BranchExpenseLine } from "./branchExpenses";

const line = (driver: string, amount: number, sourceId?: string, o: Partial<BranchExpenseLine> = {}): BranchExpenseLine => ({ date: "2026-11-15", time: "", driver, vehicle: "", service: "", merchant: "", address: "", amount, sourceId, ...o });
const bill = (id: string, category: BranchExpense["category"], lineItems: BranchExpenseLine[], o: Partial<BranchExpense> = {}): BranchExpense => ({
  id, branch: "Memphis", category, otherLabel: "", vendor: "", accountNumber: "", amount: Math.round(lineItems.reduce((s, l) => s + l.amount, 0) * 100) / 100, expenseDate: "2026-11-01",
  periodStart: null, periodEnd: null, notes: "", receipts: [], lineItems, createdByName: null, createdAt: "", updatedByName: null, updatedAt: "", ...o,
});
const click = (x: DuplicateItem, at = "2026-12-15T10:00:00Z"): RemovedLine[] => x.take!.map((t) => ({ ...t, label: x.title, by: "Test", at }));
const groupsOf = (bills: BranchExpense[]) => findDuplicates({ bills, entries: [], isCounted: () => true }).groups;
const total = (bills: BranchExpense[]) => Math.round(bills.reduce((s, b) => s + b.amount, 0) * 100) / 100;
const none = () => false;

describe("Remove in the duplicate check", () => {
  const pay = { periodStart: "2026-09-27", periodEnd: "2026-10-10", vendor: "AHS Payroll" };
  it("a person paid twice: one click, one pay left, and it's not listed any more", () => {
    const bills = [bill("p", "ph_office_payroll", [line("Pat", 576.92, "payroll:1"), line("Pat", 576.92, "payroll:2"), line("Ann", 500, "payroll:3")], pay)];
    const item = groupsOf(bills)[0].items[1];
    const out = takeOutRemoved(bills, click(item), none);
    expect(total(out.bills)).toBe(1076.92);
    expect(out.bills[0].lineItems.map((l) => l.sourceId)).toEqual(["payroll:1", "payroll:3"]);
    expect(out.bills[0].takenOut).toEqual({ n: 1, amount: 576.92 });
    expect(groupsOf(out.bills)).toEqual([]);
    expect(bills[0].lineItems.length).toBe(3); // the saved bill isn't touched
  });
  it("counts again by itself when the other copy is deleted or the amount is corrected", () => {
    const two = bill("p", "ph_office_payroll", [line("Pat", 576.92, "payroll:1"), line("Pat", 576.92, "payroll:2")], pay);
    const removed = click(groupsOf([two])[0].items[1]);
    const onlyRemoved = bill("p", "ph_office_payroll", [line("Pat", 576.92, "payroll:2")], pay);
    expect(takeOutRemoved([onlyRemoved], removed, none)).toEqual({ bills: [onlyRemoved], active: [] });
    const corrected = bill("p", "ph_office_payroll", [line("Pat", 576.92, "payroll:1"), line("Pat", 300, "payroll:2")], pay);
    expect(total(takeOutRemoved([corrected], removed, none).bills)).toBe(876.92);
  });
  it("both copies can never go", () => {
    const b = bill("r", "rental_car", [line("Avery", 443.72, "a"), line("Avery", 443.72, "b")]);
    const [x, y] = groupsOf([b])[0].items;
    expect(total(takeOutRemoved([b], [...click(x, "2026-12-15T10:00:00Z"), ...click(y, "2026-12-15T10:01:00Z")], none).bills)).toBe(443.72);
  });
  it("three copies: two clicks leave one", () => {
    const bills = [bill("r", "rental_car", [line("Jamie", 408.97, "a")], { branch: "Richmond" }), bill("s", "rental_car", [line("Jamie", 408.97, "b"), line("Jamie", 408.97, "c")], { branch: "Savannah" })];
    const first = groupsOf(bills)[0];
    expect(first.items.length).toBe(3);
    const one = click(first.items[0]);
    const after = takeOutRemoved(bills, one, none).bills;
    expect(after.length).toBe(1); // Richmond's bill had only that line
    const second = groupsOf(after)[0];
    expect(second.why).toContain("twice");
    expect(total(takeOutRemoved(bills, [...one, ...click(second.items[1], "2026-12-15T10:05:00Z")], none).bills)).toBe(408.97);
  });
  it("a rental request stays out only while its bank charge is in the total", () => {
    const b = bill("r", "rental_car", [line("Morgan", 634.37, "q")]);
    const removed: RemovedLine[] = [{ key: sourceKey("q"), twin: entryKey("e"), amount: 634.37, label: "", by: "", at: "1" }];
    expect(takeOutRemoved([b], removed, (id) => id === "e").bills).toEqual([]);
    expect(total(takeOutRemoved([b], removed, none).bills)).toBe(634.37);
  });
  it("the same swipes in two bills, and a swipe twice in one bill", () => {
    const s = [line("Evan", 52.4, undefined, { time: "07:49" }), line("Evan", 60, undefined, { time: "09:11" })];
    const bills = [bill("a", "cariq_transactions", s), bill("b", "cariq_transactions", [...s, line("Carl", 20, undefined, { time: "08:00" })])];
    expect(total(takeOutRemoved(bills, click(groupsOf(bills)[0].items[1]), none).bills)).toBe(132.4);
    const twice = [bill("c", "cariq_transactions", [s[0], { ...s[0] }, s[1]])];
    const g = groupsOf(twice)[0];
    expect(g.items.length).toBe(1);
    expect(total(takeOutRemoved(twice, click(g.items[0]), none).bills)).toBe(112.4);
  });
  it("a bill typed twice, and two whole payroll runs", () => {
    const typed = [bill("a", "lease", [], { amount: 2500, vendor: "Cherry" }), bill("b", "lease", [], { amount: 2500, vendor: "Cherry" })];
    const out = takeOutRemoved(typed, click(groupsOf(typed)[0].items[1]), none);
    expect(out.bills.map((b) => billKey(b))).toEqual(["bill:a"]);
    const runs = [
      bill("x", "us_office_payroll", [line("Robin", 1277.39, "payroll:1"), line("Drew", 1461.28, "payroll:2")], { periodStart: "2026-10-25", periodEnd: "2026-11-07" }),
      bill("y", "us_office_payroll", [line("Robin", 653.25, "payroll:3"), line("Drew", 732.24, "payroll:4"), line("Zed", 10, "payroll:5")], { periodStart: "2026-10-26", periodEnd: "2026-10-30" }),
    ];
    expect(total(takeOutRemoved(runs, click(groupsOf(runs)[0].items[1]), none).bills)).toBe(2748.67);
  });
  it("equal lines in a bill have their own keys", () => {
    expect(new Set(lineKeys(bill("a", "gas", [line("A", 5), line("A", 5), line("B", 5)]))).size).toBe(3);
  });
});
