import { describe, expect, it } from "vitest";
import { branchBreakdown } from "./branchCommissionBreakdown";
import { CONDITION4_LEFT_OUT_SINCE } from "./supabase/branchCommissionTech";

const t = (name: string, completionPct: number, ltpPct: number, completedTickets: number, isTrainee = false) => ({ name, completionPct, ltpPct, completedTickets, isTrainee });

describe("branchBreakdown", () => {
  it("Columbus: both targets missed, Condition 3", () => {
    const b = branchBreakdown([t("A", 50, 50.17, 20), t("B", 44.1, 50.17, 12), t("C", 13, 50.17, 2), t("D", 0, 0, 0)]);
    expect(b.techs.map((x) => x.counted)).toEqual(["average", "average", "condition4", "blank"]);
    expect(b.techs[2].why).toBe("Condition 4 (Completion under 35%), left out");
    expect(b.completion).toBe("(50.00% + 44.10%) ÷ 2 = 47.05%");
    expect(b.ltp).toBe("50.17%, the same for each technician");
    expect(b.tickets).toBe("20 + 12 = 32");
    expect(b.checks.map((c) => c.pass)).toEqual([true, true, false, false]);
    expect(b.verdict).toBe("Both targets missed: Condition 3.");
    expect(b.pay).toBe("$2.50 × 32 tickets = $80.00");
    expect(b.paidEarlier).toBe(false);
  });

  it("Atlanta: one target missed, Condition 2; trainee and no-ticket techs shown as such", () => {
    const b = branchBreakdown([t("A", 36.8, 41.08, 8), t("B", 61.1, 41.08, 19), t("C", 47.1, 41.08, 13), t("D", 21.03, 41.08, 21), t("E", 90, 20, 50, true), t("F", 70, 41.08, 0)]);
    expect(b.techs.map((x) => x.counted)).toEqual(["average", "average", "average", "condition4", "trainee", "noTickets"]);
    expect(b.completion).toBe("(36.80% + 61.10% + 47.10%) ÷ 3 = 48.33%");
    expect(b.tickets).toBe("8 + 19 + 13 = 40");
    expect(b.verdict).toBe("One target missed: Condition 2.");
    expect(b.pay).toBe("$5.00 × 40 tickets = $200.00");
  });

  it("a week paid before the Condition 4 change shows the old working", () => {
    const paidAt = new Date(Date.parse(CONDITION4_LEFT_OUT_SINCE) - 1000).toISOString();
    const b = branchBreakdown([t("A", 36.8, 41.08, 8), t("B", 61.1, 41.08, 19), t("C", 47.1, 41.08, 13), t("D", 21.03, 41.08, 21)], null, paidAt);
    expect(b.paidEarlier).toBe(true);
    expect(b.techs.every((x) => x.counted === "average")).toBe(true);
    expect(b.completion).toBe("(36.80% × 8 + 61.10% × 19 + 47.10% × 13 + 21.03% × 21) ÷ 61 = 41.10%");
    expect(b.pay).toBe("$5.00 × 61 tickets = $305.00");
  });

  it("typed-in branch total, Condition 4 branch, everyone Condition 4, nobody counted", () => {
    const typed = branchBreakdown([t("A", 60, 40, 0), t("B", 55, 40, 0)], 30);
    expect([typed.completion, typed.tickets, typed.pay]).toEqual(["(60.00% + 55.00%) ÷ 2 = 57.50%", "30, typed in for the whole branch", "$10.00 × 30 tickets = $300.00"]);
    const highLtp = branchBreakdown([t("A", 60, 69, 10), t("B", 60, 75, 10)]);
    expect([highLtp.techs[1].why, highLtp.verdict]).toEqual(["Condition 4 (LTP over 70%), left out", "One target missed: Condition 2."]);
    const all4 = branchBreakdown([t("A", 20, 40, 5)]);
    expect([all4.checks.length, all4.verdict, all4.pay]).toEqual([0, "Everyone with numbers is Condition 4, so the branch gets no commission.", "No commission: $0.00"]);
    const none = branchBreakdown([t("A", 0, 0, 0)]);
    expect([none.verdict, none.pay, none.completion, none.checks.length]).toEqual(["No numbers entered yet.", "No commission: $0.00", "0.00% (no numbers yet)", 0]);
    const traineesOnly = branchBreakdown([t("A", 60, 40, 10, true)]);
    expect([traineesOnly.verdict, traineesOnly.pay]).toEqual(["No counted technicians, so there's nothing to pay.", "No commission: $0.00"]);
  });
});
