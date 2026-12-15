/**
 * Overall Expenses, the first time it follows requests that changed after they
 * were copied in: what would change, old → new, and an Apply button. Nothing is
 * saved before that; afterwards the sync follows them on its own.
 */
import { useState } from "react";
import { createPortal } from "react-dom";
import { AlertTriangle, Loader2, X } from "lucide-react";
import { BRANCH_EXPENSE_LABEL, type BranchExpenseCategory } from "@/lib/branchExpenses";
import { REQUESTS_LABEL, toBillLine, type RecordChange } from "@/lib/branchAutoFill";
import { branchLabel } from "@/lib/branchName";
import type { FollowPreview } from "@/lib/supabase/expenseRecordSync";

const fmtMoney = (n: number) => `${n < 0 ? "-" : ""}$${Math.abs(n).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const signed = (n: number) => `${n > 0 ? "+" : ""}${fmtMoney(n)}`;
const monthLabel = (ym: string) => new Date(`${ym}-01T00:00:00Z`).toLocaleDateString("en-US", { month: "short", year: "numeric", timeZone: "UTC" });
const lineLabel = (c: string) => (c === "other" ? REQUESTS_LABEL : BRANCH_EXPENSE_LABEL[c as BranchExpenseCategory] ?? c);
const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;
const whyOf = (c: RecordChange) =>
  c.why === "edited" ? "Request was edited"
  : c.why === "rejected" ? "Request was rejected"
  : c.why === "deleted" ? "Request was deleted"
  : c.why === "unapproved" ? "Not approved yet"
  : c.movedTo ? `Moved to ${[branchLabel(c.movedTo.branch), monthLabel(c.movedTo.month), lineLabel(c.movedTo.category)].join(" · ")}` : "Moved";

interface Row { month: string; branch: string; line: string; person: string; type: string; from: number | null; to: number; why: string }

export function RequestChangesNotice({ preview, busy, onApply }: { preview: FollowPreview; busy: boolean; onApply: () => void }) {
  const [open, setOpen] = useState(false);
  const added = preview.added.flatMap((g) => g.records.map((r) => ({ g, r })));
  // A moved one is taken out of one bill and put where it belongs, so the total stays.
  const net = Math.round((preview.changes.reduce((s, c) => s + (c.why === "moved" ? 0 : c.to - c.from), 0) + added.reduce((s, x) => s + x.r.amount, 0)) * 100) / 100;
  const rows: Row[] = [
    ...preview.changes.map((c): Row => ({ month: c.month, branch: branchLabel(c.branch), line: lineLabel(c.category), person: c.person, type: c.type, from: c.from, to: c.why === "moved" ? c.from : c.to, why: whyOf(c) })),
    ...added.map(({ g, r }): Row => ({ month: g.month, branch: branchLabel(g.branch), line: lineLabel(g.category), person: r.person, type: toBillLine(r).service, from: null, to: r.amount, why: "Was never added" })),
  ].sort((a, b) => b.month.localeCompare(a.month) || a.branch.localeCompare(b.branch) || a.person.localeCompare(b.person));
  const unapproved = preview.changes.filter((c) => c.why === "unapproved").length;
  const changed = preview.changes.length - unapproved;
  const parts = [
    unapproved ? `${plural(unapproved, "request")} ${unapproved === 1 ? "is" : "are"} counted but not approved yet` : "",
    changed ? `${plural(changed, "request")} changed after ${changed === 1 ? "it was" : "they were"} copied here` : "",
    added.length ? `${plural(added.length, "request")} ${added.length === 1 ? "was" : "were"} never added` : "",
  ].filter(Boolean);
  const th = "whitespace-nowrap px-3 py-2 text-left text-[10px] font-semibold uppercase text-slate-500";
  return (
    <>
      <div className="flex flex-wrap items-center gap-3 rounded-xl border border-amber-500/40 bg-amber-500/10 px-4 py-3 text-sm">
        <AlertTriangle className="h-4 w-4 shrink-0 text-amber-300" />
        <span className="min-w-[16rem] flex-1 text-slate-200">
          <b className="text-white">Some employee requests don't match this page.</b> {parts.join(", ")}. Fixing it changes the total by <b className="tabular-nums text-white">{signed(net)}</b> across all months.
        </span>
        <button type="button" onClick={() => setOpen(true)} className="ml-auto rounded-lg bg-blue-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-blue-700">See the list</button>
      </div>
      {open && createPortal(
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4" onClick={() => !busy && setOpen(false)}>
          <div role="dialog" aria-modal="true" aria-labelledby="req-changes" className="flex max-h-[88vh] w-full max-w-5xl flex-col rounded-xl border border-white/10 bg-slate-900" onClick={(e) => e.stopPropagation()}>
            <div className="flex items-start justify-between gap-4 px-5 pt-4">
              <div>
                <h3 id="req-changes" className="text-lg font-bold text-white">Update amounts from employee requests</h3>
                <p className="mt-0.5 text-xs text-slate-400">Nothing is saved until you click Apply. After that, Overall Expenses follows changed requests on its own, and adds a request once it's approved. The requests themselves aren't touched.</p>
              </div>
              <button type="button" onClick={() => setOpen(false)} disabled={busy} aria-label="Close" className="p-1 text-slate-400 hover:text-white disabled:opacity-40"><X className="h-4 w-4" /></button>
            </div>
            <div className="m-5 min-h-0 flex-1 overflow-auto rounded-lg border border-white/10">
              <table className="w-full text-xs">
                <thead className="sticky top-0 bg-slate-900">
                  <tr>
                    <th className={th}>Month</th>
                    <th className={th}>Branch</th>
                    <th className={th}>Category</th>
                    <th className={th}>Employee</th>
                    <th className={th}>Request</th>
                    <th className={`${th} text-right`}>Here now</th>
                    <th className={`${th} text-right`}>Will be</th>
                    <th className={th}>Why</th>
                  </tr>
                </thead>
                <tbody>
                  {rows.map((r, i) => (
                    <tr key={i} className="border-t border-white/5">
                      <td className="whitespace-nowrap px-3 py-1.5 text-slate-300">{monthLabel(r.month)}</td>
                      <td className="whitespace-nowrap px-3 py-1.5 font-medium text-white">{r.branch}</td>
                      <td className="whitespace-nowrap px-3 py-1.5 text-slate-300">{r.line}</td>
                      <td className="whitespace-nowrap px-3 py-1.5 text-slate-300">{r.person || "—"}</td>
                      <td className="px-3 py-1.5 text-slate-400">{r.type}</td>
                      <td className="whitespace-nowrap px-3 py-1.5 text-right font-mono text-slate-400">{r.from == null ? "—" : fmtMoney(r.from)}</td>
                      <td className="whitespace-nowrap px-3 py-1.5 text-right font-mono font-semibold text-emerald-300">{fmtMoney(r.to)}</td>
                      <td className="px-3 py-1.5 text-slate-300">{r.why}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <div className="flex items-center justify-between gap-3 border-t border-white/10 px-5 py-3">
              <span className="text-sm text-slate-300">Total changes by <b className="tabular-nums text-white">{signed(net)}</b></span>
              <div className="flex gap-2">
                <button type="button" onClick={() => setOpen(false)} disabled={busy} className="rounded-lg bg-slate-800 px-4 py-2 text-sm font-semibold text-slate-200 hover:bg-slate-700 disabled:opacity-50">Not now</button>
                <button type="button" onClick={onApply} disabled={busy} className="inline-flex items-center gap-2 rounded-lg bg-blue-600 px-4 py-2 text-sm font-semibold text-white hover:bg-blue-700 disabled:opacity-50">
                  {busy && <Loader2 className="h-4 w-4 animate-spin" />} Apply
                </button>
              </div>
            </div>
          </div>
        </div>,
        document.body,
      )}
    </>
  );
}
