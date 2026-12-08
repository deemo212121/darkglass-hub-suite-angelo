/**
 * Admin → Notification Organizer.
 *
 * Overview — health checks over the delivery log and routing.
 * Registry — every notification / alert in AHS (src/lib/notificationRegistry.ts):
 *            what fires it, who gets it, how, and known problems.
 * Routing  — roles / extra people / opt-outs for role-based alerts, with an
 *            audit trail (NotificationRoutingTab.tsx).
 * Logs     — every logged notification (migrations 0503 / 0504) with filters.
 *
 * The only things this page sends are TEST notifications to the signed-in
 * admin's own bell. It never edits or deletes a notification.
 */
import { Fragment, useEffect, useMemo, useState } from "react";
import { useNavigate } from "@tanstack/react-router";
import * as XLSX from "xlsx";
import { AlertTriangle, BellRing, ChevronDown, ChevronLeft, ChevronRight, Download, Info, RefreshCw, Search, Send, ShieldAlert } from "lucide-react";
import { RoutingTab, loadRoutingData, routedFor, useSendTestToMe, type RoutingData } from "@/components/NotificationRoutingTab";
import { NOTIFICATION_TRIGGERS } from "@/lib/supabase/notificationRoleGates";
import { useSmartBack } from "@/hooks/useSmartBack";
import { BrandedLoader } from "@/components/BrandedLoader";
import type { ModuleDef, SubModuleDef } from "@/lib/modules";
import { usePersistedTab } from "@/lib/usePersistedTab";
import { getCompanyUsers, type ProfileRow } from "@/lib/supabase/users";
import { fetchNotificationLog, type LogChannel, type LogStatus, type NotificationLogRow } from "@/lib/supabase/notificationLog";
import {
  CHANNEL_LABEL,
  ISSUE_LABEL,
  NOTIFICATION_REGISTRY,
  classifyLog,
  type NotifChannel,
  type NotificationEvent,
} from "@/lib/notificationRegistry";

type Tab = "overview" | "registry" | "routing" | "logs";
const TABS: Tab[] = ["overview", "registry", "routing", "logs"];
const RANGES = [7, 30, 90] as const;

const STATUS_STYLE: Record<LogStatus, string> = {
  generated: "bg-white/10 text-muted-foreground",
  queued: "bg-sky-500/15 text-sky-300",
  sent: "bg-emerald-500/15 text-emerald-300",
  delivered: "bg-emerald-500/20 text-emerald-200",
  read: "bg-indigo-500/20 text-indigo-200",
  failed: "bg-rose-500/20 text-rose-200",
};

const LEVEL_STYLE = {
  critical: "border-rose-500/40 bg-rose-500/10 text-rose-200",
  warning: "border-amber-500/40 bg-amber-500/10 text-amber-200",
  info: "border-white/15 bg-white/5 text-muted-foreground",
} as const;

const isHrUser = (p: ProfileRow | undefined) =>
  !!p && [p.role, ...(p.extra_roles ?? [])].some((r) => ["HR", "HR_MANAGER"].includes(String(r ?? "").toUpperCase()));

interface Classified extends NotificationLogRow {
  event: NotificationEvent | null;
  recipient: ProfileRow | undefined;
}

function fmt(iso: string | null) {
  return iso ? new Date(iso).toLocaleString() : "";
}

export function NotificationOrganizerPage({ mod, sub }: { mod: ModuleDef; sub: SubModuleDef }) {
  const navigate = useNavigate();
  const goBack = useSmartBack(() => navigate({ to: "/m/$module", params: { module: mod.slug } }));
  const [tab, setTab] = usePersistedTab<Tab>("ahs:notification-organizer-tab", TABS, "overview");
  const [days, setDays] = useState<number>(30);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [missingTable, setMissingTable] = useState(false);
  const [rows, setRows] = useState<NotificationLogRow[]>([]);
  const [users, setUsers] = useState<ProfileRow[]>([]);
  const [routing, setRouting] = useState<RoutingData | null>(null);
  const [reload, setReload] = useState(0);
  // Filters a Registry / Overview click can set before jumping to Logs.
  const [logEvent, setLogEvent] = useState("");
  const [routingFocus, setRoutingFocus] = useState<string | null>(null);
  const openRoutingFor = (triggerKey: string) => {
    setRoutingFocus(triggerKey);
    setTab("routing");
  };

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setError(null);
    const since = new Date(Date.now() - days * 86400000).toISOString();
    Promise.all([
      fetchNotificationLog({ since, limit: 5000 }),
      getCompanyUsers().catch(() => [] as ProfileRow[]),
      loadRoutingData().catch(() => null),
    ]).then(([res, us, rt]) => {
      if (cancelled) return;
      setUsers(us);
      setRouting(rt);
      if (res.ok) {
        setRows(res.rows);
        setMissingTable(false);
      } else {
        setRows([]);
        setMissingTable(res.missingTable);
        if (!res.missingTable) setError(res.error);
      }
      setLoading(false);
    });
    return () => { cancelled = true; };
  }, [days, reload]);

  const byId = useMemo(() => new Map(users.map((u) => [u.id, u])), [users]);
  const byUid = useMemo(() => new Map(users.filter((u) => u.firebase_uid).map((u) => [u.firebase_uid, u])), [users]);

  const classified: Classified[] = useMemo(
    () => rows.map((r) => ({
      ...r,
      event: classifyLog(r),
      recipient: r.recipient_id ? byId.get(r.recipient_id) : r.recipient_ref ? byUid.get(r.recipient_ref) : undefined,
    })),
    [rows, byId, byUid]
  );

  const openLogsFor = (eventKey: string) => {
    setLogEvent(eventKey);
    setTab("logs");
  };

  return (
    <div className="min-h-screen flex flex-col">
      <main className="flex-1 max-w-[1600px] mx-auto w-full px-6 py-8">
        <div className="flex items-center gap-3 mb-2">
          <button type="button" onClick={goBack} className="btn hover:bg-white/15"><ChevronLeft className="h-4 w-4" /></button>
          <div className="flex-1">
            <h1 className="text-2xl font-bold">{sub.title}</h1>
            <p className="text-xs text-muted-foreground mt-0.5">
              Every notification and alert in AHS: what fires it, who gets it, and whether it went through. Admin and above only. The only thing it sends is a TEST to your own bell.
            </p>
          </div>
          <div className="flex items-center gap-2">
            <select value={days} onChange={(e) => setDays(Number(e.target.value))} className="glass-input text-sm py-1.5 px-2 rounded-md" title="How far back the log goes">
              {RANGES.map((d) => <option key={d} value={d}>Last {d} days</option>)}
            </select>
            <button type="button" onClick={() => setReload((n) => n + 1)} className="btn text-sm px-3 inline-flex items-center gap-1.5" title="Reload the log">
              <RefreshCw className={`h-3.5 w-3.5 ${loading ? "animate-spin" : ""}`} /> Refresh
            </button>
          </div>
        </div>

        {missingTable && (
          <div className="mt-4 rounded-lg border border-amber-500/40 bg-amber-500/10 px-4 py-3 text-sm text-amber-200 flex gap-2">
            <AlertTriangle className="h-4 w-4 mt-0.5 shrink-0" />
            <span>The delivery log isn't set up yet. Run migrations <b>0503</b> then <b>0504</b> in Supabase. The Registry works without them.</span>
          </div>
        )}
        {error && <div className="mt-4 rounded-lg border border-rose-500/30 bg-rose-500/10 px-3 py-2 text-xs text-rose-300">{error}</div>}

        <div className="flex gap-1 mt-5 mb-6 border-b border-white/10 overflow-x-auto">
          {TABS.map((t) => (
            <button
              key={t}
              type="button"
              onClick={() => setTab(t)}
              className={`px-4 py-2.5 text-sm font-medium border-b-2 -mb-px transition-colors whitespace-nowrap ${tab === t ? "border-primary text-primary" : "border-transparent text-muted-foreground hover:text-foreground"}`}
            >
              {t === "overview" ? "Overview" : t === "registry" ? `Registry (${NOTIFICATION_REGISTRY.length})` : t === "routing" ? "Routing" : `Logs${loading ? "" : ` (${classified.length.toLocaleString()}${rows.length >= 5000 ? "+" : ""})`}`}
            </button>
          ))}
        </div>

        {tab === "registry" ? (
          <RegistryTab rows={classified} loading={loading} onOpenLogs={openLogsFor} routing={routing} users={users} onEditRouting={openRoutingFor} />
        ) : tab === "routing" ? (
          users.length ? <RoutingTab users={users} focusKey={routingFocus} onRoutingChanged={() => void loadRoutingData().then(setRouting).catch(() => undefined)} /> : <div className="panel p-8"><BrandedLoader label="Loading people…" /></div>
        ) : loading ? (
          <div className="panel p-8"><BrandedLoader label="Loading notification log…" /></div>
        ) : tab === "overview" ? (
          <OverviewTab rows={classified.filter((r) => !r.is_test)} days={days} missingTable={missingTable} onOpenLogs={openLogsFor} routing={routing} users={users} onOpenRouting={() => setTab("routing")} />
        ) : (
          <LogsTab rows={classified} users={users} eventFilter={logEvent} setEventFilter={setLogEvent} />
        )}
      </main>
    </div>
  );
}

// ---------------------------------------------------------------- Overview

function OverviewTab({ rows, days, missingTable, onOpenLogs, routing, users, onOpenRouting }: { rows: Classified[]; days: number; missingTable: boolean; onOpenLogs: (k: string) => void; routing: RoutingData | null; users: ProfileRow[]; onOpenRouting: () => void }) {
  const stats = useMemo(() => {
    const failed = rows.filter((r) => r.status === "failed");
    const read = rows.filter((r) => r.status === "read").length;
    const bell = rows.filter((r) => r.channel === "in_app").length;
    const unregistered = rows.filter((r) => !r.event);
    const firebaseHidden = rows.filter((r) => r.channel === "in_app_firebase" && r.status !== "failed" && !isHrUser(r.recipient));
    const inactive = rows.filter((r) => r.recipient && r.recipient.is_active === false);
    const noRecipient = rows.filter((r) => r.channel !== "in_app_firebase" && !r.recipient_id && !r.recipient_ref);
    const unregisteredGroups = new Map<string, number>();
    for (const r of unregistered) {
      const k = (r.sender_name ? `${r.sender_name}: ` : "") + (r.body_preview ?? "").slice(0, 60);
      unregisteredGroups.set(k, (unregisteredGroups.get(k) ?? 0) + 1);
    }
    return { failed, read, bell, unregistered, unregisteredGroups, firebaseHidden, inactive, noRecipient };
  }, [rows]);

  const perModule = useMemo(() => {
    const m = new Map<string, { events: number; sent: number; read: number; failed: number }>();
    for (const e of NOTIFICATION_REGISTRY) {
      const cur = m.get(e.module) ?? { events: 0, sent: 0, read: 0, failed: 0 };
      cur.events++;
      m.set(e.module, cur);
    }
    for (const r of rows) {
      if (!r.event) continue;
      const cur = m.get(r.event.module)!;
      cur.sent++;
      if (r.status === "read") cur.read++;
      if (r.status === "failed") cur.failed++;
    }
    return [...m.entries()].sort((a, b) => b[1].sent - a[1].sent);
  }, [rows]);

  const routingIssues = useMemo(() => {
    if (!routing || users.length === 0) return null;
    const nobody: string[] = [];
    const inactiveExtras: string[] = [];
    for (const t of NOTIFICATION_TRIGGERS) {
      if (routedFor(t.key, routing, users).length === 0) nobody.push(t.label);
      for (const id of routing.extras[t.key] ?? []) {
        const u = users.find((x) => x.id === id);
        if (u && u.is_active === false) inactiveExtras.push(`${u.display_name ?? u.email} (${t.label})`);
      }
    }
    return { nobody, inactiveExtras };
  }, [routing, users]);
  const emailRows = rows.filter((r) => r.channel === "email");
  const emailFailed = emailRows.filter((r) => r.status === "failed").length;

  type Check = { level: "critical" | "warning" | "info" | "ok"; title: string; detail: string; action?: () => void; actionLabel?: string };
  const checks: Check[] = [];
  if (missingTable) checks.push({ level: "warning", title: "Delivery log not set up", detail: "Run migration 0503 so sends, reads and failures are recorded." });
  checks.push(
    stats.failed.length
      ? { level: "critical", title: `${stats.failed.length} failed send${stats.failed.length === 1 ? "" : "s"}`, detail: "These never reached the person. Open Logs → Status: Failed to see the error on each." }
      : { level: "ok", title: "No failed sends logged", detail: `In the last ${days} days.` }
  );
  if (routingIssues) {
    checks.push(
      routingIssues.nobody.length
        ? { level: "critical", title: `${routingIssues.nobody.length} alert${routingIssues.nobody.length === 1 ? "" : "s"} go to nobody`, detail: `${routingIssues.nobody.join(", ")}: no active person has the roles and there are no extra people. Fix it in Routing.`, action: onOpenRouting, actionLabel: "Open Routing" }
        : { level: "ok", title: "Every routed alert has at least one person", detail: "" }
    );
    if (routingIssues.inactiveExtras.length) checks.push({ level: "warning", title: `${routingIssues.inactiveExtras.length} deactivated extra person${routingIssues.inactiveExtras.length === 1 ? "" : "s"}`, detail: `${routingIssues.inactiveExtras.join(", ")}. They no longer get it; remove them in Routing.`, action: onOpenRouting, actionLabel: "Open Routing" });
  }
  checks.push({
    level: stats.firebaseHidden.length ? "warning" : "ok",
    title: stats.firebaseHidden.length ? `${stats.firebaseHidden.length} Firebase alert${stats.firebaseHidden.length === 1 ? "" : "s"} sent to someone who isn't HR` : "No hidden Firebase alerts",
    detail: stats.firebaseHidden.length ? "Only HR reads the Firebase bell. These are accounts with no AHS profile, or alerts sent before the switch to the normal bell." : "",
  });
  if (stats.inactive.length) checks.push({ level: "warning", title: `${stats.inactive.length} sent to deactivated users`, detail: "Someone left but is still getting notifications. Their senders pick people by name or a fixed list." });
  if (stats.noRecipient.length) checks.push({ level: "warning", title: `${stats.noRecipient.length} with no recipient on file`, detail: "The recipient's profile was deleted after it was sent." });
  checks.push(
    stats.unregistered.length
      ? { level: "info", title: `${stats.unregistered.length} not matched to a registry event`, detail: "Usually a message whose wording changed, or a sender not in the registry yet. Top ones are listed below." }
      : { level: "ok", title: "Every logged notification matched a registry event", detail: "" }
  );
  checks.push(
    emailFailed
      ? { level: "critical", title: `${emailFailed} email${emailFailed === 1 ? "" : "s"} failed`, detail: "Gmail refused these (often an expired Gmail connection). Logs → Channel: Email, Status: Failed shows the error." }
      : { level: "info", title: `${emailRows.length.toLocaleString()} email${emailRows.length === 1 ? "" : "s"} logged, none failed`, detail: "'Sent' means Gmail accepted it; Gmail doesn't tell us if it was opened." }
  );

  const readRate = stats.bell ? Math.round((rows.filter((r) => r.channel === "in_app" && r.status === "read").length / stats.bell) * 100) : null;
  const tiles = [
    { label: "Logged", value: rows.length.toLocaleString(), hint: `last ${days} days` },
    { label: "Read (bell)", value: readRate === null ? "—" : `${readRate}%`, hint: `${stats.read.toLocaleString()} read` },
    { label: "Failed", value: stats.failed.length.toLocaleString(), hint: "never reached the person", bad: stats.failed.length > 0 },
    { label: "Unmatched", value: stats.unregistered.length.toLocaleString(), hint: "not in the registry" },
  ];

  return (
    <div className="space-y-6">
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
        {tiles.map((t) => (
          <div key={t.label} className="panel py-3">
            <div className="text-[11px] uppercase tracking-wide text-muted-foreground">{t.label}</div>
            <div className={`text-2xl font-bold tabular-nums mt-0.5 ${t.bad ? "text-rose-300" : ""}`}>{t.value}</div>
            <div className="text-[11px] text-muted-foreground">{t.hint}</div>
          </div>
        ))}
      </div>

      <div className="panel">
        <h2 className="text-sm font-semibold mb-3">Health checks</h2>
        <div className="space-y-2">
          {checks.map((c, i) => (
            <div key={i} className={`rounded-lg border px-3 py-2 text-xs flex gap-2 ${c.level === "ok" ? "border-emerald-500/30 bg-emerald-500/5 text-emerald-200" : LEVEL_STYLE[c.level]}`}>
              {c.level === "critical" ? <ShieldAlert className="h-4 w-4 shrink-0" /> : c.level === "ok" ? <BellRing className="h-4 w-4 shrink-0" /> : c.level === "warning" ? <AlertTriangle className="h-4 w-4 shrink-0" /> : <Info className="h-4 w-4 shrink-0" />}
              <div>
                <div className="font-semibold">{c.level === "ok" ? "OK: " : ""}{c.title}</div>
                {c.detail && <div className="opacity-80 mt-0.5">{c.detail}</div>}
                {c.action && <button type="button" className="mt-1 underline" onClick={c.action}>{c.actionLabel}</button>}
              </div>
            </div>
          ))}
        </div>
      </div>

      <div className="grid lg:grid-cols-2 gap-6">
        <div className="panel p-0 overflow-hidden">
          <h2 className="text-sm font-semibold px-4 pt-3 pb-2">By module</h2>
          <table className="w-full text-xs">
            <thead>
              <tr className="bg-white/5 border-y border-white/10 text-muted-foreground">
                <th className="px-3 py-2 text-left font-semibold">Module</th>
                <th className="px-3 py-2 text-right font-semibold">Events</th>
                <th className="px-3 py-2 text-right font-semibold">Logged</th>
                <th className="px-3 py-2 text-right font-semibold">Read</th>
                <th className="px-3 py-2 text-right font-semibold">Failed</th>
              </tr>
            </thead>
            <tbody>
              {perModule.map(([m, s]) => (
                <tr key={m} className="border-b border-white/5">
                  <td className="px-3 py-1.5 font-medium">{m}</td>
                  <td className="px-3 py-1.5 text-right tabular-nums">{s.events}</td>
                  <td className="px-3 py-1.5 text-right tabular-nums">{s.sent.toLocaleString()}</td>
                  <td className="px-3 py-1.5 text-right tabular-nums">{s.read.toLocaleString()}</td>
                  <td className={`px-3 py-1.5 text-right tabular-nums ${s.failed ? "text-rose-300 font-semibold" : ""}`}>{s.failed}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>

        <div className="panel p-0 overflow-hidden">
          <div className="flex items-center justify-between px-4 pt-3 pb-2">
            <h2 className="text-sm font-semibold">Not matched to a registry event</h2>
            {stats.unregistered.length > 0 && (
              <button type="button" className="text-xs text-primary hover:underline" onClick={() => onOpenLogs("unregistered")}>See in Logs</button>
            )}
          </div>
          {stats.unregisteredGroups.size === 0 ? (
            <p className="px-4 pb-4 text-xs text-muted-foreground">Nothing unmatched.</p>
          ) : (
            <ul className="text-xs divide-y divide-white/5 border-t border-white/10">
              {[...stats.unregisteredGroups.entries()].sort((a, b) => b[1] - a[1]).slice(0, 10).map(([k, n]) => (
                <li key={k} className="px-4 py-1.5 flex justify-between gap-3">
                  <span className="truncate">{k || "(empty)"}</span>
                  <span className="tabular-nums text-muted-foreground shrink-0">{n}</span>
                </li>
              ))}
            </ul>
          )}
        </div>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------- Registry

function ChannelChips({ channels }: { channels: NotifChannel[] }) {
  return (
    <div className="flex flex-wrap gap-1">
      {channels.map((c) => <span key={c} className="px-1.5 py-0.5 rounded bg-white/10 text-[10px] whitespace-nowrap">{CHANNEL_LABEL[c]}</span>)}
    </div>
  );
}

function RegistryTab({ rows, loading, onOpenLogs, routing, users, onEditRouting }: { rows: Classified[]; loading: boolean; onOpenLogs: (k: string) => void; routing: RoutingData | null; users: ProfileRow[]; onEditRouting: (triggerKey: string) => void }) {
  // Who actually got each event lately (from the log), for events that go to a specific person.
  const recentBy = useMemo(() => {
    const m = new Map<string, Map<string, string>>();
    for (const r of rows) {
      if (!r.event || r.is_test) continue;
      const name = r.recipient ? r.recipient.display_name ?? r.recipient.email : r.channel === "email" ? r.recipient_ref : null;
      if (!name) continue;
      if (!m.has(r.event.key)) m.set(r.event.key, new Map());
      m.get(r.event.key)!.set(r.recipient?.id ?? name, name);
    }
    return m;
  }, [rows]);
  const sendTest = useSendTestToMe();
  const [testMsg, setTestMsg] = useState<{ key: string; text: string } | null>(null);
  const [module, setModule] = useState("");
  const [search, setSearch] = useState("");
  const [problemsOnly, setProblemsOnly] = useState(false);
  const [open, setOpen] = useState<string | null>(null);

  const counts = useMemo(() => {
    const m = new Map<string, { n: number; last: string; failed: number }>();
    for (const r of rows) {
      if (!r.event) continue;
      const cur = m.get(r.event.key) ?? { n: 0, last: r.created_at, failed: 0 };
      cur.n++;
      if (r.status === "failed") cur.failed++;
      if (r.created_at > cur.last) cur.last = r.created_at;
      m.set(r.event.key, cur);
    }
    return m;
  }, [rows]);

  const modules = [...new Set(NOTIFICATION_REGISTRY.map((e) => e.module))].sort();
  const list = NOTIFICATION_REGISTRY.filter((e) => {
    if (module && e.module !== module) return false;
    if (problemsOnly && !e.issues?.some((i) => ISSUE_LABEL[i].level !== "info")) return false;
    const q = search.trim().toLowerCase();
    if (q && ![e.name, e.trigger, e.recipients, e.source, e.key].some((s) => s.toLowerCase().includes(q))) return false;
    return true;
  });

  return (
    <div className="space-y-4">
      <div className="panel flex flex-wrap items-end gap-4">
        <div className="flex flex-col gap-1">
          <label className="text-xs font-semibold text-muted-foreground uppercase tracking-wide">Module</label>
          <select value={module} onChange={(e) => setModule(e.target.value)} className="glass-input text-sm py-1.5 px-2 rounded-md">
            <option value="">All modules</option>
            {modules.map((m) => <option key={m} value={m}>{m}</option>)}
          </select>
        </div>
        <div className="flex flex-col gap-1">
          <label className="text-xs font-semibold text-muted-foreground uppercase tracking-wide">Search</label>
          <div className="relative">
            <Search className="h-3.5 w-3.5 absolute left-2.5 top-1/2 -translate-y-1/2 text-muted-foreground" />
            <input value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Name, trigger, recipient, file…" className="glass-input text-sm py-1.5 pl-8 pr-3 rounded-md w-64" />
          </div>
        </div>
        <label className="flex items-center gap-2 text-xs pb-2 cursor-pointer">
          <input type="checkbox" checked={problemsOnly} onChange={(e) => setProblemsOnly(e.target.checked)} /> Only ones with problems
        </label>
        <span className="text-xs text-muted-foreground pb-2 ml-auto">{list.length} of {NOTIFICATION_REGISTRY.length} events</span>
      </div>

      <div className="panel p-0 overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full text-xs">
            <thead>
              <tr className="bg-white/5 border-b border-white/10 text-muted-foreground">
                <th className="px-3 py-2 text-left font-semibold w-6"></th>
                <th className="px-3 py-2 text-left font-semibold">Notification</th>
                <th className="px-3 py-2 text-left font-semibold">Module</th>
                <th className="px-3 py-2 text-left font-semibold">Sent by</th>
                <th className="px-3 py-2 text-left font-semibold">Who gets it</th>
                <th className="px-3 py-2 text-left font-semibold">Problems</th>
                <th className="px-3 py-2 text-right font-semibold whitespace-nowrap">Logged</th>
              </tr>
            </thead>
            <tbody>
              {list.map((e) => {
                const c = counts.get(e.key);
                const isOpen = open === e.key;
                const notLogged = e.channels.every((ch) => ch === "alert");
                return (
                  <Fragment key={e.key}>
                    <tr className="border-b border-white/5 hover:bg-white/5 cursor-pointer align-top" onClick={() => setOpen(isOpen ? null : e.key)}>
                      <td className="px-3 py-2 text-muted-foreground">{isOpen ? <ChevronDown className="h-3.5 w-3.5" /> : <ChevronRight className="h-3.5 w-3.5" />}</td>
                      <td className="px-3 py-2">
                        <div className="font-medium">{e.name}</div>
                        <div className="text-muted-foreground mt-0.5">{e.trigger}</div>
                      </td>
                      <td className="px-3 py-2 whitespace-nowrap">{e.module}</td>
                      <td className="px-3 py-2"><ChannelChips channels={e.channels} /></td>
                      <td className="px-3 py-2 max-w-[300px]">
                        <WhoGetsIt event={e} routing={routing} users={users} recent={recentBy.get(e.key)} onEdit={onEditRouting} />
                      </td>
                      <td className="px-3 py-2">
                        <div className="flex flex-wrap gap-1">
                          {(e.issues ?? []).map((i) => (
                            <span key={i} title={ISSUE_LABEL[i].detail} className={`px-1.5 py-0.5 rounded border text-[10px] whitespace-nowrap ${LEVEL_STYLE[ISSUE_LABEL[i].level]}`}>{ISSUE_LABEL[i].label}</span>
                          ))}
                        </div>
                      </td>
                      <td className="px-3 py-2 text-right tabular-nums whitespace-nowrap">
                        {notLogged ? <span className="text-muted-foreground">n/a</span> : loading ? "…" : c ? (
                          <>
                            {c.n.toLocaleString()}
                            {c.failed > 0 && <span className="ml-1 text-rose-300">({c.failed} failed)</span>}
                          </>
                        ) : <span className="text-muted-foreground">0</span>}
                      </td>
                    </tr>
                    {isOpen && (
                      <tr className="border-b border-white/10 bg-white/[0.03]">
                        <td></td>
                        <td colSpan={6} className="px-3 py-3">
                          <div className="grid md:grid-cols-2 gap-x-8 gap-y-1.5 text-xs">
                            <div><span className="text-muted-foreground">Key:</span> <code>{e.key}</code></div>
                            <div><span className="text-muted-foreground">Code:</span> <code>{e.source}</code></div>
                            <div><span className="text-muted-foreground">Recipients can be changed:</span> {e.roleGateKey ? <button type="button" className="text-primary hover:underline" onClick={(ev) => { ev.stopPropagation(); onEditRouting(e.roleGateKey!); }}>yes, edit in Routing</button> : `no, it always goes to: ${e.recipients}`}</div>
                            <div><span className="text-muted-foreground">Message text:</span> {e.sensitive ? "private, never shown here" : "shown in Logs"}</div>
                            <div><span className="text-muted-foreground">Last logged:</span> {c ? fmt(c.last) : "—"}</div>
                          </div>
                          {(e.issues ?? []).length > 0 && (
                            <ul className="mt-2 space-y-1 text-xs">
                              {e.issues!.map((i) => <li key={i}><b>{ISSUE_LABEL[i].label}:</b> <span className="text-muted-foreground">{ISSUE_LABEL[i].detail}</span></li>)}
                            </ul>
                          )}
                          <div className="mt-3 flex flex-wrap items-center gap-2">
                            {c && (
                              <button type="button" className="btn text-xs px-3 py-1" onClick={(ev) => { ev.stopPropagation(); onOpenLogs(e.key); }}>
                                See its {c.n.toLocaleString()} log row{c.n === 1 ? "" : "s"}
                              </button>
                            )}
                            {e.channels.some((ch) => ch === "in_app" || ch === "in_app_firebase") && (
                              <button
                                type="button"
                                className="btn text-xs px-3 py-1 inline-flex items-center gap-1"
                                title="Puts one TEST notification in your own bell. Nobody else gets it and nothing else happens."
                                onClick={(ev) => {
                                  ev.stopPropagation();
                                  sendTest(e).then((t) => setTestMsg({ key: e.key, text: t }), (err) => setTestMsg({ key: e.key, text: `Test not sent: ${err instanceof Error ? err.message : String(err)}` }));
                                }}
                              >
                                <Send className="h-3 w-3" /> Send a test to me
                              </button>
                            )}
                            {testMsg?.key === e.key && <span className="text-xs text-muted-foreground">{testMsg.text}</span>}
                          </div>
                        </td>
                      </tr>
                    )}
                  </Fragment>
                );
              })}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}

function WhoGetsIt({ event, routing, users, recent, onEdit }: { event: NotificationEvent; routing: RoutingData | null; users: ProfileRow[]; recent?: Map<string, string>; onEdit: (k: string) => void }) {
  if (event.roleGateKey) {
    const trig = NOTIFICATION_TRIGGERS.find((t) => t.key === event.roleGateKey);
    const people = routing && users.length ? routedFor(event.roleGateKey, routing, users) : null;
    const names = people?.map((p) => p.display_name || p.email || "?") ?? [];
    return (
      <div>
        {people === null ? (
          <span className="text-muted-foreground">Loading…</span>
        ) : people.length === 0 ? (
          <span className="text-rose-300 font-semibold">Nobody!</span>
        ) : (
          <span title={names.join(", ")}>
            <b>{people.length}</b> {people.length === 1 ? "person" : "people"}: {names.slice(0, 4).join(", ")}{names.length > 4 ? ` +${names.length - 4} more` : ""}
          </span>
        )}
        {trig?.alsoGoesTo && <div className="text-muted-foreground">+ {trig.alsoGoesTo}</div>}
        <button type="button" className="mt-0.5 block text-primary hover:underline" onClick={(ev) => { ev.stopPropagation(); onEdit(event.roleGateKey!); }}>
          Edit who gets it
        </button>
      </div>
    );
  }
  const names = recent ? [...recent.values()] : [];
  return (
    <div>
      <div>{event.recipients}</div>
      {names.length > 0 && (
        <div className="text-muted-foreground mt-0.5" title={names.join(", ")}>
          Lately: {names.slice(0, 3).join(", ")}{names.length > 3 ? ` +${names.length - 3} more` : ""}
        </div>
      )}
    </div>
  );
}

// ---------------------------------------------------------------- Logs

const PAGE = 200;

function LogsTab({ rows, users, eventFilter, setEventFilter }: { rows: Classified[]; users: ProfileRow[]; eventFilter: string; setEventFilter: (v: string) => void }) {
  const [module, setModule] = useState("");
  const [channel, setChannel] = useState<LogChannel | "">("");
  const [status, setStatus] = useState<LogStatus | "">("");
  const [recipient, setRecipient] = useState("");
  const [search, setSearch] = useState("");
  const [shown, setShown] = useState(PAGE);
  const [showTests, setShowTests] = useState(false);

  useEffect(() => setShown(PAGE), [module, channel, status, recipient, search, eventFilter, showTests]);

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return rows.filter((r) => {
      if (!showTests && r.is_test) return false;
      if (eventFilter === "unregistered" ? r.event : eventFilter && r.event?.key !== eventFilter) return false;
      if (module && r.event?.module !== module) return false;
      if (channel && r.channel !== channel) return false;
      if (status && r.status !== status) return false;
      if (recipient && r.recipient?.id !== recipient) return false;
      if (q) {
        const hay = [r.body_preview, r.sender_name, r.recipient?.display_name, r.event?.name, r.error, r.link_to].filter(Boolean).join(" ").toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [rows, eventFilter, module, channel, status, recipient, search, showTests]);

  const recipientOptions = useMemo(() => {
    const ids = new Set(rows.map((r) => r.recipient?.id).filter(Boolean) as string[]);
    return users.filter((u) => ids.has(u.id)).sort((a, b) => (a.display_name ?? "").localeCompare(b.display_name ?? ""));
  }, [rows, users]);

  const modules = [...new Set(NOTIFICATION_REGISTRY.map((e) => e.module))].sort();
  const recipientName = (r: Classified) =>
    r.recipient ? `${r.recipient.display_name ?? r.recipient.email}${r.recipient.is_active === false ? " (inactive)" : ""}` : r.recipient_ref ? (r.channel === "email" ? r.recipient_ref : `uid ${r.recipient_ref.slice(0, 8)}…`) : "(deleted user)";
  const preview = (r: Classified) => (r.event?.sensitive ? "(private)" : r.body_preview ?? "");

  const download = () => {
    const ws = XLSX.utils.json_to_sheet(filtered.map((r) => ({
      When: fmt(r.created_at),
      Event: r.event?.name ?? "Not matched",
      Module: r.event?.module ?? "",
      Channel: CHANNEL_LABEL[r.channel as NotifChannel] ?? r.channel,
      Recipient: recipientName(r),
      Status: r.is_test ? `TEST ${r.status}` : r.status,
      "Read at": fmt(r.read_at),
      "Deleted by recipient": fmt(r.recipient_deleted_at),
      From: r.sender_name ?? "",
      Message: preview(r),
      Error: r.error ?? "",
    })));
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, ws, "Notification log");
    XLSX.writeFile(wb, `notification-log_${new Date().toISOString().slice(0, 10)}.xlsx`);
  };

  const sel = "glass-input text-sm py-1.5 px-2 rounded-md";
  const lab = "text-xs font-semibold text-muted-foreground uppercase tracking-wide";

  return (
    <div className="space-y-4">
      <div className="panel flex flex-wrap items-end gap-3">
        <div className="flex flex-col gap-1">
          <label className={lab}>Event</label>
          <select value={eventFilter} onChange={(e) => setEventFilter(e.target.value)} className={`${sel} max-w-[220px]`}>
            <option value="">All events</option>
            <option value="unregistered">Not matched</option>
            {NOTIFICATION_REGISTRY.filter((e) => !e.channels.every((c) => c === "alert")).map((e) => <option key={e.key} value={e.key}>{e.name}</option>)}
          </select>
        </div>
        <div className="flex flex-col gap-1">
          <label className={lab}>Module</label>
          <select value={module} onChange={(e) => setModule(e.target.value)} className={sel}>
            <option value="">All</option>
            {modules.map((m) => <option key={m} value={m}>{m}</option>)}
          </select>
        </div>
        <div className="flex flex-col gap-1">
          <label className={lab}>Channel</label>
          <select value={channel} onChange={(e) => setChannel(e.target.value as LogChannel | "")} className={sel}>
            <option value="">All</option>
            <option value="in_app">Bell</option>
            <option value="in_app_firebase">Bell (Firebase)</option>
            <option value="dm">Message (DM)</option>
            <option value="email">Email</option>
          </select>
        </div>
        <div className="flex flex-col gap-1">
          <label className={lab}>Status</label>
          <select value={status} onChange={(e) => setStatus(e.target.value as LogStatus | "")} className={sel}>
            <option value="">All</option>
            <option value="sent">Sent (not read yet)</option>
            <option value="read">Read</option>
            <option value="failed">Failed</option>
          </select>
        </div>
        <div className="flex flex-col gap-1">
          <label className={lab}>Recipient</label>
          <select value={recipient} onChange={(e) => setRecipient(e.target.value)} className={`${sel} max-w-[200px]`}>
            <option value="">Everyone</option>
            {recipientOptions.map((u) => <option key={u.id} value={u.id}>{u.display_name ?? u.email}</option>)}
          </select>
        </div>
        <div className="flex flex-col gap-1">
          <label className={lab}>Search</label>
          <div className="relative">
            <Search className="h-3.5 w-3.5 absolute left-2.5 top-1/2 -translate-y-1/2 text-muted-foreground" />
            <input value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Message, sender, error…" className="glass-input text-sm py-1.5 pl-8 pr-3 rounded-md w-52" />
          </div>
        </div>
        <label className="flex items-center gap-1.5 text-xs pb-2 cursor-pointer">
          <input type="checkbox" checked={showTests} onChange={(e) => setShowTests(e.target.checked)} /> Show tests
        </label>
        <button type="button" onClick={download} disabled={filtered.length === 0} className="btn text-sm px-3 ml-auto inline-flex items-center gap-1.5 disabled:opacity-50">
          <Download className="h-3.5 w-3.5" /> Download XLSX
        </button>
      </div>

      <div className="panel p-0 overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full text-xs">
            <thead>
              <tr className="bg-white/5 border-b border-white/10 text-muted-foreground">
                <th className="px-3 py-2 text-left font-semibold whitespace-nowrap">When</th>
                <th className="px-3 py-2 text-left font-semibold">Event</th>
                <th className="px-3 py-2 text-left font-semibold">Channel</th>
                <th className="px-3 py-2 text-left font-semibold">Recipient</th>
                <th className="px-3 py-2 text-left font-semibold">Status</th>
                <th className="px-3 py-2 text-left font-semibold">Message</th>
              </tr>
            </thead>
            <tbody>
              {filtered.length === 0 ? (
                <tr><td colSpan={6} className="px-3 py-8 text-center text-muted-foreground">No logged notifications match.</td></tr>
              ) : filtered.slice(0, shown).map((r) => (
                <tr key={r.id} className={`border-b border-white/5 align-top ${r.status === "failed" ? "bg-rose-500/10" : "hover:bg-white/5"}`}>
                  <td className="px-3 py-2 text-muted-foreground whitespace-nowrap">{fmt(r.created_at)}</td>
                  <td className="px-3 py-2">
                    {r.event ? (
                      <>
                        <div className="font-medium">{r.event.name}</div>
                        <div className="text-muted-foreground">{r.event.module}</div>
                      </>
                    ) : <span className="px-1.5 py-0.5 rounded bg-white/10 text-[10px]">Not matched</span>}
                  </td>
                  <td className="px-3 py-2 whitespace-nowrap">{CHANNEL_LABEL[r.channel as NotifChannel] ?? r.channel}</td>
                  <td className="px-3 py-2 whitespace-nowrap">
                    {recipientName(r)}
                    {r.channel === "in_app_firebase" && r.recipient && !isHrUser(r.recipient) && (
                      <div className="text-[10px] text-rose-300" title={ISSUE_LABEL["firebase-hr-only"].detail}>can't see it (not HR)</div>
                    )}
                  </td>
                  <td className="px-3 py-2 whitespace-nowrap">
                    {r.is_test && <span className="mr-1 px-1.5 py-0.5 rounded text-[10px] font-semibold bg-amber-500/20 text-amber-200">TEST</span>}
                    <span className={`px-1.5 py-0.5 rounded text-[10px] font-semibold uppercase ${STATUS_STYLE[r.status]}`}>{r.status}</span>
                    {r.read_at && <div className="text-[10px] text-muted-foreground mt-0.5">{fmt(r.read_at)}</div>}
                    {r.recipient_deleted_at && <div className="text-[10px] text-muted-foreground">deleted by them</div>}
                  </td>
                  <td className="px-3 py-2 max-w-[480px]">
                    {r.sender_name && <span className="text-muted-foreground">{r.sender_name}: </span>}
                    <span className="break-words">{preview(r)}</span>
                    {r.error && <div className="text-rose-300 mt-0.5">Error: {r.error}</div>}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <div className="flex items-center justify-between gap-3 border-t border-white/10 px-3 py-3 text-xs text-muted-foreground">
          <span>{Math.min(shown, filtered.length).toLocaleString()} of {filtered.length.toLocaleString()} shown</span>
          {shown < filtered.length && (
            <button type="button" className="btn text-xs px-3 py-1.5 inline-flex items-center gap-1.5" onClick={() => setShown((n) => n + PAGE)}>
              Show {PAGE} more
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
