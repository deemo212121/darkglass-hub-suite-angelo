/**
 * Other Expenses → breakdown from a Car IQ / Element Pay invoice PDF.
 *
 * The invoice's "Vehicle Activity Report" (page 3 on) lists every fuel /
 * toll purchase: one table per vehicle, headed by the vehicle (name or VIN,
 * make / model, VIN, "Total: $…"), with the columns
 *   Date · Driver · Service · Location · Odometer · MPG · Product · Units · Unit Price · Amount
 * repeated at the top of each table (and of each page it continues on).
 *
 * pdf.js gives every cell as its own text piece with its position, so a
 * cell is placed under the heading it lines up with: text columns share the
 * heading's left edge, number columns (Units, Unit Price, Amount) its right
 * edge. The lines become the expense's breakdown, sorted by date; the
 * Purchase Summary total and each vehicle's total are checked against them.
 */
import pdfWorkerUrl from "pdfjs-dist/legacy/build/pdf.worker.min.mjs?url";
import type { CompanyExpenseBreakdown } from "@/lib/companyExpenses";

/** One text piece from pdf.js: its text, left edge, baseline and width (PDF points). */
export interface PdfTextItem {
  str: string;
  x: number;
  y: number;
  w: number;
}

export interface CarIqPurchase {
  /** MM/DD/YYYY, as printed. */
  date: string;
  driver: string;
  vehicle: string;
  service: string;
  location: string;
  odometer: string;
  mpg: string;
  product: string;
  units: string;
  unitPrice: string;
  amount: number;
}

export interface CarIqInvoice {
  invoiceNo: string;
  /** "11/02/2026 - 11/08/2026" */
  billingPeriod: string;
  /** The Purchase Summary total (null when it couldn't be read). */
  total: number | null;
  purchases: CarIqPurchase[];
  /** Things that didn't add up or couldn't be read — shown with the result. */
  warnings: string[];
}

const COLUMN_KEYS = ["date", "driver", "service", "location", "odometer", "mpg", "product", "units", "unitPrice", "amount"] as const;
type ColumnKey = (typeof COLUMN_KEYS)[number];
const HEADING_TO_KEY: Record<string, ColumnKey> = {
  date: "date",
  driver: "driver",
  service: "service",
  location: "location",
  odometer: "odometer",
  mpg: "mpg",
  product: "product",
  units: "units",
  "unit price": "unitPrice",
  amount: "amount",
};

const DATE_RE = /^\d{2}\/\d{2}\/\d{4}$/;
const money = (s: string): number | null => {
  const m = s.replace(/\s/g, "").match(/^(-)?\$?(-)?([\d,]+\.\d{2})$/);
  if (!m) return null;
  const n = Number(m[3].replace(/,/g, ""));
  return m[1] || m[2] ? -n : n;
};
const round2 = (n: number) => Math.round(n * 100) / 100;
const fmt = (n: number) => `$${n.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
/** MM/DD/YYYY → YYYY-MM-DD, for sorting. */
const isoOf = (d: string) => `${d.slice(6, 10)}-${d.slice(0, 2)}-${d.slice(3, 5)}`;

/** Pieces sharing a baseline (within a point or two), top of the page first, each left to right. */
function toLines(items: PdfTextItem[]): PdfTextItem[][] {
  const sorted = items.filter((i) => i.str.trim()).sort((a, b) => b.y - a.y || a.x - b.x);
  const lines: PdfTextItem[][] = [];
  for (const it of sorted) {
    const line = lines[lines.length - 1];
    if (line && Math.abs(line[0].y - it.y) <= 2) line.push(it);
    else lines.push([it]);
  }
  return lines.map((l) => l.sort((a, b) => a.x - b.x));
}

type Heading = { key: ColumnKey; left: number; right: number };

/** The column headings, when this line is the table's heading row. */
function headingRow(line: PdfTextItem[]): Heading[] | null {
  const out: Heading[] = [];
  for (const it of line) {
    const key = HEADING_TO_KEY[it.str.trim().toLowerCase()];
    if (key) out.push({ key, left: it.x, right: it.x + it.w });
  }
  const keys = new Set(out.map((h) => h.key));
  return keys.has("date") && keys.has("driver") && keys.has("amount") ? out : null;
}

/** The heading a cell lines up with — by left edge (text) or right edge (numbers), whichever is closer. */
function columnOf(it: PdfTextItem, headings: Heading[]): ColumnKey {
  let best = headings[0];
  let bestGap = Infinity;
  for (const h of headings) {
    const gap = Math.min(Math.abs(it.x - h.left), Math.abs(it.x + it.w - h.right));
    if (gap < bestGap) {
      best = h;
      bestGap = gap;
    }
  }
  return best.key;
}

/**
 * A vehicle's block is three lines: its name (often the VIN, or "2005 Dodge
 * Ram 2500"), its make / model beside "Total: $…", then the VIN.
 * → "2002 DODGE RAM 1500 · …236592", or the VIN alone for "Other Make/Model".
 */
function vehicleLabel(name: string, model: string, vin: string): string {
  if (!model || /^other make\/model$/i.test(model)) return vin || name;
  return vin ? `${model} · …${vin.slice(-6)}` : model;
}

/** Reads the invoice out of its pages' text pieces (pure — see extractPdfTextItems for the PDF side). */
export function parseCarIqInvoiceItems(pages: PdfTextItem[][]): CarIqInvoice | null {
  const purchases: CarIqPurchase[] = [];
  const warnings: string[] = [];
  let invoiceNo = "";
  let billingPeriod = "";
  let total: number | null = null;
  let isReport = false;

  let headings: Heading[] | null = null;
  let vehicle = "";
  let vehicleTotal: number | null = null;
  let vehicleSum = 0;
  /** Lines since the last purchase / heading row — the next vehicle's block, if a heading row follows. */
  let pending: PdfTextItem[][] = [];
  const vehicleChecks: { vehicle: string; printed: number; sum: number }[] = [];
  const closeVehicle = () => {
    if (vehicle && vehicleTotal != null) vehicleChecks.push({ vehicle, printed: vehicleTotal, sum: round2(vehicleSum) });
  };

  for (const items of pages) {
    for (const line of toLines(items)) {
      const text = line.map((i) => i.str.trim()).join(" ");
      if (!invoiceNo) invoiceNo = text.match(/Invoice No\.?\s*([\w-]+)/i)?.[1] ?? "";
      if (!billingPeriod) {
        const bp = text.match(/(\d{2}\/\d{2}\/\d{4})\s*-\s*(\d{2}\/\d{2}\/\d{4})/);
        if (bp && line.length === 1) billingPeriod = `${bp[1]} - ${bp[2]}`;
      }
      if (/vehicle activity report/i.test(text)) isReport = true;
      // Purchase Summary's own "Total  $5,020.47" (vehicles say "Total: $…" in one piece).
      if (total == null && line.length === 2 && line[0].str.trim() === "Total") total = money(line[1].str);

      const h = headingRow(line);
      if (h) {
        const isTotal = (i: PdfTextItem) => /^Total:\s*\$/i.test(i.str.trim());
        const t = pending.findIndex((l) => l.some(isTotal));
        if (t >= 0) {
          // A new vehicle's table; without a block it's the same vehicle carried onto the next page.
          closeVehicle();
          const lineText = (l: PdfTextItem[] | undefined) => (l ?? []).filter((i) => !isTotal(i)).map((i) => i.str.trim()).join(" ").trim();
          vehicle = vehicleLabel(lineText(pending[t - 1]), lineText(pending[t]), lineText(pending[t + 1]));
          vehicleTotal = money(pending[t].find(isTotal)!.str.replace(/^Total:\s*/i, ""));
          vehicleSum = 0;
        }
        headings = h;
        pending = [];
        continue;
      }

      if (headings && DATE_RE.test(line[0].str.trim())) {
        const cells: Partial<Record<ColumnKey, string>> = {};
        for (const it of line) {
          const k = columnOf(it, headings);
          cells[k] = cells[k] ? `${cells[k]} ${it.str.trim()}` : it.str.trim();
        }
        const amount = money(cells.amount ?? "");
        if (amount == null || !cells.date || !DATE_RE.test(cells.date)) {
          warnings.push(`Couldn't read the line "${text}" — left out.`);
        } else {
          purchases.push({
            date: cells.date,
            driver: cells.driver ?? "",
            vehicle,
            service: cells.service ?? "",
            location: cells.location ?? "",
            odometer: cells.odometer ?? "",
            mpg: cells.mpg ?? "",
            product: cells.product ?? "",
            units: cells.units ?? "",
            unitPrice: cells.unitPrice ?? "",
            amount,
          });
          vehicleSum += amount;
        }
        pending = [];
        continue;
      }
      pending.push(line);
    }
  }
  closeVehicle();

  if (!isReport || purchases.length === 0) return null;

  for (const c of vehicleChecks) {
    if (Math.abs(c.printed - c.sum) >= 0.005) warnings.push(`${c.vehicle}: the lines add up to ${fmt(c.sum)}, the invoice says ${fmt(c.printed)}.`);
  }
  const sum = round2(purchases.reduce((s, p) => s + p.amount, 0));
  if (total != null && Math.abs(total - sum) >= 0.005) warnings.push(`The lines add up to ${fmt(sum)}, the invoice total is ${fmt(total)}.`);

  purchases.sort((a, b) => isoOf(a.date).localeCompare(isoOf(b.date)) || a.driver.localeCompare(b.driver));
  return { invoiceNo, billingPeriod, total, purchases, warnings };
}

/**
 * Was this breakdown read off a Car IQ invoice? By its source, or — for ones
 * filled before the source was kept — by the columns it was given.
 */
export function isCarIqBreakdown(b: CompanyExpenseBreakdown): boolean {
  if (b.source?.kind === "car-iq-invoice") return true;
  const cols = b.columns.map((c) => c.trim().toLowerCase());
  return b.lines.length > 0 && cols[0] === "date" && cols[1] === "driver" && cols[2] === "vehicle" && cols.includes("unit price");
}

/**
 * The invoice as the expense's breakdown, by date. Odometer / MPG only when
 * the invoice has them. `file` is the attachment it came from (url null when
 * picked from the computer), kept so removing it can clear the lines.
 */
export function carIqBreakdown(inv: CarIqInvoice, file?: { url: string | null; name: string }): CompanyExpenseBreakdown {
  const withOdometer = inv.purchases.some((p) => p.odometer);
  const withMpg = inv.purchases.some((p) => p.mpg);
  const cols: Array<[string, (p: CarIqPurchase) => string]> = [
    ["Date", (p) => p.date],
    ["Driver", (p) => p.driver],
    ["Vehicle", (p) => p.vehicle],
    ["Service", (p) => p.service],
    ["Location", (p) => p.location],
    ...(withOdometer ? [["Odometer", (p: CarIqPurchase) => p.odometer] as [string, (p: CarIqPurchase) => string]] : []),
    ...(withMpg ? [["MPG", (p: CarIqPurchase) => p.mpg] as [string, (p: CarIqPurchase) => string]] : []),
    ["Product", (p) => p.product],
    ["Units", (p) => p.units],
    ["Unit Price", (p) => p.unitPrice],
  ];
  return {
    columns: cols.map(([name]) => name),
    amountLabel: "Amount",
    lines: inv.purchases.map((p) => ({ cells: cols.map(([, get]) => get(p)), amount: p.amount })),
    ...(file ? { source: { kind: "car-iq-invoice" as const, fileUrl: file.url, fileName: file.name, invoiceNo: inv.invoiceNo } } : {}),
  };
}

/** Every page's text pieces, via pdf.js (browser). */
export async function extractPdfTextItems(bytes: Uint8Array): Promise<PdfTextItem[][]> {
  const pdfjs = await import("pdfjs-dist/legacy/build/pdf.mjs");
  pdfjs.GlobalWorkerOptions.workerSrc = pdfWorkerUrl;
  // pdf.js takes ownership of the buffer it's given — hand it a copy.
  const task = pdfjs.getDocument({ data: bytes.slice() });
  const doc = await task.promise;
  const pages: PdfTextItem[][] = [];
  for (let i = 1; i <= doc.numPages; i++) {
    const page = await doc.getPage(i);
    const tc = await page.getTextContent();
    pages.push(
      tc.items
        .filter((it): it is typeof it & { str: string; transform: number[]; width: number } => "str" in it)
        .map((it) => ({ str: it.str, x: it.transform[4], y: it.transform[5], w: it.width }))
    );
  }
  await task.destroy();
  return pages;
}

/** Reads a Car IQ invoice PDF; null when the file isn't one (no Vehicle Activity Report lines). */
export async function readCarIqInvoice(bytes: Uint8Array): Promise<CarIqInvoice | null> {
  return parseCarIqInvoiceItems(await extractPdfTextItems(bytes));
}

export const isPdfFile = (f: { name: string; type?: string }) => f.type === "application/pdf" || /\.pdf$/i.test(f.name);
