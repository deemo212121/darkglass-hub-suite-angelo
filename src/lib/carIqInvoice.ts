/**
 * Reads a Car IQ / Element Pay weekly invoice (PDF) for Expenses → Other
 * Expenses → Import Car IQ invoice. Page 1 has the invoice no., statement
 * date, billing period and "Fuel Purchases as of …" (the amount the bank
 * pays); pages 3+ ("Vehicle Activity Report") list every transaction per
 * vehicle:
 *
 *   Date  Driver  Service  Location  Odometer  MPG  Product  Units  Unit Price  Amount
 *
 * Those lines become the expense's breakdown, so the bank line's total can
 * be traced to who fueled, where and when.
 */
import pdfWorkerUrl from "pdfjs-dist/legacy/build/pdf.worker.min.mjs?url";

export interface CarIqInvoiceLine {
  date: string; // YYYY-MM-DD
  driver: string;
  service: string;
  location: string;
  product: string;
  units: string;
  unitPrice: number;
  amount: number;
  vehicle: string;
}

export interface CarIqInvoice {
  invoiceNo: string;
  statementDate: string; // YYYY-MM-DD
  periodStart: string;
  periodEnd: string;
  /** "Fuel Purchases as of …" / Purchases & Adjustments — what the bank pays. */
  purchases: number | null;
  /** Account Activity lines besides fuel and payments: platform fees (+), rebates (−), other adjustments. */
  adjustments: { date: string; description: string; amount: number }[];
  /** What the invoice asks to be paid: fuel purchases + fees − rebates (= Total Amount Due). */
  totalDue: number | null;
  lines: CarIqInvoiceLine[];
  /** Transaction lines that couldn't be read (shown so nothing is silently lost). */
  unread: string[];
}

const toIso = (us: string) => {
  const m = us.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})$/);
  return m ? `${m[3]}-${m[1].padStart(2, "0")}-${m[2].padStart(2, "0")}` : "";
};
const money = (s: string) => Number(s.replace(/[$,\s]/g, ""));

/** Every text line of the PDF, top to bottom, pieces on the same line joined by a space. */
async function pdfTextLines(data: ArrayBuffer): Promise<string[]> {
  const pdfjs = await import("pdfjs-dist/legacy/build/pdf.mjs");
  pdfjs.GlobalWorkerOptions.workerSrc = pdfWorkerUrl;
  const doc = await pdfjs.getDocument({ data: new Uint8Array(data) }).promise;
  const out: string[] = [];
  for (let p = 1; p <= doc.numPages; p++) {
    const page = await doc.getPage(p);
    const content = await page.getTextContent();
    const rows: Array<{ y: number; items: Array<{ x: number; s: string }> }> = [];
    for (const it of content.items as any[]) {
      const s = typeof it.str === "string" ? it.str : "";
      if (!s.trim()) continue;
      const x = it.transform[4];
      const y = it.transform[5];
      let row = rows.find((r) => Math.abs(r.y - y) < 2.5);
      if (!row) rows.push((row = { y, items: [] }));
      row.items.push({ x, s: s.trim() });
    }
    rows.sort((a, b) => b.y - a.y);
    for (const r of rows) out.push(r.items.sort((a, b) => a.x - b.x).map((i) => i.s).join(" ").replace(/\s+/g, " ").trim());
  }
  return out;
}

const SERVICES = "Fuel|Toll|Tolls|Car Wash|Wash|EV Charging|Charging|Parking|Maintenance|Service|Other";
// 11/02/2026 David Morse Fuel Chevron – HAVANA, FL Regular 15.794 $3.799 $60.00
const LINE = new RegExp(
  `^(\\d{2}/\\d{2}/\\d{4})\\s+(.+?)\\s+(${SERVICES})\\b\\S*\\s+(.+?,\\s*[A-Z]{2})\\s+(.*?)\\s*([\\d,]+(?:\\.\\d+)?)(?:\\s+\\$([\\d,]+\\.\\d+))?\\s+(-?\\$[\\d,]+\\.\\d{2})$`
);
// Unit price is missing on "OTHER" purchases: "… Phillips 66 – CAPE GIRARDEAU, MO OTHER 0.0 $57.37".

export function looksLikeCarIqInvoice(lines: string[]): boolean {
  const text = lines.join("\n");
  return /element\s*pay|car\s*iq|cariqpay/i.test(text) && /Vehicle Activity Report/i.test(text);
}

export function parseCarIqInvoiceText(lines: string[]): CarIqInvoice {
  const text = lines.join("\n");
  const invoiceNo = text.match(/Invoice No\.?\s*([\d-]{6,})/i)?.[1] ?? "";
  const at = lines.findIndex((l) => /Statement Date/i.test(l));
  const near = at < 0 ? "" : lines.slice(at, at + 4).join(" ");
  const stmt = near.match(/Statement Date\D*?(\d{2}\/\d{2}\/\d{4})/i)?.[1] ?? near.match(/(\d{2}\/\d{2}\/\d{4})/)?.[1] ?? "";
  const period = text.match(/(\d{2}\/\d{2}\/\d{4})\s*-\s*(\d{2}\/\d{2}\/\d{4})/);
  const purchasesMatch =
    text.match(/Purchases as of \d{2}\/\d{2}\/\d{4}\s+\$([\d,]+\.\d{2})/i) ??
    text.match(/PURCHASES\s*&\s*ADJUSTMENTS[\s\S]{0,80}?\$([\d,]+\.\d{2})/i);
  const out: CarIqInvoice = {
    invoiceNo,
    statementDate: toIso(stmt),
    periodStart: period ? toIso(period[1]) : "",
    periodEnd: period ? toIso(period[2]) : "",
    purchases: purchasesMatch ? money(purchasesMatch[1]) : null,
    adjustments: [],
    totalDue: null,
    lines: [],
    unread: [],
  };
  // Account Activity: "2 10/30/2026 Payment Platform Fee: $4 X 67 Contracted Vehicles $268.00",
  // "4 10/30/2026 Rebate: Circle K 6cpg -$81.54". Fuel purchases and payments are not adjustments.
  const actStart = lines.findIndex((l) => /^Account Activity/i.test(l.trim()));
  if (actStart >= 0) {
    for (let i = actStart + 1; i < lines.length; i++) {
      const l = lines[i].replace(/[ ]/g, " ").trim();
      if (/^Pay or manage|Vehicle Activity Report|^Page \d/i.test(l)) break;
      const m = l.match(/^\d+\s+(\d{2}\/\d{2}\/\d{4})\s+(.+?)\s+(-?\$[\d,]+\.\d{2})$/);
      if (!m) continue;
      const description = m[2].trim();
      if (/purchases as of|payment from|ach payment|payment received/i.test(description)) continue;
      out.adjustments.push({ date: toIso(m[1]), description, amount: (m[3].startsWith("-") ? -1 : 1) * money(m[3].replace("-", "")) });
    }
  }
  if (out.purchases != null) out.totalDue = Math.round((out.purchases + out.adjustments.reduce((t, a) => t + a.amount, 0)) * 100) / 100;

  let inReport = false;
  let vehicle = "";
  let lastHead = "";
  for (const raw of lines) {
    const l = raw.replace(/[\u00a0]/g, " ").trim();
    if (/Vehicle Activity Report/i.test(l)) inReport = true;
    if (!inReport) continue;
    // "1D7HA16N72J236592 Total: $199.48" / "2005 Dodge Ram 2500 Total: $450.00"
    const head = l.match(/^(.*?)\s*Total:\s*\$[\d,]+\.\d{2}$/i);
    if (head) {
      const h = head[1].trim();
      vehicle = !h || /other make/i.test(h) ? `${lastHead || "Vehicle"} (Other Make/Model)` : h;
      continue;
    }
    if (/^\d{2}\/\d{2}\/\d{4}\s*-\s*\d{2}\/\d{2}\/\d{4}$/.test(l)) continue;
    if (!/^\d{2}\/\d{2}\/\d{4}\s/.test(l)) {
      if (!/^(Date|Invoice No|Billing Period|Page|Continue|Tap-To-Pay|High Flow|Purchase Summary|Service|Fuel|Total|Note|This report|Please see|due to|IQ\.?$)/i.test(l) && !/\d{2}\/\d{2}\/\d{4}\s*-\s*\d{2}\/\d{2}\/\d{4}/.test(l)) lastHead = l;
      continue;
    }
    const m = l.match(LINE);
    if (!m) { out.unread.push(l); continue; }
    out.lines.push({
      date: toIso(m[1]),
      driver: m[2].trim(),
      service: m[3],
      location: m[4].replace(/\s*[–-]\s*/, " – ").trim(),
      product: m[5].trim(),
      units: m[6],
      unitPrice: m[7] ? money(m[7]) : 0,
      amount: money(m[8]),
      vehicle,
    });
  }
  return out;
}

export async function readCarIqInvoice(file: File): Promise<CarIqInvoice> {
  const lines = await pdfTextLines(await file.arrayBuffer());
  if (!looksLikeCarIqInvoice(lines)) throw new Error("This doesn't look like a Car IQ / Element Pay invoice (no Vehicle Activity Report in it).");
  return parseCarIqInvoiceText(lines);
}
