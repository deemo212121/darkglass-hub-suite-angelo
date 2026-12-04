/**
 * Car IQ invoice lines carry the day the charge POSTED (usually the day after
 * the purchase, sometimes two). The transactions Excel imported in Overall
 * Expenses has the real purchase date and time. This matches each invoice
 * line to its real purchase — same driver (Car IQ cuts names short on the
 * invoice), same amount, and its posted date = the invoice date (± a day or
 * two when the posted date wasn't kept) — each purchase used once. Pure.
 */
import { nameMatches, stationPlace } from "./carIqBranch";

export interface RealPurchase {
  /** "YYYY-MM-DD" — the day they actually fueled. */
  date: string;
  /** "18:55" local time, or "". */
  time: string;
  /** "YYYY-MM-DD" the charge posted (what the invoice shows), or "" when the Excel didn't have it. */
  posted: string;
  driver: string;
  amount: number;
  merchant: string;
  address: string;
}

export interface InvoiceLineToMatch {
  /** "YYYY-MM-DD" — the invoice's date (the posted date). */
  date: string;
  driver: string;
  amount: number;
  /** The invoice's station, "Shell – COLUMBUS, GA" — tells apart two same-amount purchases by the same driver. */
  location?: string;
}

const letters = (s: string) => s.toLowerCase().replace(/[^a-z]/g, "");
/** "1890 Kingsley Ave, Orange Park, FL 32073" → { city: "Orange Park", state: "FL" }. */
export function placeOfAddress(address: string): { city: string; state: string } {
  const parts = address.split(",").map((x) => x.trim()).filter(Boolean);
  if (parts.length < 2) return { city: "", state: "" };
  const st = /^([A-Za-z]{2})/.exec(parts[parts.length - 1]);
  return { city: parts[parts.length - 2], state: st ? st[1].toUpperCase() : "" };
}
/** Same city and state? Unknown on either side → no opinion (null). */
function samePlace(location: string | undefined, address: string): boolean | null {
  if (!location || !address) return null;
  const a = stationPlace(location);
  const b = placeOfAddress(address);
  if (!a.city || !b.city) return null;
  return letters(a.city) === letters(b.city) && (!a.state || !b.state || a.state === b.state);
}

export interface RealDateMatch {
  purchase: RealPurchase | null;
  /** Invoice date minus the real purchase date, in days (0 = same day). */
  delay: number;
}

const dayNo = (iso: string) => Math.round(Date.parse(`${iso}T00:00:00Z`) / 864e5);

export function matchRealDates(lines: InvoiceLineToMatch[], purchases: RealPurchase[]): RealDateMatch[] {
  // Every possible pair, scored: 0 = posted date equals the invoice date; higher = looser.
  const pairs: { li: number; pi: number; score: number }[] = [];
  lines.forEach((l, li) => {
    const inv = dayNo(l.date);
    if (!Number.isFinite(inv)) return;
    purchases.forEach((p, pi) => {
      if (Math.abs(p.amount - l.amount) >= 0.005) return;
      if (!nameMatches(l.driver, p.driver)) return;
      const bought = dayNo(p.date);
      const gap = inv - bought; // how many days after the purchase the invoice shows it
      if (!Number.isFinite(gap) || gap < 0 || gap > 3) return;
      let score: number;
      if (p.posted) {
        const off = Math.abs(dayNo(p.posted) - inv);
        if (off > 2) return;
        score = off * 10;
      } else {
        score = 5 + Math.abs(gap - 1); // no posted date kept: a day later is the usual case
      }
      // Same station city/state wins over a different one (two $60 fill-ups by the same driver).
      if (samePlace(l.location, p.address) === false) score += 3;
      pairs.push({ li, pi, score });
    });
  });
  pairs.sort((a, b) => a.score - b.score || a.li - b.li || a.pi - b.pi);
  const out: RealDateMatch[] = lines.map(() => ({ purchase: null, delay: 0 }));
  const usedLine = new Set<number>();
  const usedPurchase = new Set<number>();
  for (const { li, pi } of pairs) {
    if (usedLine.has(li) || usedPurchase.has(pi)) continue;
    usedLine.add(li);
    usedPurchase.add(pi);
    const p = purchases[pi];
    out[li] = { purchase: p, delay: dayNo(lines[li].date) - dayNo(p.date) };
  }
  return out;
}

/** "18:55" → "6:55 PM". */
export function time12(t: string): string {
  const m = /^(\d{1,2}):(\d{2})/.exec(t || "");
  if (!m) return "";
  const h = Number(m[1]);
  return `${h % 12 || 12}:${m[2]} ${h < 12 ? "AM" : "PM"}`;
}
