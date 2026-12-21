import { describe, expect, it } from "vitest";
import { CONDITION4_LEFT_OUT_SINCE, branchCommission, pctText, rollUpBranch, techCondition, techTotal } from "./branchCommissionTech";

const tierOf = (completionPct: number, ltpPct: number, isTrainee = false) => techCondition({ completionPct, ltpPct, isTrainee })?.tier ?? null;

const t = (completionPct: number, completedTickets: number, isTrainee = false, ltpPct = 41.08) => ({ completionPct, ltpPct, completedTickets, isTrainee });
const branch = [t(36, 8), t(61.1, 19), t(47.1, 13), t(21.3, 21), t(90, 50, true)];

describe("rollUpBranch", () => {
  it("leaves out trainees, and Condition 4 tickets but not their %; keeps 2 decimals", () => {
    const r = rollUpBranch(branch);
    expect([r.completionPct, r.ltpPct, r.completedTickets]).toEqual([41.12, 41.08, 40]);
    expect([r.counted, r.trainees, r.condition4, r.condition4Tickets, r.allCondition4]).toEqual([3, 1, 1, 21, false]);
    expect([pctText(r.completionPct), pctText(63), pctText(0)]).toEqual(["41.12%", "63.00%", "0.00%"]);
  });
});

describe("branchCommission", () => {
  const pay = (...a: Parameters<typeof branchCommission>) => { const r = branchCommission(...a); return [r.tier, r.completedTickets, r.earned]; };

  it("Condition 4 tickets aren't paid, and leaving them out doesn't raise the branch's Condition", () => {
    expect(pay(branch)).toEqual([2, 40, 200]);
    // Atlanta 12/6–12/12, as typed in the app.
    expect(pay([t(36.8, 8), t(61.1, 19), t(0, 0, false, 0), t(47.1, 13), t(21.03, 21)])).toEqual([2, 40, 200]);
  });

  it("a branch paid before the rule keeps the amount it was paid", () => {
    const before = new Date(Date.parse(CONDITION4_LEFT_OUT_SINCE) - 1000).toISOString();
    const after = new Date(Date.parse(CONDITION4_LEFT_OUT_SINCE) + 1000).toISOString();
    expect(pay(branch, null, before)).toEqual([2, 61, 305]);
    expect(pay(branch, null, after)).toEqual([2, 40, 200]);
  });

  it("only Condition 4 technicians: Condition 4, nothing paid, even if their average or a typed-in total would pay", () => {
    expect(pay([t(24.3, 8), t(0, 0, false, 0)])).toEqual([4, 0, 0]);
    expect(pay([t(20, 5, false, 40), t(90, 5, false, 80)])).toEqual([4, 0, 0]);
    expect(pay([t(24.3, 8)], 30)[2]).toBe(0);
  });

  it("a typed-in branch total is used as is; no numbers earns nothing", () => {
    expect(pay(branch, 55)).toEqual([2, 55, 275]);
    expect([pay([])[2], pay([t(0, 0, false, 0)])[2]]).toEqual([0, 0]);
  });
});

describe("techTotal", () => {
  it("own tickets at the rate of their own Condition: 1, 2, 3, 4", () => {
    expect([t(61.1, 19), t(36, 8), t(47.1, 13, false, 61.35), t(21.3, 21)].map(techTotal)).toEqual([190, 40, 32.5, 0]);
  });

  it("nothing for a trainee, blank numbers or no tickets", () => {
    expect([t(90, 50, true), t(0, 10), t(61.1, 0)].map(techTotal)).toEqual([null, null, null]);
  });
});

describe("techCondition", () => {
  it("uses the same policy as the branch, on the technician's own numbers", () => {
    expect([tierOf(61.1, 41.1), tierOf(36, 41.1), tierOf(42.9, 67.4), tierOf(21.3, 41.1), tierOf(63, 72)]).toEqual([1, 2, 3, 4, 4]);
  });

  it("nothing for a trainee, or before a Completion % is typed in", () => {
    expect([tierOf(61.1, 41.1, true), tierOf(0, 0), tierOf(0, 41.1)]).toEqual([null, null, null]);
  });
});
