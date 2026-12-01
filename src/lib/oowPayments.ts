/**
 * Claims → OOW Monthly Report (migration 0486, oow_payments): what out-of-
 * warranty customers paid, one row per payment, like Claims' monthly
 * "OOW - NOV 2026" sheets:
 *
 *   CLAIMED · DATE COLLECTED · TICKET# · LOCATION · STATE · DX · LABOR ·
 *   PARTS · MILEAGE · TAX · TOTAL · PAYMENT METHOD · Remarks
 *
 * A ticket usually has two rows: the diagnosis (DX) paid at the first
 * visit, then labor + parts at the repair. A sheet is a month by its
 * CLAIMED date (a payment collected 10/27 and claimed 11/9 is in November),
 * so the report counts months by Claimed date unless told otherwise.
 *
 * Pure logic only (parsing, totals, grouping) — the page is
 * components/OowMonthlyReportPage.tsx, the database calls
 * lib/supabase/oowPayments.ts.
 */
import { branchMatchKey } from "@/lib/branchName";

export interface OowPaymentInput {
  ticketNo: string;
  /** YYYY-MM-DD — the sheet's CLAIMED date; decides the month. */
  claimedDate: string;
  /** YYYY-MM-DD, or "" when not known. */
  collectedDate: string;
  location: string;
  /** Two letters ("TN"), or "" when not known. */
  state: string;
  dx: number;
  labor: number;
  parts: number;
  mileage: number;
  tax: number;
  /** What was collected. DX + Labor + Parts + Mileage + Tax for anything added on the page; an imported row keeps its sheet's TOTAL. */
  total: number;
  /** "cc" | "check" | "cash", or what the sheet said when it's none of those. */
  paymentMethod: string;
  remarks: string;
}

export interface OowPayment extends OowPaymentInput {
  id: string;
  importSource: string | null;
  createdByName: string | null;
  updatedByName: string | null;
  updatedAt: string;
}

export const OOW_AMOUNT_FIELDS = ["dx", "labor", "parts", "mileage", "tax"] as const;
export type OowAmountField = (typeof OOW_AMOUNT_FIELDS)[number];
export const OOW_AMOUNT_LABELS: Record<OowAmountField, string> = { dx: "DX", labor: "Labor", parts: "Parts", mileage: "Mileage", tax: "Tax" };

/** Who may see and change OOW payments (same as the database's oow_payments_can_access()). */
export const OOW_PAYMENT_ROLES = ["CLAIMS", "CLAIMS_MANAGER", "CLAIMS_TEAM_LEADER", "FINANCE", "ACCOUNTING_MANAGER", "ADMIN", "SUPERADMIN", "IT", "SUPERSUPERADMIN"];

export const round2 = (n: number) => Math.round(n * 100) / 100;

/** DX + Labor + Parts + Mileage + Tax. */
export function oowPartsSum(p: Pick<OowPaymentInput, OowAmountField>): number {
  return round2(OOW_AMOUNT_FIELDS.reduce((s, k) => s + (Number(p[k]) || 0), 0));
}

/** True when the saved total isn't DX + Labor + Parts + Mileage + Tax (an imported sheet's TOTAL that doesn't add up). */
export function oowTotalOff(p: Pick<OowPaymentInput, OowAmountField | "total">): boolean {
  return Math.abs(oowPartsSum(p) - p.total) > 0.005;
}

export const OOW_PAYMENT_METHODS = [
  { value: "cc", label: "Credit card" },
  { value: "check", label: "Check" },
  { value: "cash", label: "Cash" },
] as const;

/** "CC" / "Credit Card" / "visa" → "cc", "chk" → "check", "Cash" → "cash"; anything else is kept as typed. */
export function normalizePaymentMethod(raw: unknown): string {
  const typed = String(raw ?? "").trim();
  const s = typed.toLowerCase();
  if (!s) return "";
  if (/^c\.?c\.?$/.test(s) || /credit|debit|card|visa|master|amex|discover/.test(s)) return "cc";
  if (/^(check|cheque|chk|ck)\b/.test(s)) return "check";
  if (/^cash\b/.test(s)) return "cash";
  return typed;
}

export function paymentMethodLabel(m: string): string {
  return OOW_PAYMENT_METHODS.find((o) => o.value === m)?.label ?? (m || "—");
}

export interface OowBranch {
  location: string;
  state: string;
}

/** The branch's own spelling when it's a known branch ("Jackson, MS" → "Jackson,MS"), else as typed. */
export function normalizeOowLocation(raw: string, branches: OowBranch[]): string {
  const s = raw.trim();
  const key = branchMatchKey(s);
  if (!key) return "";
  return branches.find((b) => branchMatchKey(b.location) === key)?.location ?? s;
}

/** "Jackson, MS" → "MS"; otherwise the branch's state from Location Management; "" when unknown. */
export function stateForLocation(location: string, branches: OowBranch[]): string {
  const tail = /,\s*([A-Za-z]{2})\s*$/.exec(location.trim());
  if (tail) return tail[1].toUpperCase();
  const key = branchMatchKey(location);
  if (!key) return "";
  const st = branches.find((b) => branchMatchKey(b.location) === key)?.state ?? "";
  return /^[A-Za-z]{2}$/.test(st.trim()) ? st.trim().toUpperCase() : "";
}

// ── Import (the monthly sheets, .xlsx or .csv) ──────────────────────────

/** "-1,250.50" / "$72.83" / "(10.00)" / 72.83 → number; blank → 0; not a number → null. */
export function toOowAmount(v: unknown): number | null {
  if (v == null) return 0;
  if (typeof v === "number") return isFinite(v) ? round2(v) : null;
  const s = String(v).replace(/[$,\s]/g, "");
  if (!s || s === "-") return 0;
  const neg = /^\(.*\)$/.test(s);
  const n = Number(s.replace(/[()]/g, ""));
  return isFinite(n) ? round2(neg ? -n : n) : null;
}

const pad2 = (n: number) => String(n).padStart(2, "0");
const iso = (y: number, m: number, d: number) => `${y}-${pad2(m)}-${pad2(d)}`;
const realDay = (y: number, m: number, d: number) => {
  const dt = new Date(y, m - 1, d);
  return dt.getFullYear() === y && dt.getMonth() === m - 1 && dt.getDate() === d;
};

/**
 * A sheet date → "YYYY-MM-DD". Excel day numbers, Dates, "2026-11-02",
 * "11/2/2026", "11/2/26" carry their year; a bare "11/2" (how the CSV
 * export writes them) comes back with `year: null` for the caller to place.
 */
export function readOowDate(v: unknown): { month: number; day: number; year: number | null } | null {
  if (v instanceof Date && !isNaN(v.getTime())) return { year: v.getFullYear(), month: v.getMonth() + 1, day: v.getDate() };
  if (typeof v === "number" && isFinite(v) && v > 20000 && v < 80000) {
    const d = new Date(Math.round((v - 25569) * 86400000));
    return { year: d.getUTCFullYear(), month: d.getUTCMonth() + 1, day: d.getUTCDate() };
  }
  const s = String(v ?? "").trim();
  const isoM = /^(\d{4})-(\d{1,2})-(\d{1,2})/.exec(s);
  if (isoM) {
    const [y, m, d] = [Number(isoM[1]), Number(isoM[2]), Number(isoM[3])];
    return realDay(y, m, d) ? { year: y, month: m, day: d } : null;
  }
  const us = /^(\d{1,2})\/(\d{1,2})(?:\/(\d{2}|\d{4}))?$/.exec(s);
  if (!us) return null;
  const [m, d] = [Number(us[1]), Number(us[2])];
  const y = us[3] ? (us[3].length === 2 ? 2000 + Number(us[3]) : Number(us[3])) : null;
  if (!realDay(y ?? 2024, m, d)) return null; // 2024: a leap year, so 2/29 passes here
  return { year: y, month: m, day: d };
}

const MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];

/** "OOW - NOV 2026" / "OOW - SEPT 2026.csv" → { year: 2026, month: 11 / 9 }; parts not there are null. */
export function oowSheetPeriod(name: string): { year: number | null; month: number | null } {
  const y = /\b(20\d{2})\b/.exec(name);
  const m = /\b(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\.?\b/i.exec(name);
  return { year: y ? Number(y[1]) : null, month: m ? MONTHS.indexOf(m[1].toLowerCase()) + 1 : null };
}

const DAY_MS = 86400000;
const dayNo = (isoDay: string) => Date.parse(`${isoDay}T00:00:00Z`) / DAY_MS;

/**
 * Places a year-less CLAIMED date: the sheet's year — or the one before, for
 * a December date on a January sheet (a date more than a month after the
 * sheet's month is last year's).
 */
function placeClaimed(d: { month: number; day: number; year: number | null }, sheetYear: number, sheetMonth: number | null): string {
  if (d.year != null) return iso(d.year, d.month, d.day);
  const year = sheetMonth != null && d.month > sheetMonth + 1 ? sheetYear - 1 : sheetYear;
  return iso(year, d.month, d.day);
}

/** Places a year-less collected date: the claimed date's year, or the one before when that would put it 2+ months after the claim. */
function placeCollected(d: { month: number; day: number; year: number | null }, claimed: string): string {
  if (d.year != null) return iso(d.year, d.month, d.day);
  const y = Number(claimed.slice(0, 4));
  const same = iso(y, d.month, d.day);
  return dayNo(same) - dayNo(claimed) > 60 ? iso(y - 1, d.month, d.day) : same;
}

type HeaderField = keyof Omit<OowPaymentInput, never>;
const HEADERS: [HeaderField, RegExp][] = [
  ["claimedDate", /^(date )?claimed( date| on)?$/],
  ["collectedDate", /^(date )?collected( date| on)?$/],
  ["ticketNo", /^ticket ?(#|no\.?|number)?$/],
  ["location", /^(location|branch)$/],
  ["state", /^(state|st)$/],
  ["dx", /^(dx|diag(nosis|nose|nostic)?)( fee)?$/],
  ["labor", /^labou?r( fee)?$/],
  ["parts", /^parts?( fee)?$/],
  ["mileage", /^mileage( fee)?$/],
  ["tax", /^tax(es)?$/],
  ["total", /^total$/],
  ["paymentMethod", /^(payment( method| type)?|method|paid by|pay method)$/],
  ["remarks", /^(remarks?|notes?|comments?)$/],
];

/** Each field's column: the FIRST matching header from the left (a pivot table to the right has its own "STATE"). */
function headerColumns(row: unknown[]): Partial<Record<HeaderField, number>> | null {
  const cols: Partial<Record<HeaderField, number>> = {};
  row.forEach((cell, i) => {
    const h = String(cell ?? "").trim().toLowerCase().replace(/\s+/g, " ");
    if (!h) return;
    for (const [field, re] of HEADERS) if (cols[field] == null && re.test(h)) { cols[field] = i; break; }
  });
  return cols.ticketNo != null && cols.claimedDate != null && (cols.total != null || cols.dx != null) ? cols : null;
}

export interface OowImportRow extends OowPaymentInput {
  sheet: string;
  /** 1-based, as Excel numbers it. */
  rowNumber: number;
  /** Why it can't be saved (skipped). */
  problems: string[];
  /** Saved, but worth a look. */
  warnings: string[];
}

/**
 * One sheet (rows as SheetJS gives them with header: 1) → its payments, or
 * null when it has no CLAIMED / TICKET# header row. `name` is the sheet or
 * file name — its month and year place dates written without a year
 * ("11/2"); `fallbackYear` is used when the name has no year.
 */
export function parseOowSheet(name: string, rows: unknown[][], branches: OowBranch[], fallbackYear: number): OowImportRow[] | null {
  let headerAt = -1;
  let cols: Partial<Record<HeaderField, number>> | null = null;
  for (let i = 0; i < Math.min(rows.length, 30) && !cols; i++) {
    cols = headerColumns(rows[i] ?? []);
    if (cols) headerAt = i;
  }
  if (!cols) return null;
  const period = oowSheetPeriod(name);
  const sheetYear = period.year ?? fallbackYear;
  const at = (row: unknown[], f: HeaderField) => (cols![f] == null ? null : row[cols![f]!]);
  const text = (v: unknown) => String(v ?? "").trim();

  const out: OowImportRow[] = [];
  for (let i = headerAt + 1; i < rows.length; i++) {
    const row = rows[i] ?? [];
    const ticketNo = text(at(row, "ticketNo")).toUpperCase();
    if (!ticketNo || /total/i.test(ticketNo)) continue; // blank rows, a totals row
    const problems: string[] = [];
    const warnings: string[] = [];

    const claimedRaw = at(row, "claimedDate");
    const claimedD = readOowDate(claimedRaw);
    const claimedDate = claimedD ? placeClaimed(claimedD, sheetYear, period.month) : "";
    if (!claimedDate) problems.push(text(claimedRaw) ? `Claimed date "${text(claimedRaw)}" isn't a date` : "No claimed date");
    else if (claimedD?.year == null && period.year == null) warnings.push(`Year ${claimedDate.slice(0, 4)} assumed`);

    const collectedRaw = at(row, "collectedDate");
    const collectedD = readOowDate(collectedRaw);
    const collectedDate = collectedD && claimedDate ? placeCollected(collectedD, claimedDate) : collectedD && collectedD.year != null ? iso(collectedD.year, collectedD.month, collectedD.day) : "";
    if (!collectedD && text(collectedRaw)) warnings.push(`Collected date "${text(collectedRaw)}" isn't a date — left blank`);

    const amounts = {} as Record<OowAmountField, number>;
    for (const f of OOW_AMOUNT_FIELDS) {
      const n = toOowAmount(at(row, f));
      if (n == null) problems.push(`${OOW_AMOUNT_LABELS[f]} "${text(at(row, f))}" isn't an amount`);
      amounts[f] = n ?? 0;
    }
    const sum = oowPartsSum(amounts);
    const sheetTotal = cols.total == null || !text(at(row, "total")) ? null : toOowAmount(at(row, "total"));
    if (cols.total != null && text(at(row, "total")) && sheetTotal == null) problems.push(`Total "${text(at(row, "total"))}" isn't an amount`);
    const total = sheetTotal ?? sum;
    if (sheetTotal != null && Math.abs(sheetTotal - sum) > 0.005) warnings.push(`Total ${sheetTotal.toFixed(2)} isn't DX + Labor + Parts + Mileage + Tax (${sum.toFixed(2)}) — the sheet's total is kept`);
    if (total === 0 && sum === 0) problems.push("No amounts");

    const location = normalizeOowLocation(text(at(row, "location")), branches);
    const typedState = text(at(row, "state")).toUpperCase();
    const state = /^[A-Z]{2}$/.test(typedState) ? typedState : stateForLocation(location, branches);

    out.push({
      sheet: name,
      rowNumber: i + 1,
      ticketNo,
      claimedDate,
      collectedDate,
      location,
      state,
      ...amounts,
      total,
      paymentMethod: normalizePaymentMethod(at(row, "paymentMethod")),
      remarks: text(at(row, "remarks")),
      problems,
      warnings,
    });
  }
  return out;
}

/** Same payment: ticket, claimed and collected dates, total. */
export function oowPaymentKey(p: Pick<OowPaymentInput, "ticketNo" | "claimedDate" | "collectedDate" | "total">): string {
  return `${p.ticketNo.trim().toUpperCase()}|${p.claimedDate}|${p.collectedDate}|${p.total.toFixed(2)}`;
}

/**
 * Marks the rows already saved, so importing the same sheet again adds
 * nothing. Counted, not just matched: a sheet that really has the same
 * payment twice adds the second one once the first is saved.
 */
export function markOowAlreadySaved<T extends OowImportRow>(rows: T[], saved: OowPaymentInput[]): { row: T; alreadySaved: boolean }[] {
  const left = new Map<string, number>();
  for (const s of saved) left.set(oowPaymentKey(s), (left.get(oowPaymentKey(s)) ?? 0) + 1);
  return rows.map((row) => {
    const k = oowPaymentKey(row);
    const n = left.get(k) ?? 0;
    if (n > 0) left.set(k, n - 1);
    return { row, alreadySaved: n > 0 };
  });
}

// ── Report ──────────────────────────────────────────────────────────────

export type OowMonthBasis = "claimed" | "collected";

/** "YYYY-MM" by the chosen date ("" when that date is blank). */
export function oowMonthOf(p: Pick<OowPaymentInput, "claimedDate" | "collectedDate">, basis: OowMonthBasis): string {
  return (basis === "claimed" ? p.claimedDate : p.collectedDate).slice(0, 7);
}

export interface OowTotals extends Record<OowAmountField, number> {
  payments: number;
  /** Different ticket #s. */
  tickets: number;
  total: number;
}

export function oowTotals(rows: Pick<OowPaymentInput, OowAmountField | "total" | "ticketNo">[]): OowTotals {
  const t: OowTotals = { payments: rows.length, tickets: new Set(rows.map((r) => r.ticketNo.trim().toUpperCase())).size, dx: 0, labor: 0, parts: 0, mileage: 0, tax: 0, total: 0 };
  for (const r of rows) {
    for (const f of OOW_AMOUNT_FIELDS) t[f] += Number(r[f]) || 0;
    t.total += Number(r.total) || 0;
  }
  for (const f of [...OOW_AMOUNT_FIELDS, "total"] as const) t[f] = round2(t[f]);
  return t;
}

/** Totals per group (state, branch, payment method …), A → Z with the blank group ("—") last. */
export function oowGroupTotals<T extends Pick<OowPaymentInput, OowAmountField | "total" | "ticketNo">>(rows: T[], keyOf: (r: T) => string): { key: string; totals: OowTotals }[] {
  const groups = new Map<string, T[]>();
  for (const r of rows) {
    const k = keyOf(r).trim() || "—";
    groups.set(k, [...(groups.get(k) ?? []), r]);
  }
  return [...groups.entries()]
    .sort(([a], [b]) => (a === "—" ? 1 : b === "—" ? -1 : a.localeCompare(b)))
    .map(([key, rs]) => ({ key, totals: oowTotals(rs) }));
}

/** January → December of `year`, each month's totals (zeros for a month with none). */
export function oowYearByMonth<T extends OowPaymentInput>(rows: T[], year: number, basis: OowMonthBasis): { month: string; totals: OowTotals }[] {
  return Array.from({ length: 12 }, (_, i) => {
    const month = `${year}-${pad2(i + 1)}`;
    return { month, totals: oowTotals(rows.filter((r) => oowMonthOf(r, basis) === month)) };
  });
}
