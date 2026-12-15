/**
 * Overall Expenses → Car IQ in one line: the total by posted date, as on the
 * invoice. Under it, any swipe with no posted date, and the uploaded invoices
 * against our CarIQ Transactions per branch.
 * For viewing only: nothing is saved here.
 */
import { Fragment, useState } from "react";
import { ChevronDown, ChevronRight, Fuel } from "lucide-react";
import type { CarIqCompare, CarIqSwipe } from "@/lib/carIqOverall";

const fmtMoney = (n: number) => `${n < 0 ? "-" : ""}$${Math.abs(n).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const day = (ymd: string) => new Date(`${ymd}T00:00:00Z`).toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "UTC" });
const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;
/** "Nov 3 (2), Nov 5 (5)": how many on each day. */
const perDay = (days: string[]) => {
  const n = new Map<string, number>();
  for (const d of [...days].sort()) n.set(d, (n.get(d) ?? 0) + 1);
  return Array.from(n, ([d, c]) => `${day(d)} (${c})`).join(", ");
};

/** Swipes saved without their posted date: which days, and each one when opened. */
function NoPostedDate({ swipes }: { swipes: CarIqSwipe[] }) {
  const [open, setOpen] = useState(false);
  if (!swipes.length) return null;
  return (
    <div className="w-full text-slate-400">
      <p>
        <b className="font-semibold text-amber-300">{plural(swipes.length, "swipe")} with no posted date:</b> {perDay(swipes.map((s) => s.date))}. Counted on the day they fueled. Import that Car IQ file again with Replace to fix it.{" "}
        <button type="button" onClick={() => setOpen((o) => !o)} aria-expanded={open} className="font-semibold text-blue-300 hover:underline">{open ? "Hide" : "Show"} {swipes.length === 1 ? "it" : "them"}</button>
      </p>
      {open && (
        <div className="mt-1.5 max-h-[260px] overflow-auto rounded-md border border-white/10">
          <table className="w-full text-[11px]">
            <thead className="sticky top-0 bg-slate-900">
              <tr className="text-left text-[10px] font-semibold uppercase text-slate-500">
                <th className="px-3 py-1.5">Fueled</th><th className="px-3 py-1.5">Branch</th><th className="px-3 py-1.5">Driver</th><th className="px-3 py-1.5">Station</th><th className="px-3 py-1.5 text-right">Amount</th>
              </tr>
            </thead>
            <tbody>
              {swipes.map((s) => (
                <tr key={s.key} className="border-t border-white/5 text-slate-300">
                  <td className="whitespace-nowrap px-3 py-1 tabular-nums">{day(s.date)}{s.time && <span className="text-slate-500"> {s.time}</span>}</td>
                  <td className="whitespace-nowrap px-3 py-1">{s.branch}</td>
                  <td className="whitespace-nowrap px-3 py-1">{s.driver || "—"}</td>
                  <td className="max-w-[220px] truncate px-3 py-1 text-slate-400" title={s.merchant}>{s.merchant || "—"}</td>
                  <td className="whitespace-nowrap px-3 py-1 text-right font-mono text-slate-200">{fmtMoney(s.amount)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}

export function CarIqStrip({ total, noPosted, compare, notRead, branch, tripsError }: {
  /** CarIQ Transactions for the picked dates, by posted date. */
  total: { amount: number; n: number };
  /** Swipes of these dates saved without their posted date. */
  noPosted: CarIqSwipe[];
  compare: CarIqCompare;
  /** Car IQ payments whose invoice wasn't read in, so there are no lines to compare. */
  notRead: number;
  /** The branch picked on the page ("" = all). */
  branch: string;
  /** The Flash Tech Calendar couldn't be loaded, so trips' fuel stays under each driver's own branch. */
  tripsError: boolean;
}) {
  const [open, setOpen] = useState(false);
  const [openRows, setOpenRows] = useState<Set<string>>(() => new Set());
  const rows = branch ? compare.rows.filter((r) => r.branch === branch) : compare.rows;
  const off = rows.filter((r) => r.diff || r.missing.length || r.extra.length).length;
  const toggle = (b: string) =>
    setOpenRows((prev) => {
      const next = new Set(prev);
      if (next.has(b)) next.delete(b); else next.add(b);
      return next;
    });
  const diffTone = (n: number) => (n ? "text-amber-300" : "text-emerald-300");
  return (
    <div className="rounded-xl border border-white/10 bg-slate-900/60 text-xs">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2 px-4 py-3">
        <span className="inline-flex items-center gap-1.5 font-semibold text-white"><Fuel className="h-3.5 w-3.5 text-blue-400" /> Car IQ: <span className="tabular-nums">{fmtMoney(total.amount)}</span></span>
        <span className="text-slate-400">{plural(total.n, "swipe")}, by posted date like the invoice</span>
        <button type="button" onClick={() => setOpen((o) => !o)} aria-expanded={open} className="ml-auto inline-flex items-center gap-1 rounded-lg border border-white/15 bg-white/5 px-2.5 py-1 font-semibold text-slate-200 hover:bg-white/10">
          {open ? <ChevronDown className="h-3.5 w-3.5" /> : <ChevronRight className="h-3.5 w-3.5" />} Invoice vs transactions
          {off > 0 && <span className="rounded-full bg-amber-500/20 px-1.5 text-[11px] font-bold text-amber-300" title="Branches with a swipe missing on one side">{off}</span>}
        </button>
        <NoPostedDate swipes={noPosted} />
        {tripsError && <p className="w-full text-amber-300">The Flash Tech Calendar couldn't be loaded, so fuel bought on trips is under each driver's own branch for now.</p>}
      </div>
      {open && (
        <div className="border-t border-white/10 px-4 py-3">
          {notRead > 0 && <p className="mb-2 text-slate-400">{plural(notRead, "Car IQ payment")} in these dates {notRead === 1 ? "has" : "have"} no invoice details, so {notRead === 1 ? "it" : "they"} can't be compared. Add them in Flash Tech → Other Expenses → Import Car IQ transactions.</p>}
          {!compare.invoices.length ? (
            <p className="text-slate-400">No Car IQ invoice is uploaded for these dates.</p>
          ) : (
            <>
              <p className="mb-2 text-slate-400">
                {plural(compare.invoices.length, "invoice")}: {compare.invoices.map((i) => `${i.invoiceNo ? `${i.invoiceNo}, ` : ""}${day(i.from)} – ${day(i.to)}`).join(" · ")}. Our transactions are for the same days, by posted date. Both sides use the branch the technician was working in.
                {compare.fees !== 0 && <> Car IQ's fees less rebates ({fmtMoney(compare.fees)}) aren't fuel, so they're under Company.</>}
              </p>
              <div className="max-h-[420px] overflow-auto rounded-md border border-white/10">
                <table className="w-full">
                  <thead className="sticky top-0 z-10 bg-slate-900">
                    <tr className="text-left text-[10px] font-semibold uppercase text-slate-500">
                      <th className="px-3 py-2">Branch</th>
                      <th className="px-3 py-2 text-right">On the invoice</th>
                      <th className="px-3 py-2 text-right">Our transactions</th>
                      <th className="px-3 py-2 text-right">Difference</th>
                      <th className="px-3 py-2">Why</th>
                    </tr>
                  </thead>
                  <tbody>
                    {rows.map((r) => {
                      const why = [
                        r.missing.length ? `${plural(r.missing.length, "swipe")} only on the invoice` : "",
                        r.extra.length ? `${plural(r.extra.length, "swipe")} only in our transactions` : "",
                      ].filter(Boolean);
                      const shown = openRows.has(r.branch);
                      return (
                        <Fragment key={r.branch}>
                          <tr className="border-t border-white/5 hover:bg-white/5">
                            <td className="whitespace-nowrap px-3 py-1.5 font-medium text-white">
                              {why.length ? (
                                <button type="button" onClick={() => toggle(r.branch)} aria-expanded={shown} className="inline-flex items-center gap-1 hover:text-blue-300">
                                  {shown ? <ChevronDown className="h-3.5 w-3.5 text-blue-300" /> : <ChevronRight className="h-3.5 w-3.5 text-slate-500" />}{r.branch}
                                </button>
                              ) : <span className="pl-[18px]">{r.branch}</span>}
                            </td>
                            <td className="whitespace-nowrap px-3 py-1.5 text-right font-mono text-slate-200">{fmtMoney(r.invoice.amount)} <span className="text-slate-500">· {r.invoice.n}</span></td>
                            <td className="whitespace-nowrap px-3 py-1.5 text-right font-mono text-slate-200">{fmtMoney(r.ours.amount)} <span className="text-slate-500">· {r.ours.n}</span></td>
                            <td className={`whitespace-nowrap px-3 py-1.5 text-right font-mono font-semibold ${diffTone(r.diff)}`}>{fmtMoney(r.diff)}</td>
                            <td className="px-3 py-1.5 text-slate-400">{why.join(" · ") || "Matches"}</td>
                          </tr>
                          {shown && (
                            <tr className="bg-slate-950/60">
                              <td colSpan={5} className="px-8 py-2">
                                <ul className="space-y-1 text-[11px] text-slate-300">
                                  {r.missing.map((l, i) => <li key={`m${i}`}><b className="text-amber-300">Only on the invoice</b> · {day(l.posted)} · {l.driver || "—"} · {fmtMoney(l.amount)}{l.location && <span className="text-slate-500"> · {l.location}</span>}</li>)}
                                  {r.extra.map((s) => <li key={s.key}><b className="text-sky-300">Only in our transactions</b> · {day(s.date)}{s.posted && s.posted !== s.date ? ` (posted ${day(s.posted)})` : ""} · {s.driver || "—"} · {fmtMoney(s.amount)}{s.merchant && <span className="text-slate-500"> · {s.merchant}</span>}</li>)}
                                </ul>
                              </td>
                            </tr>
                          )}
                        </Fragment>
                      );
                    })}
                  </tbody>
                  {!branch && (
                    <tfoot>
                      <tr className="border-t border-white/20 bg-white/5 font-semibold text-white">
                        <td className="px-3 py-2">Total</td>
                        <td className="px-3 py-2 text-right font-mono">{fmtMoney(compare.total.invoice.amount)} <span className="font-normal text-slate-500">· {compare.total.invoice.n}</span></td>
                        <td className="px-3 py-2 text-right font-mono">{fmtMoney(compare.total.ours.amount)} <span className="font-normal text-slate-500">· {compare.total.ours.n}</span></td>
                        <td className={`px-3 py-2 text-right font-mono ${diffTone(compare.total.diff)}`}>{fmtMoney(compare.total.diff)}</td>
                        <td />
                      </tr>
                    </tfoot>
                  )}
                </table>
              </div>
            </>
          )}
        </div>
      )}
    </div>
  );
}
