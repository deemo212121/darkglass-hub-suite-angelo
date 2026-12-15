/**
 * Expenses → Flash Tech → Other Expenses: company expenses from the bank
 * accounts (migration 0483) — not tied to an employee. Add Expense takes
 * Amount · Date · Category · Branch (Company, a branch or a state) · Memo ·
 * Account; Import Excel reads Finance's "AHS Expenses" workbook (one sheet
 * per bank account). The page's date range drives everything here.
 */
import { Fragment, useEffect, useMemo, useRef, useState } from "react";
import { TicketColumnFilter } from "@/components/TicketColumnFilter";
import { getCompanyUsers, type ProfileRow } from "@/lib/supabase/users";
import { AlertTriangle, Building2, CheckCircle2, ChevronDown, ChevronRight, Fuel, Plus, DollarSign, Download, FileSpreadsheet, FileText, Loader2, Paperclip, Pencil, Receipt, Trash2, TrendingUp, X } from "lucide-react";
import { toast } from "sonner";
import {
  COMPANY_BRANCH,
  COMPANY_EXPENSE_BRANCHES,
  COMPANY_EXPENSE_CATEGORIES,
  COMPANY_EXPENSE_STATES,
  emptyBreakdown,
  markAlreadySaved,
  normalizeBranch,
  MAX_COMPANY_EXPENSE_FILES,
  normalizeCategory,
  parseExpenseSheet,
  type CompanyExpense,
  type CompanyExpenseBreakdown,
  type CompanyExpenseFile,
  type ImportRow,
} from "@/lib/companyExpenses";
import { addCompanyExpense, deleteCompanyExpense, importCompanyExpenses, setCompanyExpenseBreakdown, setCompanyExpenseReceipts, updateCompanyExpense } from "@/lib/supabase/companyExpenses";
import { deleteExpenseReceiptFile, uploadExpenseReceipt } from "@/lib/firebase/storage";
import { ReceiptLightbox, isPdfReceipt } from "@/components/ReceiptLightbox";
import { useAuth } from "@/lib/auth";
import { readCarIqInvoice as readCarIqInvoiceFile, type CarIqInvoice as CarIqInvoiceFile } from "@/lib/carIqInvoice";
import { branchOfDriver, branchOfStation, toIsoDay, techAreaOf, type TechAreaSource, type TechTrip } from "@/lib/carIqBranch";
import { getCompanyFlashTechTrips } from "@/lib/supabase/flashTechTrips";
import { getCarIqPurchases } from "@/lib/supabase/branchExpenses";
import { downloadStyledReport, type ReportSheet } from "@/lib/styledReportExport";
import { matchRealDates, time12, type RealDateMatch, type RealPurchase } from "@/lib/carIqRealDates";
import { BRANCH_ABBREV, BRANCH_CHIP_COLORS, branchAbbrev } from "@/lib/branchDisplay";
import { LOCATIONS_DATA } from "@/lib/zipCoverage";
import { todayISO } from "@/lib/localDate";
import { CAR_IQ_FEE_LINE } from "@/lib/overallOtherExpenses";
import { carIqBreakdown, isCarIqBreakdown, isPdfFile, readCarIqInvoice, type CarIqInvoice } from "@/lib/carIqInvoicePdf";
import { fetchPdfBytes } from "@/lib/pdfPages";

const fmtMoney = (n: number) => `${n < 0 ? "-" : ""}$${Math.abs(n).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const fmtDay = (iso: string) => {
  if (!iso) return "—";
  const d = new Date(`${iso}T00:00:00`);
  return isNaN(d.getTime()) ? iso : d.toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" });
};
const sum = (rows: CompanyExpense[]) => rows.reduce((s, r) => s + r.amount, 0);

const IMAGE_EXT = /\.(png|jpe?g|gif|webp|bmp|heic)$/i;
/** One attachment as a small square: the photo, or a PDF / file icon. */
function FileThumb({ url, name, onClick, size = "h-8 w-8" }: { url: string; name?: string; onClick?: () => void; size?: string }) {
  const pdf = isPdfReceipt(url) || /\.pdf$/i.test(name ?? "");
  const image = !pdf && (IMAGE_EXT.test(name ?? "") || IMAGE_EXT.test(decodeURIComponent(url.split("?")[0])));
  return (
    <button type="button" onClick={onClick} title={name || "Open"} className={`${size} flex shrink-0 items-center justify-center overflow-hidden rounded border border-white/15 bg-slate-800 hover:border-blue-400`}>
      {image ? <img src={url} alt={name || "Receipt"} className="h-full w-full object-cover" /> : <FileText className="h-4 w-4 text-slate-300" />}
    </button>
  );
}

export function CompanyExpensesPanel({
  rows,
  loading,
  loadError,
  reload,
  dateFrom,
  dateTo,
  rangeLabel,
  canEdit,
  focusId,
  onFocusDone,
}: {
  rows: CompanyExpense[];
  loading: boolean;
  loadError: string | null;
  reload: () => Promise<void> | void;
  dateFrom: string;
  dateTo: string;
  rangeLabel: string;
  canEdit: boolean;
  /** Jumped to from Overall Expenses: this entry is scrolled to and highlighted. */
  focusId?: string | null;
  onFocusDone?: () => void;
}) {
  const [search, setSearch] = useState("");
  const [category, setCategory] = useState("");
  const [branch, setBranch] = useState("");
  const [account, setAccount] = useState("");
  const [form, setForm] = useState<{ editing: CompanyExpense | null } | null>(null);
  const [importing, setImporting] = useState(false);
  const [importingCarIq, setImportingCarIq] = useState(false);
  const [deletingId, setDeletingId] = useState<string | null>(null);
  const [preview, setPreview] = useState<{ url: string; urls: string[] } | null>(null);
  // Rows opened to show their breakdown.
  const [open, setOpen] = useState<Set<string>>(new Set());
  const toggle = (id: string) => setOpen((s) => { const n = new Set(s); if (n.has(id)) n.delete(id); else n.add(id); return n; });

  const inRange = useMemo(
    () => rows.filter((r) => (!dateFrom || r.expenseDate >= dateFrom) && (!dateTo || r.expenseDate <= dateTo)),
    [rows, dateFrom, dateTo]
  );
  const [people, setPeople] = useState<ProfileRow[]>([]);
  useEffect(() => { getCompanyUsers().then(setPeople).catch(() => undefined); }, []);
  // An expense whose breakdown lines belong to branches (a Car IQ invoice) is split by branch:
  // each branch's lines count under that branch; whatever isn't broken down stays on the expense's own branch.
  const pieces = useMemo(() => inRange.flatMap((r) => splitByBranch(r, people)), [inRange, people]);
  const accounts = useMemo(() => [...new Set(rows.map((r) => r.account).filter(Boolean))].sort(), [rows]);
  const categories = useMemo(() => [...new Set(inRange.map((r) => r.category))].sort(), [inRange]);
  const branches = useMemo(() => [...new Set(pieces.map((r) => r.branch))].sort((a, b) => (a === COMPANY_BRANCH ? -1 : b === COMPANY_BRANCH ? 1 : a.localeCompare(b))), [pieces]);

  const q = search.trim().toLowerCase();
  /** Funnel filter on each list heading: column → picked values (empty = no filter). */
  const [colFilters, setColFilters] = useState<Record<string, Set<string>>>({});
  const splitCount = useMemo(() => {
    const m = new Map<string, number>();
    for (const p of pieces) if (p.split) m.set(p.id, (m.get(p.id) ?? 0) + 1);
    return m;
  }, [pieces]);
  const LIST_COLS: { key: string; label: string; value: (r: ExpensePiece) => string }[] = [
    { key: "date", label: "Date", value: (r) => fmtDay(r.expenseDate) },
    { key: "amount", label: "Amount", value: (r) => fmtMoney(r.amount) },
    { key: "category", label: "Category", value: (r) => r.category },
    { key: "branch", label: "Branch", value: (r) => (!r.split && (splitCount.get(r.id) ?? 0) > 1 ? "Split by branch" : r.branch) },
    { key: "memo", label: "Memo", value: (r) => r.memo || "—" },
    { key: "account", label: "Account", value: (r) => r.account || "—" },
    { key: "receipt", label: "Receipt", value: (r) => (r.receipts.length ? "Has a file" : "No file") },
    { key: "addedBy", label: "Added By", value: (r) => r.createdByName || "—" },
  ];
  const [highlightId, setHighlightId] = useState<string | null>(null);
  useEffect(() => {
    if (!focusId || loading || (!rows.length && !loadError)) return;
    const row = rows.find((r) => r.id === focusId);
    onFocusDone?.();
    if (!row) { toast.error("That entry isn't in Other Expenses anymore."); return; }
    // Nothing may hide it.
    setSearch(""); setCategory(""); setBranch(""); setAccount(""); setColFilters({});
    setHighlightId(row.id);
    window.setTimeout(() => document.getElementById(`company-expense-${row.id}`)?.scrollIntoView({ behavior: "smooth", block: "center" }), 150);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [focusId, loading, rows, loadError]);
  const matchesCols = (r: ExpensePiece, skip?: string) => LIST_COLS.every((c) => c.key === skip || !colFilters[c.key]?.size || colFilters[c.key].has(c.value(r)));
  const anyColFilter = Object.values(colFilters).some((v) => v.size > 0);
  // A branch picked → the parts of split expenses for that branch; otherwise whole expenses.
  const baseShown = (skip?: string): ExpensePiece[] => (branch ? pieces : inRange).filter(
    (r) =>
      (!category || r.category === category) &&
      (!branch || r.branch === branch) &&
      (!account || r.account === account) &&
      (!q || [r.category, r.branch, r.memo, r.account, r.expenseDate, r.amount.toFixed(2), r.createdByName ?? ""].some((v) => v.toLowerCase().includes(q))) &&
      matchesCols(r, skip)
  );
  const shown = baseShown();
  /** A heading's funnel choices: its values among the rows every OTHER filter leaves. */
  const colOptions = (key: string) => {
    const col = LIST_COLS.find((c) => c.key === key)!;
    const vals = [...new Set(baseShown(key).map(col.value))];
    if (key === "amount") return vals.sort((a, b) => Number(a.replace(/[$,]/g, "")) - Number(b.replace(/[$,]/g, "")));
    if (key === "date") return vals.sort((a, b) => Date.parse(b) - Date.parse(a));
    return vals.sort((a, b) => a.localeCompare(b));
  };
  const funnel = (key: string) => (
    <TicketColumnFilter
      options={colOptions(key)}
      selected={colFilters[key] ?? new Set()}
      onChange={(next) => setColFilters((f) => ({ ...f, [key]: next }))}
      label={`Filter by ${LIST_COLS.find((c) => c.key === key)!.label}`}
    />
  );
  const head = (key: string, cls = "") => (
    <th className={`px-2 py-2 ${cls}`}>
      <span className={`inline-flex items-center gap-1 ${cls.includes("text-right") ? "justify-end" : ""}`}>{LIST_COLS.find((c) => c.key === key)!.label}{funnel(key)}</span>
    </th>
  );
  const original = (r: CompanyExpense) => rows.find((x) => x.id === r.id) ?? r;
  /** Expense id → its branch parts, biggest first (only for expenses that are split). */
  const splitOf = useMemo(() => {
    const m = new Map<string, ExpensePiece[]>();
    for (const p of pieces) if (p.split) m.set(p.id, [...(m.get(p.id) ?? []), p]);
    for (const list of m.values()) list.sort((a, b) => b.amount - a.amount);
    return m;
  }, [pieces]);
  const total = sum(shown);
  const credits = shown.filter((r) => r.amount < 0);
  const largest = shown.reduce<CompanyExpense | null>((m, r) => (!m || r.amount > m.amount ? r : m), null);

  // Spend by category / branch — from the rows shown, but ignoring that dimension's own filter, so a click can switch.
  const spendBy = (pick: (r: CompanyExpense) => string, ignore: "category" | "branch") => {
    const m = new Map<string, { amount: number; count: number }>();
    for (const r of pieces) {
      if (ignore !== "category" && category && r.category !== category) continue;
      if (ignore !== "branch" && branch && r.branch !== branch) continue;
      if (account && r.account !== account) continue;
      if (!matchesCols(r, "branch")) continue;
      const k = pick(r);
      const v = m.get(k) ?? { amount: 0, count: 0 };
      v.amount += r.amount;
      v.count++;
      m.set(k, v);
    }
    return [...m.entries()].map(([name, v]) => ({ name, ...v })).sort((a, b) => b.amount - a.amount);
  };
  const byCategory = spendBy((r) => r.category, "category");
  const byBranch = spendBy((r) => r.branch, "branch");

  const remove = async (r: CompanyExpense) => {
    if (!confirm(`Delete ${fmtMoney(r.amount)} ${r.category}${r.memo ? ` — ${r.memo}` : ""} (${fmtDay(r.expenseDate)})?`)) return;
    setDeletingId(r.id);
    try {
      await deleteCompanyExpense(r.id);
      for (const f of r.receipts) if (f.path) void deleteExpenseReceiptFile(f.path).catch(() => {});
      toast.success("Expense deleted");
      await reload();
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Couldn't delete");
    } finally {
      setDeletingId(null);
    }
  };

  const [exporting, setExporting] = useState(false);
  /** Excel: the list as shown (filters kept), every breakdown line, and the totals by branch and category. */
  const exportExcel = async () => {
    setExporting(true);
    try {
      const MONEY = '"$"#,##0.00;[Red]-"$"#,##0.00';
      const filters = [rangeLabel, category && `Category: ${category}`, branch && `Branch: ${branch}`, account && `Account: ${account}`, q && `Search: "${search.trim()}"`, anyColFilter && "column filters on"].filter(Boolean).join(" · ");
      const branchCell = (r: ExpensePiece) => {
        if (r.split) return `${r.branch} (part of ${fmtMoney(r.split.total)})`;
        const n = splitCount.get(r.id) ?? 0;
        return n > 1 ? `Split · ${n} branches` : r.branch;
      };
      const expenses: ReportSheet = {
        name: "Expenses",
        title: "Other Expenses",
        subtitle: filters,
        note: `${shown.length} expense${shown.length === 1 ? "" : "s"} · total ${fmtMoney(total)}. Split = a Car IQ invoice whose lines belong to several branches (see the Breakdown and By branch sheets).`,
        columns: [
          { header: "Date", width: 12 },
          { header: "Amount", width: 14, align: "right", numFmt: MONEY, total: true },
          { header: "Category", width: 22, align: "left" },
          { header: "Branch", width: 28, align: "left" },
          { header: "Memo", width: 40, align: "left", wrap: true },
          { header: "Account", width: 10 },
          { header: "Breakdown lines", width: 11 },
          { header: "Receipts", width: 10 },
          { header: "Added By", width: 22, align: "left" },
        ],
        rows: shown.map((r) => [usDay(r.expenseDate), r.amount, r.category, branchCell(r), r.memo, r.account, original(r).breakdown.lines.length || null, r.receipts.length || null, r.createdByName ?? ""]),
        totalsRow: true,
      };

      // Breakdown: one row per line of every shown expense (only that branch's lines when a branch is picked).
      const seen = new Set<string>();
      const cols: string[] = [];
      const lineRows: { exp: CompanyExpense; cells: Record<string, string>; branch: string; amount: number }[] = [];
      for (const r of shown) {
        const o = original(r);
        const b = o.breakdown;
        if (!b.lines.length) continue;
        const only = r.split ? new Set(r.split.lineBranches.map((x) => toExpenseBranch(x))) : null;
        const key = `${o.id}|${r.split ? r.branch : ""}`;
        if (seen.has(key)) continue;
        seen.add(key);
        b.columns.forEach((c) => { const n = c.trim() || "Detail"; if (!/branch/i.test(n) && !cols.includes(n)) cols.push(n); });
        for (const l of b.lines) {
          const raw = lineBranchOf(b.columns, l.cells, people);
          const lineBranch = raw ? toExpenseBranch(raw) : o.branch;
          if (only && !only.has(lineBranch)) continue;
          const cells: Record<string, string> = {};
          b.columns.forEach((c, i) => { cells[c.trim() || "Detail"] = l.cells[i] ?? ""; });
          lineRows.push({ exp: o, cells, branch: raw || `${o.branch} (expense)`, amount: l.amount });
        }
      }
      const checkIdx = cols.findIndex((c) => /^date check$/i.test(c));
      const breakdown: ReportSheet = {
        name: "Breakdown",
        title: "Other Expenses — Breakdown",
        subtitle: filters,
        note: lineRows.length
          ? `${lineRows.length} lines · ${fmtMoney(lineRows.reduce((s, x) => s + x.amount, 0))}. Car IQ: Date = the real purchase day, Posted = the day on the invoice.`
          : "None of these expenses has a breakdown.",
        columns: [
          { header: "Expense date", width: 12 },
          { header: "Expense", width: 30, align: "left", wrap: true },
          { header: "Expense amount", width: 14, align: "right", numFmt: MONEY },
          { header: "Branch", width: 18, align: "left" },
          ...cols.map((c) => ({ header: c, width: /location|vehicle|memo|description/i.test(c) ? 30 : /driver|employee|name/i.test(c) ? 20 : /date check/i.test(c) ? 18 : 12, align: /location|vehicle|driver|name|description/i.test(c) ? ("left" as const) : undefined })),
          { header: "Amount", width: 13, align: "right", numFmt: MONEY, total: true },
        ],
        rows: lineRows.map((x) => [usDay(x.exp.expenseDate), x.exp.memo || x.exp.category, x.exp.amount, x.branch, ...cols.map((c) => x.cells[c] ?? ""), x.amount]),
        totalsRow: true,
        ...(checkIdx >= 0
          ? {
              statusColumn: 4 + checkIdx,
              statusStyles: {
                "Same day": { fill: "FFE2F0D9", font: "FF375623" },
                "Delayed 1 day": { fill: "FFFFF2CC", font: "FF7F6000" },
                "Delayed 2 days": { fill: "FFFCE4D6", font: "FF843C0C" },
                "Delayed 3 days": { fill: "FFFCE4D6", font: "FF843C0C" },
                "Not matched (invoice date)": { fill: "FFF8CBAD", font: "FF9C0006" },
              },
            }
          : {}),
      };

      // Totals by branch / category over the same expenses (split ones counted under their branches).
      const parts = branch ? shown : shown.flatMap((r) => splitByBranch(original(r), people));
      const group = (key: (r: ExpensePiece) => string) => {
        const m = new Map<string, { amount: number; n: number }>();
        for (const p of parts) { const k = key(p); const g = m.get(k) ?? { amount: 0, n: 0 }; g.amount += p.amount; g.n++; m.set(k, g); }
        return [...m].sort((a, b) => b[1].amount - a[1].amount).map(([k, g]) => [k, Math.round(g.amount * 100) / 100, g.n] as (string | number)[]);
      };
      const summary = (name: string, label: string, key: (r: ExpensePiece) => string): ReportSheet => ({
        name,
        title: `Other Expenses — ${name}`,
        subtitle: filters,
        columns: [
          { header: label, width: 30, align: "left" },
          { header: "Amount", width: 16, align: "right", numFmt: MONEY, total: true },
          { header: "Expenses", width: 11, total: true },
        ],
        rows: group(key),
        totalsRow: true,
      });
      await downloadStyledReport(`other-expenses_${dateFrom || "all"}_to_${dateTo || "all"}.xlsx`, [
        expenses,
        breakdown,
        summary("By branch", "Branch", (r) => r.branch),
        summary("By category", "Category", (r) => r.category),
      ]);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Couldn't build the Excel file.");
    } finally {
      setExporting(false);
    }
  };

  const filterLabel = [category, branch, account].filter(Boolean).join(" · ");

  return (
    <div className="space-y-6">
      {loadError && (
        <div className="flex items-start gap-2 rounded-lg border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-sm text-amber-200">
          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" /> {loadError}
        </div>
      )}

      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        {[
          { label: "Total Spend", value: fmtMoney(total), sub: `${rangeLabel}${filterLabel ? ` · ${filterLabel}` : ""}`, Icon: DollarSign, tone: "border-violet-500/30 text-violet-200 bg-violet-500/15" },
          { label: "Records", value: shown.length.toLocaleString(), sub: `${new Set(shown.map((r) => r.category)).size} categories · ${new Set(shown.map((r) => r.branch)).size} branches`, Icon: Receipt, tone: "border-sky-500/30 text-sky-200 bg-sky-500/15" },
          { label: "Credits / Refunds", value: fmtMoney(-sum(credits)), sub: `${credits.length} line${credits.length === 1 ? "" : "s"} — taken off the total`, Icon: TrendingUp, tone: "border-emerald-500/30 text-emerald-200 bg-emerald-500/15" },
          { label: "Largest", value: largest ? fmtMoney(largest.amount) : "—", sub: largest ? `${largest.memo || largest.category} · ${fmtDay(largest.expenseDate)}` : "No records", Icon: Building2, tone: "border-amber-500/30 text-amber-200 bg-amber-500/15" },
        ].map(({ label, value, sub, Icon, tone }) => (
          <div key={label} className={`rounded-xl border bg-slate-900/60 p-4 ${tone.split(" ")[0]}`}>
            <div className="flex items-start gap-3">
              <span className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-lg ${tone.split(" ").slice(1).join(" ")}`}>
                <Icon className="h-4 w-4" />
              </span>
              <div className="min-w-0">
                <p className="text-[11px] font-semibold uppercase tracking-wide text-slate-400">{label}</p>
                <p className="mt-0.5 text-2xl font-bold tabular-nums text-white">{loading ? "…" : value}</p>
                <p className="mt-0.5 truncate text-xs text-slate-500" title={sub}>{sub}</p>
              </div>
            </div>
          </div>
        ))}
      </div>

      {!loading && inRange.length > 0 && (
        <div className="grid gap-4 lg:grid-cols-2">
          {([["Spend by category", byCategory, category, setCategory], ["Spend by branch", byBranch, branch, setBranch]] as const).map(([title, list, current, set]) => {
            const max = Math.max(0, ...list.map((x) => x.amount));
            return (
              <div key={title} className="rounded-xl border border-white/10 bg-slate-900/60 p-4">
                <div className="mb-3 flex items-baseline justify-between gap-2">
                  <p className="text-sm font-semibold text-white">{title}</p>
                  <p className="text-xs text-slate-500">{current ? "Click it again to show all" : "Click one to see only its expenses"}</p>
                </div>
                <div className="max-h-72 space-y-0.5 overflow-y-auto pr-1">
                  {list.map((x) => {
                    const on = current === x.name;
                    return (
                      <button
                        key={x.name}
                        type="button"
                        onClick={() => set(on ? "" : x.name)}
                        aria-pressed={on}
                        className={`group grid w-full grid-cols-[10rem_1fr_8.5rem] items-center gap-3 rounded-md px-2 py-1 text-left text-xs transition ${on ? "bg-blue-500/15 ring-1 ring-blue-500/40" : "hover:bg-white/5"}`}
                      >
                        <span className={`truncate ${on ? "font-semibold text-white" : "text-slate-300"}`} title={x.name}>{x.name}</span>
                        <span className="h-2 overflow-hidden rounded-full bg-white/5">
                          <span className={`block h-full rounded-full ${on ? "bg-blue-400" : "bg-blue-500/60 group-hover:bg-blue-400/80"}`} style={{ width: `${max > 0 ? Math.max(2, (Math.max(0, x.amount) / max) * 100) : 2}%` }} />
                        </span>
                        <span className="text-right tabular-nums text-slate-200">
                          {fmtMoney(x.amount)} <span className="text-slate-500">· {x.count}</span>
                        </span>
                      </button>
                    );
                  })}
                </div>
              </div>
            );
          })}
        </div>
      )}

      <div className="rounded-lg border border-white/10 bg-slate-900/50 p-4">
        <div className="flex flex-wrap items-center gap-2">
          <input
            type="text"
            placeholder="Search — category, branch, memo, account, amount, date…"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            className="min-w-[240px] flex-1 rounded-lg border border-white/10 bg-slate-800/50 p-2 text-sm text-white placeholder-slate-500 focus:border-blue-500 focus:outline-none"
          />
          {([["Category", "All categories", category, setCategory, categories], ["Branch", "All branches", branch, setBranch, branches], ["Account", "All accounts", account, setAccount, accounts]] as const).map(([label, all, value, set, opts]) => (
            <select key={label} aria-label={label} value={value} onChange={(e) => set(e.target.value)} className="rounded-lg border border-white/10 bg-slate-800/50 px-2 py-2 text-sm text-white focus:border-blue-500 focus:outline-none">
              <option value="">{all}</option>
              {opts.map((o) => <option key={o} value={o}>{o}</option>)}
            </select>
          ))}
          {anyColFilter && (
            <button type="button" onClick={() => setColFilters({})} className="rounded-lg border border-white/10 bg-slate-800/50 px-3 py-2 text-xs font-semibold text-blue-300 hover:bg-slate-700">
              Clear column filters
            </button>
          )}
        </div>
        <div className="mt-3 flex flex-wrap justify-end gap-2">
          <button type="button" onClick={() => void exportExcel()} disabled={shown.length === 0 || exporting} title="Excel with the expenses, every breakdown line, and totals by branch and category" className="inline-flex items-center gap-2 rounded-lg bg-slate-800 px-3 py-2 text-sm font-semibold text-white transition hover:bg-slate-700 disabled:opacity-50">
            {exporting ? <Loader2 className="h-4 w-4 animate-spin" /> : <Download className="h-4 w-4" />} Export Excel
          </button>
          {canEdit && (
            <>
              <button type="button" onClick={() => setImporting(true)} className="inline-flex items-center gap-2 rounded-lg bg-emerald-600 px-3 py-2 text-sm font-semibold text-white transition hover:bg-emerald-500">
                <FileSpreadsheet className="h-4 w-4" /> Import Excel
              </button>
              <button type="button" onClick={() => setImportingCarIq(true)} className="inline-flex items-center gap-2 rounded-lg bg-cyan-700 px-3 py-2 text-sm font-semibold text-white transition hover:bg-cyan-600" title="Car IQ / Element Pay invoice (PDF) — fills the Car IQ expense's breakdown">
                <Fuel className="h-4 w-4" /> Import Car IQ transactions
              </button>
              <button type="button" onClick={() => setForm({ editing: null })} className="rounded-lg bg-blue-600 px-4 py-2 text-sm font-semibold text-white transition hover:bg-blue-700">
                + Add Expense
              </button>
            </>
          )}
        </div>
      </div>

      <div className="max-w-full overflow-x-auto rounded-lg border border-white/10 bg-slate-900/50 p-4">
        <h2 className="mb-3 text-lg font-bold text-white">Other Expenses</h2>
        <table className="w-full min-w-max text-xs">
          <thead>
            <tr className="border-b border-white/10 text-left uppercase text-slate-400">
              <th className="w-6 px-1 py-2" />
              {head("date")}
              {head("amount", "text-right")}
              {head("category")}
              {head("branch")}
              {head("memo")}
              {head("account")}
              {head("receipt")}
              {head("addedBy")}
              {canEdit && <th className="px-2 py-2 text-right">Actions</th>}
            </tr>
          </thead>
          <tbody>
            {loading ? (
              <tr><td colSpan={10} className="px-2 py-8 text-center text-slate-400"><Loader2 className="inline h-4 w-4 animate-spin" /></td></tr>
            ) : shown.length === 0 ? (
              <tr><td colSpan={10} className="px-2 py-8 text-center text-slate-400">{rows.length === 0 ? "No other expenses yet — use + Add Expense or Import Excel." : "No expenses match these filters."}</td></tr>
            ) : (
              shown.map((r) => (
                <Fragment key={r.id}>
                <tr id={`company-expense-${r.id}`} className={`border-b border-white/5 ${highlightId === r.id ? "bg-amber-500/20 outline outline-2 -outline-offset-2 outline-amber-400" : `hover:bg-white/5 ${open.has(r.id) ? "bg-white/[0.04]" : ""}`}`}>
                  <td className="px-1 py-1.5">
                    <button type="button" onClick={() => toggle(r.id)} className="flex items-center gap-0.5 rounded p-0.5 text-slate-400 hover:bg-white/10 hover:text-white" title={open.has(r.id) ? "Hide breakdown" : "Show breakdown"}>
                      {open.has(r.id) ? <ChevronDown className="h-3.5 w-3.5" /> : <ChevronRight className="h-3.5 w-3.5" />}
                      {r.breakdown.lines.length > 0 && <span className="text-[10px] tabular-nums text-sky-300">{r.breakdown.lines.length}</span>}
                    </button>
                  </td>
                  <td className="whitespace-nowrap px-2 py-1.5 text-slate-300">{fmtDay(r.expenseDate)}</td>
                  <td className={`whitespace-nowrap px-2 py-1.5 text-right font-semibold tabular-nums ${r.amount < 0 ? "text-emerald-300" : "text-white"}`} title={r.amount < 0 ? "Credit / refund — taken off the total" : r.split ? `${r.branch}'s part of this ${fmtMoney(r.split.total)} expense` : undefined}>
                    {fmtMoney(r.amount)}
                    {r.split && <div className="text-[10px] font-normal text-slate-500">of {fmtMoney(r.split.total)}</div>}
                  </td>
                  <td className="whitespace-nowrap px-2 py-1.5">
                    <ColorTag name={r.category} />
                  </td>
                  <td className="whitespace-nowrap px-2 py-1.5">
                    {!r.split && (splitOf.get(r.id)?.length ?? 0) > 1 ? (
                      <span
                        className="rounded border border-dashed border-sky-400/50 bg-sky-500/10 px-1.5 py-0.5 text-[11px] font-semibold text-sky-300"
                        title={splitOf.get(r.id)!.map((p) => `${p.branch}: ${fmtMoney(p.amount)}`).join("\n")}
                      >
                        Split · {splitOf.get(r.id)!.length} branches
                      </span>
                    ) : r.branch === COMPANY_BRANCH ? (
                      <span className="text-slate-400">{r.branch}</span>
                    ) : (
                      <ColorTag name={r.branch} dot />
                    )}
                  </td>
                  <td className="max-w-[22rem] truncate px-2 py-1.5 text-slate-300" title={r.memo}>{r.memo || "—"}</td>
                  <td className="whitespace-nowrap px-2 py-1.5 tabular-nums text-slate-400">{r.account || "—"}</td>
                  <td className="px-2 py-1.5">
                    {r.receipts.length > 0 ? (
                      <div className="flex items-center gap-1">
                        {r.receipts.slice(0, 3).map((f) => (
                          <FileThumb key={f.url} url={f.url} name={f.name} onClick={() => setPreview({ url: f.url, urls: r.receipts.map((x) => x.url) })} />
                        ))}
                        {r.receipts.length > 3 && <span className="text-[10px] text-slate-400">+{r.receipts.length - 3}</span>}
                      </div>
                    ) : canEdit ? (
                      <button type="button" onClick={() => setForm({ editing: original(r) })} className="inline-flex items-center gap-1 rounded border border-dashed border-white/20 px-1.5 py-1 text-[10px] text-slate-400 hover:border-blue-400 hover:text-blue-300" title="Attach photos or PDFs">
                        <Paperclip className="h-3 w-3" /> Attach
                      </button>
                    ) : (
                      <span className="text-slate-600">—</span>
                    )}
                  </td>
                  <td className="whitespace-nowrap px-2 py-1.5 text-slate-400" title={r.importSource ? `Imported from ${r.importSource}` : undefined}>
                    {r.createdByName || "—"}{r.importSource && <span className="ml-1 rounded bg-emerald-500/15 px-1 py-0.5 text-[10px] text-emerald-300">Imported</span>}
                  </td>
                  {canEdit && (
                    <td className="whitespace-nowrap px-2 py-1.5 text-right">
                      <button type="button" onClick={() => setForm({ editing: original(r) })} className="rounded p-1 text-slate-400 hover:bg-white/10 hover:text-white" title="Edit"><Pencil className="h-3.5 w-3.5" /></button>
                      <button type="button" onClick={() => void remove(original(r))} disabled={deletingId === r.id} className="rounded p-1 text-slate-400 hover:bg-red-500/15 hover:text-red-300 disabled:opacity-50" title="Delete">
                        {deletingId === r.id ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Trash2 className="h-3.5 w-3.5" />}
                      </button>
                    </td>
                  )}
                </tr>
                {open.has(r.id) && (
                  <tr className="border-b border-white/10 bg-slate-950/40">
                    <td />
                    <td colSpan={canEdit ? 9 : 8} className="px-2 py-3">
                      {/* Keyed by what's saved, so a breakdown filled from Edit (invoice PDF) shows right away. */}
                      <ExpenseBreakdown key={`${JSON.stringify(r.breakdown)}|${r.branch}`} expense={original(r)} canEdit={canEdit} onSaved={reload} onlyBranches={r.split ? (r.split.lineBranches.length ? r.split.lineBranches : ["No branch"]) : undefined} />
                    </td>
                  </tr>
                )}
                </Fragment>
              ))
            )}
          </tbody>
          {!loading && shown.length > 0 && (
            <tfoot>
              <tr className="border-t border-white/10 font-semibold text-white">
                <td />
                <td className="px-2 py-2">Total · {shown.length}</td>
                <td className="px-2 py-2 text-right tabular-nums">{fmtMoney(total)}</td>
                <td colSpan={7} />
              </tr>
            </tfoot>
          )}
        </table>
      </div>

      {form && (
        <CompanyExpenseForm
          editing={form.editing}
          accounts={accounts}
          extraCategories={[...new Set(rows.map((r) => r.category))]}
          onClose={() => setForm(null)}
          onSaved={async () => { setForm(null); await reload(); }}
        />
      )}
      {preview && <ReceiptLightbox url={preview.url} urls={preview.urls} onClose={() => setPreview(null)} />}
      {importingCarIq && <CarIqInvoiceImport saved={rows} onClose={() => setImportingCarIq(false)} onSaved={async () => { setImportingCarIq(false); await reload(); }} />}
      {importing && <CompanyExpenseImport saved={rows} onClose={() => setImporting(false)} onSaved={async () => { setImporting(false); await reload(); }} />}
    </div>
  );
}

/**
 * A breakdown line's branch: its Branch column, else the branch covering its station
 * ("Shell – COLUMBUS, GA" in a Location column), else the driver / name's own branch. "" when none.
 */
/** The branches a manual breakdown's Location can be picked from. */
const LOCATION_BRANCHES = LOCATIONS_DATA.filter((l) => !l.isPhilippines && !l.isMexico).map((l) => l.location).sort((a, b) => a.localeCompare(b));
export function lineBranchOf(columns: string[], cells: string[], people: ProfileRow[]): string {
  const at = (re: RegExp) => { const i = columns.findIndex((c) => re.test(c)); return i >= 0 ? (cells[i] ?? "").trim() : ""; };
  const own = at(/branch/i);
  if (own && !/^unassigned$/i.test(own)) return own;
  if (columns.some((c) => /branch/i.test(c))) return "";
  const where = at(/location|station|where/i);
  // A Location picked from the branch list (manual breakdowns) is that branch.
  const picked = where ? LOCATION_BRANCHES.find((b) => b.toLowerCase() === where.toLowerCase()) : undefined;
  if (picked) return picked;
  const byStation = where ? branchOfStation(where) : "";
  if (byStation) return byStation;
  const name = at(/driver|employee|name/i);
  return name ? branchOfDriver(name, people) : "";
}

/** The same color every time for the same name (category or branch) — picked from the app's chip palette. */
// Solid dots, same order as BRANCH_CHIP_COLORS (written out so Tailwind keeps them).
const TAG_DOTS = ["bg-blue-400", "bg-purple-400", "bg-teal-400", "bg-amber-400", "bg-rose-400", "bg-emerald-400", "bg-cyan-400", "bg-indigo-400", "bg-fuchsia-400", "bg-lime-400", "bg-orange-400", "bg-sky-400"];
function tagColor(name: string) {
  let h = 0;
  for (const ch of name.trim().toLowerCase()) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
  const i = h % BRANCH_CHIP_COLORS.length;
  return { ...BRANCH_CHIP_COLORS[i], dot: TAG_DOTS[i % TAG_DOTS.length] };
}

/** A category as a tinted pill, or a branch as a colored dot + name. */
function ColorTag({ name, dot = false }: { name: string; dot?: boolean }) {
  const c = tagColor(name);
  if (dot) {
    return (
      <span className="inline-flex items-center gap-1.5 text-slate-200">
        <span className={`h-2 w-2 shrink-0 rounded-full ${c.dot}`} aria-hidden />
        {name}
      </span>
    );
  }
  return <span className={`rounded border px-1.5 py-0.5 text-[11px] font-medium ${c.bg} ${c.border} ${c.text}`}>{name}</span>;
}

/** A branch's short code for chips ("Columbus" → CB, "Jackson,MS" → JS); the full name stays in the tooltip. */
function shortBranch(name: string): string {
  if (/^no branch$/i.test(name)) return "None";
  const tidy = name.trim().replace(/\s*,\s*/, ", ");
  const city = tidy.replace(/,\s*[A-Z]{2}$/, "");
  return BRANCH_ABBREV[tidy] ?? BRANCH_ABBREV[city] ?? branchAbbrev(city);
}

/** A breakdown branch ("Columbus", "Jackson,MS") → Other Expenses' branch ("Columbus, GA"). */
function toExpenseBranch(name: string): string {
  const k = name.trim().toLowerCase();
  const loc = LOCATIONS_DATA.find((l) => l.location.trim().toLowerCase() === k);
  if (loc?.state) return `${loc.location.split(",")[0].trim()}, ${loc.state}`;
  const n = normalizeBranch(name);
  return n.branch;
}

/** One expense, or the part of it that belongs to one branch (a split Car IQ invoice). */
export type ExpensePiece = CompanyExpense & {
  /** Set on a part of a split expense: the whole expense's amount and the breakdown branch names in this part. */
  split?: { total: number; lineBranches: string[] };
};

/** An expense whose breakdown lines carry branches → one piece per branch (+ the rest on its own branch). Otherwise itself. */
export function splitByBranch(r: CompanyExpense, people: ProfileRow[]): ExpensePiece[] {
  const b = r.breakdown;
  if (!b.lines.length || r.amount <= 0) return [r];
  const groups = new Map<string, { amount: number; names: Set<string> }>();
  for (const l of b.lines) {
    const raw = lineBranchOf(b.columns, l.cells, people);
    if (!raw) continue;
    const key = toExpenseBranch(raw);
    const g = groups.get(key) ?? { amount: 0, names: new Set<string>() };
    g.amount += l.amount;
    g.names.add(raw);
    groups.set(key, g);
  }
  if (!groups.size || (groups.size === 1 && groups.has(r.branch))) return [r];
  const out: ExpensePiece[] = [];
  let placed = 0;
  for (const [branch, g] of groups) {
    const amount = Math.round(g.amount * 100) / 100;
    placed += amount;
    out.push({ ...r, branch, amount, split: { total: r.amount, lineBranches: [...g.names] } });
  }
  const rest = Math.round((r.amount - placed) * 100) / 100;
  // A few cents of rounding go to the biggest branch; only a real leftover (not broken down) stays on the expense's own branch.
  if (Math.abs(rest) >= 0.005 && Math.abs(rest) < 1) {
    const big = out.reduce((m, p) => (p.amount > m.amount ? p : m), out[0]);
    big.amount = Math.round((big.amount + rest) * 100) / 100;
  } else if (Math.abs(rest) >= 1) {
    const same = out.find((p) => p.branch === r.branch);
    if (same) same.amount = Math.round((same.amount + rest) * 100) / 100;
    else out.push({ ...r, amount: rest, split: { total: r.amount, lineBranches: [] } });
  }
  return out;
}

const cellInput = "w-full rounded border border-white/10 bg-slate-800 px-2 py-1 text-xs text-white focus:border-blue-500 focus:outline-none";
const headInput = "w-full rounded border border-transparent bg-transparent px-1 py-0.5 text-[10px] font-semibold uppercase text-slate-400 hover:border-white/15 focus:border-blue-500 focus:bg-slate-800 focus:text-white focus:outline-none";
type EditState = { columns: string[]; amountLabel: string; lines: Array<{ cells: string[]; amountText: string }>; source?: CompanyExpenseBreakdown["source"] };
const toEdit = (b: CompanyExpenseBreakdown): EditState => ({
  columns: [...b.columns],
  amountLabel: b.amountLabel,
  lines: b.lines.map((l) => ({ cells: [...l.cells], amountText: l.amount ? l.amount.toFixed(2) : "" })),
  ...(b.source ? { source: b.source } : {}),
});
const usDate = (iso: string) => { const [y, m, d] = iso.split("-"); return y && m && d ? `${m}/${d}/${y}` : iso; };

/** Attached PDFs already found not to be a Car IQ invoice (this session) — not fetched again on every open. */
const NOT_AN_INVOICE = new Set<string>();

/**
 * The table under one expense. Headings start as Date · Name · Service · Location · Amount;
 * click a heading to rename it, + Add column / x to add or drop one, + Add row for lines.
 */
function ExpenseBreakdown({ expense, canEdit, onSaved, onlyBranches }: { expense: CompanyExpense; canEdit: boolean; onSaved: () => Promise<void> | void; onlyBranches?: string[] }) {
  const [st, setSt] = useState<EditState>(() => toEdit(expense.breakdown));
  const [saving, setSaving] = useState(false);
  const toSaved = (): CompanyExpenseBreakdown => ({
    columns: st.columns,
    amountLabel: st.amountLabel,
    lines: st.lines.map((l) => ({ cells: l.cells, amount: Math.round((Number(l.amountText.replace(/[$,\s]/g, "")) || 0) * 100) / 100 })),
    ...(st.source ? { source: st.source } : {}),
  });
  const dirty = JSON.stringify(toSaved()) !== JSON.stringify(expense.breakdown);
  const total = toSaved().lines.reduce((s, l) => s + l.amount, 0);
  const left = Math.round((Math.abs(expense.amount) - total) * 100) / 100;
  const setCell = (r: number, c: number, v: string) => setSt((s) => ({ ...s, lines: s.lines.map((l, i) => (i === r ? { ...l, cells: l.cells.map((x, j) => (j === c ? v : x)) } : l)) }));
  const addRow = () => setSt((s) => ({
    ...s,
    lines: [...s.lines, { cells: s.columns.map((c) => (c.trim().toLowerCase() === "date" ? usDate(expense.expenseDate) : "")), amountText: "" }],
  }));
  const addColumn = () => setSt((s) => ({ ...s, columns: [...s.columns, `Column ${s.columns.length + 1}`], lines: s.lines.map((l) => ({ ...l, cells: [...l.cells, ""] })) }));
  const dropColumn = (c: number) => {
    if (st.lines.some((l) => (l.cells[c] ?? "").trim()) && !confirm(`Remove the "${st.columns[c] || "untitled"}" column and what's typed in it?`)) return;
    setSt((s) => ({ ...s, columns: s.columns.filter((_, j) => j !== c), lines: s.lines.map((l) => ({ ...l, cells: l.cells.filter((_, j) => j !== c) })) }));
  };
  const attachedPdfs =expense.receipts.filter((f) => isPdfReceipt(f.url) || /\.pdf$/i.test(f.name));

  // Auto-fill: an empty breakdown with an attached Car IQ invoice is read and
  // saved as soon as it's opened — no button. PDFs that turn out not to be an
  // invoice are remembered for the session so they aren't fetched again.
  const [autoFilling, setAutoFilling] = useState(false);
  const autoTried = useRef(false);
  useEffect(() => {
    if (autoTried.current || !canEdit || expense.breakdown.lines.length > 0) return;
    const candidates = attachedPdfs.filter((f) => !NOT_AN_INVOICE.has(f.url));
    if (candidates.length === 0) return;
    autoTried.current = true;
    setAutoFilling(true);
    void (async () => {
      try {
        for (const f of candidates) {
          const inv = await readCarIqInvoice(await fetchPdfBytes(f.url)).catch(() => null);
          if (!inv) {
            NOT_AN_INVOICE.add(f.url);
            continue;
          }
          await setCompanyExpenseBreakdown(expense.id, carIqBreakdown(inv, { url: f.url, name: f.name }));
          if (inv.warnings.length) toast.warning(inv.warnings.join(" "));
          toast.success(`Breakdown filled from ${f.name || "the attached invoice"}: ${inv.purchases.length} purchases.`);
          await onSaved();
          return;
        }
      } catch (err) {
        toast.error(err instanceof Error ? err.message : "Couldn't fill the breakdown from the invoice.");
      } finally {
        setAutoFilling(false);
      }
    })();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  // Merged 12-02: Angelo's By day / By branch chips (clickable filters) replace
  // John Oliver's plain By day row - same daily totals, plus branch and filtering.
  // Funnel filters (column index → picked values; AMT = the money column, BRANCH = the worked-out branch)
  // and the By day / By branch totals over the rows left after the filters.
  const AMT = -1;
  const BRANCH = -2;
  // Opened from a branch's part of a split expense → starts filtered to that branch.
  const [filters, setFilters] = useState<Record<number, Set<string>>>((): Record<number, Set<string>> => (onlyBranches?.length ? { [-2]: new Set(onlyBranches) } : {}));
  const [users, setUsers] = useState<ProfileRow[]>([]);
  useEffect(() => {
    let on = true;
    getCompanyUsers().then((u) => { if (on) setUsers(u); }).catch(() => undefined);
    return () => { on = false; };
  }, []);
  const amountOf = (l: EditState["lines"][number]) => Number(l.amountText.replace(/[$,\s]/g, "")) || 0;
  const dateCol = st.columns.findIndex((c) => /date/i.test(c));
  // Branch by: "station" (where they fueled — the default) or "tech" (where the tech was assigned that day:
  // a Flash Tech trip covering the date, else their profile's branch). View only — nothing saved changes.
  const [editMode, setEditMode] = useState(canEdit && expense.breakdown.lines.length === 0);
  const [areaMode, setAreaMode] = useState<"station" | "tech">("station");
  const [trips, setTrips] = useState<TechTrip[] | null>(null);
  const [tripsLoading, setTripsLoading] = useState(false);
  const switchArea = (m: "station" | "tech") => {
    setAreaMode(m);
    setFilters((f) => { const n = { ...f }; delete n[-2]; return n; });
    if (m === "tech" && trips == null && !tripsLoading) {
      setTripsLoading(true);
      getCompanyFlashTechTrips()
        .then((t) => setTrips(t.map((x) => ({ technicianProfileId: x.technicianProfileId, technicianName: x.technicianName, destinationLocation: x.destinationLocation, startDate: x.startDate, endDate: x.endDate, status: x.status }))))
        .catch((err) => { toast.error(err instanceof Error ? err.message : "Couldn't load the Flash Tech Calendar."); setTrips([]); })
        .finally(() => setTripsLoading(false));
    }
  };
  const branchCol = st.columns.findIndex((c) => /branch/i.test(c));
  const nameCol = st.columns.findIndex((c) => /driver|employee|name/i.test(c));
  /** Same rule as the split on the list: Branch column, else the station's branch, else the driver's own branch. */
  const stationBranchOf = (l: EditState["lines"][number]) => lineBranchOf(st.columns, l.cells, users);
  const techArea = useMemo(() => {
    const m = new Map<EditState["lines"][number], { branch: string; original: string; source: TechAreaSource | "station"; note: string; why?: string }>();
    if (areaMode !== "tech" || nameCol < 0) return m;
    for (const l of st.lines) {
      const r = techAreaOf(l.cells[nameCol] ?? "", dateCol >= 0 ? l.cells[dateCol] ?? "" : "", users, trips ?? []);
      if (r.source === "none") {
        // Not found in the system → the station's branch, flagged so it's checked.
        const station = lineBranchOf(st.columns, l.cells, users);
        m.set(l, station ? { branch: station, original: "", source: "station", note: "Station (tech not found)", why: r.why } : { branch: "", original: "", source: "none", note: "Not found", why: r.why });
        continue;
      }
      const note = r.source === "flash" && r.trip ? `Flash Tech trip ${r.trip.startDate} → ${r.trip.endDate}` : "Assigned branch";
      m.set(l, { ...r, note });
    }
    return m;
  }, [areaMode, st.lines, users, trips, nameCol, dateCol]);
  const branchOf = (l: EditState["lines"][number]) => (areaMode === "tech" ? techArea.get(l)?.branch ?? "" : stationBranchOf(l));
  const techMode = areaMode === "tech" && !editMode;
  const usDayShort = (note: string) => { const d = note.match(/\d{4}-\d{2}-\d{2}/g) ?? []; return d.map((x) => `${x.slice(5, 7)}/${x.slice(8, 10)}`).join("–"); };
  const notFound = techMode ? st.lines.filter((l) => !!techArea.get(l)?.why).length : 0;
  const flashCount = techMode ? st.lines.filter((l) => techArea.get(l)?.source === "flash").length : 0;
  const showBranch = branchCol >= 0 || st.lines.some((l) => branchOf(l));
  const valueOf = (l: EditState["lines"][number], k: number) =>
    k === AMT ? fmtMoney(amountOf(l)) : k === BRANCH ? branchOf(l) || "No branch" : (l.cells[k] ?? "").trim();
  const matches = (l: EditState["lines"][number], skip?: number) =>
    Object.entries(filters).every(([k, set]) => Number(k) === skip || !set.size || set.has(valueOf(l, Number(k))));
  // Car IQ breakdowns with real purchase dates: Time / Posted / Date check fold into the Date cell (view only), sorted by real date + time.
  /** Manual breakdowns: Location is picked from the branch list (each line's branch → the expense splits by branch). Car IQ lines keep the station text. */
  const manualBreakdown = !isCarIqBreakdown(expense.breakdown) && !st.columns.some((c) => /^(driver|vehicle)$/i.test(c.trim()));
  const locationCol = manualBreakdown ? st.columns.findIndex((c) => /^location$/i.test(c.trim())) : -1;
  const timeCol = st.columns.findIndex((c) => /^time$/i.test(c.trim()));
  const postedCol = st.columns.findIndex((c) => /^posted$/i.test(c.trim()));
  const checkCol = st.columns.findIndex((c) => /^date check$/i.test(c.trim()));
  const realDates = !editMode && dateCol >= 0 && timeCol >= 0 && postedCol >= 0 && checkCol >= 0;
  const hidden = new Set<number>(realDates ? [timeCol, postedCol, checkCol] : []);
  const shown = st.columns.length - hidden.size;
  const sortKey = (l: EditState["lines"][number]) => {
    const iso = toIsoDay(l.cells[dateCol] ?? "");
    const m = /^(\d{1,2}):(\d{2})\s*(AM|PM)?/i.exec((l.cells[timeCol] ?? "").trim());
    const h = m ? (Number(m[1]) % 12) + (/pm/i.test(m[3] ?? "") ? 12 : 0) : 99;
    return `${iso} ${String(h).padStart(2, "0")}:${m ? m[2] : "99"}`;
  };
  const visibleRaw = st.lines.map((l, i) => ({ l, i })).filter((x) => matches(x.l));
  const visible = realDates ? visibleRaw.slice().sort((a, b) => sortKey(a.l).localeCompare(sortKey(b.l))) : visibleRaw;
  const shortDay = (s: string) => s.replace(/\/\d{4}$/, "");
  const filtering = visible.length !== st.lines.length;
  const visibleTotal = visible.reduce((s, x) => s + amountOf(x.l), 0);
  const optionsOf = (k: number) => [...new Set(st.lines.filter((l) => matches(l, k)).map((l) => valueOf(l, k)))];
  const sortByDate = (a: string, b: string) => (Date.parse(a) || 0) - (Date.parse(b) || 0) || a.localeCompare(b);
  const funnel = (k: number, label: string) => (
    <TicketColumnFilter
      options={optionsOf(k)}
      selected={filters[k] ?? new Set()}
      onChange={(next) => setFilters((f) => ({ ...f, [k]: next }))}
      label={`Filter by ${label || "column"}`}
      sortOptions={k === dateCol ? sortByDate : k === AMT ? (a, b) => Number(a.replace(/[$,]/g, "")) - Number(b.replace(/[$,]/g, "")) : undefined}
    />
  );
  const groupTotals = (k: number) => {
    const m = new Map<string, { total: number; count: number }>();
    for (const { l } of visible) {
      const v = valueOf(l, k) || "(blank)";
      const g = m.get(v) ?? { total: 0, count: 0 };
      g.total += amountOf(l);
      g.count++;
      m.set(v, g);
    }
    return [...m].map(([v, g]) => ({ v, ...g }));
  };
  /** A chip: click to show only that day / branch, click again to show all. */
  /** "10/12/2026" → "Mon 10/12" for the day chips. */
  const dayLabel = (v: string) => {
    const iso = toIsoDay(v);
    if (!iso) return v;
    const wd = new Date(`${iso}T12:00:00`).toLocaleDateString("en-US", { weekday: "short" });
    return `${wd} ${iso.slice(5, 7)}/${iso.slice(8, 10)}`;
  };
  const chipLabel = (k: number, v: string) => (k === BRANCH ? shortBranch(v) : k === dateCol ? dayLabel(v) : v);
  const chips = (k: number, title: string, list: { v: string; total: number; count: number }[]) => (
    <>
      <div className="pt-1 text-[10px] font-semibold uppercase tracking-wide text-slate-500">{title}</div>
      <div className="flex min-w-0 flex-wrap items-center gap-1">
      {(filters[k]?.size ?? 0) > 0 && (
        <button type="button" onClick={() => setFilters((f) => ({ ...f, [k]: new Set() }))} className="rounded px-1.5 py-0.5 text-[11px] font-semibold text-blue-300 hover:bg-white/5" title="Show all">
          All
        </button>
      )}
      {list.map((g) => {
        const on = !!filters[k]?.has(g.v) && filters[k].size === 1;
        return (
          <button
            key={g.v}
            type="button"
            onClick={() => setFilters((f) => ({ ...f, [k]: on ? new Set() : new Set([g.v]) }))}
            aria-pressed={on}
            title={`${g.v}: ${fmtMoney(g.total)} (${g.count})\n${on ? "Click to show all" : "Click to show only this"}`}
            className={`inline-flex items-baseline gap-1 rounded-full border px-2 py-0.5 text-[11px] tabular-nums transition ${on ? "border-blue-400 bg-blue-500/25 text-white" : "border-white/10 bg-white/[0.04] text-slate-300 hover:border-blue-400/60 hover:text-white"}`}
          >
            <span className="font-semibold text-slate-100">{chipLabel(k, g.v)}</span>
            <span>{fmtMoney(g.total)}</span>
            <span className="text-[10px] text-slate-500">{g.count}</span>
          </button>
        );
      })}
      </div>
    </>
  );

  const save = async () => {
    setSaving(true);
    try {
      const b = toSaved();
      await setCompanyExpenseBreakdown(expense.id, { ...b, lines: b.lines.filter((l) => l.amount || l.cells.some((x) => x.trim())) });
      toast.success("Breakdown saved");
      await onSaved();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : String(err));
    } finally {
      setSaving(false);
    }
  };
  // A saved breakdown shows as a plain, full-width table (nothing cut off); Edit switches to the boxes.
  // An empty one opens straight in edit mode, ready for + Add row.
  const hasSaved = expense.breakdown.lines.length > 0;
  // Read off an invoice that's since been removed from the attachments (older ones kept no
  // source — those count when no PDF is attached at all). One picked from the computer never does.
  const src = expense.breakdown.source;
  const orphaned =
    hasSaved &&
    isCarIqBreakdown(expense.breakdown) &&
    (src ? !!src.fileUrl && !expense.receipts.some((f) => f.url === src.fileUrl) : attachedPdfs.length === 0);
  const [clearing, setClearing] = useState(false);
  const clearBreakdown = async () => {
    if (!confirm(`Clear all ${expense.breakdown.lines.length} lines of this breakdown?`)) return;
    setClearing(true);
    try {
      await setCompanyExpenseBreakdown(expense.id, emptyBreakdown());
      toast.success("Breakdown cleared");
      await onSaved();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Couldn't clear the breakdown.");
    } finally {
      setClearing(false);
    }
  };
  const cancelEdit = () => {
    setSt(toEdit(expense.breakdown));
    if (hasSaved) setEditMode(false);
  };
  if (!canEdit && st.lines.length === 0) return <p className="text-xs text-slate-500">No breakdown for this expense.</p>;
  return (
    <div className="w-full space-y-2">
      <div className="flex items-center justify-between gap-3">
        <span className="text-[11px] font-semibold uppercase tracking-wide text-slate-400">
          Breakdown{editMode && <span className="ml-2 font-normal normal-case tracking-normal text-slate-500">click a heading to rename it</span>}
        </span>
        {st.lines.length > 0 && (
          <span className={`text-[11px] tabular-nums ${Math.abs(left) < 0.005 ? "text-emerald-300" : "text-amber-300"}`}>
            {fmtMoney(total)} of {fmtMoney(Math.abs(expense.amount))}
            {Math.abs(left) < 0.005 ? " · matches" : left > 0 ? ` · ${fmtMoney(left)} not broken down` : ` · ${fmtMoney(-left)} over`}
          </span>
        )}
      </div>
      {orphaned && canEdit && (
        <div className="flex flex-wrap items-center gap-2 rounded-md border border-amber-500/30 bg-amber-500/10 px-2.5 py-1.5 text-[11px] text-amber-200">
          <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
          <span>This breakdown was read from {src?.fileName ? `"${src.fileName}"` : "an invoice"}, which is no longer attached.</span>
          <button type="button" onClick={() => void clearBreakdown()} disabled={clearing} className="inline-flex items-center gap-1 rounded border border-amber-400/40 px-2 py-0.5 font-semibold hover:bg-amber-500/15 disabled:opacity-50">
            {clearing ? <Loader2 className="h-3 w-3 animate-spin" /> : <Trash2 className="h-3 w-3" />} Clear breakdown
          </button>
        </div>
      )}
      {!editMode && st.lines.length > 0 && nameCol >= 0 && dateCol >= 0 && (
        <div className="flex flex-wrap items-center gap-2 text-[11px]">
          <span className="text-[10px] font-semibold uppercase tracking-wide text-slate-500">Branch by</span>
          <div className="inline-flex overflow-hidden rounded border border-white/10">
            {(["station", "tech"] as const).map((m) => (
              <button
                key={m}
                type="button"
                onClick={() => switchArea(m)}
                aria-pressed={areaMode === m}
                className={`px-2 py-0.5 ${areaMode === m ? "bg-blue-500/25 text-white" : "text-slate-400 hover:text-white"}`}
              >
                {m === "station" ? "Station location" : "Original / Destination (Flashtech)"}
              </button>
            ))}
          </div>
          {techMode && (tripsLoading ? (
            <span className="text-slate-400"><Loader2 className="mr-1 inline h-3 w-3 animate-spin" />Loading Flash Tech Calendar…</span>
          ) : (
            <span className="text-slate-400">
              <span className="text-cyan-300">{flashCount} line{flashCount === 1 ? "" : "s"} on Flashtech</span>
              {notFound > 0 && <span className="text-amber-300"> · {notFound} driver{notFound === 1 ? "" : "s"} not found in users</span>}
            </span>
          ))}
        </div>
      )}
      {st.lines.length > 0 && (dateCol >= 0 || showBranch) && (
        <div className="grid grid-cols-[5.5rem_minmax(0,1fr)] gap-x-2 gap-y-1.5 rounded-md border border-white/10 bg-white/[0.02] px-2.5 py-2">
          {dateCol >= 0 && chips(dateCol, "By day", groupTotals(dateCol).sort((a, b) => sortByDate(a.v, b.v)))}
          {realDates && chips(checkCol, "Date check", groupTotals(checkCol).sort((a, b) => a.v.localeCompare(b.v)))}
          {showBranch && chips(BRANCH, "By branch", groupTotals(BRANCH).sort((a, b) => b.total - a.total || a.v.localeCompare(b.v)))}
        </div>
      )}
      {filtering && (
        <div className="flex items-center gap-2 text-[11px] text-slate-300">
          Showing {visible.length} of {st.lines.length} rows · <span className="font-semibold tabular-nums text-white">{fmtMoney(visibleTotal)}</span>
          <button type="button" onClick={() => setFilters({})} className="font-semibold text-blue-300 hover:underline">Clear filters</button>
        </div>
      )}
      {techMode && (
        <div className="max-h-[32rem] overflow-auto rounded-md border border-white/10">
          <table className="w-full text-xs">
            <thead className="sticky top-0 z-10 bg-slate-900">
              <tr className="border-b border-white/10 text-left text-[10px] uppercase text-slate-500">
                <th className="whitespace-nowrap px-2 py-1.5"><span className="inline-flex items-center gap-1">{st.columns[dateCol]}{funnel(dateCol, st.columns[dateCol])}</span></th>
                <th className="whitespace-nowrap px-2 py-1.5"><span className="inline-flex items-center gap-1">{st.columns[nameCol]}{funnel(nameCol, st.columns[nameCol])}</span></th>
                <th className="whitespace-nowrap px-2 py-1.5">Original branch</th>
                <th className="whitespace-nowrap px-2 py-1.5"><span className="inline-flex items-center gap-1">Destination branch (Flashtech applied){funnel(BRANCH, "Destination branch")}</span></th>
                <th className="whitespace-nowrap px-2 py-1.5 text-right"><span className="inline-flex items-center gap-1">{st.amountLabel}{funnel(AMT, st.amountLabel)}</span></th>
              </tr>
            </thead>
            <tbody>
              {visible.length === 0 ? (
                <tr><td colSpan={5} className="px-2 py-2 text-slate-500">No rows match these filters.</td></tr>
              ) : (
                visible.map(({ l, i }) => {
                  const a = techArea.get(l);
                  const flash = a?.source === "flash";
                  return (
                    <tr key={i} className={`border-t border-white/5 hover:bg-white/5 ${flash ? "bg-cyan-500/[0.08]" : "odd:bg-white/[0.02]"}`}>
                      <td className="whitespace-nowrap px-2 py-1 text-slate-200">{l.cells[dateCol] || "—"}</td>
                      <td className="whitespace-nowrap px-2 py-1 text-slate-200">{l.cells[nameCol] || "—"}</td>
                      <td className={`whitespace-nowrap px-2 py-1 ${a?.original ? "text-slate-200" : "text-amber-300"}`} title={a?.why ?? ""}>{a?.original || "Not found"}</td>
                      <td className="whitespace-nowrap px-2 py-1">
                        {flash ? (
                          <span className="inline-flex items-center gap-1 rounded border border-cyan-400/40 bg-cyan-500/15 px-1.5 py-0.5 font-semibold text-cyan-200" title={a!.note}>
                            {a!.branch} <span className="text-[10px] font-normal text-cyan-300/80">Flashtech {usDayShort(a!.note)}</span>
                          </span>
                        ) : a?.source === "station" ? (
                          <span className="text-amber-300" title={`${a.why ?? "Driver not found"} — the station's branch is used`}>{a.branch} <span className="text-[10px]">(station)</span></span>
                        ) : (
                          <span className={a?.branch ? "text-white" : "text-amber-300"}>{a?.branch || "No branch"}</span>
                        )}
                      </td>
                      <td className="whitespace-nowrap px-2 py-1 text-right font-medium tabular-nums text-white">{fmtMoney(amountOf(l))}</td>
                    </tr>
                  );
                })
              )}
            </tbody>
            <tfoot className="sticky bottom-0 bg-slate-900">
              <tr className="border-t border-white/10 font-semibold text-white">
                <td colSpan={4} className="px-2 py-1.5">
                  {filtering
                    ? <>Total · {visible.length} of {st.lines.length} lines <span className="font-normal text-slate-400">(filtered — all lines {fmtMoney(total)})</span></>
                    : <>Total · {st.lines.length} line{st.lines.length === 1 ? "" : "s"}</>}
                </td>
                <td className="px-2 py-1.5 text-right tabular-nums">{fmtMoney(filtering ? visibleTotal : total)}</td>
              </tr>
            </tfoot>
          </table>
        </div>
      )}
      <div className={`overflow-x-auto ${editMode ? "" : "max-h-[32rem] overflow-y-auto rounded-md border border-white/10"} ${techMode ? "hidden" : ""}`}>
        <table className="w-full text-xs">
          <thead className={editMode ? "" : "sticky top-0 z-10 bg-slate-900"}>
            <tr className={`text-left text-[10px] uppercase text-slate-500 ${editMode ? "" : "border-b border-white/10"}`}>
              {st.columns.map((c, j) => hidden.has(j) ? null : (
                <th key={j} className={editMode ? "min-w-[8rem] px-1 py-1" : "whitespace-nowrap px-2 py-1.5"}>
                  {editMode ? (
                    <div className="flex items-center gap-0.5">
                      <input value={c} onChange={(e) => setSt((s) => ({ ...s, columns: s.columns.map((x, k) => (k === j ? e.target.value : x)) }))} placeholder="Heading" className={headInput} />
                      {st.lines.length > 0 && funnel(j, c)}
                      <button type="button" onClick={() => dropColumn(j)} className="rounded p-0.5 text-slate-600 hover:text-red-300" title="Remove this column"><X className="h-3 w-3" /></button>
                    </div>
                  ) : (
                    <span className="inline-flex items-center gap-1">{c || "—"}{st.lines.length > 0 && funnel(j, c)}</span>
                  )}
                </th>
              ))}
              <th className={editMode ? "w-28 px-1 py-1 text-right" : "whitespace-nowrap px-2 py-1.5 text-right"}>
                <span className="inline-flex items-center justify-end gap-0.5">
                  {editMode ? (
                    <input value={st.amountLabel} onChange={(e) => setSt((s) => ({ ...s, amountLabel: e.target.value }))} placeholder="Amount" className={`${headInput} text-right`} title="The money column — added up against the expense" />
                  ) : (
                    st.amountLabel
                  )}
                  {st.lines.length > 0 && funnel(AMT, st.amountLabel)}
                </span>
              </th>
              {editMode && (
                <th className="w-24 px-1 py-1 text-left">
                  <button type="button" onClick={addColumn} className="inline-flex items-center gap-0.5 whitespace-nowrap rounded px-1 py-0.5 text-[10px] font-semibold normal-case text-sky-300 hover:bg-white/5">
                    <Plus className="h-3 w-3" /> Add column
                  </button>
                </th>
              )}
            </tr>
          </thead>
          <tbody>
            {st.lines.length === 0 ? (
              <tr><td colSpan={st.columns.length + 2} className="px-1 py-2 text-slate-500">No rows yet — + Add row.</td></tr>
            ) : visible.length === 0 ? (
              <tr><td colSpan={st.columns.length + 2} className="px-1 py-2 text-slate-500">No rows match these filters.</td></tr>
            ) : editMode ? (
              visible.map(({ l, i }) => (
                <tr key={i}>
                  {st.columns.map((c, j) => (
                    <td key={j} className="px-1 py-0.5">
                      {j === locationCol ? (
                        <select value={l.cells[j] ?? ""} onChange={(e) => setCell(i, j, e.target.value)} aria-label={c || "Location"} className={cellInput}>
                          <option value="">Pick a branch…</option>
                          {LOCATION_BRANCHES.map((b) => <option key={b} value={b}>{b}</option>)}
                          {l.cells[j] && !LOCATION_BRANCHES.includes(l.cells[j]) && <option value={l.cells[j]}>{l.cells[j]}</option>}
                        </select>
                      ) : (
                        <input value={l.cells[j] ?? ""} onChange={(e) => setCell(i, j, e.target.value)} placeholder={c} className={cellInput} />
                      )}
                    </td>
                  ))}
                  <td className="px-1 py-0.5">
                    <input
                      value={l.amountText}
                      onChange={(e) => setSt((s) => ({ ...s, lines: s.lines.map((x, k) => (k === i ? { ...x, amountText: e.target.value } : x)) }))}
                      placeholder="0.00"
                      inputMode="decimal"
                      className={`${cellInput} text-right tabular-nums`}
                    />
                  </td>
                  <td className="px-1 py-0.5">
                    <button type="button" onClick={() => setSt((s) => ({ ...s, lines: s.lines.filter((_, k) => k !== i) }))} className="rounded p-1 text-slate-400 hover:bg-red-500/15 hover:text-red-300" title="Remove row"><Trash2 className="h-3.5 w-3.5" /></button>
                  </td>
                </tr>
              ))
            ) : (
              visible.map(({ l, i }) => (
                <tr key={i} className="border-t border-white/5 odd:bg-white/[0.02] hover:bg-white/5">
                  {st.columns.map((_, j) => {
                    if (hidden.has(j)) return null;
                    if (realDates && j === dateCol) {
                      const check = l.cells[checkCol] ?? "";
                      const late = /^delayed/i.test(check);
                      const lost = /not matched/i.test(check);
                      return (
                        <td key={j} className="whitespace-nowrap px-2 py-1">
                          <span className="text-slate-200">{l.cells[dateCol] || "—"}</span>
                          {l.cells[timeCol] && <span className="ml-1.5 tabular-nums text-slate-400">{l.cells[timeCol]}</span>}
                          {late && (
                            <span className="ml-1.5 rounded bg-amber-500/15 px-1.5 py-0.5 text-[10px] font-semibold text-amber-300" title={`On the invoice as ${l.cells[postedCol]} (posted date)`}>
                              posted {shortDay(l.cells[postedCol] ?? "")} · +{check.match(/\d+/)?.[0]}d
                            </span>
                          )}
                          {lost && <span className="ml-1.5 rounded bg-red-500/15 px-1.5 py-0.5 text-[10px] font-semibold text-red-300" title="Not found in the Car IQ transactions — this is the invoice (posted) date">invoice date</span>}
                        </td>
                      );
                    }
                    return <td key={j} className="whitespace-nowrap px-2 py-1 text-slate-200">{l.cells[j] || "—"}</td>;
                  })}
                  <td className="whitespace-nowrap px-2 py-1 text-right font-medium tabular-nums text-white">{fmtMoney(Number(l.amountText) || 0)}</td>
                </tr>
              ))
            )}
          </tbody>
          {!editMode && st.lines.length > 0 && (
            <tfoot className="sticky bottom-0 bg-slate-900">
              <tr className="border-t border-white/10 font-semibold text-white">
                <td colSpan={shown} className="px-2 py-1.5">
                  {filtering
                    ? <>Total · {visible.length} of {st.lines.length} lines <span className="font-normal text-slate-400">(filtered — all lines {fmtMoney(total)})</span></>
                    : <>Total · {st.lines.length} line{st.lines.length === 1 ? "" : "s"}</>}
                </td>
                <td className="px-2 py-1.5 text-right tabular-nums">{fmtMoney(filtering ? visibleTotal : total)}</td>
              </tr>
            </tfoot>
          )}
        </table>
      </div>
      {canEdit && !editMode && (
        <div className="flex items-center gap-2">
          <button type="button" onClick={() => setEditMode(true)} className="inline-flex items-center gap-1 rounded border border-white/15 px-2 py-1 text-[11px] text-slate-300 hover:border-blue-400 hover:text-blue-300">
            <Pencil className="h-3 w-3" /> Edit breakdown
          </button>
        </div>
      )}
      {editMode && (
        <div className="flex items-center gap-2">
          <button type="button" onClick={addRow} className="inline-flex items-center gap-1 rounded border border-white/15 px-2 py-1 text-[11px] text-slate-300 hover:border-blue-400 hover:text-blue-300">
            <Plus className="h-3 w-3" /> Add row
          </button>
          {/* Invoices fill the breakdown by being attached (row's Attach / Edit) — no button here. */}
          {autoFilling && (
            <span className="inline-flex items-center gap-1 text-[11px] text-sky-300"><Loader2 className="h-3 w-3 animate-spin" /> Reading the attached invoice…</span>
          )}
          {dirty && (
            <button type="button" onClick={() => void save()} disabled={saving} className="inline-flex items-center gap-1 rounded bg-blue-600 px-3 py-1 text-[11px] font-semibold text-white hover:bg-blue-500 disabled:opacity-50">
              {saving && <Loader2 className="h-3 w-3 animate-spin" />} Save breakdown
            </button>
          )}
          {(dirty || hasSaved) && (
            <button type="button" onClick={cancelEdit} disabled={saving} className="text-[11px] text-slate-400 hover:text-white">
              {dirty ? "Cancel" : "Done"}
            </button>
          )}
        </div>
      )}
    </div>
  );
}

const OTHER = "__other__";
const inputCls = "w-full rounded-lg border border-white/10 bg-slate-800 px-3 py-2 text-sm text-white focus:border-blue-500 focus:outline-none";

function CompanyExpenseForm({ editing, accounts, extraCategories, onClose, onSaved }: {
  editing: CompanyExpense | null;
  accounts: string[];
  extraCategories: string[];
  onClose: () => void;
  onSaved: () => Promise<void>;
}) {
  const categoryList = useMemo(
    () => [...new Set([...COMPANY_EXPENSE_CATEGORIES, ...extraCategories.filter(Boolean)])].sort((a, b) => a.localeCompare(b)),
    [extraCategories]
  );
  const known = new Set([COMPANY_BRANCH, ...COMPANY_EXPENSE_BRANCHES, ...COMPANY_EXPENSE_STATES]);
  const [amount, setAmount] = useState(editing ? Math.abs(editing.amount).toFixed(2) : "");
  const [credit, setCredit] = useState(!!editing && editing.amount < 0);
  const [date, setDate] = useState(editing?.expenseDate || todayISO());
  const [categoryPick, setCategoryPick] = useState(editing?.category ?? "");
  const [categoryOther, setCategoryOther] = useState("");
  const [branch, setBranch] = useState(editing?.branch ?? COMPANY_BRANCH);
  const [memo, setMemo] = useState(editing?.memo ?? "");
  const [account, setAccount] = useState(editing?.account ?? "");
  const { companyId } = useAuth();
  /** Files already saved on it (minus any removed here) and new ones picked, uploaded on Save. */
  const [kept, setKept] = useState<CompanyExpenseFile[]>(editing?.receipts ?? []);
  const [picked, setPicked] = useState<{ file: File; url: string }[]>([]);
  const [lightbox, setLightbox] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const fileCount = kept.length + picked.length;
  // A Car IQ invoice among the picked PDFs → its lines become the breakdown on Save.
  const hadBreakdown = (editing?.breakdown.lines.length ?? 0) > 0;
  const [invoice, setInvoice] = useState<{ fileUrl: string; inv: CarIqInvoice } | null>(null);
  const [readingInvoice, setReadingInvoice] = useState(false);
  // Removing the invoice the breakdown was read from clears the breakdown on Save (unless kept).
  const isPdfAttachment = (f: CompanyExpenseFile) => isPdfReceipt(f.url) || /\.pdf$/i.test(f.name);
  const savedBreakdown = editing?.breakdown;
  const removedNow = (editing?.receipts ?? []).filter((f) => !kept.some((k) => k.url === f.url));
  const breakdownFromRemoved =
    !!savedBreakdown &&
    hadBreakdown &&
    isCarIqBreakdown(savedBreakdown) &&
    (savedBreakdown.source
      ? !!savedBreakdown.source.fileUrl && removedNow.some((f) => f.url === savedBreakdown.source!.fileUrl)
      : removedNow.some(isPdfAttachment) && !kept.some(isPdfAttachment));
  const [clearOnRemove, setClearOnRemove] = useState(true);
  // Fill by default when there's nothing to lose: no breakdown, or the old one goes with its invoice.
  const [fillChoice, setFillBreakdown] = useState<boolean | null>(null);
  const fillBreakdown = fillChoice ?? (!hadBreakdown || breakdownFromRemoved);
  const addFiles = (files: FileList | null) => {
    if (!files) return;
    const room = MAX_COMPANY_EXPENSE_FILES - fileCount;
    const list = Array.from(files).slice(0, Math.max(0, room));
    if (files.length > list.length) setError(`Up to ${MAX_COMPANY_EXPENSE_FILES} files per expense.`);
    const added = list.map((file) => ({ file, url: URL.createObjectURL(file) }));
    setPicked((p) => [...p, ...added]);
    const pdf = added.find((a) => isPdfFile(a.file));
    if (pdf && !invoice) {
      setReadingInvoice(true);
      void pdf.file
        .arrayBuffer()
        .then((buf) => readCarIqInvoice(new Uint8Array(buf)))
        .then((inv) => { if (inv) setInvoice({ fileUrl: pdf.url, inv }); })
        .catch((e) => console.warn("Car IQ invoice read failed", e))
        .finally(() => setReadingInvoice(false));
    }
  };
  const removePicked = (url: string) => {
    setPicked((x) => x.filter((y) => y.url !== url));
    if (invoice?.fileUrl === url) setInvoice(null);
  };

  const save = async () => {
    const n = Number(amount.replace(/[$,\s]/g, ""));
    const category = categoryPick === OTHER ? normalizeCategory(categoryOther) : categoryPick;
    if (!isFinite(n) || n <= 0) return setError("Enter the amount.");
    if (!date) return setError("Pick the date.");
    if (!category) return setError("Pick a category.");
    setSaving(true);
    setError(null);
    try {
      const input = { amount: credit ? -n : n, expenseDate: date, category, branch: branch || COMPANY_BRANCH, memo, account };
      let id = editing?.id ?? "";
      if (editing) await updateCompanyExpense(editing.id, input);
      else id = await addCompanyExpense(input);
      const removed = removedNow;
      /** The invoice PDF as stored, once uploaded — the breakdown keeps it as its source. */
      let invoiceStored: { url: string; name: string } | null = null;
      if (picked.length > 0 || removed.length > 0) {
        if (picked.length > 0 && !companyId) throw new Error("Couldn't attach the files - no company on this sign-in.");
        const uploaded: CompanyExpenseFile[] = [];
        try {
          for (const p of picked) {
            const r = await uploadExpenseReceipt(companyId!, `company-${id}`, p.file);
            uploaded.push({ url: r.url, path: r.fullPath, name: p.file.name });
            if (p.url === invoice?.fileUrl) invoiceStored = { url: r.url, name: p.file.name };
          }
        } finally {
          // Save whatever made it up, even if one upload failed.
          await setCompanyExpenseReceipts(id, [...kept, ...uploaded]);
        }
        for (const f of removed) if (f.path) void deleteExpenseReceiptFile(f.path).catch(() => {});
      }
      const filled = !!invoice && fillBreakdown;
      const cleared = !filled && breakdownFromRemoved && clearOnRemove;
      if (filled) await setCompanyExpenseBreakdown(id, carIqBreakdown(invoice!.inv, invoiceStored ?? undefined));
      else if (cleared) await setCompanyExpenseBreakdown(id, emptyBreakdown());
      toast.success(
        `${editing ? "Expense updated" : "Expense added"}${
          filled ? ` · breakdown filled with ${invoice!.inv.purchases.length} lines from the invoice` : cleared ? " · breakdown cleared with its invoice" : ""
        }`
      );
      await onSaved();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Couldn't save");
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4" onMouseDown={(e) => { if (e.target === e.currentTarget && !saving) onClose(); }}>
      <div className="w-full max-w-lg rounded-xl border border-white/10 bg-slate-900 p-5 shadow-2xl">
        <div className="mb-4 flex items-center justify-between">
          <h3 className="text-lg font-semibold text-white">{editing ? "Edit Expense" : "Add Expense"}</h3>
          <button type="button" onClick={onClose} disabled={saving} className="rounded p-1 text-slate-400 hover:bg-white/10 hover:text-white"><X className="h-4 w-4" /></button>
        </div>
        <div className="grid gap-3 sm:grid-cols-2">
          <label className="block text-xs font-semibold text-slate-300">
            Amount
            <input inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value.replace(/[^0-9.,$]/g, ""))} placeholder="0.00" className={`${inputCls} mt-1`} autoFocus />
            <span className="mt-1 flex items-center gap-1.5 font-normal text-slate-400">
              <input type="checkbox" checked={credit} onChange={(e) => setCredit(e.target.checked)} /> Credit / refund (taken off the total)
            </span>
          </label>
          <label className="block text-xs font-semibold text-slate-300">
            Date
            <input type="date" value={date} onChange={(e) => setDate(e.target.value)} className={`${inputCls} mt-1 [color-scheme:dark]`} />
          </label>
          <label className="block text-xs font-semibold text-slate-300 sm:col-span-2">
            Category
            <select value={categoryPick} onChange={(e) => setCategoryPick(e.target.value)} className={`${inputCls} mt-1`}>
              <option value="">Pick a category…</option>
              {categoryList.map((c) => <option key={c} value={c}>{c}</option>)}
              <option value={OTHER}>Other (type it)…</option>
            </select>
            {categoryPick === OTHER && <input value={categoryOther} onChange={(e) => setCategoryOther(e.target.value)} placeholder="New category" className={`${inputCls} mt-2`} />}
          </label>
          <label className="block text-xs font-semibold text-slate-300 sm:col-span-2">
            Branch
            <select value={branch} onChange={(e) => setBranch(e.target.value)} className={`${inputCls} mt-1`}>
              <option value={COMPANY_BRANCH}>Company (company-wide)</option>
              {!known.has(branch) && branch && <option value={branch}>{branch} (as saved)</option>}
              <optgroup label="Branches">
                {COMPANY_EXPENSE_BRANCHES.map((b) => <option key={b} value={b}>{b}</option>)}
              </optgroup>
              <optgroup label="States">
                {COMPANY_EXPENSE_STATES.map((s) => <option key={s} value={s}>{s}</option>)}
              </optgroup>
            </select>
          </label>
          <label className="block text-xs font-semibold text-slate-300 sm:col-span-2">
            Memo
            <input value={memo} onChange={(e) => setMemo(e.target.value)} placeholder="e.g. Lease Expense, Utility Expense, IRS Federal Tax" className={`${inputCls} mt-1`} />
          </label>
          <div className="block text-xs font-semibold text-slate-300 sm:col-span-2">
            Attachments <span className="font-normal text-slate-500">(optional - receipts, bills, photos or PDFs; up to {MAX_COMPANY_EXPENSE_FILES})</span>
            <div className="mt-1 flex flex-wrap items-center gap-2">
              {kept.map((f) => (
                <span key={f.url} className="relative">
                  <FileThumb url={f.url} name={f.name} size="h-14 w-14" onClick={() => setLightbox(f.url)} />
                  <button type="button" onClick={() => setKept((k) => k.filter((x) => x.url !== f.url))} disabled={saving} className="absolute -right-1.5 -top-1.5 rounded-full bg-red-600 p-0.5 text-white hover:bg-red-500" title="Remove"><X className="h-3 w-3" /></button>
                </span>
              ))}
              {picked.map((p) => (
                <span key={p.url} className="relative">
                  <FileThumb url={p.url} name={p.file.name} size="h-14 w-14" onClick={() => window.open(p.url, "_blank")} />
                  <span className="pointer-events-none absolute inset-x-0 bottom-0 rounded-b bg-blue-600/80 text-center text-[9px] font-semibold text-white">New</span>
                  <button type="button" onClick={() => removePicked(p.url)} disabled={saving} className="absolute -right-1.5 -top-1.5 rounded-full bg-red-600 p-0.5 text-white hover:bg-red-500" title="Remove"><X className="h-3 w-3" /></button>
                </span>
              ))}
              {fileCount < MAX_COMPANY_EXPENSE_FILES && (
                <label className="flex h-14 w-14 cursor-pointer flex-col items-center justify-center gap-0.5 rounded border border-dashed border-white/25 text-[10px] font-normal text-slate-400 hover:border-blue-400 hover:text-blue-300">
                  <Paperclip className="h-4 w-4" /> Attach
                  <input type="file" accept="image/*,application/pdf" multiple className="sr-only" disabled={saving} onChange={(e) => { addFiles(e.target.files); e.target.value = ""; }} />
                </label>
              )}
            </div>
          </div>
          {breakdownFromRemoved && !(invoice && fillBreakdown) && (
            <label className="flex items-start gap-1.5 rounded-lg border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-xs font-normal text-amber-200 sm:col-span-2">
              <input type="checkbox" className="mt-0.5" checked={clearOnRemove} onChange={(e) => setClearOnRemove(e.target.checked)} />
              <span>
                The breakdown ({savedBreakdown!.lines.length} lines) was read from the invoice you removed. Clear it on Save.
              </span>
            </label>
          )}
          {(readingInvoice || invoice) && (
            <div className="rounded-lg border border-sky-500/30 bg-sky-500/10 px-3 py-2 text-xs text-sky-100 sm:col-span-2">
              {readingInvoice && !invoice ? (
                <span className="inline-flex items-center gap-1.5"><Loader2 className="h-3.5 w-3.5 animate-spin" /> Reading the PDF…</span>
              ) : invoice ? (
                (() => {
                  const inv = invoice.inv;
                  const sumLines = inv.purchases.reduce((s, p) => s + p.amount, 0);
                  const typed = Number(amount.replace(/[$,\s]/g, ""));
                  const drivers = new Set(inv.purchases.map((p) => p.driver)).size;
                  const days = new Set(inv.purchases.map((p) => p.date)).size;
                  return (
                    <>
                      <p className="font-semibold">
                        Car IQ invoice{inv.invoiceNo ? ` ${inv.invoiceNo}` : ""}{inv.billingPeriod ? ` · ${inv.billingPeriod}` : ""}
                      </p>
                      <p className="mt-0.5 text-sky-200/90">
                        {inv.purchases.length} purchases · {drivers} drivers · {days} days · {fmtMoney(sumLines)}
                        {isFinite(typed) && typed > 0 && Math.abs(typed - sumLines) >= 0.005 && (
                          <span className="text-amber-300"> — this expense is {fmtMoney(typed)}</span>
                        )}
                      </p>
                      {inv.warnings.map((w) => <p key={w} className="mt-0.5 text-amber-300">{w}</p>)}
                      <label className="mt-1.5 flex items-center gap-1.5 font-normal text-sky-100">
                        <input type="checkbox" checked={fillBreakdown} onChange={(e) => setFillBreakdown(e.target.checked)} />
                        {hadBreakdown
                          ? `Replace the breakdown (${editing!.breakdown.lines.length} lines now) with every purchase, by date`
                          : "Fill the breakdown with every purchase, by date"}
                      </label>
                    </>
                  );
                })()
              ) : null}
            </div>
          )}
          <label className="block text-xs font-semibold text-slate-300 sm:col-span-2">
            Account <span className="font-normal text-slate-500">(optional — the bank account it was paid from)</span>
            <input value={account} onChange={(e) => setAccount(e.target.value)} list="company-expense-accounts" placeholder="e.g. 3510" maxLength={20} className={`${inputCls} mt-1`} />
            <datalist id="company-expense-accounts">{accounts.map((a) => <option key={a} value={a} />)}</datalist>
          </label>
        </div>
        {error && <p className="mt-3 text-sm text-red-300">{error}</p>}
        <div className="mt-5 flex justify-end gap-2">
          <button type="button" onClick={onClose} disabled={saving} className="rounded-lg bg-slate-800 px-4 py-2 text-sm font-semibold text-white hover:bg-slate-700">Cancel</button>
          <button type="button" onClick={() => void save()} disabled={saving || readingInvoice} className="inline-flex items-center gap-2 rounded-lg bg-blue-600 px-4 py-2 text-sm font-semibold text-white hover:bg-blue-700 disabled:opacity-50">
            {saving && <Loader2 className="h-4 w-4 animate-spin" />} {saving && picked.length > 0 ? "Uploading…" : readingInvoice ? "Reading PDF…" : editing ? "Save" : "Add Expense"}
          </button>
        </div>
      </div>
      {lightbox && <ReceiptLightbox url={lightbox} urls={kept.map((f) => f.url)} onClose={() => setLightbox(null)} />}
    </div>
  );
}

/** Date = the real purchase day (from the transactions Excel); Posted = the invoice's date. */
const CAR_IQ_COLUMNS = ["Date", "Time", "Posted", "Date check", "Branch", "Driver", "Service", "Location", "Product", "Units", "Unit Price", "Vehicle"];
const addDays = (iso: string, n: number) => { const d = new Date(`${iso}T00:00:00Z`); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };
const dateCheck = (m: RealDateMatch | undefined) => (!m?.purchase ? "Not matched (invoice date)" : m.delay === 0 ? "Same day" : `Delayed ${m.delay} day${m.delay === 1 ? "" : "s"}`);
const CAR_IQ_BRANCHES = LOCATIONS_DATA.filter((l) => !l.isPhilippines && !l.isMexico).map((l) => l.location).sort((a, b) => a.localeCompare(b));
type BranchSource = "station" | "driver" | "picked" | "none";
const isCarIqRow = (r: CompanyExpense) => /car\s*iq|element\s*pay/i.test(`${r.memo} ${r.category}`);
const usDay = (iso: string) => { const [y, m, d] = iso.split("-"); return y && m && d ? `${m}/${d}/${y}` : iso; };
const dayGap = (a: string, b: string) => Math.abs(new Date(`${a}T00:00:00`).getTime() - new Date(`${b}T00:00:00`).getTime()) / 86400000;

/**
 * Import Car IQ transactions: reads the Car IQ / Element Pay invoice (PDF) and puts every
 * transaction (date, driver, where, product, gallons, price, vehicle) as the breakdown of the
 * matching Other Expense (same amount — the bank's "Car IQ" line), with the PDF attached.
 * If no expense matches, it can add one.
 */
function CarIqInvoiceImport({ saved, onClose, onSaved }: { saved: CompanyExpense[]; onClose: () => void; onSaved: () => Promise<void> }) {
  const { companyId } = useAuth();
  const [file, setFile] = useState<File | null>(null);
  const [inv, setInv] = useState<CarIqInvoiceFile | null>(null);
  const [reading, setReading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [target, setTarget] = useState<string>("new");
  const [people, setPeople] = useState<ProfileRow[]>([]);
  useEffect(() => { getCompanyUsers().then(setPeople).catch(() => undefined); }, []);
  /** Real purchases saved by Overall Expenses → Import Car IQ (the transactions Excel) around this invoice's dates. */
  const [real, setReal] = useState<RealPurchase[] | null>(null);
  const [realError, setRealError] = useState<string | null>(null);
  const [showDelayed, setShowDelayed] = useState(false);
  useEffect(() => {
    setReal(null);
    setRealError(null);
    if (!inv || !inv.lines.length) return;
    const days = inv.lines.map((l) => l.date).filter(Boolean).sort();
    const from = addDays(inv.periodStart || days[0], -4);
    const to = inv.periodEnd || days[days.length - 1];
    let on = true;
    getCarIqPurchases(from, to)
      .then((rows) => { if (on) setReal(rows.map((r) => ({ date: r.date, time: r.time || "", posted: r.posted || "", driver: r.driver, amount: r.amount, merchant: r.merchant || "", address: r.address || "" }))); })
      .catch((err) => { if (on) { setRealError(err instanceof Error ? err.message : String(err)); setReal([]); } });
    return () => { on = false; };
  }, [inv]);
  const realMatch = useMemo(() => (inv && real ? matchRealDates(inv.lines.map((l) => ({ date: l.date, driver: l.driver, amount: l.amount, location: l.location })), real) : []), [inv, real]);
  const matchedN = realMatch.filter((m) => m.purchase).length;
  const delayedN = realMatch.filter((m) => m.purchase && m.delay > 0).length;
  /** Required: the transactions Excel for these dates must be imported in Overall Expenses first. */
  const realMissing = !!inv && real != null && real.length === 0;
  /** Branch picked here for a driver whose lines matched no branch. */
  const [picks, setPicks] = useState<Record<string, string>>({});
  /** Each line's branch: the station's city → the branch covering it; else the driver's own branch; else picked here. */
  const lineBranch = useMemo(() => (inv?.lines ?? []).map((l): { branch: string; source: BranchSource } => {
    const byStation = branchOfStation(l.location);
    if (byStation) return { branch: byStation, source: "station" };
    const byDriver = branchOfDriver(l.driver, people);
    if (byDriver) return { branch: byDriver, source: "driver" };
    const picked = picks[l.driver];
    return picked ? { branch: picked, source: "picked" } : { branch: "", source: "none" };
  }), [inv, people, picks]);
  const byBranch = useMemo(() => {
    const m = new Map<string, { n: number; amount: number; station: number; driver: number; picked: number }>();
    (inv?.lines ?? []).forEach((l, i) => {
      const b = lineBranch[i]?.branch || "Unassigned";
      const g = m.get(b) ?? { n: 0, amount: 0, station: 0, driver: 0, picked: 0 };
      g.n++;
      g.amount += l.amount;
      const src = lineBranch[i]?.source;
      if (src === "station") g.station++; else if (src === "driver") g.driver++; else if (src === "picked") g.picked++;
      m.set(b, g);
    });
    return [...m].sort((a, b) => Number(a[0] === "Unassigned") - Number(b[0] === "Unassigned") || b[1].amount - a[1].amount);
  }, [inv, lineBranch]);
  /** Drivers with lines no branch could be found for — pick one here. */
  const unplaced = useMemo(() => {
    const m = new Map<string, string[]>();
    (inv?.lines ?? []).forEach((l, i) => {
      if (lineBranch[i]?.source === "none" || lineBranch[i]?.source === "picked") m.set(l.driver, [...(m.get(l.driver) ?? []), l.location]);
    });
    return [...m];
  }, [inv, lineBranch]);
  const missingBranch = lineBranch.filter((b) => !b.branch).length;

  const lineSum = inv ? Math.round(inv.lines.reduce((t, l) => t + l.amount, 0) * 100) / 100 : 0;
  /** Fuel only (checked against the transaction lines). */
  const fuel = inv ? inv.purchases ?? lineSum : 0;
  const adjustments = inv?.adjustments ?? [];
  /** What the bank pays: fuel + platform fee − rebates (Total Amount Due). */
  const total = inv ? inv.totalDue ?? fuel : 0;
  // Expenses it could belong to: same amount first (Car IQ ones on top, nearest date), then other Car IQ lines near the date.
  const options = useMemo(() => {
    if (!inv) return [] as CompanyExpense[];
    const when = inv.statementDate || inv.periodEnd;
    const same = saved.filter((r) => Math.abs(r.amount - total) < 0.005);
    const nearCarIq = saved.filter((r) => isCarIqRow(r) && !same.includes(r) && (!when || dayGap(r.expenseDate, when) <= 21));
    const byFit = (a: CompanyExpense, b: CompanyExpense) => Number(isCarIqRow(b)) - Number(isCarIqRow(a)) || (when ? dayGap(a.expenseDate, when) - dayGap(b.expenseDate, when) : 0);
    return [...same.sort(byFit), ...nearCarIq.sort(byFit)];
  }, [inv, saved, total]);
  const chosen = options.find((r) => r.id === target) ?? null;

  const pick = async (f: File) => {
    setFile(f);
    setInv(null);
    setError(null);
    setReading(true);
    try {
      const parsed = await readCarIqInvoiceFile(f);
      if (parsed.lines.length === 0) throw new Error("No transactions found in this PDF.");
      setInv(parsed);
      const t = parsed.totalDue ?? parsed.purchases ?? parsed.lines.reduce((x, l) => x + l.amount, 0);
      const when = parsed.statementDate || parsed.periodEnd;
      const best = saved
        .filter((r) => Math.abs(r.amount - t) < 0.005)
        .sort((a, b) => Number(isCarIqRow(b)) - Number(isCarIqRow(a)) || (when ? dayGap(a.expenseDate, when) - dayGap(b.expenseDate, when) : 0))[0];
      setTarget(best ? best.id : "new");
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setReading(false);
    }
  };

  const save = async () => {
    if (!inv || !file || real == null || realMissing) return;
    if (chosen && chosen.breakdown.lines.length > 0 && !confirm(`This expense already has a breakdown (${chosen.breakdown.lines.length} rows). Replace it with the ${inv.lines.length} Car IQ transactions?`)) return;
    setSaving(true);
    setError(null);
    try {
      let id = chosen?.id ?? "";
      if (!id) {
        id = await addCompanyExpense({
          amount: total,
          expenseDate: inv.statementDate || inv.periodEnd || todayISO(),
          category: "Travel",
          branch: COMPANY_BRANCH,
          memo: `Car IQ${inv.invoiceNo ? ` — invoice ${inv.invoiceNo}` : ""}`,
          account: "",
        });
      }
      await setCompanyExpenseBreakdown(id, {
        columns: CAR_IQ_COLUMNS,
        amountLabel: "Amount",
        lines: inv.lines.map((l, i) => ({
          cells: [
            usDay(realMatch[i]?.purchase?.date || l.date),
            time12(realMatch[i]?.purchase?.time || ""),
            usDay(l.date),
            dateCheck(realMatch[i]),
            lineBranch[i]?.branch || "Unassigned", l.driver, l.service, l.location, l.product, l.units, l.unitPrice ? `$${l.unitPrice.toFixed(3)}` : "", l.vehicle,
          ],
          amount: l.amount,
        })).concat(adjustments.map((a) => ({
          // Platform fee / rebate: not one branch's fuel, so it stays on Company.
          cells: [usDay(a.date), "", usDay(a.date), CAR_IQ_FEE_LINE, COMPANY_BRANCH, "", a.amount < 0 ? "Rebate" : /fee/i.test(a.description) ? "Fee" : "Adjustment", a.description, "", "", "", ""],
          amount: a.amount,
        }))),
      });
      // Attach the invoice PDF (once).
      const existing = chosen?.receipts ?? [];
      if (companyId && !existing.some((f) => f.name === file.name)) {
        try {
          const up = await uploadExpenseReceipt(companyId, `company-${id}`, file);
          await setCompanyExpenseReceipts(id, [...existing, { url: up.url, path: up.fullPath, name: file.name }]);
        } catch (err) {
          toast.warning(`Breakdown saved, but the PDF couldn't be attached: ${err instanceof Error ? err.message : String(err)}`);
        }
      }
      toast.success(`Car IQ invoice imported — ${inv.lines.length} transactions under ${fmtMoney(total)} · ${matchedN} with their real purchase date (${delayedN} delayed)`);
      await onSaved();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setSaving(false);
    }
  };

  const diff = inv ? Math.round((lineSum - fuel) * 100) / 100 : 0;
  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4" onClick={() => !saving && onClose()}>
      <div className="flex max-h-[90vh] w-full max-w-3xl flex-col rounded-xl border border-white/10 bg-slate-900 shadow-2xl" onClick={(e) => e.stopPropagation()}>
        <div className="flex items-center gap-2 border-b border-white/10 px-5 py-4">
          <Fuel className="h-5 w-5 text-cyan-400" />
          <h3 className="text-lg font-semibold text-white">Import Car IQ transactions</h3>
          <button type="button" onClick={onClose} disabled={saving} className="ml-auto text-slate-400 hover:text-white disabled:opacity-40"><X className="h-5 w-5" /></button>
        </div>
        <div className="space-y-4 overflow-y-auto px-5 py-4 text-sm">
          <p className="text-xs text-slate-400">
            Pick the Car IQ / Element Pay invoice (PDF). Every transaction on it (date, driver, where, product, gallons, price, vehicle) becomes the breakdown of the
            matching Car IQ expense, and the PDF is attached to it.
          </p>
          <label className={`inline-flex cursor-pointer items-center gap-2 rounded-lg border border-dashed border-white/20 px-3 py-2 text-sm text-slate-200 hover:border-cyan-400 ${reading || saving ? "pointer-events-none opacity-50" : ""}`}>
            <FileText className="h-4 w-4" /> {file ? "Pick another PDF" : "Pick the invoice PDF"}
            <input type="file" accept=".pdf,application/pdf" className="hidden" onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ""; if (f) void pick(f); }} />
          </label>
          {file && <span className="ml-2 text-xs text-slate-400">{file.name}</span>}
          {reading && <p className="text-xs text-slate-400"><Loader2 className="mr-1 inline h-3.5 w-3.5 animate-spin" /> Reading the invoice…</p>}
          {error && <p className="rounded-md border border-red-500/30 bg-red-500/10 px-3 py-2 text-xs text-red-300">{error}</p>}

          {inv && (
            <>
              <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
                {[
                  ["Invoice", inv.invoiceNo || "—"],
                  ["Statement date", inv.statementDate ? fmtDay(inv.statementDate) : "—"],
                  ["Billing period", inv.periodStart ? `${fmtDay(inv.periodStart)} – ${fmtDay(inv.periodEnd)}` : "—"],
                  [adjustments.length ? "Total due" : "Purchases", fmtMoney(total)],
                ].map(([k, v]) => (
                  <div key={k} className="rounded-lg border border-white/10 bg-white/[0.03] px-3 py-2">
                    <div className="text-[10px] uppercase tracking-wide text-slate-400">{k}</div>
                    <div className="mt-0.5 text-sm font-semibold text-white tabular-nums">{v}</div>
                  </div>
                ))}
              </div>
              <p className={`flex items-center gap-1.5 text-xs ${Math.abs(diff) < 0.005 ? "text-emerald-300" : "text-amber-300"}`}>
                {Math.abs(diff) < 0.005 ? <CheckCircle2 className="h-3.5 w-3.5" /> : <AlertTriangle className="h-3.5 w-3.5" />}
                {inv.lines.length} transactions add up to {fmtMoney(lineSum)}
                {Math.abs(diff) < 0.005 ? " — matches the fuel purchases." : ` — ${fmtMoney(Math.abs(diff))} ${diff > 0 ? "more" : "less"} than the fuel purchases; check the PDF.`}
              </p>
              {adjustments.length > 0 && (
                <div className="rounded-md border border-white/10 bg-white/[0.03] px-3 py-2 text-xs">
                  <div className="flex justify-between text-slate-300"><span>Fuel purchases</span><span className="tabular-nums">{fmtMoney(fuel)}</span></div>
                  {adjustments.map((a, i) => (
                    <div key={i} className="flex justify-between gap-3 text-slate-400">
                      <span className="truncate" title={a.description}>{a.description}</span>
                      <span className={`tabular-nums ${a.amount < 0 ? "text-emerald-300" : ""}`}>{a.amount < 0 ? "−" : "+"}{fmtMoney(Math.abs(a.amount))}</span>
                    </div>
                  ))}
                  <div className="mt-1 flex justify-between border-t border-white/10 pt-1 font-semibold text-white"><span>Total due (what the bank pays)</span><span className="tabular-nums">{fmtMoney(total)}</span></div>
                  <div className="mt-0.5 text-[11px] text-slate-500">Fees and rebates are added to the breakdown under Company, not a branch.</div>
                </div>
              )}
              {real == null ? (
                <p className="text-xs text-slate-400"><Loader2 className="mr-1 inline h-3.5 w-3.5 animate-spin" /> Checking the real purchase dates (Car IQ transactions imported in Overall Expenses)…</p>
              ) : realMissing ? (
                <div className="rounded-md border border-red-500/40 bg-red-500/10 px-3 py-2 text-xs text-red-200">
                  <div className="font-semibold">Import the Car IQ transactions Excel first.</div>
                  <div className="mt-0.5 text-red-200/80">
                    {realError ? `Couldn't read the saved transactions: ${realError}` : <>No Car IQ transactions are saved for {inv.periodStart ? `${fmtDay(inv.periodStart)} – ${fmtDay(inv.periodEnd)}` : "these dates"}. Go to Overall Expenses → Import Car IQ, import the transactions Excel (US_APPLIANCE…TRX….xlsx) that covers these dates, then pick this invoice again.</>}
                  </div>
                </div>
              ) : (
                <div className="rounded-md border border-white/10 bg-white/[0.03] px-3 py-2 text-xs">
                  <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                    <span className="font-semibold text-white">Real purchase dates</span>
                    <span className="text-emerald-300">{matchedN} of {inv.lines.length} matched</span>
                    <span className="text-slate-500">·</span>
                    <span className={delayedN ? "text-amber-300" : "text-slate-300"}>{delayedN} delayed on the invoice</span>
                    <span className="text-slate-500">·</span>
                    <span className="text-slate-300">{matchedN - delayedN} same day</span>
                    {inv.lines.length - matchedN > 0 && (<><span className="text-slate-500">·</span><span className="text-amber-300">{inv.lines.length - matchedN} not found (keep the invoice date)</span></>)}
                    {(delayedN > 0 || matchedN < inv.lines.length) && (
                      <button type="button" onClick={() => setShowDelayed((v) => !v)} className="ml-auto font-semibold text-cyan-300 hover:underline">{showDelayed ? "Hide" : "Show"} lines</button>
                    )}
                  </div>
                  <div className="mt-0.5 text-[11px] text-slate-500">The invoice shows the day a charge posted; Import saves the real day and time from the transactions Excel (Posted keeps the invoice date).</div>
                  {showDelayed && (
                    <div className="mt-2 max-h-56 overflow-y-auto rounded border border-white/10">
                      <table className="w-full text-[11px]">
                        <thead className="sticky top-0 bg-slate-900 text-left text-[10px] uppercase text-slate-500">
                          <tr><th className="px-2 py-1">Driver</th><th className="px-2 py-1">Invoice date</th><th className="px-2 py-1">Real purchase</th><th className="px-2 py-1">Where</th><th className="px-2 py-1 text-right">Amount</th></tr>
                        </thead>
                        <tbody>
                          {inv.lines.map((l, i) => ({ l, m: realMatch[i] })).filter(({ m }) => !m?.purchase || m.delay > 0).map(({ l, m }, k) => (
                            <tr key={k} className="border-t border-white/5">
                              <td className="whitespace-nowrap px-2 py-1 text-slate-200">{l.driver}</td>
                              <td className="whitespace-nowrap px-2 py-1 text-slate-400">{usDay(l.date)}</td>
                              <td className="whitespace-nowrap px-2 py-1">
                                {m?.purchase ? <span className="font-semibold text-white">{usDay(m.purchase.date)} {time12(m.purchase.time)} <span className="font-normal text-amber-300">({m.delay} day{m.delay === 1 ? "" : "s"} earlier)</span></span> : <span className="text-amber-300">Not found in the transactions</span>}
                              </td>
                              <td className="max-w-[14rem] truncate px-2 py-1 text-slate-400" title={m?.purchase?.address || l.location}>{m?.purchase?.address || l.location}</td>
                              <td className="whitespace-nowrap px-2 py-1 text-right tabular-nums text-white">{fmtMoney(l.amount)}</td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  )}
                </div>
              )}
              {inv.unread.length > 0 && (
                <p className="rounded-md border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-xs text-amber-200">
                  {inv.unread.length} line{inv.unread.length === 1 ? "" : "s"} couldn't be read and are left out: {inv.unread.slice(0, 3).join(" · ")}{inv.unread.length > 3 ? " …" : ""}
                </p>
              )}

              <label className="block text-xs text-slate-300">
                Put it under
                <select value={target} onChange={(e) => setTarget(e.target.value)} className="mt-1 w-full rounded-lg border border-white/10 bg-slate-800 px-3 py-2 text-sm text-white">
                  {options.map((r) => (
                    <option key={r.id} value={r.id}>
                      {fmtDay(r.expenseDate)} · {fmtMoney(r.amount)} · {r.category} · {r.memo || "—"}{r.account ? ` · ${r.account}` : ""}{r.breakdown.lines.length ? ` (has ${r.breakdown.lines.length} rows)` : ""}
                    </option>
                  ))}
                  <option value="new">Add as a new expense — {fmtMoney(total)} · Travel · Car IQ</option>
                </select>
              </label>
              {!chosen && options.length === 0 && (
                <p className="text-[11px] text-amber-300">No Other Expense of {fmtMoney(total)} found — it will be added as a new one (Travel · Company · Car IQ).</p>
              )}
              {chosen && chosen.breakdown.lines.length > 0 && (
                <p className="text-[11px] text-amber-300">This expense already has {chosen.breakdown.lines.length} breakdown rows — they'll be replaced.</p>
              )}

              {unplaced.length > 0 && (
                <div className="rounded-md border border-amber-500/30 bg-amber-500/10 px-3 py-2">
                  <div className="mb-1 text-xs font-semibold text-amber-200">
                    No branch from the station or the driver&apos;s profile — pick one{missingBranch ? ` (${missingBranch} line${missingBranch === 1 ? "" : "s"} left)` : ""}
                  </div>
                  <div className="space-y-1">
                    {unplaced.map(([driver, where]) => (
                      <div key={driver} className="flex flex-wrap items-center gap-2 text-xs">
                        <span className="min-w-[8rem] font-medium text-white">{driver}</span>
                        <span className="flex-1 truncate text-slate-400" title={where.join(" · ")}>{[...new Set(where)].join(" · ")}</span>
                        <select
                          value={picks[driver] ?? ""}
                          onChange={(e) => setPicks((p) => ({ ...p, [driver]: e.target.value }))}
                          aria-label={`Branch for ${driver}`}
                          className="rounded border border-white/10 bg-slate-800 px-2 py-1 text-xs text-white"
                        >
                          <option value="">Unassigned</option>
                          {CAR_IQ_BRANCHES.map((b) => <option key={b} value={b}>{b}</option>)}
                        </select>
                      </div>
                    ))}
                  </div>
                </div>
              )}

              <div>
                <div className="mb-1 text-[11px] font-semibold uppercase tracking-wide text-slate-400">By branch</div>
                <div className="max-h-64 overflow-y-auto rounded-md border border-white/10">
                  <table className="w-full text-xs">
                    <tbody>
                      {byBranch.map(([name, d]) => (
                        <tr key={name} className="border-b border-white/5">
                          <td className={`px-3 py-1 ${name === "Unassigned" ? "text-amber-300" : "text-slate-200"}`}>{name}</td>
                          <td className="px-3 py-1 text-[11px] text-slate-500">
                            {[
                              d.station ? `${d.station} by station` : "",
                              d.driver ? `${d.driver} by driver's branch` : "",
                              d.picked ? `${d.picked} picked here` : "",
                            ].filter(Boolean).join(" · ")}
                          </td>
                          <td className="px-3 py-1 text-right text-slate-400 tabular-nums">{d.n} txn{d.n === 1 ? "" : "s"}</td>
                          <td className="px-3 py-1 text-right font-semibold text-white tabular-nums">{fmtMoney(d.amount)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            </>
          )}
        </div>
        <div className="flex justify-end gap-2 border-t border-white/10 px-5 py-3">
          <button type="button" onClick={onClose} disabled={saving} className="rounded-lg bg-slate-800 px-4 py-2 text-sm text-white hover:bg-slate-700 disabled:opacity-50">Cancel</button>
          <button type="button" onClick={() => void save()} disabled={!inv || saving || reading || real == null || realMissing} title={realMissing ? "Import the Car IQ transactions Excel in Overall Expenses first" : undefined} className="inline-flex items-center gap-2 rounded-lg bg-cyan-700 px-4 py-2 text-sm font-semibold text-white hover:bg-cyan-600 disabled:opacity-50">
            {saving && <Loader2 className="h-4 w-4 animate-spin" />} Import {inv ? `${inv.lines.length} transactions` : ""}
          </button>
        </div>
      </div>
    </div>
  );
}

function CompanyExpenseImport({ saved, onClose, onSaved }: { saved: CompanyExpense[]; onClose: () => void; onSaved: () => Promise<void> }) {
  const [file, setFile] = useState<File | null>(null);
  const [reading, setReading] = useState(false);
  const [readError, setReadError] = useState<string | null>(null);
  const [parsed, setParsed] = useState<{ row: ImportRow; alreadySaved: boolean }[] | null>(null);
  const [sheetsSkipped, setSheetsSkipped] = useState<string[]>([]);
  const [saving, setSaving] = useState<number | null>(null);

  const read = async (f: File) => {
    setFile(f);
    setParsed(null);
    setReadError(null);
    setReading(true);
    try {
      const XLSX = await import("xlsx");
      // Dates stay Excel day numbers (no cellDates) so the day never shifts with the browser's time zone.
      const wb = XLSX.read(await f.arrayBuffer(), { type: "array" });
      const all: ImportRow[] = [];
      const skipped: string[] = [];
      for (const name of wb.SheetNames) {
        const rows = parseExpenseSheet(name, XLSX.utils.sheet_to_json<unknown[]>(wb.Sheets[name], { header: 1, defval: null, raw: true }));
        if (rows) all.push(...rows); else skipped.push(name);
      }
      if (all.length === 0) throw new Error("No expense rows found — each sheet needs a header row with Amount, Date, Category, Branch and Memo.");
      setSheetsSkipped(skipped);
      setParsed(markAlreadySaved(all, saved));
    } catch (e) {
      setReadError(e instanceof Error ? e.message : String(e));
    } finally {
      setReading(false);
    }
  };

  const toAdd = (parsed ?? []).filter((p) => !p.alreadySaved && p.row.problems.length === 0);
  const already = (parsed ?? []).filter((p) => p.alreadySaved).length;
  const problems = (parsed ?? []).filter((p) => p.row.problems.length > 0).length;
  const unplaced = (parsed ?? []).filter((p) => !p.row.branchMatched).length;
  const bySheet = useMemo(() => {
    const m = new Map<string, { count: number; amount: number; account: string; period: string }>();
    for (const p of toAdd) {
      const v = m.get(p.row.sheet) ?? { count: 0, amount: 0, account: p.row.account, period: p.row.period };
      v.count++;
      v.amount += p.row.amount;
      m.set(p.row.sheet, v);
    }
    return [...m.entries()];
  }, [toAdd]);

  const save = async () => {
    if (!file || toAdd.length === 0) return;
    setSaving(0);
    try {
      const n = await importCompanyExpenses(toAdd.map((p) => p.row), file.name, setSaving);
      toast.success(`${n} expense${n === 1 ? "" : "s"} imported`);
      await onSaved();
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Import failed");
      setSaving(null);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4" onMouseDown={(e) => { if (e.target === e.currentTarget && saving == null) onClose(); }}>
      <div className="flex max-h-[90vh] w-full max-w-5xl flex-col rounded-xl border border-white/10 bg-slate-900 shadow-2xl">
        <div className="flex items-start justify-between gap-3 border-b border-white/10 p-5">
          <div>
            <h3 className="text-lg font-semibold text-white">Import Other Expenses</h3>
            <p className="text-xs text-slate-400">
              Finance's expenses workbook (.xlsx): one sheet per bank account, columns <span className="text-slate-200">Amount · Date · Category · Branch · Memo</span>. Each sheet's name is its statement period and account (<span className="text-slate-200">101-1115 3510</span> = 10/1 – 11/15, account <span className="text-slate-200">3510</span>); the 4-digit account is saved. Negative amounts are spending; positive ones are saved as credits. Blank Branch = Company. Lines already saved are skipped.
            </p>
          </div>
          <button type="button" onClick={onClose} disabled={saving != null} className="rounded p-1 text-slate-400 hover:bg-white/10 hover:text-white"><X className="h-4 w-4" /></button>
        </div>

        <div className="min-h-0 flex-1 overflow-y-auto p-5">
          <label className="flex cursor-pointer items-center gap-3 rounded-lg border border-dashed border-white/20 bg-slate-800/40 px-4 py-3 text-sm text-slate-200 hover:bg-slate-800/70">
            <FileSpreadsheet className="h-5 w-5 text-emerald-300" />
            <span>{file ? file.name : "Choose the workbook…"}</span>
            {reading && <Loader2 className="h-4 w-4 animate-spin" />}
            <input type="file" accept=".xlsx,.xls" className="sr-only" disabled={saving != null} onChange={(e) => { const f = e.target.files?.[0]; if (f) void read(f); e.target.value = ""; }} />
          </label>
          {readError && <p className="mt-3 text-sm text-red-300">{readError}</p>}

          {parsed && (
            <>
              <div className="mt-4 flex flex-wrap gap-2 text-xs">
                <span className="rounded-md bg-blue-500/15 px-2 py-1 font-semibold text-blue-200">{toAdd.length} to add · {fmtMoney(toAdd.reduce((s, p) => s + p.row.amount, 0))}</span>
                {already > 0 && <span className="rounded-md bg-slate-700/60 px-2 py-1 text-slate-300">{already} already saved — skipped</span>}
                {problems > 0 && <span className="rounded-md bg-red-500/15 px-2 py-1 text-red-200">{problems} missing amount or date — skipped</span>}
                {unplaced > 0 && <span className="rounded-md bg-amber-500/15 px-2 py-1 text-amber-200">{unplaced} branch{unplaced === 1 ? "" : "es"} not recognised — saved as typed</span>}
                {sheetsSkipped.length > 0 && <span className="rounded-md bg-slate-700/60 px-2 py-1 text-slate-300">Sheets without the columns, skipped: {sheetsSkipped.join(", ")}</span>}
              </div>
              {bySheet.length > 0 && (
                <div className="mt-2 flex flex-wrap gap-2 text-xs text-slate-400">
                  {bySheet.map(([s, v]) => (
                    <span key={s} className="rounded border border-white/10 px-2 py-0.5" title={`Sheet "${s}"`}>
                      Account <span className="font-semibold text-slate-200">{v.account}</span>{v.period ? ` · ${v.period}` : ""}: {v.count} · {fmtMoney(v.amount)}
                    </span>
                  ))}
                </div>
              )}
              <table className="mt-3 w-full text-xs">
                <thead>
                  <tr className="border-b border-white/10 text-left uppercase text-slate-400">
                    <th className="px-2 py-1.5">Account</th>
                    <th className="px-2 py-1.5">Row</th>
                    <th className="px-2 py-1.5">Date</th>
                    <th className="px-2 py-1.5 text-right">Amount</th>
                    <th className="px-2 py-1.5">Category</th>
                    <th className="px-2 py-1.5">Branch</th>
                    <th className="px-2 py-1.5">Memo</th>
                    <th className="px-2 py-1.5" />
                  </tr>
                </thead>
                <tbody>
                  {parsed.map(({ row: r, alreadySaved }) => {
                    const skip = alreadySaved || r.problems.length > 0;
                    return (
                      <tr key={`${r.sheet}|${r.rowNumber}`} className={`border-b border-white/5 ${skip ? "opacity-45" : ""}`}>
                        <td className="whitespace-nowrap px-2 py-1 text-slate-400">{r.account}</td>
                        <td className="px-2 py-1 tabular-nums text-slate-500">{r.rowNumber}</td>
                        <td className="whitespace-nowrap px-2 py-1 text-slate-300">{r.expenseDate ? fmtDay(r.expenseDate) : "—"}</td>
                        <td className={`whitespace-nowrap px-2 py-1 text-right tabular-nums ${r.amount < 0 ? "text-emerald-300" : "text-white"}`}>{fmtMoney(r.amount)}</td>
                        <td className="whitespace-nowrap px-2 py-1 text-slate-200">{r.category}</td>
                        <td className={`whitespace-nowrap px-2 py-1 ${r.branchMatched ? "text-slate-200" : "text-amber-300"}`} title={r.branchTyped ? `Typed: ${r.branchTyped}` : undefined}>
                          {r.branch}{r.branchTyped && r.branchMatched && <span className="ml-1 text-[10px] text-slate-500">(was {r.branchTyped})</span>}
                        </td>
                        <td className="max-w-[16rem] truncate px-2 py-1 text-slate-300" title={r.memo}>{r.memo}</td>
                        <td className="whitespace-nowrap px-2 py-1 text-[10px]">
                          {alreadySaved ? <span className="text-slate-400">Already saved</span> : r.problems.length > 0 ? <span className="text-red-300">{r.problems.join(", ")}</span> : !r.branchMatched ? <span className="text-amber-300">Check branch</span> : null}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </>
          )}
        </div>

        <div className="flex items-center justify-end gap-2 border-t border-white/10 p-4">
          <button type="button" onClick={onClose} disabled={saving != null} className="rounded-lg bg-slate-800 px-4 py-2 text-sm font-semibold text-white hover:bg-slate-700">Cancel</button>
          <button type="button" onClick={() => void save()} disabled={saving != null || toAdd.length === 0} className="inline-flex items-center gap-2 rounded-lg bg-emerald-600 px-4 py-2 text-sm font-semibold text-white hover:bg-emerald-500 disabled:opacity-50">
            {saving != null && <Loader2 className="h-4 w-4 animate-spin" />}
            {saving != null ? `Saving ${saving} / ${toAdd.length}…` : `Import ${toAdd.length} expense${toAdd.length === 1 ? "" : "s"}`}
          </button>
        </div>
      </div>
    </div>
  );
}
