/**
 * Claims → OOW Monthly Report (custom: "oow-monthly-report", migration 0486).
 * What out-of-warranty customers paid — Claims' monthly "OOW - NOV 2026"
 * sheets in AHS: each month's payments (DX, labor, parts, mileage, tax,
 * total, how they paid), the month's income by state / branch / payment
 * method, and a year of monthly income. Payments are added here or
 * imported from the sheets (.xlsx or .csv). A month is the payments'
 * Claimed date, like the sheets (or Date collected, switchable).
 * Rules: lib/oowPayments.ts. Same location access rule as Ticket List.
 */
import { useEffect, useMemo, useRef, useState } from "react";
import { Link, useNavigate } from "@tanstack/react-router";
import { AlertTriangle, ChevronLeft, ChevronRight, Download, FileSpreadsheet, Loader2, Pencil, Plus, RefreshCw, Trash2, Upload, X } from "lucide-react";
import { toast } from "sonner";
import type { ModuleDef, SubModuleDef } from "@/lib/modules";
import { useSmartBack } from "@/hooks/useSmartBack";
import { useAuth } from "@/lib/auth";
import { BrandedLoader } from "@/components/BrandedLoader";
import { formatISODate, todayISO } from "@/lib/localDate";
import { sameBranch, uniqueBranches } from "@/lib/branchName";
import { withIncludedRoles } from "@/lib/roleLabels";
import { getLocations } from "@/lib/supabase/locationManagement";
import {
  OOW_AMOUNT_FIELDS,
  OOW_AMOUNT_LABELS,
  OOW_PAYMENT_METHODS,
  OOW_PAYMENT_ROLES,
  markOowAlreadySaved,
  normalizeOowLocation,
  oowGroupTotals,
  oowMonthOf,
  oowPartsSum,
  oowPaymentKey,
  oowSheetPeriod,
  oowTotalOff,
  oowTotals,
  oowYearByMonth,
  parseOowSheet,
  paymentMethodLabel,
  stateForLocation,
  type OowAmountField,
  type OowBranch,
  type OowImportRow,
  type OowMonthBasis,
  type OowPayment,
  type OowPaymentInput,
  type OowTotals,
} from "@/lib/oowPayments";
import {
  addOowPayment,
  deleteOowPayment,
  getOowPayments,
  getOowTicketInfo,
  importOowPayments,
  isOowMigrationMissing,
  updateOowPayment,
  type OowTicketInfo,
} from "@/lib/supabase/oowPayments";

const money = (n: number) => n.toLocaleString("en-US", { style: "currency", currency: "USD" });
/** Blank for 0, like the sheets. */
const cellMoney = (n: number) => (n ? money(n) : "");
const day = (iso: string) => (iso ? formatISODate(iso, { month: "numeric", day: "numeric", year: "numeric" }, "en-US") : "");
const monthLabel = (ym: string) => new Date(Number(ym.slice(0, 4)), Number(ym.slice(5, 7)) - 1, 1).toLocaleDateString("en-US", { month: "long", year: "numeric" });
const shiftMonth = (ym: string, by: number) => {
  const d = new Date(Number(ym.slice(0, 4)), Number(ym.slice(5, 7)) - 1 + by, 1);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`;
};
const BASIS_LABEL: Record<OowMonthBasis, string> = { claimed: "Claimed date", collected: "Date collected" };

type SortKey = "claimedDate" | "collectedDate" | "ticketNo" | "location" | "state" | "total" | "paymentMethod";
const COLUMNS: { key: SortKey | OowAmountField | "remarks"; label: string; right?: boolean; sortable?: boolean }[] = [
  { key: "claimedDate", label: "Claimed", sortable: true },
  { key: "collectedDate", label: "Collected", sortable: true },
  { key: "ticketNo", label: "Ticket #", sortable: true },
  { key: "location", label: "Location", sortable: true },
  { key: "state", label: "State", sortable: true },
  ...OOW_AMOUNT_FIELDS.map((f) => ({ key: f, label: OOW_AMOUNT_LABELS[f], right: true })),
  { key: "total", label: "Total", right: true, sortable: true },
  { key: "paymentMethod", label: "Payment", sortable: true },
  { key: "remarks", label: "Remarks" },
];

function sortRows(rows: OowPayment[], key: SortKey, dir: 1 | -1): OowPayment[] {
  const val = (r: OowPayment): string | number => (key === "total" ? r.total : key === "paymentMethod" ? paymentMethodLabel(r.paymentMethod) : r[key]);
  return [...rows].sort((a, b) => {
    const va = val(a);
    const vb = val(b);
    const c = typeof va === "number" && typeof vb === "number" ? va - vb : String(va).localeCompare(String(vb), undefined, { numeric: true });
    return c * dir || a.claimedDate.localeCompare(b.claimedDate) || a.ticketNo.localeCompare(b.ticketNo) || a.collectedDate.localeCompare(b.collectedDate);
  });
}

export function OowMonthlyReportPage({ mod }: { mod: ModuleDef; sub: SubModuleDef }) {
  const navigate = useNavigate();
  const goBack = useSmartBack(() => navigate({ to: "/m/$module", params: { module: mod.slug } }));
  const { role, extraRoles, allowedLocations } = useAuth();
  const canAccess = withIncludedRoles([role, ...extraRoles]).some((r) => OOW_PAYMENT_ROLES.includes(r));

  const [rows, setRows] = useState<OowPayment[]>([]);
  const [branchList, setBranchList] = useState<OowBranch[]>([]);
  const [tickets, setTickets] = useState<Map<string, OowTicketInfo>>(new Map());
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [needsMigration, setNeedsMigration] = useState(false);
  const [basis, setBasis] = useState<OowMonthBasis>("claimed");
  const [month, setMonth] = useState(() => todayISO().slice(0, 7));
  const monthChosen = useRef(false);
  const [branch, setBranch] = useState("");
  const [method, setMethod] = useState("");
  const [search, setSearch] = useState("");
  const [sort, setSort] = useState<{ key: SortKey; dir: 1 | -1 }>({ key: "claimedDate", dir: 1 });
  const [editing, setEditing] = useState<OowPayment | "new" | null>(null);
  const [importing, setImporting] = useState(false);

  const pickMonth = (m: string) => {
    monthChosen.current = true;
    setMonth(m);
  };

  const load = async () => {
    setLoading(true);
    setError(null);
    try {
      const [payments, locs] = await Promise.all([getOowPayments(), getLocations().catch(() => [])]);
      setRows(payments);
      setBranchList(locs.map((l) => ({ location: l.location, state: l.state })));
      setNeedsMigration(false);
      // First load: an empty current month opens the latest month that has payments.
      if (!monthChosen.current && payments.length) {
        const current = todayISO().slice(0, 7);
        if (!payments.some((p) => oowMonthOf(p, "claimed") === current)) setMonth(payments.map((p) => oowMonthOf(p, "claimed")).sort().pop()!);
      }
      getOowTicketInfo(payments.map((p) => p.ticketNo)).then(setTickets, () => {});
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      setNeedsMigration(isOowMigrationMissing(msg) || /migration 0486/.test(msg));
      setError(msg);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    if (canAccess) void load();
    else setLoading(false);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [canAccess]);

  // Same location access as Ticket List.
  const visible = useMemo(
    () => rows.filter((r) => allowedLocations === null || allowedLocations.some((a) => sameBranch(a, r.location))),
    [rows, allowedLocations],
  );

  const year = Number(month.slice(0, 4));
  const years = useMemo(() => {
    const ys = new Set<number>([Number(todayISO().slice(0, 4)), year]);
    for (const r of visible) {
      const m = oowMonthOf(r, basis);
      if (m) ys.add(Number(m.slice(0, 4)));
    }
    return [...ys].sort((a, b) => b - a);
  }, [visible, basis, year]);
  const yearMonths = useMemo(() => oowYearByMonth(visible, year, basis), [visible, year, basis]);
  const yearTotals = useMemo(() => oowTotals(visible.filter((r) => oowMonthOf(r, basis).startsWith(`${year}-`))), [visible, basis, year]);
  const noDate = useMemo(() => (basis === "collected" ? visible.filter((r) => !r.collectedDate).length : 0), [visible, basis]);

  const monthRows = useMemo(() => visible.filter((r) => oowMonthOf(r, basis) === month), [visible, basis, month]);
  const branchOptions = useMemo(() => uniqueBranches(monthRows.map((r) => r.location)), [monthRows]);
  const methodOptions = useMemo(() => Array.from(new Set(monthRows.map((r) => r.paymentMethod))).sort(), [monthRows]);
  const shown = useMemo(() => {
    const q = search.trim().toLowerCase();
    const filtered = monthRows.filter(
      (r) =>
        (!branch || sameBranch(branch, r.location)) &&
        (!method || r.paymentMethod === method) &&
        (!q || [r.ticketNo, r.location, r.state, r.remarks, paymentMethodLabel(r.paymentMethod)].some((v) => v.toLowerCase().includes(q))),
    );
    return sortRows(filtered, sort.key, sort.dir);
  }, [monthRows, branch, method, search, sort]);
  const shownTotals = useMemo(() => oowTotals(shown), [shown]);
  const byState = useMemo(() => oowGroupTotals(shown, (r) => r.state), [shown]);
  const byBranch = useMemo(() => oowGroupTotals(shown, (r) => uniqueBranches([r.location])[0] ?? ""), [shown]);
  const byMethod = useMemo(() => oowGroupTotals(shown, (r) => paymentMethodLabel(r.paymentMethod)), [shown]);

  const toggleSort = (key: SortKey) => setSort((s) => (s.key === key ? { key, dir: s.dir === 1 ? -1 : 1 } : { key, dir: key === "total" ? -1 : 1 }));

  const remove = async (p: OowPayment) => {
    if (!confirm(`Delete the ${money(p.total)} payment on ${p.ticketNo} (claimed ${day(p.claimedDate)})?`)) return;
    try {
      await deleteOowPayment(p.id);
      toast.success("Payment deleted");
      await load();
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Delete failed");
    }
  };

  const exportMonth = async () => {
    const XLSX = await import("xlsx");
    const wb = XLSX.utils.book_new();
    const head = ["CLAIMED", "DATE COLLECTED", "TICKET#", "LOCATION", "STATE", "DX", "LABOR", "PARTS", "MILEAGE", "TAX", "TOTAL", "PAYMENT METHOD", "Remarks"];
    const body = shown.map((r) => [day(r.claimedDate), day(r.collectedDate), r.ticketNo, r.location, r.state, r.dx || "", r.labor || "", r.parts || "", r.mileage || "", r.tax || "", r.total, r.paymentMethod, r.remarks]);
    const t = shownTotals;
    const main = XLSX.utils.aoa_to_sheet([head, ...body, [], ["", "", "TOTAL", `${t.tickets} tickets`, `${t.payments} payments`, t.dx, t.labor, t.parts, t.mileage, t.tax, t.total, "", ""]]);
    main["!cols"] = head.map((h) => ({ wch: Math.max(9, h.length + 2) }));
    const MON = new Date(year, Number(month.slice(5, 7)) - 1, 1).toLocaleDateString("en-US", { month: "short" }).toUpperCase();
    XLSX.utils.book_append_sheet(wb, main, `OOW - ${MON} ${year}`);
    const groupSheet = (name: string, label: string, groups: { key: string; totals: OowTotals }[]) => {
      const aoa = [[label, "Tickets", "Payments", "DX", "Labor", "Parts", "Mileage", "Tax", "Total"], ...groups.map((g) => [g.key, g.totals.tickets, g.totals.payments, g.totals.dx, g.totals.labor, g.totals.parts, g.totals.mileage, g.totals.tax, g.totals.total]), ["Grand Total", t.tickets, t.payments, t.dx, t.labor, t.parts, t.mileage, t.tax, t.total]];
      XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(aoa), name);
    };
    groupSheet("By State", "STATE", byState);
    groupSheet("By Branch", "LOCATION", byBranch);
    groupSheet("By Payment", "PAYMENT METHOD", byMethod);
    groupSheet(`Year ${year}`, "MONTH", yearMonths.map((m) => ({ key: monthLabel(m.month), totals: m.totals })));
    XLSX.writeFile(wb, `oow_report_${month}${branch ? `_${branch.replace(/[^A-Za-z0-9]+/g, "_")}` : ""}.xlsx`);
  };

  const header = (
    <div className="mb-3 flex flex-wrap items-end justify-between gap-2">
      <div>
        <h1 className="text-lg font-bold">OOW Monthly Report</h1>
        <p className="mt-0.5 text-[11px] text-slate-400">
          What out-of-warranty customers paid — DX, labor, parts, mileage and tax — month by month, with each month&apos;s income by state, branch and payment method.
        </p>
      </div>
      {canAccess && !needsMigration && (
        <div className="flex flex-wrap items-center gap-2">
          <button type="button" onClick={() => setImporting(true)} className="inline-flex items-center gap-1.5 rounded-md border border-white/15 bg-slate-800/70 px-3 py-1.5 text-xs font-semibold text-slate-200 hover:bg-slate-700">
            <Upload className="h-3.5 w-3.5" /> Import sheet
          </button>
          <button type="button" onClick={() => setEditing("new")} className="inline-flex items-center gap-1.5 rounded-md border border-emerald-400/40 bg-emerald-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-emerald-500">
            <Plus className="h-3.5 w-3.5" /> Add payment
          </button>
          <button type="button" onClick={() => void load()} disabled={loading} className="inline-flex items-center gap-1.5 rounded-md border border-white/15 bg-blue-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-blue-500 disabled:opacity-50">
            <RefreshCw className={`h-3.5 w-3.5 ${loading ? "animate-spin" : ""}`} /> {loading ? "Loading…" : "Refresh"}
          </button>
        </div>
      )}
    </div>
  );

  return (
    <div className="min-h-screen flex flex-col bg-slate-950 text-white">
      <main className="flex-1 max-w-[1700px] mx-auto w-full px-4 py-3">
        <div className="flex items-center gap-3 mb-2">
          <button type="button" onClick={goBack} className="inline-flex items-center gap-1.5 rounded-md border border-white/15 bg-slate-800/70 px-2.5 py-1 text-xs text-slate-200 hover:bg-slate-700">
            <ChevronLeft className="h-3.5 w-3.5" /> {mod.label}
          </button>
        </div>
        {header}

        {!canAccess ? (
          <div className="rounded-xl border border-white/10 bg-white/5 px-4 py-10 text-center text-sm text-slate-300">
            OOW payments are for Claims, Accounting and Admin.
          </div>
        ) : needsMigration ? (
          <div className="rounded-xl border border-amber-400/40 bg-amber-500/10 px-4 py-6 text-sm text-amber-100">
            <AlertTriangle className="mr-2 inline h-4 w-4" />
            The OOW Monthly Report needs migration <span className="font-mono">0486_oow_payments.sql</span> — run it in the Supabase SQL Editor, then Refresh.
          </div>
        ) : loading && rows.length === 0 ? (
          <div className="py-12"><BrandedLoader label="Loading OOW payments…" /></div>
        ) : (
          <>
            {error && <p className="mb-2 text-xs text-rose-400">Error: {error}</p>}

            {/* A year of monthly income */}
            <section className="mb-4 rounded-xl border border-white/10 bg-white/5">
              <div className="flex flex-wrap items-center justify-between gap-2 border-b border-white/10 px-3 py-2">
                <h2 className="text-sm font-semibold">
                  Income by month — {year}
                  <span className="ml-2 font-normal text-slate-400">{money(yearTotals.total)} from {yearTotals.tickets} ticket{yearTotals.tickets === 1 ? "" : "s"}</span>
                </h2>
                <div className="flex flex-wrap items-center gap-2 text-xs">
                  <select value={year} onChange={(e) => pickMonth(`${e.target.value}-${month.slice(5, 7)}`)} aria-label="Year" className="rounded-md border border-white/15 bg-slate-950 px-2 py-1 text-white focus:outline-none focus:border-blue-500">
                    {years.map((y) => <option key={y} value={y}>{y}</option>)}
                  </select>
                  <span className="text-slate-400">Month by</span>
                  <div className="inline-flex overflow-hidden rounded-md border border-white/15">
                    {(["claimed", "collected"] as const).map((b) => (
                      <button key={b} type="button" onClick={() => setBasis(b)} className={`px-2 py-1 ${basis === b ? "bg-blue-600 text-white" : "text-slate-300 hover:bg-white/5"}`}>
                        {BASIS_LABEL[b]}
                      </button>
                    ))}
                  </div>
                </div>
              </div>
              <div className="overflow-x-auto">
                <table className="w-full text-xs">
                  <thead>
                    <tr className="border-b border-white/10 bg-white/5 text-slate-400">
                      <th className="px-3 py-1.5 text-left font-semibold">Month</th>
                      <th className="px-3 py-1.5 text-right font-semibold">Tickets</th>
                      <th className="px-3 py-1.5 text-right font-semibold">Payments</th>
                      {OOW_AMOUNT_FIELDS.map((f) => <th key={f} className="px-3 py-1.5 text-right font-semibold">{OOW_AMOUNT_LABELS[f]}</th>)}
                      <th className="px-3 py-1.5 text-right font-semibold">Income</th>
                    </tr>
                  </thead>
                  <tbody>
                    {yearMonths.map(({ month: m, totals: t }) => (
                      <tr
                        key={m}
                        onClick={() => pickMonth(m)}
                        className={`cursor-pointer border-b border-white/5 ${m === month ? "bg-blue-600/25" : "hover:bg-white/5"} ${t.payments === 0 ? "text-slate-500" : "text-slate-200"}`}
                      >
                        <td className="px-3 py-1.5 font-medium">{monthLabel(m).split(" ")[0]}</td>
                        <td className="px-3 py-1.5 text-right tabular-nums">{t.tickets || ""}</td>
                        <td className="px-3 py-1.5 text-right tabular-nums">{t.payments || ""}</td>
                        {OOW_AMOUNT_FIELDS.map((f) => <td key={f} className="px-3 py-1.5 text-right tabular-nums">{cellMoney(t[f])}</td>)}
                        <td className={`px-3 py-1.5 text-right font-semibold tabular-nums ${t.payments ? "text-emerald-300" : ""}`}>{t.payments ? money(t.total) : "—"}</td>
                      </tr>
                    ))}
                    <tr className="border-t border-white/15 bg-white/5 font-semibold text-white">
                      <td className="px-3 py-1.5">Total {year}</td>
                      <td className="px-3 py-1.5 text-right tabular-nums">{yearTotals.tickets}</td>
                      <td className="px-3 py-1.5 text-right tabular-nums">{yearTotals.payments}</td>
                      {OOW_AMOUNT_FIELDS.map((f) => <td key={f} className="px-3 py-1.5 text-right tabular-nums">{money(yearTotals[f])}</td>)}
                      <td className="px-3 py-1.5 text-right tabular-nums text-emerald-300">{money(yearTotals.total)}</td>
                    </tr>
                  </tbody>
                </table>
              </div>
              {noDate > 0 && (
                <p className="border-t border-white/10 px-3 py-1.5 text-[11px] text-amber-200">
                  {noDate} payment{noDate === 1 ? " has" : "s have"} no Date collected, so {noDate === 1 ? "it isn't" : "they aren't"} in any month by Date collected.
                </p>
              )}
            </section>

            {/* The month */}
            <section className="rounded-xl border border-white/10 bg-white/5">
              <div className="flex flex-wrap items-center justify-between gap-2 border-b border-white/10 px-3 py-2">
                <div className="flex items-center gap-2">
                  <button type="button" onClick={() => pickMonth(shiftMonth(month, -1))} aria-label="Previous month" className="rounded-md border border-white/15 p-1 text-slate-300 hover:bg-white/5"><ChevronLeft className="h-3.5 w-3.5" /></button>
                  <h2 className="min-w-36 text-center text-sm font-semibold">{monthLabel(month)}</h2>
                  <button type="button" onClick={() => pickMonth(shiftMonth(month, 1))} aria-label="Next month" className="rounded-md border border-white/15 p-1 text-slate-300 hover:bg-white/5"><ChevronRight className="h-3.5 w-3.5" /></button>
                  <span className="ml-2 text-sm">
                    <span className="font-semibold text-emerald-300">{money(shownTotals.total)}</span>
                    <span className="text-slate-400"> income · {shownTotals.tickets} ticket{shownTotals.tickets === 1 ? "" : "s"} · {shownTotals.payments} payment{shownTotals.payments === 1 ? "" : "s"}</span>
                  </span>
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  <select value={branch} onChange={(e) => setBranch(e.target.value)} aria-label="Branch" className="rounded-md border border-white/15 bg-slate-950 px-2 py-1 text-xs text-white focus:outline-none focus:border-blue-500">
                    <option value="">All branches</option>
                    {branchOptions.map((b) => <option key={b} value={b}>{b}</option>)}
                  </select>
                  <select value={method} onChange={(e) => setMethod(e.target.value)} aria-label="Payment method" className="rounded-md border border-white/15 bg-slate-950 px-2 py-1 text-xs text-white focus:outline-none focus:border-blue-500">
                    <option value="">All payment methods</option>
                    {methodOptions.map((m) => <option key={m} value={m}>{paymentMethodLabel(m)}</option>)}
                  </select>
                  <input type="search" value={search} onChange={(e) => setSearch(e.target.value)} placeholder="ticket, branch, remarks…" className="w-48 rounded-md border border-white/15 bg-slate-950 px-2 py-1 text-xs text-white focus:outline-none focus:border-blue-500" />
                  <button type="button" onClick={() => void exportMonth()} disabled={shown.length === 0} title="Download this month as Excel (with By State / By Branch / By Payment / Year tabs)" className="rounded-md border border-white/15 bg-slate-800/70 p-1.5 text-slate-200 hover:bg-slate-700 disabled:opacity-40">
                    <Download className="h-3.5 w-3.5" />
                  </button>
                </div>
              </div>

              <div className="overflow-x-auto">
                <table className="w-full text-xs">
                  <thead>
                    <tr className="border-b border-white/10 bg-white/5">
                      {COLUMNS.map((c) => (
                        <th key={c.key} className={`px-2 py-2 font-semibold text-slate-400 whitespace-nowrap ${c.right ? "text-right" : "text-left"}`}>
                          {c.sortable ? (
                            <button type="button" onClick={() => toggleSort(c.key as SortKey)} className="hover:text-white">
                              {c.label}{sort.key === c.key ? (sort.dir === 1 ? " ▲" : " ▼") : ""}
                            </button>
                          ) : c.label}
                        </th>
                      ))}
                      <th className="px-2 py-2" />
                    </tr>
                  </thead>
                  <tbody>
                    {shown.length === 0 ? (
                      <tr>
                        <td colSpan={COLUMNS.length + 1} className="px-4 py-10 text-center text-slate-400">
                          {monthRows.length === 0
                            ? `No OOW payments ${basis === "claimed" ? "claimed" : "collected"} in ${monthLabel(month)}. Add one, or import that month's sheet.`
                            : "No payments match these filters."}
                        </td>
                      </tr>
                    ) : (
                      shown.map((r, i) => {
                        const info = tickets.get(r.ticketNo.toUpperCase());
                        const off = oowTotalOff(r);
                        return (
                          <tr key={r.id} className={`border-b border-white/5 hover:bg-white/5 ${i % 2 ? "bg-white/[0.02]" : ""}`}>
                            <td className="px-2 py-1.5 whitespace-nowrap text-slate-300">{day(r.claimedDate)}</td>
                            <td className="px-2 py-1.5 whitespace-nowrap text-slate-300">{day(r.collectedDate) || "—"}</td>
                            <td className="px-2 py-1.5 whitespace-nowrap">
                              {info ? (
                                <Link to="/ticket/$ticketNo" params={{ ticketNo: info.ticketNo }} className="font-mono text-blue-400 hover:underline" title={[info.status, info.technician].filter(Boolean).join(" · ")}>
                                  {r.ticketNo}
                                </Link>
                              ) : (
                                <span className="font-mono text-slate-200" title={tickets.size ? "Not in AHS" : undefined}>{r.ticketNo}</span>
                              )}
                            </td>
                            <td className="px-2 py-1.5 whitespace-nowrap text-slate-300">{r.location}</td>
                            <td className="px-2 py-1.5 whitespace-nowrap text-slate-300">{r.state}</td>
                            {OOW_AMOUNT_FIELDS.map((f) => <td key={f} className="px-2 py-1.5 whitespace-nowrap text-right tabular-nums text-slate-300">{cellMoney(r[f])}</td>)}
                            <td className={`px-2 py-1.5 whitespace-nowrap text-right font-semibold tabular-nums ${r.total < 0 ? "text-rose-300" : "text-white"}`}>
                              {off && <AlertTriangle className="mr-1 inline h-3 w-3 text-amber-300" aria-label={`DX + Labor + Parts + Mileage + Tax = ${money(oowPartsSum(r))}`} />}
                              <span title={off ? `DX + Labor + Parts + Mileage + Tax = ${money(oowPartsSum(r))} — the sheet's total was kept` : undefined}>{money(r.total)}</span>
                            </td>
                            <td className="px-2 py-1.5 whitespace-nowrap text-slate-300">{paymentMethodLabel(r.paymentMethod)}</td>
                            <td className="max-w-[16rem] truncate px-2 py-1.5 text-slate-400" title={r.remarks}>{r.remarks}</td>
                            <td className="px-2 py-1.5 whitespace-nowrap text-right">
                              <button type="button" onClick={() => setEditing(r)} title={`Edit${r.updatedByName ? ` — last changed by ${r.updatedByName}` : ""}${r.importSource ? ` · imported from ${r.importSource}` : ""}`} className="rounded p-1 text-slate-400 hover:bg-white/10 hover:text-white"><Pencil className="h-3.5 w-3.5" /></button>
                              <button type="button" onClick={() => void remove(r)} title="Delete" className="rounded p-1 text-slate-400 hover:bg-rose-500/20 hover:text-rose-200"><Trash2 className="h-3.5 w-3.5" /></button>
                            </td>
                          </tr>
                        );
                      })
                    )}
                  </tbody>
                  {shown.length > 0 && (
                    <tfoot>
                      <tr className="border-t border-white/15 bg-white/5 font-semibold">
                        <td className="px-2 py-2" colSpan={5}>Total — {shownTotals.tickets} ticket{shownTotals.tickets === 1 ? "" : "s"}, {shownTotals.payments} payment{shownTotals.payments === 1 ? "" : "s"}</td>
                        {OOW_AMOUNT_FIELDS.map((f) => <td key={f} className="px-2 py-2 text-right tabular-nums">{money(shownTotals[f])}</td>)}
                        <td className="px-2 py-2 text-right tabular-nums text-emerald-300">{money(shownTotals.total)}</td>
                        <td colSpan={3} />
                      </tr>
                    </tfoot>
                  )}
                </table>
              </div>

              {shown.length > 0 && (
                <div className="grid gap-3 border-t border-white/10 p-3 md:grid-cols-3">
                  <GroupTable title="By state" groups={byState} grand={shownTotals} />
                  <GroupTable title="By branch" groups={byBranch} grand={shownTotals} />
                  <GroupTable title="By payment method" groups={byMethod} grand={shownTotals} />
                </div>
              )}
            </section>
          </>
        )}
      </main>

      {editing && (
        <OowPaymentModal
          payment={editing === "new" ? null : editing}
          defaultMonth={month}
          branches={branchList}
          saved={rows}
          onClose={() => setEditing(null)}
          onSaved={async (claimedDate) => {
            setEditing(null);
            if (basis === "claimed" && claimedDate.slice(0, 7) !== month) pickMonth(claimedDate.slice(0, 7));
            await load();
          }}
        />
      )}
      {importing && (
        <OowImportModal
          saved={rows}
          branches={branchList}
          onClose={() => setImporting(false)}
          onSaved={async (showMonth) => {
            setImporting(false);
            if (showMonth) {
              setBasis("claimed");
              pickMonth(showMonth);
            }
            await load();
          }}
        />
      )}
    </div>
  );
}

function GroupTable({ title, groups, grand }: { title: string; groups: { key: string; totals: OowTotals }[]; grand: OowTotals }) {
  return (
    <div className="rounded-lg border border-white/10">
      <table className="w-full text-xs">
        <thead>
          <tr className="border-b border-white/10 bg-white/5 text-slate-400">
            <th className="px-2 py-1.5 text-left font-semibold">{title}</th>
            <th className="px-2 py-1.5 text-right font-semibold">Tickets</th>
            <th className="px-2 py-1.5 text-right font-semibold">Income</th>
            <th className="px-2 py-1.5 text-right font-semibold">Share</th>
          </tr>
        </thead>
        <tbody>
          {groups.map((g) => (
            <tr key={g.key} className="border-b border-white/5 text-slate-200">
              <td className="px-2 py-1">{g.key}</td>
              <td className="px-2 py-1 text-right tabular-nums">{g.totals.tickets}</td>
              <td className="px-2 py-1 text-right tabular-nums">{money(g.totals.total)}</td>
              <td className="px-2 py-1 text-right tabular-nums text-slate-400">{grand.total ? `${Math.round((g.totals.total / grand.total) * 100)}%` : ""}</td>
            </tr>
          ))}
          <tr className="font-semibold text-white">
            <td className="px-2 py-1">Grand Total</td>
            <td className="px-2 py-1 text-right tabular-nums">{grand.tickets}</td>
            <td className="px-2 py-1 text-right tabular-nums text-emerald-300">{money(grand.total)}</td>
            <td />
          </tr>
        </tbody>
      </table>
    </div>
  );
}

// ── Add / Edit ──────────────────────────────────────────────────────────

type AmountText = Record<OowAmountField, string>;
const amountText = (p: OowPayment | null): AmountText =>
  Object.fromEntries(OOW_AMOUNT_FIELDS.map((f) => [f, p && p[f] ? String(p[f]) : ""])) as AmountText;
const parseAmount = (s: string) => {
  const n = Number(s.replace(/[$,\s]/g, ""));
  return s.trim() === "" ? 0 : isFinite(n) ? n : NaN;
};

function OowPaymentModal({
  payment,
  defaultMonth,
  branches,
  saved,
  onClose,
  onSaved,
}: {
  payment: OowPayment | null;
  defaultMonth: string;
  branches: OowBranch[];
  saved: OowPayment[];
  onClose: () => void;
  onSaved: (claimedDate: string) => Promise<void>;
}) {
  const today = todayISO();
  // A new payment for a past month defaults to that month's 1st, not today.
  const defaultDay = today.startsWith(defaultMonth) ? today : `${defaultMonth}-01`;
  const [ticketNo, setTicketNo] = useState(payment?.ticketNo ?? "");
  const [claimedDate, setClaimedDate] = useState(payment?.claimedDate ?? defaultDay);
  const [collectedDate, setCollectedDate] = useState(payment ? payment.collectedDate : defaultDay);
  const [location, setLocation] = useState(payment?.location ?? "");
  const [state, setState] = useState(payment?.state ?? "");
  const [amounts, setAmounts] = useState<AmountText>(amountText(payment));
  const [methodPick, setMethodPick] = useState(() => (!payment ? "cc" : OOW_PAYMENT_METHODS.some((m) => m.value === payment.paymentMethod) ? payment.paymentMethod : payment.paymentMethod ? "other" : ""));
  const [methodOther, setMethodOther] = useState(() => (payment && !OOW_PAYMENT_METHODS.some((m) => m.value === payment.paymentMethod) ? payment.paymentMethod : ""));
  const [remarks, setRemarks] = useState(payment?.remarks ?? "");
  const [lookup, setLookup] = useState<{ ticketNo: string; info: OowTicketInfo | null } | null>(null);
  const [saving, setSaving] = useState(false);

  const numbers = Object.fromEntries(OOW_AMOUNT_FIELDS.map((f) => [f, parseAmount(amounts[f])])) as Record<OowAmountField, number>;
  const badAmount = OOW_AMOUNT_FIELDS.find((f) => Number.isNaN(numbers[f]));
  const total = badAmount ? NaN : oowPartsSum(numbers);
  const input: OowPaymentInput = {
    ticketNo: ticketNo.trim().toUpperCase(),
    claimedDate,
    collectedDate,
    location: location.trim(),
    state: state.trim().toUpperCase(),
    ...numbers,
    total,
    paymentMethod: methodPick === "other" ? methodOther.trim() : methodPick,
    remarks: remarks.trim(),
  };
  const duplicate = !badAmount && input.ticketNo && claimedDate && saved.some((s) => s.id !== payment?.id && oowPaymentKey(s) === oowPaymentKey(input));
  const problem = !input.ticketNo
    ? "Enter the ticket #"
    : !claimedDate
      ? "Enter the claimed date"
      : badAmount
        ? `${OOW_AMOUNT_LABELS[badAmount]} isn't an amount`
        : total === 0
          ? "Enter at least one amount"
          : state && !/^[A-Za-z]{2}$/.test(state.trim())
            ? "State is two letters (TN)"
            : null;

  const lookUpTicket = async () => {
    const t = ticketNo.trim().toUpperCase();
    if (!t || lookup?.ticketNo === t) return;
    try {
      const info = (await getOowTicketInfo([t])).get(t) ?? null;
      setLookup({ ticketNo: t, info });
      if (info?.location && !location.trim()) {
        const loc = normalizeOowLocation(info.location, branches);
        setLocation(loc);
        if (!state.trim()) setState(stateForLocation(loc, branches));
      }
    } catch {
      setLookup(null);
    }
  };

  const save = async () => {
    if (problem) return;
    setSaving(true);
    try {
      if (payment) await updateOowPayment(payment.id, input);
      else await addOowPayment(input);
      toast.success(payment ? "Payment saved" : "Payment added");
      await onSaved(input.claimedDate);
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Save failed");
      setSaving(false);
    }
  };

  const field = "w-full rounded-md border border-white/15 bg-slate-950 px-2 py-1.5 text-sm text-white focus:outline-none focus:border-blue-500";
  const label = "mb-1 block text-[11px] font-semibold uppercase tracking-wide text-slate-400";

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4" onMouseDown={(e) => { if (e.target === e.currentTarget && !saving) onClose(); }}>
      <div className="flex max-h-[90vh] w-full max-w-2xl flex-col rounded-xl border border-white/10 bg-slate-900 shadow-2xl">
        <div className="flex items-start justify-between gap-3 border-b border-white/10 p-4">
          <div>
            <h3 className="text-base font-semibold text-white">{payment ? "Edit OOW payment" : "Add OOW payment"}</h3>
            <p className="text-xs text-slate-400">One payment the customer made — the diagnosis at the first visit and the repair are usually two payments.</p>
          </div>
          <button type="button" onClick={onClose} disabled={saving} aria-label="Close" className="rounded p-1 text-slate-400 hover:bg-white/10 hover:text-white"><X className="h-4 w-4" /></button>
        </div>
        <div className="min-h-0 flex-1 overflow-y-auto p-4">
          <div className="grid gap-3 sm:grid-cols-3">
            <div className="sm:col-span-1">
              <label className={label} htmlFor="oow-ticket">Ticket #</label>
              <input id="oow-ticket" value={ticketNo} onChange={(e) => setTicketNo(e.target.value)} onBlur={() => void lookUpTicket()} placeholder="O-9014984699" className={`${field} font-mono`} autoFocus={!payment} />
              {lookup && lookup.ticketNo === ticketNo.trim().toUpperCase() && (
                <p className={`mt-1 text-[11px] ${lookup.info ? "text-slate-400" : "text-amber-300"}`}>
                  {lookup.info ? [lookup.info.location, lookup.info.status, lookup.info.technician, lookup.info.warranty].filter(Boolean).join(" · ") : "Not in AHS — it can still be saved."}
                </p>
              )}
            </div>
            <div>
              <label className={label} htmlFor="oow-claimed">Claimed</label>
              <input id="oow-claimed" type="date" value={claimedDate} onChange={(e) => setClaimedDate(e.target.value)} className={field} />
            </div>
            <div>
              <label className={label} htmlFor="oow-collected">Date collected</label>
              <input id="oow-collected" type="date" value={collectedDate} onChange={(e) => setCollectedDate(e.target.value)} className={field} />
            </div>
            <div className="sm:col-span-2">
              <label className={label} htmlFor="oow-location">Location</label>
              <input
                id="oow-location"
                list="oow-branches"
                value={location}
                onChange={(e) => setLocation(e.target.value)}
                onBlur={() => { if (!state.trim()) setState(stateForLocation(location, branches)); }}
                placeholder="Memphis"
                className={field}
              />
              <datalist id="oow-branches">{branches.map((b) => <option key={b.location} value={b.location} />)}</datalist>
            </div>
            <div>
              <label className={label} htmlFor="oow-state">State</label>
              <input id="oow-state" value={state} onChange={(e) => setState(e.target.value.toUpperCase())} maxLength={2} placeholder="TN" className={field} />
            </div>
          </div>

          <div className="mt-4 grid gap-3 sm:grid-cols-6">
            {OOW_AMOUNT_FIELDS.map((f) => (
              <div key={f}>
                <label className={label} htmlFor={`oow-${f}`}>{OOW_AMOUNT_LABELS[f]}</label>
                <input id={`oow-${f}`} inputMode="decimal" value={amounts[f]} onChange={(e) => setAmounts((a) => ({ ...a, [f]: e.target.value }))} placeholder="0.00" className={`${field} text-right tabular-nums`} />
              </div>
            ))}
            <div>
              <span className={label}>Total</span>
              <div className="rounded-md border border-emerald-400/30 bg-emerald-500/10 px-2 py-1.5 text-right text-sm font-semibold tabular-nums text-emerald-200">{Number.isNaN(total) ? "—" : money(total)}</div>
            </div>
          </div>
          {payment && oowTotalOff(payment) && (
            <p className="mt-2 text-[11px] text-amber-200">
              The imported total was {money(payment.total)}; saving uses DX + Labor + Parts + Mileage + Tax ({Number.isNaN(total) ? "—" : money(total)}).
            </p>
          )}

          <div className="mt-4 grid gap-3 sm:grid-cols-3">
            <div>
              <label className={label} htmlFor="oow-method">Payment method</label>
              <select id="oow-method" value={methodPick} onChange={(e) => setMethodPick(e.target.value)} className={field}>
                <option value="">—</option>
                {OOW_PAYMENT_METHODS.map((m) => <option key={m.value} value={m.value}>{m.label}</option>)}
                <option value="other">Other…</option>
              </select>
              {methodPick === "other" && <input value={methodOther} onChange={(e) => setMethodOther(e.target.value)} placeholder="Zelle" aria-label="Other payment method" className={`${field} mt-2`} />}
            </div>
            <div className="sm:col-span-2">
              <label className={label} htmlFor="oow-remarks">Remarks</label>
              <input id="oow-remarks" value={remarks} onChange={(e) => setRemarks(e.target.value)} placeholder="refunded 10/1" className={field} />
            </div>
          </div>
          {duplicate && (
            <p className="mt-3 text-xs text-amber-200">
              <AlertTriangle className="mr-1 inline h-3.5 w-3.5" />
              The same payment (ticket, dates and total) is already saved.
            </p>
          )}
        </div>
        <div className="flex items-center justify-between gap-2 border-t border-white/10 p-4">
          <span className="text-xs text-rose-300">{problem ?? ""}</span>
          <div className="flex gap-2">
            <button type="button" onClick={onClose} disabled={saving} className="rounded-lg bg-slate-800 px-4 py-2 text-sm font-semibold text-white hover:bg-slate-700">Cancel</button>
            <button type="button" onClick={() => void save()} disabled={saving || !!problem} className="inline-flex items-center gap-2 rounded-lg bg-emerald-600 px-4 py-2 text-sm font-semibold text-white hover:bg-emerald-500 disabled:opacity-50">
              {saving && <Loader2 className="h-4 w-4 animate-spin" />}
              {payment ? "Save" : "Add payment"}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}

// ── Import ──────────────────────────────────────────────────────────────

function OowImportModal({
  saved,
  branches,
  onClose,
  onSaved,
}: {
  saved: OowPayment[];
  branches: OowBranch[];
  onClose: () => void;
  onSaved: (showMonth: string | null) => Promise<void>;
}) {
  const [files, setFiles] = useState<string[]>([]);
  const [reading, setReading] = useState(false);
  const [readError, setReadError] = useState<string | null>(null);
  const [parsed, setParsed] = useState<{ row: OowImportRow; alreadySaved: boolean }[] | null>(null);
  const [skippedSheets, setSkippedSheets] = useState<string[]>([]);
  const [saving, setSaving] = useState<number | null>(null);

  const read = async (list: File[]) => {
    setFiles(list.map((f) => f.name));
    setParsed(null);
    setReadError(null);
    setReading(true);
    try {
      const XLSX = await import("xlsx");
      const all: OowImportRow[] = [];
      const skipped: string[] = [];
      const fallbackYear = Number(todayISO().slice(0, 4));
      for (const f of list) {
        // raw: a CSV's "11/2" and "$345.71" stay as written (not guessed into this year's dates).
        // Excel dates stay day numbers, so the day never shifts with the browser's time zone.
        const wb = XLSX.read(await f.arrayBuffer(), { type: "array", raw: true });
        for (const sheetName of wb.SheetNames) {
          const p = oowSheetPeriod(sheetName);
          // A CSV's one sheet is "Sheet1": the file name ("OOW - NOV 2026.csv") has the month.
          const name = p.year != null || p.month != null ? sheetName : wb.SheetNames.length === 1 ? f.name : `${f.name} › ${sheetName}`;
          const rows = parseOowSheet(name, XLSX.utils.sheet_to_json<unknown[]>(wb.Sheets[sheetName], { header: 1, defval: null, raw: true }), branches, fallbackYear);
          if (rows) all.push(...rows);
          else skipped.push(wb.SheetNames.length === 1 ? f.name : `${f.name} › ${sheetName}`);
        }
      }
      if (all.length === 0) throw new Error("No payments found — the sheet needs a header row with CLAIMED, TICKET# and the amounts (DX … TOTAL).");
      setSkippedSheets(skipped);
      setParsed(markOowAlreadySaved(all, saved));
    } catch (e) {
      setReadError(e instanceof Error ? e.message : String(e));
    } finally {
      setReading(false);
    }
  };

  const toAdd = (parsed ?? []).filter((p) => !p.alreadySaved && p.row.problems.length === 0);
  const already = (parsed ?? []).filter((p) => p.alreadySaved).length;
  const problems = (parsed ?? []).filter((p) => !p.alreadySaved && p.row.problems.length > 0).length;
  const warned = toAdd.filter((p) => p.row.warnings.length > 0).length;
  const byMonth = useMemo(() => {
    const m = new Map<string, { n: number; total: number }>();
    for (const p of toAdd) {
      const k = p.row.claimedDate.slice(0, 7);
      const v = m.get(k) ?? { n: 0, total: 0 };
      v.n++;
      v.total += p.row.total;
      m.set(k, v);
    }
    return [...m.entries()].sort(([a], [b]) => a.localeCompare(b));
  }, [toAdd]);

  const save = async () => {
    if (toAdd.length === 0) return;
    setSaving(0);
    try {
      const n = await importOowPayments(toAdd.map((p) => p.row), files.join(", ").slice(0, 300), setSaving);
      toast.success(`${n} payment${n === 1 ? "" : "s"} imported`);
      const busiest = [...byMonth].sort((a, b) => b[1].n - a[1].n)[0]?.[0] ?? null;
      await onSaved(busiest);
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Import failed");
      setSaving(null);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4" onMouseDown={(e) => { if (e.target === e.currentTarget && saving == null) onClose(); }}>
      <div className="flex max-h-[90vh] w-full max-w-6xl flex-col rounded-xl border border-white/10 bg-slate-900 shadow-2xl">
        <div className="flex items-start justify-between gap-3 border-b border-white/10 p-5">
          <div>
            <h3 className="text-lg font-semibold text-white">Import OOW sheets</h3>
            <p className="text-xs text-slate-400">
              Claims&apos; monthly sheets (.xlsx or .csv, several at once): a header row with <span className="text-slate-200">CLAIMED · DATE COLLECTED · TICKET# · LOCATION · STATE · DX · LABOR · PARTS · MILEAGE · TAX · TOTAL · PAYMENT METHOD · Remarks</span>.
              Dates written without a year (11/2) take the year in the sheet or file name (&quot;OOW - NOV 2026&quot;). A blank State is filled from the branch. A pivot table beside the list is ignored. Payments already saved are skipped, so a sheet can be imported again after it&apos;s added to.
            </p>
          </div>
          <button type="button" onClick={onClose} disabled={saving != null} aria-label="Close" className="rounded p-1 text-slate-400 hover:bg-white/10 hover:text-white"><X className="h-4 w-4" /></button>
        </div>

        <div className="min-h-0 flex-1 overflow-y-auto p-5">
          <label className="flex cursor-pointer items-center gap-3 rounded-lg border border-dashed border-white/20 bg-slate-800/40 px-4 py-3 text-sm text-slate-200 hover:bg-slate-800/70">
            <FileSpreadsheet className="h-5 w-5 text-emerald-300" />
            <span>{files.length ? files.join(", ") : "Choose the sheets…"}</span>
            {reading && <Loader2 className="h-4 w-4 animate-spin" />}
            <input type="file" accept=".xlsx,.xls,.csv" multiple className="sr-only" disabled={saving != null} onChange={(e) => { const fs = Array.from(e.target.files ?? []); if (fs.length) void read(fs); e.target.value = ""; }} />
          </label>
          {readError && <p className="mt-3 text-sm text-red-300">{readError}</p>}

          {parsed && (
            <>
              <div className="mt-4 flex flex-wrap gap-2 text-xs">
                <span className="rounded-md bg-blue-500/15 px-2 py-1 font-semibold text-blue-200">{toAdd.length} to add · {money(toAdd.reduce((s, p) => s + p.row.total, 0))}</span>
                {already > 0 && <span className="rounded-md bg-slate-700/60 px-2 py-1 text-slate-300">{already} already saved — skipped</span>}
                {problems > 0 && <span className="rounded-md bg-red-500/15 px-2 py-1 text-red-200">{problems} can&apos;t be read — skipped</span>}
                {warned > 0 && <span className="rounded-md bg-amber-500/15 px-2 py-1 text-amber-200">{warned} added with a note — check them</span>}
                {skippedSheets.length > 0 && <span className="rounded-md bg-slate-700/60 px-2 py-1 text-slate-300">Not an OOW sheet, skipped: {skippedSheets.join(", ")}</span>}
              </div>
              {byMonth.length > 0 && (
                <div className="mt-2 flex flex-wrap gap-2 text-xs text-slate-400">
                  {byMonth.map(([m, v]) => (
                    <span key={m} className="rounded border border-white/10 px-2 py-0.5">
                      Claimed {monthLabel(m)}: <span className="font-semibold text-slate-200">{v.n}</span> · {money(v.total)}
                    </span>
                  ))}
                </div>
              )}
              <div className="mt-3 overflow-x-auto">
                <table className="w-full text-xs">
                  <thead>
                    <tr className="border-b border-white/10 text-left uppercase text-slate-400">
                      <th className="px-2 py-1.5">Row</th>
                      <th className="px-2 py-1.5">Claimed</th>
                      <th className="px-2 py-1.5">Collected</th>
                      <th className="px-2 py-1.5">Ticket #</th>
                      <th className="px-2 py-1.5">Location</th>
                      <th className="px-2 py-1.5">State</th>
                      {OOW_AMOUNT_FIELDS.map((f) => <th key={f} className="px-2 py-1.5 text-right">{OOW_AMOUNT_LABELS[f]}</th>)}
                      <th className="px-2 py-1.5 text-right">Total</th>
                      <th className="px-2 py-1.5">Payment</th>
                      <th className="px-2 py-1.5">Remarks</th>
                      <th className="px-2 py-1.5" />
                    </tr>
                  </thead>
                  <tbody>
                    {parsed.map(({ row: r, alreadySaved }) => {
                      const skip = alreadySaved || r.problems.length > 0;
                      return (
                        <tr key={`${r.sheet}|${r.rowNumber}`} className={`border-b border-white/5 ${skip ? "opacity-45" : ""}`}>
                          <td className="px-2 py-1 tabular-nums text-slate-500" title={r.sheet}>{r.rowNumber}</td>
                          <td className="whitespace-nowrap px-2 py-1 text-slate-300">{day(r.claimedDate) || "—"}</td>
                          <td className="whitespace-nowrap px-2 py-1 text-slate-300">{day(r.collectedDate) || "—"}</td>
                          <td className="whitespace-nowrap px-2 py-1 font-mono text-slate-200">{r.ticketNo}</td>
                          <td className="whitespace-nowrap px-2 py-1 text-slate-300">{r.location}</td>
                          <td className="whitespace-nowrap px-2 py-1 text-slate-300">{r.state || "—"}</td>
                          {OOW_AMOUNT_FIELDS.map((f) => <td key={f} className="whitespace-nowrap px-2 py-1 text-right tabular-nums text-slate-300">{cellMoney(r[f])}</td>)}
                          <td className="whitespace-nowrap px-2 py-1 text-right font-semibold tabular-nums text-white">{money(r.total)}</td>
                          <td className="whitespace-nowrap px-2 py-1 text-slate-300">{paymentMethodLabel(r.paymentMethod)}</td>
                          <td className="max-w-[12rem] truncate px-2 py-1 text-slate-400" title={r.remarks}>{r.remarks}</td>
                          <td className="px-2 py-1 text-[10px]">
                            {alreadySaved ? (
                              <span className="text-slate-400">Already saved</span>
                            ) : r.problems.length > 0 ? (
                              <span className="text-red-300">{r.problems.join("; ")}</span>
                            ) : r.warnings.length > 0 ? (
                              <span className="text-amber-300">{r.warnings.join("; ")}</span>
                            ) : null}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </>
          )}
        </div>

        <div className="flex items-center justify-end gap-2 border-t border-white/10 p-4">
          <button type="button" onClick={onClose} disabled={saving != null} className="rounded-lg bg-slate-800 px-4 py-2 text-sm font-semibold text-white hover:bg-slate-700">Cancel</button>
          <button type="button" onClick={() => void save()} disabled={saving != null || toAdd.length === 0} className="inline-flex items-center gap-2 rounded-lg bg-emerald-600 px-4 py-2 text-sm font-semibold text-white hover:bg-emerald-500 disabled:opacity-50">
            {saving != null && <Loader2 className="h-4 w-4 animate-spin" />}
            {saving != null ? `Importing… ${saving}/${toAdd.length}` : `Import ${toAdd.length} payment${toAdd.length === 1 ? "" : "s"}`}
          </button>
        </div>
      </div>
    </div>
  );
}
