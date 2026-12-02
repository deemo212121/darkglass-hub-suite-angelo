/**
 * Payroll period locks (migration 0469): each pay period's declared cutoff —
 * the Central Time date and time after which nothing in that period can
 * change. Admin sets / moves / reopens them (Admin → Payroll Locks);
 * Accounting sees the countdown and goes view-only once a period locks.
 * The database enforces it (enforce_payroll_lock), so this file only reads
 * and manages the locks themselves.
 */
import { supabase } from "@/lib/supabase/client";

export const PAYROLL_LOCK_TZ = "America/Chicago";

/** What a reopen can be limited to (migration 0485). Order = the form's order. */
export const PAYROLL_LOCK_AREAS = [
  { key: "timecard", label: "Timecard & attendance", hint: "Hours, punches, time corrections, attendance notes" },
  { key: "taxes", label: "Taxes", hint: "Tax lines" },
  { key: "custom_lines", label: "Custom lines", hint: "Includables, reimbursements, deductions, manual pay, counts, Hourly + OT" },
  { key: "adjustments", label: "Adjustments", hint: "PH / US Office reimbursements and deductions" },
  { key: "review", label: "Review / Done", hint: "Done marks, breakdowns, notes to the employee" },
  { key: "mileage", label: "Mileage", hint: "Daily mileage and mileage entries" },
  { key: "pto", label: "PTO", hint: "PTO requests in the period" },
  { key: "rates", label: "Pay rates", hint: "Rate changes dated in (or before) the period" },
  { key: "paystubs", label: "Paystubs", hint: "Upload, confirm, withdraw, replace" },
] as const;
export type PayrollLockArea = (typeof PAYROLL_LOCK_AREAS)[number]["key"];
export const payrollLockAreaLabel = (key: string) => PAYROLL_LOCK_AREAS.find((a) => a.key === key)?.label ?? key;

/** Who / what a reopen covers. An empty list means "all". */
export interface ReopenScope {
  areas: PayrollLockArea[];
  /** Staff who may make the changes (profile ids). */
  editors: string[];
  /** Employees whose payroll is reopened (profile ids). */
  employees: string[];
}
export const EMPTY_REOPEN_SCOPE: ReopenScope = { areas: [], editors: [], employees: [] };
const isScopeScoped = (s: ReopenScope) => s.areas.length > 0 || s.editors.length > 0 || s.employees.length > 0;
/** Is the reopen limited at all (to some areas, editors or employees)? */
export const isScopedReopen = (scope: ReopenScope) => isScopeScoped(scope);

type ScopeColumns = { reopen_areas?: string[] | null; reopen_editors?: string[] | null; reopen_employees?: string[] | null };
const scopeOf = (r: ScopeColumns): ReopenScope => ({
  areas: (r.reopen_areas ?? []) as PayrollLockArea[],
  editors: r.reopen_editors ?? [],
  employees: r.reopen_employees ?? [],
});

export interface PayrollPeriodLock {
  id: string;
  periodStart: string;
  periodEnd: string;
  /** ISO timestamp (UTC). */
  lockAt: string;
  reopenedUntil: string | null;
  reopenReason: string | null;
  /** What the current reopen is limited to (all lists empty = everything). */
  reopenScope: ReopenScope;
  updatedByName: string | null;
  updatedAt: string;
}

export interface PayrollPeriodLockHistory {
  id: string;
  periodStart: string;
  periodEnd: string;
  /** "extended" needs migration 0491; before it, an extension logs as "reopened". */
  action: "set" | "moved" | "reopened" | "extended" | "relocked" | "removed";
  lockAt: string | null;
  reopenedUntil: string | null;
  reason: string | null;
  scope: ReopenScope;
  byName: string | null;
  at: string;
}

type LockRow = {
  id: string;
  period_start: string;
  period_end: string;
  lock_at: string;
  reopened_until: string | null;
  reopen_reason: string | null;
  updated_by_name: string | null;
  updated_at: string;
} & ScopeColumns;

const fromRow = (r: LockRow): PayrollPeriodLock => ({
  id: r.id,
  periodStart: r.period_start,
  periodEnd: r.period_end,
  lockAt: r.lock_at,
  reopenedUntil: r.reopened_until,
  reopenReason: r.reopen_reason,
  reopenScope: scopeOf(r),
  updatedByName: r.updated_by_name,
  updatedAt: r.updated_at,
});

// "*" so this still reads before migration 0485 adds the reopen_* columns.
const COLUMNS = "*";

/** Missing table (0469 not run yet) — callers treat it as "no locks". */
const isMissingTable = (message: string) => /payroll_period_lock|relation .* does not exist|schema cache/i.test(message);

export async function getPayrollPeriodLocks(): Promise<PayrollPeriodLock[]> {
  const { data, error } = await supabase.from("payroll_period_locks").select(COLUMNS).order("period_start", { ascending: false });
  if (error) {
    if (isMissingTable(error.message)) return [];
    throw new Error(error.message);
  }
  return ((data ?? []) as LockRow[]).map(fromRow);
}

export async function getPayrollPeriodLock(periodStart: string, periodEnd: string): Promise<PayrollPeriodLock | null> {
  const { data, error } = await supabase
    .from("payroll_period_locks")
    .select(COLUMNS)
    .eq("period_start", periodStart)
    .eq("period_end", periodEnd)
    .maybeSingle();
  if (error) {
    if (isMissingTable(error.message)) return null;
    throw new Error(error.message);
  }
  return data ? fromRow(data as LockRow) : null;
}

/** Sets (or moves) a period's cutoff. `lockAt` is an ISO timestamp. */
export async function setPayrollPeriodLock(companyId: string, periodStart: string, periodEnd: string, lockAt: string): Promise<void> {
  const { error } = await supabase
    .from("payroll_period_locks")
    .upsert(
      { company_id: companyId, period_start: periodStart, period_end: periodEnd, lock_at: lockAt, reopened_until: null, reopen_reason: null },
      { onConflict: "company_id,period_start,period_end" },
    );
  if (error) throw new Error(error.message);
}

/**
 * Reopens a locked period until `until` (ISO); it locks again by itself then.
 * `scope` limits it to some areas / editors / employees (empty = all).
 */
export async function reopenPayrollPeriod(id: string, until: string, reason: string, scope: ReopenScope = EMPTY_REOPEN_SCOPE): Promise<void> {
  const base = { reopened_until: until, reopen_reason: reason.trim() };
  const { error } = await supabase
    .from("payroll_period_locks")
    .update({
      ...base,
      reopen_areas: scope.areas.length ? scope.areas : null,
      reopen_editors: scope.editors.length ? scope.editors : null,
      reopen_employees: scope.employees.length ? scope.employees : null,
    })
    .eq("id", id);
  if (!error) return;
  if (/reopen_(areas|editors|employees)/.test(error.message)) {
    // 0485 not run yet: a plain reopen still works, a limited one can't.
    if (isScopeScoped(scope)) throw new Error("Choosing areas or people needs migration 0485 — run it in the Supabase SQL Editor first.");
    const retry = await supabase.from("payroll_period_locks").update(base).eq("id", id);
    if (retry.error) throw new Error(retry.error.message);
    return;
  }
  throw new Error(error.message);
}

/** `untilIso` pushed later by `minutes` — the new end of an extended reopen. */
export function extendedUntil(untilIso: string, minutes: number): string {
  return new Date(Date.parse(untilIso) + minutes * 60_000).toISOString();
}

/**
 * Extends a running reopen to `until` (ISO). Only the end time changes —
 * reason, areas, editors and employees stay as they are.
 */
export async function extendPayrollPeriodReopen(id: string, until: string): Promise<void> {
  const { error } = await supabase.from("payroll_period_locks").update({ reopened_until: until }).eq("id", id);
  if (error) throw new Error(error.message);
}

/** Ends a reopening early. */
export async function relockPayrollPeriod(id: string): Promise<void> {
  const { error } = await supabase.from("payroll_period_locks").update({ reopened_until: null, reopen_reason: null }).eq("id", id);
  if (error) throw new Error(error.message);
}

export async function deletePayrollPeriodLock(id: string): Promise<void> {
  const { error } = await supabase.from("payroll_period_locks").delete().eq("id", id);
  if (error) throw new Error(error.message);
}

export async function getPayrollPeriodLockHistory(limit = 100): Promise<PayrollPeriodLockHistory[]> {
  const { data, error } = await supabase
    .from("payroll_period_lock_history")
    .select("*")
    .order("at", { ascending: false })
    .limit(limit);
  if (error) {
    if (isMissingTable(error.message)) return [];
    throw new Error(error.message);
  }
  return ((data ?? []) as ({ id: string; period_start: string; period_end: string; action: PayrollPeriodLockHistory["action"]; lock_at: string | null; reopened_until: string | null; reason: string | null; by_name: string | null; at: string } & ScopeColumns)[]).map((r) => ({
    id: r.id,
    periodStart: r.period_start,
    periodEnd: r.period_end,
    action: r.action,
    lockAt: r.lock_at,
    reopenedUntil: r.reopened_until,
    reason: r.reason,
    scope: scopeOf(r),
    byName: r.by_name,
    at: r.at,
  }));
}

// ── State ────────────────────────────────────────────────────────────────

export type LockState =
  | { kind: "none" }
  | { kind: "scheduled"; lockAt: string }
  | { kind: "locked"; lockAt: string }
  | { kind: "reopened"; lockAt: string; until: string; reason: string | null; scope: ReopenScope };

export function lockStateOf(lock: PayrollPeriodLock | null | undefined, now: Date = new Date()): LockState {
  if (!lock) return { kind: "none" };
  const t = now.getTime();
  if (Date.parse(lock.lockAt) > t) return { kind: "scheduled", lockAt: lock.lockAt };
  if (lock.reopenedUntil && Date.parse(lock.reopenedUntil) > t) return { kind: "reopened", lockAt: lock.lockAt, until: lock.reopenedUntil, reason: lock.reopenReason, scope: lock.reopenScope ?? EMPTY_REOPEN_SCOPE };
  return { kind: "locked", lockAt: lock.lockAt };
}

export const isLockedNow = (lock: PayrollPeriodLock | null | undefined, now?: Date) => lockStateOf(lock, now).kind === "locked";

/**
 * Locked for this editor (and employee, when given)? True past the cutoff
 * unless reopened for them. An area-limited reopen counts as open here —
 * the database refuses the areas that aren't reopened, with a message
 * naming the ones that are.
 */
export function isLockedFor(lock: PayrollPeriodLock | null | undefined, who: { editorId: string | null; employeeId?: string | null }, now?: Date): boolean {
  const st = lockStateOf(lock, now);
  if (st.kind === "locked") return true;
  if (st.kind !== "reopened") return false;
  const { editors, employees } = st.scope;
  if (editors.length && !(who.editorId && editors.includes(who.editorId))) return true;
  if (who.employeeId !== undefined && employees.length && !(who.employeeId && employees.includes(who.employeeId))) return true;
  return false;
}

/** The database's lock message (enforce_payroll_lock) — show it as is. */
export const isPayrollLockedError = (message: string | null | undefined) => /is locked \(cutoff passed/i.test(message ?? "");

// ── Central Time ─────────────────────────────────────────────────────────

/** Minutes Central Time is ahead of UTC at that instant (−300 CDT, −360 CST). */
function chicagoOffsetMinutes(at: Date): number {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: PAYROLL_LOCK_TZ,
    hourCycle: "h23",
    year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit",
  }).formatToParts(at);
  const get = (t: string) => Number(parts.find((p) => p.type === t)?.value);
  const asUtc = Date.UTC(get("year"), get("month") - 1, get("day"), get("hour"), get("minute"), get("second"));
  return Math.round((asUtc - at.getTime()) / 60_000);
}

/** "YYYY-MM-DDTHH:mm" read as Central Time → ISO (UTC). */
export function centralLocalToISO(local: string): string {
  const [d, t = "00:00"] = local.split("T");
  const [y, m, day] = d.split("-").map(Number);
  const [hh, mm] = t.split(":").map(Number);
  const guess = Date.UTC(y, m - 1, day, hh, mm);
  // Two passes settle the offset across a daylight-saving change.
  let utc = guess - chicagoOffsetMinutes(new Date(guess)) * 60_000;
  utc = guess - chicagoOffsetMinutes(new Date(utc)) * 60_000;
  return new Date(utc).toISOString();
}

/** ISO → "YYYY-MM-DDTHH:mm" in Central Time (for a datetime-local input). */
export function isoToCentralLocal(iso: string): string {
  const at = new Date(iso);
  const shifted = new Date(at.getTime() + chicagoOffsetMinutes(at) * 60_000);
  return shifted.toISOString().slice(0, 16);
}

/** "Tue, Nov 24, 2026, 5:00 PM CST" */
export function formatCentral(iso: string): string {
  return new Date(iso).toLocaleString("en-US", {
    timeZone: PAYROLL_LOCK_TZ,
    weekday: "short", month: "short", day: "numeric", year: "numeric",
    hour: "numeric", minute: "2-digit", timeZoneName: "short",
  });
}

/** "2d 4h", "3h 12m", "8m" until `iso`. */
export function timeLeft(iso: string, now: Date = new Date()): string {
  const ms = Math.max(Date.parse(iso) - now.getTime(), 0);
  const mins = Math.floor(ms / 60_000);
  const d = Math.floor(mins / 1440), h = Math.floor((mins % 1440) / 60), m = mins % 60;
  return d > 0 ? `${d}d ${h}h` : h > 0 ? `${h}h ${m}m` : `${m}m`;
}
