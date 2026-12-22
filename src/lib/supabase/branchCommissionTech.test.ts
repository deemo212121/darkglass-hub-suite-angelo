import { describe, expect, it } from "vitest";
import { resolveCommissionTier } from "./branchManagerCommission";
import { CONDITION3_BOTH_MISSED_SINCE, CONDITION4_LEFT_OUT_SINCE, branchCommission, pctText, rollUpBranch, techCondition, techTotal } from "./branchCommissionTech";

const tierOf = (completionPct: number, ltpPct: number, isTrainee = false) => techCondition({ completionPct, ltpPct, isTrainee })?.tier ?? null;

const t = (completionPct: number, completedTickets: number, isTrainee = false, ltpPct = 41.08) => ({ completionPct, ltpPct, completedTickets, isTrainee });
const branch = [t(36, 8), t(61.1, 19), t(47.1, 13), t(21.3, 21), t(90, 50, true)];

describe("rollUpBranch", () => {
  it("leaves out trainees and Condition 4 completely, each tech left counts the same, keeps 2 decimals", () => {
    const r = rollUpBranch(branch);
    expect([r.completionPct, r.ltpPct, r.completedTickets]).toEqual([48.07, 41.08, 40]);
    expect([r.counted, r.trainees, r.condition4, r.condition4Tickets, r.allCondition4]).toEqual([3, 1, 1, 21, false]);
    expect([pctText(r.completionPct), pctText(63), pctText(0)]).toEqual(["48.07%", "63.00%", "0.00%"]);
  });

  it("a tech without tickets doesn't count in the %, unless nobody has any", () => {
    expect(rollUpBranch([t(60, 10), t(40, 0), t(0, 0, false, 0)]).completionPct).toBe(60);
    expect(rollUpBranch([t(60, 0), t(40, 0), t(0, 0, false, 0)]).completionPct).toBe(50);
    expect(rollUpBranch([]).completionPct).toBe(0);
  });
});

describe("branchCommission", () => {
  const pay = (...a: Parameters<typeof branchCommission>) => { const r = branchCommission(...a); return [r.tier, r.completedTickets, r.earned]; };

  it("ignores Condition 4 technicians and pays on the ones that are left", () => {
    expect(pay(branch)).toEqual([2, 40, 200]);
    // Atlanta and Columbus 12/6–12/12, as typed in the app.
    expect(pay([t(36.8, 8), t(61.1, 19), t(0, 0, false, 0), t(47.1, 13), t(21.03, 21)])).toEqual([2, 40, 200]);
    expect(pay([t(50, 20, false, 50.17), t(13, 2, false, 50.17), t(0, 0, false, 0)])).toEqual([2, 20, 100]);
  });

  it("a branch just under 50% isn't Condition 1; one already paid that way stays as paid", () => {
    const techs = [t(55.2, 10, false, 44.2), t(44.4, 16, false, 44.2)]; // 49.80%
    expect(pay(techs)).toEqual([2, 26, 130]);
    expect([49.01, 49.99, 50].map((c) => resolveCommissionTier(c, 44.2).tier)).toEqual([2, 2, 1]);
    const before = new Date(Date.parse(CONDITION4_LEFT_OUT_SINCE) - 1000).toISOString();
    expect(pay([t(49.5, 10, false, 44.2)], null, before)).toEqual([1, 10, 100]);
    expect(pay([t(49.5, 10, false, 44.2)])).toEqual([2, 10, 50]);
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

describe("resolveCommissionTier (Dec 22 policy)", () => {
  const tierAt = (c: number, l: number) => resolveCommissionTier(c, l).tier;
  const pay = (...a: Parameters<typeof branchCommission>) => { const r = branchCommission(...a); return [r.tier, r.completedTickets, r.earned]; };

  it("both met 1, one missed 2, both missed 3, under 35% / over 70% 4", () => {
    expect([tierAt(60, 40), tierAt(45, 40), tierAt(60, 55), tierAt(45, 55), tierAt(30, 40), tierAt(60, 75)]).toEqual([1, 2, 2, 3, 4, 4]);
  });

  it("exactly 50% LTP or 35% Completion is a missed target; 70% LTP isn't Condition 4 yet", () => {
    expect([tierAt(45, 50), tierAt(35, 60), tierAt(35, 40), tierAt(50, 50), tierAt(45, 49.99), tierAt(45, 70), tierAt(45, 70.01), tierAt(34.99, 40)]).toEqual([3, 3, 2, 2, 2, 3, 4, 4]);
  });

  it("a branch paid before the change keeps the Condition it was paid with", () => {
    const at = (ms: number) => new Date(Date.parse(CONDITION3_BOTH_MISSED_SINCE) + ms).toISOString();
    expect(pay([t(45, 10, false, 50)], null, at(-1000))).toEqual([2, 10, 50]);
    expect(pay([t(45, 10, false, 50)], null, at(1000))).toEqual([3, 10, 25]);
    expect(pay([t(45, 10, false, 50)])).toEqual([3, 10, 25]);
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
