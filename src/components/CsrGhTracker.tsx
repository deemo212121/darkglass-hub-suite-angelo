/**
 * GH Tracker — replaces CSR Self Service (CsrSelfServiceTally.tsx, deleted).
 * A real per-CSR log of phone numbers called/attempted for the day, instead
 * of a blunt "+1" counter. GH on the Daily Report (CSRTeamDailyReport.tsx)
 * is now just how many numbers a CSR logged that day (see
 * getGhCountsByProfileForRange, csrGhTracker.ts) — no separate stored total.
 *
 * Two views, gated by isCsrManagerRole (roleLabels.ts — CSR_MANAGER only,
 * deliberately NOT CSR_TEAM_LEADER, same narrower tier that function uses
 * elsewhere):
 *   - CSR_MANAGER sees every CSR's numbers for the picked date, one column
 *     per agent, matching the reference spreadsheet layout exactly.
 *   - Everyone else (CSR_AGENT/CSR_TEAM_LEADER) sees only their own list for
 *     today — add a number (+ optional note), edit or delete it same-day.
 *     migration 0317's RLS enforces this at the row level too, not just in
 *     this component, since this page is opened directly by individual
 *     agents rather than gated behind a manager-only page.
 *
 * Duplicates (numbers compared digits-only — normalizeGhPhone) are flagged,
 * never blocked or dropped — they still count toward GH. The agent sees a
 * warning while typing a number already logged today and a "Duplicate" tag
 * on repeats; the manager view flags a number one CSR logged more than once
 * (red) and a number several CSRs logged the same day (amber).
 */
import { useCallback, useEffect, useMemo, useState } from "react";
import { useNavigate } from "@tanstack/react-router";
import { useSmartBack } from "@/hooks/useSmartBack";
import { AlertTriangle, ChevronLeft, ChevronRight, ChevronLeft as ChevronLeftNav, Loader2, Phone, Plus, Search, Trash2, X } from "lucide-react";
import { toast } from "sonner";
import type { ModuleDef, SubModuleDef } from "@/lib/modules";
import { useAuth } from "@/lib/auth";
import { isCsrManagerRole } from "@/lib/roleLabels";
import { getMyProfileId, getCompanyUsers, type ProfileRow } from "@/lib/supabase/users";
import {
  getMyGhTrackerEntries,
  getCompanyGhTrackerEntries,
  addGhTrackerEntry,
  updateGhTrackerEntry,
  deleteGhTrackerEntry,
  normalizeGhPhone,
  type CsrGhTrackerEntry,
} from "@/lib/supabase/csrGhTracker";
import { todayIso } from "@/components/CSRTeamDailyReport";
import { addDaysISO } from "@/lib/localDate";
import { getServerNow } from "@/lib/serverTime";

interface Props { mod: ModuleDef; sub: SubModuleDef; }

const phoneKey = (phone: string) => normalizeGhPhone(phone) || phone.trim().toLowerCase();
const timeOf = (iso: string) => {
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? "" : d.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
};
const ordinal = (n: number) => (n === 2 ? "2nd" : n === 3 ? "3rd" : `${n}th`);

/**
 * "Today" (Central) from the server's clock, not the computer's. Some CSR
 * PCs show Central wall time with the Philippine time zone setting, which
 * puts the real clock 13 hours behind: numbers logged before 1 PM Central
 * were filed under the previous day, and after logging back in the list
 * looked empty. The offset is measured on load and again whenever the tab
 * regains focus; if the server can't be reached it falls back to the
 * computer's clock so logging still works. `ready` is false until the
 * first measurement is in.
 */
function useServerToday(): { ready: boolean; today: () => string } {
  const [offsetMs, setOffsetMs] = useState<number | null>(null);
  const [, setTick] = useState(0);
  useEffect(() => {
    let cancelled = false;
    const measure = () => {
      getServerNow()
        .then((d) => { if (!cancelled) setOffsetMs(d.getTime() - Date.now()); })
        .catch(() => { if (!cancelled) setOffsetMs((o) => o ?? 0); });
    };
    measure();
    window.addEventListener("focus", measure);
    // Re-render every minute so the date rolls over at midnight on a page left open.
    const timer = window.setInterval(() => setTick((t) => t + 1), 60_000);
    return () => { cancelled = true; window.removeEventListener("focus", measure); window.clearInterval(timer); };
  }, []);
  return { ready: offsetMs !== null, today: () => todayIso(new Date(Date.now() + (offsetMs ?? 0))) };
}


function AgentView({ mod, sub, profileId, embedded = false }: { mod: ModuleDef; sub: SubModuleDef; profileId: string; embedded?: boolean }) {
  const navigate = useNavigate();
  const goBack = useSmartBack(() => navigate({ to: "/m/$module", params: { module: mod.slug } }));
  const clock = useServerToday();
  const today = clock.today();
  const [entries, setEntries] = useState<CsrGhTrackerEntry[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [phone, setPhone] = useState("");
  const [note, setNote] = useState("");
  const [adding, setAdding] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editPhone, setEditPhone] = useState("");
  const [editNote, setEditNote] = useState("");
  const [busyId, setBusyId] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      setEntries(await getMyGhTrackerEntries(profileId, today));
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to load your GH Tracker for today.");
    } finally {
      setLoading(false);
    }
  }, [profileId, today]);

  // Wait for the server clock so the first load is already the right day.
  useEffect(() => { if (clock.ready) void load(); }, [load, clock.ready]);

  // How many times each number appears in today's list (2+ = duplicate).
  const keyCounts = useMemo(() => {
    const m = new Map<string, number>();
    for (const e of entries) m.set(phoneKey(e.phoneNumber), (m.get(phoneKey(e.phoneNumber)) ?? 0) + 1);
    return m;
  }, [entries]);
  const typedIsDuplicate = phone.trim() !== "" && (keyCounts.get(phoneKey(phone)) ?? 0) > 0;
  const typedEarlier = useMemo(
    () => (typedIsDuplicate ? entries.filter((e) => phoneKey(e.phoneNumber) === phoneKey(phone)) : []),
    [typedIsDuplicate, entries, phone]
  );
  // Which call this entry is for its number today (1 = first, 2 = 2nd …), by list order.
  const callNo = useMemo(() => {
    const seen = new Map<string, number>();
    const m = new Map<string, number>();
    for (const e of entries) {
      const k = phoneKey(e.phoneNumber);
      const n = (seen.get(k) ?? 0) + 1;
      seen.set(k, n);
      m.set(e.id, n);
    }
    return m;
  }, [entries]);

  const handleAdd = async () => {
    const trimmed = phone.trim();
    if (!trimmed) return;
    setAdding(true);
    setError(null);
    try {
      // The date at the moment of adding (server clock), not when the page last drew.
      const entryDate = clock.today();
      const created = await addGhTrackerEntry(profileId, entryDate, trimmed, note.trim() || null);
      if (entryDate === today) setEntries((prev) => [...prev, created]);
      else void load();
      if (typedIsDuplicate) toast.warning(`Added — you already logged ${trimmed} today, so it shows as a repeat (call back).`);
      setPhone("");
      setNote("");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to add.");
    } finally {
      setAdding(false);
    }
  };

  const startEdit = (e: CsrGhTrackerEntry) => {
    setEditingId(e.id);
    setEditPhone(e.phoneNumber);
    setEditNote(e.note ?? "");
  };

  const saveEdit = async (id: string) => {
    const trimmed = editPhone.trim();
    if (!trimmed) return;
    setBusyId(id);
    setError(null);
    try {
      await updateGhTrackerEntry(id, { phoneNumber: trimmed, note: editNote.trim() || null });
      setEntries((prev) => prev.map((e) => (e.id === id ? { ...e, phoneNumber: trimmed, note: editNote.trim() || null } : e)));
      setEditingId(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to save.");
    } finally {
      setBusyId(null);
    }
  };

  const handleDelete = async (id: string) => {
    setBusyId(id);
    try {
      await deleteGhTrackerEntry(id);
      setEntries((prev) => prev.filter((e) => e.id !== id));
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to remove.");
    } finally {
      setBusyId(null);
    }
  };

  return (
    <main className={embedded ? "max-w-160 mx-auto" :"max-w-160 mx-auto px-4 py-6"}>
      {!embedded && (
        <div className="flex items-center gap-3 mb-1">
          <button type="button" onClick={goBack} className="btn"><ChevronLeft className="h-4 w-4" /></button>
          <h1 className="text-xl font-bold">GH Tracker</h1>
        </div>
      )}
      <p className={`text-sm text-muted-foreground mb-5 ${embedded ? "" : "ml-[52px]"}`}>
        Log the numbers you've called or attempted to reach today ({today}). Your GH count on the Daily Report is however many you log here.
      </p>

      {error && (
        <div className="panel mb-4 border-red-500/30 bg-red-500/5 text-sm text-red-300 px-4 py-3">{error}</div>
      )}

      <div className="panel p-4 mb-5">
        <div className="flex flex-col sm:flex-row gap-2">
          <input
            type="tel"
            value={phone}
            onChange={(e) => setPhone(e.target.value)}
            onKeyDown={(e) => { if (e.key === "Enter") void handleAdd(); }}
            placeholder="Phone number"
            className={`glass-input flex-1 ${typedIsDuplicate ? "border-amber-500 ring-1 ring-amber-500/60" : ""}`}
          />
          <input
            type="text"
            value={note}
            onChange={(e) => setNote(e.target.value)}
            onKeyDown={(e) => { if (e.key === "Enter") void handleAdd(); }}
            placeholder="Note (optional)"
            className="glass-input flex-1"
          />
          <button
            type="button"
            disabled={adding || !phone.trim()}
            onClick={() => void handleAdd()}
            className="btn btn-primary inline-flex items-center justify-center gap-1.5 disabled:opacity-50 px-4"
          >
            {adding ? <Loader2 className="h-4 w-4 animate-spin" /> : <Plus className="h-4 w-4" />} {typedIsDuplicate ? "Add call back" : "Add"}
          </button>
        </div>
        {typedIsDuplicate && (
          <div className="mt-3 rounded-md border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-sm text-amber-200 flex items-start gap-2">
            <AlertTriangle className="h-4 w-4 mt-0.5 shrink-0 text-amber-400" />
            <div>
              <div className="font-semibold">
                You already logged this number today{" "}
                {typedEarlier.length === 1 ? "" : `(${typedEarlier.length} times) `}
                at {typedEarlier.map((e) => timeOf(e.createdAt)).filter(Boolean).join(", ")}.
              </div>
              <div className="text-xs text-amber-200/80">
                If this is a call back, add it — it shows as a repeat and your manager sees it flagged. If not, clear the box.
              </div>
            </div>
          </div>
        )}
      </div>

      <div className="panel p-0 overflow-hidden">
        <div className="px-4 py-2.5 border-b border-white/10 bg-white/5 flex items-center justify-between">
          <h2 className="text-sm font-semibold">Today's Numbers</h2>
          <span className="text-xs text-muted-foreground">
            {entries.length} logged
            {entries.length > keyCounts.size && (
              <span className="ml-1.5 rounded bg-amber-500/15 px-1.5 py-0.5 font-semibold text-amber-400">
                {entries.length - keyCounts.size} repeat{entries.length - keyCounts.size === 1 ? "" : "s"}
              </span>
            )}
          </span>
        </div>
        {loading ? (
          <div className="px-4 py-10 text-center text-muted-foreground text-sm"><Loader2 className="h-4 w-4 animate-spin inline mr-2" />Loading…</div>
        ) : entries.length === 0 ? (
          <div className="px-4 py-10 text-center text-muted-foreground text-sm">No numbers logged yet today.</div>
        ) : (
          <ul className="divide-y divide-white/5">
            {entries.map((e) => (
              <li key={e.id} className={`px-4 py-2.5 flex items-center gap-3 ${(keyCounts.get(phoneKey(e.phoneNumber)) ?? 0) > 1 ? "bg-amber-500/5" : ""}`}>
                <Phone className="h-3.5 w-3.5 text-muted-foreground shrink-0" />
                {editingId === e.id ? (
                  <>
                    <input value={editPhone} onChange={(ev) => setEditPhone(ev.target.value)} className="glass-input flex-1 text-sm py-1" />
                    <input value={editNote} onChange={(ev) => setEditNote(ev.target.value)} placeholder="Note" className="glass-input flex-1 text-sm py-1" />
                    <button type="button" disabled={busyId === e.id} onClick={() => void saveEdit(e.id)} className="btn text-xs px-2 py-1">Save</button>
                    <button type="button" onClick={() => setEditingId(null)} className="btn text-xs px-2 py-1">Cancel</button>
                  </>
                ) : (
                  <>
                    <span className="flex-1 text-sm">
                      {e.phoneNumber}
                      {(keyCounts.get(phoneKey(e.phoneNumber)) ?? 0) > 1 && (
                        (callNo.get(e.id) ?? 1) > 1 ? (
                          <span className="ml-2 rounded bg-amber-500/15 px-1.5 py-0.5 text-[10px] font-semibold text-amber-400" title="Same number logged earlier today">
                            Repeat · {ordinal(callNo.get(e.id) ?? 2)} call
                          </span>
                        ) : (
                          <span className="ml-2 rounded bg-white/10 px-1.5 py-0.5 text-[10px] font-semibold text-muted-foreground" title="This number was logged again later today">
                            Logged {keyCounts.get(phoneKey(e.phoneNumber))}×
                          </span>
                        )
                      )}
                      <span className="ml-2 text-[11px] text-muted-foreground/70">{timeOf(e.createdAt)}</span>
                      {e.note && <span className="text-muted-foreground ml-2 text-xs">— {e.note}</span>}
                    </span>
                    <button type="button" onClick={() => startEdit(e)} className="text-xs text-blue-400 hover:text-blue-300">Edit</button>
                    <button type="button" disabled={busyId === e.id} onClick={() => void handleDelete(e.id)} className="text-red-400 hover:text-red-300 p-1" title="Remove">
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                  </>
                )}
              </li>
            ))}
          </ul>
        )}
      </div>
    </main>
  );
}

function ManagerView({ mod, sub, myProfileId, resolving }: { mod: ModuleDef; sub: SubModuleDef; myProfileId: string | null; resolving: boolean }) {
  // "all" = every CSR's numbers (monitoring); "mine" = the manager logs their own numbers, same as a CSR.
  const [tab, setTab] = useState<"all" | "mine">(() => {
    try { return sessionStorage.getItem("gh-tracker:tab") === "mine" ? "mine" : "all"; } catch { return "all"; }
  });
  const pickTab = (t: "all" | "mine") => {
    setTab(t);
    try { sessionStorage.setItem("gh-tracker:tab", t); } catch { /* ignore */ }
    if (t === "all") void load();
  };
  const navigate = useNavigate();
  const goBack = useSmartBack(() => navigate({ to: "/m/$module", params: { module: mod.slug } }));
  const clock = useServerToday();
  const [date, setDate] = useState(todayIso());
  // Once the server clock is in, open on the server's "today" (unless the
  // manager already picked a date).
  const [datePicked, setDatePicked] = useState(false);
  useEffect(() => { if (clock.ready && !datePicked) setDate(clock.today()); }, [clock.ready]); // eslint-disable-line react-hooks/exhaustive-deps
  const [profiles, setProfiles] = useState<ProfileRow[]>([]);
  const [entries, setEntries] = useState<CsrGhTrackerEntry[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [search, setSearch] = useState("");

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [allProfiles, dayEntries] = await Promise.all([
        getCompanyUsers(),
        getCompanyGhTrackerEntries(date, date),
      ]);
      setProfiles(allProfiles);
      setEntries(dayEntries);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to load the GH Tracker.");
    } finally {
      setLoading(false);
    }
  }, [date]);

  useEffect(() => { void load(); }, [load]);

  const profileById = useMemo(() => new Map(profiles.map((p) => [p.id, p])), [profiles]);

  // One column per CSR who actually logged something this day — sorted by
  // first name, matching the reference sheet's plain alphabetical columns.
  const columns = useMemo(() => {
    const byProfile = new Map<string, CsrGhTrackerEntry[]>();
    for (const e of entries) {
      const arr = byProfile.get(e.profileId) ?? [];
      arr.push(e);
      byProfile.set(e.profileId, arr);
    }
    return Array.from(byProfile.entries())
      .map(([profileId, rows]) => ({
        profileId,
        name: profileById.get(profileId)?.display_name || profileById.get(profileId)?.username || profileById.get(profileId)?.email || "Unknown",
        rows,
      }))
      .sort((a, b) => a.name.localeCompare(b.name));
  }, [entries, profileById]);

  // Search: a number (3+ digits, any format), a note word, or a CSR's name.
  const q = search.trim().toLowerCase();
  const qDigits = q.replace(/\D/g, "");
  const shownColumns = useMemo(() => {
    if (!q) return columns;
    return columns
      .map((c) => {
        if (c.name.toLowerCase().includes(q)) return c;
        const rows = c.rows.filter((r) =>
          (qDigits.length >= 3 && phoneKey(r.phoneNumber).includes(qDigits)) ||
          r.phoneNumber.toLowerCase().includes(q) ||
          (r.note ?? "").toLowerCase().includes(q)
        );
        return { ...c, rows };
      })
      .filter((c) => c.rows.length > 0);
  }, [columns, q, qDigits]);
  const matchCount = shownColumns.reduce((n, c) => n + c.rows.length, 0);
  const maxRows = shownColumns.reduce((m, c) => Math.max(m, c.rows.length), 0);

  // Duplicate detection for the day: per CSR (same number logged twice by
  // one person) and across CSRs (same number logged by several people).
  const dupes = useMemo(() => {
    const perAgent = new Map<string, number>(); // `${profileId}|${key}` → count
    const agentsByKey = new Map<string, Set<string>>();
    for (const e of entries) {
      const k = phoneKey(e.phoneNumber);
      perAgent.set(`${e.profileId}|${k}`, (perAgent.get(`${e.profileId}|${k}`) ?? 0) + 1);
      if (!agentsByKey.has(k)) agentsByKey.set(k, new Set());
      agentsByKey.get(k)!.add(e.profileId);
    }
    let repeatEntries = 0;
    for (const n of perAgent.values()) if (n > 1) repeatEntries += n - 1;
    let sharedNumbers = 0;
    for (const set of agentsByKey.values()) if (set.size > 1) sharedNumbers++;
    return { perAgent, agentsByKey, repeatEntries, sharedNumbers };
  }, [entries]);

  return (
    <main className="w-full px-6 py-4">
      <div className="flex flex-wrap items-center gap-3 mb-1">
        <button type="button" onClick={goBack} className="btn"><ChevronLeft className="h-4 w-4" /></button>
        <h1 className="text-xl font-bold">GH Tracker</h1>
        {tab === "all" && <div className="ml-auto flex items-center gap-2">
          <button type="button" onClick={() => { setDatePicked(true); setDate((d) => addDaysISO(d, -1)); }} className="btn" title="Previous day">
            <ChevronLeftNav className="h-4 w-4" />
          </button>
          <input type="date" value={date} onChange={(e) => { setDatePicked(true); setDate(e.target.value); }} className="glass-input text-sm py-1.5 px-2 rounded-md" />
          <button type="button" onClick={() => { setDatePicked(true); setDate((d) => addDaysISO(d, 1)); }} className="btn" title="Next day">
            <ChevronRight className="h-4 w-4" />
          </button>
          <button type="button" onClick={() => setDate(clock.today())} className="btn text-sm">Today</button>
        </div>}
      </div>
      {tab === "all" && <div className="mb-3 ml-[52px] flex flex-wrap items-center gap-3 text-xs">
        <span className="text-sm text-muted-foreground">Every CSR&apos;s logged numbers for {date}, read-only here.</span>
      {!loading && (dupes.repeatEntries > 0 || dupes.sharedNumbers > 0) && (
        <>
          <AlertTriangle className="h-4 w-4 text-amber-400" />
          {dupes.repeatEntries > 0 && (
            <span className="rounded bg-red-500/15 px-2 py-0.5 font-semibold text-red-400">
              {dupes.repeatEntries} repeated entr{dupes.repeatEntries === 1 ? "y" : "ies"} (same CSR, same number)
            </span>
          )}
          {dupes.sharedNumbers > 0 && (
            <span className="rounded bg-amber-500/15 px-2 py-0.5 font-semibold text-amber-400">
              {dupes.sharedNumbers} number{dupes.sharedNumbers === 1 ? "" : "s"} logged by more than one CSR
            </span>
          )}
        </>
      )}
      </div>}

      <div className="mb-3 mt-3 flex flex-wrap items-center gap-3">
        <div className="inline-flex rounded-md border border-white/10 bg-white/5 p-0.5 text-sm">
          {([["all", "All CSRs"], ["mine", "My Numbers"]] as const).map(([k, label]) => (
            <button
              key={k}
              type="button"
              onClick={() => pickTab(k)}
              className={`px-3 py-1 rounded ${tab === k ? "bg-blue-600 text-white font-semibold" : "text-muted-foreground hover:text-foreground"}`}
            >
              {label}
            </button>
          ))}
        </div>
        {tab === "all" && (
          <>
            <div className="relative w-full sm:w-80">
              <Search className="h-4 w-4 text-muted-foreground absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
              <input
                type="text"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Search number, note or CSR"
                className="glass-input w-full text-sm py-1.5 pl-8 pr-8 rounded-md"
              />
              {search && (
                <button type="button" onClick={() => setSearch("")} className="absolute right-2 top-1/2 -translate-y-1/2 text-muted-foreground hover:text-foreground" title="Clear search">
                  <X className="h-4 w-4" />
                </button>
              )}
            </div>
            {q && !loading && (
              <span className="text-xs text-muted-foreground">
                {matchCount} match{matchCount === 1 ? "" : "es"}{shownColumns.length > 0 ? ` · ${shownColumns.map((c) => `${c.name} (${c.rows.length})`).join(", ")}` : ""}
              </span>
            )}
          </>
        )}
      </div>

      {tab === "mine" ? (
        myProfileId ? (
          <AgentView mod={mod} sub={sub} profileId={myProfileId} embedded />
        ) : (
          <div className="px-4 py-12 text-center text-muted-foreground text-sm">
            {resolving ? <><Loader2 className="h-4 w-4 animate-spin inline mr-2" />Loading…</> : "Couldn't find your profile — try reloading."}
          </div>
        )
      ) : (<>
      {error && (
        <div className="panel mb-4 border-red-500/30 bg-red-500/5 text-sm text-red-300 px-4 py-3">{error}</div>
      )}

      <div className="panel p-0 overflow-hidden">
        {loading ? (
          <div className="px-4 py-12 text-center text-muted-foreground text-sm"><Loader2 className="h-4 w-4 animate-spin inline mr-2" />Loading…</div>
        ) : columns.length === 0 ? (
          <div className="px-4 py-12 text-center text-muted-foreground text-sm">No numbers logged by anyone for this date yet.</div>
        ) : shownColumns.length === 0 ? (
          <div className="px-4 py-12 text-center text-muted-foreground text-sm">Nothing matches "{search.trim()}" on {date}.</div>
        ) : (
          <div className="overflow-auto max-h-[calc(100vh-220px)]">
            <table className="w-full text-sm border-collapse">
              <thead className="sticky top-0 z-10">
                <tr className="divide-x divide-white/10">
                  {shownColumns.map((c) => (
                    <th key={c.profileId} className="px-3 py-2 bg-blue-950 text-blue-100 font-semibold text-left whitespace-nowrap sticky top-0 min-w-[200px] border-b border-blue-500/30">
                      {c.name}{" "}
                      <span className="font-normal text-blue-200/70">
                        ({c.rows.length})
                      </span>
                      {!q && c.rows.length > new Set(c.rows.map((r) => phoneKey(r.phoneNumber))).size && (
                        <span className="ml-1.5 rounded bg-red-500/20 px-1.5 py-0.5 text-[11px] font-semibold text-red-300">
                          {c.rows.length - new Set(c.rows.map((r) => phoneKey(r.phoneNumber))).size} dup
                        </span>
                      )}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {Array.from({ length: maxRows }, (_, i) => (
                  <tr key={i} className="divide-x divide-white/10 odd:bg-blue-500/5">
                    {shownColumns.map((c) => {
                      const row = c.rows[i];
                      const k = row ? phoneKey(row.phoneNumber) : "";
                      const repeated = row ? (dupes.perAgent.get(`${c.profileId}|${k}`) ?? 0) > 1 : false;
                      const others = row ? Array.from(dupes.agentsByKey.get(k) ?? []).filter((id) => id !== c.profileId) : [];
                      const otherNames = others.map((id) => profileById.get(id)?.display_name || profileById.get(id)?.email || "another CSR");
                      return (
                        <td
                          key={c.profileId}
                          className={`px-3 py-1.5 whitespace-nowrap ${repeated ? "bg-red-500/15 text-red-300" : others.length ? "bg-amber-500/15 text-amber-200" : ""}`}
                          title={repeated ? `Logged more than once by ${c.name}` : others.length ? `Also logged by ${otherNames.join(", ")}` : undefined}
                        >
                          {row ? (
                            <>
                              {row.phoneNumber}
                              {row.note && <span className="text-muted-foreground text-xs ml-1.5">- {row.note}</span>}
                            </>
                          ) : ""}
                        </td>
                      );
                    })}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
      </>)}
    </main>
  );
}

export function CsrGhTracker({ mod, sub }: Props) {
  const { ready, uid, role, extraRoles } = useAuth();
  const [myProfileId, setMyProfileId] = useState<string | null>(null);
  const [resolving, setResolving] = useState(true);

  useEffect(() => {
    if (!ready || !uid) return;
    getMyProfileId(uid)
      .then(setMyProfileId)
      .finally(() => setResolving(false));
  }, [ready, uid]);

  if (isCsrManagerRole(role, extraRoles)) {
    return <ManagerView mod={mod} sub={sub} myProfileId={myProfileId} resolving={!ready || resolving} />;
  }

  if (!ready || resolving) {
    return (
      <div className="min-h-screen flex items-center justify-center text-muted-foreground text-sm">
        <Loader2 className="h-4 w-4 animate-spin mr-2" /> Loading…
      </div>
    );
  }
  if (!myProfileId) {
    return (
      <div className="min-h-screen flex items-center justify-center text-muted-foreground text-sm">
        Couldn't resolve your profile — try reloading.
      </div>
    );
  }
  return <AgentView mod={mod} sub={sub} profileId={myProfileId} />;
}
