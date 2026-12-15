/**
 * Overall Expenses, top of the page: the duplicate check that runs on its own
 * every time the page opens (lib/overallDuplicates.ts). One green line when no
 * money is counted twice; otherwise what looks doubled, with where to fix it.
 * It never removes anything by itself: Remove takes one copy out of the total (nothing is deleted), Put back undoes it.
 * Open goes to where the item really comes from. Every button first says what it will do, with Cancel.
 */
import { useEffect, useRef, useState } from "react";
import { AlertTriangle, ChevronDown, ChevronRight, Loader2, ShieldCheck } from "lucide-react";
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogTitle } from "@/components/ui/alert-dialog";
import { useRememberedState } from "@/hooks/useRememberedState";
import { nextCopy, type DuplicateCheck, type DuplicateGroup, type DuplicateItem, type OpenAt, type OpenedPair } from "@/lib/overallDuplicates";
import type { RemovedLine } from "@/lib/overallRemoved";

const fmtMoney = (n: number) => `${n < 0 ? "-" : ""}$${Math.abs(n).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const count = (n: number, word: string, many = `${word}s`) => `${n.toLocaleString("en-US")} ${n === 1 ? word : many}`;

const fmtDay = (ymd: string) => new Date(`${ymd}T00:00:00Z`).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric", timeZone: "UTC" });

/** What a button will do, said before it does it. */
interface Ask {
  title: string;
  item?: { title: string; detail?: string; amount: number };
  /** One sentence each: what happens, then what doesn't. */
  lines: string[];
  ok: string;
  danger?: boolean;
  go: () => void;
}
function askToOpen(o: OpenAt, item: Ask["item"], note = "", flip = false): Omit<Ask, "go"> {
  const rest = [...(flip ? ["To compare, press See the other one there."] : []), "Opening it changes nothing.", "Press Back to return to this list."];
  if (o.at === "request") return { title: "Open this request?", item, ok: "Open the request", lines: ["You'll go to Expense Records, with this request highlighted.", ...rest] };
  if (o.at === "entry") return { title: "Open this entry?", item, ok: "Open the entry", lines: ["You'll go to Flash Tech → Other Expenses, with this entry highlighted.", ...rest] };
  if (o.at === "mileage") return { title: "Open Daily Mileage?", item, ok: "Open Daily Mileage", lines: ["You'll go to Daily Mileage, where these trips are approved.", "Opening it changes nothing.", "Press Back to return to this list."] };
  if (o.at === "payroll")
    return {
      title: o.who ? `Open ${o.who}'s pay?` : "Open this pay period?", item, ok: "Open Payroll History",
      lines: [`You'll go to Accounting Dashboard → Payroll History, ${fmtDay(o.start)} – ${fmtDay(o.end)}${o.who ? `, with ${o.who}'s row open` : ""}.`, ...(note ? [note] : []), "Opening it changes nothing in Payroll.", "Press Back to return to this list."],
    };
  return {
    title: "Open this bill?", item, ok: "Open the bill",
    lines: [o.records ? `The bill opens here. It's made of ${count(o.records, "request")}, all listed in it.` : "The bill opens here. It was typed or imported on this page, so this is where it comes from.", "Nothing changes unless you edit it and save."],
  };
}
/** What stays untouched when one copy leaves the total. */
const STAYS: Record<OpenAt["at"], string> = {
  request: "Nothing is deleted. The request stays in Expense Records.",
  payroll: "Nothing is deleted or changed in Payroll. If they were really paid twice, that still has to be fixed there.",
  mileage: "Nothing is deleted. The trips stay in Daily Mileage.",
  entry: "Nothing is deleted. The entry stays in Flash Tech → Other Expenses.",
  bill: "Nothing is deleted. The bill itself is kept.",
};

/** Pairs someone said aren't duplicates, remembered in this browser. */
const DISMISSED_KEY = "ahs.overallExpenses.notDuplicates";
const readDismissed = (): string[] => {
  try { const v = JSON.parse(localStorage.getItem(DISMISSED_KEY) ?? "[]"); return Array.isArray(v) ? v.filter((x) => typeof x === "string") : []; } catch { return []; }
};

/** Removed together with one click (a whole run, a report's swipes) = one row. */
const removedTogether = (list: RemovedLine[]) => {
  const m = new Map<string, RemovedLine[]>();
  for (const r of list) { const k = `${r.at}|${r.label}`; m.set(k, [...(m.get(k) ?? []), r]); }
  return [...m.values()];
};

export function DuplicateCheckLine({ check, counted, showing, onShowCounted, onlyBills, removed, leftOut, removedError, busyId, shown = true, onOpen, openOf, onRemove, onPutBack, onLeaveOut, onPutBackEntry }: {
  /** null = still loading. */
  check: DuplicateCheck | null;
  /** Other Expenses entries of the dates shown that are already in a bill, so they're in the total once. */
  counted: { n: number; amount: number };
  /** The list below is showing those entries now. */
  showing: boolean;
  onShowCounted: () => void;
  /** Other Expenses couldn't be loaded. */
  onlyBills: boolean;
  /** Taken out with Remove, and not in the total now. */
  removed: RemovedLine[];
  /** Other Expenses entries left out by hand. */
  leftOut: { id: string; label: string; amount: number }[];
  /** The removed ones couldn't be loaded, so they're counted again for now. */
  removedError: boolean;
  /** What's being saved: an entry's id, or the first key of what's removed / put back. */
  busyId: string | null;
  /** false = kept in the background while something opened from here is looked at. */
  shown?: boolean;
  onOpen: (at: OpenAt, pair: OpenedPair) => void;
  /** Where something removed by hand comes from; null = it's gone. */
  openOf: (keys: string[]) => OpenAt | null;
  onRemove: (item: DuplicateItem) => void;
  onPutBack: (keys: string[]) => void;
  onLeaveOut: (entryId: string) => void;
  onPutBackEntry: (entryId: string) => void;
}) {
  // Stays open when you come back from what Open went to.
  const [open, setOpen] = useRememberedState("overall-expenses:duplicates-open", false);
  const [ask, setAsk] = useState<Ask | null>(null);
  /** The duplicate something was opened from: on the way back, the list scrolls to it and marks it. */
  const [last, setLast] = useRememberedState("overall-expenses:duplicates-last", "");
  const [here, setHere] = useState<{ key: string } | null>(null);
  const hereRow = useRef<HTMLLIElement>(null);
  const returning = useRef(true);
  const ready = !!check;
  useEffect(() => {
    if (!shown) { returning.current = true; return; }
    if (!ready || !returning.current) return;
    returning.current = false;
    if (!last) return;
    setHere({ key: last });
    setLast("");
  }, [shown, ready, last, setLast]);
  useEffect(() => {
    if (!here) return;
    const t = window.setTimeout(() => hereRow.current?.scrollIntoView({ block: "center" }), 200);
    return () => window.clearTimeout(t);
  }, [here]);
  const [dismissed, setDismissed] = useState<string[]>(readDismissed);
  const dismiss = (next: string[]) => {
    setDismissed(next);
    try { localStorage.setItem(DISMISSED_KEY, JSON.stringify(next)); } catch { /* no storage */ }
  };
  if (!check)
    return (
      <p className="flex items-center gap-2 rounded-xl border border-white/10 bg-slate-900/60 px-4 py-3 text-xs text-slate-400">
        <Loader2 className="h-4 w-4 animate-spin" /> Checking for duplicates…
      </p>
    );
  const groups = check.groups.filter((g) => !dismissed.includes(g.key));
  const ignored = check.groups.length - groups.length;
  const extra = Math.round(groups.reduce((s, g) => s + g.extra, 0) * 100) / 100;
  const bad = groups.length > 0;
  const small = "rounded border px-2 py-0.5 text-[11px] font-semibold disabled:opacity-50";
  const plain = `${small} border-white/15 bg-white/5 text-slate-300 hover:bg-white/10`;
  const askOpen = (pair: OpenedPair, group = "", note?: string) => {
    const x = pair.items[pair.at];
    setAsk({ ...askToOpen(x.open, x, note, nextCopy(pair) >= 0), go: () => { if (x.open.at !== "bill") setLast(group); onOpen(x.open, pair); } });
  };
  const askRemove = (x: DuplicateItem, g: DuplicateGroup) => {
    const amount = x.take?.length ? x.take.reduce((s, t) => s + t.amount, 0) : x.amount;
    const others = g.items.filter((y) => y !== x);
    setAsk({
      title: "Remove this one from the total?", item: { ...x, amount }, ok: "Remove from the total", danger: true, go: () => (x.entryId ? onLeaveOut(x.entryId) : onRemove(x)),
      lines: [
        `The total goes ${amount < 0 ? "up" : "down"} by ${fmtMoney(Math.abs(amount))}, for everyone.`,
        others.length > 1 ? `The other ${others.length} stay in the total.` : others.length ? `The other one (${fmtMoney(others[0].amount)}) stays in the total, and both leave this list.` : "The first copy stays in the total.",
        ...(g.kind === "rental" && x.entryId ? ["The bank charge is what was really paid. If it's the same rental, remove the request instead."] : []),
        STAYS[x.open.at],
        "To undo it, press Put back under Removed by hand, below this list.",
      ],
    });
  };
  const action = (x: DuplicateItem, g: DuplicateGroup) => {
    const id = x.entryId ?? x.take?.[0]?.key;
    const o = x.open;
    // Two payslips of one person in one pay period: Payroll History has one row for them.
    const sameRow = o.at === "payroll" && !!o.pay && g.items.some((y) => y !== x && y.open.at === "payroll" && y.open.start === o.start && y.open.end === o.end);
    return (
      <span className="inline-flex items-center gap-1.5">
        <button type="button" onClick={() => askOpen({ items: g.items, at: g.items.indexOf(x) }, g.key, sameRow ? "Payroll History has one row per person for each pay period, so both of these open the same row." : "")} title="Go to where this comes from" className={plain}>Open</button>
        {id && (
          <button type="button" onClick={() => askRemove(x, g)} disabled={!!busyId} title="Take this one out of the total" className={`${small} border-red-500/50 bg-red-500/15 text-red-200 hover:bg-red-500/25`}>
            {busyId === id ? <Loader2 className="h-3 w-3 animate-spin" /> : "Remove"}
          </button>
        )}
      </span>
    );
  };
  const askDismiss = (g: DuplicateGroup) =>
    setAsk({
      title: "Not a duplicate?", ok: "Not a duplicate", go: () => dismiss([...dismissed, g.key]),
      lines: [
        `${g.items.length > 2 ? `All ${g.items.length}` : g.items.length === 2 ? "Both" : "All of it"} stay${g.items.length === 1 ? "s" : ""} in the total. The total doesn't change.`,
        "This leaves the list on this computer. Other people still see it.",
        "To undo it, press Check it again, below this list.",
      ],
    });
  const askPutBack = (x: { label: string; amount: number; back: () => void }) =>
    setAsk({
      title: "Put this back in the total?", item: { title: x.label, amount: x.amount }, ok: "Put back", go: x.back,
      lines: [`The total goes ${x.amount < 0 ? "down" : "up"} by ${fmtMoney(Math.abs(x.amount))}, for everyone.`, "If it still looks like a duplicate, it shows in this list again."],
    });
  const takenOut = [
    ...removedTogether(removed).map((g) => ({ open: openOf(g.map((r) => r.key)), id: g[0].key, label: g[0].label, by: g[0].by, amount: g.reduce((s, r) => s + r.amount, 0), back: () => onPutBack(g.map((r) => r.key)) })),
    ...leftOut.map((e) => ({ open: { at: "entry", id: e.id } as OpenAt, id: e.id, label: e.label, by: "", amount: e.amount, back: () => onPutBackEntry(e.id) })),
  ];
  const tone = bad || onlyBills ? "border-amber-500/40 bg-amber-500/10" : "border-emerald-500/30 bg-emerald-500/10";
  return (
    <div className={`rounded-xl border text-xs ${tone}`}>
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2 px-4 py-3">
        {bad || onlyBills ? <AlertTriangle className="h-4 w-4 shrink-0 text-amber-300" /> : <ShieldCheck className="h-4 w-4 shrink-0 text-emerald-300" />}
        <span className="min-w-[14rem] flex-1 text-slate-300">
          <b className="text-sm text-white">{bad ? count(groups.length, "possible duplicate") : onlyBills ? "No duplicates found in the bills" : "No duplicates found"}</b>
          <span className="ml-2">
            {bad ? <>About <b className="tabular-nums text-white">{fmtMoney(extra)}</b> may be counted twice.</> : onlyBills ? "Other Expenses couldn't be loaded, so it wasn't checked." : `Checked ${count(check.bills, "bill")} and ${count(check.entries, "Other Expenses entry", "Other Expenses entries")}, all months.`}
          </span>
        </span>
        <button type="button" onClick={() => setOpen((o) => !o)} aria-expanded={open} className="ml-auto inline-flex items-center gap-1 rounded-lg border border-white/15 bg-white/5 px-2.5 py-1 font-semibold text-slate-200 hover:bg-white/10">
          {open ? <ChevronDown className="h-3.5 w-3.5" /> : <ChevronRight className="h-3.5 w-3.5" />} {bad ? "See them" : "Details"}
        </button>
      </div>
      {open && (
        <div className="space-y-3 border-t border-white/10 px-4 py-3 text-slate-400">
          {groups.length > 0 && (
            <ul className="max-h-[420px] space-y-2 overflow-auto">
              {groups.map((g) => (
                <li key={g.key} ref={here?.key === g.key ? hereRow : undefined} className={`rounded-md border bg-slate-900/70 ${here?.key === g.key ? "border-amber-400" : "border-white/10"}`}>
                  <div className="flex flex-wrap items-center gap-x-3 gap-y-1 px-3 py-2">
                    <b className="text-white">{g.why}</b>
                    <span>{fmtMoney(g.extra)} {g.hint ? "may be " : ""}counted twice</span>
                    <button type="button" onClick={() => askDismiss(g)} className="ml-auto text-[11px] font-semibold text-blue-300 hover:underline">Not a duplicate</button>
                  </div>
                  {g.hint && <p className="px-3 pb-2">{g.hint}</p>}
                  {g.items.map((x, i) => (
                    <div key={i} className="flex flex-wrap items-center gap-x-3 gap-y-1 border-t border-white/5 px-3 py-1.5">
                      <span className="font-medium text-slate-200">{x.title}</span>
                      {x.detail && <span>{x.detail}</span>}
                      <span className="ml-auto font-mono text-slate-200">{fmtMoney(x.amount)}</span>
                      {action(x, g)}
                    </div>
                  ))}
                </li>
              ))}
            </ul>
          )}
          <p>
            This check runs every time the page opens, over all months: {count(check.bills, "bill")}, the {count(check.lines, "transaction")} in them{onlyBills ? "" : <> and {count(check.entries, "Other Expenses entry", "Other Expenses entries")}</>}. It looks for the same bill, fuel swipe, request, payroll or bank entry in two places. Nothing is removed on its own.
          </p>
          {counted.n > 0 && (
            <p>
              For these dates, {count(counted.n, "Other Expenses entry", "Other Expenses entries")} ({fmtMoney(counted.amount)}) {counted.n === 1 ? "is" : "are"} also in a bill here, so {counted.n === 1 ? "it's" : "they're"} counted once.{" "}
              {!showing && <button type="button" onClick={onShowCounted} className="font-semibold text-blue-300 hover:underline">Show {counted.n === 1 ? "it" : "them"} in the list</button>}
            </p>
          )}
          {removedError && <p className="text-amber-200">The duplicates removed before couldn't be loaded, so they're counted again for now. Refresh the page.</p>}
          {takenOut.length > 0 && (
            <div className="rounded-md border border-white/10 bg-slate-900/70">
              <p className="px-3 py-2"><b className="text-white">Removed by hand</b> · {fmtMoney(takenOut.reduce((s, x) => s + x.amount, 0))} not in the total, all months</p>
              <ul className="max-h-[260px] overflow-auto">
                {takenOut.map((x) => (
                  <li key={x.id} className="flex flex-wrap items-center gap-x-3 gap-y-1 border-t border-white/5 px-3 py-1.5">
                    <span className="text-slate-300">{x.label}</span>
                    {x.by && <span>by {x.by}</span>}
                    <span className="ml-auto font-mono text-slate-300">{fmtMoney(x.amount)}</span>
                    {x.open && <button type="button" onClick={() => askOpen({ items: [{ open: x.open!, title: x.label, detail: "", amount: x.amount }], at: 0 })} title="Go to where this comes from" className={plain}>Open</button>}
                    <button type="button" onClick={() => askPutBack(x)} disabled={!!busyId} title="Count it in the total again" className={plain}>{busyId === x.id ? <Loader2 className="h-3 w-3 animate-spin" /> : "Put back"}</button>
                  </li>
                ))}
              </ul>
            </div>
          )}
          {ignored > 0 && (
            <p>
              {count(ignored, "pair")} marked as not a duplicate.{" "}
              <button
                type="button"
                onClick={() => setAsk({
                  title: ignored === 1 ? "Check it again?" : "Check them again?", ok: ignored === 1 ? "Check it again" : "Check them again",
                  lines: [`${ignored === 1 ? "The pair" : `The ${ignored} pairs`} you marked as not a duplicate ${ignored === 1 ? "shows" : "show"} in the list again.`, "The total doesn't change."],
                  go: () => dismiss(dismissed.filter((k) => !check.groups.some((g) => g.key === k))),
                })}
                className="font-semibold text-blue-300 hover:underline">Check {ignored === 1 ? "it" : "them"} again</button>
            </p>
          )}
        </div>
      )}
      <AlertDialog open={!!ask} onOpenChange={(o) => { if (!o) setAsk(null); }}>
        {ask && (
          <AlertDialogContent className="w-[calc(100%-2rem)] max-w-md gap-3 rounded-xl border-white/10 bg-slate-900 p-5 text-slate-300">
            <AlertDialogTitle className="text-base font-bold text-white">{ask.title}</AlertDialogTitle>
            {ask.item && (
              <div className="flex items-start justify-between gap-3 rounded-md border border-white/10 bg-slate-950/60 px-3 py-2 text-xs">
                <span className="min-w-0"><span className="block font-medium text-slate-200">{ask.item.title}</span>{ask.item.detail && <span className="text-slate-400">{ask.item.detail}</span>}</span>
                <b className="font-mono text-slate-200">{fmtMoney(ask.item.amount)}</b>
              </div>
            )}
            <AlertDialogDescription asChild>
              <div className="text-sm text-slate-300">
                <p className="mb-1 font-semibold text-white">What will happen</p>
                <ul className="list-disc space-y-1 pl-5">{ask.lines.map((l) => <li key={l}>{l}</li>)}</ul>
              </div>
            </AlertDialogDescription>
            <div className="mt-1 flex justify-end gap-2">
              <AlertDialogCancel className="mt-0 h-auto border-white/15 bg-white/5 px-3 py-1.5 text-sm text-slate-200 hover:bg-white/10 hover:text-white">Cancel</AlertDialogCancel>
              <AlertDialogAction onClick={ask.go} className={`h-auto px-3 py-1.5 text-sm font-semibold text-white ${ask.danger ? "bg-red-600 hover:bg-red-500" : "bg-blue-600 hover:bg-blue-500"}`}>{ask.ok}</AlertDialogAction>
            </div>
          </AlertDialogContent>
        )}
      </AlertDialog>
    </div>
  );
}
