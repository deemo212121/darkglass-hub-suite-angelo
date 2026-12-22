/**
 * Accounting → Expenses → Other Expenses: a branch's own costs, one row per
 * bill (migrations 0444 / 0445). The categories are Accounting's branch
 * sheet columns (lib/branchExpenses.ts): Lease … Operation, then Tech / US
 * Office / PH Office Payroll. Same look as the Flash Tech tab: date range,
 * category filter, summary cards (TOTAL, EXP TOTAL, Payroll Total), Spend by
 * branch (export = the sheet's columns), then the bills. Accounting, Admin
 * and Super Admin add, edit and delete.
 *
 * Flash Tech → Other Expenses (company expenses from the bank accounts) is
 * merged in, one row per branch × month × category like the bills (open a row
 * to see its entries). Entries already in a bill here aren't added again
 * (lib/overallOtherExpenses.ts). They're read live, never copied — adding and
 * editing them stays on their own tab. The duplicate check at the top runs by
 * itself when the page opens (lib/overallDuplicates.ts).
 */
import { Fragment, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { ChevronDown, ChevronLeft, ChevronRight, ChevronUp, Clock, RefreshCw, AlertTriangle, Download, FileSpreadsheet, Landmark, Loader2, Paperclip, Pencil, Receipt, Trash2, TrendingUp, Users, Wallet, X } from "lucide-react";
import { useAuth } from "@/lib/auth";
import { normalizeRole } from "@/lib/roleLabels";
import { addDaysISO, localISODate, todayISO } from "@/lib/localDate";
import { payPeriodContaining } from "@/lib/payPeriods";
import { LOCATIONS_DATA } from "@/lib/zipCoverage";
import { deleteExpenseReceiptFile, uploadExpenseReceipt } from "@/lib/firebase/storage";
import { ReceiptLightbox, isPdfReceipt } from "@/components/ReceiptLightbox";
import { CarIqImportModal } from "@/components/CarIqImportModal";
import { ExpenseRecordsSyncModal, newSyncedBills } from "@/components/ExpenseRecordsSyncModal";
import { autoSyncExpenseRecords, type AutoSyncResult } from "@/lib/supabase/expenseRecordSync";
import { autoSyncDailyMileage, type MileageSyncResult } from "@/lib/supabase/mileageExpenseSync";
import { autoSyncPayroll, type PayrollSyncResult } from "@/lib/supabase/payrollExpenseSync";
import { TicketColumnFilter } from "@/components/TicketColumnFilter";
import { DateModeBar } from "@/components/DateModeBar";
import { getCompanyExpenses, isSelfFiledExpense } from "@/lib/supabase/expenses";
import { getCompanyUsers } from "@/lib/supabase/users";
import { PAYROLL_FILL_CATEGORIES, buildPayrollFill, payrollBillLine, payrollNote } from "@/lib/branchPayroll";
import { getPayrollPays } from "@/lib/supabase/branchPayroll";
import { lineBranchOf, splitByBranch } from "@/components/CompanyExpensesPanel";
import { CarIqStrip } from "@/components/CarIqStrip";
import { RequestChangesNotice } from "@/components/RequestChangesNotice";
import { DuplicateCheckLine } from "@/components/DuplicateCheckLine";
import { findDuplicates, rootOfKeys, type DuplicateItem, type OpenAt, type OpenedPair } from "@/lib/overallDuplicates";
import { entryKey, takeOutRemoved, type RemovedLine } from "@/lib/overallRemoved";
import { addOverallRemoved, getOverallRemoved, putBackOverallRemoved } from "@/lib/supabase/overallRemoved";
import { checkCarIqInvoices, checkWhereTheyWorked, compareCarIq, isCarIqPayment, moveTripSwipes, swipesWithoutPosted, whereTheyWorked, type PlacedBill, type PlacedLine } from "@/lib/carIqOverall";
import type { TechTrip } from "@/lib/carIqBranch";
import { getFlashTechTripPlaces } from "@/lib/supabase/flashTechTrips";
import { branchLabel, sameBranch, uniqueBranches } from "@/lib/branchName";
import { COMPANY_BRANCH, type CompanyExpense } from "@/lib/companyExpenses";
import { getCompanyExpenseRows, setCompanyExpenseOverallDecision } from "@/lib/supabase/companyExpenses";
import { billsBetween, byBranchOrder, inTotal, otherExpenseRows, overallBranchOf, placeOtherExpenses, type BankEntry, type ListRow, type OverallStatus } from "@/lib/overallOtherExpenses";
import type { ProfileRow } from "@/lib/supabase/users";
import { AUTO_FILL_CATEGORIES, autoFillNote, buildAutoFill, matchBranch, toBillLine, usedRecordIds, withoutPendingText, type AutoFillLine, type AutoFillRecord } from "@/lib/branchAutoFill";
import {
  ALL_BRANCH_EXPENSE_CATEGORIES,
  BRANCH_EXPENSE_CATEGORIES,
  BRANCH_EXPENSE_LABEL,
  BRANCH_EXPENSE_PROVIDERS,
  LEGACY_BRANCH_EXPENSE_CATEGORIES,
  MERGED_OTHER_EXPENSES,
  PAYROLL_CATEGORIES,
  branchExpenseCategoryText,
  buildBranchReport,
  type BranchExpense,
  type BranchExpenseCategory,
  type BranchExpenseFile,
  type BranchExpenseLine,
} from "@/lib/branchExpenses";
import {
  addBranchExpense,
  deleteBranchExpense,
  getBranchExpenses,
  setBranchExpenseReceipts,
  updateBranchExpense,
  type BranchExpenseInput,
} from "@/lib/supabase/branchExpenses";

const EDIT_ROLES = new Set(["FINANCE", "ACCOUNTING_MANAGER", "ADMIN", "SUPERADMIN", "SUPERSUPERADMIN"]);

/** Each category's color — its bar segment and legend / pill dot. Sheet order. */
const CAT_COLOR: Record<BranchExpenseCategory, string> = {
  lease: "bg-sky-400",
  auto_insurance: "bg-indigo-400",
  internet: "bg-emerald-400",
  utility: "bg-amber-400",
  travel_lodging: "bg-violet-400",
  food: "bg-orange-400",
  rental_car: "bg-rose-400",
  cariq_transactions: "bg-blue-400",
  cariq_mileage: "bg-sky-200",
  non_cariq_mileage: "bg-purple-300",
  gas: "bg-yellow-300",
  equipment_supplies: "bg-teal-400",
  field_equipment: "bg-green-300",
  operation: "bg-cyan-400",
  tech_payroll: "bg-fuchsia-400",
  us_office_payroll: "bg-pink-400",
  ph_office_payroll: "bg-lime-400",
  phone: "bg-red-400",
  other: "bg-slate-400",
  other_expenses: "bg-amber-600",
};

/** The category filter: one category, every non-payroll expense, every payroll, or all. */
type CategoryFilter = BranchExpenseCategory | "all" | "expenses" | "payroll";
const matchesCategory = (c: BranchExpenseCategory, f: CategoryFilter) =>
  f === "all" ? true : f === "payroll" ? PAYROLL_CATEGORIES.has(c) : f === "expenses" ? !PAYROLL_CATEGORIES.has(c) : c === f;

const EXPENSE_CATS = BRANCH_EXPENSE_CATEGORIES.filter((c) => !PAYROLL_CATEGORIES.has(c));
const PAYROLL_CATS = BRANCH_EXPENSE_CATEGORIES.filter((c) => PAYROLL_CATEGORIES.has(c));

/** Summary card colors. */
const CARD_TONE = {
  violet: { chip: "bg-violet-500/15 text-violet-300", text: "text-white", bar: "bg-violet-400/70", border: "border-violet-500/20" },
  sky: { chip: "bg-sky-500/15 text-sky-300", text: "text-sky-300", bar: "bg-sky-400/70", border: "border-sky-500/20" },
  amber: { chip: "bg-amber-500/15 text-amber-300", text: "text-amber-300", bar: "bg-amber-400/70", border: "border-amber-500/20" },
  fuchsia: { chip: "bg-fuchsia-500/15 text-fuchsia-300", text: "text-fuchsia-300", bar: "bg-fuchsia-400/70", border: "border-fuchsia-500/20" },
  emerald: { chip: "bg-emerald-500/15 text-emerald-300", text: "text-emerald-300", bar: "bg-emerald-400/70", border: "border-emerald-500/20" },
} as const;

/** Sortable columns in a bill's transaction list. */
type TxSortKey = "date" | "driver" | "vehicle" | "service" | "merchant" | "address" | "amount";
const TX_SORT: Record<TxSortKey, (a: BranchExpenseLine, b: BranchExpenseLine) => number> = {
  date: (a, b) => `${a.date} ${a.time}`.localeCompare(`${b.date} ${b.time}`),
  driver: (a, b) => a.driver.localeCompare(b.driver),
  vehicle: (a, b) => (a.vehicle || "").localeCompare(b.vehicle || ""),
  service: (a, b) => (a.service || "").localeCompare(b.service || ""),
  merchant: (a, b) => (a.merchant || "").localeCompare(b.merchant || ""),
  address: (a, b) => (a.address || "").localeCompare(b.address || ""),
  amount: (a, b) => (Number(a.amount) || 0) - (Number(b.amount) || 0),
};

const fmtMoney = (n: number) => `${n < 0 ? "-" : ""}$${Math.abs(n).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const fmtDay = (iso: string | null) => {
  if (!iso) return "";
  const d = new Date(`${iso.slice(0, 10)}T00:00:00`);
  return isNaN(d.getTime()) ? iso : d.toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" });
};

/** "2026-11" for a date. */
const monthKey = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`;
/** "2026-11" → first and last day. */
function monthBounds(ym: string): { from: string; to: string } {
  const [y, m] = ym.split("-").map(Number);
  return { from: localISODate(new Date(y, m - 1, 1)), to: localISODate(new Date(y, m, 0)) };
}
/** "2026-11" + 1 → "2026-12". */
function shiftMonth(ym: string, n: number): string {
  const [y, m] = ym.split("-").map(Number);
  return monthKey(new Date(y, m - 1 + n, 1));
}
/** "2026-11" → "November 2026". */
const monthLabel = (ym: string) => {
  const [y, m] = ym.split("-").map(Number);
  return new Date(y, m - 1, 1).toLocaleDateString("en-US", { month: "long", year: "numeric" });
};
/** The month when [from, to] is exactly one whole month, else null. */
function monthOfRange(from: string, to: string): string | null {
  if (!from || !to) return null;
  const ym = from.slice(0, 7);
  const b = monthBounds(ym);
  return b.from === from && b.to === to ? ym : null;
}

/** A picture (shown as a thumbnail) — Firebase download links keep the file name before "?". */
const isImageFile = (url: string) => /.(png|jpe?g|gif|webp|bmp|heic)$/i.test(decodeURIComponent(url.split("?")[0]));

/** Every branch the company has (US, PH, Mexico), A–Z — the form's branch suggestions. */
const KNOWN_BRANCHES = Array.from(new Set(LOCATIONS_DATA.map((l) => l.location).filter(Boolean))).sort((a, b) => a.localeCompare(b));
/** A trip's destination or a profile's branch → our branch ("Columbus, GA" → "Columbus"). null = not one of ours. */
const knownBranchOf = (name: string) => { const b = overallBranchOf(name); return b !== COMPANY_BRANCH ? b : matchBranch(name, KNOWN_BRANCHES); };
/** A bill with its Car IQ swipes where the drivers were working (moveTripSwipes); any other row has none of these. */
const placed = (e: BranchExpense) => e as PlacedBill;
const oneOrCount = (branches: string[]) => (branches.length === 1 ? branches[0] : `${branches.length} branches`);


function downloadCsv(name: string, header: string[], rows: (string | number)[][]) {
  const q = (v: string | number) => `"${String(v).replace(/"/g, '""')}"`;
  const csv = [header, ...rows].map((r) => r.map(q).join(",")).join("\n");
  const el = document.createElement("a");
  el.href = "data:text/csv;charset=utf-8," + encodeURIComponent(String.fromCharCode(0xfeff) + csv);
  el.download = name;
  el.style.display = "none";
  document.body.appendChild(el);
  el.click();
  document.body.removeChild(el);
}

export function OtherExpensesPage({ onEditRecord, onOpenSource, shown = true }: {
  /** Needs fixing → Edit: open the record in Expense Records (Expenses module switches tab). */
  onEditRecord?: (id: string, tab: "flashTech" | "employeeRequests") => void;
  /** Duplicates → Open: go to where the item comes from (a bill of this page opens here). */
  onOpenSource?: (at: OpenAt, pair: OpenedPair) => void;
  /** false = kept as it is in the background while something opened from here is looked at. Back = refreshed. */
  shown?: boolean;
} = {}) {
  const { companyId, role, extraRoles } = useAuth();
  const canEdit = [role, ...(extraRoles ?? [])].some((r) => r && EDIT_ROLES.has(normalizeRole(r)));

  const [rows, setRows] = useState<BranchExpense[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  /** Flash Tech → Other Expenses lines (bank accounts), merged into the list below. null = loading. */
  const [bankRows, setBankRows] = useState<CompanyExpense[] | null>(null);
  const [bankError, setBankError] = useState<string | null>(null);
  /** Only to split an expense with a breakdown by its drivers' branches. */
  const [people, setPeople] = useState<ProfileRow[]>([]);
  /** The list shows the Other Expenses entries that are already in a bill, instead of what's in the total. */
  const [showCounted, setShowCounted] = useState(false);
  const listRef = useRef<HTMLDivElement>(null);
  const [decidingId, setDecidingId] = useState<string | null>(null);
  /** Duplicates taken out of the total by hand (null = still loading). */
  const [removed, setRemoved] = useState<RemovedLine[] | null>(null);
  const [removedError, setRemovedError] = useState(false);
  /** Flash Tech Calendar trips (null = still loading): fuel bought on a trip is shown under the trip's branch. */
  const [trips, setTrips] = useState<TechTrip[] | null>(null);
  const [tripsError, setTripsError] = useState(false);
  /** The list's sections: by category (the branch sheet's columns) or by branch; each opened / closed by hand. */
  const [groupBy, setGroupBy] = useState<"category" | "branch">("category");
  const [sectionOpen, setSectionOpen] = useState<Record<string, boolean>>({});
  // Opens on this month — the branch sheet is one block per month.
  const [dateFrom, setDateFrom] = useState(() => monthBounds(monthKey(new Date())).from);
  const [dateTo, setDateTo] = useState(() => monthBounds(monthKey(new Date())).to);
  /** "Custom dates" — the From / To boxes instead of the month picker. */
  const [customDates, setCustomDates] = useState(false);
  const [category, setCategory] = useState<CategoryFilter>("all");
  const [branch, setBranch] = useState("");
  const [search, setSearch] = useState("");
  /** Spend by branch order: biggest spend first, or A → Z (same as Flash Tech). */
  const [branchSort, setBranchSort] = useState<"amount" | "name">("amount");
  const [form, setForm] = useState<{ editing: BranchExpense | null } | null>(null);
  const [importing, setImporting] = useState(false);
  /** "What's new" (the automatic Expense Records sync). */
  /** Which sync window is open: Synced (bills) or Needs fixing (can't place / typed by hand). */
  const [syncView, setSyncView] = useState<"synced" | "fix" | null>(null);
  const [autoSyncing, setAutoSyncing] = useState(false);
  const [syncResult, setSyncResult] = useState<AutoSyncResult | null>(null);
  /** Daily Mileage (approved trips) → CarIQ / NON CarIQ Mileage Reimbursement bills. */
  const [mileageResult, setMileageResult] = useState<MileageSyncResult | null>(null);
  /** Payroll runs → Tech / US Office / PH Office Payroll bills, one per branch per cut-off. */
  const [payrollResult, setPayrollResult] = useState<PayrollSyncResult | null>(null);
  const [syncError, setSyncError] = useState<string | null>(null);
  /** This viewer's last look at What's new (this browser) — default: the last 7 days count as new. */
  const [seenAt, setSeenAt] = useState<string>(() => {
    try { const v = localStorage.getItem(WHATS_NEW_SEEN_KEY); if (v) return v; } catch { /* no storage */ }
    return new Date(Date.now() - 7 * 86400000).toISOString();
  });
  const [deletingId, setDeletingId] = useState<string | null>(null);
  /** Branch Bills funnel filters: column key → picked values. */
  const [colFilters, setColFilters] = useState<Record<string, Set<string>>>({});
  const [preview, setPreview] = useState<{ url: string; urls: string[] } | null>(null);
  /** Bills opened to show their transactions (click the branch). */
  const [openIds, setOpenIds] = useState<Set<string>>(() => new Set());
  const toggleOpen = (id: string) =>
    setOpenIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id); else next.add(id);
      return next;
    });

  /** Per opened bill: the driver chip picked (shows only their transactions) and the column sort. */
  const [txView, setTxView] = useState<Record<string, { driver: string | null; sort: TxSortKey; dir: "asc" | "desc" }>>({});
  const viewOf = (id: string) => txView[id] ?? { driver: null, sort: "date" as TxSortKey, dir: "asc" as const };
  const setView = (id: string, patch: Partial<{ driver: string | null; sort: TxSortKey; dir: "asc" | "desc" }>) =>
    setTxView((prev) => ({ ...prev, [id]: { ...viewOf(id), ...patch } }));

  /** A bill's transactions, one per line — so the branch total can be checked swipe by swipe. */
  const renderTransactions = (e: BranchExpense) => {
    const all = e.lineItems;
    const view = viewOf(e.id);
    const picked = view.driver;
    const lines = (picked ? all.filter((l) => l.driver === picked) : all).slice().sort((a, b) => {
      const by = TX_SORT[view.sort](a, b) || `${a.date} ${a.time}`.localeCompare(`${b.date} ${b.time}`);
      return view.dir === "asc" ? by : -by;
    });
    const sum = Math.round(lines.reduce((s, l) => s + (Number(l.amount) || 0), 0) * 100) / 100;
    const allSum = Math.round(all.reduce((s, l) => s + (Number(l.amount) || 0), 0) * 100) / 100;
    const sortHead = (key: TxSortKey, label: string, cls = "px-2") => (
      <th className={`${cls} py-1.5`}>
        <button
          type="button"
          onClick={() => setView(e.id, { sort: key, dir: view.sort === key && view.dir === "asc" ? "desc" : "asc" })}
          className={`inline-flex items-center gap-0.5 uppercase hover:text-slate-200 ${view.sort === key ? "text-blue-300" : ""}`}
        >
          {label}
          {view.sort === key && (view.dir === "asc" ? <ChevronUp className="h-3 w-3" /> : <ChevronDown className="h-3 w-3" />)}
        </button>
      </th>
    );
    const byDriver = new Map<string, { total: number; count: number }>();
    for (const l of all) {
      const d = byDriver.get(l.driver) ?? { total: 0, count: 0 };
      d.total += Number(l.amount) || 0;
      d.count++;
      byDriver.set(l.driver, d);
    }
    const drivers = Array.from(byDriver, ([name, v]) => ({ name, ...v })).sort((a, b) => b.total - a.total);
    // Car IQ swipes vs Expense Records pulled by Auto-fill — same table, fitting headings; empty columns hidden.
    const fromRecords = all.some((l) => l.sourceId);
    const showTime = all.some((l) => l.time);
    const showVehicle = all.some((l) => l.vehicle);
    const word = fromRecords ? "record" : "transaction";
    return (
      <div className="rounded-md border border-white/10 bg-slate-900/70">
        <div className="flex flex-wrap items-center gap-2 border-b border-white/10 px-3 py-2">
          <span className="text-xs font-semibold text-white">{e.branch} · {all.length} {word}{all.length === 1 ? "" : "s"}{fromRecords ? " from Expense Records" : ""}</span>
          <span className="text-[11px] text-slate-400">by {fromRecords ? "employee" : "driver"}:</span>
          {drivers.map((d) => {
            const on = picked === d.name;
            return (
              <button
                key={d.name}
                type="button"
                onClick={() => setView(e.id, { driver: on ? null : d.name })}
                aria-pressed={on}
                title={on ? "Show everyone" : `Show only ${d.name}`}
                className={`rounded border px-1.5 py-0.5 text-[11px] transition ${on ? "border-blue-400 bg-blue-500/20 text-white" : "border-white/10 bg-white/5 text-slate-200 hover:border-blue-400/60 hover:bg-white/10"}`}
              >
                {d.name} <span className="font-mono text-slate-300">{fmtMoney(d.total)}</span> <span className="text-slate-500">({d.count})</span>
              </button>
            );
          })}
          {picked && (
            <button type="button" onClick={() => setView(e.id, { driver: null })} className="text-[11px] font-semibold text-blue-300 hover:underline">
              Show all
            </button>
          )}
        </div>
        <div className="max-h-[360px] overflow-auto">
          <table className="w-full text-[11px]">
            <thead className="sticky top-0 bg-slate-900">
              <tr className="text-left text-[10px] font-semibold uppercase text-slate-500">
                <th className="px-3 py-1.5">#</th>
                {sortHead("date", "Date")}
                {showTime && <th className="px-2 py-1.5">Time</th>}
                {sortHead("driver", fromRecords ? "Employee" : "Driver")}
                {showVehicle && sortHead("vehicle", "Vehicle")}
                {sortHead("service", "Type")}
                {sortHead("merchant", fromRecords ? "Description" : "Station")}
                {sortHead("address", fromRecords ? "Where / dates" : "Address")}
                {sortHead("amount", "Amount", "px-3 text-right")}
              </tr>
            </thead>
            <tbody>
              {lines.map((l, i) => (
                <tr key={i} className="border-t border-white/5 hover:bg-white/5">
                  <td className="px-3 py-1 tabular-nums text-slate-500">{i + 1}</td>
                  <td className="whitespace-nowrap px-2 py-1 tabular-nums text-slate-300">
                    {fmtDay(l.date) || "—"}
                    {l.posted && l.posted !== l.date && (
                      <span className="ml-1.5 rounded bg-amber-500/15 px-1.5 py-0.5 text-[10px] font-semibold text-amber-300" title="The day Car IQ posted it — the date its invoice counts it on">
                        posted {l.posted.slice(5, 10).replace("-", "/")} · +{Math.round((Date.parse(l.posted) - Date.parse(l.date)) / 86400000)}d
                      </span>
                    )}
                  </td>
                  {showTime && <td className="whitespace-nowrap px-2 py-1 tabular-nums text-slate-400">{l.time || "—"}</td>}
                  <td className="whitespace-nowrap px-2 py-1 font-medium text-slate-200">
                    {l.driver}
                    {(l as PlacedLine).homeBranch && (
                      <span className="ml-1.5 rounded bg-blue-500/15 px-1.5 py-0.5 text-[10px] font-semibold text-blue-300" title={`On a Flash Tech trip to ${e.branch} that day. The saved bill is under ${(l as PlacedLine).homeBranch}.`}>
                        Flash Tech from {(l as PlacedLine).homeBranch}
                      </span>
                    )}
                  </td>
                  {showVehicle && <td className="max-w-[200px] truncate px-2 py-1 text-slate-400" title={l.vehicle}>{l.vehicle || "—"}</td>}
                  <td className="whitespace-nowrap px-2 py-1 text-slate-400">{l.service || "—"}</td>
                  <td className="max-w-[180px] truncate px-2 py-1 text-slate-300" title={l.merchant}>{l.merchant || "—"}</td>
                  <td className="max-w-[260px] truncate px-2 py-1 text-slate-400" title={l.address}>{l.address || "—"}</td>
                  <td className="whitespace-nowrap px-3 py-1 text-right font-mono text-emerald-300">{fmtMoney(Number(l.amount) || 0)}</td>
                </tr>
              ))}
            </tbody>
            <tfoot className="sticky bottom-0 bg-slate-900">
              <tr className="border-t border-white/10">
                <td colSpan={6 + (showTime ? 1 : 0) + (showVehicle ? 1 : 0)} className="px-3 py-1.5 text-right text-[11px] font-semibold text-slate-300">
                  {picked ? `${picked}: ${lines.length} of ${all.length} ${word}s` : `Total of ${lines.length} ${word}${lines.length === 1 ? "" : "s"}`}
                  {!picked && Math.abs(allSum - e.amount) >= 0.01 && <span className="ml-2 font-normal text-amber-300">(bill amount is {fmtMoney(e.amount)} — it was changed by hand)</span>}
                </td>
                <td className="px-3 py-1.5 text-right font-mono text-xs font-bold text-emerald-400">{fmtMoney(sum)}</td>
              </tr>
            </tfoot>
          </table>
        </div>
      </div>
    );
  };

  const load = useCallback(() => {
    setError(null);
    getBranchExpenses()
      .then((list) => setRows(list.map(withoutPendingText)))
      .catch((e) => { setError(e instanceof Error ? e.message : String(e)); setRows([]); });
  }, []);
  useEffect(() => { if (canEdit) load(); }, [canEdit, load]);
  const peopleOnce = useRef<Promise<void> | null>(null);
  const loadPeople = useCallback(() => (peopleOnce.current ??= getCompanyUsers().then(setPeople).catch(() => { peopleOnce.current = null; })), []);
  useEffect(() => {
    if (!canEdit) return;
    // Both are needed to place a swipe: the trip has the person's id, the swipe only a (shortened) name.
    getFlashTechTripPlaces()
      .then(async (list) => { if (list.length) await loadPeople(); setTrips(list); })
      .catch((e) => { console.error("Flash Tech trips:", e); setTripsError(true); setTrips([]); });
  }, [canEdit, loadPeople]);
  const loadBank = useCallback(async () => {
    try {
      const list = await getCompanyExpenseRows();
      if (list.some((r) => r.breakdown.lines.length)) await loadPeople();
      setBankRows(list);
      setBankError(null);
    } catch (e) {
      setBankRows((prev) => prev ?? []);
      setBankError(e instanceof Error ? e.message : String(e));
    }
  }, [loadPeople]);
  useEffect(() => { if (canEdit) void loadBank(); }, [canEdit, loadBank]);
  const loadRemoved = useCallback(
    () => getOverallRemoved().then((list) => { setRemoved(list); setRemovedError(false); }).catch((e) => { console.error("Removed duplicates:", e); setRemoved((prev) => prev ?? []); setRemovedError(true); }),
    []
  );
  useEffect(() => { if (canEdit) void loadRemoved(); }, [canEdit, loadRemoved]);

  // Expense Records → Branch Bills on its own when the page opens (no more clicking Sync). Only new records are added.
  const runSync = useCallback((apply = false) => {
    setAutoSyncing(true);
    setSyncError(null);
    // Expense Records and Daily Mileage fill different lines, so they run side by side; one failing doesn't stop the other.
    // Changed requests are followed once Accounting has applied the first list (or there was nothing to list).
    let follow = apply;
    try { follow = follow || localStorage.getItem(FOLLOW_REQUESTS_KEY) === "2"; } catch { /* no storage */ }
    // Payroll goes after Daily Mileage: the mileage already in those lines is taken out of the technicians' pay.
    const mileageSync = autoSyncDailyMileage(KNOWN_BRANCHES);
    const payrollSync = mileageSync.catch(() => null).then(() => autoSyncPayroll());
    Promise.allSettled([autoSyncExpenseRecords(KNOWN_BRANCHES, follow), mileageSync, payrollSync])
      .then(([records, mileage, payroll]) => {
        if (records.status === "fulfilled") {
          setSyncResult(records.value);
          if (!records.value.preview) { try { localStorage.setItem(FOLLOW_REQUESTS_KEY, "2"); } catch { /* no storage */ } }
        }
        if (mileage.status === "fulfilled") setMileageResult(mileage.value);
        if (payroll.status === "fulfilled") setPayrollResult(payroll.value);
        const msg = (r: PromiseRejectedResult) => (r.reason instanceof Error ? r.reason.message : String(r.reason));
        const errors = [
          records.status === "rejected" ? `Expense Records: ${msg(records)}` : "",
          mileage.status === "rejected" ? `Daily Mileage: ${msg(mileage)}` : "",
          payroll.status === "rejected" ? `Payroll: ${msg(payroll)}` : "",
        ].filter(Boolean);
        setSyncError(errors.length ? errors.join(" · ") : null);
        if ([records, mileage, payroll].some((r) => r.status === "fulfilled" && r.value.saved)) load();
      })
      .finally(() => setAutoSyncing(false));
  }, [load]);
  const autoSynced = useRef(false);
  useEffect(() => {
    if (!canEdit || autoSynced.current) return;
    autoSynced.current = true;
    runSync();
  }, [canEdit, runSync]);
  // Back from something opened here: it may have been corrected there, so everything is read again behind the list.
  const wasShown = useRef(shown);
  useEffect(() => {
    const back = shown && !wasShown.current;
    wasShown.current = shown;
    if (!back || !canEdit) return;
    load();
    void loadBank();
    void loadRemoved();
    if (!autoSyncing) runSync();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [shown]);
  const whatsNewCount = useMemo(() => newSyncedBills(rows ?? [], seenAt).length, [rows, seenAt]);
  const needsFixing =
    (syncResult ? syncResult.stray.length + syncResult.manual.length + syncResult.byHand.length : 0) + (mileageResult ? mileageResult.stray.length + mileageResult.manual.length : 0);
  const closeWhatsNew = () => {
    const wasSynced = syncView === "synced";
    setSyncView(null);
    if (!wasSynced) return; // only looking at Synced clears its "new" count
    const now = new Date().toISOString();
    setSeenAt(now);
    try { localStorage.setItem(WHATS_NEW_SEEN_KEY, now); } catch { /* no storage */ }
  };

  // Everything below counts these: the saved bills without the duplicates taken out by hand. Forms and syncs use `rows`.
  const kept = useMemo(() => {
    const entries = new Set((bankRows ?? []).filter((r) => r.overallDecision !== "skip").map((r) => r.id));
    return takeOutRemoved(rows ?? [], removed ?? [], (id) => entries.has(id));
  }, [rows, removed, bankRows]);
  const bills: PlacedBill[] = kept.bills;

  // Date range → everything below; category + branch + search → cards, report and list.
  // Car IQ fuel is shown under the branch the driver was working in that day; the saved bills (`rows`) stay as they are,
  // and moving the swipes after the dates are picked means the total can't change.
  const workedAt = useMemo(() => whereTheyWorked(people, trips ?? [], knownBranchOf), [people, trips]);
  const billsInRange = useMemo(() => moveTripSwipes(billsBetween(bills, dateFrom, dateTo), workedAt, bills), [bills, dateFrom, dateTo, workedAt]);
  /** The same bills for their whole month, for "of $X month". */
  const wholeBills = useMemo(() => new Map(moveTripSwipes(billsBetween(bills, "", ""), workedAt, bills).map((e) => [e.id, e])), [bills, workedAt]);

  // Flash Tech → Other Expenses, as rows of this list. Where each line goes (in the total, or already in a
  // bill) is worked out over every bill, not just the dates shown, so it doesn't change with the date picker.
  const bankParts = useMemo(() => new Map((bankRows ?? []).map((r) => [r.id, splitByBranch(r, people)])), [bankRows, people]);
  /** The bulk Car IQ invoices, each line paired with its swipe in a branch's bill. */
  const carIqCheck = useMemo(
    () => checkWhereTheyWorked(checkCarIqInvoices(bankRows ?? [], bills, (columns, cells) => lineBranchOf(columns, cells, people)), workedAt),
    [bankRows, bills, people, workedAt]
  );
  const placements = useMemo(
    () => placeOtherExpenses(bankRows ?? [], bills, (r) => (bankParts.get(r.id) ?? [r]).map((p) => p.branch), carIqCheck),
    [bankRows, bills, bankParts, carIqCheck]
  );
  const carIqCompare = useMemo(() => compareCarIq(carIqCheck, dateFrom, dateTo, branchLabel), [carIqCheck, dateFrom, dateTo]);
  /** CarIQ Transactions in the dates, and the swipes whose date needs a look. */
  const carIqTotal = useMemo(() => {
    const list = billsInRange.filter((e) => e.category === "cariq_transactions" && (!branch || e.branch === branch));
    return { amount: Math.round(list.reduce((s, e) => s + e.amount, 0) * 100) / 100, n: list.reduce((s, e) => s + e.lineItems.length, 0) };
  }, [billsInRange, branch]);
  const carIqNoPosted = useMemo(() => swipesWithoutPosted(carIqCheck.swipes.filter((s) => !branch || branchLabel(s.branch) === branch), dateFrom, dateTo), [carIqCheck, branch, dateFrom, dateTo]);
  /** Is anything in the total twice? Over every month, as saved. */
  const duplicates = useMemo(() => {
    if (!rows || !bankRows) return null;
    // A charge whose request was removed has its answer; it isn't asked about with the next request.
    const answered = new Set(kept.active.map((r) => r.twin));
    return findDuplicates({ bills, entries: bankRows, isCounted: (id) => placements.get(id)?.status === "added", maybeRental: (id) => (answered.has(entryKey(id)) ? undefined : placements.get(id)?.maybe) });
  }, [rows, bills, bankRows, placements, kept]);
  /** Employee requests for the dates, category and branch shown that aren't approved yet, so they're not in the total. */
  const notApproved = useMemo(() => {
    const list = (syncResult?.waiting ?? []).filter((w) => (!dateFrom || w.date >= dateFrom) && (!dateTo || w.date <= dateTo) && matchesCategory(w.category, category) && (!branch || branchLabel(w.branch) === branch));
    return { n: list.length, amount: list.reduce((s, w) => s + w.amount, 0) };
  }, [syncResult, dateFrom, dateTo, category, branch]);
  const carIqNotRead = (bankRows ?? []).filter((r) => isCarIqPayment(r) && r.amount > 0 && !carIqCheck.invoices.has(r.id) && (!dateFrom || r.expenseDate >= dateFrom) && (!dateTo || r.expenseDate <= dateTo)).length;
  const bankList = useMemo(
    () => otherExpenseRows({ rows: bankRows ?? [], bills, placements, partsOf: (r) => bankParts.get(r.id) ?? [r], from: dateFrom, to: dateTo }),
    [bankRows, bankParts, placements, bills, dateFrom, dateTo]
  );
  /** Everything on this page for the dates — the bills and the Other Expenses rows, each branch's together. */
  const inRange = useMemo<ListRow[]>(() => [...billsInRange, ...bankList].sort(byBranchOrder), [billsInRange, bankList]);
  const decide = async (id: string, decision: "add" | "skip" | null) => {
    setDecidingId(id);
    try {
      await setCompanyExpenseOverallDecision(id, decision);
      setBankRows((prev) => (prev ?? []).map((r) => (r.id === id ? { ...r, overallDecision: decision } : r)));
    } catch (err) {
      alert(err instanceof Error ? err.message : String(err));
    } finally {
      setDecidingId(null);
    }
  };
  /** One copy of a duplicate out of the total, or back in. The bill, request or payslip itself isn't changed. */
  const changeRemoved = async (busy: string, save: () => Promise<void>) => {
    setDecidingId(busy);
    try {
      await save();
      await loadRemoved();
    } catch (err) {
      alert(err instanceof Error ? err.message : String(err));
    } finally {
      setDecidingId(null);
    }
  };
  const removeDuplicate = (x: DuplicateItem) => { if (x.take?.length) void changeRemoved(x.take[0].key, () => addOverallRemoved(x.take!, [x.title, x.detail].filter(Boolean).join(" · "))); };
  /** Overrule the app on one entry: take it out of the total, or count it. */
  const decideButtons = (x: BankEntry) => x.part ? <span className="text-slate-600">—</span> : (
    <div className="flex items-center gap-1.5 whitespace-nowrap">
      <button
        type="button"
        onClick={() => void decide(x.id, x.status === "added" ? "skip" : "add")}
        disabled={decidingId === x.id}
        title={x.status === "added" ? "This money is already in another bill — take it out of the total" : "This isn't in any other bill — count it in the total"}
        className="rounded border border-white/15 bg-white/5 px-2 py-0.5 text-[11px] font-semibold text-slate-300 hover:bg-white/10 disabled:opacity-50"
      >
        {decidingId === x.id ? <Loader2 className="h-3 w-3 animate-spin" /> : x.status === "added" ? "Leave out" : "Add to total"}
      </button>
      {x.byHand && (
        <button type="button" onClick={() => void decide(x.id, null)} disabled={decidingId === x.id} title="Undo: let the app decide again" className="text-[11px] font-semibold text-blue-300 hover:underline disabled:opacity-50">Undo</button>
      )}
    </div>
  );
  /** A grouped row opened: each Other Expenses entry in it. Edited on its own tab. */
  const renderEntries = (e: ListRow, entries: BankEntry[]) => (
    <div className="rounded-md border border-white/10 bg-slate-900/70">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-white/10 px-3 py-2">
        <span className="text-xs font-semibold text-white">{e.branch} · {branchExpenseCategoryText(e)} · {entries.length} entr{entries.length === 1 ? "y" : "ies"} from Other Expenses</span>
        <span className="text-[11px] text-slate-500">To change one, go to Flash Tech → Other Expenses</span>
      </div>
      <div className="max-h-[360px] overflow-auto">
        <table className="w-full text-[11px]">
          <thead className="sticky top-0 bg-slate-900">
            <tr className="text-left text-[10px] font-semibold uppercase text-slate-500">
              <th className="px-3 py-1.5">Date</th>
              <th className="px-2 py-1.5">Category there</th>
              <th className="px-2 py-1.5">Memo</th>
              <th className="px-2 py-1.5">Account</th>
              <th className="px-2 py-1.5">Added by</th>
              <th className="px-2 py-1.5 text-right">Amount</th>
              <th className="px-3 py-1.5" />
            </tr>
          </thead>
          <tbody>
            {entries.map((x, i) => (
              <tr key={`${x.id}:${i}`} className="border-t border-white/5 hover:bg-white/5">
                <td className="whitespace-nowrap px-3 py-1.5 tabular-nums text-slate-300">{fmtDay(x.date)}</td>
                <td className="whitespace-nowrap px-2 py-1.5 text-slate-400">{x.type}</td>
                <td className="px-2 py-1.5 text-slate-200">
                  {x.memo || "—"}
                  {x.place && <span className="ml-1.5 text-slate-500">for {x.place}</span>}
                  {x.note && <span className="ml-1.5 text-slate-500">{x.note}</span>}
                </td>
                <td className="whitespace-nowrap px-2 py-1.5 font-mono text-slate-400">{x.account || "—"}</td>
                <td className="whitespace-nowrap px-2 py-1.5 text-slate-400">{x.addedBy || "—"}</td>
                <td className="whitespace-nowrap px-2 py-1.5 text-right font-mono text-emerald-300">
                  {fmtMoney(x.amount)}
                  {x.whole != null && <span className="ml-1.5 font-sans text-[10px] text-slate-500">of {fmtMoney(x.whole)}</span>}
                </td>
                <td className="px-3 py-1.5 text-right"><div className="flex justify-end">{decideButtons(x)}</div></td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
  /** The saved bill (all its transactions) — Edit / Delete always work on this, never the date-trimmed copy. */
  const fullBill = (e: BranchExpense) => (rows ?? []).find((r) => r.id === e.id) ?? e;
  const matchesSearch = (e: ListRow) =>
    !search.trim() || `${e.branch} ${e.vendor} ${e.notes} ${branchExpenseCategoryText(e)} ${e.bank ? e.bank.entries.map((x) => `${x.type} ${x.memo} ${x.place}`).join(" ") : ""}`.toLowerCase().includes(search.trim().toLowerCase());
  // Funnel filter on each Branch Bills column (same as the Flash Tech list): column → picked values; empty = no filter.
  const COLUMNS: { key: string; label: string; value: (e: ListRow) => string; right?: boolean }[] = [
    { key: "month", label: "Month", value: (e) => monthLabel(e.expenseDate.slice(0, 7)) },
    { key: "branch", label: "Branch", value: (e) => e.branch },
    { key: "category", label: "Category", value: (e) => branchExpenseCategoryText(e) },
    { key: "vendor", label: "Vendor / provider", value: (e) => e.vendor || "—" },
    { key: "account", label: "Account #", value: (e) => e.accountNumber || "—" },
    { key: "period", label: "Billing period", value: (e) => (e.periodStart || e.periodEnd ? `${fmtDay(e.periodStart) || "…"} – ${fmtDay(e.periodEnd) || "…"}` : "—") },
    { key: "amount", label: "Amount", value: (e) => fmtMoney(e.amount), right: true },
    { key: "notes", label: "Notes", value: (e) => (e.notes ? "Has notes" : "No notes") },
    { key: "files", label: "Bill / receipt", value: (e) => (e.receipts.length ? "Has a file" : "No file") },
    { key: "addedBy", label: "Added by", value: (e) => e.createdByName || "—" },
  ];
  const matchesColumns = (e: ListRow, skipKey?: string) =>
    COLUMNS.every((c) => c.key === skipKey || !colFilters[c.key]?.size || colFilters[c.key].has(c.value(e)));
  const anyColumnFilter = Object.values(colFilters).some((v) => v.size > 0);

  /** Phone / Other bills, if any — only then offered in the filter and the report. */
  const legacyInUse = LEGACY_BRANCH_EXPENSE_CATEGORIES.filter((c) => (rows ?? []).some((e) => e.category === c));
  const reportCategories = [...BRANCH_EXPENSE_CATEGORIES, ...legacyInUse, MERGED_OTHER_EXPENSES];
  const matchesAll = inRange.filter((e) => matchesCategory(e.category, category) && (!branch || e.branch === branch) && matchesSearch(e) && matchesColumns(e));
  // The list: what's in the total, or the already counted entries (only while there are some in view, so it can't get stuck empty).
  const countedView = showCounted && matchesAll.some((e) => !inTotal(e));
  const inView = (e: ListRow) => inTotal(e) !== countedView;
  const filtered = matchesAll.filter(inView);
  /**
   * The list in sections, each with its subtotal: the sheet's categories in their order (branches A → Z inside, Company
   * last), or one per branch (categories in order inside). The already counted entries stay a plain list.
   */
  const sections = (() => {
    if (countedView) return [];
    const inCategory = (a: ListRow, b: ListRow) =>
      a.otherLabel.localeCompare(b.otherLabel) ||
      Number(a.branch === COMPANY_BRANCH) - Number(b.branch === COMPANY_BRANCH) || a.branch.localeCompare(b.branch) ||
      b.expenseDate.slice(0, 7).localeCompare(a.expenseDate.slice(0, 7)) || (a.periodStart ?? "").localeCompare(b.periodStart ?? "") || Number(!!a.bank) - Number(!!b.bank);
    const map = new Map<string, { key: string; label: string; dot: string; rows: ListRow[] }>();
    if (groupBy === "category") for (const c of reportCategories) map.set(c, { key: c, label: BRANCH_EXPENSE_LABEL[c], dot: CAT_COLOR[c], rows: [] });
    else for (const b of Array.from(new Set(filtered.map((e) => e.branch))).sort((x, y) => Number(x === COMPANY_BRANCH) - Number(y === COMPANY_BRANCH) || x.localeCompare(y))) map.set(b, { key: b, label: b, dot: "", rows: [] });
    for (const e of filtered) map.get(groupBy === "category" ? e.category : e.branch)?.rows.push(e);
    const out = Array.from(map.values()).filter((s) => s.rows.length);
    if (groupBy === "category") for (const s of out) s.rows.sort(inCategory);
    return out;
  })();
  /** Closed to start, so every category's total is seen at once; open when the list is already narrowed down. */
  const opensAlone = sections.length === 1 || !!branch || !!search.trim() || anyColumnFilter;
  const isSectionOpen = (key: string) => sectionOpen[`${groupBy}|${key}`] ?? opensAlone;
  const allOpen = sections.every((s) => isSectionOpen(s.key));
  /** The Other Expenses entries in view by where they went: in the total, or already in a bill. */
  const bankSummary = (() => {
    const of = () => ({ ids: new Set<string>(), amount: 0 });
    const sum: Record<OverallStatus, { ids: Set<string>; amount: number }> = { added: of(), counted: of() };
    for (const x of matchesAll.flatMap((e) => e.bank?.entries ?? [])) {
      // The entry itself is counted once, where its main part is; a Car IQ invoice's added part only adds its amount.
      const s = sum[x.status];
      if (!x.part) s.ids.add(x.id);
      s.amount = Math.round((s.amount + x.amount) * 100) / 100;
    }
    return sum;
  })();

  /** A column's funnel choices: its values among the bills every OTHER filter leaves. */
  const columnOptions = (key: string) => {
    const col = COLUMNS.find((c) => c.key === key)!;
    const pool = inRange.filter((e) => inView(e) && matchesCategory(e.category, category) && (!branch || e.branch === branch) && matchesSearch(e) && matchesColumns(e, key));
    const values = Array.from(new Set(pool.map(col.value)));
    if (key === "amount") return values.sort((a, b) => Number(a.replace(/[$,]/g, "")) - Number(b.replace(/[$,]/g, "")));
    if (key === "month") return values.sort((a, b) => Date.parse(`1 ${b}`) - Date.parse(`1 ${a}`));
    return values.sort((a, b) => a.localeCompare(b));
  };

  /** Bills per category in the date range (and branch) — shown in the Category dropdown. */
  const catCounts = useMemo(() => {
    const c = new Map<CategoryFilter, number>();
    for (const e of inRange) {
      if (branch && e.branch !== branch) continue;
      if (!inTotal(e)) continue;
      for (const f of ["all", PAYROLL_CATEGORIES.has(e.category) ? "payroll" : "expenses", e.category] as CategoryFilter[]) c.set(f, (c.get(f) ?? 0) + 1);
    }
    return c;
  }, [inRange, branch]);
  // Spend by branch (same as Flash Tech's): everything in view except the branch choice itself —
  // the date range, the category filter and the search all apply.
  const report = useMemo(() => {
    const r = buildBranchReport(inRange.filter((e) => inTotal(e) && matchesCategory(e.category, category) && matchesSearch(e) && matchesColumns(e, "branch")));
    r.branches.sort((a, b) => (branchSort === "name" ? a.branch.localeCompare(b.branch) : b.total - a.total || a.branch.localeCompare(b.branch)));
    return r;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [inRange, category, search, branchSort, colFilters]);
  const maxBranchSpend = report.branches.reduce((m, b) => Math.max(m, b.total), 0);

  const branchOptions = useMemo(() => Array.from(new Set([...(rows ?? []), ...wholeBills.values()].map((e) => branchLabel(e.branch)))).sort((a, b) => a.localeCompare(b)), [rows, wholeBills]);
  /** Every branch once, whatever its spacing. */
  const branchSuggestions = useMemo(() => uniqueBranches([...KNOWN_BRANCHES, ...branchOptions]), [branchOptions]);
  /** The branch filter's choices — with Company and any branch only Other Expenses has. */
  const branchFilterOptions = useMemo(() => {
    const all = new Set([...branchOptions, ...bankList.map((e) => e.branch), ...(branch ? [branch] : [])]);
    return Array.from(all).sort((a, b) => (a === COMPANY_BRANCH ? -1 : b === COMPANY_BRANCH ? 1 : a.localeCompare(b)));
  }, [branchOptions, bankList, branch]);
  const sumOf = (list: BranchExpense[]) => Math.round(list.reduce((s, e) => s + e.amount, 0) * 100) / 100;
  // Totals: the rows whose money counts (a bank line already in a bill is listed, not added).
  const totalRows = matchesAll.filter(inTotal);
  const payrollBills = totalRows.filter((e) => PAYROLL_CATEGORIES.has(e.category));
  const expenseBills = totalRows.filter((e) => !PAYROLL_CATEGORIES.has(e.category));
  const billCount = totalRows.filter((e) => !e.bank).length;
  // Company-wide costs aren't any branch's, so they stay out of the average.
  const branchRows = totalRows.filter((e) => e.branch !== COMPANY_BRANCH);
  const branchesInView = new Set(branchRows.map((e) => e.branch)).size;
  const loaded = !!rows && !!bankRows && !!trips && !!removed;
  /** The duplicate check has been shown once: a later sync updates it in place instead of hiding it. */
  const [checked, setChecked] = useState(false);
  useEffect(() => { if (loaded && !autoSyncing) setChecked(true); }, [loaded, autoSyncing]);

  const fmtRange = (d: string) => fmtDay(d);
  /** The month in view ("2026-11") when the range is exactly one month, like a block of the branch sheet. */
  const viewMonth = monthOfRange(dateFrom, dateTo);
  const rangeLabel = viewMonth
    ? monthLabel(viewMonth)
    : dateFrom && dateTo ? `${fmtRange(dateFrom)} – ${fmtRange(dateTo)}` : dateFrom ? `From ${fmtRange(dateFrom)}` : dateTo ? `Until ${fmtRange(dateTo)}` : "All dates";
  const setMonth = (ym: string) => {
    const b = monthBounds(ym);
    setDateFrom(b.from);
    setDateTo(b.to);
    setCustomDates(false);
  };
  const setPreset = (p: "thisYear" | "all") => {
    setCustomDates(false);
    if (p === "all") { setDateFrom(""); setDateTo(""); return; }
    const y = new Date().getFullYear();
    setDateFrom(`${y}-01-01`);
    setDateTo(`${y}-12-31`);
  };
  /** Months to pick from: the first month with a bill (or a year back) through next month, newest first. */
  const monthOptions = useMemo(() => {
    const now = monthKey(new Date());
    const earliest = (rows ?? []).reduce((m, e) => (e.expenseDate.slice(0, 7) < m ? e.expenseDate.slice(0, 7) : m), shiftMonth(now, -12));
    const out: string[] = [];
    for (let m = shiftMonth(now, 1); m >= earliest; m = shiftMonth(m, -1)) out.push(m);
    if (viewMonth && !out.includes(viewMonth)) out.push(viewMonth);
    return out.sort().reverse();
  }, [rows, viewMonth]);

  // The branch sheet's columns: every category, then Payroll Total, EXP TOTAL, TOTAL.
  const exportReport = () =>
    downloadCsv(
      `branch-expense-report-${todayISO()}.csv`,
      ["Branch", ...reportCategories.map((c) => BRANCH_EXPENSE_LABEL[c]), "Payroll Total", "EXP TOTAL", "TOTAL", "Bills"],
      [...report.branches, report.total].map((b) => [
        b.branch,
        ...reportCategories.map((c) => b.byCategory[c].toFixed(2)),
        b.payrollTotal.toFixed(2),
        b.expenseTotal.toFixed(2),
        b.total.toFixed(2),
        b.count,
      ]),
    );
  const exportBills = () =>
    downloadCsv(
      `other-expenses-${todayISO()}.csv`,
      ["Month", "Date", "Branch", "Category", "Vendor", "Account #", "Billing period", "Amount", "In the total", "Notes", "Files", "Added by"],
      // Other Expenses entry by entry, the already counted ones included (marked No), so the file has every line.
      (countedView ? filtered : matchesAll).flatMap((e) => {
        const line = (date: string, vendor: string, account: string, amount: number, notes: string, files: number, by: string) => [
          monthLabel(e.expenseDate.slice(0, 7)),
          date,
          e.branch,
          branchExpenseCategoryText(e),
          vendor,
          account,
          e.periodStart || e.periodEnd ? `${e.periodStart ?? ""} – ${e.periodEnd ?? ""}` : "",
          amount.toFixed(2),
          inTotal(e) ? "Yes" : "No - already counted",
          notes,
          files,
          by,
        ];
        return e.bank
          ? e.bank.entries.map((x) => line(x.date, x.memo || x.type, x.account, x.amount, [x.reason, x.place && `For ${x.place}`, x.whole != null && `Part of ${fmtMoney(x.whole)}`].filter(Boolean).join(" · "), (bankRows ?? []).find((r) => r.id === x.id)?.receipts.length ?? 0, x.addedBy))
          : [line("", e.vendor, e.accountNumber, e.amount, e.notes, e.receipts.length, e.createdByName ?? "")];
      }),
    );

  const handleDelete = async (e: BranchExpense) => {
    if (!confirm(`Delete this ${branchExpenseCategoryText(e)} bill for ${e.branch} (${fmtMoney(e.amount)})? This cannot be undone.`)) return;
    setDeletingId(e.id);
    try {
      await deleteBranchExpense(e.id);
      // Files added with "fill in every column" are shared by that branch's bills — only delete one nobody else uses.
      const usedElsewhere = new Set((rows ?? []).filter((x) => x.id !== e.id).flatMap((x) => x.receipts.map((r) => r.path)));
      for (const r of e.receipts) if (r.path && !usedElsewhere.has(r.path)) deleteExpenseReceiptFile(r.path).catch(() => undefined);
      load();
    } catch (err) {
      alert(`Couldn't delete: ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setDeletingId(null);
    }
  };

  if (!canEdit) {
    return <p className="rounded-lg border border-white/10 bg-slate-900/50 p-6 text-sm text-slate-400">Overall Expenses is for Accounting, Admin and Super Admin.</p>;
  }

  return (
    <div className="space-y-6">
      {/* Pay period | Monthly | Date picker — the same bar as the other Expenses tabs. */}
      <div className="space-y-1">
        <DateModeBar from={dateFrom} to={dateTo} onChange={(f, t) => { setDateFrom(f); setDateTo(t); }} />
        {!viewMonth && (dateFrom || dateTo) && (
          <p className="px-1 text-[11px] text-slate-500">{rangeLabel}: bills with transactions (Car IQ, Expense Records) count only the transactions on these dates (Car IQ by the day each charge posted, like its weekly invoice). Bills without them (rent, utilities, payroll) count in full when their billing period or month touches these dates.</p>
        )}
      </div>

      {/* After the syncs, so it's the list as it is now. If the bills didn't load there's nothing to vouch for. */}
      {!error && (
        <DuplicateCheckLine
          check={loaded && (checked || !autoSyncing) ? duplicates : null}
          shown={shown}
          counted={{ n: bankSummary.counted.ids.size, amount: bankSummary.counted.amount }}
          showing={countedView}
          onShowCounted={() => { setShowCounted(true); requestAnimationFrame(() => listRef.current?.scrollIntoView({ behavior: "smooth", block: "start" })); }}
          onlyBills={!!bankError}
          removed={kept.active}
          leftOut={(bankRows ?? []).filter((r) => r.overallDecision === "skip").map((r) => ({ id: r.id, label: [r.branch, r.memo || r.category, fmtDay(r.expenseDate)].filter(Boolean).join(" · "), amount: r.amount }))}
          removedError={removedError}
          busyId={decidingId}
          onOpen={(o, pair) => {
            if (o.at !== "bill") { onOpenSource?.(o, pair); return; }
            const b = (rows ?? []).find((r) => r.id === o.id);
            if (b) setForm({ editing: b });
          }}
          openOf={(keys) => rootOfKeys(rows ?? [], keys)}
          onRemove={removeDuplicate}
          onPutBack={(keys) => void changeRemoved(keys[0], () => putBackOverallRemoved(keys))}
          onLeaveOut={(id) => void decide(id, "skip")}
          onPutBackEntry={(id) => void decide(id, null)}
        />
      )}

      {syncResult?.preview && <RequestChangesNotice preview={syncResult.preview} busy={autoSyncing} onApply={() => runSync(true)} />}

      {/* Category — the branch sheet's columns, grouped Expenses / Payroll */}
      <div className="flex flex-wrap items-center gap-2">
        <span className="text-xs font-semibold uppercase tracking-wide text-slate-400">Category</span>
        <div className="flex gap-1" role="group" aria-label="Expenses or payroll">
          {([["all", "All"], ["expenses", "Expenses"], ["payroll", "Payroll"]] as const).map(([k, l]) => (
            <button
              key={k}
              type="button"
              onClick={() => setCategory(k)}
              aria-pressed={category === k}
              className={`rounded-lg px-3 py-1.5 text-xs font-semibold transition ${category === k ? "bg-blue-600 text-white" : "bg-slate-800 text-slate-200 hover:bg-slate-700"}`}
            >
              {l} <span className="tabular-nums opacity-70">{catCounts.get(k) ?? 0}</span>
            </button>
          ))}
        </div>
        <select
          value={category === "all" || category === "expenses" || category === "payroll" ? "" : category}
          onChange={(e) => setCategory((e.target.value || "all") as CategoryFilter)}
          aria-label="One category"
          className="rounded-lg border border-white/10 bg-slate-800/50 px-2 py-1.5 text-sm text-white focus:border-blue-500 focus:outline-none"
        >
          <option value="">One category…</option>
          <optgroup label="Expenses">
            {[...EXPENSE_CATS, ...legacyInUse, MERGED_OTHER_EXPENSES].map((c) => <option key={c} value={c}>{BRANCH_EXPENSE_LABEL[c]} ({catCounts.get(c) ?? 0})</option>)}
          </optgroup>
          <optgroup label="Payroll">
            {PAYROLL_CATS.map((c) => <option key={c} value={c}>{BRANCH_EXPENSE_LABEL[c]} ({catCounts.get(c) ?? 0})</option>)}
          </optgroup>
        </select>
      </div>

      {/* Summary cards — the sheet's TOTAL, EXP TOTAL and Payroll Total, with Other Expenses merged in */}
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-5">
        {([
          { key: "total", label: "Total", value: fmtMoney(sumOf(totalRows)), sub: `${billCount} bill${billCount === 1 ? "" : "s"} + ${bankSummary.added.ids.size} other expense${bankSummary.added.ids.size === 1 ? "" : "s"}`, Icon: Wallet, tone: CARD_TONE.violet },
          { key: "exp", label: "EXP Total", value: fmtMoney(sumOf(expenseBills)), sub: "Everything except payroll", Icon: Receipt, tone: CARD_TONE.sky },
          { key: "other", label: "From Other Expenses", value: fmtMoney(bankSummary.added.amount), sub: "Already part of the Total", Icon: Landmark, tone: CARD_TONE.amber },
          { key: "payroll", label: "Payroll Total", value: fmtMoney(sumOf(payrollBills)), sub: "Tech + US Office + PH Office", Icon: Users, tone: CARD_TONE.fuchsia },
          { key: "avg", label: "Per branch", value: fmtMoney(branchesInView ? sumOf(branchRows) / branchesInView : 0), sub: branchRows.length < totalRows.length ? `${branchesInView} branch${branchesInView === 1 ? "" : "es"} · Company not included` : `Average of ${branchesInView} branch${branchesInView === 1 ? "" : "es"}`, Icon: TrendingUp, tone: CARD_TONE.emerald },
        ]).map(({ key, label, value, sub, Icon, tone }) => (
          <div key={key} className={`relative overflow-hidden rounded-xl border bg-slate-900/60 p-4 ${tone.border}`}>
            <div className={`pointer-events-none absolute inset-x-0 top-0 h-0.5 ${tone.bar}`} />
            <div className="flex items-start gap-3">
              <span className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-lg ${tone.chip}`}><Icon className="h-4 w-4" /></span>
              <div className="min-w-0">
                <p className="text-[11px] font-semibold uppercase tracking-wide text-slate-400">{label}</p>
                <p className={`mt-0.5 text-2xl font-bold tabular-nums ${tone.text}`}>{loaded ? value : "…"}</p>
                <p className="mt-0.5 truncate text-xs text-slate-500" title={sub}>{sub}</p>
              </div>
            </div>
          </div>
        ))}
      </div>

      {bankError && (
        <p className="rounded-lg border border-red-500/30 bg-red-500/10 px-3 py-2 text-xs text-red-300">Other Expenses couldn't be loaded, so the totals are the bills only: {bankError}</p>
      )}
      {notApproved.n > 0 && (
        <p className="flex flex-wrap items-center gap-x-2 gap-y-1 rounded-xl border border-white/10 bg-slate-900/60 px-4 py-3 text-xs text-slate-400">
          <Clock className="h-3.5 w-3.5 text-amber-300" />
          <span><b className="text-white">{notApproved.n} employee request{notApproved.n === 1 ? "" : "s"}</b> (<span className="tabular-nums">{fmtMoney(notApproved.amount)}</span>) {notApproved.n === 1 ? "is" : "are"} waiting for approval, so {notApproved.n === 1 ? "it's" : "they're"} not in the total. {notApproved.n === 1 ? "It's" : "They're"} added once approved in Employee Requests.</span>
        </p>
      )}

      {/* Car IQ by posted date, and the bulk invoice against each branch's transactions. */}
      {loaded && (carIqTotal.n > 0 || carIqTotal.amount > 0 || carIqCompare.invoices.length > 0 || carIqNotRead > 0) && (
        <CarIqStrip total={carIqTotal} noPosted={carIqNoPosted} compare={carIqCompare} notRead={carIqNotRead} branch={branch} tripsError={tripsError} />
      )}

      {/* Spend by branch — same design as Flash Tech's; each bar split by category color. Click one to filter to it. */}
      {loaded && report.branches.length > 0 && (
        <div className="rounded-xl border border-white/10 bg-slate-900/60 p-4">
          <div className="mb-3 flex flex-wrap items-baseline justify-between gap-2">
            <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
              <p className="text-sm font-semibold text-white">Spend by branch</p>
              {/* Which color is which category */}
              <div className="flex flex-wrap items-center gap-3 text-[11px] text-slate-400">
                {/* Only the categories that have money in view, so the legend stays short. */}
                {ALL_BRANCH_EXPENSE_CATEGORIES.filter((c) => report.total.byCategory[c] > 0).map((c) => (
                  <span key={c} className="inline-flex items-center gap-1.5">
                    <span className={`h-2 w-2 rounded-full ${CAT_COLOR[c]}`} /> {BRANCH_EXPENSE_LABEL[c]}
                  </span>
                ))}
              </div>
            </div>
            <div className="flex items-center gap-3">
              <p className="text-xs text-slate-500">{branch ? "Click the branch again to show every branch" : "Click a branch to see only its expenses"}</p>
              <div className="flex gap-1" role="group" aria-label="Sort branches">
                {([["amount", "Most → least"], ["name", "A → Z"]] as const).map(([key, label]) => (
                  <button
                    key={key}
                    type="button"
                    onClick={() => setBranchSort(key)}
                    aria-pressed={branchSort === key}
                    className={`rounded-md px-2 py-1 text-[11px] font-semibold transition ${branchSort === key ? "bg-blue-600 text-white" : "bg-slate-800 text-slate-300 hover:bg-slate-700"}`}
                  >
                    {label}
                  </button>
                ))}
              </div>
              <button type="button" onClick={exportReport} className="inline-flex items-center gap-1.5 rounded-md bg-slate-800 px-2 py-1 text-[11px] font-semibold text-slate-200 hover:bg-slate-700">
                <Download className="h-3 w-3" /> Export
              </button>
            </div>
          </div>
          {/* Reads down the first column, then the second. */}
          <div className="grid gap-x-6 gap-y-1 md:grid-flow-col" style={{ gridTemplateRows: `repeat(${Math.ceil(report.branches.length / 2)}, auto)` }}>
            {report.branches.map((b) => {
              const on = branch === b.branch;
              const breakdown = ALL_BRANCH_EXPENSE_CATEGORIES.filter((c) => b.byCategory[c] > 0).map((c) => `${BRANCH_EXPENSE_LABEL[c]}: ${fmtMoney(b.byCategory[c])}`).join("\n");
              return (
                <button
                  key={b.branch}
                  type="button"
                  onClick={() => setBranch(on ? "" : b.branch)}
                  aria-pressed={on}
                  title={`${b.branch}\n${breakdown}\n\nPayroll Total: ${fmtMoney(b.payrollTotal)}\nEXP TOTAL: ${fmtMoney(b.expenseTotal)}\nTOTAL: ${fmtMoney(b.total)} · ${b.count} bill${b.count === 1 ? "" : "s"}`}
                  className={`group grid grid-cols-[9rem_1fr_7.5rem] items-center gap-3 rounded-md px-2 py-1 text-left text-xs transition ${on ? "bg-blue-500/15 ring-1 ring-blue-500/40" : "hover:bg-white/5"}`}
                >
                  <span className={`truncate ${on ? "font-semibold text-white" : "text-slate-300"}`}>{b.branch}</span>
                  <span className="h-2 overflow-hidden rounded-full bg-white/5">
                    {/* One bar, its length the branch's total; split into each category's share. */}
                    <span className="flex h-full" style={{ width: `${maxBranchSpend > 0 ? Math.max(2, (b.total / maxBranchSpend) * 100) : 2}%` }}>
                      {ALL_BRANCH_EXPENSE_CATEGORIES.filter((c) => b.byCategory[c] > 0).map((c) => (
                        <span key={c} className={`h-full ${CAT_COLOR[c]} ${on ? "opacity-100" : "opacity-80 group-hover:opacity-100"}`} style={{ width: `${b.total > 0 ? (b.byCategory[c] / b.total) * 100 : 0}%` }} />
                      ))}
                    </span>
                  </span>
                  <span className="text-right tabular-nums text-slate-200">
                    {fmtMoney(b.total)} <span className="text-slate-500">· {b.count}</span>
                  </span>
                </button>
              );
            })}
          </div>
        </div>
      )}

      {/* Filters + actions */}
      <div className="rounded-lg border border-white/10 bg-slate-900/50 p-4">
        <div className="flex flex-wrap items-center gap-2">
          <input type="text" placeholder="Search branch, vendor or notes…" value={search} onChange={(e) => setSearch(e.target.value)} className="min-w-[260px] flex-1 rounded-lg border border-white/10 bg-slate-800/50 p-2 text-sm text-white placeholder-slate-500 focus:border-blue-500 focus:outline-none" />
          <select value={branch} onChange={(e) => setBranch(e.target.value)} aria-label="Branch" className="rounded-lg border border-white/10 bg-slate-800/50 px-2 py-2 text-sm text-white focus:border-blue-500 focus:outline-none">
            <option value="">All branches</option>
            {branchFilterOptions.map((b) => <option key={b} value={b}>{b}</option>)}
          </select>
          {anyColumnFilter && (
            <button type="button" onClick={() => setColFilters({})} className="rounded-lg bg-slate-800 px-3 py-2 text-xs font-semibold text-slate-200 hover:bg-slate-700">
              Clear column filters
            </button>
          )}
        </div>
        <div className="mt-3 flex justify-end gap-2">
          <button type="button" onClick={exportBills} className="inline-flex items-center gap-2 rounded-lg bg-slate-800 px-3 py-2 text-sm font-semibold text-white hover:bg-slate-700">
            <Download className="h-4 w-4" /> Export CSV
          </button>
          {/* Expense Records sync on their own when the page opens — this shows what came in */}
          <button
            type="button"
            onClick={() => setSyncView("synced")}
            disabled={!rows}
            title={`Expense Records (Hotel, Food, Car Rental, Gas, Supplies), Daily Mileage (approved trips → CarIQ / NON CarIQ Mileage) and payroll (Tech / US Office / PH Office Payroll: generated runs and technicians' reviewed reports, one bill per branch per cut-off) sync into Branch Bills automatically — see what was added${payrollResult?.manual.length ? `

Payroll: ${payrollResult.manual.length} cut-off(s) already entered by hand — left as they are` : ""}${payrollResult?.noBranch.length ? `
Payroll: ${new Set(payrollResult.noBranch.map((p) => p.name)).size} people have no branch on their profile — their pay isn't in any bill` : ""}${payrollResult?.belowZero?.length ? `
Payroll: ${payrollResult.belowZero.map((g) => `${g.branch} ${g.start} – ${g.end}`).join(", ")} comes to less than $0 (deductions over the pay) — no bill, as a bill can't be below $0` : ""}`}
            className="inline-flex items-center gap-2 rounded-lg bg-emerald-700 px-3 py-2 text-sm font-semibold text-white hover:bg-emerald-600 disabled:opacity-50"
          >
            {autoSyncing ? <Loader2 className="h-4 w-4 animate-spin" /> : <RefreshCw className="h-4 w-4" />}
            {autoSyncing ? "Syncing…" : "Synced"}
            {!autoSyncing && whatsNewCount > 0 && <span className="rounded-full bg-white px-1.5 text-[11px] font-bold leading-5 text-emerald-800" title="New since you last looked">{whatsNewCount} new</span>}
          </button>
          {/* Only when something's up: records the sync couldn't place, lines typed by hand, or a failed sync */}
          {!autoSyncing && (syncError || needsFixing > 0) && (
            <button
              type="button"
              onClick={() => setSyncView("fix")}
              disabled={!rows}
              title={syncError ? `Sync failed — ${syncError}` : `${syncResult?.stray.length ?? 0} records can't be placed · ${mileageResult?.stray.length ?? 0} mileage trips can't be placed · ${(syncResult?.manual.length ?? 0) + (syncResult?.byHand.length ?? 0) + (mileageResult?.manual.length ?? 0)} typed or corrected by hand`}
              className="inline-flex items-center gap-2 rounded-lg border border-red-500/50 bg-red-500/15 px-3 py-2 text-sm font-semibold text-red-200 hover:bg-red-500/25 disabled:opacity-50"
            >
              <AlertTriangle className="h-4 w-4 text-red-400" /> Needs fixing
              <span className="rounded-full bg-red-500 px-1.5 text-[11px] font-bold leading-5 text-white">{syncError ? "!" : needsFixing}</span>
            </button>
          )}
          {/* Car IQ's transaction report → CarIQ Transactions per branch */}
          <button type="button" onClick={() => setImporting(true)} className="inline-flex items-center gap-2 rounded-lg bg-emerald-700 px-3 py-2 text-sm font-semibold text-white hover:bg-emerald-600">
            <FileSpreadsheet className="h-4 w-4" /> Import Car IQ
          </button>
          <button type="button" onClick={() => setForm({ editing: null })} className="rounded-lg bg-blue-600 px-4 py-2 text-sm font-semibold text-white hover:bg-blue-700">
            + Add Expense
          </button>
        </div>
      </div>

      {/* Bills */}
      <div ref={listRef} className="max-w-full scroll-mt-4 overflow-x-auto rounded-lg border border-white/10 bg-slate-900/50 p-4">
        <div className="mb-3 flex flex-wrap items-center gap-3">
          <h2 className="text-lg font-bold text-white">{countedView ? "Other Expenses already in a bill, counted once" : "All expenses"}</h2>
          {countedView && <button type="button" onClick={() => setShowCounted(false)} className="rounded-lg bg-blue-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-blue-700">Back to all expenses</button>}
          {sections.length > 0 && (
            <div className="ml-auto flex items-center gap-2 text-xs">
              <span className="font-semibold uppercase tracking-wide text-slate-400">Group by</span>
              <div className="flex gap-1" role="group" aria-label="Group the list by">
                {([["category", "Category"], ["branch", "Branch"]] as const).map(([k, l]) => (
                  <button key={k} type="button" onClick={() => setGroupBy(k)} aria-pressed={groupBy === k} className={`rounded-lg px-2.5 py-1 font-semibold transition ${groupBy === k ? "bg-blue-600 text-white" : "bg-slate-800 text-slate-200 hover:bg-slate-700"}`}>{l}</button>
                ))}
              </div>
              <button
                type="button"
                onClick={() => setSectionOpen((prev) => ({ ...prev, ...Object.fromEntries(sections.map((s) => [`${groupBy}|${s.key}`, !allOpen])) }))}
                className="rounded-lg bg-slate-800 px-2.5 py-1 font-semibold text-slate-200 hover:bg-slate-700"
              >
                {allOpen ? "Close all" : "Open all"}
              </button>
            </div>
          )}
        </div>
        {error && <p className="mb-3 rounded-md border border-red-500/30 bg-red-500/10 px-3 py-2 text-xs text-red-300">{error}</p>}
        <table className="w-full min-w-max text-xs">
          <thead>
            <tr className="border-b border-white/10 text-left text-[10px] font-semibold uppercase text-slate-400">
              {COLUMNS.map((c) => (
                <th key={c.key} className={`whitespace-nowrap px-2 py-2 ${c.right ? "text-right" : ""}`}>
                  <span className={`inline-flex items-center ${c.right ? "justify-end" : ""}`}>
                    {c.label}
                    <TicketColumnFilter
                      options={columnOptions(c.key)}
                      selected={colFilters[c.key] ?? new Set()}
                      onChange={(next) => setColFilters((prev) => ({ ...prev, [c.key]: next }))}
                      label={`Filter by ${c.label}`}
                    />
                  </span>
                </th>
              ))}
              <th className="px-2 py-2">Actions</th>
            </tr>
          </thead>
          <tbody>
            {!loaded ? (
              <tr><td colSpan={COLUMNS.length + 1} className="px-3 py-8 text-center text-slate-400">Loading…</td></tr>
            ) : filtered.length === 0 ? (
              <tr><td colSpan={COLUMNS.length + 1} className="px-3 py-8 text-center text-slate-400">{rows?.length === 0 && !bankRows?.length ? "No branch bills yet — press + Add Expense to record the first one." : "No bills match these filters."}</td></tr>
            ) : (
              (sections.length ? sections : [{ key: "", label: "", dot: "", rows: filtered }]).map((s) => {
                const shown = !s.key || isSectionOpen(s.key);
                const sum = sumOf(s.rows);
                const all = sumOf(filtered);
                const n = groupBy === "category" ? new Set(s.rows.filter((e) => e.branch !== COMPANY_BRANCH).map((e) => e.branch)).size : new Set(s.rows.map((e) => e.category)).size;
                const company = groupBy === "category" && s.rows.some((e) => e.branch === COMPANY_BRANCH);
                const amountAt = COLUMNS.findIndex((c) => c.key === "amount");
                return (
                <Fragment key={s.key || "list"}>
                {s.key && (
                  <tr onClick={() => setSectionOpen((prev) => ({ ...prev, [`${groupBy}|${s.key}`]: !shown }))} className="cursor-pointer border-b border-white/10 bg-white/5 hover:bg-white/10">
                    <td colSpan={amountAt} className="px-2 py-2.5">
                      <button type="button" aria-expanded={shown} className="inline-flex items-center gap-2 text-sm font-semibold text-white">
                        {shown ? <ChevronDown className="h-4 w-4 text-blue-300" /> : <ChevronRight className="h-4 w-4 text-slate-400" />}
                        {s.dot && <span className={`h-2.5 w-2.5 rounded-full ${s.dot}`} />}
                        {s.label}
                        <span className="text-xs font-normal text-slate-400">{groupBy === "category" ? [n ? `${n} branch${n === 1 ? "" : "es"}` : "", company ? "Company" : ""].filter(Boolean).join(" + ") : `${n} categor${n === 1 ? "y" : "ies"}`}</span>
                      </button>
                    </td>
                    <td className="whitespace-nowrap px-2 py-2.5 text-right font-mono text-sm font-bold text-emerald-300">{fmtMoney(sum)}</td>
                    <td colSpan={COLUMNS.length - amountAt} className="px-2 py-2.5 text-slate-400">{all > 0 && sum > 0 ? `${sum / all < 0.001 ? "Under 0.1" : ((sum / all) * 100).toFixed(1)}% of the total` : ""}</td>
                  </tr>
                )}
                {shown && s.rows.map((e) => {
                const urls = e.receipts.map((r) => r.url);
                const lines = e.lineItems;
                const entries = e.bank && inTotal(e) ? e.bank.entries : [];
                const open = (lines.length > 0 || entries.length > 0) && openIds.has(e.id);
                return (
                  <Fragment key={e.id}>
                  <tr className={`border-b border-white/5 transition hover:bg-white/5 ${open ? "bg-white/5" : ""}`}>
                    <td className="whitespace-nowrap px-2 py-2 text-slate-300">
                      {monthLabel(e.expenseDate.slice(0, 7))}
                      {!inTotal(e) && <div className="text-[11px] text-slate-500">{fmtDay(e.expenseDate)}</div>}
                    </td>
                    <td className="whitespace-nowrap px-2 py-2 font-medium text-white">
                      {lines.length || entries.length ? (
                        <button
                          type="button"
                          onClick={() => toggleOpen(e.id)}
                          aria-expanded={open}
                          title={entries.length ? (open ? "Hide the entries" : "Show every entry from Other Expenses") : open ? "Hide transactions" : "Show every transaction"}
                          className="group inline-flex items-center gap-1 rounded text-left hover:text-blue-300"
                        >
                          {open ? <ChevronDown className="h-3.5 w-3.5 text-blue-300" /> : <ChevronRight className="h-3.5 w-3.5 text-slate-500 group-hover:text-blue-300" />}
                          <span>{e.branch}</span>
                          <span className="ml-1 rounded bg-blue-500/15 px-1.5 py-px text-[10px] font-semibold text-blue-300">{entries.length ? <>{entries.length} entr{entries.length === 1 ? "y" : "ies"}</> : <>{lines.length} {lines.some((l) => l.sourceId) ? "record" : "txn"}{lines.length === 1 ? "" : "s"}</>}</span>
                        </button>
                      ) : e.branch}
                    </td>
                    <td className="whitespace-nowrap px-2 py-2">
                      <span className="inline-flex items-center gap-1.5 rounded border border-white/10 bg-white/5 px-2 py-0.5 text-xs font-medium text-slate-200">
                        <span className={`h-2 w-2 rounded-full ${CAT_COLOR[e.category]}`} />
                        {branchExpenseCategoryText(e)}
                      </span>
                    </td>
                    <td className="whitespace-nowrap px-2 py-2 text-slate-300">{e.vendor || "—"}</td>
                    <td className="whitespace-nowrap px-2 py-2 font-mono text-xs text-slate-300">{e.accountNumber || <span className="font-sans text-slate-600">—</span>}</td>
                    <td className="whitespace-nowrap px-2 py-2 tabular-nums text-slate-400">{e.periodStart || e.periodEnd ? `${fmtDay(e.periodStart) || "…"} – ${fmtDay(e.periodEnd) || "…"}` : "—"}</td>
                    <td className={`px-2 py-2 text-right font-mono ${inTotal(e) ? "text-emerald-300" : "text-slate-500"}`}>
                      {fmtMoney(e.amount)}
                      {!inTotal(e) && <div className="font-sans text-[10px] font-semibold text-slate-400">Not added again</div>}
                      {(wholeBills.get(e.id) ?? e).lineItems.length !== e.lineItems.length && <div className="font-sans text-[10px] text-slate-500" title="Only the transactions on the picked dates">of {fmtMoney((wholeBills.get(e.id) ?? e).amount)} month</div>}
                      {placed(e).takenOut && <div className="font-sans text-[10px] text-slate-500" title="Taken out with Remove in the duplicate check at the top of the page">{fmtMoney(placed(e).takenOut!.amount)} duplicate removed</div>}
                      {placed(e).movedIn && <div className="font-sans text-[10px] text-blue-300" title={`Fuel bought on Flash Tech trips here, by technicians from ${placed(e).movedIn!.branches.join(", ")}`}>{fmtMoney(placed(e).movedIn!.amount)} from {oneOrCount(placed(e).movedIn!.branches)}</div>}
                      {placed(e).movedOut && <div className="font-sans text-[10px] text-slate-500" title={`Fuel bought on Flash Tech trips, shown under ${placed(e).movedOut!.branches.join(", ")}`}>{fmtMoney(placed(e).movedOut!.amount)} moved to {oneOrCount(placed(e).movedOut!.branches)}</div>}
                    </td>
                    <td className={`px-2 py-2 text-slate-400 ${inTotal(e) ? "max-w-[260px] truncate" : ""}`} title={e.notes}>{inTotal(e) ? e.notes || "—" : <div className="w-[320px] whitespace-normal">{e.notes}</div>}</td>
                    <td className="px-2 py-2">
                      {urls.length === 0 ? <span className="text-slate-600">—</span> : (
                        <div className="flex items-center gap-1">
                          {urls.slice(0, 2).map((url) => (
                            <button
                              key={url}
                              type="button"
                              // Pictures and PDFs open in the viewer; anything else (the Car IQ .xlsx) downloads.
                              onClick={() => (isImageFile(url) || isPdfReceipt(url) ? setPreview({ url, urls: urls.filter((u) => isImageFile(u) || isPdfReceipt(u)) }) : window.open(url, "_blank", "noopener"))}
                              title={e.receipts.find((r) => r.url === url)?.name || "View"}
                              className="block h-8 w-8 overflow-hidden rounded border border-white/10 bg-slate-800 hover:border-blue-500"
                            >
                              {isImageFile(url) ? <img src={url} alt="Bill" className="h-full w-full object-cover" /> : <span className="flex h-full w-full items-center justify-center text-slate-400">{/\.xlsx?(\?|$)/i.test(url.split("?")[0]) ? <FileSpreadsheet className="h-4 w-4 text-emerald-300" /> : <Paperclip className="h-4 w-4" />}</span>}
                            </button>
                          ))}
                          {urls.length > 2 && <button type="button" onClick={() => setPreview({ url: urls[2], urls })} className="rounded bg-slate-800 px-1.5 py-1 text-[11px] font-semibold text-slate-300 hover:bg-slate-700">+{urls.length - 2}</button>}
                        </div>
                      )}
                    </td>
                    <td className="whitespace-nowrap px-2 py-2 text-slate-300">
                      <div>{e.createdByName ?? "—"}</div>
                      <div className="text-[11px] text-slate-500">{fmtDay(e.createdAt.slice(0, 10))}</div>
                    </td>
                    <td className="px-2 py-2">
                      {e.bank ? (inTotal(e) ? (
                        <button type="button" onClick={() => toggleOpen(e.id)} className="rounded bg-slate-700 px-2 py-1 text-[11px] font-semibold text-slate-200 hover:bg-slate-600">{open ? "Hide" : "View"}</button>
                      ) : decideButtons(e.bank.entries[0])) : placed(e).shownOnly ? (
                        <span className="text-[11px] text-slate-500" title="Its swipes are saved in the technicians' own branch bills; edit them there">From trips</span>
                      ) : (
                      <div className="flex items-center gap-1">
                        <button type="button" onClick={() => setForm({ editing: fullBill(e) })} title="Edit" className="rounded bg-slate-700 px-2 py-1 text-white hover:bg-slate-600"><Pencil className="h-3 w-3" /></button>
                        <button type="button" onClick={() => handleDelete(fullBill(e))} disabled={deletingId === e.id} title="Delete" className="rounded bg-slate-700 px-2 py-1 text-white hover:bg-red-700 disabled:opacity-50">
                          {deletingId === e.id ? <Loader2 className="h-3 w-3 animate-spin" /> : <Trash2 className="h-3 w-3" />}
                        </button>
                      </div>
                      )}
                    </td>
                  </tr>
                  {open && (
                    <tr className="border-b border-white/10 bg-slate-950/60">
                      <td colSpan={COLUMNS.length + 1} className="px-3 pb-4 pt-2">{entries.length ? renderEntries(e, entries) : renderTransactions(e)}</td>
                    </tr>
                  )}
                  </Fragment>
                );
                })}
                </Fragment>
                );
              })
            )}
          </tbody>
          {loaded && filtered.length > 0 && (() => {
            const counted = filtered.filter(inTotal);
            const left = filtered.filter((e) => !inTotal(e));
            const total = sumOf(left.length ? left : counted);
            const bills = counted.filter((e) => !e.bank).length;
            const others = new Set(counted.flatMap((e) => (e.bank?.entries ?? []).filter((x) => !x.part).map((x) => x.id))).size;
            const txns = filtered.reduce((s, e) => s + e.lineItems.length, 0);
            return (
              <tfoot>
                <tr className="border-t-2 border-white/20 bg-white/5">
                  <td colSpan={COLUMNS.findIndex((c) => c.key === "amount")} className="whitespace-nowrap px-2 py-2.5 text-right text-xs font-semibold uppercase text-slate-300">
                    {left.length > 0
                      ? `Already counted · ${left.length} other expense${left.length === 1 ? "" : "s"}`
                      : `Total · ${bills} bill${bills === 1 ? "" : "s"}${others > 0 ? ` + ${others} other expense${others === 1 ? "" : "s"}` : ""}`}
                    {txns > 0 && <span className="normal-case text-slate-400"> · {txns} txn{txns === 1 ? "" : "s"}</span>}
                  </td>
                  <td className="whitespace-nowrap px-2 py-2.5 text-right font-mono text-sm font-bold text-emerald-400">{fmtMoney(total)}</td>
                  <td colSpan={COLUMNS.length - COLUMNS.findIndex((c) => c.key === "amount")} />
                </tr>
              </tfoot>
            );
          })()}
        </table>
      </div>

      {preview && <ReceiptLightbox url={preview.url} urls={preview.urls} onClose={() => setPreview(null)} />}
      {syncView && rows && (
        <ExpenseRecordsSyncModal
          view={syncView}
          rows={rows}
          since={seenAt}
          result={syncResult}
          mileage={mileageResult}
          syncing={autoSyncing}
          syncError={syncError}
          onSyncNow={() => runSync()}
          onClose={closeWhatsNew}
          onEditRecord={onEditRecord ? (id, tab) => { closeWhatsNew(); onEditRecord(id, tab); } : undefined}
        />
      )}
      {importing && (
        <CarIqImportModal
          companyId={companyId}
          existing={rows ?? []}
          branchSuggestions={branchSuggestions}
          onClose={() => setImporting(false)}
          onSaved={() => { setImporting(false); load(); }}
        />
      )}
      {/* Add: every column for one branch at once (like a row of the sheet). Edit: one bill. */}
      {form && !form.editing && (
        <BranchSheetForm
          companyId={companyId}
          existing={rows ?? []}
          defaultMonth={viewMonth ?? monthKey(new Date())}
          branchSuggestions={branchSuggestions}
          defaultBranch={branch}
          onClose={() => setForm(null)}
          onSaved={() => { setForm(null); load(); }}
        />
      )}
      {form?.editing && (
        <BranchExpenseForm
          editing={form.editing}
          companyId={companyId}
          branchSuggestions={branchSuggestions}
          defaultCategory={category === "all" || category === "expenses" || category === MERGED_OTHER_EXPENSES ? "lease" : category === "payroll" ? "tech_payroll" : category}
          defaultBranch={branch}
          onClose={() => setForm(null)}
          onSaved={() => { setForm(null); load(); }}
        />
      )}
    </div>
  );
}

const WHATS_NEW_SEEN_KEY = "ahs.overallExpenses.whatsNewSeenAt";
/** "2" once changed requests are followed without asking (this browser). "1" was before unapproved ones were left out: that list is shown once more. */
const FOLLOW_REQUESTS_KEY = "ahs.overallExpenses.followRequests";

/** Lines that can hold several bills a month, each with its own provider / vendor (one shared list, from past bills). */
const PROVIDER_CATS = new Set<BranchExpenseCategory>(["internet", "utility", "equipment_supplies", "field_equipment", "operation"]);
/** Lines with more than one row: the provider lines and the three payrolls (one row per pay period, or one for the month). */
const MULTI_CATS = new Set<BranchExpenseCategory>([...PROVIDER_CATS, ...PAYROLL_CATEGORIES]);
const providerWord = (c: BranchExpenseCategory) => (c === "internet" || c === "utility" ? "provider" : "vendor");
/** Operation's kinds — job posting / ads / shipping go to the branch picked above (the assigned branch). */
const OPERATION_TYPES = ["Job posting", "Ads", "Shipping", "Other"];
/** Vendors the app fills in itself — not offered as providers. */
const SYSTEM_VENDORS = new Set(["AHS Expense Records", "Car IQ"]);

/**
 * Type-to-search provider box: filters the grouped list as you type (↑ ↓ Enter, Esc);
 * the last choice adds what was typed as a new provider. The list is portaled to
 * <body>, so the form's scrolling panel never clips it.
 */
function ProviderCombo({
  value,
  onChange,
  groups,
  word,
  ariaLabel,
  className,
}: {
  value: string;
  onChange: (v: string) => void;
  groups: { group: string; names: string[] }[];
  word: string;
  ariaLabel: string;
  className: string;
}) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [active, setActive] = useState(0);
  const [rect, setRect] = useState<DOMRect | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLDivElement>(null);

  const q = query.trim().toLowerCase();
  const shown = groups
    .map((g) => ({ group: g.group, names: g.names.filter((n) => !q || n.toLowerCase().includes(q)) }))
    .filter((g) => g.names.length);
  const flat = shown.flatMap((g) => g.names);
  const typed = query.trim();
  const exact = groups.some((g) => g.names.some((n) => n.toLowerCase() === typed.toLowerCase()));
  const choices = typed && !exact ? [...flat, `__new:${typed}`] : flat;

  const place = () => { if (inputRef.current) setRect(inputRef.current.getBoundingClientRect()); };
  useEffect(() => {
    if (!open) return;
    place();
    const close = (e: MouseEvent) => {
      const t = e.target as Node;
      if (!inputRef.current?.contains(t) && !listRef.current?.contains(t)) setOpen(false);
    };
    window.addEventListener("scroll", place, true);
    window.addEventListener("resize", place);
    document.addEventListener("mousedown", close);
    return () => {
      window.removeEventListener("scroll", place, true);
      window.removeEventListener("resize", place);
      document.removeEventListener("mousedown", close);
    };
  }, [open]);
  useEffect(() => { listRef.current?.querySelector(`[data-i="${active}"]`)?.scrollIntoView({ block: "nearest" }); }, [active]);

  const pick = (choice: string) => {
    onChange(choice.startsWith("__new:") ? choice.slice(6) : choice);
    setOpen(false);
    setQuery("");
    inputRef.current?.blur();
  };

  let i = -1;
  return (
    <>
      <input
        ref={inputRef}
        value={open ? query : value}
        placeholder={open && value ? value : word === "provider" ? "Provider…" : "Vendor…"}
        onFocus={() => { setOpen(true); setQuery(""); setActive(0); }}
        onChange={(e) => { setQuery(e.target.value); setActive(0); setOpen(true); }}
        onKeyDown={(e) => {
          if (e.key === "ArrowDown") { e.preventDefault(); setActive((a) => Math.min(a + 1, choices.length - 1)); }
          else if (e.key === "ArrowUp") { e.preventDefault(); setActive((a) => Math.max(a - 1, 0)); }
          else if (e.key === "Enter") { e.preventDefault(); if (choices[active]) pick(choices[active]); }
          else if (e.key === "Escape" || e.key === "Tab") setOpen(false);
        }}
        aria-label={ariaLabel}
        role="combobox"
        aria-expanded={open}
        autoComplete="off"
        title={value}
        className={`${className} ${value || open ? "" : "placeholder-slate-500"}`}
      />
      {open && rect && createPortal(
        <div
          ref={listRef}
          role="listbox"
          style={{ position: "fixed", left: rect.left, top: rect.bottom + 4, width: Math.max(rect.width, 224), zIndex: 9999 }}
          className="max-h-72 overflow-y-auto rounded-lg border border-white/10 bg-slate-900 py-1 text-sm shadow-xl"
        >
          {shown.map((g) => (
            <div key={g.group || "list"}>
              {g.group && <div className="px-3 pb-1 pt-2 text-[10px] font-semibold uppercase tracking-wide text-slate-500">{g.group}</div>}
              {g.names.map((n) => {
                i++;
                const idx = i;
                return (
                  <button
                    key={n}
                    type="button"
                    data-i={idx}
                    onMouseDown={(e) => e.preventDefault()}
                    onMouseEnter={() => setActive(idx)}
                    onClick={() => pick(n)}
                    className={`block w-full px-3 py-1.5 text-left ${idx === active ? "bg-blue-600/30 text-white" : "text-slate-200"} ${n === value ? "font-semibold text-sky-300" : ""}`}
                  >
                    {n}
                  </button>
                );
              })}
            </div>
          ))}
          {typed && !exact && (
            <button
              type="button"
              data-i={flat.length}
              onMouseDown={(e) => e.preventDefault()}
              onMouseEnter={() => setActive(flat.length)}
              onClick={() => pick(`__new:${typed}`)}
              className={`block w-full border-t border-white/10 px-3 py-1.5 text-left text-sky-300 ${active === flat.length ? "bg-blue-600/30" : ""}`}
            >
              + Add new {word} “{typed}”
            </button>
          )}
          {!choices.length && <div className="px-3 py-2 text-xs text-slate-500">Type a name to add a new {word}.</div>}
        </div>,
        document.body,
      )}
    </>
  );
}

/** Pay periods that touch a month ("2026-11"), oldest first. */
function payPeriodsInMonth(ym: string): { start: string; end: string }[] {
  const b = monthBounds(ym);
  const out: { start: string; end: string }[] = [];
  for (let p = payPeriodContaining(b.from); p.start <= b.to; p = payPeriodContaining(addDaysISO(p.end, 1))) out.push(p);
  return out;
}

/** One more row on a multi-row line. */
interface ExtraRow {
  key: number;
  vendor: string;
  account: string;
  kind: string;
  /** "start|end" of a pay period, or "" for the month. */
  period: string;
  amount: string;
  notes: string;
  files: File[];
}

/**
 * "1,250.50" / "$1250" / "" → number (null when blank). Commas and a $ are
 * fine, so amounts can be typed the way they look on a bill.
 */
function parseAmount(raw: string | undefined): number | null {
  const v = (raw ?? "").replace(/[$,\s]/g, "");
  return v === "" ? null : Number(v);
}

/** Keep only what an amount can hold: digits, one dot, commas. */
const cleanAmount = (raw: string) => raw.replace(/[^\d.,]/g, "").replace(/(\..*)\./g, "$1");

/** Enter in an amount box jumps to the next one, like a spreadsheet. */
function nextAmountOnEnter(e: React.KeyboardEvent<HTMLInputElement>) {
  if (e.key !== "Enter") return;
  e.preventDefault();
  const boxes = Array.from(document.querySelectorAll<HTMLInputElement>("input[data-amount-box]"));
  boxes[boxes.indexOf(e.currentTarget) + 1]?.focus();
}

/**
 * Add: one branch, every column of the sheet filled in at once — Lease …
 * Operation, then the three payrolls. Each line has its own amount, notes
 * and files; Payroll Total / EXP TOTAL / TOTAL add up as she types. Saves
 * one bill per amount entered (blank lines are skipped), all with the same
 * bill date and billing period.
 */
function BranchSheetForm({
  companyId,
  existing,
  branchSuggestions,
  defaultBranch,
  defaultMonth,
  onClose,
  onSaved,
}: {
  companyId: string | null;
  /** Every saved bill — for "Already entered" and so Auto-fill never pulls a record twice. */
  existing: BranchExpense[];
  branchSuggestions: string[];
  defaultBranch: string;
  /** "2026-11" — the month in view on the page. */
  defaultMonth: string;
  onClose: () => void;
  onSaved: () => void;
}) {
  const [branch, setBranch] = useState(defaultBranch);
  // Saved as the 1st of the month — the sheet is by month.
  const [expenseDate, setExpenseDate] = useState(`${defaultMonth}-01`);
  const [periodStart, setPeriodStart] = useState("");
  const [periodEnd, setPeriodEnd] = useState("");
  const [amounts, setAmounts] = useState<Partial<Record<BranchExpenseCategory, string>>>({});
  const [lineNotes, setLineNotes] = useState<Partial<Record<BranchExpenseCategory, string>>>({});
  const [lineFiles, setLineFiles] = useState<Partial<Record<BranchExpenseCategory, File[]>>>({});
  const [saving, setSaving] = useState<{ done: number; total: number } | null>(null);
  const [err, setErr] = useState<string | null>(null);
  /** Lines filled by "Auto-fill from AHS" — the Expense Records behind each, saved with the bill. */
  const [autoLines, setAutoLines] = useState<Partial<Record<BranchExpenseCategory, AutoFillLine>>>({});
  const [autoBusy, setAutoBusy] = useState(false);
  const [autoMsg, setAutoMsg] = useState<string | null>(null);
  /** Auto-filled lines opened to show their records. */
  const [autoOpen, setAutoOpen] = useState<Set<BranchExpenseCategory>>(() => new Set());
  /** Saved lines unlocked to add a second, separate bill. */
  const [addAnother, setAddAnother] = useState<Set<BranchExpenseCategory>>(() => new Set());
  /** Saved lines opened to show what's in them. */
  const [savedOpen, setSavedOpen] = useState<Set<BranchExpenseCategory>>(() => new Set());
  // Each line's first row: its provider / vendor, Operation's type, a payroll's pay period ("start|end", "" = month).
  const [lineVendor, setLineVendor] = useState<Partial<Record<BranchExpenseCategory, string>>>({});
  /** Each line's first row: the account it was paid on. */
  const [lineAccount, setLineAccount] = useState<Partial<Record<BranchExpenseCategory, string>>>({});
  const [lineKind, setLineKind] = useState<Partial<Record<BranchExpenseCategory, string>>>({});
  const [linePeriod, setLinePeriod] = useState<Partial<Record<BranchExpenseCategory, string>>>({});
  /** More rows under a multi-row line ("+ Add line"). */
  const [extraRows, setExtraRows] = useState<Partial<Record<BranchExpenseCategory, ExtraRow[]>>>({});
  const nextRowKey = useRef(1);
  /** Payroll rows filled from payroll runs: "category|start|end" → each person's pay, saved with the bill. */
  const [payrollSrc, setPayrollSrc] = useState<Record<string, BranchExpenseLine[]>>({});
  /** Payroll lines the last auto-fill filled — taken back when the branch or month changes. */
  const payrollAutoRef = useRef<Set<BranchExpenseCategory>>(new Set());
  // Read by auto-fill, which runs from a timer after a branch / month change — the latest values, not that render's.
  const amountsRef = useRef(amounts);
  amountsRef.current = amounts;
  const extraRowsRef = useRef(extraRows);
  extraRowsRef.current = extraRows;

  const month = expenseDate.slice(0, 7);
  /** The branch as the list spells it, once what's typed is a known branch — auto-fill waits for that. */
  const knownBranch = branchSuggestions.find((b) => b.trim().toLowerCase() === branch.trim().toLowerCase()) ?? null;
  /** Bills already saved for this branch + month, per line. */
  const alreadyFor = (c: BranchExpenseCategory) =>
    branch.trim() ? existing.filter((b) => b.category === c && b.expenseDate.slice(0, 7) === month && sameBranch(b.branch, branch)) : [];
  /** A line that's already saved shows the saved bill, locked — unless "+ Add another" was pressed. */
  const isLocked = (c: BranchExpenseCategory) => alreadyFor(c).length > 0 && !addAnother.has(c);
  const savedSum = (c: BranchExpenseCategory) => alreadyFor(c).reduce((s, b) => s + b.amount, 0);

  // Expense Records + people, loaded once per form (switching branch / month re-uses them).
  const recordsRef = useRef<Promise<{ records: AutoFillRecord[]; users: ProfileRow[] }> | null>(null);
  const loadRecords = () => {
    if (!recordsRef.current) {
      recordsRef.current = Promise.all([getCompanyExpenses(), getCompanyUsers()]).then(([expenses, users]) => {
        const byId = new Map(users.map((u) => [u.id, u]));
        return { users, records: expenses.map((e): AutoFillRecord => {
          const p = byId.get(e.profileId);
          return {
            id: e.id, category: e.category, reimbursementType: e.reimbursementType, status: e.status, selfFiled: isSelfFiledExpense(e), expenseDate: e.expenseDate,
            amount: e.amount, branch: p?.assigned_branch || "", destination: e.toLocation, person: p?.display_name || p?.email || "Unknown", description: e.description || "",
            fromLocation: e.fromLocation, toLocation: e.toLocation, pickupDate: e.pickupDate, returnDate: e.returnDate,
          };
        }) };
      });
      recordsRef.current.catch(() => { recordsRef.current = null; });
    }
    return recordsRef.current;
  };

  // Picking the branch and month fills the lines by itself. A new branch / month first takes back what the
  // last auto-fill put in (amounts and notes still as it left them), so nothing from the other branch stays.
  const autoLinesRef = useRef(autoLines);
  autoLinesRef.current = autoLines;
  useEffect(() => {
    const prev = autoLinesRef.current;
    if (Object.keys(prev).length) {
      setAmounts((a) => { const n = { ...a }; for (const c of AUTO_FILL_CATEGORIES) if (prev[c] && n[c] === prev[c]!.total.toFixed(2)) delete n[c]; return n; });
      setLineNotes((a) => { const n = { ...a }; for (const c of AUTO_FILL_CATEGORIES) if (prev[c] && n[c] === autoFillNote(prev[c]!)) delete n[c]; return n; });
    }
    setAutoLines({});
    setAutoOpen(new Set());
    setAddAnother(new Set());
    setSavedOpen(new Set());
    setLinePeriod({});
    const payAuto = payrollAutoRef.current;
    if (payAuto.size) {
      setAmounts((a) => { const n = { ...a }; for (const c of payAuto) delete n[c]; return n; });
      setLineNotes((a) => { const n = { ...a }; for (const c of payAuto) if ((n[c] ?? "").startsWith("From payroll")) delete n[c]; return n; });
      setExtraRows((p) => { const n = { ...p }; for (const c of payAuto) n[c] = []; return n; });
      payrollAutoRef.current = new Set();
    }
    setPayrollSrc({});
    setExtraRows((p) => { const n: typeof p = {}; for (const k of Object.keys(p) as BranchExpenseCategory[]) n[k] = p[k]!.map((r) => ({ ...r, period: "" })); return n; });
    setAutoMsg(null);
    if (!knownBranch || !month) return;
    const t = setTimeout(() => void autoFill(), 250);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [knownBranch, month]);

  const autoFill = async () => {
    if (!branch.trim()) return;
    setAutoBusy(true);
    setAutoMsg(null);
    try {
      const { records, users } = await loadRecords();
      const result = buildAutoFill(records, branch, month, usedRecordIds(existing));
      const filled: Partial<Record<BranchExpenseCategory, AutoFillLine>> = {};
      const said: string[] = [];
      for (const c of AUTO_FILL_CATEGORIES) {
        const r = result[c];
        const label = BRANCH_EXPENSE_LABEL[c];
        if (alreadyFor(c).length) { said.push(`${label}: saved already${r.records.length ? ` (${r.records.length} new record${r.records.length === 1 ? "" : "s"} not added — use + Add another)` : ""}`); continue; }
        if (!r.records.length) { said.push(`${label}: nothing${r.alreadyUsed ? ` new (${r.alreadyUsed} already in a saved bill)` : ""}${r.waiting ? ` (${r.waiting} waiting for approval)` : ""}`); continue; }
        filled[c] = r;
        said.push(`${label}: ${fmtMoney(r.total)} from ${r.records.length} record${r.records.length === 1 ? "" : "s"}`);
      }
      setAutoLines(filled);
      setAmounts((prev) => {
        const next = { ...prev };
        for (const c of AUTO_FILL_CATEGORIES) if (filled[c]) next[c] = filled[c]!.total.toFixed(2);
        return next;
      });
      setLineNotes((prev) => {
        const next = { ...prev };
        for (const c of AUTO_FILL_CATEGORIES) if (filled[c] && !(prev[c] ?? "").trim()) next[c] = autoFillNote(filled[c]!);
        return next;
      });
      // Payroll — generated payroll runs, one row per pay period (a period counts in the month it ends).
      // Only fills a payroll line that's empty: nothing typed, no extra rows, nothing saved for it.
      const payCats = PAYROLL_FILL_CATEGORIES.filter((c) => !alreadyFor(c).length && !(amountsRef.current[c] ?? "").trim() && !(extraRowsRef.current[c]?.length) && !payrollAutoRef.current.has(c));
      if (payCats.length) {
        try {
          const b = monthBounds(month);
          const fill = buildPayrollFill(await getPayrollPays(b.from, b.to, users, existing), branch, month, usedRecordIds(existing));
          const src: Record<string, BranchExpenseLine[]> = {};
          const filledCats = new Set<BranchExpenseCategory>();
          for (const c of payCats) {
            const periods = fill[c];
            const label = BRANCH_EXPENSE_LABEL[c];
            if (!periods.length) { said.push(`${label}: not generated or reviewed yet`); continue; }
            filledCats.add(c);
            for (const p of periods) src[`${c}|${p.start}|${p.end}`] = p.pays.map(payrollBillLine);
            const [first, ...rest] = periods;
            setAmounts((a) => ({ ...a, [c]: first.total.toFixed(2) }));
            setLinePeriod((a) => ({ ...a, [c]: `${first.start}|${first.end}` }));
            setLineNotes((a) => ({ ...a, [c]: payrollNote(first) }));
            setExtraRows((a) => ({
              ...a,
              [c]: rest.map((p) => ({ key: nextRowKey.current++, vendor: "", account: "", kind: "", period: `${p.start}|${p.end}`, amount: p.total.toFixed(2), notes: payrollNote(p), files: [] })),
            }));
            said.push(`${label}: ${fmtMoney(periods.reduce((t, p) => t + p.total, 0))} from ${periods.length} pay period${periods.length === 1 ? "" : "s"}`);
          }
          payrollAutoRef.current = filledCats;
          setPayrollSrc(src);
        } catch (e) {
          said.push(`Payroll: couldn't load (${e instanceof Error ? e.message : String(e)})`);
        }
      }
      // Trips this month whose destination isn't a branch we know — their money would land nowhere, so say so.
      const known = new Set(branchSuggestions.map((b) => b.trim().toLowerCase()));
      const stray = records.filter((r) => r.destination?.trim() && r.status !== "Rejected" && r.amount > 0 && r.expenseDate.slice(0, 7) === month && !known.has(r.destination.trim().toLowerCase()));
      if (stray.length) said.push(`⚠ ${stray.length} trip record${stray.length === 1 ? "" : "s"} this month go to a destination that isn't a branch (${Array.from(new Set(stray.map((r) => r.destination!.trim()))).join(", ")}) — not filled anywhere`);
      setAutoMsg(said.join(" · "));
    } catch (e) {
      setAutoMsg(`Couldn't load Expense Records: ${e instanceof Error ? e.message : String(e)}`);
    } finally {
      setAutoBusy(false);
    }
  };

  const num = (c: BranchExpenseCategory) => parseAmount(amounts[c]);
  const rowsOf = (c: BranchExpenseCategory) => extraRows[c] ?? [];
  const withKind = (kind: string | undefined, notes: string) => (kind ? (notes.trim() ? `${kind} · ${notes.trim()}` : kind) : notes);
  /** Every bill this form will save: each line's first row, then its extra rows — blank amounts skipped. */
  const entries = BRANCH_EXPENSE_CATEGORIES.flatMap((c) => {
    const out: { c: BranchExpenseCategory; label: string; amount: number; vendor: string; account: string; notes: string; files: File[]; period: string; auto: boolean }[] = [];
    const main = isLocked(c) ? null : num(c);
    if (main != null) out.push({ c, label: BRANCH_EXPENSE_LABEL[c], amount: main, vendor: lineVendor[c] ?? "", account: lineAccount[c] ?? "", notes: withKind(lineKind[c], lineNotes[c] ?? ""), files: lineFiles[c] ?? [], period: linePeriod[c] ?? "", auto: !!autoLines[c] });
    for (const r of rowsOf(c)) {
      const n = parseAmount(r.amount);
      if (n != null) out.push({ c, label: `${BRANCH_EXPENSE_LABEL[c]} (another line)`, amount: n, vendor: r.vendor, account: r.account, notes: withKind(r.kind, r.notes), files: r.files, period: r.period, auto: false });
    }
    return out;
  });
  const entered = Array.from(new Set(entries.map((e) => e.c)));
  const badEntry = entries.find((e) => !isFinite(e.amount) || e.amount < 0);
  // Notes or files on a row with no amount — easy to miss, so it's flagged.
  const orphan =
    BRANCH_EXPENSE_CATEGORIES.find((c) => !isLocked(c) && num(c) == null && ((lineNotes[c] ?? "").trim() || (lineFiles[c]?.length ?? 0) > 0)) ??
    BRANCH_EXPENSE_CATEGORIES.find((c) => rowsOf(c).some((r) => parseAmount(r.amount) == null && (r.notes.trim() || r.files.length)));
  // The month's whole row: what's saved already plus what's being added now.
  const sumCats = (cats: BranchExpenseCategory[]) =>
    cats.reduce((s, c) => s + savedSum(c) + entries.filter((e) => e.c === c && isFinite(e.amount)).reduce((t, e) => t + e.amount, 0), 0);
  const savedCount = BRANCH_EXPENSE_CATEGORIES.filter((c) => alreadyFor(c).length).length;
  const payrollTotal = sumCats(PAYROLL_CATS);
  const expTotal = sumCats(EXPENSE_CATS);

  const problem =
    !branch.trim() ? "Pick or type the branch."
    : !expenseDate ? "Pick the month."
    : entries.length === 0 ? (savedCount ? "Everything filled here is saved already — fill in a blank line to add it." : "Fill in at least one line.")
    : badEntry ? `${badEntry.label}: enter a valid amount.`
    : orphan ? `${BRANCH_EXPENSE_LABEL[orphan]} has notes or files but no amount.`
    : periodStart && periodEnd && periodStart > periodEnd ? "The billing period ends before it starts."
    : null;

  const save = async () => {
    if (problem || saving) return;
    if (!companyId) { setErr("No company — sign in again."); return; }
    setErr(null);
    setSaving({ done: 0, total: entries.length });
    let done = 0;
    try {
      for (const e of entries) {
        const c = e.c;
        // A payroll row's pay period is its billing period; otherwise the form's.
        const [ps, pe] = e.period ? e.period.split("|") : [periodStart, periodEnd];
        const id = await addBranchExpense({
          branch, category: c, otherLabel: "", vendor: e.auto ? "AHS Expense Records" : e.vendor.trim(), accountNumber: e.account, amount: e.amount, expenseDate,
          periodStart: ps || null, periodEnd: pe || null, notes: e.notes, receipts: [],
        }, e.auto ? autoLines[c]?.records.map(toBillLine) ?? [] : e.period ? payrollSrc[`${c}|${e.period}`] ?? [] : []);
        const files = e.files;
        if (files.length) {
          const uploaded: BranchExpenseFile[] = [];
          for (const f of files) {
            const r = await uploadExpenseReceipt(companyId, `branch-${id}`, f);
            uploaded.push({ url: r.url, path: r.fullPath, name: f.name });
          }
          await setBranchExpenseReceipts(id, uploaded);
        }
        done++;
        setSaving({ done, total: entries.length });
      }
      onSaved();
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      setErr(done ? `Saved ${done} of ${entries.length}, then: ${msg}. Close and check the list before saving again.` : msg);
      setSaving(null);
    }
  };

  const input = "w-full rounded-lg border border-white/10 bg-slate-800/50 p-2 text-sm text-white placeholder-slate-500 [color-scheme:dark] focus:border-blue-500 focus:outline-none";
  const label = "mb-1 block text-xs uppercase text-slate-400";
  const cell = "rounded-md border border-white/10 bg-slate-800/50 py-1.5 text-sm text-white placeholder-slate-600 focus:border-blue-500 focus:outline-none";

  /** Providers added beyond Accounting's list (BRANCH_EXPENSE_PROVIDERS): every one saved on a bill before, plus any typed in this form. */
  const vendorOptions = (c: BranchExpenseCategory) => {
    const builtIn = new Set((BRANCH_EXPENSE_PROVIDERS[c] ?? []).flatMap((g) => g.names.map((n) => n.toLowerCase())));
    const set = new Set<string>();
    for (const b of existing) if (b.category === c && b.vendor.trim() && !SYSTEM_VENDORS.has(b.vendor.trim())) set.add(b.vendor.trim());
    if (lineVendor[c]?.trim()) set.add(lineVendor[c]!.trim());
    for (const r of rowsOf(c)) if (r.vendor.trim()) set.add(r.vendor.trim());
    return Array.from(set).filter((v) => !builtIn.has(v.toLowerCase())).sort((a, b) => a.localeCompare(b));
  };
  const picker = "rounded-md border border-white/10 bg-slate-800/50 py-1.5 pl-2 pr-6 text-sm text-white [color-scheme:dark] focus:border-blue-500 focus:outline-none";
  // Render calls (not components), so typing never loses focus.
  const vendorPick = (c: BranchExpenseCategory, value: string, set: (v: string) => void) => {
    const added = vendorOptions(c);
    const groups = [...(BRANCH_EXPENSE_PROVIDERS[c] ?? [])];
    if (added.length) groups.push({ group: groups.length ? "Added" : "", names: added });
    return (
      <ProviderCombo
        value={value}
        onChange={set}
        groups={groups}
        word={providerWord(c)}
        ariaLabel={`${BRANCH_EXPENSE_LABEL[c]} ${providerWord(c)}`}
        className={`${picker} w-44 shrink-0`}
      />
    );
  };
  const kindPick = (value: string, set: (v: string) => void) => (
    <select value={value} onChange={(e) => set(e.target.value)} aria-label="Operation type" className={`${picker} w-32 shrink-0 ${value ? "" : "text-slate-500"}`}>
      <option value="" className="bg-slate-800 text-slate-400">Type…</option>
      {OPERATION_TYPES.map((k) => <option key={k} value={k} className="bg-slate-800 text-white">{k}</option>)}
    </select>
  );
  const periodPick = (value: string, set: (v: string) => void) => (
    <select value={value} onChange={(e) => set(e.target.value)} aria-label="Pay period" className={`${picker} w-48 shrink-0`}>
      <option value="" className="bg-slate-800 text-white">Whole month</option>
      {payPeriodsInMonth(month).map((p) => (
        <option key={p.start} value={`${p.start}|${p.end}`} className="bg-slate-800 text-white">{fmtDay(p.start).replace(/, \d{4}$/, "")} – {fmtDay(p.end).replace(/, \d{4}$/, "")}</option>
      ))}
    </select>
  );
  /** The pickers in front of a row's notes: provider / vendor, Operation's type, or a payroll's pay period. */
  const pickers = (c: BranchExpenseCategory, row: { vendor: string; kind: string; period: string }, set: (patch: Partial<ExtraRow>) => void) => (
    <>
      {c === "operation" && kindPick(row.kind, (kind) => set({ kind }))}
      {PROVIDER_CATS.has(c) && vendorPick(c, row.vendor, (vendor) => set({ vendor }))}
      {PAYROLL_CATEGORIES.has(c) && periodPick(row.period, (period) => set({ period }))}
    </>
  );
  const accountBox = (c: BranchExpenseCategory, value: string, set: (v: string) => void) =>
    PAYROLL_CATEGORIES.has(c) ? null : (
      <input
        type="text"
        value={value}
        onChange={(e) => set(e.target.value)}
        placeholder="Account #"
        title="The account it was paid on (provider account # / card or bank account)"
        aria-label={`${BRANCH_EXPENSE_LABEL[c]} account number`}
        className={`${cell} w-28 shrink-0 px-2 font-mono text-xs`}
      />
    );
  const addRow = (c: BranchExpenseCategory) =>
    setExtraRows((p) => ({ ...p, [c]: [...(p[c] ?? []), { key: nextRowKey.current++, vendor: "", account: "", kind: "", period: "", amount: "", notes: "", files: [] }] }));
  const patchRow = (c: BranchExpenseCategory, key: number, patch: Partial<ExtraRow>) =>
    setExtraRows((p) => ({ ...p, [c]: (p[c] ?? []).map((r) => (r.key === key ? { ...r, ...patch } : r)) }));
  const removeRow = (c: BranchExpenseCategory, key: number) => setExtraRows((p) => ({ ...p, [c]: (p[c] ?? []).filter((r) => r.key !== key) }));

  /** An extra row under a multi-row line. */
  const extraRow = (c: BranchExpenseCategory, r: ExtraRow) => (
    <div key={r.key} className="mt-1 grid grid-cols-[12rem_8.5rem_1fr_auto] items-center gap-2">
      <span className="flex items-center justify-end gap-1 pr-1 text-[11px] text-slate-500">
        ↳ another line
        <button type="button" onClick={() => removeRow(c, r.key)} aria-label="Remove this line" title="Remove this line" className="rounded p-0.5 text-slate-500 hover:bg-white/10 hover:text-white"><X className="h-3 w-3" /></button>
      </span>
      <span className="relative">
        <span className="pointer-events-none absolute left-2 top-1/2 -translate-y-1/2 text-xs text-slate-500">$</span>
        <input
          type="text" inputMode="decimal" autoComplete="off" data-amount-box
          value={r.amount}
          onChange={(e) => patchRow(c, r.key, { amount: cleanAmount(e.target.value) })}
          onKeyDown={nextAmountOnEnter}
          onFocus={(e) => e.currentTarget.select()}
          placeholder="0.00"
          aria-label={`${BRANCH_EXPENSE_LABEL[c]} amount (another line)`}
          className={`${cell} w-full pl-5 pr-2 text-right tabular-nums`}
        />
      </span>
      <span className="flex min-w-0 gap-2">
        {pickers(c, r, (patch) => patchRow(c, r.key, patch))}
        {accountBox(c, r.account, (account) => patchRow(c, r.key, { account }))}
        <input type="text" value={r.notes} onChange={(e) => patchRow(c, r.key, { notes: e.target.value })} placeholder="Notes" aria-label={`${BRANCH_EXPENSE_LABEL[c]} notes (another line)`} className={`${cell} min-w-0 flex-1 px-2`} />
      </span>
      <span className="flex items-center gap-1">
        <label className={`inline-flex cursor-pointer items-center gap-1 rounded-md px-2 py-1.5 text-xs font-semibold transition ${r.files.length ? "bg-blue-500/20 text-blue-200 hover:bg-blue-500/30" : "bg-slate-700 text-slate-200 hover:bg-slate-600"}`} title={r.files.length ? r.files.map((x) => x.name).join("\n") : "Attach a bill or receipt"}>
          <Paperclip className="h-3.5 w-3.5" />
          {r.files.length ? r.files.length : "Attach"}
          <input type="file" multiple accept="image/*,application/pdf" className="sr-only" aria-label="Files (another line)" onChange={(e) => { const picked = Array.from(e.target.files ?? []); patchRow(c, r.key, { files: [...r.files, ...picked] }); e.target.value = ""; }} />
        </label>
      </span>
    </div>
  );

  // A render call, not a component — a component declared in here would lose focus on every keystroke.
  const line = (c: BranchExpenseCategory) => {
    const files = lineFiles[c] ?? [];
    const already = alreadyFor(c);
    const auto = autoLines[c];
    const autoEdited = auto && num(c) != null && Math.abs((num(c) ?? 0) - auto.total) >= 0.01;
    if (isLocked(c)) {
      // Saved already for this branch + month — shown so the form reads like the whole sheet row, not editable here.
      const notes = already.map((b) => b.notes).filter(Boolean).join(" | ");
      return (
        <div key={c} className="px-1 py-1">
          <div className="grid grid-cols-[12rem_8.5rem_1fr_auto] items-center gap-2">
            <span className="flex items-center gap-2 text-xs text-slate-200">
              <span className={`h-2.5 w-2.5 shrink-0 rounded-full ${CAT_COLOR[c]}`} aria-hidden />
              {BRANCH_EXPENSE_LABEL[c]}
            </span>
            <button
              type="button"
              onClick={() => setSavedOpen((p) => { const n = new Set(p); if (n.has(c)) n.delete(c); else n.add(c); return n; })}
              aria-expanded={savedOpen.has(c)}
              title={savedOpen.has(c) ? "Hide the details" : "Show what's in this saved line"}
              className="flex items-center justify-end gap-1.5 rounded-md border border-sky-500/30 bg-sky-500/10 px-2 py-1.5 text-sm tabular-nums text-sky-100 transition hover:border-sky-400/70 hover:bg-sky-500/20"
            >
              {savedOpen.has(c) ? <ChevronDown className="h-3 w-3 text-sky-300" /> : <ChevronRight className="h-3 w-3 text-sky-300" />}
              <span className="rounded bg-sky-500/20 px-1 text-[9px] font-bold uppercase tracking-wide text-sky-300">Saved</span>
              {fmtMoney(savedSum(c))}
            </button>
            <span className="truncate rounded-md border border-white/5 bg-slate-800/30 px-2 py-1.5 text-sm text-slate-400" title={notes}>
              {notes || <span className="text-slate-600">{already.length} bill{already.length === 1 ? "" : "s"} saved{already[0]?.createdByName ? ` by ${already[0].createdByName}` : ""}</span>}
            </span>
            <button
              type="button"
              onClick={() => setAddAnother((p) => new Set(p).add(c))}
              title={`Add a second, separate ${BRANCH_EXPENSE_LABEL[c]} bill for ${branch.trim()}, ${monthLabel(month)}`}
              className="whitespace-nowrap rounded-md bg-slate-700 px-2 py-1.5 text-xs font-semibold text-slate-200 hover:bg-slate-600"
            >
              + Add another
            </button>
          </div>
          {savedOpen.has(c) && (
            <div className="ml-[12.5rem] mt-1 space-y-2">
              {already.map((b) => {
                const lines = b.lineItems;
                const records = lines.some((l) => l.sourceId);
                const showTime = lines.some((l) => l.time);
                const showVehicle = lines.some((l) => l.vehicle);
                return (
                  <div key={b.id} className="overflow-x-auto rounded-md border border-sky-500/20 bg-slate-950/60">
                    <div className="flex flex-wrap items-center gap-x-3 gap-y-0.5 border-b border-white/10 px-2 py-1.5 text-[11px] text-slate-400">
                      <span className="font-semibold text-sky-200">{fmtMoney(b.amount)}</span>
                      {b.vendor && <span>{b.vendor}</span>}
                      {(b.periodStart || b.periodEnd) && <span>{fmtDay(b.periodStart) || "…"} – {fmtDay(b.periodEnd) || "…"}</span>}
                      <span>Added by {b.createdByName ?? "—"} · {fmtDay(b.createdAt.slice(0, 10))}</span>
                      {b.receipts.length > 0 && <span>{b.receipts.length} file{b.receipts.length === 1 ? "" : "s"}</span>}
                      {!lines.length && b.notes && <span className="text-slate-300">“{b.notes}”</span>}
                    </div>
                    {lines.length > 0 ? (
                      <div className="max-h-64 overflow-y-auto">
                        <table className="w-full text-[11px]">
                          <thead className="sticky top-0 bg-slate-950">
                            <tr className="text-left text-[10px] font-semibold uppercase text-slate-500">
                              <th className="px-2 py-1">Date</th>
                              {showTime && <th className="px-2 py-1">Time</th>}
                              <th className="px-2 py-1">{records ? "Employee" : "Driver"}</th>
                              {showVehicle && <th className="px-2 py-1">Vehicle</th>}
                              <th className="px-2 py-1">Type</th>
                              <th className="px-2 py-1">{records ? "Description" : "Station"}</th>
                              <th className="px-2 py-1">{records ? "Where / dates" : "Address"}</th>
                              <th className="px-2 py-1 text-right">Amount</th>
                            </tr>
                          </thead>
                          <tbody>
                            {lines.map((l, i) => (
                              <tr key={i} className="border-t border-white/5">
                                <td className="whitespace-nowrap px-2 py-1 tabular-nums text-slate-300">{fmtDay(l.date) || "—"}</td>
                                {showTime && <td className="whitespace-nowrap px-2 py-1 tabular-nums text-slate-400">{l.time || "—"}</td>}
                                <td className="whitespace-nowrap px-2 py-1 font-medium text-slate-200">{l.driver}</td>
                                {showVehicle && <td className="max-w-[160px] truncate px-2 py-1 text-slate-400" title={l.vehicle}>{l.vehicle || "—"}</td>}
                                <td className="whitespace-nowrap px-2 py-1 text-slate-400">{l.service || "—"}</td>
                                <td className="max-w-[220px] truncate px-2 py-1 text-slate-300" title={l.merchant}>{l.merchant || "—"}</td>
                                <td className="max-w-[240px] truncate px-2 py-1 text-slate-400" title={l.address}>{l.address || "—"}</td>
                                <td className="whitespace-nowrap px-2 py-1 text-right font-mono text-emerald-300">{fmtMoney(Number(l.amount) || 0)}</td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                    ) : (
                      <p className="px-2 py-1.5 text-[11px] text-slate-500">Typed in by hand — no line-by-line details.</p>
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </div>
      );
    }
    return (
      <div key={c} className="px-1 py-1">
      <div className="grid grid-cols-[12rem_8.5rem_1fr_auto] items-center gap-2">
        <span className="flex items-center gap-2 text-xs text-slate-200">
          <span className={`h-2.5 w-2.5 shrink-0 rounded-full ${CAT_COLOR[c]}`} aria-hidden />
          {BRANCH_EXPENSE_LABEL[c]}
        </span>
        <span className="relative">
          <span className="pointer-events-none absolute left-2 top-1/2 -translate-y-1/2 text-xs text-slate-500">$</span>
          <input
            type="text"
            inputMode="decimal"
            autoComplete="off"
            data-amount-box
            value={amounts[c] ?? ""}
            onChange={(e) => setAmounts((prev) => ({ ...prev, [c]: cleanAmount(e.target.value) }))}
            onKeyDown={nextAmountOnEnter}
            onFocus={(e) => e.currentTarget.select()}
            placeholder="0.00"
            aria-label={`${BRANCH_EXPENSE_LABEL[c]} amount`}
            className={`${cell} w-full pl-5 pr-2 text-right tabular-nums ${auto ? "!border-emerald-500/50 !bg-emerald-500/10" : already.length ? "!border-amber-500/50" : ""}`}
          />
        </span>
        <span className="flex min-w-0 gap-2">
          {MULTI_CATS.has(c) && pickers(c, { vendor: lineVendor[c] ?? "", kind: lineKind[c] ?? "", period: linePeriod[c] ?? "" }, (patch) => {
            if (patch.vendor !== undefined) setLineVendor((p) => ({ ...p, [c]: patch.vendor }));
            if (patch.kind !== undefined) setLineKind((p) => ({ ...p, [c]: patch.kind }));
            if (patch.period !== undefined) setLinePeriod((p) => ({ ...p, [c]: patch.period }));
          })}
          {accountBox(c, lineAccount[c] ?? "", (v) => setLineAccount((p) => ({ ...p, [c]: v })))}
          <input
            type="text"
            value={lineNotes[c] ?? ""}
            onChange={(e) => setLineNotes((prev) => ({ ...prev, [c]: e.target.value }))}
            placeholder="Notes"
            aria-label={`${BRANCH_EXPENSE_LABEL[c]} notes`}
            className={`${cell} min-w-0 flex-1 px-2`}
          />
        </span>
        <span className="flex items-center gap-1">
          <label
            className={`inline-flex cursor-pointer items-center gap-1 rounded-md px-2 py-1.5 text-xs font-semibold transition ${files.length ? "bg-blue-500/20 text-blue-200 hover:bg-blue-500/30" : "bg-slate-700 text-slate-200 hover:bg-slate-600"}`}
            title={files.length ? files.map((f) => f.name).join("\n") : `Attach a bill or receipt to ${BRANCH_EXPENSE_LABEL[c]}`}
          >
            <Paperclip className="h-3.5 w-3.5" />
            {files.length ? files.length : "Attach"}
            <input
              type="file"
              multiple
              accept="image/*,application/pdf"
              className="sr-only"
              aria-label={`${BRANCH_EXPENSE_LABEL[c]} files`}
              onChange={(e) => { const picked = Array.from(e.target.files ?? []); setLineFiles((prev) => ({ ...prev, [c]: [...(prev[c] ?? []), ...picked] })); e.target.value = ""; }}
            />
          </label>
          {files.length > 0 && (
            <button type="button" onClick={() => setLineFiles((prev) => ({ ...prev, [c]: [] }))} aria-label={`Remove ${BRANCH_EXPENSE_LABEL[c]} files`} title="Remove these files" className="rounded p-1 text-slate-400 hover:bg-white/10 hover:text-white">
              <X className="h-3.5 w-3.5" />
            </button>
          )}
        </span>
      </div>
      {rowsOf(c).map((r) => extraRow(c, r))}
      {MULTI_CATS.has(c) && (
        <button type="button" onClick={() => addRow(c)} className="ml-[12.5rem] mt-0.5 text-[11px] font-semibold text-sky-300 hover:text-sky-200 hover:underline">
          + Add line{PROVIDER_CATS.has(c) ? ` (another ${providerWord(c)})` : " (another pay period)"}
        </button>
      )}
      {(auto || already.length > 0) && (
        <div className="ml-[12.5rem] mt-0.5 flex flex-wrap gap-x-3 text-[11px]">
          {auto && (
            <span className="text-emerald-300">
              <button
                type="button"
                onClick={() => setAutoOpen((p) => { const n = new Set(p); if (n.has(c)) n.delete(c); else n.add(c); return n; })}
                aria-expanded={autoOpen.has(c)}
                title={autoOpen.has(c) ? "Hide the records" : "See the records behind this amount"}
                className="inline-flex items-center gap-0.5 hover:text-emerald-200 hover:underline"
              >
                {autoOpen.has(c) ? <ChevronDown className="h-3 w-3" /> : <ChevronRight className="h-3 w-3" />}
                Auto-filled: {auto.records.length} Expense Record{auto.records.length === 1 ? "" : "s"} ({fmtMoney(auto.total)}){auto.waiting ? ` · ${auto.waiting} more waiting for approval, not included` : ""}
              </button>
              {autoEdited && <span className="text-amber-300"> · amount changed by hand</span>}
              <button
                type="button"
                onClick={() => { setAutoLines((p) => { const n = { ...p }; delete n[c]; return n; }); setAmounts((p) => ({ ...p, [c]: "" })); setLineNotes((p) => ({ ...p, [c]: (p[c] ?? "") === autoFillNote(auto) ? "" : p[c] })); }}
                className="ml-2 text-slate-400 underline hover:text-white"
              >
                Clear
              </button>
            </span>
          )}
          {already.length > 0 && (
            <span className="text-amber-300">
              Saved already: {already.map((b) => fmtMoney(b.amount)).join(" + ")} — this adds a separate bill.
              <button type="button" onClick={() => { setAddAnother((p) => { const n = new Set(p); n.delete(c); return n; }); setAmounts((p) => ({ ...p, [c]: "" })); }} className="ml-2 text-slate-400 underline hover:text-white">Cancel</button>
            </span>
          )}
        </div>
      )}
      {auto && autoOpen.has(c) && (
        <div className="ml-[12.5rem] mt-1 overflow-x-auto rounded-md border border-emerald-500/20 bg-slate-950/60">
          <table className="w-full text-[11px]">
            <thead>
              <tr className="text-left text-[10px] font-semibold uppercase text-slate-500">
                <th className="px-2 py-1">Date</th>
                <th className="px-2 py-1">Employee</th>
                <th className="px-2 py-1">Type</th>
                <th className="px-2 py-1">Status</th>
                <th className="px-2 py-1">Description</th>
                <th className="px-2 py-1">Original → Destination</th>
                <th className="px-2 py-1 text-right">Amount</th>
              </tr>
            </thead>
            <tbody>
              {auto.records.map((r) => (
                <tr key={r.id} className="border-t border-white/5">
                  <td className="whitespace-nowrap px-2 py-1 tabular-nums text-slate-300">{fmtDay(r.expenseDate)}{r.pickupDate || r.returnDate ? <div className="text-[10px] text-slate-500">{fmtDay(r.pickupDate) || "…"} – {fmtDay(r.returnDate) || "…"}</div> : null}</td>
                  <td className="whitespace-nowrap px-2 py-1 font-medium text-slate-200">{r.person}</td>
                  <td className="whitespace-nowrap px-2 py-1 text-slate-400">{r.reimbursementType || r.category}</td>
                  <td className={`whitespace-nowrap px-2 py-1 ${r.status === "Reimbursed" ? "text-emerald-300" : "text-sky-300"}`}>{r.status === "Pending" ? "Booked" : r.status}</td>
                  <td className="max-w-[260px] truncate px-2 py-1 text-slate-400" title={r.description}>{r.description || "—"}</td>
                  <td className="whitespace-nowrap px-2 py-1 text-slate-300">{r.destination?.trim() ? <>{r.branch || "—"} → <span className="text-sky-300">{r.destination.trim()}</span></> : r.branch || "—"}</td>
                  <td className="whitespace-nowrap px-2 py-1 text-right font-mono text-emerald-300">{fmtMoney(r.amount)}</td>
                </tr>
              ))}
            </tbody>
            <tfoot>
              <tr className="border-t border-white/10">
                <td colSpan={6} className="px-2 py-1 text-right text-[11px] font-semibold text-slate-300">Total of {auto.records.length} record{auto.records.length === 1 ? "" : "s"}</td>
                <td className="px-2 py-1 text-right font-mono font-bold text-emerald-400">{fmtMoney(auto.total)}</td>
              </tr>
            </tfoot>
          </table>
        </div>
      )}
      </div>
    );
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4 backdrop-blur-sm" onClick={() => !saving && onClose()}>
      <div role="dialog" aria-modal="true" aria-labelledby="branch-sheet-title" className="max-h-[94vh] w-full max-w-7xl overflow-y-auto rounded-lg border border-white/10 bg-slate-900 p-6" onClick={(e) => e.stopPropagation()}>
        <div className="mb-4 flex items-start justify-between">
          <div>
            <h3 id="branch-sheet-title" className="text-lg font-bold text-white">Add branch expenses</h3>
            <p className="text-xs text-slate-400">Fill in every line for the branch at once — each with its own notes and files. Leave a line blank if there's nothing for it. Enter jumps to the next amount.</p>
          </div>
          <button type="button" onClick={onClose} disabled={!!saving} aria-label="Close" className="p-1 text-slate-400 hover:text-white"><X className="h-4 w-4" /></button>
        </div>

        <div className="grid gap-3 sm:grid-cols-3">
          <div>
            <label className={label} htmlFor="bs-branch">Branch <span className="normal-case text-red-400">*</span></label>
            <select id="bs-branch" value={branch} onChange={(e) => setBranch(e.target.value)} className={`${input} cursor-pointer ${branch ? "" : "text-slate-500"}`}>
              <option value="" className="bg-slate-800 text-slate-400">Pick a branch</option>
              {branch && !branchSuggestions.includes(branch) && <option value={branch} className="bg-slate-800 text-white">{branch}</option>}
              {branchSuggestions.map((x) => <option key={x} value={x} className="bg-slate-800 text-white">{x}</option>)}
            </select>
          </div>
          <div>
            <label className={label} htmlFor="bs-date">Month <span className="normal-case text-red-400">*</span></label>
            <input id="bs-date" type="month" value={expenseDate.slice(0, 7)} onChange={(e) => e.target.value && setExpenseDate(`${e.target.value}-01`)} className={input} />
          </div>
          <div>
            <span className={label}>Billing period (optional)</span>
            <div className="grid grid-cols-2 gap-2">
              <input type="date" value={periodStart} onChange={(e) => setPeriodStart(e.target.value)} aria-label="Billing period start" className={input} />
              <input type="date" value={periodEnd} min={periodStart || undefined} onChange={(e) => setPeriodEnd(e.target.value)} aria-label="Billing period end" className={input} />
            </div>
          </div>
        </div>

        {/* Travel / Lodging, Food, Rental Car, Gas and Equipment / Office Supplies from Expense Records — each record only ever in one bill. */}
        <div className="mt-4 flex flex-wrap items-center gap-3 rounded-lg border border-emerald-500/20 bg-emerald-500/5 px-3 py-2">
          <span className="inline-flex shrink-0 items-center gap-1.5 text-xs font-semibold text-emerald-300">
            {autoBusy ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Download className="h-3.5 w-3.5" />}
            {autoBusy ? "Filling from AHS…" : knownBranch ? `From AHS · ${knownBranch}, ${monthLabel(month)}` : "Auto-fill from AHS"}
          </span>
          <span className="flex-1 text-[11px] text-slate-400">
            {!knownBranch
              ? "Pick the branch and month — Travel / Lodging, Food, Rental Car, Gas and Equipment / Office Supplies fill in from Expense Records by themselves (Flash Tech trips count for their destination branch), and lines already saved for that month show as Saved."
              : autoMsg ?? "Checking Expense Records…"}
          </span>
          {knownBranch && !autoBusy && (
            <button type="button" onClick={() => void autoFill()} disabled={!!saving} title="Check Expense Records again" className="shrink-0 text-[11px] font-semibold text-emerald-300 underline hover:text-emerald-200">
              Refresh
            </button>
          )}
        </div>

        <div className="mt-3 overflow-x-auto rounded-lg border border-white/10 bg-white/[0.02] p-3">
          <div className="min-w-[640px]">
            <div className="grid grid-cols-[12rem_8.5rem_1fr_auto] gap-2 px-1 pb-1 text-[10px] font-semibold uppercase tracking-wide text-slate-500">
              <span>Expenses</span><span className="text-right">Amount</span><span>Notes</span><span className="w-[4.5rem]">Files</span>
            </div>
            {EXPENSE_CATS.map(line)}
            <div className="mt-2 border-t border-white/10 px-1 pt-2 pb-1 text-[10px] font-semibold uppercase tracking-wide text-slate-500">Payroll</div>
            {PAYROLL_CATS.map(line)}
          </div>
        </div>

        {/* The sheet's three totals, adding up as she types */}
        <div className="mt-3 flex flex-wrap justify-end gap-x-6 gap-y-1 rounded-lg border border-white/10 bg-slate-800/40 px-4 py-2 text-sm tabular-nums">
          <span className="text-slate-300">Payroll Total <span className="ml-1 font-semibold text-white">{fmtMoney(payrollTotal)}</span></span>
          <span className="text-slate-300">EXP TOTAL <span className="ml-1 font-semibold text-white">{fmtMoney(expTotal)}</span></span>
          <span className="text-slate-300">TOTAL <span className="ml-1 font-bold text-white">{fmtMoney(payrollTotal + expTotal)}</span></span>
          {savedCount > 0 && <span className="w-full text-right text-[11px] text-slate-500">Includes {savedCount} line{savedCount === 1 ? "" : "s"} saved already for {branch.trim()}, {monthLabel(month)}.</span>}
        </div>

        {(err || problem) && <p className={`mt-3 text-xs ${err ? "text-red-300" : "text-slate-400"}`}>{err ?? problem}</p>}

        <div className="mt-5 flex gap-3">
          <button type="button" onClick={save} disabled={!!problem || !!saving} className="inline-flex flex-1 items-center justify-center gap-2 rounded-lg bg-blue-600 px-4 py-2 text-sm font-semibold text-white hover:bg-blue-700 disabled:cursor-not-allowed disabled:opacity-50">
            {saving ? <><Loader2 className="h-4 w-4 animate-spin" /> Saving {saving.done} of {saving.total}…</> : entries.length ? `Save ${entries.length} bill${entries.length === 1 ? "" : "s"}` : "Save"}
          </button>
          <button type="button" onClick={onClose} disabled={!!saving} className="flex-1 rounded-lg bg-slate-700 px-4 py-2 text-sm font-semibold text-white hover:bg-slate-600">Cancel</button>
        </div>
      </div>
    </div>
  );
}

function BranchExpenseForm({
  editing,
  companyId,
  branchSuggestions,
  defaultCategory,
  defaultBranch,
  onClose,
  onSaved,
}: {
  editing: BranchExpense | null;
  companyId: string | null;
  branchSuggestions: string[];
  defaultCategory: BranchExpenseCategory;
  defaultBranch: string;
  onClose: () => void;
  onSaved: () => void;
}) {
  const [branch, setBranch] = useState(editing?.branch ?? defaultBranch);
  const [category, setCategory] = useState<BranchExpenseCategory>(editing?.category ?? defaultCategory);
  const [otherLabel, setOtherLabel] = useState(editing?.otherLabel ?? "");
  const [vendor, setVendor] = useState(editing?.vendor ?? "");
  const [accountNumber, setAccountNumber] = useState(editing?.accountNumber ?? "");
  const [amount, setAmount] = useState(editing ? String(editing.amount) : "");
  const [expenseDate, setExpenseDate] = useState(editing?.expenseDate ?? todayISO());
  const [periodStart, setPeriodStart] = useState(editing?.periodStart ?? "");
  const [periodEnd, setPeriodEnd] = useState(editing?.periodEnd ?? "");
  const [notes, setNotes] = useState(editing?.notes ?? "");
  const [kept, setKept] = useState<BranchExpenseFile[]>(editing?.receipts ?? []);
  const [removed, setRemoved] = useState<BranchExpenseFile[]>([]);
  const [newFiles, setNewFiles] = useState<File[]>([]);
  const [saving, setSaving] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  const amountNum = parseAmount(amount) ?? NaN;
  const problem =
    !branch.trim() ? "Pick or type the branch."
    : category === "other" && !otherLabel.trim() ? "Say what the Other expense is."
    : !amount.trim() || !isFinite(amountNum) || amountNum < 0 ? "Enter the amount."
    : !expenseDate ? "Pick the month."
    : periodStart && periodEnd && periodStart > periodEnd ? "The billing period ends before it starts."
    : null;

  const save = async () => {
    if (problem || saving) return;
    if (!companyId) { setErr("No company — sign in again."); return; }
    setSaving(true);
    setErr(null);
    const input: BranchExpenseInput = {
      branch, category, otherLabel, vendor, accountNumber, amount: amountNum, expenseDate,
      periodStart: periodStart || null, periodEnd: periodEnd || null, notes, receipts: kept,
    };
    try {
      const id = editing ? editing.id : await addBranchExpense(input);
      if (editing) await updateBranchExpense(id, input);
      if (newFiles.length) {
        const uploaded: BranchExpenseFile[] = [];
        for (const f of newFiles) {
          const r = await uploadExpenseReceipt(companyId, `branch-${id}`, f);
          uploaded.push({ url: r.url, path: r.fullPath, name: f.name });
        }
        await setBranchExpenseReceipts(id, [...kept, ...uploaded]);
      }
      for (const r of removed) if (r.path) deleteExpenseReceiptFile(r.path).catch(() => undefined);
      onSaved();
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e));
      setSaving(false);
    }
  };

  const input = "w-full rounded-lg border border-white/10 bg-slate-800/50 p-2 text-sm text-white placeholder-slate-500 [color-scheme:dark] focus:border-blue-500 focus:outline-none";
  const label = "mb-1 block text-xs uppercase text-slate-400";

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4 backdrop-blur-sm" onClick={() => !saving && onClose()}>
      <div role="dialog" aria-modal="true" aria-labelledby="branch-expense-title" className="max-h-[92vh] w-full max-w-lg overflow-y-auto rounded-lg border border-white/10 bg-slate-900 p-6" onClick={(e) => e.stopPropagation()}>
        <div className="mb-4 flex items-start justify-between">
          <h3 id="branch-expense-title" className="text-lg font-bold text-white">{editing ? "Edit branch expense" : "Add branch expense"}</h3>
          <button type="button" onClick={onClose} disabled={saving} aria-label="Close" className="p-1 text-slate-400 hover:text-white"><X className="h-4 w-4" /></button>
        </div>

        <div className="space-y-3">
          <div>
            <label className={label} htmlFor="be-branch">Branch <span className="normal-case text-red-400">*</span></label>
            <input id="be-branch" list="be-branches" value={branch} onChange={(e) => setBranch(e.target.value)} placeholder="Pick or type a branch" className={input} />
            <datalist id="be-branches">{branchSuggestions.map((b) => <option key={b} value={b} />)}</datalist>
          </div>

          <div>
            <label className={label} htmlFor="be-category">Category <span className="normal-case text-red-400">*</span></label>
            {/* The branch sheet's columns, in its order. */}
            <div className="flex items-center gap-2">
              <span className={`h-3 w-3 shrink-0 rounded-full ${CAT_COLOR[category]}`} aria-hidden />
              <select id="be-category" value={category} onChange={(e) => setCategory(e.target.value as BranchExpenseCategory)} className={input}>
                <optgroup label="Expenses">
                  {EXPENSE_CATS.map((c) => <option key={c} value={c}>{BRANCH_EXPENSE_LABEL[c]}</option>)}
                </optgroup>
                <optgroup label="Payroll">
                  {PAYROLL_CATS.map((c) => <option key={c} value={c}>{BRANCH_EXPENSE_LABEL[c]}</option>)}
                </optgroup>
                {/* A bill saved under an old category keeps it until changed. */}
                {editing && LEGACY_BRANCH_EXPENSE_CATEGORIES.includes(editing.category) && (
                  <optgroup label="Old category">
                    <option value={editing.category}>{BRANCH_EXPENSE_LABEL[editing.category]}</option>
                  </optgroup>
                )}
              </select>
            </div>
            {category === "other" && (
              <input value={otherLabel} onChange={(e) => setOtherLabel(e.target.value)} placeholder="What is it? e.g. Pest control, Security, Water delivery" aria-label="What the Other expense is" className={`${input} mt-2`} />
            )}
          </div>

          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className={label} htmlFor="be-amount">Amount ($) <span className="normal-case text-red-400">*</span></label>
              <input id="be-amount" type="text" inputMode="decimal" autoComplete="off" value={amount} onChange={(e) => setAmount(cleanAmount(e.target.value))} onFocus={(e) => e.currentTarget.select()} placeholder="0.00" className={input} />
            </div>
            <div>
              <label className={label} htmlFor="be-date">Month <span className="normal-case text-red-400">*</span></label>
              <input id="be-date" type="month" value={expenseDate.slice(0, 7)} onChange={(e) => e.target.value && setExpenseDate(`${e.target.value}-01`)} className={input} />
            </div>
          </div>

          <div>
            <label className={label} htmlFor="be-vendor">Vendor / provider</label>
            <input id="be-vendor" value={vendor} onChange={(e) => setVendor(e.target.value)} placeholder="e.g. AT&T, Duke Energy, landlord's name" className={input} />
          </div>

          <div>
            <label className={label} htmlFor="be-account">Account #</label>
            <input id="be-account" value={accountNumber} onChange={(e) => setAccountNumber(e.target.value)} placeholder="The account it was paid on" className={`${input} font-mono`} />
          </div>

          <div>
            <span className={label}>Billing period (optional)</span>
            <div className="grid grid-cols-2 gap-3">
              <input type="date" value={periodStart} onChange={(e) => setPeriodStart(e.target.value)} aria-label="Billing period start" className={input} />
              <input type="date" value={periodEnd} min={periodStart || undefined} onChange={(e) => setPeriodEnd(e.target.value)} aria-label="Billing period end" className={input} />
            </div>
          </div>

          <div>
            <label className={label} htmlFor="be-notes">Notes</label>
            <textarea id="be-notes" value={notes} onChange={(e) => setNotes(e.target.value)} rows={3} placeholder="Account number, meter, anything worth knowing" className={`${input} resize-none`} />
          </div>

          <div>
            <span className={label}>Bill / receipt files</span>
            {kept.length > 0 && (
              <ul className="mb-2 space-y-1">
                {kept.map((f) => (
                  <li key={f.url} className="flex items-center justify-between gap-2 rounded bg-slate-800/60 px-2 py-1 text-xs text-slate-300">
                    <span className="truncate">{f.name || "File"}</span>
                    <button type="button" onClick={() => { setKept((k) => k.filter((x) => x.url !== f.url)); setRemoved((r) => [...r, f]); }} className="text-red-300 hover:text-red-200">Remove</button>
                  </li>
                ))}
              </ul>
            )}
            <input type="file" multiple accept="image/*,application/pdf" onChange={(e) => setNewFiles(Array.from(e.target.files ?? []))} className="block w-full text-xs text-slate-300 file:mr-3 file:rounded file:border-0 file:bg-slate-700 file:px-3 file:py-1.5 file:text-xs file:font-semibold file:text-white hover:file:bg-slate-600" />
          </div>
        </div>

        {(err || problem) && <p className={`mt-3 text-xs ${err ? "text-red-300" : "text-slate-400"}`}>{err ?? problem}</p>}

        <div className="mt-5 flex gap-3">
          <button type="button" onClick={save} disabled={!!problem || saving} className="inline-flex flex-1 items-center justify-center gap-2 rounded-lg bg-blue-600 px-4 py-2 text-sm font-semibold text-white hover:bg-blue-700 disabled:cursor-not-allowed disabled:opacity-50">
            {saving && <Loader2 className="h-4 w-4 animate-spin" />} {editing ? "Save changes" : "Add expense"}
          </button>
          <button type="button" onClick={onClose} disabled={saving} className="flex-1 rounded-lg bg-slate-700 px-4 py-2 text-sm font-semibold text-white hover:bg-slate-600">Cancel</button>
        </div>
      </div>
    </div>
  );
}
