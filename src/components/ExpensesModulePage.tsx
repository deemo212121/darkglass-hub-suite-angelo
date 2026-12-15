import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useNavigate, useRouter, useSearch } from "@tanstack/react-router";
import { ArrowLeftRight, Building2, ChevronLeft, Plane, Receipt } from "lucide-react";
import type { ModuleDef, SubModuleDef } from "@/lib/modules";
import { useSmartBack } from "@/hooks/useSmartBack";
import { ExpenseTrackingPage } from "@/components/ExpenseTrackingPage";
import { OtherExpensesPage } from "@/components/OtherExpensesPage";
import { nextCopy, type OpenAt, type OpenedPair } from "@/lib/overallDuplicates";

/**
 * Accounting's "Expenses" module — a category-tabbed container, same
 * "one page, several sections, room to grow" shape as Absent List's own
 * view toggle. Flash Tech is the only category for now (its own Hotel/
 * Transportation expense rows, scoped out of the full Expense Tracking
 * list via ExpenseTrackingPage's flashTechOnly prop); Employee Requests
 * holds the expenses employees send themselves from Employee Self-Service
 * → My Requests (selfFiledOnly). More expense categories land here
 * as their own tabs later without restructuring this page. Hotel and Car
 * Rental live inside Flash Tech (its All / Trips / Hotel / Car Rental /
 * Allowance buttons), not as tabs of their own.
 */
type ExpensesTab = "flashTech" | "employeeRequests" | "otherExpenses";

// Other Expenses: a branch's own bills — Utility, Lease, Internet, Phone, Other (OtherExpensesPage, migration 0444).
const TABS: { key: ExpensesTab; label: string; icon: typeof Plane }[] = [
  { key: "flashTech", label: "Flash Tech", icon: Plane },
  { key: "employeeRequests", label: "Employee Requests", icon: Receipt },
  { key: "otherExpenses", label: "Overall Expenses", icon: Building2 },
];

/**
 * The address while something opened from Overall Expenses is looked at: ?tab=flashTech&record=… (a request) or
 * &entry=… (a bank entry). ?tab=overall is the step before it, so Back returns to Overall Expenses.
 */
interface ExpensesSearch { tab?: string; record?: string; entry?: string; edit?: string }
const TAB_OF: Record<string, ExpensesTab> = { overall: "otherExpenses", flashTech: "flashTech", employeeRequests: "employeeRequests" };
const fmtMoney = (n: number) => `${n < 0 ? "-" : ""}$${Math.abs(n).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

export function ExpensesModulePage({ mod, sub }: { mod: ModuleDef; sub: SubModuleDef }) {
  const navigate = useNavigate();
  const goBack = useSmartBack(() => navigate({ to: "/m/$module", params: { module: mod.slug } }));
  const router = useRouter();
  const search = (useSearch({ strict: false }) as ExpensesSearch) ?? {};
  const [tab, setTab] = useState<ExpensesTab>(TAB_OF[search.tab ?? ""] ?? "flashTech");
  /** Overall Expenses → Needs fixing → Edit: the record to find, highlight and open on its tab. */
  const [focusRecordId, setFocusRecordId] = useState<string | null>(null);
  const [focusOnlyShow, setFocusOnlyShow] = useState(false);
  /** Overall Expenses → duplicates → Open: the Flash Tech → Other Expenses entry to highlight. */
  const [focusEntryId, setFocusEntryId] = useState<string | null>(null);
  // The address decides what's shown, so Back, Forward and Refresh all work.
  useEffect(() => {
    const to = TAB_OF[search.tab ?? ""];
    if (!to) return;
    setTab(to);
    setFocusOnlyShow(!search.edit);
    setFocusRecordId(search.record ?? null);
    setFocusEntryId(search.entry ?? null);
  }, [search.tab, search.record, search.entry, search.edit]);
  /** Something from Overall Expenses is open. That page then stays as it was in the background (month, filters, place in the list). */
  const opened = !!(search.record || search.entry);
  const [keepOverall, setKeepOverall] = useState(false);
  const [pair, setPair] = useState<OpenedPair | null>(null);
  const overallScroll = useRef<number | null>(null);
  const goTo = (to: ExpensesSearch, replace = false) =>
    navigate({ to: "/m/$module/$submodule", params: { module: mod.slug, submodule: sub.slug }, search: to as any, replace, resetScroll: false });
  const openHere = async (to: ExpensesSearch, from: OpenedPair | null) => {
    overallScroll.current = window.scrollY;
    setKeepOverall(true);
    setPair(from);
    await goTo({ tab: "overall" }, true);
    await goTo(to);
  };
  const backToOverall = () => { if (router.history.canGoBack()) router.history.back(); else void goTo({ tab: "overall" }, true); };
  useEffect(() => {
    if (tab !== "otherExpenses" || overallScroll.current === null) return;
    const y = overallScroll.current;
    overallScroll.current = null;
    const t = window.setTimeout(() => window.scrollTo(0, y), 100);
    return () => window.clearTimeout(t);
  }, [tab]);
  /** The page switches to Employee Requests by itself when the request is there. */
  const addressOf = (o: OpenAt): ExpensesSearch | null => (o.at === "request" ? { tab: "flashTech", record: o.id } : o.at === "entry" ? { tab: "flashTech", entry: o.id } : null);
  const openRecord = (id: string, to: "flashTech" | "employeeRequests") => void openHere({ tab: to, record: id, edit: "1" }, null);
  const other = pair ? nextCopy(pair) : -1;
  const seeOther = () => {
    const to = pair && other >= 0 ? addressOf(pair.items[other].open) : null;
    if (!pair || !to) return;
    setPair({ ...pair, at: other });
    void goTo(to, true);
  };
  const openSource = async (o: OpenAt, from: OpenedPair) => {
    const here = addressOf(o);
    if (here) await openHere(here, from);
    else if (o.at === "payroll" || o.at === "mileage") {
      await goTo({ tab: "overall" }, true);
      await navigate(
        o.at === "mileage"
          ? { to: "/m/$module/$submodule", params: { module: "accounting", submodule: "daily-mileage" } }
          : { to: "/m/$module/$submodule", params: { module: "accounting", submodule: "accounting-dashboard" }, search: { tab: "payrollHistory", period: `${o.start}_${o.end}`, ...(o.pay ? { pay: o.pay } : {}) } as any }
      );
    }
  };
  const focusProps = { focusRecordId, focusOnlyShow, onFocusTab: setTab, focusEntryId, onFocusDone: () => { setFocusRecordId(null); setFocusEntryId(null); } };

  return (
    <main className="flex-1 bg-slate-950 py-6">
      <div className="w-full px-3 sm:px-5">
        <div className="mb-4 flex flex-wrap items-center gap-3 text-white">
          <button onClick={goBack} className="btn">
            <ChevronLeft className="h-4 w-4" />
            {mod.label}
          </button>
          <div>
            <h1 className="text-2xl font-semibold leading-tight">{sub.title}</h1>
            <p className="text-sm text-muted-foreground">{sub.description}</p>
          </div>
        </div>

        <div className="flex flex-wrap gap-1.5 mb-4">
          {TABS.map(({ key, label, icon: Icon }) => (
            <button
              key={key}
              type="button"
              onClick={() => (key === "otherExpenses" && opened && tab !== key ? backToOverall() : setTab(key))}
              className={`btn text-sm px-3 py-1.5 inline-flex items-center gap-1.5 ${tab === key ? "bg-primary/20 text-primary" : ""}`}
            >
              <Icon className="h-3.5 w-3.5" /> {label}
            </button>
          ))}
        </div>

        {tab === "flashTech" && <ExpenseTrackingPage mod={mod} sub={sub} embedded flashTechOnly {...focusProps} />}
        {tab === "employeeRequests" && <ExpenseTrackingPage mod={mod} sub={sub} embedded selfFiledOnly {...focusProps} />}
        {(tab === "otherExpenses" || keepOverall) && (
          <div hidden={tab !== "otherExpenses"}>
            <OtherExpensesPage shown={tab === "otherExpenses"} onEditRecord={openRecord} onOpenSource={(o, from) => void openSource(o, from)} />
          </div>
        )}
        {opened && tab !== "otherExpenses" && typeof document !== "undefined" && createPortal(
          <div role="region" aria-label="Opened from Overall Expenses" className="fixed bottom-6 left-1/2 z-40 flex w-max max-w-[calc(100vw-2rem)] -translate-x-1/2 flex-wrap items-center gap-x-4 gap-y-2 rounded-xl border border-amber-500/50 bg-slate-900 px-4 py-3 text-xs text-slate-300 shadow-2xl">
            {pair ? (
              <span className="min-w-0">
                <span className="block text-slate-400">{pair.items.length > 1 ? `Possible duplicate · ${pair.at + 1} of ${pair.items.length}` : "From Overall Expenses"}</span>
                <span className="font-semibold text-white">{pair.items[pair.at].title}</span>
                {pair.items[pair.at].detail && <span className="ml-2">{pair.items[pair.at].detail}</span>}
                <b className="ml-2 font-mono text-white">{fmtMoney(pair.items[pair.at].amount)}</b>
              </span>
            ) : <span>Opened from Overall Expenses</span>}
            <span className="ml-auto inline-flex items-center gap-2">
              {pair && other >= 0 && (
                <button type="button" onClick={seeOther} className="inline-flex items-center gap-1.5 rounded-lg border border-white/15 bg-white/5 px-3 py-1.5 font-semibold text-slate-200 hover:bg-white/10">
                  <ArrowLeftRight className="h-3.5 w-3.5" /> {pair.items.length > 2 ? "See the next one" : "See the other one"} ({fmtMoney(pair.items[other].amount)})
                </button>
              )}
              <button type="button" onClick={backToOverall} className="inline-flex items-center gap-1.5 rounded-lg bg-blue-600 px-3 py-1.5 font-semibold text-white hover:bg-blue-500">
                <ChevronLeft className="h-3.5 w-3.5" /> {pair ? "Back to duplicates" : "Back to Overall Expenses"}
              </button>
            </span>
          </div>,
          document.body,
        )}
      </div>
    </main>
  );
}
