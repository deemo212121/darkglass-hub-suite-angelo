/**
 * Admin → Payroll Locks: each pay period's payroll cutoff, declared per
 * period in Central Time (no fixed "N days after" rule — holidays move it).
 * Once a period's cutoff passes, nothing in it can change anywhere —
 * hours, attendance, custom lines, taxes, Done marks, mileage, PTO, rates
 * and paystubs dated in it (enforced by the database, migrations 0469 /
 * 0485). Internal Notes stay open.
 *
 * Admin / SuperAdmin set, move and remove cutoffs, and can reopen a locked
 * period until a set time with a reason (it locks again by itself). A
 * reopen can be limited to some areas (Taxes, Timecard, …), to the staff
 * who may edit, and to the employees whose payroll is opened. Every change
 * is kept in the History below.
 */
import { useEffect, useMemo, useRef, useState } from "react";
import { useNavigate } from "@tanstack/react-router";
import { ChevronDown, ChevronLeft, Clock, Loader2, Lock, LockOpen, Pencil, RotateCcw, Search, Trash2, X } from "lucide-react";
import { useSmartBack } from "@/hooks/useSmartBack";
import type { ModuleDef, SubModuleDef } from "@/lib/modules";
import { useAuth } from "@/lib/auth";
import { getCompanyUsers, getMyProfileAndCompanyIds, type ProfileRow } from "@/lib/supabase/users";
import { addDaysISO } from "@/lib/localDate";
import { ROLE_LABELS } from "@/lib/roleLabels";
import { listPayPeriods, payPeriodContaining, type PayPeriod } from "@/lib/payPeriods";
import {
  centralLocalToISO,
  deletePayrollPeriodLock,
  extendedUntil,
  extendPayrollPeriodReopen,
  formatCentral,
  getPayrollPeriodLockHistory,
  getPayrollPeriodLocks,
  isoToCentralLocal,
  isScopedReopen,
  lockStateOf,
  PAYROLL_LOCK_AREAS,
  payrollLockAreaLabel,
  relockPayrollPeriod,
  reopenPayrollPeriod,
  setPayrollPeriodLock,
  timeLeft,
  type PayrollLockArea,
  type PayrollPeriodLock,
  type PayrollPeriodLockHistory,
  type ReopenScope,
} from "@/lib/supabase/payrollPeriodLocks";

const fmtDay = (iso: string) => `${iso.slice(5, 7)}/${iso.slice(8, 10)}/${iso.slice(0, 4)}`;
const ACTION_LABEL: Record<PayrollPeriodLockHistory["action"], string> = {
  set: "Cutoff set",
  moved: "Cutoff moved",
  reopened: "Reopened",
  extended: "Extended",
  relocked: "Locked again",
  removed: "Cutoff removed",
};

type Person = { id: string; name: string; sub: string; active: boolean; role: string; canEditPayroll: boolean };
const personName = (p: ProfileRow) => (p.display_name || "").trim() || p.email;

/** Who can be appointed to edit during a reopen: HR and Accounting people — by role (main or extra) or department. */
const PAYROLL_EDITOR_ROLES = new Set(["HR", "HR_MANAGER", "FINANCE", "ACCOUNTING_MANAGER"]);
const PAYROLL_EDITOR_DEPT = /^(hr|human resources?|hr department|accounting|finance)\b/i;
// The app's own role names (FINANCE shows as "Accounting"), else the code tidied up.
const prettyRole = (r: string) => ROLE_LABELS[r] ?? r.toLowerCase().split("_").map((w) => w.charAt(0).toUpperCase() + w.slice(1)).join(" ");

/** "Taxes, Paystubs · editors: Shin Seo · for: Zac Coisman" ("" when it covers everything). */
function scopeSummary(scope: ReopenScope, nameOf: (id: string) => string): string {
  if (!isScopedReopen(scope)) return "";
  const parts: string[] = [];
  parts.push(scope.areas.length ? scope.areas.map(payrollLockAreaLabel).join(", ") : "All areas");
  if (scope.editors.length) parts.push(`editors: ${scope.editors.map(nameOf).join(", ")}`);
  if (scope.employees.length) parts.push(`for: ${scope.employees.map(nameOf).join(", ")}`);
  return parts.join(" · ");
}

/**
 * A history entry made while reopened. Includes "moved" with an end time:
 * the database logs an edit that changes only the reason as "moved"
 * (setting a cutoff clears the reopen, so a real move never has one).
 */
const isReopenEntry = (h: PayrollPeriodLockHistory) =>
  h.action === "reopened" || h.action === "extended" || (h.action === "moved" && !!h.reopenedUntil);

const sameScope = (a: ReopenScope, b: ReopenScope) => {
  const key = (s: ReopenScope) => JSON.stringify([[...s.areas].sort(), [...s.editors].sort(), [...s.employees].sort()]);
  return key(a) === key(b);
};

/**
 * History entry id → minutes added, for each reopen that extended the one
 * before it. Migration 0486 logs those as "extended"; before it (and for
 * older rows) they're "reopened" — spotted here as a reopen of the same
 * period, straight after another (no relock between), with the same reason
 * and scope and a later end. `history` is newest first.
 */
function extensionMinutes(history: PayrollPeriodLockHistory[]): Map<string, number> {
  const out = new Map<string, number>();
  history.forEach((h, i) => {
    if (!isReopenEntry(h) || !h.reopenedUntil) return;
    const prev = history.slice(i + 1).find((p) => p.periodStart === h.periodStart && p.periodEnd === h.periodEnd);
    if (!prev || !isReopenEntry(prev) || !prev.reopenedUntil) return;
    const added = Math.round((Date.parse(h.reopenedUntil) - Date.parse(prev.reopenedUntil)) / 60_000);
    if (added <= 0) return;
    if (h.action === "extended" || ((h.reason ?? "") === (prev.reason ?? "") && sameScope(h.scope, prev.scope))) out.set(h.id, added);
  });
  return out;
}

/**
 * History entry id → what an edit of a running reopen changed, e.g.
 * "Areas: Paystubs → Paystubs, Taxes · Editors: Luida → Luida, Shin Seo".
 * An edit is a reopen of the same period made while the one before it was
 * still running (a new reopen can only be made once it's locked again).
 * Extensions are left to extensionMinutes. `history` is newest first.
 */
function reopenEdits(history: PayrollPeriodLockHistory[], nameOf: (id: string) => string, extensions: Map<string, number>): Map<string, string> {
  const out = new Map<string, string>();
  const list = (ids: string[], all: string, label: (id: string) => string) => (ids.length ? ids.map(label).join(", ") : all);
  history.forEach((h, i) => {
    if (!isReopenEntry(h) || !h.reopenedUntil || extensions.has(h.id)) return;
    const prev = history.slice(i + 1).find((p) => p.periodStart === h.periodStart && p.periodEnd === h.periodEnd);
    if (!prev || !isReopenEntry(prev) || !prev.reopenedUntil) return;
    if (Date.parse(prev.reopenedUntil) <= Date.parse(h.at)) return;
    const parts: string[] = [];
    const diff = (label: string, a: string[], b: string[], all: string, name: (id: string) => string) => {
      const before = list(a, all, name), after = list(b, all, name);
      if (JSON.stringify([...a].sort()) !== JSON.stringify([...b].sort())) parts.push(`${label}: ${before} → ${after}`);
    };
    diff("Areas", prev.scope.areas, h.scope.areas, "All areas", payrollLockAreaLabel);
    diff("Editors", prev.scope.editors, h.scope.editors, "anyone", nameOf);
    diff("For", prev.scope.employees, h.scope.employees, "all employees", nameOf);
    if ((prev.reason ?? "") !== (h.reason ?? "")) parts.push("reason changed");
    if (prev.reopenedUntil !== h.reopenedUntil) parts.push(`end moved from ${formatCentral(prev.reopenedUntil)}`);
    if (parts.length) out.set(h.id, parts.join(" · "));
  });
  return out;
}

/** 135 → "2h 15m", 2 → "2m". */
const fmtMinutes = (m: number) => {
  const d = Math.floor(m / 1440), h = Math.floor((m % 1440) / 60), mm = m % 60;
  return [d && `${d}d`, h && `${h}h`, mm && `${mm}m`].filter(Boolean).join(" ") || "0m";
};

export function PayrollLocksPage({ mod, sub }: { mod: ModuleDef; sub: SubModuleDef }) {
  const navigate = useNavigate();
  const goBack = useSmartBack(() => navigate({ to: "/m/$module", params: { module: mod.slug } }));
  const { uid, role, extraRoles } = useAuth();
  const canManage = [role, ...extraRoles].some((r) => r === "ADMIN" || r === "SUPERADMIN" || r === "SUPERSUPERADMIN" || r === "IT");
  const [companyId, setCompanyId] = useState<string | null>(null);
  const [locks, setLocks] = useState<PayrollPeriodLock[]>([]);
  const [history, setHistory] = useState<PayrollPeriodLockHistory[]>([]);
  const [people, setPeople] = useState<Person[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [now, setNow] = useState(() => new Date());

  useEffect(() => {
    const t = setInterval(() => setNow(new Date()), 30_000);
    return () => clearInterval(t);
  }, []);
  useEffect(() => {
    if (uid) void getMyProfileAndCompanyIds(uid).then((ids) => setCompanyId(ids?.companyId ?? null));
  }, [uid]);
  // Everyone, deactivated included, so History can still name them; the
  // pickers list active people only.
  useEffect(() => {
    getCompanyUsers()
      .then((rows) =>
        setPeople(
          rows
            .map((p) => ({
              id: p.id,
              name: personName(p),
              sub: prettyRole(p.role),
              active: !!p.is_active,
              role: prettyRole(p.role),
              canEditPayroll: [p.role, ...(p.extra_roles ?? [])].some((r) => PAYROLL_EDITOR_ROLES.has(r)) || PAYROLL_EDITOR_DEPT.test((p.department || "").trim()),
            }))
            .sort((a, b) => Number(b.active) - Number(a.active) || a.name.localeCompare(b.name))
        )
      )
      .catch((err) => console.error("payroll locks: people", err));
  }, []);
  const nameOf = useMemo(() => {
    const m = new Map(people.map((p) => [p.id, p.name]));
    return (id: string) => m.get(id) ?? "Unknown";
  }, [people]);

  const load = async () => {
    try {
      const [l, h] = await Promise.all([getPayrollPeriodLocks(), getPayrollPeriodLockHistory()]);
      setLocks(l);
      setHistory(h);
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Couldn't load payroll locks.");
    } finally {
      setLoading(false);
    }
  };
  useEffect(() => { void load(); }, []);

  // The next period (so its cutoff can be declared ahead), every period
  // so far, and any locked period older than the picker's list.
  const periods = useMemo(() => {
    const list = listPayPeriods();
    const next = list[0] ? payPeriodContaining(addDaysISO(list[0].end, 1)) : null;
    const all: PayPeriod[] = next ? [next, ...list] : list;
    for (const l of locks) {
      if (!all.some((p) => p.start === l.periodStart && p.end === l.periodEnd)) all.push({ start: l.periodStart, end: l.periodEnd });
    }
    return all.sort((a, b) => b.start.localeCompare(a.start));
  }, [locks]);
  const extensions = useMemo(() => extensionMinutes(history), [history]);
  const edits = useMemo(() => reopenEdits(history, nameOf, extensions), [history, nameOf, extensions]);
  const lockFor = (p: PayPeriod) => locks.find((l) => l.periodStart === p.start && l.periodEnd === p.end) ?? null;

  const run = async (fn: () => Promise<void>) => {
    try {
      await fn();
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Couldn't save.");
    }
  };

  return (
    <div className="min-h-screen flex flex-col">
      <main className="flex-1 max-w-[1200px] mx-auto w-full px-4 sm:px-6 py-8">
        <div className="flex flex-wrap items-center gap-3 mb-2">
          <button type="button" onClick={goBack} className="btn hover:bg-white/15" aria-label="Back"><ChevronLeft className="h-4 w-4" /></button>
          <div className="flex-1 min-w-[14rem]">
            <h1 className="text-2xl font-bold">{sub.title}</h1>
            <p className="text-xs text-muted-foreground mt-0.5">
              Declare each pay period's payroll cutoff (Central Time). After it passes, nothing in that period can be changed: hours, attendance, includables,
              reimbursements, custom and tax lines, Done marks, mileage, PTO, rates or paystubs dated in it. Internal Notes stay open.
              {!canManage && " Only Admin and SuperAdmin can change cutoffs."}
            </p>
          </div>
        </div>

        {error && <p className="mt-4 text-sm text-red-300 bg-red-500/10 border border-red-500/30 rounded-md px-3 py-2">{error}</p>}

        {loading ? (
          <div className="mt-8 flex justify-center"><Loader2 className="h-5 w-5 animate-spin text-muted-foreground" /></div>
        ) : (
          <div className="panel mt-4 overflow-x-auto p-0">
            <table className="w-full text-sm">
              <thead>
                <tr className="border-b border-white/10 text-left text-[11px] uppercase tracking-wide text-muted-foreground">
                  <th className="px-4 py-2.5">Pay period</th>
                  <th className="px-4 py-2.5">Status</th>
                  <th className="px-4 py-2.5">Cutoff (Central Time)</th>
                  <th className="px-4 py-2.5 text-right">Actions</th>
                </tr>
              </thead>
              <tbody>
                {periods.map((p) => (
                  <PeriodRow
                    key={p.start}
                    period={p}
                    lock={lockFor(p)}
                    now={now}
                    people={people}
                    nameOf={nameOf}
                    canManage={canManage && !!companyId}
                    onSet={(iso) => run(() => setPayrollPeriodLock(companyId!, p.start, p.end, iso))}
                    onReopen={(id, until, reason, scope) => run(() => reopenPayrollPeriod(id, until, reason, scope))}
                    onExtend={(id, until) => run(() => extendPayrollPeriodReopen(id, until))}
                    onRelock={(id) => run(() => relockPayrollPeriod(id))}
                    onRemove={(id) => run(() => deletePayrollPeriodLock(id))}
                  />
                ))}
              </tbody>
            </table>
          </div>
        )}

        <div className="panel mt-6">
          <h2 className="text-sm font-semibold mb-2">History</h2>
          {history.length === 0 ? (
            <p className="text-xs text-muted-foreground">No cutoff changes yet.</p>
          ) : (
            <ul className="divide-y divide-white/5 text-xs">
              {history.map((h) => {
                const isReopen = isReopenEntry(h);
                const scope = isReopen ? scopeSummary(h.scope, nameOf) : "";
                const added = extensions.get(h.id);
                const edit = edits.get(h.id);
                return (
                  <li key={h.id} className="py-2 flex flex-wrap gap-x-3 gap-y-0.5">
                    {added ? (
                      <span className="font-semibold text-sky-300">Extended +{fmtMinutes(added)}</span>
                    ) : edit ? (
                      <span className="font-semibold text-violet-300" title={edit}>Reopen changed</span>
                    ) : (
                      <span className="font-semibold text-slate-200">{ACTION_LABEL[h.action]}</span>
                    )}
                    <span className="text-muted-foreground">{fmtDay(h.periodStart)} – {fmtDay(h.periodEnd)}</span>
                    {isReopen && h.reopenedUntil ? (
                      <span>until {formatCentral(h.reopenedUntil)}{h.reason ? ` · “${h.reason}”` : ""}{scope ? <span className="text-amber-200/90"> · {scope}</span> : null}</span>
                    ) : h.lockAt && h.action !== "removed" && h.action !== "relocked" ? (
                      <span>cutoff {formatCentral(h.lockAt)}</span>
                    ) : null}
                    <span className="ml-auto text-muted-foreground">
                      {h.byName || "Unknown"} · {new Date(h.at).toLocaleString("en-US", { month: "short", day: "numeric", year: "numeric", hour: "numeric", minute: "2-digit" })}
                    </span>
                    {edit && <span className="basis-full text-violet-200/90">Changed — {edit}</span>}
                  </li>
                );
              })}
            </ul>
          )}
        </div>
      </main>
    </div>
  );
}

/** Quick picks for Extend, in minutes. */
const EXTEND_PRESETS = [
  { label: "+15m", minutes: 15 },
  { label: "+30m", minutes: 30 },
  { label: "+1h", minutes: 60 },
  { label: "+2h", minutes: 120 },
];

function PeriodRow({ period, lock, now, people, nameOf, canManage, onSet, onReopen, onExtend, onRelock, onRemove }: {
  period: PayPeriod;
  lock: PayrollPeriodLock | null;
  now: Date;
  people: Person[];
  nameOf: (id: string) => string;
  canManage: boolean;
  onSet: (iso: string) => Promise<void>;
  onReopen: (id: string, until: string, reason: string, scope: ReopenScope) => Promise<void>;
  onExtend: (id: string, until: string) => Promise<void>;
  onRelock: (id: string) => Promise<void>;
  onRemove: (id: string) => Promise<void>;
}) {
  const state = lockStateOf(lock, now);
  const [cutoff, setCutoff] = useState(lock ? isoToCentralLocal(lock.lockAt) : "");
  const [reopening, setReopening] = useState(false);
  const [until, setUntil] = useState("");
  const [reason, setReason] = useState("");
  const [areas, setAreas] = useState<Set<PayrollLockArea>>(new Set());
  const [editors, setEditors] = useState<string[]>([]);
  const [employees, setEmployees] = useState<string[]>([]);
  const [extending, setExtending] = useState(false);
  const [extHours, setExtHours] = useState("");
  const [extMins, setExtMins] = useState("");
  const [busy, setBusy] = useState(false);
  useEffect(() => { setCutoff(lock ? isoToCentralLocal(lock.lockAt) : ""); }, [lock?.lockAt]);
  const resetExtend = () => { setExtending(false); setExtHours(""); setExtMins(""); };
  // Edit = the Reopen form, filled with the running reopen, saved over it.
  const editingRunning = reopening && state.kind === "reopened";
  const startEdit = () => {
    if (state.kind !== "reopened") return;
    resetExtend();
    setUntil(isoToCentralLocal(state.until));
    setReason(state.reason ?? "");
    setAreas(new Set(state.scope.areas));
    setEditors([...state.scope.editors]);
    setEmployees([...state.scope.employees]);
    setReopening(true);
  };
  const sortedKey = (xs: readonly string[]) => JSON.stringify([...xs].sort());
  // The time box shows minutes only — an untouched end time keeps its exact stored value.
  const untilKept = editingRunning && until === isoToCentralLocal(state.until);
  const untilToSave = () => (untilKept && state.kind === "reopened" ? state.until : centralLocalToISO(until));
  const editUnchanged =
    untilKept &&
    state.kind === "reopened" &&
    reason.trim() === (state.reason ?? "").trim() &&
    sortedKey([...areas]) === sortedKey(state.scope.areas) &&
    sortedKey(editors) === sortedKey(state.scope.editors) &&
    sortedKey(employees) === sortedKey(state.scope.employees);
  // Whole hours / minutes only; blank = 0.
  const toInt = (v: string) => (/^\d+$/.test(v.trim()) ? Number(v.trim()) : v.trim() === "" ? 0 : NaN);
  const extMinutes = toInt(extHours) * 60 + toInt(extMins);
  const extValid = Number.isFinite(extMinutes) && extMinutes > 0;

  const act = async (fn: () => Promise<void>) => {
    setBusy(true);
    try { await fn(); } finally { setBusy(false); }
  };
  const cutoffChanged = !!cutoff && (!lock || isoToCentralLocal(lock.lockAt) !== cutoff);
  const lockingNow = cutoffChanged && Date.parse(centralLocalToISO(cutoff)) <= now.getTime();
  const resetReopen = () => { setReopening(false); setUntil(""); setReason(""); setAreas(new Set()); setEditors([]); setEmployees([]); };
  const toggleArea = (a: PayrollLockArea) => setAreas((prev) => {
    const next = new Set(prev);
    if (next.has(a)) next.delete(a); else next.add(a);
    // Every area ticked = all areas.
    return next.size === PAYROLL_LOCK_AREAS.length ? new Set() : next;
  });

  const scopeText = state.kind === "reopened" ? scopeSummary(state.scope, nameOf) : "";
  const badge =
    state.kind === "locked" ? <span className="inline-flex items-center gap-1 rounded-full bg-red-500/15 px-2 py-0.5 text-[11px] font-semibold text-red-300"><Lock className="h-3 w-3" /> Locked</span>
    : state.kind === "reopened" ? <span className="inline-flex items-center gap-1 rounded-full bg-amber-500/15 px-2 py-0.5 text-[11px] font-semibold text-amber-300" title={state.reason ?? undefined}><LockOpen className="h-3 w-3" /> {scopeText ? "Partly reopened" : "Reopened"} · {timeLeft(state.until, now)} left</span>
    : state.kind === "scheduled" ? <span className="inline-flex items-center gap-1 rounded-full bg-sky-500/15 px-2 py-0.5 text-[11px] font-semibold text-sky-300"><Clock className="h-3 w-3" /> Locks in {timeLeft(state.lockAt, now)}</span>
    : <span className="text-[11px] text-muted-foreground">No cutoff declared</span>;

  return (
    <>
      <tr className="border-b border-white/5 align-middle">
        <td className="px-4 py-2.5 whitespace-nowrap font-medium">{fmtDay(period.start)} – {fmtDay(period.end)}</td>
        <td className="px-4 py-2.5">
          <span className="whitespace-nowrap">{badge}</span>
          {state.kind === "reopened" && (
            <>
              <p className="mt-0.5 max-w-[28rem] break-words text-[10px] text-muted-foreground">until {formatCentral(state.until)}{state.reason ? ` · ${state.reason}` : ""}</p>
              {scopeText && <p className="mt-0.5 max-w-[28rem] break-words text-[10px] text-amber-200/90">Only: {scopeText}</p>}
            </>
          )}
        </td>
        <td className="px-4 py-2.5">
          <div className="flex flex-wrap items-center gap-2">
            <input
              type="datetime-local"
              value={cutoff}
              disabled={!canManage || busy}
              onChange={(e) => setCutoff(e.target.value)}
              className="glass-input text-sm py-1 px-2 rounded-md"
            />
            <span className="text-[11px] text-muted-foreground">CT</span>
            {canManage && cutoffChanged && (
              <button
                type="button"
                disabled={busy}
                onClick={() => {
                  if (lockingNow && !confirm(`That time has already passed, so ${fmtDay(period.start)} – ${fmtDay(period.end)} locks right away. Continue?`)) return;
                  void act(() => onSet(centralLocalToISO(cutoff)));
                }}
                className="btn text-xs px-2.5 py-1 bg-blue-600 hover:bg-blue-700 text-white disabled:opacity-50"
              >
                {busy ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : lock ? "Save new cutoff" : "Set cutoff"}
              </button>
            )}
          </div>
          {lock && <p className="mt-0.5 text-[10px] text-muted-foreground">{formatCentral(lock.lockAt)}{lock.updatedByName ? ` · set by ${lock.updatedByName}` : ""}</p>}
        </td>
        <td className="px-4 py-2.5 text-right whitespace-nowrap">
          {canManage && lock && (
            <div className="inline-flex items-center gap-1.5">
              {state.kind === "locked" && (
                <button type="button" disabled={busy} onClick={() => setReopening((v) => !v)} className="btn text-xs px-2.5 py-1 flex items-center gap-1 disabled:opacity-50">
                  <LockOpen className="h-3.5 w-3.5" /> Reopen
                </button>
              )}
              {state.kind === "reopened" && (
                <>
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => (editingRunning ? resetReopen() : startEdit())}
                    title="Change who can edit, whose payroll, the areas, reason or end time — without locking it in between"
                    className="btn text-xs px-2.5 py-1 flex items-center gap-1 disabled:opacity-50"
                  >
                    <Pencil className="h-3.5 w-3.5" /> Edit
                  </button>
                  <button type="button" disabled={busy} onClick={() => { resetReopen(); setExtending((v) => !v); }} title="Add time to this reopen — same reason, areas and people" className="btn text-xs px-2.5 py-1 flex items-center gap-1 disabled:opacity-50">
                    <Clock className="h-3.5 w-3.5" /> Extend
                  </button>
                  <button type="button" disabled={busy} onClick={() => void act(() => onRelock(lock.id))} className="btn text-xs px-2.5 py-1 flex items-center gap-1 disabled:opacity-50">
                    <RotateCcw className="h-3.5 w-3.5" /> Lock now
                  </button>
                </>
              )}
              <button
                type="button"
                disabled={busy}
                title="Remove this period's cutoff"
                onClick={() => { if (confirm(`Remove the cutoff for ${fmtDay(period.start)} – ${fmtDay(period.end)}? The period becomes editable again.`)) void act(() => onRemove(lock.id)); }}
                className="text-muted-foreground hover:text-red-300 p-1 disabled:opacity-50"
              >
                <Trash2 className="h-4 w-4" />
              </button>
            </div>
          )}
        </td>
      </tr>
      {extending && lock && state.kind === "reopened" && (
        <tr className="border-b border-white/5 bg-white/[0.02]">
          <td colSpan={4} className="px-4 py-3">
            <div className="flex flex-wrap items-end gap-3">
              <div className="flex flex-col gap-1 text-[11px] text-muted-foreground">
                Add time
                <div className="flex items-center gap-1.5">
                  <input
                    type="number"
                    min={0}
                    inputMode="numeric"
                    value={extHours}
                    onChange={(e) => setExtHours(e.target.value)}
                    placeholder="0"
                    aria-label="Hours to add"
                    className="glass-input w-16 text-sm py-1 px-2 rounded-md"
                  />
                  <span>h</span>
                  <input
                    type="number"
                    min={0}
                    max={59}
                    inputMode="numeric"
                    value={extMins}
                    onChange={(e) => setExtMins(e.target.value)}
                    placeholder="0"
                    aria-label="Minutes to add"
                    className="glass-input w-16 text-sm py-1 px-2 rounded-md"
                  />
                  <span>m</span>
                </div>
              </div>
              <div className="flex flex-wrap items-center gap-1.5 pb-0.5">
                {EXTEND_PRESETS.map((p) => (
                  <button
                    key={p.label}
                    type="button"
                    onClick={() => { setExtHours(String(Math.floor(p.minutes / 60))); setExtMins(String(p.minutes % 60)); }}
                    className={`rounded-md border px-2 py-1 text-xs ${extMinutes === p.minutes ? "border-amber-400/50 bg-amber-500/10 text-amber-200" : "border-white/10 hover:bg-white/5"}`}
                  >
                    {p.label}
                  </button>
                ))}
              </div>
              <div className="flex flex-wrap items-center gap-2 pb-0.5">
                <button
                  type="button"
                  disabled={busy || !extValid}
                  onClick={() => void act(async () => {
                    // The page clock ticks every 30s — it may have ended since.
                    if (Date.parse(state.until) <= Date.now()) {
                      alert("This reopen has already ended, so it can't be extended. Use Reopen instead.");
                      resetExtend();
                      return;
                    }
                    await onExtend(lock.id, extendedUntil(state.until, extMinutes));
                    resetExtend();
                  })}
                  className="btn text-xs px-3 py-1.5 bg-amber-600 hover:bg-amber-700 text-white disabled:opacity-50"
                >
                  {busy ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : "Extend"}
                </button>
                <button type="button" onClick={resetExtend} className="btn text-xs px-3 py-1.5">Cancel</button>
              </div>
            </div>
            <p className="mt-2 text-[11px] text-muted-foreground">
              {extValid
                ? <>Stays open until <span className="text-amber-200">{formatCentral(extendedUntil(state.until, extMinutes))}</span> (now {formatCentral(state.until)}). Same reason, areas and people.</>
                : <>Ends {formatCentral(state.until)}. Enter whole hours and/or minutes to add.</>}
            </p>
          </td>
        </tr>
      )}
      {reopening && lock && (state.kind === "locked" || state.kind === "reopened") && (
        <tr className="border-b border-white/5 bg-white/[0.02]">
          <td colSpan={4} className="px-4 py-3 space-y-3">
            {editingRunning && (
              <p className="text-[11px] text-violet-200/90">Editing the running reopen — it stays open while you change it. Saving replaces its end time, reason, areas and people.</p>
            )}
            <div className="flex flex-wrap items-end gap-3">
              <label className="flex flex-col gap-1 text-[11px] text-muted-foreground">
                Reopen until (CT)
                <input type="datetime-local" value={until} onChange={(e) => setUntil(e.target.value)} className="glass-input text-sm py-1 px-2 rounded-md" />
              </label>
              <label className="flex flex-1 min-w-[16rem] flex-col gap-1 text-[11px] text-muted-foreground">
                Reason (required)
                <input value={reason} onChange={(e) => setReason(e.target.value)} placeholder="e.g. late timecard correction for J. Smith" className="glass-input text-sm py-1 px-2 rounded-md" />
              </label>
            </div>

            <div>
              <p className="text-[11px] text-muted-foreground mb-1.5">What to unlock <span className="opacity-70">— none ticked = everything</span></p>
              <div className="flex flex-wrap gap-1.5">
                <label className={`inline-flex items-center gap-1.5 rounded-md border px-2 py-1 text-xs cursor-pointer ${areas.size === 0 ? "border-amber-400/50 bg-amber-500/10 text-amber-200" : "border-white/10 hover:bg-white/5"}`}>
                  <input type="checkbox" checked={areas.size === 0} onChange={() => setAreas(new Set())} className="accent-amber-500" />
                  All areas
                </label>
                {PAYROLL_LOCK_AREAS.map((a) => (
                  <label key={a.key} title={a.hint} className={`inline-flex items-center gap-1.5 rounded-md border px-2 py-1 text-xs cursor-pointer ${areas.has(a.key) ? "border-amber-400/50 bg-amber-500/10 text-amber-200" : "border-white/10 hover:bg-white/5"}`}>
                    <input type="checkbox" checked={areas.has(a.key)} onChange={() => toggleArea(a.key)} className="accent-amber-500" />
                    {a.label}
                  </label>
                ))}
              </div>
            </div>

            <div className="grid gap-3 md:grid-cols-2">
              <PeoplePicker
                label="Who can edit"
                emptyText="Everyone with normal access — or appoint HR / Accounting people"
                people={people.filter((p) => p.active && p.canEditPayroll)}
                selected={editors}
                onChange={setEditors}
                nameOf={nameOf}
              />
              <PeoplePicker
                label="Whose payroll"
                emptyText="All employees"
                people={people.filter((p) => p.active)}
                selected={employees}
                onChange={setEmployees}
                nameOf={nameOf}
              />
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                disabled={busy || !until || !reason.trim() || editUnchanged || Date.parse(centralLocalToISO(until || "1970-01-01T00:00")) <= now.getTime()}
                onClick={() => void act(async () => {
                  await onReopen(lock.id, untilToSave(), reason, { areas: [...areas], editors, employees });
                  resetReopen();
                })}
                className="btn text-xs px-3 py-1.5 bg-amber-600 hover:bg-amber-700 text-white disabled:opacity-50"
              >
                {busy ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : editingRunning ? "Save changes" : "Reopen"}
              </button>
              <button type="button" onClick={resetReopen} className="btn text-xs px-3 py-1.5">Cancel</button>
              <span className="text-[11px] text-muted-foreground">
                {scopeSummary({ areas: [...areas], editors, employees }, nameOf) || "Reopens everything, for everyone."}
              </span>
            </div>
          </td>
        </tr>
      )}
    </>
  );
}

/**
 * Search + checkbox list, grouped by role (each group has its
 * own tick-all), with Select all. Picked people show as chips (a count when
 * many). Empty = everyone.
 */
function PeoplePicker({ label, emptyText, people, selected, onChange, nameOf }: {
  label: string;
  emptyText: string;
  people: Person[];
  selected: string[];
  onChange: (ids: string[]) => void;
  nameOf: (id: string) => string;
}) {
  const [open, setOpen] = useState(false);
  const [q, setQ] = useState("");
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => { if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false); };
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") setOpen(false); };
    document.addEventListener("mousedown", onDown);
    document.addEventListener("keydown", onKey);
    return () => { document.removeEventListener("mousedown", onDown); document.removeEventListener("keydown", onKey); };
  }, [open]);

  const picked = useMemo(() => new Set(selected), [selected]);
  const shown = useMemo(() => {
    const needle = q.trim().toLowerCase();
    return needle ? people.filter((p) => p.name.toLowerCase().includes(needle) || p.sub.toLowerCase().includes(needle)) : people;
  }, [people, q]);
  const groups = useMemo(() => {
    const m = new Map<string, Person[]>();
    for (const p of shown) {
      const k = p.role || "Other";
      (m.get(k) ?? m.set(k, []).get(k)!).push(p);
    }
    return [...m.entries()].sort(([a], [b]) => a.localeCompare(b));
  }, [shown]);

  const setMany = (ids: string[], on: boolean) => {
    const next = new Set(picked);
    for (const id of ids) { if (on) next.add(id); else next.delete(id); }
    onChange([...next]);
  };
  const toggle = (id: string) => setMany([id], !picked.has(id));
  const allShownIds = shown.map((p) => p.id);
  const allShownPicked = allShownIds.length > 0 && allShownIds.every((id) => picked.has(id));

  return (
    <div ref={ref}>
      <p className="text-[11px] text-muted-foreground mb-1.5">{label}</p>
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        className="glass-input w-full min-h-[2.1rem] rounded-md px-2 py-1 text-left text-xs flex flex-wrap items-center gap-1"
      >
        {selected.length === 0 ? (
          <span className="text-muted-foreground">{emptyText}</span>
        ) : selected.length > 4 ? (
          <span className="rounded bg-amber-500/15 px-1.5 py-0.5 text-amber-200">{selected.length} people picked</span>
        ) : (
          selected.map((id) => (
            <span key={id} className="inline-flex items-center gap-1 rounded bg-amber-500/15 px-1.5 py-0.5 text-amber-200">
              {nameOf(id)}
              <span
                role="button"
                tabIndex={0}
                aria-label={`Remove ${nameOf(id)}`}
                onClick={(e) => { e.stopPropagation(); toggle(id); }}
                onKeyDown={(e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); e.stopPropagation(); toggle(id); } }}
                className="opacity-70 hover:opacity-100"
              >
                <X className="h-3 w-3" />
              </span>
            </span>
          ))
        )}
        <ChevronDown className="ml-auto h-3.5 w-3.5 text-muted-foreground" />
      </button>
      {open && (
        // In the flow, not absolute: the table's panel scrolls and would clip a popup.
        <div className="mt-1 w-full rounded-md border border-white/10 bg-slate-900 shadow-xl">
          <div className="flex items-center gap-1.5 border-b border-white/10 px-2 py-1.5">
            <Search className="h-3.5 w-3.5 text-muted-foreground" />
            <input autoFocus value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search name or role" className="w-full bg-transparent text-xs outline-none" />
          </div>
          <div className="flex flex-wrap items-center gap-2 border-b border-white/10 px-3 py-1.5 text-[11px]">
            <label className="inline-flex cursor-pointer items-center gap-1.5 font-semibold text-slate-200">
              <input type="checkbox" checked={allShownPicked} onChange={() => setMany(allShownIds, !allShownPicked)} className="accent-amber-500" />
              Select all{q.trim() ? " shown" : ""} ({allShownIds.length})
            </label>
            {selected.length > 0 && (
              <button type="button" onClick={() => onChange([])} className="text-muted-foreground hover:text-slate-200">Clear ({selected.length})</button>
            )}
          </div>
          <div className="max-h-72 overflow-y-auto py-1 text-xs">
            {groups.length === 0 && <p className="px-3 py-2 text-muted-foreground">No one matches.</p>}
            {groups.map(([group, members]) => {
              const ids = members.map((m) => m.id);
              const n = ids.filter((id) => picked.has(id)).length;
              return (
                <div key={group}>
                  {/* One group only: Select all above already does what its header would. */}
                  {groups.length > 1 && <label className="sticky top-0 z-10 flex cursor-pointer items-center gap-2 bg-slate-800/95 px-3 py-1 text-[11px] font-semibold uppercase tracking-wide text-slate-300">
                    <input
                      type="checkbox"
                      checked={n === ids.length}
                      ref={(el) => { if (el) el.indeterminate = n > 0 && n < ids.length; }}
                      onChange={() => setMany(ids, n !== ids.length)}
                      className="accent-amber-500"
                    />
                    {group}
                    <span className="ml-auto font-normal normal-case text-muted-foreground">{n ? `${n} / ` : ""}{ids.length}</span>
                  </label>}
                  {members.map((p) => (
                    <label key={p.id} className="flex cursor-pointer items-center gap-2 py-1.5 pl-7 pr-3 hover:bg-white/5">
                      <input type="checkbox" checked={picked.has(p.id)} onChange={() => toggle(p.id)} className="accent-amber-500" />
                      <span className="flex-1 min-w-0 truncate">{p.name}</span>
                    </label>
                  ))}
                </div>
              );
            })}
          </div>
        </div>
      )}
    </div>
  );
}
