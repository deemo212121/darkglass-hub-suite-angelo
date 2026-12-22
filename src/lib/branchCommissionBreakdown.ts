/**
 * Branch Commission: how a branch got its Condition, step by step — shown
 * when a branch's name is clicked. Built on the same rules as the amount on
 * the page (branchCommission / splitBranch in branchCommissionTech.ts), so
 * the two can't disagree.
 */
import { branchCommission, pctText, rulesPaidWith, splitBranch, type TechNumbers } from "./supabase/branchCommissionTech";

export type TechLine = TechNumbers & { name: string };
/** average = in the branch's %; condition4 / trainee = left out; noTickets = has a % but no tickets while others do. */
export type HowCounted = "average" | "trainee" | "condition4" | "noTickets" | "blank";

export interface BranchBreakdown {
  techs: Array<TechLine & { counted: HowCounted; why: string }>;
  /** The working, e.g. "(50.00% + 44.10%) ÷ 2 = 47.05%". */
  completion: string;
  ltp: string;
  tickets: string;
  averageNote: string;
  /** Checked worst first. critical: pass = it isn't Condition 4. target: pass = met. */
  checks: Array<{ kind: "critical" | "target"; label: string; value: string; pass: boolean }>;
  verdict: string;
  pay: string;
  /** Marked Paid before the current rules — worked out the way it was then. */
  paidEarlier: boolean;
  result: ReturnType<typeof branchCommission>;
}

const money = (n: number) => `$${n.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const hasNumbers = (t: TechNumbers) => t.completionPct > 0 || t.ltpPct > 0 || t.completedTickets > 0;

export function branchBreakdown(lines: TechLine[], ticketsOverride: number | null = null, paidAt: string | null = null): BranchBreakdown {
  const result = branchCommission(lines, ticketsOverride, paidAt);
  const rules = rulesPaidWith(paidAt);
  const oldWay = rules === 0;
  const split = splitBranch(lines, oldWay);
  const left = new Set<TechLine>(split.left);
  const pool = new Set<TechLine>(split.pool);

  const techs = lines.map((t) => {
    const counted: HowCounted = t.isTrainee ? "trainee" : left.has(t) ? "condition4" : pool.has(t) ? "average" : hasNumbers(t) ? "noTickets" : "blank";
    const blanks = [t.completionPct <= 0 && "Completion", t.ltpPct <= 0 && "LTP"].filter(Boolean).join(" and ");
    const why =
      counted === "trainee" ? "Trainee, not counted"
      : counted === "condition4" ? `Condition 4 (${t.completionPct < 35 ? "Completion under 35%" : "LTP over 70%"}), left out`
      : counted === "average" ? (blanks ? `Counted, ${blanks} blank so 0%` : "Counted")
      : counted === "noTickets" ? "No tickets, not in the average"
      : "No numbers yet";
    return { ...t, counted, why };
  });

  const poolList = split.pool;
  const poolTickets = poolList.reduce((sum, t) => sum + t.completedTickets, 0);
  const weighted = oldWay && poolTickets > 0;
  const working = (pick: (t: TechNumbers) => number, value: number) => {
    if (poolList.length === 0) return `${pctText(0)} (no numbers yet)`;
    if (poolList.length === 1) return pctText(value);
    if (!weighted && poolList.every((t) => pick(t) === pick(poolList[0]))) return `${pctText(value)}, the same for each technician`;
    const parts = poolList.map((t) => (weighted ? `${pctText(pick(t))} × ${t.completedTickets}` : pctText(pick(t))));
    return `(${parts.join(" + ")}) ÷ ${weighted ? poolTickets : poolList.length} = ${pctText(value)}`;
  };

  const withTickets = split.allCondition4 ? [] : split.source.filter((t) => t.completedTickets > 0);
  const tickets =
    ticketsOverride !== null ? `${ticketsOverride}, typed in for the whole branch`
    : withTickets.length <= 1 ? String(result.completedTickets)
    : `${withTickets.map((t) => t.completedTickets).join(" + ")} = ${result.completedTickets}`;

  const averageNote = oldWay
    ? "Worked out the way it was when this week was marked Paid: % weighted by tickets, nobody left out."
    : "Each counted technician counts the same. Trainees and Condition 4 technicians are left out.";

  const c = result.completionPct;
  const l = result.ltpPct;
  const noNumbers = ticketsOverride === null && !split.source.some(hasNumbers);
  const nothing = result.allCondition4 || result.counted === 0 || noNumbers;
  const checks: BranchBreakdown["checks"] = nothing ? [] : [
    { kind: "critical", label: "Completion under 35%?", value: pctText(c), pass: !(c < 35) },
    { kind: "critical", label: "LTP over 70%?", value: pctText(l), pass: !(l > 70) },
    { kind: "target", label: "Completion target: at least 50%", value: pctText(c), pass: c >= 50 },
    { kind: "target", label: "LTP target: under 50%", value: pctText(l), pass: l < 50 },
  ];

  const verdict =
    result.allCondition4 ? "Everyone with numbers is Condition 4, so the branch gets no commission."
    : result.counted === 0 ? "No counted technicians, so there's nothing to pay."
    : noNumbers ? "No numbers entered yet."
    : result.tier === 4 ? `${c < 35 ? "Completion is under 35%" : "LTP is over 70%"}: Condition 4, no commission.`
    : result.tier === 3 ? "Both targets missed: Condition 3."
    : result.tier === 2 ? "One target missed: Condition 2."
    : "Both targets met: Condition 1.";

  const n = result.completedTickets;
  const pay = nothing || result.ratePerTicket === 0
    ? `No commission: ${money(0)}`
    : `${money(result.ratePerTicket)} × ${n} ticket${n === 1 ? "" : "s"} = ${money(result.earned)}`;

  return { techs, completion: working((t) => t.completionPct, c), ltp: working((t) => t.ltpPct, l), tickets, averageNote, checks, verdict, pay, paidEarlier: rules < 2, result };
}
