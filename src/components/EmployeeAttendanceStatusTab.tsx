/**
 * Employee Monitoring → Attendance Status. Active employees and deactivated employees with selected-date punches for one
 * day, filterable by department and role, with a status derived from what's
 * already recorded — no manual step:
 *   Completed  — checked in and out (meal, if started, also ended)
 *   Missing    — no check-in / no check-out / meal not ended on a work day
 *   Pending    — a Time Correction or PTO / Sick / Unpaid request for that day awaiting approval
 *   On Leave   — approved PTO / Sick / Unpaid etc. covering the day
 *   Rest Day   — the employee's own scheduled day off (profiles.off_days)
 * A day HR edited directly (Payroll detail stamps timecard_entries.clocked_in_by
 * with the editor) shows "Corrected by: <name>"; an approved Time Correction
 * shows "Corrected via Time Correction".
 * Clicking a name opens that employee's last 14 days of punches.
 */
import { getRestDayHistory } from "@/lib/supabase/restDayHistory";
import { offDaysOn, type RestDayHistory } from "@/lib/restDays";
import { Fragment, useEffect, useMemo, useState } from "react";
import { Check, ChevronLeft, ChevronRight, Download, Loader2, Pencil, RefreshCw, RotateCcw, Undo2, X } from "lucide-react";
import { toast } from "sonner";
import { useAuth } from "@/lib/auth";
import { getCompanyUsers, type ProfileRow } from "@/lib/supabase/users";
import { getProfileIdByFirebaseUid, getCompanyTimecardEntries, getEntryForDate, saveEntry, deleteEntry, appendEntryNote, addDaysISO, getTimecardResets, undoTimecardReset, getTimecardLog, hoursDiff, type CompanyTimecardEntry, type TimecardReset, type TimecardLogEntry } from "@/lib/supabase/timecards";
import { getCompanyTimecardCorrections, type TimecardCorrectionRow } from "@/lib/supabase/timecardCorrections";
import { getCompanyPtoRequests, type PtoRequestRow, type PtoType } from "@/lib/supabase/pto";
import { getAttendanceNotes, upsertAttendanceNote, type AttendanceNoteRow } from "@/lib/supabase/attendanceNotes";
import { getCsrTeamComposition, type CsrTeamComposition } from "@/lib/supabase/csrTeams";
import { visibleAttendanceProfileIds } from "@/lib/notifyRouting";
import { ROLE_LABELS, normalizeRole, getRoleDepartmentBreakdown } from "@/lib/roleLabels";
import { correctionApproverId, autoClockOutInfo, AUTO_CLOCKOUT_REVIEWED_PREFIX, editStampsCorrection } from "@/lib/attendanceStatusCode";
import { getTicketAttendanceForTechnician, type TicketAttendanceRow } from "@/lib/supabase/technicianWhereabouts";
import { getCompanyEmployeeRequests, type EmployeeRequestRow } from "@/lib/supabase/employeeRequests";
import { getAttendanceStartByProfile } from "@/lib/supabase/attendanceStart";
import { isBeforeAttendanceStart } from "@/lib/attendanceStart";
import { downloadStyledReport } from "@/lib/styledReportExport";
import { sameBranch, uniqueBranches } from "@/lib/branchName";
import { TicketColumnFilter } from "@/components/TicketColumnFilter";

type StatusKind = "completed" | "corrected" | "review" | "missing" | "pending" | "leave" | "rest" | "working" | "upcoming" | "notstarted";

interface DayStatus {
  kind: StatusKind;
  detail: string;
  correctedBy?: string;
  /** A manager clocked them in on their behalf (proxy clock-in) — not a correction. */
  clockedInBy?: string;
}

const HISTORY_DAYS = 14;

/**
 * Total working hours for one day (Time In → Time Out):
 *   worked more than 6 hours (not counting the meal) → the meal is paid, so
 *     the whole Time In → Time Out counts (8 AM–4 PM with a 30-min meal = 8h);
 *   6 hours or less → the meal isn't paid and is taken off
 *     (6h span with a 30-min meal = 5h 30m).
 * No meal punched → the whole span counts. null when the day has no Time In or no Time Out.
 */
function dayWorkingTime(e: Pick<CompanyTimecardEntry, "checkIn" | "checkOut" | "mealStart" | "mealEnd"> | undefined): { worked: number; total: number; meal: number; mealPaid: boolean } | null {
  if (!e?.checkIn || !e.checkOut) return null;
  const span = hoursDiff(e.checkIn, e.checkOut);
  if (!(span > 0)) return null;
  let meal = e.mealStart && e.mealEnd ? hoursDiff(e.mealStart, e.mealEnd) : 0;
  if (!(meal > 0 && meal < span)) meal = 0; // bad meal punches aren't a real break
  const worked = span - meal;
  const mealPaid = worked > 6;
  return { worked, total: mealPaid ? span : worked, meal, mealPaid };
}
const dayWorkingHours = (e: Parameters<typeof dayWorkingTime>[0]): number | null => dayWorkingTime(e)?.total ?? null;

/** 8.5 → "8h 30m". */
function fmtWorkHours(h: number): string {
  const mins = Math.round(h * 60);
  return `${Math.floor(mins / 60)}h ${String(mins % 60).padStart(2, "0")}m`;
}

const PTO_LABEL: Record<PtoType, string> = {
  vacation: "PTO",
  sick: "Sick",
  personal: "Personal",
  holiday: "Holiday",
  unpaid: "Unpaid",
  bereavement: "Bereavement",
};

const STATUS_LABEL: Record<StatusKind, string> = {
  completed: "Completed",
  corrected: "Corrected",
  review: "Pending for Review",
  missing: "Missing",
  pending: "Pending",
  leave: "On Leave",
  rest: "Rest Day",
  working: "Clocked In",
  upcoming: "—",
  notstarted: "Not Started",
};

const STATUS_CLASS: Record<StatusKind, string> = {
  completed: "bg-green-500/20 text-green-300 border-green-500/40",
  corrected: "bg-violet-500/20 text-violet-300 border-violet-500/40",
  review: "bg-orange-500/20 text-orange-300 border-orange-500/40",
  missing: "bg-red-500/20 text-red-300 border-red-500/40",
  pending: "bg-amber-500/20 text-amber-300 border-amber-500/40",
  leave: "bg-sky-500/20 text-sky-300 border-sky-500/40",
  rest: "bg-slate-500/20 text-slate-300 border-slate-500/40",
  working: "bg-blue-500/20 text-blue-300 border-blue-500/40",
  upcoming: "bg-slate-500/10 text-slate-500 border-slate-500/20",
  notstarted: "bg-slate-500/15 text-slate-300 border-slate-500/30",
};

const todayISO = () => {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
};

const weekdayOf = (iso: string) => new Date(iso + "T00:00:00").getDay();

const fmtDay = (iso: string) =>
  new Date(iso + "T00:00:00").toLocaleDateString(undefined, { weekday: "short", month: "short", day: "numeric", year: "numeric" });

/** "13:05" / "13:05:00" → "1:05 PM"; passes anything else through. */
function fmtTime(t: string): string {
  const m = /^(\d{1,2}):(\d{2})/.exec(t || "");
  if (!m) return t || "—";
  const h = Number(m[1]);
  return `${h % 12 || 12}:${m[2]} ${h < 12 ? "AM" : "PM"}`;
}

function computeStatus(args: {
  profile: ProfileRow;
  date: string;
  today: string;
  entry: CompanyTimecardEntry | undefined;
  corrections: TimecardCorrectionRow[];
  ptos: PtoRequestRow[];
  nameOf: (id: string) => string;
  /** "Attendance starts on" (src/lib/attendanceStart.ts) — days before it are never Missing. */
  attendanceStart?: string | null;
  /** Rest days with an effective-from date (rest_day_history, 0373). */
  restHistory?: RestDayHistory;
}): DayStatus {
  const { profile, date, today, entry, corrections, ptos, nameOf, attendanceStart, restHistory } = args;
  if (date > today) return { kind: "upcoming", detail: "" };
  // Before their start (new hire whose training/start date is still ahead) — not absent.
  // A punch on that day still shows normally below.
  if (isBeforeAttendanceStart(date, attendanceStart) && !entry?.checkIn && !entry?.checkOut) {
    return { kind: "notstarted", detail: `Starts ${fmtDay(attendanceStart!)}` };
  }

  const pendingCorrection = corrections.find((c) => c.status === "pending");
  if (pendingCorrection) return { kind: "pending", detail: "Time Correction awaiting approval" };
  const pendingPto = ptos.find((r) => r.status === "pending");
  if (pendingPto) return { kind: "pending", detail: `${PTO_LABEL[pendingPto.ptoType]} leave · Pending approval` };

  // Who changed the day: HR editing it directly stamps clocked_in_by with the
  // editor; an approved Time Correction names whoever approved it last.
  const approvedCorrection = corrections.find((c) => c.status === "approved");
  const approverId = approvedCorrection ? correctionApproverId(approvedCorrection) : null;
  // Corrected = someone changed the times directly (corrected_by, migration 0331 —
  // counts even on HR's own timecard) or an approved Time Correction.
  // A manager's proxy clock-in (clocked_in_by) is only "Clocked in by".
  const correctedBy = entry?.correctedBy
    ? nameOf(entry.correctedBy)
    : approvedCorrection
    ? approverId
      ? nameOf(approverId)
      : "Time Correction"
    : undefined;
  const clockedInBy = entry?.clockedInBy && entry.clockedInBy !== profile.id ? nameOf(entry.clockedInBy) : undefined;

  if (entry?.checkIn && entry.checkOut) {
    if (entry.mealStart && !entry.mealEnd) return { kind: "missing", detail: "Meal end missing", correctedBy };
    if (!entry.mealStart && entry.mealEnd) return { kind: "missing", detail: "Meal start missing", correctedBy };
    if (correctedBy) return { kind: "corrected", detail: approvedCorrection && !entry.correctedBy ? "via Time Correction" : "", correctedBy, clockedInBy };
    // The system clocked them out — HR reviews it (Mark reviewed), or edits the times (→ Corrected).
    const auto = autoClockOutInfo(entry.notes);
    if (auto.auto && !auto.reviewedBy) return { kind: "review", detail: `Auto clock-out${auto.time ? ` at ${fmtTime(auto.time)}` : ""} — HR to review`, clockedInBy };
    if (auto.auto) return { kind: "completed", detail: `Auto clock-out reviewed by ${auto.reviewedBy}`, clockedInBy };
    return { kind: "completed", detail: "", clockedInBy };
  }

  const approvedPto = ptos.find((r) => r.status === "approved");
  if (approvedPto) return { kind: "leave", detail: `${PTO_LABEL[approvedPto.ptoType]} leave · Approved ✓` };

  if (entry?.checkIn) {
    if (date === today) return { kind: "working", detail: "No check-out yet", clockedInBy };
    return { kind: "missing", detail: "Check-out missing", correctedBy };
  }
  if (entry?.checkOut) return { kind: "missing", detail: "Check-in missing", correctedBy };

  // The rest days in force on THIS date (not just today's) — Sat/Sun when none are set.
  const scheduled = offDaysOn(restHistory, profile.id, date, profile.off_days);
  const restDays = scheduled.length > 0 ? scheduled : [0, 6];
  if (restDays.includes(weekdayOf(date))) return { kind: "rest", detail: "" };
  return { kind: "missing", detail: date === today ? "Not checked in yet" : "No check-in / check-out" };
}

/** profiles.tier_level (Master List / Staff List), "Unassigned" when blank. */
const tierOf = (p: ProfileRow) => p.tier_level?.trim() || "Unassigned";
const TIER_ORDER = ["Tier 3", "Tier 2", "Tier 1", "BM", "SBM", "ADR", "DR", "TM"];
/** Tier 3, Tier 2, Tier 1, BM, SBM, ADR, DR, TM, then anything else A → Z, Unassigned last. */
const compareTier = (a: string, b: string) => {
  const rank = (t: string) => {
    if (t === "Unassigned") return 1000;
    const i = TIER_ORDER.findIndex((o) => o.toLowerCase() === t.toLowerCase());
    return i === -1 ? 500 : i;
  };
  return rank(a) - rank(b) || a.localeCompare(b, undefined, { numeric: true });
};

export function EmployeeAttendanceStatusTab() {
  const { uid, role, extraRoles, realRole } = useAuth();
  // HR (and Admin/SuperAdmin) can fix punches straight from the name popup.
  const canEditPunches = [role, ...(extraRoles ?? [])].some((r) => ["HR", "HR_MANAGER", "ADMIN", "SUPERADMIN", "SUPERSUPERADMIN"].includes(normalizeRole(r)));
  const [editingDay, setEditingDay] = useState<string | null>(null);
  const [draft, setDraft] = useState({ checkIn: "", mealStart: "", mealEnd: "", checkOut: "" });
  const [savingEdit, setSavingEdit] = useState(false);
  const [editError, setEditError] = useState<string | null>(null);
  // "Reset day": which day is asking "Reset? Yes / No", and which one is being cleared.
  const [resetConfirmDay, setResetConfirmDay] = useState<string | null>(null);
  const [resettingDay, setResettingDay] = useState<string | null>(null);
  /** Reset days that can be put back (timecard footprint, migration 0471), by "profileId|day". */
  const [resets, setResets] = useState<Map<string, TimecardReset>>(new Map());
  const [undoingDay, setUndoingDay] = useState<string | null>(null);
  const loadResets = (from: string, to: string) =>
    getTimecardResets(from, to)
      .then((rows) => setResets(new Map(rows.map((r) => [`${r.profileId}|${r.workDate}`, r]))))
      .catch((e) => console.error("Timecard resets:", e));
  const today = todayISO();
  // End of the range; the single-day view is startDate === date.
  const [date, setDate] = useState(today);
  const [startDate, setStartDate] = useState(today);
  const isRange = startDate < date;
  const [profiles, setProfiles] = useState<ProfileRow[]>([]);
  const [csrComposition, setCsrComposition] = useState<CsrTeamComposition | null>(null);
  const [myProfileId, setMyProfileId] = useState<string | null>(null);
  const [entries, setEntries] = useState<CompanyTimecardEntry[]>([]);
  const [corrections, setCorrections] = useState<TimecardCorrectionRow[]>([]);
  const [ptoRequests, setPtoRequests] = useState<PtoRequestRow[]>([]);
  // Same attendance_notes rows the Absent List reads/writes — a note saved in either place shows in both.
  const [notes, setNotes] = useState<AttendanceNoteRow[]>([]);
  const [noteEditKey, setNoteEditKey] = useState<string | null>(null);
  const [noteDraft, setNoteDraft] = useState("");
  const [savingNote, setSavingNote] = useState(false);
  const [loading, setLoading] = useState(true);
  const [department, setDepartment] = useState("");
  const [roleFilter, setRoleFilter] = useState("");
  const [branchFilter, setBranchFilter] = useState("");
  const [tierFilter, setTierFilter] = useState<Set<string>>(new Set());
  const [statusFilter, setStatusFilter] = useState<StatusKind | "">("");
  const [search, setSearch] = useState("");
  const [openProfileId, setOpenProfileId] = useState<string | null>(null);
  // "Attendance starts on" per employee — Hire Date / HR Hiring training or start date.
  const [attendanceStartById, setAttendanceStartById] = useState<Map<string, string>>(new Map());
  const [restHistory, setRestHistory] = useState<RestDayHistory>(new Map());

  // A range fetches exactly that range (the name popup shows it); a single
  // day also fetches the 13 days before it for the popup's history.
  const rangeStart = isRange ? startDate : addDaysISO(date, -(HISTORY_DAYS - 1));

  const load = async () => {
    setLoading(true);
    try {
      const [profileRows, composition, entryRows, correctionRows, ptoRows, myId, noteRows] = await Promise.all([
        getCompanyUsers(),
        getCsrTeamComposition().catch(() => null),
        getCompanyTimecardEntries(rangeStart, date),
        getCompanyTimecardCorrections(),
        getCompanyPtoRequests(),
        uid ? getProfileIdByFirebaseUid(uid) : Promise.resolve(null),
        getAttendanceNotes(rangeStart, date),
      ]);
      setNotes(noteRows);
      setProfiles(profileRows);
      void loadResets(rangeStart, date);
      getAttendanceStartByProfile(profileRows).then(setAttendanceStartById).catch(() => {});
      getRestDayHistory().then(setRestHistory).catch(() => {});
      setCsrComposition(composition);
      setEntries(entryRows);
      setCorrections(correctionRows);
      setPtoRequests(ptoRows);
      setMyProfileId(myId);
    } catch (err) {
      console.error("EmployeeAttendanceStatusTab: load failed", err);
    } finally {
      setLoading(false);
    }
  };
  useEffect(() => {
    void load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [date, startDate, uid]);

  const profileById = useMemo(() => new Map(profiles.map((p) => [p.id, p])), [profiles]);
  const nameOf = (id: string) => profileById.get(id)?.display_name || profileById.get(id)?.email || "Unknown";

  // Managers see their own team only; HR/Admin/Finance see everyone — same scoping as the other Employee Monitoring tabs.
  const myProfile = myProfileId ? profileById.get(myProfileId) ?? null : null;
  const teamScopedIds = useMemo(
    () => (myProfile ? visibleAttendanceProfileIds(myProfile, profiles, csrComposition) : null),
    [myProfile, profiles, csrComposition]
  );

  const entryByKey = useMemo(() => new Map(entries.map((e) => [`${e.profileId}|${e.workDate}`, e])), [entries]);
  const correctionsFor = (profileId: string, day: string) =>
    corrections.filter((c) => c.profileId === profileId && c.workDate === day && c.status !== "rejected");
  const ptosFor = (profileId: string, day: string) =>
    ptoRequests.filter((r) => r.profileId === profileId && r.startDate <= day && r.endDate >= day && (r.status === "pending" || r.status === "approved"));

  const statusFor = (p: ProfileRow, day: string) =>
    computeStatus({
      profile: p,
      date: day,
      today,
      entry: entryByKey.get(`${p.id}|${day}`),
      corrections: correctionsFor(p.id, day),
      ptos: ptosFor(p.id, day),
      nameOf,
      attendanceStart: attendanceStartById.get(p.id) ?? null,
      restHistory,
    });

  // Single-day mode also loads history for the editor. Only punches inside
  // the selected dates qualify a deactivated employee for the roster.
  const profilesWithStamps = useMemo(
    () => new Set(entries
      .filter((e) => e.workDate >= startDate && e.workDate <= date &&
        Boolean(e.checkIn || e.checkOut || e.mealStart || e.mealEnd))
      .map((e) => e.profileId)),
    [entries, startDate, date]
  );

  const visibleProfiles = useMemo(
    () =>
      profiles
        .filter((p) => (p.is_active || profilesWithStamps.has(p.id)) && (teamScopedIds === null || teamScopedIds.has(p.id)))
        .sort((a, b) => (a.display_name || a.email || "").localeCompare(b.display_name || b.email || "")),
    [profiles, teamScopedIds, profilesWithStamps]
  );

  const departmentOf = (p: ProfileRow) => getRoleDepartmentBreakdown(p.role).department || "Other";
  const departments = useMemo(() => [...new Set(visibleProfiles.map(departmentOf))].sort(), [visibleProfiles]);
  const roles = useMemo(
    () =>
      [...new Set(visibleProfiles.filter((p) => !department || departmentOf(p) === department).map((p) => normalizeRole(p.role)))]
        .sort((a, b) => (ROLE_LABELS[a] ?? a).localeCompare(ROLE_LABELS[b] ?? b)),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [visibleProfiles, department]
  );

  const branches = useMemo(
    () => uniqueBranches(visibleProfiles.filter((p) => !department || departmentOf(p) === department).map((p) => p.assigned_branch)),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [visibleProfiles, department]
  );
  useEffect(() => { if (branchFilter && !branches.some((b) => sameBranch(b, branchFilter))) setBranchFilter(""); }, [branches, branchFilter]);

  const rangeDays: string[] = [];
  if (isRange) for (let d = startDate; d <= date; d = addDaysISO(d, 1)) rangeDays.push(d);

  const tierOptions = visibleProfiles
    .filter((p) => !department || departmentOf(p) === department)
    .filter((p) => !roleFilter || normalizeRole(p.role) === roleFilter)
    .filter((p) => !branchFilter || sameBranch(p.assigned_branch, branchFilter))
    .map(tierOf);
  const rows = visibleProfiles
    .filter((p) => !department || departmentOf(p) === department)
    .filter((p) => !roleFilter || normalizeRole(p.role) === roleFilter)
    .filter((p) => !branchFilter || sameBranch(p.assigned_branch, branchFilter))
    .filter((p) => tierFilter.size === 0 || tierFilter.has(tierOf(p)))
    .filter((p) => {
      const q = search.trim().toLowerCase();
      return !q || (p.display_name || "").toLowerCase().includes(q) || (p.email || "").toLowerCase().includes(q);
    })
    .map((p) => {
      const status = statusFor(p, date);
      // Range: how many days of each status the employee had in it.
      const dayCounts: Partial<Record<StatusKind, number>> = {};
      if (isRange) {
        for (const day of rangeDays) {
          const k = statusFor(p, day).kind;
          dayCounts[k] = (dayCounts[k] ?? 0) + 1;
        }
      }
      return { profile: p, status, dayCounts };
    });

  const hasKind = (r: (typeof rows)[number], k: StatusKind) => (isRange ? (r.dayCounts[k] ?? 0) > 0 : r.status.kind === k);
  // Range: an employee counts toward a chip if any day in the range had that status.
  const counts = (["completed", "corrected", "review", "missing", "pending", "working", "leave", "rest"] as StatusKind[]).reduce<Record<string, number>>((acc, k) => {
    acc[k] = rows.filter((r) => hasKind(r, k)).length;
    return acc;
  }, {});
  const shownRows = statusFilter ? rows.filter((r) => hasKind(r, statusFilter)) : rows;

  // Newest first, from the end date back to the range start (or 14 days for a single day).
  const historyDays: string[] = [];
  for (let d = date; d >= rangeStart; d = addDaysISO(d, -1)) historyDays.push(d);

  // ── Excel: Summary (one row per employee shown) + Daily (every day of the range) ──
  const [exporting, setExporting] = useState(false);
  const exportHours = async () => {
    if (shownRows.length === 0) return;
    setExporting(true);
    try {
      const daysAsc = [...historyDays].reverse();
      const h2 = (n: number) => Math.round(n * 100) / 100;
      const summary: (string | number | null)[][] = [];
      const daily: (string | number | null)[][] = [];
      // Main sheet: the employee's row, then their day-by-day breakdown under it.
      const breakdown: (string | number | null)[][] = [];
      const breakdownKinds: ("group" | "detail")[] = [];
      for (const { profile: p } of shownRows) {
        const name = p.display_name || p.email || "";
        const role = ROLE_LABELS[normalizeRole(p.role)] ?? p.role ?? "";
        let worked = 0, meal = 0, unpaid = 0, total = 0, days = 0;
        for (const d of daysAsc) {
          const e = entryByKey.get(`${p.id}|${d}`);
          const t = dayWorkingTime(e);
          if (t) { days++; worked += t.worked; meal += t.meal; if (!t.mealPaid) unpaid += t.meal; total += t.total; }
          const st = STATUS_LABEL[statusFor(p, d).kind];
          daily.push([
            name, p.assigned_branch || "", d,
            new Date(`${d}T00:00:00`).toLocaleDateString("en-US", { weekday: "short" }),
            e?.checkIn ? fmtTime(e.checkIn) : "", e?.mealStart ? fmtTime(e.mealStart) : "", e?.mealEnd ? fmtTime(e.mealEnd) : "", e?.checkOut ? fmtTime(e.checkOut) : "",
            t ? h2(t.worked) : null, t && t.meal > 0 ? h2(t.meal) : null, t && t.meal > 0 ? (t.mealPaid ? "Paid" : "Unpaid") : "", t ? h2(t.total) : null,
            st === "—" ? "" : st,
          ]);
        }
        summary.push([name, departmentOf(p), role, p.assigned_branch || "", tierOf(p), days, h2(worked), h2(meal), h2(unpaid), h2(total)]);
        const info = [departmentOf(p), role, p.assigned_branch || "", tierOf(p)].filter(Boolean).join(" · ");
        breakdown.push([name, info, "", "", "", `${days} day${days === 1 ? "" : "s"} worked`, h2(worked), h2(meal), unpaid > 0 ? `${h2(unpaid)} h unpaid` : "", h2(total), ""]);
        breakdownKinds.push("group");
        for (const d of historyDays) {
          const e = entryByKey.get(`${p.id}|${d}`);
          const t = dayWorkingTime(e);
          const st = STATUS_LABEL[statusFor(p, d).kind];
          const n = noteByKey.get(`${p.id}|${d}`);
          const note = [n?.hrNote ? `HR: ${n.hrNote}` : "", n?.content ?? ""].filter(Boolean).join(" · ");
          breakdown.push([
            fmtDay(d),
            e?.checkIn ? fmtTime(e.checkIn) : "", e?.mealStart ? fmtTime(e.mealStart) : "", e?.mealEnd ? fmtTime(e.mealEnd) : "", e?.checkOut ? fmtTime(e.checkOut) : "",
            st === "—" ? "" : st,
            t ? h2(t.worked) : null, t && t.meal > 0 ? h2(t.meal) : null, t && t.meal > 0 ? (t.mealPaid ? "Paid" : "Unpaid") : "", t ? h2(t.total) : null,
            note,
          ]);
          breakdownKinds.push("detail");
        }
      }
      const range = `${fmtDay(rangeStart)} to ${fmtDay(date)}`;
      const rule = "Total Hours = Working Hours + paid meal time. The meal is paid when they worked more than 6 hours (not counting the meal); on days of 6 hours or less it is taken off. Days with no Time Out are not counted.";
      const HRS = '0.00;-0.00;"–"';
      const STATUS_STYLES: Record<string, { fill: string; font: string }> = {
        Completed: { fill: "FFDCFCE7", font: "FF166534" },
        Corrected: { fill: "FFEDE9FE", font: "FF5B21B6" },
        "Pending for Review": { fill: "FFFEF3C7", font: "FF92400E" },
        Missing: { fill: "FFFEE2E2", font: "FF991B1B" },
        Pending: { fill: "FFFEF3C7", font: "FF92400E" },
        "On Leave": { fill: "FFDBEAFE", font: "FF1E40AF" },
        "Rest Day": { fill: "FFF1F5F9", font: "FF475569" },
        "Clocked In": { fill: "FFCFFAFE", font: "FF155E75" },
      };
      await downloadStyledReport(`working-hours_${rangeStart}_to_${date}.xlsx`, [
        {
          name: "Attendance",
          title: "Attendance Status — Breakdown",
          subtitle: `${range} · ${summary.length} employee${summary.length === 1 ? "" : "s"}`,
          note: rule,
          columns: [
            { header: "Employee / Date", width: 30, align: "left" },
            { header: "Time In", width: 12 },
            { header: "Meal Start", width: 11 },
            { header: "Meal End", width: 11 },
            { header: "Time Out", width: 12 },
            { header: "Status", width: 18 },
            { header: "Working Hours (hrs)", width: 14, numFmt: HRS },
            { header: "Meal Time (hrs)", width: 13, numFmt: HRS },
            { header: "Meal", width: 14 },
            { header: "Total Hours (hrs)", width: 14, numFmt: HRS, headerFill: "FF15803D" },
            { header: "Notes", width: 40, align: "left", wrap: true },
          ],
          rows: breakdown,
          rowKinds: breakdownKinds,
          groupMerge: [2, 5],
          statusColumn: 5,
          statusStyles: STATUS_STYLES,
        },
        {
          name: "Summary",
          title: "Working Hours — Summary",
          subtitle: `${range} · ${summary.length} employee${summary.length === 1 ? "" : "s"}`,
          note: rule,
          columns: [
            { header: "Employee", width: 28, align: "left" },
            { header: "Department", width: 16, align: "left" },
            { header: "Role", width: 22, align: "left" },
            { header: "Branch", width: 18, align: "left" },
            { header: "Tier", width: 12, align: "left" },
            { header: "Days Worked", width: 11, numFmt: '0;-0;"–"', total: true },
            { header: "Working Hours (hrs)", width: 14, numFmt: HRS, total: true },
            { header: "Meal Time (hrs)", width: 13, numFmt: HRS, total: true },
            { header: "Unpaid Meal (hrs)", width: 13, numFmt: HRS, total: true, headerFill: "FFB45309" },
            { header: "Total Hours (hrs)", width: 14, numFmt: HRS, total: true, headerFill: "FF15803D" },
          ],
          rows: summary,
          totalsRow: true,
        },
        {
          name: "Daily",
          title: "Working Hours — Daily",
          subtitle: range,
          note: rule,
          columns: [
            { header: "Employee", width: 26, align: "left" },
            { header: "Branch", width: 16, align: "left" },
            { header: "Date", width: 12 },
            { header: "Day", width: 7 },
            { header: "Time In", width: 11 },
            { header: "Meal Start", width: 11 },
            { header: "Meal End", width: 11 },
            { header: "Time Out", width: 11 },
            { header: "Working Hours (hrs)", width: 14, numFmt: HRS, total: true },
            { header: "Meal Time (hrs)", width: 13, numFmt: HRS, total: true },
            { header: "Meal", width: 9 },
            { header: "Total Hours (hrs)", width: 14, numFmt: HRS, total: true, headerFill: "FF15803D" },
            { header: "Status", width: 18 },
          ],
          rows: daily,
          statusColumn: 12,
          statusStyles: STATUS_STYLES,
          totalsRow: true,
        },
      ]);
    } catch (err) {
      toast.error(`Couldn't export: ${err instanceof Error ? err.message : "Unknown error"}`);
    } finally {
      setExporting(false);
    }
  };

  const hhmm = (t: string | undefined) => (t ? t.slice(0, 5) : "");
  const startEdit = (day: string, e: CompanyTimecardEntry | undefined) => {
    setEditError(null);
    setEditingDay(day);
    setDraft({ checkIn: hhmm(e?.checkIn), mealStart: hhmm(e?.mealStart), mealEnd: hhmm(e?.mealEnd), checkOut: hhmm(e?.checkOut) });
  };
  const closeProfile = () => {
    setOpenProfileId(null);
    setEditingDay(null);
  };

  /** HR direct edit — stamped with the editor (clocked_in_by) so the day shows "Corrected by: <HR name>". Keeps the day's existing notes. */
  const saveEdit = async (profileId: string, day: string) => {
    if (!myProfileId) return;
    if (draft.checkIn && draft.checkOut && draft.checkOut <= draft.checkIn) {
      setEditError("Time Out must be after Time In.");
      return;
    }
    if ((draft.mealStart && !draft.mealEnd) || (!draft.mealStart && draft.mealEnd)) {
      setEditError("Fill in both Meal Start and Meal End, or leave both blank.");
      return;
    }
    setSavingEdit(true);
    setEditError(null);
    try {
      const existing = await getEntryForDate(profileId, day);
      // SuperAdmin edits stay Completed (not "Corrected by") — see editStampsCorrection.
      await saveEntry(profileId, day, { ...draft, notes: existing?.notes ?? "" }, editStampsCorrection(realRole ?? role, extraRoles) ? { correctedBy: myProfileId } : undefined);
      setEditingDay(null);
      setEntries(await getCompanyTimecardEntries(rangeStart, date));
      void reloadDayLog(profileId);
    } catch (err) {
      setEditError(err instanceof Error ? err.message : "Failed to save.");
    } finally {
      setSavingEdit(false);
    }
  };

  /**
   * HR "Reset day": removes the day's timecard row entirely, so Time In, Meal
   * and Time Out all go back to "—" as if nothing was ever punched (also
   * clears "Clocked in by" / "Corrected by"). Notes in the Notes column live in
   * attendance_notes and are kept.
   */
  /** Undo reset: the day's punches come back exactly as they were (migration 0471). */
  const undoReset = async (r: TimecardReset) => {
    setUndoingDay(r.workDate);
    try {
      await undoTimecardReset(r.id);
      setEntries(await getCompanyTimecardEntries(rangeStart, date));
      await loadResets(rangeStart, date);
      void reloadDayLog(r.profileId);
      toast.success(`${fmtDay(r.workDate)} put back.`);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Couldn't undo the reset.");
    } finally {
      setUndoingDay(null);
    }
  };

  const resetDay = async (profileId: string, day: string) => {
    setResetConfirmDay(null);
    setResettingDay(day);
    try {
      await deleteEntry(profileId, day);
      const fresh = await getCompanyTimecardEntries(rangeStart, date);
      setEntries(fresh);
      // A delete that RLS refuses reports no error — check the row is really gone.
      if (fresh.some((x) => x.profileId === profileId && x.workDate === day)) {
        toast.error("Couldn't reset this day — you may not have permission.");
      } else {
        toast.success(`${fmtDay(day)} reset — no punches. Undo reset puts them back.`);
      }
      void loadResets(rangeStart, date);
      void reloadDayLog(profileId);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Couldn't reset this day.");
    } finally {
      setResettingDay(null);
    }
  };

  // Technicians: their scheduled tickets for the open person's days — the Date
  // cell lists them, and a worked day with none gets a "No tickets" flag (same
  // idea as Ticket Attendance).
  const isTechnician = (p: ProfileRow) =>
    getRoleDepartmentBreakdown(p.role).department === "Technician" || normalizeRole(p.role).startsWith("TECHNICIAN");
  const [ticketsFor, setTicketsFor] = useState<{ profileId: string; loading: boolean; rows: TicketAttendanceRow[] } | null>(null);
  const [openTicketDay, setOpenTicketDay] = useState<string | null>(null);
  /** The open person's timecard footprint (who punched / edited / reset, migration 0471) and which day's History is open. */
  const [dayLog, setDayLog] = useState<{ profileId: string; rows: TimecardLogEntry[] } | null>(null);
  const [openLogDay, setOpenLogDay] = useState<string | null>(null);
  const reloadDayLog = (profileId: string) =>
    getTimecardLog(profileId, rangeStart, date)
      .then((rows) => setDayLog({ profileId, rows }))
      .catch((e) => console.error("Timecard history:", e));
  useEffect(() => {
    setOpenLogDay(null);
    if (!openProfileId) { setDayLog(null); return; }
    void reloadDayLog(openProfileId);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [openProfileId, rangeStart, date]);
  const logFor = (profileId: string, day: string) => (dayLog?.profileId === profileId ? dayLog.rows.filter((r) => r.workDate === day) : []);
  // The open technician's Ticket Time Disputes — a ticket with no Work Start but a
  // dispute still awaiting approval counts as Pending, not Missing.
  const [ticketDisputes, setTicketDisputes] = useState<EmployeeRequestRow[]>([]);
  const pendingDisputeFor = (ticketNo: string) =>
    ticketDisputes.find((d) => d.status === "pending" && (d.ticketNo || "").trim().toUpperCase() === ticketNo.trim().toUpperCase()) ?? null;
  /** Tickets with no on-site Work Start (cancelled tickets don't count), split by whether a dispute is pending. */
  const ticketGaps = (rows: TicketAttendanceRow[]) => {
    const noStart = rows.filter((t) => !t.arrivedAt && t.statusGroup !== "cancelled");
    const pending = noStart.filter((t) => pendingDisputeFor(t.ticketNo));
    return { missing: noStart.length - pending.length, pending: pending.length };
  };
  useEffect(() => {
    setOpenTicketDay(null);
    const prof = openProfileId ? profileById.get(openProfileId) : null;
    if (!prof || !isTechnician(prof) || !prof.display_name) {
      setTicketsFor(null);
      return;
    }
    let cancelled = false;
    setTicketsFor({ profileId: prof.id, loading: true, rows: [] });
    getTicketAttendanceForTechnician(prof.display_name, rangeStart, date)
      .then((rows) => !cancelled && setTicketsFor({ profileId: prof.id, loading: false, rows }))
      .catch(() => !cancelled && setTicketsFor({ profileId: prof.id, loading: false, rows: [] }));
    getCompanyEmployeeRequests()
      .then((reqs) => !cancelled && setTicketDisputes(reqs.filter((r) => r.requestType === "ticket_time_dispute" && r.profileId === prof.id)))
      .catch(() => !cancelled && setTicketDisputes([]));
    return () => { cancelled = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [openProfileId, rangeStart, date, profiles]);
  const ticketsOn = (profileId: string, day: string) =>
    ticketsFor && ticketsFor.profileId === profileId && !ticketsFor.loading ? ticketsFor.rows.filter((t) => t.scheduleDate === day) : null;
  const fmtStamp = (iso: string | null) => (iso ? new Date(iso).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" }) : "—");

  const noteByKey = useMemo(() => new Map(notes.map((n) => [`${n.profileId}|${n.noteDate}`, n])), [notes]);

  const saveNote = async (profileId: string, day: string) => {
    const key = `${profileId}|${day}`;
    const existing = noteByKey.get(key);
    setSavingNote(true);
    try {
      await upsertAttendanceNote({
        profileId,
        noteDate: day,
        content: noteDraft.trim(),
        notifyIndividual: existing?.notifyIndividual ?? false,
        notifyTeamLead: existing?.notifyTeamLead ?? false,
        createdBy: myProfileId,
      });
      setNotes(await getAttendanceNotes(rangeStart, date));
      setNoteEditKey(null);
    } catch (err) {
      alert(`Failed to save note: ${err instanceof Error ? err.message : "Unknown error"}`);
    } finally {
      setSavingNote(false);
    }
  };

  const notesCell = (profileId: string, day: string) => {
    const key = `${profileId}|${day}`;
    const n = noteByKey.get(key);
    if (noteEditKey === key) {
      return (
        <div className="flex items-start gap-1 min-w-[220px]">
          <textarea
            value={noteDraft}
            onChange={(e) => setNoteDraft(e.target.value)}
            rows={2}
            autoFocus
            placeholder="Add a note…"
            className="glass-input text-xs py-1 px-1.5 rounded flex-1 min-w-0 resize-y"
          />
          <button type="button" onClick={() => saveNote(profileId, day)} disabled={savingNote} title="Save note" className="p-1.5 rounded bg-green-600 hover:bg-green-700 text-white disabled:opacity-50">
            {savingNote ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Check className="h-3.5 w-3.5" />}
          </button>
          <button type="button" onClick={() => setNoteEditKey(null)} disabled={savingNote} title="Cancel" className="p-1.5 rounded bg-white/10 hover:bg-white/20 text-slate-200">
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      );
    }
    return (
      <div className="flex items-start gap-1.5 min-w-[160px] max-w-[320px]">
        <div className="flex-1 min-w-0 space-y-0.5">
          {n?.hrNote && (
            <span className="inline-block px-1.5 py-0.5 rounded text-[10px] font-semibold border bg-violet-500/15 text-violet-300 border-violet-500/30">HR: {n.hrNote}</span>
          )}
          {n?.content ? (
            <div className="text-xs text-slate-300 whitespace-pre-wrap break-words">{n.content}</div>
          ) : !n?.hrNote ? (
            <span className="text-xs text-slate-600">—</span>
          ) : null}
          {n?.attachmentPath && (
            <a href={n.attachmentPath} target="_blank" rel="noreferrer noopener" className="block text-[11px] text-blue-300 hover:underline">Attachment</a>
          )}
        </div>
        <button
          type="button"
          onClick={() => { setNoteEditKey(key); setNoteDraft(n?.content ?? ""); }}
          title={n?.content ? "Edit note" : "Add note"}
          className="shrink-0 p-1 rounded hover:bg-white/10 text-slate-500 hover:text-white"
        >
          <Pencil className="h-3 w-3" />
        </button>
      </div>
    );
  };

  const [reviewingKey, setReviewingKey] = useState<string | null>(null);
  /** HR marks a system auto clock-out as reviewed (times kept as-is) — appends a line to the day's notes. */
  const markReviewed = async (profileId: string, day: string) => {
    const key = `${profileId}|${day}`;
    setReviewingKey(key);
    try {
      const me = myProfileId ? nameOf(myProfileId) : "HR";
      await appendEntryNote(profileId, day, `${AUTO_CLOCKOUT_REVIEWED_PREFIX}${me}]`);
      setEntries(await getCompanyTimecardEntries(rangeStart, date));
    } catch (err) {
      alert(`Failed to mark reviewed: ${err instanceof Error ? err.message : "Unknown error"}`);
    } finally {
      setReviewingKey(null);
    }
  };
  const reviewButton = (profileId: string, s: DayStatus, day: string) =>
    canEditPunches && s.kind === "review" ? (
      <button
        type="button"
        onClick={() => markReviewed(profileId, day)}
        disabled={reviewingKey === `${profileId}|${day}`}
        title="Keep the system's Time Out and mark this day reviewed. To change the time instead, use the pencil."
        className="mt-1 px-2 py-0.5 rounded text-[11px] font-semibold bg-orange-600/80 hover:bg-orange-600 text-white disabled:opacity-50"
      >
        {reviewingKey === `${profileId}|${day}` ? "Saving…" : "Mark reviewed"}
      </button>
    ) : null;

  const statusBadge = (s: DayStatus) => (
    <div className="flex flex-col items-start gap-0.5">
      <span className={`inline-block px-2 py-0.5 rounded text-[11px] font-semibold border ${STATUS_CLASS[s.kind]}`}>{STATUS_LABEL[s.kind]}</span>
      {s.detail && <span className="text-[11px] text-slate-400">{s.detail}</span>}
      {s.correctedBy && <span className="text-[11px] text-violet-300">Corrected by: {s.correctedBy}</span>}
      {s.clockedInBy && <span className="text-[11px] text-sky-300">Clocked in by: {s.clockedInBy}</span>}
    </div>
  );

  return (
    <div className="panel p-4 space-y-4">
      <div className="flex flex-wrap items-end gap-3">
        <div className="flex flex-col gap-1">
          <label className="text-[10px] font-semibold text-muted-foreground uppercase tracking-wide">Date Range</label>
          <div className="flex flex-wrap items-center gap-1.5">
            <button type="button" onClick={() => { setStartDate((d) => addDaysISO(d, -1)); setDate((d) => addDaysISO(d, -1)); }} className="btn px-2 py-1.5" aria-label="Previous day" title="Shift back a day">
              <ChevronLeft className="h-4 w-4" />
            </button>
            <input
              type="date"
              value={startDate}
              max={today}
              onChange={(e) => {
                const v = e.target.value;
                if (!v) return;
                setStartDate(v);
                if (v > date) setDate(v);
              }}
              style={{ width: "9.5rem", flex: "0 0 9.5rem" }}
              className="glass-input text-sm py-1 px-2 rounded-md [color-scheme:dark]"
              aria-label="From"
            />
            <span className="text-xs text-slate-400">to</span>
            <input
              type="date"
              value={date}
              min={startDate}
              max={today}
              onChange={(e) => {
                const v = e.target.value;
                if (!v) return;
                setDate(v);
                if (v < startDate) setStartDate(v);
              }}
              style={{ width: "9.5rem", flex: "0 0 9.5rem" }}
              className="glass-input text-sm py-1 px-2 rounded-md [color-scheme:dark]"
              aria-label="To"
            />
            <button type="button" onClick={() => { setStartDate((d) => addDaysISO(d, 1)); setDate((d) => addDaysISO(d, 1)); }} disabled={date >= today} className="btn px-2 py-1.5 disabled:opacity-40" aria-label="Next day" title="Shift forward a day">
              <ChevronRight className="h-4 w-4" />
            </button>
            <button type="button" onClick={() => { setStartDate(today); setDate(today); }} className={`btn text-xs px-2 py-1.5 ${!isRange && date === today ? "bg-primary/20 text-primary" : ""}`}>Today</button>
            <button type="button" onClick={() => { setStartDate(addDaysISO(today, -6)); setDate(today); }} className="btn text-xs px-2 py-1.5">Last 7 days</button>
            <button type="button" onClick={() => { setStartDate(today.slice(0, 8) + "01"); setDate(today); }} className="btn text-xs px-2 py-1.5">This month</button>
          </div>
        </div>
        <div className="flex flex-col gap-1">
          <label className="text-[10px] font-semibold text-muted-foreground uppercase tracking-wide">Department</label>
          <select value={department} onChange={(e) => { setDepartment(e.target.value); setRoleFilter(""); }} className="glass-input text-sm py-1.5 px-2.5 rounded-md min-w-[150px]">
            <option value="">All departments</option>
            {departments.map((d) => <option key={d} value={d}>{d}</option>)}
          </select>
        </div>
        <div className="flex flex-col gap-1">
          <label className="text-[10px] font-semibold text-muted-foreground uppercase tracking-wide">Role</label>
          <select value={roleFilter} onChange={(e) => setRoleFilter(e.target.value)} className="glass-input text-sm py-1.5 px-2.5 rounded-md min-w-[170px]">
            <option value="">All roles</option>
            {roles.map((r) => <option key={r} value={r}>{ROLE_LABELS[r] ?? r}</option>)}
          </select>
        </div>
        <div className="flex flex-col gap-1">
          <label className="text-[10px] font-semibold text-muted-foreground uppercase tracking-wide">Branch</label>
          <select value={branchFilter} onChange={(e) => setBranchFilter(e.target.value)} className="glass-input text-sm py-1.5 px-2.5 rounded-md min-w-[150px]">
            <option value="">All branches</option>
            {branches.map((b) => <option key={b} value={b}>{b}</option>)}
          </select>
        </div>
        <div className="flex flex-col gap-1">
          <label className="text-[10px] font-semibold text-muted-foreground uppercase tracking-wide">Search</label>
          <input value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Employee name…" className="glass-input text-sm py-1.5 px-2.5 rounded-md w-52" />
        </div>
        <button type="button" onClick={() => void load()} disabled={loading} className="btn text-sm px-3 py-1.5 inline-flex items-center gap-1.5 disabled:opacity-50">
          <RefreshCw className={`h-3.5 w-3.5 ${loading ? "animate-spin" : ""}`} /> Refresh
        </button>
        <button
          type="button"
          onClick={() => void exportHours()}
          disabled={loading || exporting || shownRows.length === 0}
          title="Download the employees shown (same filters and dates) — a Summary sheet and a Daily sheet with Working Hours, Meal Time and Total Hours"
          className="btn text-sm px-3 py-1.5 inline-flex items-center gap-1.5 disabled:opacity-50"
        >
          {exporting ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Download className="h-3.5 w-3.5" />} Export Excel
        </button>
      </div>

      <div className="flex flex-wrap gap-1.5">
        {([["", "All", rows.length], ...(["completed", "corrected", "review", "missing", "pending", "working", "leave", "rest"] as StatusKind[]).map((k) => [k, isRange ? `Had ${STATUS_LABEL[k]}` : STATUS_LABEL[k], counts[k] ?? 0])] as [StatusKind | "", string, number][]).map(([key, label, n]) => (
          <button
            key={key || "all"}
            type="button"
            onClick={() => setStatusFilter(key)}
            className={`px-2.5 py-1 rounded-md text-xs font-semibold border transition ${statusFilter === key ? "bg-primary/20 text-primary border-primary/40" : "border-white/10 text-slate-300 hover:bg-white/5"}`}
          >
            {label} <span className="ml-1 tabular-nums opacity-70">{n}</span>
          </button>
        ))}
      </div>

      <div className="overflow-x-auto">
        <table className="w-full text-sm">
          <thead>
            <tr className="border-b border-white/10 text-left text-xs uppercase text-slate-400">
              <th className="px-3 py-2">Employee</th>
              <th className="px-3 py-2">Department</th>
              <th className="px-3 py-2">Role</th>
              <th className="px-3 py-2">Branch</th>
              <th className="px-3 py-2 whitespace-nowrap">
                <span className="inline-flex items-center gap-1">
                  Tier
                  <TicketColumnFilter options={tierOptions} selected={tierFilter} onChange={setTierFilter} label="Filter by Tier" sortOptions={compareTier} />
                </span>
              </th>
              <th className="px-3 py-2">{isRange ? `Days — ${fmtDay(startDate)} to ${fmtDay(date)}` : `Status — ${fmtDay(date)}`}</th>
              <th className="px-3 py-2 text-right whitespace-nowrap" title={`${fmtDay(rangeStart)} to ${fmtDay(date)} — Time In → Time Out, not counting meals`}>
                Working Hours{isRange ? "" : ` (${HISTORY_DAYS}d)`}
              </th>
              <th className="px-3 py-2 text-right whitespace-nowrap" title={`${fmtDay(rangeStart)} to ${fmtDay(date)} — all meal time; paid on days worked over 6 hours`}>
                Meal Time
              </th>
              <th className="px-3 py-2 text-right whitespace-nowrap" title={`${fmtDay(rangeStart)} to ${fmtDay(date)} — Working Hours + paid meal time`}>
                Total Hours
              </th>
            </tr>
          </thead>
          <tbody>
            {loading ? (
              <tr><td colSpan={9} className="px-3 py-8 text-center text-slate-400"><Loader2 className="h-4 w-4 animate-spin inline" /></td></tr>
            ) : shownRows.length === 0 ? (
              <tr><td colSpan={9} className="px-3 py-8 text-center text-slate-400">No employees match these filters.</td></tr>
            ) : shownRows.map(({ profile: p, status, dayCounts }) => {
              const expanded = openProfileId === p.id;
              return (
              <Fragment key={p.id}>
              <tr className={`border-b border-white/5 hover:bg-white/5 align-top ${expanded ? "bg-white/5" : ""}`}>
                <td className="px-3 py-2.5">
                  <button
                    type="button"
                    onClick={() => (expanded ? closeProfile() : (setEditingDay(null), setOpenProfileId(p.id)))}
                    aria-expanded={expanded}
                    className="text-blue-400 hover:text-blue-300 hover:underline font-medium text-left inline-flex items-center gap-1"
                  >
                    <ChevronRight className={`h-3.5 w-3.5 shrink-0 transition-transform ${expanded ? "rotate-90" : ""}`} />
                    {p.is_active
                      ? (p.display_name || p.email)
                      : `${(p.display_name || p.email || "").replace(/\s*\(\s*deactivated\s*\)/gi, "").trim()} (Deactivated)`}
                  </button>
                </td>
                <td className="px-3 py-2.5 text-slate-300">{departmentOf(p)}</td>
                <td className="px-3 py-2.5 text-slate-300">{ROLE_LABELS[normalizeRole(p.role)] ?? p.role}</td>
                <td className="px-3 py-2.5 text-slate-300">{p.assigned_branch || "—"}</td>
                <td className={`px-3 py-2.5 whitespace-nowrap ${p.tier_level?.trim() ? "text-slate-300" : "text-slate-500"}`}>{tierOf(p)}</td>
                <td className="px-3 py-2.5">
                  {isRange ? (
                    <div className="flex flex-wrap gap-1">
                      {(["completed", "corrected", "review", "missing", "pending", "working", "leave", "rest"] as StatusKind[]).filter((k) => dayCounts[k]).map((k) => (
                        <span key={k} className={`inline-block px-2 py-0.5 rounded text-[11px] font-semibold border ${STATUS_CLASS[k]}`}>
                          {STATUS_LABEL[k]} <span className="tabular-nums">{dayCounts[k]}</span>
                        </span>
                      ))}
                    </div>
                  ) : (
                    <>
                      {statusBadge(status)}
                      {reviewButton(p.id, status, date)}
                    </>
                  )}
                </td>
                {(() => {
                  let worked = 0, meal = 0, unpaidMeal = 0, total = 0, counted = 0;
                  for (const d of historyDays) {
                    const t = dayWorkingTime(entryByKey.get(`${p.id}|${d}`));
                    if (!t) continue;
                    counted++;
                    worked += t.worked;
                    meal += t.meal;
                    if (!t.mealPaid) unpaidMeal += t.meal;
                    total += t.total;
                  }
                  const days = `${counted} day${counted === 1 ? "" : "s"} with Time In and Time Out`;
                  const dash = <span className="text-slate-500 font-normal">—</span>;
                  return (
                    <>
                      <td className="px-3 py-2.5 text-right tabular-nums text-slate-200 whitespace-nowrap" title={`${days} · ${worked.toFixed(2)} h`}>{counted ? fmtWorkHours(worked) : dash}</td>
                      <td className="px-3 py-2.5 text-right tabular-nums text-slate-300 whitespace-nowrap" title={`${meal.toFixed(2)} h of meals${unpaidMeal > 0 ? ` · ${fmtWorkHours(unpaidMeal)} unpaid (days of 6 hours or less)` : ""}`}>
                        {counted ? (
                          <>
                            {fmtWorkHours(meal)}
                            {unpaidMeal > 0 && <span className="ml-1 text-[10px] text-amber-300">({fmtWorkHours(unpaidMeal)} unpaid)</span>}
                          </>
                        ) : dash}
                      </td>
                      <td className="px-3 py-2.5 text-right tabular-nums font-semibold text-emerald-300 whitespace-nowrap" title={`${days} · ${total.toFixed(2)} h`}>{counted ? fmtWorkHours(total) : dash}</td>
                    </>
                  );
                })()}
              </tr>
              {expanded && (
                <tr className="border-b border-white/10 bg-slate-950/40">
                  <td colSpan={9} className="px-3 pb-3 pt-1">
                    <div className="text-[11px] text-slate-400 mb-1 pl-5">
                      {isRange ? `${fmtDay(startDate)} to ${fmtDay(date)}` : `Last ${HISTORY_DAYS} days to ${fmtDay(date)}`}
                    </div>
                    <div className="ml-5 overflow-x-auto rounded border border-white/10">
                    <table className="w-full text-sm">
                      <thead className="bg-white/5">
                        <tr className="border-b border-white/10 text-left text-xs uppercase text-slate-400">
                          <th className="px-3 py-2">Date</th>
                          <th className="px-3 py-2">Time In</th>
                          <th className="px-3 py-2">Meal Start</th>
                          <th className="px-3 py-2">Meal End</th>
                          <th className="px-3 py-2">Time Out</th>
                          <th className="px-3 py-2">Status</th>
                          <th className="px-3 py-2 text-right" title="Time In → Time Out, not counting the meal">Working Hours</th>
                          <th className="px-3 py-2" title="Meal End − Meal Start. Paid = counted in Total Hours (worked over 6 hours); Unpaid = taken off (6 hours or less)">Meal Time</th>
                          <th className="px-3 py-2 text-right" title="Time In → Time Out; the meal is paid (not taken off) when they worked over 6 hours">Total Hours</th>
                          <th className="px-3 py-2">Notes</th>
                          {canEditPunches && <th className="px-3 py-2"></th>}
                        </tr>
                      </thead>
                      <tbody>
                        {historyDays.map((day) => {
                          const e = entryByKey.get(`${p.id}|${day}`);
                          if (editingDay === day) {
                            const timeInput = (field: keyof typeof draft) => (
                              <input
                                type="time"
                                value={draft[field]}
                                onChange={(ev) => setDraft((d) => ({ ...d, [field]: ev.target.value }))}
                                className="glass-input text-xs py-1 px-1.5 rounded [color-scheme:dark] w-[110px]"
                              />
                            );
                            return (
                              <tr key={day} className="border-b border-white/5 align-top bg-violet-500/5">
                                <td className="px-3 py-2 text-slate-200 whitespace-nowrap">{fmtDay(day)}</td>
                                <td className="px-2 py-1.5">{timeInput("checkIn")}</td>
                                <td className="px-2 py-1.5">{timeInput("mealStart")}</td>
                                <td className="px-2 py-1.5">{timeInput("mealEnd")}</td>
                                <td className="px-2 py-1.5">{timeInput("checkOut")}</td>
                                <td className="px-3 py-2 text-[11px] text-rose-300">{editError}</td>
                                <td className="px-3 py-2"></td>
                                <td className="px-3 py-2"></td>
                                <td className="px-3 py-2"></td>
                                <td className="px-3 py-2">{notesCell(p.id, day)}</td>
                                <td className="px-2 py-1.5 whitespace-nowrap">
                                  <button type="button" onClick={() => saveEdit(p.id, day)} disabled={savingEdit} title="Save" className="p-1.5 rounded bg-green-600 hover:bg-green-700 text-white disabled:opacity-50 mr-1">
                                    {savingEdit ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Check className="h-3.5 w-3.5" />}
                                  </button>
                                  <button type="button" onClick={() => setEditingDay(null)} disabled={savingEdit} title="Cancel" className="p-1.5 rounded bg-white/10 hover:bg-white/20 text-slate-200">
                                    <X className="h-3.5 w-3.5" />
                                  </button>
                                </td>
                              </tr>
                            );
                          }
                          const tech = isTechnician(p);
                          const dayTickets = tech ? ticketsOn(p.id, day) : null;
                          const dayStatus = statusFor(p, day);
                          const worked = ["completed", "corrected", "review", "working"].includes(dayStatus.kind);
                          const ticketOpen = openTicketDay === day;
                          return (
                            <Fragment key={day}>
                            <tr className={`border-b border-white/5 align-top ${day === date ? "bg-primary/5" : ""} ${ticketOpen ? "bg-white/5" : ""}`}>
                              <td className="px-3 py-2 text-slate-200 whitespace-nowrap">
                                {tech ? (
                                  <button
                                    type="button"
                                    onClick={() => setOpenTicketDay(ticketOpen ? null : day)}
                                    title="Show this day's tickets"
                                    className="inline-flex items-center gap-1 text-blue-300 hover:text-blue-200 hover:underline"
                                  >
                                    <ChevronRight className={`h-3 w-3 transition-transform ${ticketOpen ? "rotate-90" : ""}`} />
                                    {fmtDay(day)}
                                    {dayTickets && dayTickets.length > 0 && <span className="ml-1 text-[10px] text-slate-400">({dayTickets.length})</span>}
                                  </button>
                                ) : (
                                  fmtDay(day)
                                )}
                              </td>
                              <td className="px-3 py-2 tabular-nums text-slate-200">{e?.checkIn ? fmtTime(e.checkIn) : "—"}</td>
                              <td className="px-3 py-2 tabular-nums text-slate-300">{e?.mealStart ? fmtTime(e.mealStart) : "—"}</td>
                              <td className="px-3 py-2 tabular-nums text-slate-300">{e?.mealEnd ? fmtTime(e.mealEnd) : "—"}</td>
                              <td className="px-3 py-2 tabular-nums text-slate-200">{e?.checkOut ? fmtTime(e.checkOut) : "—"}</td>
                              <td className="px-3 py-2">
                                {statusBadge(dayStatus)}
                                {worked && dayTickets && dayTickets.length === 0 && (
                                  <span className="mt-1 inline-block px-1.5 py-0.5 rounded text-[10px] font-semibold border bg-rose-500/15 text-rose-300 border-rose-500/30" title="Clocked in this day but had no scheduled tickets">
                                    No tickets
                                  </span>
                                )}
                                {worked && dayTickets && dayTickets.length > 0 && (() => {
                                  const gaps = ticketGaps(dayTickets);
                                  return (
                                    <div className="mt-1 flex flex-wrap gap-1">
                                      {gaps.missing > 0 && (
                                        <span className="px-1.5 py-0.5 rounded text-[10px] font-semibold border bg-rose-500/15 text-rose-300 border-rose-500/30" title="Tickets with no on-site Work Start and no dispute filed">
                                          Missing {gaps.missing} ticket{gaps.missing === 1 ? "" : "s"}
                                        </span>
                                      )}
                                      {gaps.pending > 0 && (
                                        <span className="px-1.5 py-0.5 rounded text-[10px] font-semibold border bg-amber-500/15 text-amber-300 border-amber-500/30" title="Tickets with no Work Start that have a Ticket Time Dispute awaiting approval">
                                          Pending {gaps.pending} ticket{gaps.pending === 1 ? "" : "s"}
                                        </span>
                                      )}
                                    </div>
                                  );
                                })()}
                                {(() => {
                                  // Flag: this day's punches were reset (and not undone) — migration 0471.
                                  const r = resets.get(`${p.id}|${day}`);
                                  if (!r) return null;
                                  const when = new Date(r.resetAt).toLocaleString([], { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
                                  return (
                                    <div className="mt-1">
                                      <span className="inline-block px-1.5 py-0.5 rounded text-[10px] font-semibold border bg-rose-500/15 text-rose-300 border-rose-500/30" title={`Time In ${r.checkIn ? fmtTime(r.checkIn) : "—"} · Time Out ${r.checkOut ? fmtTime(r.checkOut) : "—"} were cleared`}>
                                        Time Reverted
                                      </span>
                                      <div className="text-[10px] text-slate-500">by {r.resetByName || "someone"} · {when}</div>
                                    </div>
                                  );
                                })()}
                                {(() => {
                                  // Who changed this day besides the employee (HR / Admin / manager / System), and the full History.
                                  const log = logFor(p.id, day);
                                  if (!log.length) return null;
                                  const byOthers = log.filter((l) => l.actorProfileId !== p.id && l.action !== "reset");
                                  const last = byOthers[0];
                                  const stamp = (iso: string) => new Date(iso).toLocaleString([], { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
                                  const open = openLogDay === day;
                                  const what = (l: TimecardLogEntry) =>
                                    l.action === "reset" ? "Reset the day (cleared all punches)"
                                    : l.action === "restored" ? "Undid the reset (punches put back)"
                                    : l.changes.length ? l.changes.map(([label, a, b]) => `${label} ${a ? fmtTime(a) : "—"} → ${b ? fmtTime(b) : "—"}`).join(" · ")
                                    : "Other details changed";
                                  return (
                                    <div className="mt-1">
                                      {last && (
                                        <div className="text-[10px] text-amber-300">
                                          {last.action === "restored" ? "Reset undone" : "Edited"} by <span className="font-semibold">{last.actorName || "someone"}</span> · {stamp(last.createdAt)}
                                        </div>
                                      )}
                                      <button type="button" onClick={() => setOpenLogDay(open ? null : day)} className="text-[10px] font-semibold text-sky-300 hover:underline">
                                        {open ? "Hide history" : `History (${log.length})`}
                                      </button>
                                      {open && (
                                        <ul className="mt-1 max-w-[26rem] space-y-0.5 rounded border border-white/10 bg-slate-950/70 p-1.5 text-[10px]">
                                          {log.map((l) => (
                                            <li key={l.id} className="leading-snug">
                                              <span className="text-slate-500">{stamp(l.createdAt)}</span>{" "}
                                              <span className={`font-semibold ${l.actorProfileId === p.id ? "text-slate-300" : l.action === "reset" ? "text-rose-300" : "text-amber-300"}`}>{l.actorName || "someone"}</span>
                                              {l.actorProfileId === p.id && <span className="text-slate-500"> (self)</span>}
                                              <span className="text-slate-400"> — {what(l)}</span>
                                            </li>
                                          ))}
                                        </ul>
                                      )}
                                    </div>
                                  );
                                })()}
                                {reviewButton(p.id, dayStatus, day)}
                              </td>
                              <td className="px-3 py-2 text-right tabular-nums text-slate-300 whitespace-nowrap">
                                {(() => {
                                  const t = dayWorkingTime(e);
                                  return t ? <span title={`${t.worked.toFixed(2)} h`}>{fmtWorkHours(t.worked)}</span> : <span className="text-slate-500">—</span>;
                                })()}
                              </td>
                              <td className="px-3 py-2 whitespace-nowrap text-[12px]">
                                {(() => {
                                  const t = dayWorkingTime(e);
                                  if (!t || t.meal <= 0) return <span className="text-slate-500">—</span>;
                                  return (
                                    <span className="tabular-nums">
                                      {fmtWorkHours(t.meal)}{" "}
                                      {t.mealPaid ? (
                                        <span className="ml-1 rounded border border-emerald-500/30 bg-emerald-500/15 px-1.5 py-px text-[10px] font-semibold text-emerald-300" title="Worked over 6 hours — the meal counts in Total Hours">Paid</span>
                                      ) : (
                                        <span className="ml-1 rounded border border-amber-500/30 bg-amber-500/15 px-1.5 py-px text-[10px] font-semibold text-amber-300" title="Worked 6 hours or less — the meal is taken off Total Hours">Unpaid</span>
                                      )}
                                    </span>
                                  );
                                })()}
                              </td>
                              <td className="px-3 py-2 text-right tabular-nums text-slate-200 whitespace-nowrap">
                                {(() => {
                                  const h = dayWorkingHours(e);
                                  return h == null ? <span className="text-slate-500">—</span> : <span title={`${h.toFixed(2)} h`}>{fmtWorkHours(h)}</span>;
                                })()}
                              </td>
                              <td className="px-3 py-2">{notesCell(p.id, day)}</td>
                              {canEditPunches && (
                                <td className="px-2 py-2 whitespace-nowrap">
                                  {day <= today && resetConfirmDay === day ? (
                                    <span className="inline-flex items-center gap-1 rounded bg-rose-500/15 px-1.5 py-1 text-[11px] font-semibold text-rose-200">
                                      Reset all punches?
                                      <button type="button" onClick={() => void resetDay(p.id, day)} className="rounded bg-rose-600 px-1.5 py-0.5 text-white hover:bg-rose-700">
                                        Yes
                                      </button>
                                      <button type="button" onClick={() => setResetConfirmDay(null)} className="rounded px-1.5 py-0.5 hover:bg-white/10">
                                        No
                                      </button>
                                    </span>
                                  ) : day <= today ? (
                                    <>
                                      <button type="button" onClick={() => startEdit(day, e)} disabled={editingDay !== null} title="Edit times" className="p-1.5 rounded hover:bg-white/10 text-slate-400 hover:text-white disabled:opacity-30">
                                        <Pencil className="h-3.5 w-3.5" />
                                      </button>
                                      {e && (
                                        <button
                                          type="button"
                                          onClick={() => setResetConfirmDay(day)}
                                          disabled={editingDay !== null || resettingDay !== null}
                                          title="Reset day — clear Time In, Meal and Time Out"
                                          aria-label={`Reset ${fmtDay(day)}`}
                                          className="ml-0.5 p-1.5 rounded hover:bg-rose-500/15 text-slate-400 hover:text-rose-300 disabled:opacity-30"
                                        >
                                          {resettingDay === day ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <RotateCcw className="h-3.5 w-3.5" />}
                                        </button>
                                      )}
                                      {!e && (() => {
                                        const r = resets.get(`${p.id}|${day}`);
                                        if (!r) return null;
                                        const was = [
                                          r.checkIn && `Time In ${fmtTime(r.checkIn)}`,
                                          r.mealStart && `Meal ${fmtTime(r.mealStart)}${r.mealEnd ? `–${fmtTime(r.mealEnd)}` : ""}`,
                                          r.checkOut && `Time Out ${fmtTime(r.checkOut)}`,
                                        ].filter(Boolean).join(" · ");
                                        return (
                                          <button
                                            type="button"
                                            onClick={() => void undoReset(r)}
                                            disabled={editingDay !== null || undoingDay !== null}
                                            title={`Reset by ${r.resetByName || "someone"} on ${new Date(r.resetAt).toLocaleString()} — puts back ${was || "the day"}`}
                                            className="ml-0.5 inline-flex items-center gap-1 rounded bg-amber-500/15 px-1.5 py-1 text-[11px] font-semibold text-amber-200 hover:bg-amber-500/25 disabled:opacity-30"
                                          >
                                            {undoingDay === day ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Undo2 className="h-3.5 w-3.5" />} Undo reset
                                          </button>
                                        );
                                      })()}
                                    </>
                                  ) : null}
                                </td>
                              )}
                            </tr>
                            {ticketOpen && (
                              <tr className="border-b border-white/5 bg-slate-950/60">
                                <td colSpan={canEditPunches ? 11 : 10} className="px-3 py-2 pl-8">
                                  {ticketsFor?.loading ? (
                                    <span className="text-xs text-slate-400"><Loader2 className="h-3.5 w-3.5 animate-spin inline mr-1" />Loading tickets…</span>
                                  ) : !dayTickets || dayTickets.length === 0 ? (
                                    <span className="text-xs text-slate-400">No tickets scheduled for {fmtDay(day)}.</span>
                                  ) : (
                                    <table className="w-full text-xs">
                                      <thead>
                                        <tr className="text-left text-[10px] uppercase text-slate-500">
                                          <th className="px-2 py-1">Ticket #</th>
                                          <th className="px-2 py-1">Status</th>
                                          <th className="px-2 py-1">Time Slot</th>
                                          <th className="px-2 py-1">Work Start</th>
                                          <th className="px-2 py-1">Work Done</th>
                                          <th className="px-2 py-1">Address</th>
                                        </tr>
                                      </thead>
                                      <tbody>
                                        {dayTickets.map((t) => (
                                          <tr key={t.ticketId} className="border-t border-white/5">
                                            <td className="px-2 py-1">
                                              <a href={`/ticket/${encodeURIComponent(t.ticketNo)}`} target="_blank" rel="noreferrer" className="text-blue-300 hover:underline font-medium">{t.ticketNo}</a>
                                            </td>
                                            <td className="px-2 py-1 text-slate-300">{t.status || "—"}</td>
                                            <td className="px-2 py-1 text-slate-300">{t.timeSlot || "—"}</td>
                                            <td className={`px-2 py-1 tabular-nums ${t.arrivedAt ? "text-slate-200" : t.statusGroup === "cancelled" ? "text-slate-500" : pendingDisputeFor(t.ticketNo) ? "text-amber-300" : "text-rose-300"}`}>
                                              {t.arrivedAt ? fmtStamp(t.arrivedAt) : t.statusGroup === "cancelled" ? "—" : pendingDisputeFor(t.ticketNo) ? "Dispute pending" : "No check-in"}
                                            </td>
                                            <td className={`px-2 py-1 tabular-nums ${t.doneAt ? "text-slate-200" : "text-slate-500"}`}>{fmtStamp(t.doneAt)}</td>
                                            <td className="px-2 py-1 text-slate-400">{t.address || "—"}</td>
                                          </tr>
                                        ))}
                                      </tbody>
                                    </table>
                                  )}
                                </td>
                              </tr>
                            )}
                            </Fragment>
                          );
                        })}
                      </tbody>
                    </table>
                    </div>
                  </td>
                </tr>
              )}
              </Fragment>
              );
            })}
          </tbody>
        </table>
      </div>

    </div>
  );
}
