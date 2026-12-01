/**
 * AHS Server Status → Screen Errors (migration 0488): what went wrong on
 * people's screens — page crashes, failed saves / loads, red error messages
 * — recorded quietly by src/lib/clientErrors.ts. The same error is grouped
 * (how many times, who, which pages, first / last seen); each group can be
 * sent to Admin → Errors & Improvements as an Error to fix. Admin and up only.
 */
import { Fragment, useEffect, useMemo, useState } from "react";
import { useNavigate } from "@tanstack/react-router";
import { Bug, Check, ChevronDown, ChevronLeft, ChevronRight, Plus, RefreshCw, Search } from "lucide-react";
import { useAuth } from "@/lib/auth";
import { isAdminOrAboveHolder } from "@/lib/roleLabels";
import { supabase } from "@/lib/supabase/client";
import { getMyProfileAndCompanyIds } from "@/lib/supabase/users";
import { addErrorImprovement } from "@/lib/supabase/errorsImprovements";
import { randomUuid } from "@/lib/utils";
import { pageLabel } from "@/components/PageSpeedPage";

type Kind = "crash" | "error" | "promise" | "request" | "toast";
interface ErrorRow {
  id: number;
  createdAt: string;
  kind: Kind;
  path: string;
  message: string;
  details: string | null;
  userName: string | null;
  device: string | null;
  browser: string | null;
}
interface Group {
  key: string;
  kind: Kind;
  message: string;
  rows: ErrorRow[];
  people: string[];
  pages: string[];
  first: string;
  last: string;
}

const KIND_LABEL: Record<Kind, string> = {
  crash: "Page crash",
  error: "Script error",
  promise: "Failed action",
  request: "Save / load refused",
  toast: "Error message shown",
};
const KIND_CLASS: Record<Kind, string> = {
  crash: "bg-rose-500/15 text-rose-200 border-rose-500/30",
  error: "bg-orange-500/15 text-orange-200 border-orange-500/30",
  promise: "bg-amber-500/15 text-amber-200 border-amber-500/30",
  request: "bg-sky-500/15 text-sky-200 border-sky-500/30",
  toast: "bg-slate-500/15 text-slate-200 border-slate-500/30",
};
const PERIODS = [
  { key: "1d", label: "24 hours", hours: 24 },
  { key: "7d", label: "7 days", hours: 168 },
  { key: "30d", label: "30 days", hours: 720 },
] as const;

const when = (iso: string) =>
  new Date(iso).toLocaleString("en-US", { timeZone: "America/Chicago", month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
const isMissingTable = (msg: string) => /client_errors/i.test(msg) && /does not exist|schema cache|could not find/i.test(msg);

async function getScreenErrors(since: Date): Promise<ErrorRow[]> {
  const out: ErrorRow[] = [];
  for (let from = 0; from < 10000; from += 1000) {
    const { data, error } = await supabase
      .from("client_errors")
      .select("id, created_at, kind, path, message, details, user_name, device, browser")
      .gte("created_at", since.toISOString())
      .order("created_at", { ascending: false })
      .range(from, from + 999);
    if (error) throw new Error(error.message);
    for (const r of data ?? [])
      out.push({ id: r.id, createdAt: r.created_at, kind: r.kind, path: r.path, message: r.message, details: r.details, userName: r.user_name, device: r.device, browser: r.browser });
    if ((data ?? []).length < 1000) break;
  }
  return out;
}

export function ScreenErrorsPage() {
  const navigate = useNavigate();
  const { uid, role, extraRoles, realRole, displayName } = useAuth();
  const allowed = isAdminOrAboveHolder(realRole ?? role, extraRoles);
  const [period, setPeriod] = useState<(typeof PERIODS)[number]["key"]>("7d");
  const [kind, setKind] = useState<Kind | "">("");
  const [search, setSearch] = useState("");
  const [rows, setRows] = useState<ErrorRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [reloadKey, setReloadKey] = useState(0);
  const [open, setOpen] = useState<string | null>(null);
  const [sent, setSent] = useState<Set<string>>(() => new Set());
  const [sending, setSending] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  useEffect(() => {
    if (!allowed) return;
    let cancelled = false;
    const since = new Date(Date.now() - (PERIODS.find((p) => p.key === period)?.hours ?? 168) * 3_600_000);
    setLoading(true);
    setError(null);
    getScreenErrors(since)
      .then((r) => !cancelled && setRows(r))
      .catch((err) => {
        if (cancelled) return;
        const msg = err instanceof Error ? err.message : String(err);
        setError(isMissingTable(msg) ? "Screen Errors isn't set up yet — run migration 0488 in Supabase. Errors start being recorded from then on." : msg);
      })
      .finally(() => !cancelled && setLoading(false));
    return () => { cancelled = true; };
  }, [allowed, period, reloadKey]);

  const groups = useMemo(() => {
    const map = new Map<string, Group>();
    for (const r of rows) {
      const key = `${r.kind}|${r.message}`;
      const g = map.get(key) ?? { key, kind: r.kind, message: r.message, rows: [], people: [], pages: [], first: r.createdAt, last: r.createdAt };
      g.rows.push(r);
      if (r.userName && !g.people.includes(r.userName)) g.people.push(r.userName);
      const page = pageLabel(r.path);
      if (!g.pages.includes(page)) g.pages.push(page);
      if (r.createdAt < g.first) g.first = r.createdAt;
      if (r.createdAt > g.last) g.last = r.createdAt;
      map.set(key, g);
    }
    const q = search.trim().toLowerCase();
    return [...map.values()]
      .filter((g) => !kind || g.kind === kind)
      .filter((g) => !q || `${g.message} ${g.people.join(" ")} ${g.pages.join(" ")}`.toLowerCase().includes(q))
      .sort((a, b) => b.last.localeCompare(a.last));
  }, [rows, kind, search]);

  const counts = useMemo(() => {
    const c: Record<string, number> = {};
    for (const r of rows) c[r.kind] = (c[r.kind] ?? 0) + 1;
    return c;
  }, [rows]);

  const sendToList = async (g: Group) => {
    if (!uid) return;
    setSending(g.key);
    setNotice(null);
    try {
      const ids = await getMyProfileAndCompanyIds(uid);
      if (!ids?.companyId) throw new Error("Couldn't find your company.");
      const sample = g.rows[0];
      await addErrorImprovement(
        randomUuid(),
        {
          kind: "error",
          area: g.pages.slice(0, 3).join(", "),
          title: `${KIND_LABEL[g.kind]}: ${g.message}`.slice(0, 200),
          details: [
            `From Screen Errors: ${g.rows.length} time(s), ${when(g.first)} – ${when(g.last)}.`,
            `Who: ${g.people.join(", ") || "—"}`,
            `Pages: ${g.pages.join(", ")}`,
            sample.details ? `\nDetails:\n${sample.details.slice(0, 1500)}` : "",
          ].filter(Boolean).join("\n"),
          assignedTo: null,
          assignedToName: null,
          attachments: [],
        },
        { companyId: ids.companyId, profileId: ids.profileId ?? null, name: displayName || "Admin" },
      );
      setSent((prev) => new Set(prev).add(g.key));
      setNotice("Added to Admin → Errors & Improvements.");
    } catch (err) {
      setNotice(`Couldn't add it: ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setSending(null);
    }
  };

  if (!allowed) {
    return (
      <main className="max-w-6xl mx-auto w-full px-4 sm:px-6 py-8">
        <p className="mt-1 text-sm text-slate-400">Screen Errors is only available to Admin and up.</p>
      </main>
    );
  }

  return (
    <main className="max-w-6xl mx-auto w-full px-4 sm:px-6 py-8 space-y-5">
      <div className="flex flex-wrap items-center gap-3">
        <button
          type="button"
          onClick={() => navigate({ to: "/m/$module", params: { module: "server-status" } })}
          className="inline-flex h-8 w-8 items-center justify-center rounded-lg border border-white/15 bg-white/5 text-slate-300 hover:text-white"
          aria-label="Back to AHS Server Status"
        >
          <ChevronLeft className="h-4 w-4" />
        </button>
        <div className="flex-1 min-w-[220px]">
          <h1 className="flex items-center gap-2 text-xl font-bold text-white">
            <Bug className="h-5 w-5 text-rose-400" /> Screen Errors
          </h1>
          <p className="text-sm text-slate-400">What went wrong on people's screens — page crashes, saves or loads that were refused, red error messages. Recorded quietly; kept 30 days.</p>
        </div>
        <button type="button" onClick={() => setReloadKey((k) => k + 1)} className="inline-flex items-center gap-1.5 rounded-lg border border-white/10 px-3 py-1.5 text-xs text-slate-300 hover:bg-white/5">
          <RefreshCw className={`h-3.5 w-3.5 ${loading ? "animate-spin" : ""}`} /> Refresh
        </button>
      </div>

      <div className="flex flex-wrap items-center gap-2">
        {PERIODS.map((p) => (
          <button
            key={p.key}
            type="button"
            onClick={() => setPeriod(p.key)}
            className={`rounded-lg border px-3 py-1.5 text-xs ${period === p.key ? "border-blue-500/50 bg-blue-500/15 text-blue-200" : "border-white/10 text-slate-300 hover:bg-white/5"}`}
          >
            {p.label}
          </button>
        ))}
        <span className="mx-1 h-5 w-px bg-white/10" aria-hidden />
        <button type="button" onClick={() => setKind("")} className={`rounded-lg border px-3 py-1.5 text-xs ${kind === "" ? "border-blue-500/50 bg-blue-500/15 text-blue-200" : "border-white/10 text-slate-300 hover:bg-white/5"}`}>
          All ({rows.length})
        </button>
        {(Object.keys(KIND_LABEL) as Kind[]).map((k) => (
          <button
            key={k}
            type="button"
            onClick={() => setKind(k)}
            className={`rounded-lg border px-3 py-1.5 text-xs ${kind === k ? "border-blue-500/50 bg-blue-500/15 text-blue-200" : "border-white/10 text-slate-300 hover:bg-white/5"}`}
          >
            {KIND_LABEL[k]} ({counts[k] ?? 0})
          </button>
        ))}
        <label className="relative ml-auto">
          <Search className="pointer-events-none absolute left-2 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-slate-500" />
          <input value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Search message, person, page" className="glass-input w-64 rounded-lg py-1.5 pl-7 pr-2 text-xs" />
        </label>
      </div>

      {error && <p className="rounded-md border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-sm text-amber-200">{error}</p>}
      {notice && <p className="rounded-md border border-emerald-500/30 bg-emerald-500/10 px-3 py-2 text-xs text-emerald-200">{notice}</p>}

      {loading && rows.length === 0 ? (
        <p className="text-sm text-slate-400">Loading…</p>
      ) : groups.length === 0 && !error ? (
        <p className="rounded-lg border border-white/10 bg-white/[0.03] px-4 py-8 text-center text-sm text-emerald-300">No errors in this period.</p>
      ) : (
        <div className="overflow-x-auto rounded-lg border border-white/10">
          <table className="w-full text-sm">
            <thead>
              <tr className="border-b border-white/10 bg-white/[0.03] text-left text-[11px] uppercase tracking-wide text-slate-400">
                <th className="px-3 py-2">Error</th>
                <th className="px-3 py-2 text-right">Times</th>
                <th className="px-3 py-2">Who</th>
                <th className="px-3 py-2">Last seen</th>
                <th className="px-3 py-2"></th>
              </tr>
            </thead>
            <tbody>
              {groups.map((g) => (
                <Fragment key={g.key}>
                  <tr className="border-b border-white/5 align-top hover:bg-white/[0.02]">
                    <td className="px-3 py-2">
                      <button type="button" onClick={() => setOpen(open === g.key ? null : g.key)} className="flex items-start gap-1.5 text-left">
                        {open === g.key ? <ChevronDown className="mt-0.5 h-3.5 w-3.5 shrink-0 text-slate-400" /> : <ChevronRight className="mt-0.5 h-3.5 w-3.5 shrink-0 text-slate-400" />}
                        <span>
                          <span className={`mr-1.5 inline-block rounded border px-1.5 py-0.5 text-[10px] font-semibold ${KIND_CLASS[g.kind]}`}>{KIND_LABEL[g.kind]}</span>
                          <span className="break-words text-white">{g.message}</span>
                          <span className="mt-0.5 block text-[11px] text-slate-500">{g.pages.slice(0, 3).join(" · ")}{g.pages.length > 3 ? ` +${g.pages.length - 3} more` : ""}</span>
                        </span>
                      </button>
                    </td>
                    <td className="px-3 py-2 text-right tabular-nums text-slate-200">{g.rows.length}</td>
                    <td className="px-3 py-2 text-xs text-slate-300">{g.people.slice(0, 3).join(", ") || "—"}{g.people.length > 3 ? ` +${g.people.length - 3}` : ""}</td>
                    <td className="px-3 py-2 whitespace-nowrap text-xs text-slate-300">{when(g.last)}</td>
                    <td className="px-3 py-2 text-right">
                      {sent.has(g.key) ? (
                        <span className="inline-flex items-center gap-1 text-[11px] text-emerald-300"><Check className="h-3 w-3" /> Added</span>
                      ) : (
                        <button
                          type="button"
                          disabled={sending === g.key}
                          onClick={() => void sendToList(g)}
                          title="Add this to Admin → Errors & Improvements as an Error to fix"
                          className="inline-flex items-center gap-1 whitespace-nowrap rounded-md border border-white/15 px-2 py-1 text-[11px] text-slate-200 hover:bg-white/10 disabled:opacity-40"
                        >
                          <Plus className="h-3 w-3" /> Errors & Improvements
                        </button>
                      )}
                    </td>
                  </tr>
                  {open === g.key && (
                    <tr className="border-b border-white/5 bg-slate-950/40">
                      <td colSpan={5} className="px-3 py-2">
                        <ul className="max-h-80 space-y-2 overflow-y-auto text-xs">
                          {g.rows.slice(0, 50).map((r) => (
                            <li key={r.id} className="rounded border border-white/5 px-2 py-1.5">
                              <div className="flex flex-wrap gap-x-3 text-slate-300">
                                <span>{when(r.createdAt)}</span>
                                <span className="text-white">{r.userName || "—"}</span>
                                <span>{pageLabel(r.path)}</span>
                                <span className="text-slate-500">{r.device || ""}</span>
                              </div>
                              {r.details && <pre className="mt-1 max-h-32 overflow-auto whitespace-pre-wrap break-all text-[10px] text-slate-500">{r.details}</pre>}
                            </li>
                          ))}
                          {g.rows.length > 50 && <li className="text-slate-500">+{g.rows.length - 50} more</li>}
                        </ul>
                      </td>
                    </tr>
                  )}
                </Fragment>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </main>
  );
}
