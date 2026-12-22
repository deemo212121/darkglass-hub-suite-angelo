/**
 * Branch Commission — Accounting Dashboard tab. Commission is earned by
 * the PERSON holding a Branch Manager or Senior Branch Manager role
 * (COMMISSION_MANAGER_ROLES — Technical Directors / Assistant Directors
 * don't earn it), per branch they manage, tiered
 * off that branch's Completion % and LTP (Long Term Pending) % for a pay
 * period, multiplied by its completed-ticket count.
 *
 * Laid out the way Finance keeps it (migration 0417):
 * - Summary: one line per manager per branch — a manager's branches are
 *   their assigned branch plus any Approval Chain gives them (Senior Branch
 *   Manager → branches) — with the branch's Condition and Total Earned.
 * - Technicians: grouped by branch under its manager, each with their own
 *   Completion % / LTP % / completed tickets typed in by hand, and a
 *   Regular / Trainee pick. Each one's own Condition shows beside their
 *   numbers. Trainees and Condition 4 technicians don't count in the bonus.
 * A branch's numbers are rolled up live from the technicians that count
 * (branchCommissionTech.ts branchCommission) and tiered by
 * resolveCommissionTier — never stored, so they can't drift from the policy.
 * No payroll integration yet.
 *
 * Self-contained (own data fetching), same convention as
 * TicketAttendanceTab.tsx, so it can be mounted on its own.
 */
import { Fragment, useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Loader2, History as HistoryIcon, X, ChevronDown, Upload, CheckCircle2, Undo2, Plus, Minus } from "lucide-react";
import { useAuth } from "@/lib/auth";
import { getMyProfileId } from "@/lib/supabase/users";
import { isAdminOrAboveHolder } from "@/lib/roleLabels";
import { BranchCommissionImportModal } from "@/components/BranchCommissionImportModal";
import { getAutoBranchFacts, getFlashStays, placeMatchesBranch, type AutoBranchFacts, type FlashStay } from "@/lib/supabase/branchCommissionAuto";
import {
  getBranchPeriods,
  upsertBranchPeriod,
  isBranchPeriodMissingError,
  type BranchPeriodRow,
  type BranchPeriodFields,
} from "@/lib/supabase/branchCommissionBranchPeriod";
import { LineChart, Line, XAxis, YAxis, CartesianGrid, Tooltip, Legend, ResponsiveContainer } from "recharts";
import { getCompanyUsers, getSeparations, type ProfileRow } from "@/lib/supabase/users";
import { getAttendanceStartByProfile } from "@/lib/supabase/attendanceStart";
import { normalizeRole, ROLE_LABELS, TECHNICIAN_PAY_ROLES } from "@/lib/roleLabels";
import { resolveCommissionTier, type CommissionTier } from "@/lib/supabase/branchManagerCommission";
import {
  getTechCommissionTally,
  getTechCommissionTallyInRange,
  upsertTechCommissionTally,
  deleteTechCommissionTally,
  tallyHasBranchColumn,
  tallyKey,
  isTechTallyMissingError,
  rollUpBranch,
  branchCommission,
  roundPct,
  pctText,
  techCondition,
  techTotal,
  type TechCommissionRow,
} from "@/lib/supabase/branchCommissionTech";
import { branchBreakdown } from "@/lib/branchCommissionBreakdown";
import { getSeniorBranchManagerAssignments, type SbmBranchAssignment } from "@/lib/supabase/seniorBranchManagerAssignments";
import { normBranch } from "@/lib/approvalDirectory";
import {
  getBranchManagerPicks,
  getTechBranchPicks,
  setBranchManagerPick,
  setTechBranchPick,
  isAssignmentsMissingError,
  getTechBranchWeeks,
  setTechBranchWeek,
  getBranchManagerWeeks,
  setBranchManagerWeek,
  deleteBranchManagerWeek,
  isBranchManagerWeeksMissing,
  BM_WEEKS_EARLIEST,
  type BranchManagerWeek,
  isTechBranchWeeksMissing,
  type TechBranchWeek,
} from "@/lib/supabase/branchCommissionAssignments";
import { addDaysISO } from "@/lib/localDate";
import { getCommissionPeriods, upsertCommissionPeriodLabel, type CommissionPeriod } from "@/lib/supabase/branchManagerCommissionPeriods";
import { logActivity, getActivityLog, activityActionLabel, type HrActivityLogEntry } from "@/lib/supabase/hrActivityLog";

// Plain field technicians + Tech Managers — TECHNICIAN_PAY_ROLES also
// includes Branch Manager/Senior Branch Manager/Technical (Assistant)
// Director (same "Technician" department per ROLE_DEPARTMENT_BREAKDOWN),
// but those are the managers — excluded here so no one is double-listed.
// Who earns branch commission and shows as a branch's "BM": Branch Managers and Senior Branch Managers only.
const COMMISSION_MANAGER_ROLES = new Set(["BRANCH_MANAGER", "SENIOR_BRANCH_MANAGER"]);
// Who "Add technician" offers (main or extra role).
// Who can be picked as a branch's BM for a week (main or extra role) — a Senior Branch Manager who later
// became Technical Director still has to be pickable for the weeks before the change.
const BM_PICK_ROLES = new Set(["BRANCH_MANAGER", "SENIOR_BRANCH_MANAGER", "TECHNICAL_DIRECTOR", "TECHNICAL_ASSISTANT_DIRECTOR"]);
const ADDABLE_ROLES = new Set(["TECHNICIAN", "BRANCH_MANAGER", "SENIOR_BRANCH_MANAGER", "TECHNICAL_DIRECTOR", "TECHNICAL_ASSISTANT_DIRECTOR"]);

// Static literal-string lookup — Tailwind's JIT scanner can't see classes
// built from a template literal at runtime, so every tier's full class
// string has to appear literally somewhere in this file.
const TIER_BADGE_CLASSES: Record<CommissionTier, string> = {
  1: "border-emerald-400/40 bg-emerald-500/15 text-emerald-300",
  2: "border-blue-400/40 bg-blue-500/15 text-blue-300",
  3: "border-amber-400/40 bg-amber-500/15 text-amber-300",
  4: "border-red-400/40 bg-red-500/15 text-red-300",
};
const TIER_DOT_CLASSES: Record<CommissionTier, string> = {
  1: "bg-emerald-400",
  2: "bg-blue-400",
  3: "bg-amber-400",
  4: "bg-red-400",
};
const TIER_RULES: { tier: CommissionTier; rule: string; rate: string }[] = [
  { tier: 1, rule: "Both targets met", rate: "$10 / ticket" },
  { tier: 2, rule: "One target missed", rate: "$5 / ticket" },
  { tier: 3, rule: "Both targets missed", rate: "$2.50 / ticket" },
  { tier: 4, rule: "Either one: Completion under 35% · LTP over 70%", rate: "No commission" },
];
// The policy as a table: each target in its own column, so no "or" / "and" to read.
const LEGEND_ROWS: { tier: CommissionTier; completion: string; ltp: string }[] = [
  { tier: 1, completion: "Met", ltp: "Met" },
  { tier: 2, completion: "Missed", ltp: "Met" },
  { tier: 2, completion: "Met", ltp: "Missed" },
  { tier: 3, completion: "Missed", ltp: "Missed" },
  { tier: 4, completion: "Under 35%", ltp: "Any" },
  { tier: 4, completion: "Any", ltp: "Over 70%" },
];
const legendCellClass = (v: string) =>
  v === "Met" ? "text-emerald-300" : v === "Missed" ? "text-amber-300" : v === "Any" ? "text-muted-foreground" : "font-semibold text-red-300";

// Finance pays by week, Sunday–Saturday (their sheet's W1 = 9/27–10/3).
const isoOf = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
function weekBounds(iso?: string): { start: string; end: string } {
  const d = iso ? new Date(`${iso}T12:00:00`) : new Date();
  if (isNaN(d.getTime())) return weekBounds();
  const start = new Date(d.getFullYear(), d.getMonth(), d.getDate() - d.getDay(), 12);
  const end = new Date(start.getFullYear(), start.getMonth(), start.getDate() + 6, 12);
  return { start: isoOf(start), end: isoOf(end) };
}
function shiftWeek(startIso: string, weeks: number) {
  const d = new Date(`${startIso}T12:00:00`);
  d.setDate(d.getDate() + weeks * 7);
  return weekBounds(isoOf(d));
}
const isWeek = (start: string, end: string) => { const w = weekBounds(start); return w.start === start && w.end === end; };
const usDate = (iso: string) => { const [y, m, d] = iso.split("-"); return y ? `${Number(m)}/${Number(d)}/${y}` : iso; };
/** Weeks for the period dropdown: 4 ahead of this week back to 52 before, newest first. */
function weekOptions(): Array<{ start: string; end: string }> {
  const now = weekBounds();
  const out: Array<{ start: string; end: string }> = [];
  for (let i = 4; i >= -52; i--) out.push(shiftWeek(now.start, i));
  return out;
}

function currentMonthBounds(): { start: string; end: string } {
  const now = new Date();
  const y = now.getFullYear();
  const m = now.getMonth() + 1;
  const start = `${y}-${String(m).padStart(2, "0")}-01`;
  const lastDay = new Date(y, m, 0).getDate();
  const end = `${y}-${String(m).padStart(2, "0")}-${String(lastDay).padStart(2, "0")}`;
  return { start, end };
}

// A branch has numbers once any counted tech has something typed in.
function hasNumbers(r: BranchResult | undefined): r is BranchResult {
  return !!r && (r.counted > 0 || r.allCondition4) && (r.completedTickets > 0 || r.completionPct > 0 || r.ltpPct > 0 || r.ticketsFromBranch);
}
const money = (n: number) => `$${n.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const nameOf = (p: ProfileRow) => p.display_name || p.email || "";
const byName = (a: ProfileRow, b: ProfileRow) => nameOf(a).localeCompare(nameOf(b));
const roleOf = (p: ProfileRow) => ROLE_LABELS[normalizeRole(p.role)] || p.role;
// HR's own trainee flag — the Regular / Trainee pick starts here until Finance saves one for the period.
const hrTrainee = (p: ProfileRow) => p.employment_type === "trainee" && !p.trainee_access_granted;

type NumberField = "completionPct" | "ltpPct" | "completedTickets";
type BranchResult = ReturnType<typeof rollUpBranch> &
  ReturnType<typeof resolveCommissionTier> & {
    earned: number;
    ticketsFromBranch: boolean;
    // Combined view (2+ weeks ticked) only:
    weekTiers?: CommissionTier[];
    paidWeeks?: number;
    weeks?: number;
    paidEarned?: number;
  };
type WeekData = { start: string; end: string; rows: Map<string, TechCommissionRow>; bp: Map<string, BranchPeriodRow> };

export function BranchManagerCommissionTab() {
  const defaultPeriod = weekBounds();
  const [periodStart, setPeriodStart] = useState(defaultPeriod.start);
  const [periodEnd, setPeriodEnd] = useState(defaultPeriod.end);
  // Weeks ticked in the week list (Sunday dates). 2+ = combined, view-only.
  const [tickedWeeks, setTickedWeeks] = useState<string[]>([]);
  const combined = tickedWeeks.length > 1;
  const [weekData, setWeekData] = useState<WeekData[]>([]);
  const [weekMenuOpen, setWeekMenuOpen] = useState(false);
  const showWeek = (start: string, end?: string) => {
    setTickedWeeks([]);
    setPeriodStart(start);
    setPeriodEnd(end ?? weekBounds(start).end);
  };
  const applyTicked = (starts: string[]) => {
    const sorted = [...new Set(starts)].sort();
    if (sorted.length <= 1) {
      const w = weekBounds(sorted[0] ?? periodStart);
      showWeek(w.start, w.end);
      return;
    }
    setTickedWeeks(sorted);
    setPeriodStart(sorted[0]);
    setPeriodEnd(weekBounds(sorted[sorted.length - 1]).end);
  };
  /** Every BM / SBM, deactivated ones included — narrowed to the period below (managers). */
  const [allManagers, setManagers] = useState<ProfileRow[]>([]);
  // Everyone (deactivated too — they still show for weeks before their last day); the list shows
  // Technician-role people plus anyone added by hand (a branch pick).
  const [people, setPeople] = useState<ProfileRow[]>([]);
  /** Deactivated people → their last day ("YYYY-MM-DD"; null = unknown, then they're not shown). */
  const [separations, setSeparations] = useState<Map<string, string | null>>(new Map());
  /** BMs' first day (Hire Date / HR Hiring start; else when their account was made) — they aren't a branch's BM before it. */
  const [startDates, setStartDates] = useState<Map<string, string>>(new Map());
  // Per-week branch picks (0489): person → rows oldest first.
  const [weekPicks, setWeekPicks] = useState<Map<string, TechBranchWeek[]>>(new Map());
  const [weekPicksMissing, setWeekPicksMissing] = useState(false);
  // The Add / Move pop-up.
  const [personModal, setPersonModal] = useState<{ mode: "add"; branchKey: string } | { mode: "move"; person: ProfileRow } | { mode: "remove" } | null>(null);
  const [pmSearch, setPmSearch] = useState("");
  const [pmPersonId, setPmPersonId] = useState("");
  const [pmBranch, setPmBranch] = useState("");
  const [pmScope, setPmScope] = useState<"on" | "week">("on");
  const [sbmRows, setSbmRows] = useState<SbmBranchAssignment[]>([]);
  const [rowsByProfileId, setRowsByProfileId] = useState<Map<string, TechCommissionRow>>(new Map());
  const [loading, setLoading] = useState(false);
  const [savingKey, setSavingKey] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [migrationMissing, setMigrationMissing] = useState(false);
  // Branch Commission-only picks (0476): branch key → manager id, and technician id → branch.
  const [managerPicks, setManagerPicks] = useState<Map<string, { profileId: string; branch: string }>>(new Map());
  // Per-week BM picks (0493): branch key → rows by week, oldest first.
  const [bmWeeks, setBmWeeks] = useState<Map<string, BranchManagerWeek[]>>(new Map());
  const [bmWeeksMissing, setBmWeeksMissing] = useState(false);
  const [bmModal, setBmModal] = useState<{ key: string; to: string } | null>(null);
  const [bmScope, setBmScope] = useState<"on" | "week" | "before">("on");
  // BM table order: grouped by BM (A–Z) or one line per branch (A–Z).
  const [bmSort, setBmSort] = useState<"bm" | "branch">(() => {
    try { return localStorage.getItem("branch-commission:bm-sort") === "branch" ? "branch" : "bm"; } catch { return "bm"; }
  });
  const pickBmSort = (v: "bm" | "branch") => {
    setBmSort(v);
    try { localStorage.setItem("branch-commission:bm-sort", v); } catch { /* ignore */ }
  };
  const [techPicks, setTechPicks] = useState<Map<string, { branchKey: string; branch: string }>>(new Map());
  // Listed automatically: anyone holding Technician, Tech Manager, Branch Manager, Senior Branch Manager,
  // Technical Director or Technical Assistant Director — main or extra role.
  const isTechRole = (p: ProfileRow) => [p.role, ...(p.extra_roles ?? [])].some((r) => TECHNICIAN_PAY_ROLES.has(normalizeRole(r ?? "")));
  /** Still working at some point in the week starting `start` (deactivated people up to their last day). */
  const inWeek = (p: ProfileRow, start: string) => {
    if (p.is_active) return true;
    const last = separations.get(p.id);
    return !!last && last >= start;
  };
  /** A BM counts for a week (from profiles / Approval Chain) only once they'd started, and up to their last day. */
  const bmInWeek = (p: ProfileRow, start: string) => {
    if (!inWeek(p, start)) return false;
    const first = startDates.get(p.id) ?? (p.created_at ? p.created_at.slice(0, 10) : "");
    return !first || first <= addDaysISO(start, 6);
  };
  /** The pick in force for a week: the newest per-week row on or before it, else the old one-for-all pick. undefined = none. */
  const rawPickAt = (id: string, start: string): { v: string | null } | undefined => {
    const list = weekPicks.get(id);
    if (list) {
      for (let i = list.length - 1; i >= 0; i--) if (list[i].weekStart <= start) return { v: list[i].branchKey };
    }
    const legacy = techPicks.get(id);
    return legacy ? { v: legacy.branchKey } : undefined;
  };
  /** The branch a person counts under in a week; null = not on the list that week. */
  const branchKeyAt = (t: ProfileRow, start: string): string | null => {
    if (!inWeek(t, start)) return null;
    const raw = rawPickAt(t.id, start);
    if (raw) return raw.v === "" ? null : raw.v ?? normBranch(t.assigned_branch);
    return isTechRole(t) ? normBranch(t.assigned_branch) : null;
  };
  // The weeks on screen (one, or the ticked weeks when combined).
  const viewStarts = useMemo(() => (tickedWeeks.length > 1 ? [...tickedWeeks].sort() : [periodStart]), [tickedWeeks, periodStart]);
  // BMs / SBMs for the period on screen: active ones, plus deactivated ones whose last day is on or after its first week.
  const lastViewStart = viewStarts[viewStarts.length - 1];
  /** A branch's BM pick for the week starting `start`: newest per-week row on or before it, else the old one-for-all pick. undefined = none; v null = Assigned Branch + Approval Chain. */
  const bmPickAt = (key: string, start: string): { v: string | null } | undefined => {
    const list = bmWeeks.get(key);
    if (list) for (let i = list.length - 1; i >= 0; i--) if (list[i].weekStart <= start) return { v: list[i].profileId };
    const legacy = managerPicks.get(key);
    return legacy ? { v: legacy.profileId } : undefined;
  };
  const canBeBm = (p: ProfileRow) => [p.role, ...(p.extra_roles ?? [])].some((r) => BM_PICK_ROLES.has(normalizeRole(r ?? "")));
  // Plus anyone picked as a branch's BM for the week on screen (e.g. a former SBM now Technical Director).
  const managers = useMemo(() => {
    const list = allManagers.filter((m) => bmInWeek(m, lastViewStart));
    const ids = new Set(list.map((m) => m.id));
    for (const key of new Set([...bmWeeks.keys(), ...managerPicks.keys()])) {
      const v = bmPickAt(key, lastViewStart)?.v;
      if (!v || ids.has(v)) continue;
      const person = people.find((x) => x.id === v);
      if (person && inWeek(person, lastViewStart)) { list.push(person); ids.add(v); }
    }
    return list.sort(byName);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [allManagers, separations, startDates, viewStarts, bmWeeks, managerPicks, people]);
  // Who the BM pickers offer for the week on screen.
  const bmCandidates = useMemo(
    () => people.filter((p) => canBeBm(p) && inWeek(p, lastViewStart)),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [people, separations, lastViewStart]
  );
  /** Branch shown for a person: the latest week on screen they're listed in. */
  const shownKey = (t: ProfileRow) => {
    for (let i = viewStarts.length - 1; i >= 0; i--) {
      const k = branchKeyAt(t, viewStarts[i]);
      if (k !== null) return k;
    }
    return null;
  };
  // Flash Tech Calendar trips for the weeks on screen — who worked at another branch, when.
  const [flashStays, setFlashStays] = useState<FlashStay[]>([]);
  useEffect(() => {
    let cancelled = false;
    getFlashStays(viewStarts[0], addDaysISO(viewStarts[viewStarts.length - 1], 6))
      .then((st) => { if (!cancelled) setFlashStays(st); })
      .catch((err) => { if (!cancelled) { console.error("Failed to load Flash Tech trips:", err); setFlashStays([]); } });
    return () => { cancelled = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [viewStarts.join(",")]);
  const technicians = useMemo(
    () => people.filter((p) => shownKey(p) !== null),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [people, techPicks, weekPicks, separations, viewStarts]
  );
  // Everyone who can be added this week: Technician, Branch Manager, Senior Branch Manager, Technical
  // Director or Technical Assistant Director (main or extra role), plus everyone already listed — so a
  // listed person can be added to a second branch for the week. Not-listed people first.
  const notListed = useMemo(() => {
    const listed = new Set(technicians.map((t) => t.id));
    return people
      .filter((p) => inWeek(p, periodStart))
      .map((p) => {
        const held = [p.role, ...(p.extra_roles ?? [])].map((r) => normalizeRole(r));
        const match = held.find((r) => ADDABLE_ROLES.has(r));
        const main = listed.has(p.id) ? branchKeyAt(p, periodStart) : null;
        return { p, via: match && match !== normalizeRole(p.role) ? ROLE_LABELS[match] || match : null, ok: !!match || listed.has(p.id), main };
      })
      .filter((x) => x.ok)
      .sort((a, b) => Number(a.main !== null) - Number(b.main !== null) || byName(a.p, b.p));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [people, technicians, separations, periodStart, weekPicks, techPicks]);
  const TAG_CLASS = {
    red: "bg-rose-500/15 text-rose-200 border-rose-500/30",
    purple: "bg-violet-500/15 text-violet-200 border-violet-500/30",
    blue: "bg-sky-500/15 text-sky-200 border-sky-500/30",
  } as const;
  const tag = (text: string, color: keyof typeof TAG_CLASS, title?: string) => (
    <span title={title} className={`whitespace-nowrap rounded border px-1.5 py-px text-[10px] font-medium ${TAG_CLASS[color]}`}>{text}</span>
  );
  const deactivatedNote = (p: ProfileRow) => {
    if (p.is_active) return null;
    const last = separations.get(p.id);
    return tag(`Deactivated${last ? ` ${last.slice(5).replace("-", "/")}` : ""}`, "red");
  };
  const [assignmentsMissing, setAssignmentsMissing] = useState(false);
  const [savingAssign, setSavingAssign] = useState<string | null>(null);
  // Per branch for the current period (0479): Flash tech, Damages, Total damage, branch tickets, note, Paid.
  const { uid, displayName, role, extraRoles } = useAuth();
  const [branchPeriods, setBranchPeriods] = useState<Map<string, BranchPeriodRow>>(new Map());
  const [branchPeriodMissing, setBranchPeriodMissing] = useState(false);
  const [savingBranch, setSavingBranch] = useState<string | null>(null);
  const [importOpen, setImportOpen] = useState(false);
  const [reloadTick, setReloadTick] = useState(0);
  // Undo Paid: Accounting / Accounting Manager / Admin and up.
  const canUndoPaid =
    isAdminOrAboveHolder(role, extraRoles) ||
    [role, ...(extraRoles ?? [])].some((r) => ["FINANCE", "ACCOUNTING_MANAGER"].includes(normalizeRole(r ?? "")));

  // Last-known-saved snapshot per technician for the CURRENT period — diffed
  // against before every save so activity-log entries carry a real from/to.
  const originalRowsRef = useRef<Map<string, TechCommissionRow>>(new Map());

  // Named period registry — the History list.
  const [periods, setPeriods] = useState<CommissionPeriod[]>([]);
  const [periodLabelDraft, setPeriodLabelDraft] = useState("");
  const originalPeriodLabelRef = useRef("");
  const [savingLabel, setSavingLabel] = useState(false);
  const [historyMenuOpen, setHistoryMenuOpen] = useState(false);

  // Per-technician change-history popup.
  const [rowHistoryTarget, setRowHistoryTarget] = useState<{ tallyId: string; personName: string } | null>(null);
  const [rowHistoryEntries, setRowHistoryEntries] = useState<HrActivityLogEntry[]>([]);
  const [rowHistoryLoading, setRowHistoryLoading] = useState(false);
  // The branch whose "how it got its Condition" breakdown is open.
  const [breakdownKey, setBreakdownKey] = useState<string | null>(null);

  // Trend chart — one branch's rolled-up Completion % / LTP % across every saved cut-off.
  const [trendBranch, setTrendBranch] = useState<string>("");
  const [trendRows, setTrendRows] = useState<TechCommissionRow[]>([]);
  const [trendLoading, setTrendLoading] = useState(false);

  // Rosters (primary role only, like isBmAndUpRole) + Approval Chain's
  // Senior Branch Manager → branch assignments — fetched once.
  useEffect(() => {
    let cancelled = false;
    getCompanyUsers()
      .then((all) => {
        if (cancelled) return;
        setManagers(all.filter((p) => COMMISSION_MANAGER_ROLES.has(normalizeRole(p.role))).sort(byName));
        setPeople([...all].sort(byName));
        getSeparations(all)
          .then((m) => { if (!cancelled) setSeparations(new Map([...m].map(([id, sep]) => [id, sep.date]))); })
          .catch((err) => console.error("Failed to load deactivation dates:", err));
        getAttendanceStartByProfile(all.filter((p) => COMMISSION_MANAGER_ROLES.has(normalizeRole(p.role))).map((p) => ({ id: p.id, email: p.email, phone_number: (p as any).phone_number ?? null })))
          .then((m) => { if (!cancelled) setStartDates(m); })
          .catch((err) => console.error("Failed to load BM start dates:", err));
      })
      .catch((err) => console.error("Failed to load commission rosters:", err));
    getSeniorBranchManagerAssignments()
      .then((rows) => { if (!cancelled) setSbmRows(rows); })
      .catch((err) => console.error("Failed to load branch assignments:", err));
    getTechBranchWeeks()
      .then((rows) => {
        if (cancelled) return;
        const map = new Map<string, TechBranchWeek[]>();
        for (const r of rows) map.set(r.profileId, [...(map.get(r.profileId) ?? []), r]);
        setWeekPicks(map);
      })
      .catch((err) => {
        if (cancelled) return;
        const message = err instanceof Error ? err.message : String(err);
        if (isTechBranchWeeksMissing(message)) setWeekPicksMissing(true);
        else console.error("Failed to load weekly branch picks:", err);
      });
    getBranchManagerWeeks()
      .then((rows) => {
        if (cancelled) return;
        const map = new Map<string, BranchManagerWeek[]>();
        for (const r of rows) map.set(r.branchKey, [...(map.get(r.branchKey) ?? []), r]);
        setBmWeeks(map);
      })
      .catch((err) => {
        if (cancelled) return;
        const message = err instanceof Error ? err.message : String(err);
        if (isBranchManagerWeeksMissing(message)) setBmWeeksMissing(true);
        else console.error("Failed to load weekly BM picks:", err);
      });
    Promise.all([getBranchManagerPicks(), getTechBranchPicks()])
      .then(([mgr, tech]) => {
        if (cancelled) return;
        setManagerPicks(new Map(mgr.map((p) => [p.branchKey, { profileId: p.profileId, branch: p.branch }])));
        setTechPicks(new Map(tech.map((p) => [p.profileId, { branchKey: p.branchKey, branch: p.branch }])));
      })
      .catch((err) => {
        if (cancelled) return;
        const message = err instanceof Error ? err.message : String(err);
        if (isAssignmentsMissingError(message)) setAssignmentsMissing(true);
        else console.error("Failed to load commission branch picks:", err);
      });
    return () => { cancelled = true; };
  }, []);

  const refreshPeriods = () => {
    getCommissionPeriods()
      .then(setPeriods)
      .catch((err) => console.error("Failed to load commission period history:", err));
  };
  useEffect(refreshPeriods, []);

  useEffect(() => {
    const match = periods.find((p) => p.periodStart === periodStart && p.periodEnd === periodEnd);
    setPeriodLabelDraft(match?.label ?? "");
    originalPeriodLabelRef.current = match?.label ?? "";
  }, [periods, periodStart, periodEnd]);

  useEffect(() => {
    if (!combined) { setWeekData([]); return; }
    let cancelled = false;
    setLoading(true);
    setError(null);
    Promise.all(
      tickedWeeks.map(async (start) => {
        const w = weekBounds(start);
        const [rows, bp] = await Promise.all([getTechCommissionTally(w.start, w.end), getBranchPeriods(w.start, w.end).catch(() => [] as BranchPeriodRow[])]);
        return { start: w.start, end: w.end, rows: new Map(rows.map((r) => [tallyKey(r.profileId, r.branchKey), r])), bp: new Map(bp.map((r) => [r.branchKey, r])) };
      })
    )
      .then((data) => { if (!cancelled) setWeekData(data); })
      .catch((err) => { if (!cancelled) setError(err instanceof Error ? err.message : String(err)); })
      .finally(() => { if (!cancelled) setLoading(false); });
    return () => { cancelled = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tickedWeeks.join(","), reloadTick]);

  useEffect(() => {
    if (combined || !periodStart || !periodEnd || periodStart > periodEnd) return;
    let cancelled = false;
    setLoading(true);
    setError(null);
    getTechCommissionTally(periodStart, periodEnd)
      .then((rows) => {
        if (cancelled) return;
        const map = new Map(rows.map((r) => [tallyKey(r.profileId, r.branchKey), r]));
        setRowsByProfileId(map);
        originalRowsRef.current = new Map(map);
        setMigrationMissing(false);
      })
      .catch((err) => {
        if (cancelled) return;
        const message = err instanceof Error ? err.message : "Failed to load commission tally.";
        if (isTechTallyMissingError(message)) setMigrationMissing(true);
        else setError(message);
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => { cancelled = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [periodStart, periodEnd, reloadTick, combined]);

  useEffect(() => {
    if (combined || !periodStart || !periodEnd || periodStart > periodEnd) return;
    let cancelled = false;
    getBranchPeriods(periodStart, periodEnd)
      .then((rows) => {
        if (cancelled) return;
        setBranchPeriods(new Map(rows.map((r) => [r.branchKey, r])));
        setBranchPeriodMissing(false);
      })
      .catch((err) => {
        if (cancelled) return;
        const message = err instanceof Error ? err.message : String(err);
        setBranchPeriods(new Map());
        if (isBranchPeriodMissingError(message)) setBranchPeriodMissing(true);
        else console.error("Failed to load branch details for the period:", err);
      });
    return () => { cancelled = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [periodStart, periodEnd, reloadTick, combined]);

  const currentPeriodSaved = useMemo(
    () => periods.some((p) => p.periodStart === periodStart && p.periodEnd === periodEnd),
    [periods, periodStart, periodEnd]
  );

  // Any OTHER saved period sharing a day with the current range — flagged, since shared days get double-counted.
  const overlappingPeriod = useMemo(() => {
    if (combined || !periodStart || !periodEnd) return null;
    return (
      periods.find(
        (p) =>
          !(p.periodStart === periodStart && p.periodEnd === periodEnd) &&
          periodStart <= p.periodEnd &&
          p.periodStart <= periodEnd
      ) ?? null
    );
  }, [periods, periodStart, periodEnd, combined]);

  // ---- Branch structure ----
  // Display spelling per normalized branch: Approval Chain's spelling first, then profiles'.
  const branchLabel = useMemo(() => {
    const seen = new Map<string, string>();
    for (const s of sbmRows) if (s.branch && !seen.has(normBranch(s.branch))) seen.set(normBranch(s.branch), s.branch);
    for (const p of [...managers, ...technicians]) {
      if (p.assigned_branch && !seen.has(normBranch(p.assigned_branch))) seen.set(normBranch(p.assigned_branch), p.assigned_branch);
    }
    for (const [key, p] of managerPicks) if (!seen.has(key)) seen.set(key, p.branch);
    for (const p of techPicks.values()) if (!seen.has(p.branchKey)) seen.set(p.branchKey, p.branch);
    for (const list of weekPicks.values()) for (const w of list) if (w.branchKey && w.branch && !seen.has(w.branchKey)) seen.set(w.branchKey, w.branch);
    for (const list of bmWeeks.values()) for (const w of list) if (w.branch && !seen.has(w.branchKey)) seen.set(w.branchKey, w.branch);
    return seen;
  }, [sbmRows, managers, technicians, managerPicks, techPicks, weekPicks, bmWeeks]);
  const labelOf = (key: string) => branchLabel.get(key) || "No branch";
  const byBranchLabel = (a: string, b: string) => labelOf(a).localeCompare(labelOf(b));

  // A manager's branches: their own assigned branch, plus the branches
  // Approval Chain gives a Senior Branch Manager that no other manager has
  // as their own — a region's branch with its own Branch Manager is that
  // manager's, not the Senior Branch Manager's.
  // Worked out from Assigned Branch + Approval Chain (before any Branch Commission pick).
  const autoBranchesOfManager = useMemo(() => {
    const ownKey = (m: ProfileRow) => (m.assigned_branch && normBranch(m.assigned_branch) !== "philippines" ? normBranch(m.assigned_branch) : "");
    const directOwners = new Map<string, Set<string>>();
    for (const m of managers) {
      const key = ownKey(m);
      if (!key) continue;
      if (!directOwners.has(key)) directOwners.set(key, new Set());
      directOwners.get(key)!.add(m.id);
    }
    const map = new Map<string, string[]>();
    for (const m of managers) {
      const keys = new Set<string>();
      if (ownKey(m)) keys.add(ownKey(m));
      for (const s of sbmRows) {
        if (s.profileId !== m.id || !s.branch) continue;
        const key = normBranch(s.branch);
        const others = [...(directOwners.get(key) ?? [])].filter((id) => id !== m.id);
        if (others.length === 0) keys.add(key);
      }
      map.set(m.id, [...keys].sort(byBranchLabel));
    }
    return map;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [managers, sbmRows, branchLabel]);
  const autoManagerNamesOf = (key: string) => managers.filter((m) => (autoBranchesOfManager.get(m.id) ?? []).includes(key)).map(nameOf);

  // A branch picked on this tab counts only toward the picked manager (ignored if they're no longer an active BM / SBM).
  const branchesOfManager = useMemo(() => {
    const activeIds = new Set(managers.map((m) => m.id));
    // Picked for the (latest) week on screen; a pick back to "Auto" (null) lets profiles / Approval Chain decide.
    const picked = new Map<string, string>();
    for (const key of new Set([...bmWeeks.keys(), ...managerPicks.keys()])) {
      const v = bmPickAt(key, lastViewStart)?.v;
      if (v && activeIds.has(v)) picked.set(key, v);
    }
    const map = new Map<string, string[]>();
    for (const m of managers) {
      const keys = new Set((autoBranchesOfManager.get(m.id) ?? []).filter((k) => !picked.has(k)));
      for (const [k, id] of picked) if (id === m.id) keys.add(k);
      map.set(m.id, [...keys].sort(byBranchLabel));
    }
    return map;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [managers, autoBranchesOfManager, managerPicks, bmWeeks, lastViewStart, branchLabel]);



  /**
   * One line per person per branch per week. slot "" = their own branch (numbers in their own row);
   * slot = a branch key = a second branch that week (a Flash Tech trip there, or added by hand), with
   * its own numbers. On a Flashtech trip every workday (Mon–Fri) with nothing saved on their own row,
   * they show only under the trip's branch.
   */
  /** days = the dates this line covers ("12/4–12/5"), only when the person is split across branches that week. */
  type Entry = { t: ProfileRow; key: string; slot: string; flash: string | null; days: string | null };
  // "11/29–11/30, 12/4–12/5" from a sorted list of dates.
  const dayRanges = (dates: string[]) => {
    const parts: string[] = [];
    let a: string | null = null;
    let b: string | null = null;
    for (const d of dates) {
      if (b && addDaysISO(b, 1) === d) { b = d; continue; }
      if (a && b) parts.push(a === b ? mdOf(a) : `${mdOf(a)}–${mdOf(b)}`);
      a = d;
      b = d;
    }
    if (a && b) parts.push(a === b ? mdOf(a) : `${mdOf(a)}–${mdOf(b)}`);
    return parts.join(", ");
  };
  const mdOf = (iso: string) => `${Number(iso.slice(5, 7))}/${Number(iso.slice(8, 10))}`;
  const branchKeysKnown = [...branchLabel.keys()].filter(Boolean);
  const flashFor = (t: ProfileRow, start: string) => {
    const end = addDaysISO(start, 6);
    const nm = nameOf(t).trim().toLowerCase();
    const out = new Map<string, { from: string; to: string; days: Set<string> }>();
    for (const st of flashStays) {
      if (st.profileId ? st.profileId !== t.id : st.name.trim().toLowerCase() !== nm) continue;
      if (st.startDate > end || st.endDate < start) continue;
      const key = branchKeysKnown.find((k) => placeMatchesBranch(st.destination, k));
      if (!key) continue;
      const from = st.startDate > start ? st.startDate : start;
      const to = st.endDate < end ? st.endDate : end;
      const cur = out.get(key) ?? { from, to, days: new Set<string>() };
      if (from < cur.from) cur.from = from;
      if (to > cur.to) cur.to = to;
      for (let d = from; d <= to; d = addDaysISO(d, 1)) cur.days.add(d);
      out.set(key, cur);
    }
    return out;
  };
  const rowsOfWeek = (start: string): Map<string, TechCommissionRow> =>
    !combined && start === periodStart ? rowsByProfileId : weekData.find((w) => w.start === start)?.rows ?? new Map();
  const entriesAt = (start: string, rows: Map<string, TechCommissionRow> = rowsOfWeek(start)): Entry[] => {
    const out: Entry[] = [];
    const savedExtras = new Map<string, string[]>();
    for (const r of rows.values()) if (r.branchKey) savedExtras.set(r.profileId, [...(savedExtras.get(r.profileId) ?? []), r.branchKey]);
    const workdays = [1, 2, 3, 4, 5].map((n) => addDaysISO(start, n));
    for (const t of people) {
      const main = branchKeyAt(t, start);
      if (main === null && !savedExtras.has(t.id)) continue;
      const flash = main !== null ? flashFor(t, start) : new Map<string, { from: string; to: string; days: Set<string> }>();
      const extras = new Set<string>([...flash.keys(), ...(savedExtras.get(t.id) ?? [])]);
      if (main !== null) extras.delete(main);
      const away = new Set<string>();
      for (const [k, f] of flash) if (k !== main) for (const d of f.days) away.add(d);
      const hideMain = main !== null && extras.size > 0 && workdays.every((d) => away.has(d)) && !rows.has(tallyKey(t.id, ""));
      const label = (k: string) => {
        const f = flash.get(k);
        return f ? `Flash ${mdOf(f.from)}–${mdOf(f.to)}` : null;
      };
      // Split weeks: the own-branch line shows the days left after the trip(s); trip lines show the trip days.
      const weekDays = [0, 1, 2, 3, 4, 5, 6].map((n) => addDaysISO(start, n));
      const split = main !== null && away.size > 0;
      const homeDays = split ? dayRanges(weekDays.filter((d) => !away.has(d))) : null;
      const tripDays = (k: string) => { const f = flash.get(k); return split && f ? dayRanges([...f.days].sort()) : null; };
      if (main !== null && !hideMain) out.push({ t, key: main, slot: "", flash: label(main), days: homeDays || null });
      for (const k of extras) out.push({ t, key: k, slot: k, flash: label(k), days: tripDays(k) });
    }
    return out;
  };
  const groupAt = (start: string | null) => {
    const map = new Map<string, Entry[]>();
    const seen = new Set<string>();
    const starts = start === null ? viewStarts : [start];
    for (const st of [...starts].reverse()) {
      for (const e of entriesAt(st)) {
        const id = `${e.t.id}|${e.key}`;
        if (seen.has(id)) continue;
        seen.add(id);
        if (!map.has(e.key)) map.set(e.key, []);
        map.get(e.key)!.push(e);
      }
    }
    for (const list of map.values()) list.sort((a, b) => byName(a.t, b.t) || a.slot.localeCompare(b.slot));
    return map;
  };
  const techsByBranch = useMemo(
    () => groupAt(null),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [people, technicians, techPicks, weekPicks, viewStarts, flashStays, rowsByProfileId, weekData, combined, branchLabel]
  );

  const valuesIn = (rows: Map<string, TechCommissionRow>, t: ProfileRow, slot = "") => {
    const row = rows.get(tallyKey(t.id, slot));
    return {
      completionPct: row?.completionPct ?? 0,
      ltpPct: row?.ltpPct ?? 0,
      completedTickets: row?.completedTickets ?? 0,
      isTrainee: row?.isTrainee ?? rows.get(tallyKey(t.id, ""))?.isTrainee ?? hrTrainee(t),
    };
  };
  // Weighted by tickets; a plain average when no week has tickets.
  const blendPct = (items: Array<{ pct: number; w: number }>) => {
    if (items.length === 0) return 0;
    const total = items.reduce((s2, x) => s2 + x.w, 0);
    const v = total > 0 ? items.reduce((s2, x) => s2 + x.pct * x.w, 0) / total : items.reduce((s2, x) => s2 + x.pct, 0) / items.length;
    return roundPct(v);
  };
  // Combined view: a technician's weeks added up (tickets) and blended (%).
  const techValues = (t: ProfileRow, slot = "", key = "") => {
    if (!combined) return valuesIn(rowsByProfileId, t, slot);
    // Each week: their own row when this was their own branch that week, else that branch's second row.
    const slotIn = (w: WeekData) => (branchKeyAt(t, w.start) === key ? "" : key);
    const weeks = weekData.filter((w) => w.rows.has(tallyKey(t.id, slotIn(w)))).map((w) => valuesIn(w.rows, t, slotIn(w)));
    const lastW = weekData[weekData.length - 1];
    const last = lastW ? valuesIn(lastW.rows, t, slotIn(lastW)) : valuesIn(new Map(), t);
    return {
      completionPct: blendPct(weeks.map((v) => ({ pct: v.completionPct, w: v.completedTickets }))),
      ltpPct: blendPct(weeks.map((v) => ({ pct: v.ltpPct, w: v.completedTickets }))),
      completedTickets: weeks.reduce((s2, v) => s2 + v.completedTickets, 0),
      isTrainee: last.isTrainee,
    };
  };

  // The technician's own Condition and total — one per week with numbers when weeks are combined.
  const techConditions = (t: ProfileRow, slot: string, key: string) => {
    const values = combined
      ? weekData.map((w) => valuesIn(w.rows, t, branchKeyAt(t, w.start) === key ? "" : key))
      : [valuesIn(rowsByProfileId, t, slot)];
    return values.flatMap((v) => { const c = techCondition(v); return c ? [{ tier: c.tier, noLtp: v.ltpPct <= 0, total: techTotal(v) }] : []; });
  };
  // Combined weeks: each week at its own Condition, then added up.
  const techEarned = (t: ProfileRow, slot: string, key: string): number | null => {
    if (techValues(t, slot, key).isTrainee) return null;
    const totals = techConditions(t, slot, key).flatMap((c) => (c.total === null ? [] : [c.total]));
    return totals.length === 0 ? null : totals.reduce((a, b) => a + b, 0);
  };

  const resultsFor = (rows: Map<string, TechCommissionRow>, bps: Map<string, BranchPeriodRow>, start: string) => {
    const map = new Map<string, BranchResult>();
    // Each week counts people under the branch they were on that week.
    const inThisWeek = new Map<string, Entry[]>();
    for (const e of entriesAt(start, rows)) inThisWeek.set(e.key, [...(inThisWeek.get(e.key) ?? []), e]);
    const keys = new Set<string>([...techsByBranch.keys(), ...inThisWeek.keys(), ...[...branchesOfManager.values()].flat()]);
    for (const key of keys) {
      const bp = bps.get(key);
      map.set(key, branchCommission((inThisWeek.get(key) ?? []).map((e) => valuesIn(rows, e.t, e.slot)), bp?.ticketsOverride ?? null, bp?.paidAt ?? null));
    }
    return map;
  };

  const branchResult = useMemo(() => {
    if (!combined) return resultsFor(rowsByProfileId, branchPeriods, periodStart);
    // Each week gets its own Condition and $, then the weeks are added up — Finance pays week by week.
    const perWeek = weekData.map((w) => ({ w, res: resultsFor(w.rows, w.bp, w.start) }));
    const map = new Map<string, BranchResult>();
    const keys = new Set(perWeek.flatMap((x) => [...x.res.keys()]));
    for (const key of keys) {
      const weeks = perWeek.map((x) => ({ r: x.res.get(key)!, paid: !!x.w.bp.get(key)?.paidAt })).filter((x) => x.r);
      const withNumbers = weeks.filter((x) => hasNumbers(x.r));
      const completionPct = blendPct(withNumbers.map((x) => ({ pct: x.r.completionPct, w: x.r.completedTickets })));
      const ltpPct = blendPct(withNumbers.map((x) => ({ pct: x.r.ltpPct, w: x.r.completedTickets })));
      const allCondition4 = withNumbers.length > 0 && withNumbers.every((x) => x.r.allCondition4);
      const tier = allCondition4 ? resolveCommissionTier(0, 0) : resolveCommissionTier(completionPct, ltpPct);
      map.set(key, {
        completionPct,
        ltpPct,
        completedTickets: weeks.reduce((s2, x) => s2 + x.r.completedTickets, 0),
        counted: Math.max(0, ...weeks.map((x) => x.r.counted)),
        trainees: Math.max(0, ...weeks.map((x) => x.r.trainees)),
        condition4: Math.max(0, ...weeks.map((x) => x.r.condition4)),
        condition4Tickets: weeks.reduce((s2, x) => s2 + x.r.condition4Tickets, 0),
        allCondition4,
        ...tier,
        ticketsFromBranch: weeks.some((x) => x.r.ticketsFromBranch),
        earned: weeks.reduce((s2, x) => s2 + x.r.earned, 0),
        weekTiers: withNumbers.map((x) => x.r.tier),
        weeks: weeks.length,
        paidWeeks: weeks.filter((x) => x.paid).length,
        paidEarned: weeks.reduce((s2, x) => s2 + (x.paid ? x.r.earned : 0), 0),
      });
    }
    return map;
    // valuesIn / resultsFor read the maps passed in
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [techsByBranch, branchesOfManager, rowsByProfileId, branchPeriods, combined, weekData, periodStart, weekPicks, flashStays]);
  const isPaid = (key: string | null | undefined) => !combined && !!key && !!branchPeriods.get(key)?.paidAt;
  // Combined view: Flash tech / Damages / Total damage across the ticked weeks.
  const combinedBranch = (key: string) => {
    const rows = weekData.map((w) => w.bp.get(key)).filter((r): r is BranchPeriodRow => !!r);
    const yn = (f: "flashTech" | "damages") => (rows.some((r) => r[f] === true) ? true : rows.length > 0 && rows.every((r) => r[f] === false) ? false : null);
    const counts = rows.map((r) => r.damageCount).filter((n): n is number => n !== null);
    return { flashTech: yn("flashTech"), damages: yn("damages"), damageCount: counts.length ? counts.reduce((a, b) => a + b, 0) : null };
  };

  // Flash tech / Damages / Total damage from the Flash Tech Calendar and Tech Damages —
  // shown only where nothing was typed or imported for the branch.
  const [autoFacts, setAutoFacts] = useState<Map<string, AutoBranchFacts> | null>(null);
  const managedKeyList = useMemo(() => [...new Set([...branchesOfManager.values()].flat())].filter(Boolean).sort(), [branchesOfManager]);
  useEffect(() => {
    if (!periodStart || !periodEnd || periodStart > periodEnd || managedKeyList.length === 0) return;
    let cancelled = false;
    const weeks = combined ? tickedWeeks.map((w) => weekBounds(w)) : null;
    const inPeriod = (d: string) => !weeks || weeks.some((w) => d >= w.start && d <= w.end);
    getAutoBranchFacts(managedKeyList, periodStart, periodEnd, inPeriod)
      .then((m) => { if (!cancelled) setAutoFacts(m); })
      .catch((err) => { if (!cancelled) { console.warn("Flash tech / damages lookup failed:", err); setAutoFacts(null); } });
    return () => { cancelled = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [periodStart, periodEnd, combined, tickedWeeks.join(","), managedKeyList.join(","), reloadTick]);
  const autoOf = (key: string, field: "flashTech" | "damages" | "damageCount") => {
    const f = autoFacts?.get(key);
    if (!f) return null;
    const list = field === "flashTech" ? f.flashTrips : f.damages;
    const source = field === "flashTech" ? "Flash Tech Calendar" : "Tech Damages";
    return {
      yes: list.length > 0,
      count: list.length,
      title: list.length > 0 ? `From ${source}:\n${list.join("\n")}` : `Nothing in ${source} for this branch and period`,
    };
  };
  // First line of every table cell: as tall as a number box, so names, boxes, badges and amounts sit level.
  const line = "flex min-h-[30px] items-center";
  // No up/down arrows inside the number boxes: they pushed the last digit out of view.
  const numberBox = "glass-input text-sm py-1 rounded-md text-right tabular-nums w-[4.5rem] disabled:opacity-50 [appearance:textfield] [&::-webkit-inner-spin-button]:appearance-none [&::-webkit-outer-spin-button]:appearance-none";
  const autoTag = (title: string) => (
    <span className="block px-2 text-[9px] leading-3 text-sky-300" title={title}>auto</span>
  );
  const techBranchKey = (t: ProfileRow) => shownKey(t) ?? normBranch(t.assigned_branch);



  const managerTotal = (m: ProfileRow) => (branchesOfManager.get(m.id) ?? []).reduce((sum, k) => sum + (branchResult.get(k)?.earned ?? 0), 0);
  const grandTotal = managers.reduce((sum, m) => sum + managerTotal(m), 0);
  const paidTotal = managers.reduce(
    (sum, m) =>
      sum +
      (branchesOfManager.get(m.id) ?? []).reduce(
        (s2, k) => s2 + (combined ? branchResult.get(k)?.paidEarned ?? 0 : isPaid(k) ? branchResult.get(k)?.earned ?? 0 : 0),
        0
      ),
    0
  );
  const managedKeys = useMemo(() => new Set([...branchesOfManager.values()].flat()), [branchesOfManager]);
  const stats = useMemo(() => {
    let branchesWithNumbers = 0;
    let counted = 0;
    let trainees = 0;
    let condition4 = 0;
    for (const key of managedKeys) {
      const r = branchResult.get(key);
      if (hasNumbers(r)) branchesWithNumbers++;
      counted += r?.counted ?? 0;
      trainees += r?.trainees ?? 0;
      condition4 += r?.condition4 ?? 0;
    }
    return { branchesWithNumbers, branches: managedKeys.size, counted, trainees, condition4 };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [managedKeys, branchResult]);

  // Technician groups: one per branch, in manager order; branches with
  // technicians but no manager go last (they don't count for anyone).
  const techGroups = useMemo(() => {
    const groups: { key: string; managerNames: string[] }[] = [];
    const placed = new Set<string>();
    const managersOf = (key: string) => managers.filter((m) => (branchesOfManager.get(m.id) ?? []).includes(key)).map(nameOf);
    for (const m of managers) {
      for (const key of branchesOfManager.get(m.id) ?? []) {
        if (placed.has(key) || !key) continue;
        placed.add(key);
        groups.push({ key, managerNames: managersOf(key) });
      }
    }
    const rest = [...new Set([...techsByBranch.keys(), ...[...branchLabel.keys()].filter(Boolean)])].filter((k) => !placed.has(k)).sort(byBranchLabel);
    for (const key of rest) groups.push({ key, managerNames: [] });
    return groups;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [managers, branchesOfManager, techsByBranch, branchLabel]);

  // Branches no Branch Manager / Senior Branch Manager has — still listed in the BM table, never paid.
  const unmanagedKeys = useMemo(() => techGroups.filter((g) => g.managerNames.length === 0).map((g) => g.key), [techGroups]);
  // What those branches would have earned with a BM — shown for reference only, never in the totals or paid.
  const noBmTotal = unmanagedKeys.reduce((sum, k) => sum + (branchResult.get(k)?.earned ?? 0), 0);
  // BM table lines: by BM = each manager with all their branches, then branches with no BM;
  // by branch = one line per branch A–Z (managers with no branch last).
  const bmUnits = useMemo(() => {
    const units: { m: ProfileRow | null; keys: (string | null)[] }[] = [];
    if (bmSort === "bm") {
      for (const m of managers) {
        const keys = branchesOfManager.get(m.id) ?? [];
        if (keys.length > 0) units.push({ m, keys });
      }
      for (const key of unmanagedKeys) units.push({ m: null, keys: [key] });
      return units;
    }
    const lines: { m: ProfileRow | null; key: string }[] = [];
    const noBranch: ProfileRow[] = [];
    for (const m of managers) {
      const keys = branchesOfManager.get(m.id) ?? [];
      if (keys.length === 0) noBranch.push(m);
      for (const key of keys) lines.push({ m, key });
    }
    for (const key of unmanagedKeys) lines.push({ m: null, key });
    lines.sort((a, b) => labelOf(a.key).localeCompare(labelOf(b.key)) || (a.m ? nameOf(a.m) : "").localeCompare(b.m ? nameOf(b.m) : ""));
    for (const l of lines) units.push({ m: l.m, keys: [l.key] });
    void noBranch;
    return units;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [bmSort, managers, branchesOfManager, unmanagedKeys, branchLabel]);
  // BMs / SBMs with no branch in the week on screen — not listed as lines, only named under the table.
  const idleManagers = useMemo(() => managers.filter((m) => (branchesOfManager.get(m.id) ?? []).length === 0), [managers, branchesOfManager]);

  // ---- Trend ----
  const trendSpan = useMemo(() => {
    if (periods.length === 0) return null;
    let start = periods[0].periodStart;
    let end = periods[0].periodEnd;
    for (const p of periods) {
      if (p.periodStart < start) start = p.periodStart;
      if (p.periodEnd > end) end = p.periodEnd;
    }
    return { start, end };
  }, [periods]);

  useEffect(() => {
    if (!trendSpan) { setTrendRows([]); return; }
    let cancelled = false;
    setTrendLoading(true);
    getTechCommissionTallyInRange(trendSpan.start, trendSpan.end)
      .then((rows) => { if (!cancelled) setTrendRows(rows); })
      .catch((err) => console.error("Failed to load commission trend:", err))
      .finally(() => { if (!cancelled) setTrendLoading(false); });
    return () => { cancelled = true; };
  }, [trendSpan]);

  // eslint-disable-next-line react-hooks/exhaustive-deps
  const trendBranchOptions = useMemo(() => [...managedKeys].sort(byBranchLabel), [managedKeys, branchLabel]);
  useEffect(() => {
    if (!trendBranch && trendBranchOptions.length > 0) setTrendBranch(trendBranchOptions[0]);
  }, [trendBranch, trendBranchOptions]);

  const periodLabelByRange = useMemo(
    () => new Map(periods.map((p) => [`${p.periodStart}|${p.periodEnd}`, p.label])),
    [periods]
  );

  const trendChartData = useMemo(() => {
    const byId = new Map(people.map((p) => [p.id, p]));
    const byPeriod = new Map<string, TechCommissionRow[]>();
    for (const r of trendRows) {
      const person = byId.get(r.profileId);
      if (!person || (r.branchKey || branchKeyAt(person, r.periodStart)) !== trendBranch) continue;
      const key = `${r.periodStart}|${r.periodEnd}`;
      if (!byPeriod.has(key)) byPeriod.set(key, []);
      byPeriod.get(key)!.push(r);
    }
    return [...byPeriod.entries()]
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([key, rows]) => {
        const roll = rollUpBranch(rows);
        const [start, end] = key.split("|");
        return {
          periodLabel: periodLabelByRange.get(key) || `${start.slice(5)} – ${end.slice(5)}`,
          "Completion %": roll.completionPct,
          "LTP %": roll.ltpPct,
        };
      });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [trendRows, trendBranch, people, weekPicks, techPicks, separations, periodLabelByRange]);

  // ---- Saves ----
  const saveTechField = async (tech: ProfileRow, field: NumberField | "isTrainee", value: number | boolean, slot = "") => {
    const key = `${tech.id}|${slot}:${field}`;
    setSavingKey(key);
    setError(null);
    const rk = tallyKey(tech.id, slot);
    const before = originalRowsRef.current.get(rk);
    const current = techValues(tech, slot);
    const fromValue = before ? before[field] : current[field];
    try {
      const rowId = await upsertTechCommissionTally(
        tech.id,
        periodStart,
        periodEnd,
        {
          // The first save for a period also pins the Regular / Trainee shown, so it doesn't change if HR's flag does later.
          ...(before ? {} : { isTrainee: current.isTrainee }),
          [field]: value,
        },
        slot
      );
      const updatedRow: TechCommissionRow = {
        id: rowId,
        profileId: tech.id,
        periodStart,
        periodEnd,
        ...current,
        updatedAt: new Date().toISOString(),
        branchKey: slot,
        [field]: value,
      };
      setRowsByProfileId((prev) => new Map(prev).set(rk, updatedRow));
      originalRowsRef.current.set(rk, updatedRow);
      if (fromValue !== value) {
        void logActivity({
          action: "branch_commission_value_changed",
          targetType: "branch_commission_tech_tally",
          targetId: rowId,
          targetLabel: `${nameOf(tech)}${slot ? ` at ${labelOf(slot)}` : ""} — ${periodStart} to ${periodEnd}`,
          details: { field: field === "isTrainee" ? "trainee" : field, from: fromValue, to: value },
        });
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : `Failed to save ${field}.`);
    } finally {
      setSavingKey(null);
    }
  };

  const assignmentsError = (err: unknown) => {
    const message = err instanceof Error ? err.message : String(err);
    if (isAssignmentsMissingError(message)) setAssignmentsMissing(true);
    else setError(message);
  };
  const managerName = (id: string | null) => (id ? (managers.find((m) => m.id === id) ? nameOf(managers.find((m) => m.id === id)!) : id) : "Auto");
  const saveManagerPick = async (key: string, profileId: string) => {
    const branch = labelOf(key);
    const before = managerPicks.get(key)?.profileId ?? null;
    const to = profileId || null;
    if (before === to) return;
    setSavingAssign(`branch:${key}`);
    setError(null);
    try {
      await setBranchManagerPick(branch, to);
      setManagerPicks((prev) => {
        const next = new Map(prev);
        if (to) next.set(key, { profileId: to, branch });
        else next.delete(key);
        return next;
      });
      void logActivity({
        action: "branch_commission_manager_picked",
        targetType: "branch_commission_branch_managers",
        targetId: key,
        targetLabel: branch,
        details: { from: managerName(before), to: managerName(to) },
      });
    } catch (err) {
      assignmentsError(err);
    } finally {
      setSavingAssign(null);
    }
  };
  /**
   * A branch's BM for the week on screen. scope "on" = from this week on, "week" = only this week,
   * "before" = this week and every week before it. A change on a past week (or only this week)
   * also pins the next week to what it had, so later weeks don't move.
   */
  const saveManagerWeek = async (key: string, to: string | null, scope: "on" | "week" | "before") => {
    const branch = labelOf(key);
    const start = periodStart;
    const next = addDaysISO(start, 7);
    const list = bmWeeks.get(key) ?? [];
    const hasNext = list.some((w) => w.weekStart === next);
    const prevNext = bmPickAt(key, next);
    const nextV = prevNext ? prevNext.v : null;
    const prev = bmPickAt(key, start)?.v ?? null;
    const who = (id: string | null) => (id ? nameOf(people.find((x) => x.id === id) ?? ({ display_name: id } as ProfileRow)) : "Auto (profiles / Approval Chain)");
    const by = displayName || "someone";
    setSavingAssign(`branch:${key}`);
    setError(null);
    try {
      const removed: string[] = [];
      const saved: BranchManagerWeek[] = [];
      if (scope === "before") {
        for (const w of list) if (w.weekStart <= start && w.weekStart !== BM_WEEKS_EARLIEST) { await deleteBranchManagerWeek(key, w.weekStart); removed.push(w.weekStart); }
        saved.push(await setBranchManagerWeek(branch, BM_WEEKS_EARLIEST, to, by));
      } else {
        saved.push(await setBranchManagerWeek(branch, start, to, by));
      }
      if ((scope !== "on" || start < weekBounds().start) && !hasNext) saved.push(await setBranchManagerWeek(branch, next, nextV, by));
      setBmWeeks((m) => {
        const out = new Map(m);
        const kept = (out.get(key) ?? []).filter((w) => !removed.includes(w.weekStart) && !saved.some((x) => x.weekStart === w.weekStart));
        out.set(key, [...kept, ...saved].sort((a, b) => a.weekStart.localeCompare(b.weekStart)));
        return out;
      });
      void logActivity({
        action: "branch_commission_manager_picked",
        targetType: "branch_commission_branch_managers",
        targetId: key,
        targetLabel: branch,
        details: { week: start, scope: scope === "on" ? "from this week on" : scope === "week" ? "only this week" : "this week and every week before", from: who(prev), to: who(to) },
      });
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      if (isBranchManagerWeeksMissing(message)) {
        setBmWeeksMissing(true);
        setError("Run migration 0493_branch_commission_branch_manager_weeks.sql in Supabase so a branch's BM can be picked per week.");
      } else assignmentsError(err);
    } finally {
      setSavingAssign(null);
    }
  };
  const openBmModal = (key: string, to?: string) => {
    const cur = bmPickAt(key, periodStart)?.v ?? "";
    setBmScope("on");
    setBmModal({ key, to: to ?? cur });
  };

  // From the week on screen on: a move made on a past week also pins the week after it to the
  // old branch (unless that week has its own pick), so only that week changes.
  // remove: off the list ("") — for technicians too, whose "" otherwise means back to their Assigned Branch.
  const saveTechBranch = async (tech: ProfileRow, key: string, opts: { onlyThisWeek?: boolean; remove?: boolean } = {}) => {
    if (weekPicksMissing) {
      if (opts.remove) {
        setError("Run migration 0489_branch_commission_tech_branch_weeks.sql in Supabase so someone can be taken off the list.");
        return;
      }
      return saveTechBranchAllWeeks(tech, key);
    }
    const start = periodStart;
    const target: string | null = opts.remove ? "" : key ? key : isTechRole(tech) ? null : "";
    const prevRaw = rawPickAt(tech.id, start);
    const prev: string | null = prevRaw ? prevRaw.v : isTechRole(tech) ? null : "";
    const norm = (v: string | null) => (v === null ? normBranch(tech.assigned_branch) : v);
    if (norm(prev) === norm(target)) return;
    const nameOfKey = (v: string | null) => (v === null ? `Assigned Branch (${tech.assigned_branch || "none"})` : v === "" ? "Not on the list" : labelOf(v));
    setSavingAssign(`tech:${tech.id}`);
    setError(null);
    try {
      const saved: TechBranchWeek[] = [];
      saved.push(await setTechBranchWeek(tech.id, start, target === null || target === "" ? target : labelOf(target), displayName || "someone"));
      const next = addDaysISO(start, 7);
      const ownNext = (weekPicks.get(tech.id) ?? []).some((w) => w.weekStart === next);
      if ((opts.onlyThisWeek || start < weekBounds().start) && !ownNext) {
        saved.push(await setTechBranchWeek(tech.id, next, prev === null || prev === "" ? prev : labelOf(prev), displayName || "someone"));
      }
      setWeekPicks((m) => {
        const out = new Map(m);
        const list = (out.get(tech.id) ?? []).filter((w) => !saved.some((x) => x.weekStart === w.weekStart));
        out.set(tech.id, [...list, ...saved].sort((a, b) => a.weekStart.localeCompare(b.weekStart)));
        return out;
      });
      void logActivity({
        action: "branch_commission_tech_moved",
        targetType: "branch_commission_tech_branches",
        targetId: tech.id,
        targetLabel: nameOf(tech),
        details: { week: start, from: nameOfKey(prev), to: nameOfKey(target) },
      });
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      if (isTechBranchWeeksMissing(message)) {
        setWeekPicksMissing(true);
        setError("Run migration 0489_branch_commission_tech_branch_weeks.sql in Supabase so a branch can be picked per week.");
      } else assignmentsError(err);
    } finally {
      setSavingAssign(null);
    }
  };
  // Before 0489: one pick for every week.
  const saveTechBranchAllWeeks = async (tech: ProfileRow, key: string) => {
    if ((techPicks.get(tech.id)?.branchKey ?? "") === key) return;
    const assigned = `Assigned Branch (${tech.assigned_branch || "none"})`;
    const before = techPicks.get(tech.id)?.branch ?? null;
    const branch = key ? labelOf(key) : null;
    setSavingAssign(`tech:${tech.id}`);
    setError(null);
    try {
      await setTechBranchPick(tech.id, branch);
      setTechPicks((prev) => {
        const next = new Map(prev);
        if (key && branch) next.set(tech.id, { branchKey: key, branch });
        else next.delete(tech.id);
        return next;
      });
      void logActivity({
        action: "branch_commission_tech_moved",
        targetType: "branch_commission_tech_branches",
        targetId: tech.id,
        targetLabel: nameOf(tech),
        details: { from: before ?? assigned, to: branch ?? assigned },
      });
    } catch (err) {
      assignmentsError(err);
    } finally {
      setSavingAssign(null);
    }
  };
  // Every branch a technician can be moved to.
  const allBranchKeys = useMemo(
    () => [...branchLabel.keys()].filter(Boolean).sort(byBranchLabel),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [branchLabel]
  );

  const saveBranchField = async (key: string, fields: BranchPeriodFields, what: string) => {
    const before = branchPeriods.get(key);
    setSavingBranch(`${key}:${what}`);
    setError(null);
    try {
      const saved = await upsertBranchPeriod(labelOf(key), periodStart, periodEnd, fields);
      setBranchPeriods((prev) => new Map(prev).set(key, saved));
      const pick = (r: BranchPeriodRow | undefined) =>
        what === "paid" ? (r?.paidAt ? `Paid (${r.paidByName || "?"})` : "Not paid")
        : what === "flashTech" ? r?.flashTech ?? null
        : what === "damages" ? r?.damages ?? null
        : what === "damageCount" ? r?.damageCount ?? null
        : what === "ticketsOverride" ? r?.ticketsOverride ?? null
        : r?.note ?? "";
      void logActivity({
        action: what === "paid" ? (saved.paidAt ? "branch_commission_marked_paid" : "branch_commission_paid_undone") : "branch_commission_branch_value_changed",
        targetType: "branch_commission_branch_period",
        targetId: saved.id,
        targetLabel: `${labelOf(key)} — ${periodStart} to ${periodEnd}`,
        details: { field: what, from: pick(before), to: pick(saved), ...(what === "paid" ? { amount: branchResult.get(key)?.earned ?? 0 } : {}) },
      });
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      if (isBranchPeriodMissingError(message)) setBranchPeriodMissing(true);
      else setError(message);
    } finally {
      setSavingBranch(null);
    }
  };
  const markPaid = async (key: string) => {
    const amount = branchResult.get(key)?.earned ?? 0;
    if (!confirm(`Mark ${labelOf(key)} as Paid for ${periodStart} to ${periodEnd} (${money(amount)})?\n\nIts numbers lock for this period. This is for tracking only — nothing is sent to payroll.`)) return;
    const myId = uid ? await getMyProfileId(uid).catch(() => null) : null;
    await saveBranchField(key, { paidAt: new Date().toISOString(), paidBy: myId, paidByName: displayName || "" }, "paid");
  };
  const undoPaid = async (key: string) => {
    if (!confirm(`Undo Paid for ${labelOf(key)} (${periodStart} to ${periodEnd})? Its numbers unlock.`)) return;
    await saveBranchField(key, { paidAt: null, paidBy: null, paidByName: null }, "paid");
  };
  const yesNoText = (v: boolean | null) =>
    v === null ? <span className="text-muted-foreground">—</span> : (
      <span className={`inline-flex rounded-full border px-2 py-0.5 text-[11px] font-semibold ${v ? "border-rose-400/50 bg-rose-500/20 text-rose-200" : "border-emerald-400/40 bg-emerald-500/15 text-emerald-200"}`}>
        {v ? "Yes" : "No"}
      </span>
    );
  const combinedYesNo = (key: string, field: "flashTech" | "damages", v: boolean | null) => {
    const auto = v === null ? autoOf(key, field) : null;
    return (
      <div title={auto?.title}>
        <div className={line}>{yesNoText(auto ? auto.yes : v)}</div>
        {auto && autoTag(auto.title)}
      </div>
    );
  };
  const combinedDamage = (key: string, count: number | null) => {
    const auto = count === null ? autoOf(key, "damageCount") : null;
    return (
      <div title={auto?.title}>
        <div className={`${line} justify-end px-2 tabular-nums`}>{count ?? auto?.count ?? "—"}</div>
        {auto && autoTag(auto.title)}
      </div>
    );
  };
  const yesNoValue = (v: boolean | null | undefined) => (v === true ? "yes" : v === false ? "no" : "");
  const yesNoSelect = (key: string, field: "flashTech" | "damages", typed: boolean | null | undefined) => {
    const auto = typed === null || typed === undefined ? autoOf(key, field) : null;
    const value = auto ? auto.yes : typed;
    return (
    <div>
    <div className={line}>
    <select
      value={auto ? "" : yesNoValue(value)}
      title={auto ? `${auto.title}\n\nPick Yes or No to set it yourself.` : undefined}
      onChange={(e) => void saveBranchField(key, { [field]: e.target.value === "" ? null : e.target.value === "yes" }, field)}
      disabled={branchPeriodMissing || isPaid(key) || savingBranch !== null}
      className={`glass-input !w-auto text-[11px] py-0.5 pl-2 pr-7 rounded-full font-semibold disabled:opacity-60 ${
        value === true ? "!bg-rose-500/20 !border-rose-400/50 text-rose-200" : value === false ? "!bg-emerald-500/15 !border-emerald-400/40 text-emerald-200" : "text-muted-foreground"
      }`}
    >
      <option value="">{auto ? (auto.yes ? "Yes" : "No") : "—"}</option>
      <option value="no">No</option>
      <option value="yes">Yes</option>
    </select>
    </div>
    {auto && autoTag(auto.title)}
    </div>
    );
  };
  const branchNumberInput = (key: string, field: "damageCount" | "ticketsOverride", value: number | null | undefined, placeholder: string) => {
    const auto = field === "damageCount" && (value === null || value === undefined) ? autoOf(key, "damageCount") : null;
    return (
    <div className="flex flex-col items-end">
    <input
      key={`${key}:${field}:${value ?? ""}:${periodStart}:${periodEnd}`}
      type="number"
      min="0"
      step="1"
      defaultValue={value ?? ""}
      placeholder={auto ? String(auto.count) : placeholder}
      title={auto ? `${auto.title}\n\nType a number to set it yourself.` : undefined}
      onBlur={(e) => {
        const rawValue = e.target.value.trim();
        const next = rawValue === "" ? null : Math.max(0, Math.round(Number(rawValue) || 0));
        if (next === (value ?? null)) return;
        void saveBranchField(key, { [field]: next }, field);
      }}
      onKeyDown={(e) => { if (e.key === "Enter") (e.target as HTMLInputElement).blur(); }}
      disabled={branchPeriodMissing || isPaid(key) || savingBranch !== null}
      className={`${numberBox} px-2 ${auto ? "placeholder:text-sky-200/80" : ""}`}
    />
    {auto && autoTag(auto.title)}
    </div>
    );
  };

  const handleNumberBlur = (tech: ProfileRow, field: NumberField, rawValue: string, slot = "") => {
    const value = Math.max(0, field === "completedTickets" ? Math.round(Number(rawValue) || 0) : roundPct(Number(rawValue) || 0));
    const saved = originalRowsRef.current.get(tallyKey(tech.id, slot));
    if (saved ? roundPct(saved[field]) === value : value === 0) return;
    void saveTechField(tech, field, value, slot);
  };
  // A second branch this week, added by hand (saved as that branch's row, blank numbers).
  const addSecondBranch = async (tech: ProfileRow, key: string) => {
    if (!tallyHasBranchColumn()) {
      setError("Run migration 0490_branch_commission_tech_tally_branch.sql in Supabase first — a second branch in the same week needs it.");
      return;
    }
    setSavingAssign(`tech:${tech.id}`);
    setError(null);
    try {
      const own = techValues(tech, "");
      const rowId = await upsertTechCommissionTally(tech.id, periodStart, periodEnd, { isTrainee: own.isTrainee }, key);
      const row: TechCommissionRow = { id: rowId, profileId: tech.id, periodStart, periodEnd, completionPct: 0, ltpPct: 0, completedTickets: 0, isTrainee: own.isTrainee, updatedAt: new Date().toISOString(), branchKey: key };
      setRowsByProfileId((prev) => new Map(prev).set(tallyKey(tech.id, key), row));
      originalRowsRef.current.set(tallyKey(tech.id, key), row);
      void logActivity({
        action: "branch_commission_second_branch_added",
        targetType: "branch_commission_tech_tally",
        targetId: rowId,
        targetLabel: `${nameOf(tech)} at ${labelOf(key)} — ${periodStart} to ${periodEnd}`,
        details: { week: periodStart, branch: labelOf(key) },
      });
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setSavingAssign(null);
    }
  };
  const removeSecondBranch = async (tech: ProfileRow, key: string) => {
    if (!confirm(`Take ${nameOf(tech)} off ${labelOf(key)} for this week? Their numbers there are removed.`)) return;
    setSavingAssign(`tech:${tech.id}`);
    setError(null);
    try {
      await deleteTechCommissionTally(tech.id, periodStart, periodEnd, key);
      setRowsByProfileId((prev) => { const m = new Map(prev); m.delete(tallyKey(tech.id, key)); return m; });
      originalRowsRef.current.delete(tallyKey(tech.id, key));
      void logActivity({
        action: "branch_commission_second_branch_removed",
        targetType: "branch_commission_tech_tally",
        targetId: tech.id,
        targetLabel: `${nameOf(tech)} at ${labelOf(key)} — ${periodStart} to ${periodEnd}`,
        details: { week: periodStart, branch: labelOf(key) },
      });
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setSavingAssign(null);
    }
  };

  const handlePeriodLabelBlur = async (rawLabel: string) => {
    const label = rawLabel.trim();
    if (currentPeriodSaved && label === originalPeriodLabelRef.current) return;
    setSavingLabel(true);
    setError(null);
    try {
      const periodId = await upsertCommissionPeriodLabel(periodStart, periodEnd, label);
      void logActivity({
        action: "branch_commission_period_labeled",
        targetType: "branch_manager_commission_period",
        targetId: periodId,
        targetLabel: `${periodStart} to ${periodEnd}`,
        details: { from: originalPeriodLabelRef.current, to: label },
      });
      originalPeriodLabelRef.current = label;
      refreshPeriods();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to save period name.");
    } finally {
      setSavingLabel(false);
    }
  };

  const openRowHistory = async (tech: ProfileRow, slot = "") => {
    const row = rowsByProfileId.get(tallyKey(tech.id, slot));
    if (!row) return;
    setRowHistoryTarget({ tallyId: row.id, personName: nameOf(tech) });
    setRowHistoryEntries([]);
    setRowHistoryLoading(true);
    try {
      setRowHistoryEntries(await getActivityLog({ targetId: row.id, targetType: "branch_commission_tech_tally", limit: 50 }));
    } catch (err) {
      console.error("Failed to load Branch Commission row history:", err);
    } finally {
      setRowHistoryLoading(false);
    }
  };

  const selectHistoryPeriod = (period: CommissionPeriod) => {
    showWeek(period.periodStart, period.periodEnd);
    setHistoryMenuOpen(false);
  };

  // The BM table and the technicians table share their first 7 columns, so BM ↔ Tech, Completion,
  // LTP, Tickets, Condition and Total line up. cqw = the panel's width: the columns grow with the
  // page (or when zoomed out), the same in both tables even when only one has a scrollbar.
  const sharedCols = ["max(160px, 14.5cqw)", "max(112px, 9.6cqw)", "max(96px, 8cqw)", "max(96px, 8cqw)", "max(96px, 8cqw)", "max(118px, 9.6cqw)", "max(108px, 9.4cqw)"]
    .map((width, i) => <col key={i} style={{ width }} />);
  const td = "px-3 py-2 align-top";
  const th = "px-3 py-2.5 text-[10px] font-semibold tracking-wider text-muted-foreground uppercase whitespace-nowrap";

  const numberInput = (tech: ProfileRow, field: NumberField, value: number, hidden: boolean, slot = "", branchKey = techBranchKey(tech)) => {
    const saving = savingKey === `${tech.id}|${slot}:${field}`;
    const locked = isPaid(branchKey);
    if (hidden) return <div className={`${line} justify-end px-2 text-xs text-muted-foreground/60`}>—</div>;
    return (
      <div className={`${line} relative justify-end gap-1`}>
        {saving && <Loader2 className="h-3.5 w-3.5 animate-spin text-slate-400" />}
        <input
          key={`${tech.id}|${slot}:${field}:${value}:${periodStart}:${periodEnd}`}
          type="number"
          step={field === "completedTickets" ? "1" : "0.01"}
          min="0"
          max={field === "completedTickets" ? undefined : "100"}
          defaultValue={value === 0 ? "" : field === "completedTickets" ? value : value.toFixed(2)}
          placeholder={field === "completedTickets" ? "0" : "0.00"}
          onBlur={(e) => handleNumberBlur(tech, field, e.target.value, slot)}
          onKeyDown={(e) => { if (e.key === "Enter") (e.target as HTMLInputElement).blur(); }}
          disabled={saving || migrationMissing || locked || combined}
          title={combined ? "Combined weeks are view-only — pick one week to edit" : locked ? "This branch is marked Paid for this period — undo Paid to change it" : undefined}
          className={`${numberBox} ${field === "completedTickets" ? "px-2" : "pl-1 pr-5"}`}
        />
        {field !== "completedTickets" && <span className="pointer-events-none absolute right-1.5 text-xs text-muted-foreground">%</span>}
      </div>
    );
  };

  const tierBadge = (tier: CommissionTier, label: string) => (
    <span className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-0.5 text-[11px] font-semibold whitespace-nowrap ${TIER_BADGE_CLASSES[tier]}`} title={label}>
      <span className={`h-1.5 w-1.5 rounded-full ${TIER_DOT_CLASSES[tier]}`} />
      Condition {tier}
    </span>
  );

  // Combined weeks: one small badge per week.
  const weekBadges = (tiers: CommissionTier[]) => (
    <span className="inline-flex items-center gap-1 flex-wrap" title="Each week's own Condition">
      {tiers.map((t, i) => (
        <span key={i} className={`inline-flex items-center rounded-full border px-1.5 py-0.5 text-[10px] font-semibold ${TIER_BADGE_CLASSES[t]}`}>C{t}</span>
      ))}
    </span>
  );

  // Under a branch's Tickets: what a Condition 4 technician took out — or may still be in a typed-in branch total.
  const condition4Note = (r: BranchResult) =>
    r.condition4 === 0 ? null : r.ticketsFromBranch ? (
      <span className="block text-[9px] text-amber-300" title="This ticket count was typed in for the whole branch. Condition 4 technicians don't count, so make sure their tickets aren't in it.">check: {r.condition4} Condition 4</span>
    ) : r.condition4Tickets > 0 ? (
      <span className="block text-[9px] text-red-300" title="Tickets of Condition 4 technicians — left out of the branch">{r.condition4Tickets} not counted</span>
    ) : null;

  // A branch's name: click to see how it got its Condition.
  const branchLink = (key: string, className = "") => (
    <button
      type="button"
      onClick={() => setBreakdownKey(key)}
      title="See how this branch got its Condition"
      className={`rounded-sm text-left underline decoration-dotted decoration-1 underline-offset-[3px] hover:text-sky-200 focus-visible:outline focus-visible:outline-1 focus-visible:outline-sky-300 ${className}`}
    >
      {labelOf(key)}
    </button>
  );

  // "Change BM" under a branch in the BM table (one week at a time).
  const changeBmLink = (key: string) =>
    !combined && !bmWeeksMissing && !assignmentsMissing && !isPaid(key) ? (
      <button type="button" onClick={() => openBmModal(key)} className="-mt-1 block text-[10px] text-sky-300 hover:text-sky-200">Change BM</button>
    ) : null;
  const noBmRow = (key: string, ui: number) => {
                  const r = branchResult.get(key);
                  const bp = !combined ? branchPeriods.get(key) : undefined;
                  const cb = combined ? combinedBranch(key) : null;
                  return (
                    <tr key={`nobm:${key}`} className={`border-b border-white/10 ${ui % 2 === 1 ? "bg-white/[0.02]" : ""}`}>
                      <td className={`${td} pl-5`}>
                        <div className={`${line} text-xs italic text-amber-300/80`}>No branch manager</div>
                      </td>
                      <td className={`${td} text-xs`}>
                        <div className={line}>{branchLink(key)}</div>
                        {changeBmLink(key)}
                        {bp?.note && <div className="mt-0.5 break-words text-[10px] text-amber-300">{bp.note}</div>}
                      </td>
                      {hasNumbers(r) && r ? (
                        <>
                          <td className={td}><div className={`${line} justify-end tabular-nums`}>{pctText(r.completionPct)}</div></td>
                          <td className={td}><div className={`${line} justify-end tabular-nums`}>{pctText(r.ltpPct)}</div></td>
                          <td className={`${td} text-right`}>
                            <div className={`${line} justify-end px-2 tabular-nums`}>{r.completedTickets}</div>
                            {condition4Note(r)}
                          </td>
                          <td className={td}>{combined ? null : <div className={line}>{tierBadge(r.tier, r.label)}</div>}</td>
                        </>
                      ) : (
                        <>
                          <td colSpan={2} className={td}>
                            <div className={`${line} justify-end text-right text-xs text-muted-foreground/70`}>
                              {(branchResult.get(key)?.counted ?? 0) === 0 ? "No counted technicians at this branch" : "Waiting for numbers"}
                            </div>
                          </td>
                          <td className={td} />
                          <td className={td} />
                        </>
                      )}
                      <td className={`${td} text-right`} title="No BM / SBM has this branch, so this commission is not paid to anyone and is left out of the totals. Shown so you can see what the branch would have earned.">
                        {hasNumbers(r) && r ? (
                          <>
                            <div className={`${line} justify-end font-mono tabular-nums text-emerald-300 opacity-60`}>{money(r.earned)}</div>
                            <div className="-mt-1 text-[10px] leading-3 text-amber-300/80">would earn · no BM, not paid</div>
                          </>
                        ) : (
                          <div className={`${line} justify-end text-[11px] text-muted-foreground/70`} title="No Completion % / LTP % / tickets entered for this branch yet (it has no Branch Manager, so it would not be paid anyway)">No data entered</div>
                        )}
                      </td>
                      <td className={td}>{cb ? combinedYesNo(key, "flashTech", cb.flashTech) : yesNoSelect(key, "flashTech", bp?.flashTech)}</td>
                      <td className={td}>{cb ? combinedYesNo(key, "damages", cb.damages) : yesNoSelect(key, "damages", bp?.damages)}</td>
                      <td className={`${td} text-right`}>{cb ? combinedDamage(key, cb.damageCount) : branchNumberInput(key, "damageCount", bp?.damageCount, "—")}</td>
                      <td className={`${td} pr-5`}><div className={`${line} text-xs text-muted-foreground/60`}>—</div></td>
                    </tr>
                  );
};

  return (
    <>
    {importOpen && (
      <BranchCommissionImportModal
        onClose={() => setImportOpen(false)}
        periods={periods}
        importerName={displayName || ""}
        saveBlocked={branchPeriodMissing ? "Run migration 0479_branch_commission_branch_period.sql in Supabase first — until then this is a preview only." : null}
        context={() => ({
          branches: new Map([...branchLabel].filter(([k]) => !!k)),
          technicians: technicians.map((t) => ({ id: t.id, name: nameOf(t), branchKey: techBranchKey(t) })),
          managersOf: (key) => managers.filter((m) => (branchesOfManager.get(m.id) ?? []).includes(key)).map(nameOf),
          bmPeople: people.filter(canBeBm).map((p) => ({ id: p.id, name: nameOf(p) })),
          managerIdsAt: (key, start) => {
            const v = bmPickAt(key, start)?.v;
            if (v) return [v];
            return allManagers.filter((m) => bmInWeek(m, start) && (autoBranchesOfManager.get(m.id) ?? []).includes(key)).map((m) => m.id);
          },
          nameOfId: (id) => { const x = people.find((q) => q.id === id); return x ? nameOf(x) : "someone"; },
        })}
        bmRowAt={(key, week) => { const w = (bmWeeks.get(key) ?? []).find((x) => x.weekStart === week); return w ? { profileId: w.profileId } : undefined; }}
        bmPickAt={bmPickAt}
        onImported={(first) => {
          refreshPeriods();
          if (first) showWeek(first.start, first.end);
          setReloadTick((n) => n + 1);
          getBranchManagerWeeks()
            .then((rows) => {
              const map = new Map<string, BranchManagerWeek[]>();
              for (const r of rows) map.set(r.branchKey, [...(map.get(r.branchKey) ?? []), r]);
              setBmWeeks(map);
            })
            .catch(() => {});
        }}
      />
    )}
    <div className="panel p-0 overflow-hidden">
      {/* Header + period controls */}
      <div className="px-5 py-4 border-b border-white/10 flex items-start justify-between gap-4 flex-wrap">
        <div>
          <h2 className="font-semibold text-base">Branch Commission</h2>
          <p className="text-xs text-muted-foreground mt-1 max-w-xl">
            Per-ticket commission for each branch a manager runs. Enter technicians' numbers below and each branch's Condition
            and total update as you go. A branch's Completion and LTP are the average of its technicians, each counted the same.
            Trainees and Condition 4 technicians don't count.
          </p>
        </div>
        <div className="flex items-center gap-2 flex-wrap justify-end shrink-0">
          {(loading || savingLabel) && <Loader2 className="h-4 w-4 animate-spin text-slate-400" />}
          <button
            type="button"
            onClick={() => setImportOpen(true)}
            disabled={migrationMissing}
            title="Import Finance's weekly Branch Commission sheet — shows a preview first"
            className="btn text-xs px-3 py-1.5 inline-flex items-center gap-1.5 disabled:opacity-40"
          >
            <Upload className="h-3.5 w-3.5" /> Import
          </button>
          <div className="relative flex items-center gap-1 rounded-md border border-white/10 bg-white/[0.03] px-1 py-1">
            <button type="button" onClick={() => { const w = shiftWeek(weekBounds(periodStart).start, -1); showWeek(w.start, w.end); }} title="Previous week" className="px-2 py-1 rounded text-slate-300 hover:text-white hover:bg-white/10">‹</button>
            <button
              type="button"
              onClick={() => setWeekMenuOpen((v) => !v)}
              title="Pay week, Sunday–Saturday — tick more than one to see them combined"
              className="glass-input !w-auto text-sm py-1 px-2 rounded-md tabular-nums inline-flex items-center gap-2"
            >
              {combined
                ? `${tickedWeeks.length} weeks: ${usDate(periodStart)} – ${usDate(periodEnd)}`
                : `${usDate(periodStart)} – ${usDate(periodEnd)}${isWeek(periodStart, periodEnd) ? (periodStart === weekBounds().start ? " (this week)" : "") : " (saved range)"}`}
              <ChevronDown className="h-3.5 w-3.5 text-slate-400" />
            </button>
            {weekMenuOpen && (
              <>
                <div className="fixed inset-0 z-20" onClick={() => setWeekMenuOpen(false)} />
                <div className="absolute left-0 top-full mt-1 w-72 rounded-lg border border-white/10 bg-slate-900 shadow-2xl z-30">
                  <div className="px-3 py-2 border-b border-white/10 flex items-center justify-between gap-2">
                    <span className="text-[10px] text-muted-foreground">Click a week to open it · tick boxes to combine</span>
                    {combined && (
                      <button type="button" onClick={() => showWeek(periodStart)} className="text-[10px] text-sky-300 hover:text-white">Clear</button>
                    )}
                  </div>
                  <div className="max-h-80 overflow-y-auto py-1">
                    {weekOptions().map((w) => {
                      const ticked = combined ? tickedWeeks.includes(w.start) : w.start === periodStart && w.end === periodEnd;
                      const current = !combined && ticked;
                      return (
                        <div key={w.start} className={`flex items-center gap-2 px-3 py-1.5 text-sm tabular-nums hover:bg-white/5 ${current ? "bg-sky-500/10" : ""}`}>
                          <input
                            type="checkbox"
                            checked={ticked}
                            onChange={() => {
                              const base = combined ? tickedWeeks : isWeek(periodStart, periodEnd) ? [periodStart] : [];
                              applyTicked(ticked ? base.filter((x) => x !== w.start) : [...base, w.start]);
                            }}
                            className="h-3.5 w-3.5 accent-sky-500 cursor-pointer"
                            aria-label={`Combine ${usDate(w.start)} – ${usDate(w.end)}`}
                          />
                          <button
                            type="button"
                            onClick={() => { showWeek(w.start, w.end); setWeekMenuOpen(false); }}
                            className={`flex-1 text-left ${ticked ? "text-white" : "text-slate-300"}`}
                          >
                            {usDate(w.start)} – {usDate(w.end)}
                            {w.start === weekBounds().start && <span className="text-[10px] text-sky-300"> (this week)</span>}
                          </button>
                        </div>
                      );
                    })}
                  </div>
                </div>
              </>
            )}
            <button type="button" onClick={() => { const w = shiftWeek(weekBounds(periodStart).start, 1); showWeek(w.start, w.end); }} title="Next week" className="px-2 py-1 rounded text-slate-300 hover:text-white hover:bg-white/10">›</button>
            <button type="button" onClick={() => { const w = weekBounds(); showWeek(w.start, w.end); }} className="px-2 py-1 rounded text-[11px] text-slate-400 hover:text-white hover:bg-white/10">This week</button>
          </div>
          {!combined && (
            <>
            <input
              type="text"
              value={periodLabelDraft}
              onChange={(e) => setPeriodLabelDraft(e.target.value)}
              placeholder="Name this period…"
              className="glass-input text-sm py-1.5 px-2 rounded-md !w-44"
            />
            <button
              type="button"
              onClick={() => void handlePeriodLabelBlur(periodLabelDraft)}
              disabled={savingLabel || (currentPeriodSaved && periodLabelDraft.trim() === originalPeriodLabelRef.current)}
              title={currentPeriodSaved ? "Save the renamed period" : "Save this new period"}
              className="btn text-xs px-3 py-1.5 disabled:opacity-40"
            >
              Save
            </button>
            </>
          )}
          <div className="relative">
            <button
              type="button"
              onClick={() => setHistoryMenuOpen((v) => !v)}
              className="inline-flex items-center gap-1.5 text-xs px-3 py-1.5 rounded-md border border-white/10 text-slate-300 hover:text-white hover:bg-white/5"
            >
              <HistoryIcon className="h-3.5 w-3.5" />
              History
              <ChevronDown className="h-3 w-3" />
            </button>
            {historyMenuOpen && (
              <div className="absolute right-0 mt-1 w-80 max-h-96 overflow-y-auto rounded-lg border border-white/10 bg-slate-900 shadow-2xl z-20">
                <div className="px-3 py-2 border-b border-white/10 text-[10px] font-semibold uppercase tracking-wide text-muted-foreground sticky top-0 bg-slate-900">
                  Saved Periods ({periods.length})
                </div>
                {periods.length === 0 ? (
                  <p className="px-3 py-4 text-xs text-muted-foreground">No periods saved yet.</p>
                ) : (
                  periods.map((p) => (
                    <button
                      key={p.id}
                      type="button"
                      onClick={() => selectHistoryPeriod(p)}
                      className={`w-full text-left px-3 py-2.5 text-xs hover:bg-white/5 border-b border-white/5 last:border-b-0 ${
                        p.periodStart === periodStart && p.periodEnd === periodEnd ? "bg-white/5 text-white" : "text-slate-300"
                      }`}
                    >
                      <div className="font-medium">{p.label || `${p.periodStart} – ${p.periodEnd}`}</div>
                      {p.label && <div className="text-[10px] text-muted-foreground mt-0.5">{p.periodStart} – {p.periodEnd}</div>}
                    </button>
                  ))
                )}
              </div>
            )}
          </div>
        </div>
      </div>

      {(combined || overlappingPeriod || migrationMissing || assignmentsMissing || branchPeriodMissing || error || periodStart > periodEnd) && (
        <div className="px-5 pt-3 space-y-2">
          {combined && (
            <p className="text-xs text-sky-200 bg-sky-500/10 border border-sky-500/30 rounded-md px-3 py-2">
              Showing {tickedWeeks.length} weeks combined ({tickedWeeks.map((w) => usDate(w)).join(", ")}): tickets added up, % weighted by tickets,
              and each week's Condition and $ worked out on its own, then added. View only — pick one week to edit or mark as paid.
            </p>
          )}
          {periodStart > periodEnd && (
            <p className="text-xs text-red-300 bg-red-500/10 border border-red-500/30 rounded-md px-3 py-2">
              The start date ({usDate(periodStart)}) is after the end date ({usDate(periodEnd)}) — nothing can load. Pick a week from the list.
            </p>
          )}
          {overlappingPeriod && (
            <p className="text-xs text-amber-200 bg-amber-500/10 border border-amber-500/30 rounded-md px-3 py-2">
              This range overlaps an already-saved period — <span className="font-semibold">{overlappingPeriod.label || `${overlappingPeriod.periodStart} – ${overlappingPeriod.periodEnd}`}</span>{" "}
              ({overlappingPeriod.periodStart} – {overlappingPeriod.periodEnd}). Overlapping days may get double-counted.
            </p>
          )}
          {migrationMissing && (
            <p className="text-xs text-amber-200 bg-amber-500/10 border border-amber-500/30 rounded-md px-3 py-2">
              Run migration <code>0417_branch_commission_tech_tally.sql</code> in Supabase to start entering technicians' numbers.
            </p>
          )}
          {assignmentsMissing && (
            <p className="text-xs text-amber-200 bg-amber-500/10 border border-amber-500/30 rounded-md px-3 py-2">
              Run migration <code>0476_branch_commission_assignments.sql</code> in Supabase to pick a branch's manager or move a technician to another branch here.
            </p>
          )}
          {branchPeriodMissing && (
            <p className="text-xs text-amber-200 bg-amber-500/10 border border-amber-500/30 rounded-md px-3 py-2">
              Run migration <code>0479_branch_commission_branch_period.sql</code> in Supabase for Flash tech, Damages, Total damage, Mark as Paid and Import.
            </p>
          )}
          {error && <p className="text-xs text-red-300 bg-red-500/10 border border-red-500/30 rounded-md px-3 py-2">{error}</p>}
        </div>
      )}

      {/* Period at a glance */}
      <div className="px-5 py-4 grid grid-cols-2 lg:grid-cols-4 gap-3">
        <div className="rounded-lg border border-emerald-500/25 bg-emerald-500/[0.07] px-4 py-3">
          <div className="text-[10px] font-semibold uppercase tracking-wider text-emerald-300">Total commission</div>
          <div className="mt-1 text-2xl font-bold font-mono tabular-nums text-emerald-300">{money(grandTotal)}</div>
          <div className="mt-1 text-[11px] text-muted-foreground tabular-nums">
            Paid <span className="text-emerald-300 font-semibold">{money(paidTotal)}</span> · Unpaid <span className="text-amber-300 font-semibold">{money(grandTotal - paidTotal)}</span>
          </div>
          {noBmTotal > 0 && (
            <div className="mt-0.5 text-[11px] text-muted-foreground tabular-nums" title="Commission branches with no Branch Manager would have earned. Not paid, not in the total.">
              Not paid (no BM): <span className="text-slate-300 font-semibold">{money(noBmTotal)}</span>
            </div>
          )}
        </div>
        <div className="rounded-lg border border-white/10 bg-white/[0.03] px-4 py-3">
          <div className="text-[10px] font-semibold uppercase tracking-wider text-muted-foreground">Branches entered</div>
          <div className="mt-1 text-2xl font-bold tabular-nums">
            {stats.branchesWithNumbers}
            <span className="text-sm font-medium text-muted-foreground"> / {stats.branches}</span>
          </div>
        </div>
        <div className="rounded-lg border border-white/10 bg-white/[0.03] px-4 py-3">
          <div className="text-[10px] font-semibold uppercase tracking-wider text-muted-foreground">Managers</div>
          <div className="mt-1 text-2xl font-bold tabular-nums">{managers.length - idleManagers.length}</div>
        </div>
        <div className="rounded-lg border border-white/10 bg-white/[0.03] px-4 py-3">
          <div className="text-[10px] font-semibold uppercase tracking-wider text-muted-foreground">Technicians counted</div>
          <div className="mt-1 text-2xl font-bold tabular-nums">
            {stats.counted}
            {stats.trainees > 0 && <span className="text-sm font-medium text-amber-300"> · {stats.trainees} trainee{stats.trainees === 1 ? "" : "s"} excluded</span>}
            {stats.condition4 > 0 && <span className="text-sm font-medium text-red-300"> · {stats.condition4} Condition 4 left out</span>}
          </div>
        </div>
      </div>

      {/* Condition legend */}
      <div className="px-5 pb-4 flex flex-wrap items-end gap-3">
        <div>
          <div className="overflow-x-auto rounded-md border border-white/10 bg-white/[0.03]">
            <table className="text-[11px]">
              <thead>
                <tr className="border-b border-white/10 text-left text-muted-foreground">
                  <th className="px-3 py-1.5 font-medium" />
                  <th className="px-3 py-1.5 font-medium"><span className="font-semibold text-foreground">Completion</span> · target at least 50%</th>
                  <th className="px-3 py-1.5 font-medium"><span className="font-semibold text-foreground">LTP</span> · target under 50%</th>
                  <th className="px-3 py-1.5 font-medium">Pay</th>
                </tr>
              </thead>
              <tbody>
                {LEGEND_ROWS.map((r, i) => {
                  const first = i === 0 || LEGEND_ROWS[i - 1].tier !== r.tier;
                  const span = LEGEND_ROWS.filter((x) => x.tier === r.tier).length;
                  const rule = TIER_RULES.find((x) => x.tier === r.tier)!;
                  const lastOfTier = i === LEGEND_ROWS.length - 1 || LEGEND_ROWS[i + 1].tier !== r.tier;
                  return (
                    <tr key={i} className={lastOfTier && i < LEGEND_ROWS.length - 1 ? "border-b border-white/10" : ""}>
                      {first && (
                        <td rowSpan={span} className="px-3 py-1 align-middle">
                          <span className="inline-flex items-center gap-1.5 whitespace-nowrap font-semibold">
                            <span className={`h-2 w-2 rounded-full ${TIER_DOT_CLASSES[r.tier]}`} />
                            Condition {r.tier}
                          </span>
                        </td>
                      )}
                      <td className={`px-3 py-1 ${legendCellClass(r.completion)}`}>{r.completion}</td>
                      <td className={`px-3 py-1 ${legendCellClass(r.ltp)}`}>{r.ltp}</td>
                      {first && <td rowSpan={span} className="whitespace-nowrap px-3 py-1 align-middle font-semibold">{rule.rate}</td>}
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
          <p className="mt-1 text-[11px] text-muted-foreground" title="Example: Completion 30% and LTP 60% fits Condition 3 and 4, so it's Condition 4.">
            If more than one fits, the lower-paying one applies.
          </p>
        </div>
        <div className="ml-auto inline-flex items-center gap-1.5 text-[11px] text-muted-foreground">
          Sort
          <div className="inline-flex rounded-md border border-white/10 bg-white/5 p-0.5">
            {([["bm", "By BM"], ["branch", "By branch"]] as const).map(([k, label]) => (
              <button
                key={k}
                type="button"
                onClick={() => pickBmSort(k)}
                className={`px-2.5 py-1 rounded ${bmSort === k ? "bg-sky-600 text-white font-semibold" : "hover:text-foreground"}`}
              >
                {label} A–Z
              </button>
            ))}
          </div>
        </div>
      </div>

      {/* Summary — one line per manager per branch */}
      <div className="@container border-t border-white/10">
      <div className="overflow-x-auto">
        <table className="w-full min-w-[1180px] table-fixed text-sm">
          <colgroup>
            {sharedCols}
            <col style={{ width: "max(84px, 6.6cqw)" }} />
            <col style={{ width: "max(84px, 6.6cqw)" }} />
            <col style={{ width: "max(108px, 8.4cqw)" }} />
            <col />
          </colgroup>
          <thead className="sticky top-0 z-10">
            <tr className="border-b border-white/10 bg-slate-900">
              <th className={`${th} pl-5 text-left`}>BM Name</th>
              <th className={`${th} text-left`}>Branch</th>
              <th className={`${th} text-right`}>Completion</th>
              <th className={`${th} text-right`}>LTP</th>
              <th className={`${th} text-right`}>Tickets</th>
              <th className={`${th} text-left`}>Condition</th>
              <th className={`${th} text-right`}>Total Earned</th>
              <th className={`${th} text-left`}>Flash tech</th>
              <th className={`${th} text-left`}>Damages</th>
              <th className={`${th} text-right`}>Total damage</th>
              <th className={`${th} pr-5 text-left`}>Status</th>
            </tr>
          </thead>
          <tbody>
            {managers.length === 0 && unmanagedKeys.length === 0 ? (
              <tr><td colSpan={11} className="px-4 py-10 text-center text-muted-foreground text-sm">No one currently holds a Branch Manager-tier role.</td></tr>
            ) : (
              bmUnits.map((u, mi) => {
                if (!u.m) return noBmRow(u.keys[0]!, mi);
                const m = u.m;
                const lines = u.keys;
                const band = mi % 2 === 1 ? "bg-white/[0.02]" : "";
                return (
                  <Fragment key={`${m.id}:${lines[0] ?? ""}`}>
                    {lines.map((key, i) => {
                      const r = key ? branchResult.get(key) : undefined;
                      const bp = key && !combined ? branchPeriods.get(key) : undefined;
                      const cb = key && combined ? combinedBranch(key) : null;
                      const last = i === lines.length - 1 && lines.length === 1;
                      return (
                        <tr key={key ?? "none"} className={`${band} border-b ${last ? "border-white/10" : "border-white/5"}`}>
                          {i === 0 && (
                            <td className={`${td} pl-5`} rowSpan={lines.length}>
                              <div className={`${line} py-1 font-semibold leading-tight`}>{nameOf(m)}</div>
                              <div className="-mt-1 flex flex-wrap items-center gap-1.5 text-[10px] text-muted-foreground">{roleOf(m)}{deactivatedNote(m)}</div>
                            </td>
                          )}
                          <td className={`${td} text-xs`}>
                            <div className={line}>{key ? branchLink(key) : <span className="text-muted-foreground italic">No branch assigned</span>}</div>
                            {key && changeBmLink(key)}
                            {key && bp?.note && <div className="mt-0.5 break-words text-[10px] text-amber-300">{bp.note}</div>}
                          </td>
                          {key && hasNumbers(r) && r ? (
                            <>
                              <td className={td}><div className={`${line} justify-end tabular-nums`}>{pctText(r.completionPct)}</div></td>
                              <td className={td}><div className={`${line} justify-end tabular-nums`}>{pctText(r.ltpPct)}</div></td>
                              <td className={`${td} text-right`}>
                                <div className="flex flex-col items-end gap-0.5">
                                  {combined ? (
                                    <div className={`${line} px-2 tabular-nums`}>{r.completedTickets}</div>
                                  ) : (
                                    branchNumberInput(key, "ticketsOverride", bp?.ticketsOverride, String(r.ticketsFromBranch ? "" : r.completedTickets))
                                  )}
                                  <span className="text-[9px] text-muted-foreground">{combined ? `${r.weeks ?? 0} weeks added up` : r.ticketsFromBranch ? "branch total" : "techs added up"}</span>
                                  {condition4Note(r)}
                                </div>
                              </td>
                              <td className={td}>
                                <div className={line}>
                                {combined ? weekBadges(r.weekTiers ?? []) : tierBadge(r.tier, r.label)}
                                </div>
                              </td>
                              <td className={td}><div className={`${line} justify-end font-mono font-semibold tabular-nums text-emerald-300`}>{money(r.earned)}</div></td>
                            </>
                          ) : (
                            <>
                              <td colSpan={2} className={td}>
                                <div className={`${line} justify-end text-right text-xs text-muted-foreground/70`}>
                                  {!key ? "" : (r?.counted ?? 0) === 0 ? "No counted technicians at this branch" : "Waiting for numbers"}
                                </div>
                              </td>
                              <td className={`${td} text-right`}>{key && !combined ? branchNumberInput(key, "ticketsOverride", bp?.ticketsOverride, "0") : null}</td>
                              <td className={td} />
                              <td className={td}><div className={`${line} justify-end font-mono text-muted-foreground/60`}>—</div></td>
                            </>
                          )}
                          <td className={td}>{cb && key ? combinedYesNo(key, "flashTech", cb.flashTech) : key ? yesNoSelect(key, "flashTech", bp?.flashTech) : null}</td>
                          <td className={td}>{cb && key ? combinedYesNo(key, "damages", cb.damages) : key ? yesNoSelect(key, "damages", bp?.damages) : null}</td>
                          <td className={`${td} text-right`}>
                            {!key ? null : cb ? combinedDamage(key, cb.damageCount) : branchNumberInput(key, "damageCount", bp?.damageCount, "—")}
                          </td>
                          <td className={`${td} pr-5`}>
                            <div className={line}>
                            {!key ? null : combined ? (
                              <span
                                className={`inline-flex items-center gap-1 rounded-full border px-2.5 py-0.5 text-[11px] font-semibold ${
                                  r?.weeks && r.paidWeeks === r.weeks ? "border-emerald-400/50 bg-emerald-500/15 text-emerald-200" : r?.paidWeeks ? "border-amber-400/50 bg-amber-500/15 text-amber-200" : "border-white/15 text-muted-foreground"
                                }`}
                              >
                                {r?.paidWeeks ?? 0} of {tickedWeeks.length} weeks paid
                              </span>
                            ) : bp?.paidAt ? (
                              <span className="inline-flex items-center gap-1.5">
                                <span
                                  className="inline-flex items-center gap-1 rounded-full border border-emerald-400/50 bg-emerald-500/15 px-2.5 py-0.5 text-[11px] font-semibold text-emerald-200"
                                  title={`Paid by ${bp.paidByName || "—"} on ${new Date(bp.paidAt).toLocaleString()}`}
                                >
                                  <CheckCircle2 className="h-3 w-3" /> Paid
                                </span>
                                {canUndoPaid && (
                                  <button
                                    type="button"
                                    onClick={() => void undoPaid(key)}
                                    disabled={savingBranch !== null}
                                    title="Undo Paid (unlocks this branch's numbers)"
                                    className="rounded-md p-1 text-slate-500 hover:text-white hover:bg-white/10 disabled:opacity-30"
                                  >
                                    <Undo2 className="h-3.5 w-3.5" />
                                  </button>
                                )}
                              </span>
                            ) : (
                              <button
                                type="button"
                                onClick={() => void markPaid(key)}
                                disabled={branchPeriodMissing || savingBranch !== null}
                                className="btn text-[11px] py-0.5 px-2.5 disabled:opacity-40"
                              >
                                {savingBranch === `${key}:paid` ? <Loader2 className="h-3 w-3 animate-spin" /> : null} Mark as Paid
                              </button>
                            )}
                            </div>
                          </td>
                        </tr>
                      );
                    })}
                    {lines.length > 1 && (
                      <tr className={`${band} border-b border-white/10`}>
                        <td colSpan={6} className="px-3 py-1.5 text-right text-[11px] text-muted-foreground">{nameOf(m)} · {lines.length} branches</td>
                        <td className="px-3 py-1.5 text-right font-mono font-bold tabular-nums whitespace-nowrap">{money(managerTotal(m))}</td>
                        <td colSpan={4} />
                      </tr>
                    )}
                  </Fragment>
                );
              })
            )}
            {idleManagers.length > 0 && (
              <tr className="border-b border-white/10">
                <td colSpan={11} className="px-5 py-2 text-[11px] text-muted-foreground">
                  No branch this week (not listed): {idleManagers.map((m) => `${nameOf(m)}${m.is_active ? "" : " (deactivated)"}`).join(", ")}
                </td>
              </tr>
            )}
          </tbody>
          {(managers.length > 0 || unmanagedKeys.length > 0) && (
            <tfoot className="sticky bottom-0">
              <tr className="border-t border-white/10 bg-slate-900">
                <td className="px-3 py-3 pl-5 font-semibold" colSpan={6}>{combined ? `Total commission for ${tickedWeeks.length} weeks` : "Total commission for period"}</td>
                <td className="px-3 py-3 text-right font-mono font-bold tabular-nums text-emerald-300 whitespace-nowrap">{money(grandTotal)}</td>
                <td colSpan={4} className="px-3 py-3 text-[11px] text-muted-foreground tabular-nums">
                  Paid {money(paidTotal)} · Unpaid {money(grandTotal - paidTotal)}
                </td>
              </tr>
              {noBmTotal > 0 && (
                <tr className="bg-slate-900">
                  <td className="px-3 pb-3 pl-5 text-xs text-muted-foreground" colSpan={6}>Not paid: branches with no Branch Manager (would have earned)</td>
                  <td className="px-3 pb-3 text-right font-mono tabular-nums text-slate-400 whitespace-nowrap">{money(noBmTotal)}</td>
                  <td colSpan={4} className="px-3 pb-3 text-[11px] text-muted-foreground">Not in the total above</td>
                </tr>
              )}
            </tfoot>
          )}
        </table>
      </div>
      </div>
    </div>

    {/* Technicians — grouped by branch, under its manager */}
    <div className="panel p-0 overflow-hidden mt-4">
      <div className="flex items-center justify-between gap-3 border-b border-white/10 px-5 py-2.5">
        <div className="text-xs text-muted-foreground">
          <p>Each technician's Condition and Total use their own numbers. The manager is paid on the branch's Condition, so the technicians' totals can add up to a different amount.</p>
          <p className="mt-0.5 text-[11px]">{notListed.filter((x) => x.main === null).length} people with a technician or manager role aren't on the list</p>
        </div>
        <div className="flex shrink-0 items-center gap-2">
          <button
            type="button"
            disabled={combined}
            onClick={() => setPersonModal({ mode: "remove" })}
            title="Take someone off Branch Commission"
            className="inline-flex items-center gap-1.5 rounded-md border border-rose-500/40 bg-rose-500/10 px-2.5 py-1 text-xs font-semibold text-rose-200 hover:bg-rose-500/20 disabled:opacity-40"
          >
            <Minus className="h-3.5 w-3.5" /> Remove technician
          </button>
          <button
            type="button"
            disabled={combined}
            onClick={() => setPersonModal({ mode: "add", branchKey: "" })}
            className="inline-flex items-center gap-1.5 rounded-md border border-sky-500/40 bg-sky-500/10 px-2.5 py-1 text-xs font-semibold text-sky-200 hover:bg-sky-500/20 disabled:opacity-40"
          >
            <Plus className="h-3.5 w-3.5" /> Add technician
          </button>
        </div>
      </div>
      <div className="@container">
      <div className="overflow-x-auto max-h-[75vh] overflow-y-auto">
        <table className="w-full min-w-[980px] table-fixed text-sm">
          <colgroup>
            {sharedCols}
            <col />
            <col style={{ width: 56 }} />
          </colgroup>
          <thead className="sticky top-0 z-10">
            <tr className="border-b border-white/10 bg-slate-900">
              <th className={`${th} pl-5 text-left`}>Tech</th>
              <th className={`${th} text-left`}>Counts as</th>
              <th className={`${th} text-right`}>Completion</th>
              <th className={`${th} text-right`}>LTP</th>
              <th className={`${th} text-right`}>Tickets</th>
              <th className={`${th} text-left`} title="Each technician's own numbers. Condition 4 is left out of the branch. The commission is paid on the branch's Condition.">Condition</th>
              <th className={`${th} text-right`} title="The technician's own Condition rate × their tickets. The commission is paid on the branch's Condition.">Total</th>
              <th className={`${th} text-left`}>Note</th>
              <th className={th} />
            </tr>
          </thead>
          <tbody>
            {techGroups.length === 0 ? (
              <tr><td colSpan={9} className="px-4 py-10 text-center text-muted-foreground text-sm">No one currently holds a Technician-tier role.</td></tr>
            ) : (
              techGroups.map((g) => {
                const techs = techsByBranch.get(g.key) ?? [];
                const r = branchResult.get(g.key);
                const unmanaged = g.managerNames.length === 0;
                const shown = !unmanaged && hasNumbers(r) && r ? r : null;
                const ownTotals = techs.reduce((sum, e) => sum + (techEarned(e.t, e.slot, g.key) ?? 0), 0);
                return (
                  <Fragment key={g.key || "none"}>
                    <tr className="border-b border-white/10 bg-white/[0.04]">
                      <td colSpan={2} className={`${td} pl-5`}>
                        <div className={`${line} gap-3`}>
                          {g.key ? branchLink(g.key, "font-semibold") : <span className="font-semibold">{labelOf(g.key)}</span>}
                          {g.key && !combined && (
                            <button type="button" onClick={() => setPersonModal({ mode: "add", branchKey: g.key })} className="inline-flex items-center gap-0.5 text-[11px] text-sky-300 hover:text-sky-200">
                              <Plus className="h-3 w-3" /> Add
                            </button>
                          )}
                        </div>
                        <div className="flex items-center gap-1.5 text-[11px] text-muted-foreground">
                          BM:
                        <select
                          value={(() => { const v = bmPickAt(g.key, lastViewStart)?.v; return v && managers.some((m) => m.id === v) ? v : ""; })()}
                          onChange={(e) => (bmWeeksMissing ? void saveManagerPick(g.key, e.target.value) : openBmModal(g.key, e.target.value))}
                          disabled={!g.key || assignmentsMissing || savingAssign !== null || isPaid(g.key) || (combined && !bmWeeksMissing)}
                          title={g.key ? "Whose commission this branch counts toward (Branch Commission only — profiles and Approval Chain don't change)" : "Technicians with no branch can't be given a manager"}
                          className={`glass-input !w-auto min-w-0 truncate text-[11px] py-0.5 pl-2 pr-7 rounded-md disabled:opacity-50 ${unmanaged ? "text-amber-300 border-amber-500/40" : "text-slate-200"}`}
                        >
                          <option value="">
                            {autoManagerNamesOf(g.key).length > 0 ? `${autoManagerNamesOf(g.key).join(", ")} (from profiles / Approval Chain)` : "No manager — not counted in any commission"}
                          </option>
                          {(bmWeeksMissing ? managers : bmCandidates).map((m) => (
                            <option key={m.id} value={m.id}>{nameOf(m)} — {roleOf(m)}{m.is_active ? "" : " (deactivated)"}</option>
                          ))}
                        </select>
                          {savingAssign === `branch:${g.key}` && <Loader2 className="h-3 w-3 animate-spin text-slate-400" />}
                        </div>
                      </td>
                      <td className={td}>{shown && <div className={`${line} justify-end font-semibold tabular-nums`}>{pctText(shown.completionPct)}</div>}</td>
                      <td className={td}>{shown && <div className={`${line} justify-end font-semibold tabular-nums`}>{pctText(shown.ltpPct)}</div>}</td>
                      <td className={td}>{shown && <div className={`${line} justify-end px-2 font-semibold tabular-nums`}>{shown.completedTickets}</div>}</td>
                      <td className={td}>{shown && <div className={line}>{combined ? weekBadges(shown.weekTiers ?? []) : tierBadge(shown.tier, shown.label)}</div>}</td>
                      <td className={`${td} text-right`}>
                        {shown && <div className={`${line} justify-end font-mono font-semibold tabular-nums text-emerald-300`} title="The branch's commission: its Condition rate × its tickets">{money(shown.earned)}</div>}
                        {shown && ownTotals !== shown.earned && (
                          <div className="-mt-1 text-[10px] tabular-nums text-muted-foreground" title="The technicians' own totals below, added up. For comparison only — the manager is paid the branch's amount above.">techs: {money(ownTotals)}</div>
                        )}
                      </td>
                      <td colSpan={2} className={`${td} pr-5`}>
                        <div className={`${line} text-[11px] text-muted-foreground`}>
                          <span>
                            {r?.counted ?? 0} counted{r && r.trainees > 0 ? <span className="text-amber-300"> · {r.trainees} trainee{r.trainees === 1 ? "" : "s"}</span> : null}
                            {r && r.condition4 > 0 ? <span className="text-red-300"> · {r.condition4} Condition 4 left out</span> : null}
                          </span>
                        </div>
                      </td>
                    </tr>
                    {techs.length === 0 && (
                      <tr className="border-b border-white/5">
                        <td colSpan={9} className="px-3 py-2 pl-8 text-xs text-muted-foreground">No technicians this week</td>
                      </tr>
                    )}
                    {techs.map((e) => {
                      const t = e.t;
                      const v = techValues(t, e.slot, g.key);
                      const row = rowsByProfileId.get(tallyKey(t.id, e.slot));
                      const savingTrainee = savingKey === `${t.id}|${e.slot}:isTrainee`;
                      return (
                        <tr key={`${t.id}|${e.slot}`} className={`border-b border-white/5 hover:bg-white/[0.03] ${v.isTrainee ? "bg-amber-500/[0.03]" : ""}`}>
                          <td className={`${td} pl-8`}>
                            {(() => {
                              const own = branchKeyAt(t, periodStart);
                              const moved = e.slot === "" && isTechRole(t) && !!own && own !== normBranch(t.assigned_branch);
                              const added = (e.slot === "" && !isTechRole(t)) || (e.slot !== "" && !e.flash);
                              return (
                                <>
                                  <div className={`${line} flex-wrap gap-x-1.5 gap-y-0.5 py-1 leading-tight`}>
                                    <span className={v.isTrainee || !t.is_active ? "text-muted-foreground" : "font-medium"}>{nameOf(t)}</span>
                                    {deactivatedNote(t)}
                                    {e.flash && tag(e.slot !== "" && own ? `${e.flash} · from ${labelOf(own)}` : e.flash, "purple", "Flash Tech Calendar trip")}
                                    {added && tag(e.slot !== "" ? "Added · this week" : "Added", "blue")}
                                    {moved && tag("Moved", "blue", `Assigned Branch: ${t.assigned_branch || "none"}`)}
                                  </div>
                                  {e.days && (
                                    <div className="-mt-1 text-[10px] text-slate-400" title={e.slot === "" ? "Days here this week — the rest are on the Flash Tech trip" : "Days at this branch this week (Flash Tech trip)"}>
                                      {e.slot === "" ? "Here " : "Flash "}{e.days}
                                    </div>
                                  )}
                                  <div className={`${e.days ? "mt-0.5" : "-mt-1"} flex items-center gap-2 text-[10px] text-muted-foreground`}>
                                    <span>{roleOf(t)}</span>
                                    {!combined && e.slot === "" && !isPaid(g.key) && (
                                      <button type="button" onClick={() => setPersonModal({ mode: "move", person: t })} disabled={savingAssign !== null} className="text-sky-300 hover:text-sky-200 disabled:opacity-40">
                                        Move
                                      </button>
                                    )}
                                    {!combined && e.slot !== "" && !e.flash && !isPaid(g.key) && (
                                      <button type="button" onClick={() => void removeSecondBranch(t, e.slot)} disabled={savingAssign !== null} className="text-slate-400 hover:text-rose-300 disabled:opacity-40">
                                        Remove
                                      </button>
                                    )}
                                    {savingAssign === `tech:${t.id}` && <Loader2 className="h-3 w-3 animate-spin text-slate-400" />}
                                  </div>
                                </>
                              );
                            })()}
                          </td>
                          <td className={td}>
                            <div className={`${line} gap-1.5`}>
                              <select
                                value={v.isTrainee ? "trainee" : "regular"}
                                onChange={(ev) => void saveTechField(t, "isTrainee", ev.target.value === "trainee", e.slot)}
                                disabled={savingTrainee || migrationMissing || isPaid(g.key) || combined}
                                className={`glass-input text-xs py-1 pl-2 pr-7 rounded-md disabled:opacity-50 ${v.isTrainee ? "text-amber-300 border-amber-500/40" : ""}`}
                              >
                                <option value="regular">Regular</option>
                                <option value="trainee">Trainee</option>
                              </select>
                              {savingTrainee && <Loader2 className="h-3.5 w-3.5 animate-spin text-slate-400" />}
                            </div>
                          </td>
                          <td className={td}>{numberInput(t, "completionPct", v.completionPct, v.isTrainee, e.slot, g.key)}</td>
                          <td className={td}>{numberInput(t, "ltpPct", v.ltpPct, v.isTrainee, e.slot, g.key)}</td>
                          <td className={td}>{numberInput(t, "completedTickets", v.completedTickets, v.isTrainee, e.slot, g.key)}</td>
                          {(() => {
                            const own = v.isTrainee ? [] : techConditions(t, e.slot, g.key);
                            const total = techEarned(t, e.slot, g.key);
                            const first = combined ? undefined : own[0];
                            const rule = first && TIER_RULES.find((x) => x.tier === first.tier);
                            // Not on a branch paid before the rule: it was still counted there.
                            const leftOut = first?.tier === 4 && (r?.condition4 ?? 0) > 0;
                            return (
                              <>
                                <td className={td}>
                                  <div className={line}>
                                    {own.length === 0 ? (
                                      <span className="text-xs text-muted-foreground/60" title={v.isTrainee ? "Trainees don't count in the commission" : "Waiting for a Completion %"}>—</span>
                                    ) : first && rule ? (
                                      tierBadge(first.tier, `${rule.rule}: ${rule.rate}. This technician's own numbers — ${leftOut ? "left out of the branch (% and tickets)" : "the commission is paid on the branch's Condition"}.`)
                                    ) : (
                                      weekBadges(own.map((c) => c.tier))
                                    )}
                                  </div>
                                </td>
                                <td className={td}>
                                  <div
                                    className={`${line} justify-end tabular-nums ${total === null ? "" : "font-mono"} ${total ? "" : "text-muted-foreground/60"}`}
                                    title={total === null ? undefined : combined ? "Each week's own Condition rate × that week's tickets, added up" : `Own Condition: ${rule?.rate} × ${v.completedTickets} tickets`}
                                  >
                                    {total === null ? "—" : money(total)}
                                  </div>
                                </td>
                                <td className={td}>
                                  <div className={`${line} flex-wrap gap-x-3 text-[11px]`}>
                                    {leftOut && <span className="text-red-300">Not counted in the branch</span>}
                                    {first?.noLtp && <span className="text-amber-300">LTP % is blank (counted as 0%)</span>}
                                  </div>
                                </td>
                              </>
                            );
                          })()}
                          <td className={`${td} pr-5`}>
                            <div className={`${line} justify-end`}>
                              <button
                                type="button"
                                onClick={() => void openRowHistory(t, e.slot)}
                                disabled={!row || combined}
                                title={row ? "View change history" : "Nothing saved yet for this period"}
                                className="inline-flex items-center justify-center rounded-md p-1.5 text-slate-500 hover:text-white hover:bg-white/10 disabled:opacity-20 disabled:cursor-not-allowed"
                              >
                                <HistoryIcon className="h-3.5 w-3.5" />
                              </button>
                            </div>
                          </td>
                        </tr>
                      );
                    })}
                  </Fragment>
                );
              })
            )}
          </tbody>
        </table>
      </div>
      </div>
    </div>

    {bmModal && (() => {
      const close = () => setBmModal(null);
      const cur = bmPickAt(bmModal.key, periodStart)?.v ?? "";
      const auto = autoManagerNamesOf(bmModal.key);
      const same = (bmModal.to || "") === cur && bmScope !== "before";
      const save = async () => {
        await saveManagerWeek(bmModal.key, bmModal.to || null, bmScope);
        close();
      };
      return createPortal(
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4" onClick={close}>
          <div className="w-full max-w-md space-y-3 rounded-xl border border-white/10 bg-slate-900 p-4 shadow-2xl" onClick={(ev) => ev.stopPropagation()}>
            <div className="flex items-center justify-between">
              <h3 className="text-sm font-semibold text-white">BM for {labelOf(bmModal.key)}</h3>
              <button type="button" onClick={close} className="text-slate-400 hover:text-white"><X className="h-4 w-4" /></button>
            </div>
            <p className="text-[11px] text-muted-foreground">Week of {periodStart}. Branch Commission only — profiles and Approval Chain don't change.</p>
            <label className="block text-xs text-slate-300">
              Branch manager
              <select value={bmModal.to} onChange={(ev) => setBmModal({ ...bmModal, to: ev.target.value })} className="glass-input mt-1 w-full rounded-md py-1.5 pl-2 pr-8 text-sm">
                <option value="">{auto.length > 0 ? `Auto — ${auto.join(", ")} (from profiles / Approval Chain)` : "Auto — no manager (not counted)"}</option>
                {bmCandidates.map((m) => (
                  <option key={m.id} value={m.id}>{nameOf(m)} — {roleOf(m)}{m.is_active ? "" : " (deactivated)"}</option>
                ))}
              </select>
            </label>
            <div className="space-y-1.5 text-xs">
              <label className="flex items-start gap-2">
                <input type="radio" checked={bmScope === "on"} onChange={() => setBmScope("on")} className="mt-0.5" />
                <span className="font-semibold text-white">From this week on</span>
              </label>
              <label className="flex items-start gap-2">
                <input type="radio" checked={bmScope === "week"} onChange={() => setBmScope("week")} className="mt-0.5" />
                <span className="font-semibold text-white">Only this week</span>
              </label>
              <label className="flex items-start gap-2">
                <input type="radio" checked={bmScope === "before"} onChange={() => setBmScope("before")} className="mt-0.5" />
                <span>
                  <span className="font-semibold text-white">This week and every week before it</span>
                  <span className="text-muted-foreground"> — later weeks keep what they have</span>
                </span>
              </label>
            </div>
            {same && <p className="text-[11px] text-amber-300">That's already the BM this week.</p>}
            <div className="flex justify-end gap-2 pt-1">
              <button type="button" onClick={close} className="btn text-sm px-3 py-1.5">Cancel</button>
              <button type="button" disabled={same || savingAssign !== null} onClick={() => void save()} className="inline-flex items-center gap-1.5 rounded-md bg-sky-600 px-3 py-1.5 text-sm font-semibold text-white hover:bg-sky-500 disabled:opacity-40">
                {savingAssign !== null && <Loader2 className="h-3.5 w-3.5 animate-spin" />} Save
              </button>
            </div>
          </div>
        </div>,
        document.body
      );
    })()}

    {personModal?.mode === "remove" && (() => {
      const close = () => { setPersonModal(null); setPmSearch(""); setPmPersonId(""); setPmScope("on"); };
      const q = pmSearch.trim().toLowerCase();
      // Everyone on the list this week, by branch.
      const onList = people
        .flatMap((p) => { const key = branchKeyAt(p, periodStart); return key === null ? [] : [{ p, key }]; })
        .sort((a, b) => byBranchLabel(a.key, b.key) || byName(a.p, b.p));
      const shown = onList.filter(({ p, key }) => !q || `${nameOf(p)} ${roleOf(p)} ${labelOf(key)}`.toLowerCase().includes(q));
      const picked = onList.find((x) => x.p.id === pmPersonId) ?? null;
      const own = picked ? rowsByProfileId.get(tallyKey(picked.p.id, "")) : undefined;
      const hasNumbers = !!own && (own.completionPct > 0 || own.ltpPct > 0 || own.completedTickets > 0);
      const canSave = !!picked && !isPaid(picked.key) && savingAssign === null;
      const save = async () => {
        if (!picked) return;
        await saveTechBranch(picked.p, "", { onlyThisWeek: pmScope === "week", remove: true });
        close();
      };
      return createPortal(
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4" onClick={close}>
          <div className="w-full max-w-md space-y-3 rounded-xl border border-white/10 bg-slate-900 p-4 shadow-2xl" onClick={(ev) => ev.stopPropagation()}>
            <div className="flex items-center justify-between">
              <h3 className="text-sm font-semibold text-white">Remove technician</h3>
              <button type="button" onClick={close} aria-label="Close" className="text-slate-400 hover:text-white"><X className="h-4 w-4" /></button>
            </div>
            <p className="text-[11px] text-muted-foreground">Takes them off Branch Commission only. Their profile, pay and Approval Chain don't change, and Add technician puts them back.</p>
            <div className="space-y-1.5">
              <input autoFocus value={pmSearch} onChange={(ev) => setPmSearch(ev.target.value)} placeholder="Search name or branch" className="glass-input w-full rounded-md px-2 py-1.5 text-sm" />
              <div className="max-h-56 overflow-y-auto rounded-md border border-white/10">
                {shown.length === 0 ? (
                  <p className="px-3 py-3 text-center text-xs text-muted-foreground">No one found.</p>
                ) : (
                  shown.map(({ p: x, key }) => {
                    const locked = isPaid(key);
                    return (
                      <button
                        key={x.id}
                        type="button"
                        disabled={locked}
                        onClick={() => setPmPersonId(x.id)}
                        title={locked ? `${labelOf(key)} is marked Paid for this week. Undo Paid first.` : undefined}
                        className={`flex w-full items-center justify-between gap-2 border-b border-white/5 px-3 py-1.5 text-left text-xs hover:bg-white/5 disabled:cursor-not-allowed disabled:opacity-50 ${pmPersonId === x.id ? "bg-rose-500/15" : ""}`}
                      >
                        <span className="flex items-center gap-1.5">
                          <span className="font-medium text-white">{nameOf(x)}</span>
                          {deactivatedNote(x)}
                        </span>
                        <span className="text-[10px] text-muted-foreground">{labelOf(key)}{locked ? " · Paid" : ""}</span>
                      </button>
                    );
                  })
                )}
              </div>
            </div>
            <div className="space-y-1.5 text-xs">
              <label className="flex items-start gap-2">
                <input type="radio" checked={pmScope === "on"} onChange={() => setPmScope("on")} className="mt-0.5" />
                <span><span className="font-semibold text-white">From this week on</span></span>
              </label>
              <label className="flex items-start gap-2">
                <input type="radio" checked={pmScope === "week"} onChange={() => setPmScope("week")} className="mt-0.5" />
                <span>
                  <span className="font-semibold text-white">Only this week</span>
                  <span className="text-muted-foreground"> — back on the list next week</span>
                </span>
              </label>
            </div>
            {picked && hasNumbers && (
              <p className="text-[11px] text-amber-300">{nameOf(picked.p)} has numbers this week. They stay saved, but stop counting in {labelOf(picked.key)}.</p>
            )}
            <div className="flex justify-end gap-2 pt-1">
              <button type="button" onClick={close} className="btn text-sm px-3 py-1.5">Cancel</button>
              <button type="button" disabled={!canSave} onClick={() => void save()} className="inline-flex items-center gap-1.5 rounded-md bg-rose-600 px-3 py-1.5 text-sm font-semibold text-white hover:bg-rose-500 disabled:opacity-40">
                {savingAssign !== null && <Loader2 className="h-3.5 w-3.5 animate-spin" />} Remove{picked ? ` ${nameOf(picked.p)}` : ""}
              </button>
            </div>
          </div>
        </div>,
        document.body
      );
    })()}

    {personModal && personModal.mode !== "remove" && (() => {
      const isMove = personModal.mode === "move";
      const person = isMove ? personModal.person : people.find((x) => x.id === pmPersonId) ?? null;
      const main = person ? branchKeyAt(person, periodStart) : null;
      const branch = pmBranch || (personModal.mode === "add" ? personModal.branchKey : "");
      const close = () => { setPersonModal(null); setPmSearch(""); setPmPersonId(""); setPmBranch(""); setPmScope("on"); };
      const q = pmSearch.trim().toLowerCase();
      const choices = notListed.filter(({ p }) => !q || `${nameOf(p)} ${roleOf(p)} ${p.assigned_branch ?? ""}`.toLowerCase().includes(q));
      // Move: "" = back to Assigned Branch (technicians) / off the list (anyone else).
      const sameAsNow = !!person && (branch === "" ? main === (isTechRole(person) ? normBranch(person.assigned_branch) : null) : branch === main);
      const canSave = !!person && (isMove || branch !== "") && !sameAsNow && savingAssign === null;
      const save = async () => {
        if (!person) return;
        if (!isMove && main !== null && pmScope === "week") await addSecondBranch(person, branch);
        else await saveTechBranch(person, branch, { onlyThisWeek: pmScope === "week" });
        close();
      };
      return createPortal(
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4" onClick={close}>
          <div className="w-full max-w-md space-y-3 rounded-xl border border-white/10 bg-slate-900 p-4 shadow-2xl" onClick={(ev) => ev.stopPropagation()}>
            <div className="flex items-center justify-between">
              <h3 className="text-sm font-semibold text-white">{isMove ? `Move ${nameOf(person!)}` : "Add technician"}</h3>
              <button type="button" onClick={close} className="text-slate-400 hover:text-white"><X className="h-4 w-4" /></button>
            </div>

            {!isMove && (
              <div className="space-y-1.5">
                <input autoFocus value={pmSearch} onChange={(ev) => setPmSearch(ev.target.value)} placeholder="Search name" className="glass-input w-full rounded-md px-2 py-1.5 text-sm" />
                <div className="max-h-56 overflow-y-auto rounded-md border border-white/10">
                  {choices.length === 0 ? (
                    <p className="px-3 py-3 text-center text-xs text-muted-foreground">No one found.</p>
                  ) : (
                    choices.map(({ p: x, main: m }) => (
                      <button
                        key={x.id}
                        type="button"
                        onClick={() => setPmPersonId(x.id)}
                        className={`flex w-full items-center justify-between gap-2 border-b border-white/5 px-3 py-1.5 text-left text-xs hover:bg-white/5 ${pmPersonId === x.id ? "bg-sky-500/15" : ""}`}
                      >
                        <span className="flex items-center gap-1.5">
                          <span className="font-medium text-white">{nameOf(x)}</span>
                          {deactivatedNote(x)}
                        </span>
                        <span className="text-[10px] text-muted-foreground">{m !== null ? `On the list · ${labelOf(m)}` : roleOf(x)}</span>
                      </button>
                    ))
                  )}
                </div>
              </div>
            )}

            <label className="block text-xs text-slate-300">
              {isMove ? "Move to" : "Branch"}
              <select value={branch} onChange={(ev) => setPmBranch(ev.target.value)} className="glass-input mt-1 w-full rounded-md py-1.5 pl-2 pr-8 text-sm">
                {isMove ? (
                  <option value="">{isTechRole(person!) ? `Assigned Branch (${person!.assigned_branch || "none"})` : "Take off the list"}</option>
                ) : (
                  <option value="">Pick a branch…</option>
                )}
                {allBranchKeys.map((k) => <option key={k} value={k}>{labelOf(k)}</option>)}
              </select>
            </label>

            <div className="space-y-1.5 text-xs">
              <label className="flex items-start gap-2">
                <input type="radio" checked={pmScope === "on"} onChange={() => setPmScope("on")} className="mt-0.5" />
                <span><span className="font-semibold text-white">From this week on</span></span>
              </label>
              <label className="flex items-start gap-2">
                <input type="radio" checked={pmScope === "week"} onChange={() => setPmScope("week")} className="mt-0.5" />
                <span>
                  <span className="font-semibold text-white">Only this week</span>
                  {!isMove && main !== null && <span className="text-muted-foreground"> — also stays in {labelOf(main)}, with separate numbers</span>}
                </span>
              </label>
            </div>
            {sameAsNow && <p className="text-[11px] text-amber-300">They're already there this week.</p>}

            <div className="flex justify-end gap-2 pt-1">
              <button type="button" onClick={close} className="btn text-sm px-3 py-1.5">Cancel</button>
              <button type="button" disabled={!canSave} onClick={() => void save()} className="inline-flex items-center gap-1.5 rounded-md bg-sky-600 px-3 py-1.5 text-sm font-semibold text-white hover:bg-sky-500 disabled:opacity-40">
                {savingAssign !== null && <Loader2 className="h-3.5 w-3.5 animate-spin" />} Save
              </button>
            </div>
          </div>
        </div>,
        document.body
      );
    })()}

    <div className="panel p-0 overflow-hidden mt-4">
      <div className="px-5 py-4 border-b border-white/10 flex items-center justify-between gap-3 flex-wrap">
        <div>
          <h2 className="font-semibold text-sm">Trend</h2>
          <p className="text-[11px] text-muted-foreground mt-0.5">One branch's Completion % and LTP % across every saved cut-off.</p>
        </div>
        <div className="flex items-center gap-2 shrink-0 flex-wrap">
          {trendLoading && <Loader2 className="h-4 w-4 animate-spin text-slate-400" />}
          <select value={trendBranch} onChange={(e) => setTrendBranch(e.target.value)} className="glass-input !w-auto text-sm py-1.5 pl-2 pr-8 rounded-md">
            {trendBranchOptions.length === 0 && <option value="">No branches yet</option>}
            {trendBranchOptions.map((k) => (
              <option key={k} value={k}>{labelOf(k)}</option>
            ))}
          </select>
        </div>
      </div>
      <div className="p-4">
        {trendChartData.length === 0 ? (
          <p className="text-xs text-muted-foreground py-8 text-center">
            No saved cut-offs for this branch yet — enter its technicians' numbers above for a period to see it plotted here.
          </p>
        ) : (
          <ResponsiveContainer width="100%" height={260} debounce={200}>
            <LineChart data={trendChartData} margin={{ top: 5, right: 10, bottom: 5, left: -10 }}>
              <CartesianGrid strokeDasharray="3 3" stroke="rgba(255,255,255,0.08)" />
              <XAxis dataKey="periodLabel" tick={{ fontSize: 10, fill: "#94a3b8" }} />
              <YAxis tick={{ fontSize: 10, fill: "#94a3b8" }} domain={[0, 100]} unit="%" />
              <Tooltip formatter={(v) => pctText(Number(v))} contentStyle={{ background: "#ffffff", border: "1px solid #cbd5e1", borderRadius: 6, color: "#0f172a", fontSize: 12, fontWeight: 600 }} />
              <Legend wrapperStyle={{ fontSize: 9, color: "#94a3b8" }} />
              <Line type="monotone" dataKey="Completion %" stroke="#34d399" strokeWidth={1.5} dot={{ r: 2 }} />
              <Line type="monotone" dataKey="LTP %" stroke="#fb7185" strokeWidth={1.5} dot={{ r: 2 }} />
            </LineChart>
          </ResponsiveContainer>
        )}
      </div>
    </div>

    {breakdownKey !== null && (() => {
      const key = breakdownKey;
      const close = () => setBreakdownKey(null);
      const weeks = combined
        ? weekData.map((w) => ({ start: w.start, end: w.end, rows: w.rows, bp: w.bp.get(key) }))
        : [{ start: periodStart, end: periodEnd, rows: rowsByProfileId, bp: branchPeriods.get(key) }];
      // Same technicians and numbers as the branch's row (resultsFor).
      const parts = weeks.map((w) => ({
        ...w,
        b: branchBreakdown(
          entriesAt(w.start, w.rows)
            .filter((e) => e.key === key)
            .map((e) => ({ name: `${nameOf(e.t)}${e.days ? ` (${e.days})` : ""}`, ...valuesIn(w.rows, e.t, e.slot) })),
          w.bp?.ticketsOverride ?? null,
          w.bp?.paidAt ?? null
        ),
      }));
      const managed = managedKeys.has(key);
      const step = "mb-1.5 text-[10px] font-semibold uppercase tracking-wider text-muted-foreground";
      return createPortal(
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4" onClick={close}>
          <div
            role="dialog"
            aria-label={`How ${labelOf(key)} got its Condition`}
            className="flex max-h-[90vh] w-full max-w-2xl flex-col rounded-xl border border-white/10 bg-slate-900 shadow-2xl"
            onClick={(ev) => ev.stopPropagation()}
          >
            <div className="flex items-start justify-between gap-3 border-b border-white/10 px-4 py-3">
              <div>
                <h3 className="text-sm font-semibold text-white">
                  How {labelOf(key)} got {parts.length === 1 ? `Condition ${parts[0].b.result.tier}` : "its Conditions"}
                </h3>
                <p className="mt-0.5 text-[11px] text-muted-foreground">
                  {parts.length === 1 ? `Week of ${usDate(parts[0].start)} – ${usDate(parts[0].end)}` : `${parts.length} weeks combined. Each week gets its own Condition, then the amounts are added up.`}
                  {managed ? "" : " · No branch manager, so this isn't paid to anyone."}
                </p>
              </div>
              <button type="button" onClick={close} aria-label="Close" className="text-slate-400 hover:text-white"><X className="h-4 w-4" /></button>
            </div>
            <div className="space-y-6 overflow-y-auto p-4">
              {parts.map((p) => {
                const b = p.b;
                // Counted first (same order as the working below), then the ones left out.
                const rank = { average: 0, noTickets: 1, condition4: 2, trainee: 3, blank: 4 } as const;
                const listed = b.techs.filter((x) => x.counted !== "blank").sort((x, y) => rank[x.counted] - rank[y.counted]);
                const blanks = b.techs.filter((x) => x.counted === "blank");
                return (
                  <section key={p.start} className="space-y-4">
                    {parts.length > 1 && <h4 className="border-b border-white/10 pb-1 text-xs font-semibold text-slate-200">Week of {usDate(p.start)} – {usDate(p.end)}</h4>}
                    <div>
                      <div className={step}>1 · Technicians</div>
                      {listed.length === 0 ? (
                        <p className="text-xs text-muted-foreground">No technician has numbers this week.</p>
                      ) : (
                        <div className="overflow-x-auto">
                          <table className="w-full text-xs">
                            <thead>
                              <tr className="text-[10px] uppercase tracking-wide text-muted-foreground">
                                <th className="py-1 pr-2 text-left font-medium">Technician</th>
                                <th className="py-1 text-right font-medium">Completion</th>
                                <th className="py-1 text-right font-medium">LTP</th>
                                <th className="py-1 text-right font-medium">Tickets</th>
                                <th className="py-1 pl-4 text-left font-medium">In the branch?</th>
                              </tr>
                            </thead>
                            <tbody>
                              {listed.map((x, i) => (
                                <tr key={i} className={`border-t border-white/5 ${x.counted === "average" ? "" : "text-muted-foreground"}`}>
                                  <td className="py-1.5 pr-2">{x.name}</td>
                                  <td className="py-1.5 text-right tabular-nums">{pctText(x.completionPct)}</td>
                                  <td className="py-1.5 text-right tabular-nums">{pctText(x.ltpPct)}</td>
                                  <td className="py-1.5 text-right tabular-nums">{x.completedTickets}</td>
                                  <td className={`py-1.5 pl-4 ${x.counted === "average" ? "text-emerald-300" : x.counted === "condition4" ? "text-red-300" : x.counted === "trainee" ? "text-amber-300" : ""}`}>{x.why}</td>
                                </tr>
                              ))}
                            </tbody>
                          </table>
                        </div>
                      )}
                      {blanks.length > 0 && <p className="mt-1 text-[11px] text-muted-foreground">No numbers: {blanks.map((x) => x.name).join(", ")}</p>}
                    </div>
                    <div>
                      <div className={step}>2 · Branch numbers</div>
                      <dl className="grid grid-cols-[5.5rem_1fr] gap-x-3 gap-y-1.5 rounded-lg border border-white/10 bg-white/[0.03] px-3 py-2.5 text-xs">
                        <dt className="text-muted-foreground">Completion</dt><dd className="tabular-nums">{b.completion}</dd>
                        <dt className="text-muted-foreground">LTP</dt><dd className="tabular-nums">{b.ltp}</dd>
                        <dt className="text-muted-foreground">Tickets</dt><dd className="tabular-nums">{b.tickets}</dd>
                      </dl>
                      <p className="mt-1 text-[11px] text-muted-foreground">{b.averageNote}</p>
                    </div>
                    <div>
                      <div className={step}>3 · Condition check, worst first</div>
                      {b.checks.length > 0 && (
                        <ul className="mb-2 text-xs">
                          {b.checks.map((c) => (
                            <li key={c.label} className="flex items-center justify-between gap-3 border-b border-white/5 py-1">
                              <span className="text-slate-300">{c.label}</span>
                              <span className="tabular-nums">
                                {c.value}
                                <span className={`ml-2 inline-block w-14 text-right font-semibold ${c.pass ? "text-emerald-300" : "text-red-300"}`}>
                                  {c.kind === "critical" ? (c.pass ? "No" : "Yes") : c.pass ? "Met" : "Missed"}
                                </span>
                              </span>
                            </li>
                          ))}
                        </ul>
                      )}
                      <div className="flex flex-wrap items-center gap-2 text-xs">
                        {tierBadge(b.result.tier, b.result.label)}
                        <span className="font-medium text-slate-200">{b.verdict}</span>
                      </div>
                    </div>
                    <div>
                      <div className={step}>4 · Pay</div>
                      <p className="font-mono text-sm tabular-nums text-emerald-300">{b.pay}</p>
                      {p.bp?.paidAt && (
                        <p className="mt-0.5 text-[11px] text-muted-foreground">
                          Marked Paid {new Date(p.bp.paidAt).toLocaleDateString()}{b.paidEarlier ? ", so it's worked out the way it was then." : "."}
                        </p>
                      )}
                    </div>
                  </section>
                );
              })}
              {parts.length > 1 && (
                <div className="flex items-center justify-between rounded-lg border border-white/10 bg-white/[0.03] px-3 py-2 text-xs">
                  <span className="text-muted-foreground">Weeks added up</span>
                  <span className="font-mono tabular-nums text-emerald-300">
                    {parts.map((p) => money(p.b.result.earned)).join(" + ")} = {money(parts.reduce((sum, p) => sum + p.b.result.earned, 0))}
                  </span>
                </div>
              )}
            </div>
          </div>
        </div>,
        document.body
      );
    })()}

    {rowHistoryTarget && (
      <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4" onClick={() => setRowHistoryTarget(null)}>
        <div className="w-full max-w-md rounded-lg border border-white/10 bg-slate-900 shadow-2xl" onClick={(e) => e.stopPropagation()}>
          <div className="flex items-center justify-between px-4 py-3 border-b border-white/10">
            <h3 className="text-sm font-semibold">History — {rowHistoryTarget.personName}</h3>
            <button type="button" onClick={() => setRowHistoryTarget(null)} className="text-slate-400 hover:text-white">
              <X className="h-4 w-4" />
            </button>
          </div>
          <div className="max-h-96 overflow-y-auto p-4 space-y-2">
            {rowHistoryLoading ? (
              <p className="text-xs text-muted-foreground text-center py-6">Loading…</p>
            ) : rowHistoryEntries.length === 0 ? (
              <p className="text-xs text-muted-foreground text-center py-6">No changes logged for this period yet.</p>
            ) : (
              rowHistoryEntries.map((entry) => (
                <div key={entry.id} className="text-xs border-b border-white/5 pb-2 last:border-b-0">
                  <div className="text-slate-300">
                    <span className="font-medium">{activityActionLabel(entry.action)}</span>
                    {entry.details?.field && <span className="text-muted-foreground"> ({entry.details.field})</span>}
                    {" — "}
                    <span className="text-red-300">{String(entry.details?.from ?? "—")}</span>
                    {" → "}
                    <span className="text-emerald-300">{String(entry.details?.to ?? "—")}</span>
                  </div>
                  <div className="text-[10px] text-muted-foreground mt-0.5">
                    {entry.actorName || "Unknown"} · {new Date(entry.createdAt).toLocaleString()}
                  </div>
                </div>
              ))
            )}
          </div>
        </div>
      </div>
    )}
    </>
  );
}
