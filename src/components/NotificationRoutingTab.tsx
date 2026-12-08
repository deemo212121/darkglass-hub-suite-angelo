/**
 * Notification Organizer → Routing (Phase 4) and test sends (Phase 5).
 *
 * For each role-configurable alert (NOTIFICATION_TRIGGERS): which roles get
 * it, extra people, people opted out, and the live list of who gets it right
 * now. Every change asks for confirmation and is recorded in the audit trail
 * (notification_config_audit, migration 0504) by database triggers.
 *
 * "Send a test to me" puts one bell notification, marked TEST, in the
 * signed-in admin's own bell only. Nothing else happens.
 */
import { useCallback, useEffect, useMemo, useState } from "react";
import { History, Loader2, Send, UserMinus, UserPlus, X } from "lucide-react";
import { useAuth } from "@/lib/auth";
import { supabase } from "@/lib/supabase/client";
import type { ProfileRow } from "@/lib/supabase/users";
import { getMyProfileId } from "@/lib/supabase/users";
import { createNotification } from "@/lib/supabase/notifications";
import { ROLE_LABELS } from "@/lib/roleLabels";
import {
  NOTIFICATION_TRIGGERS,
  getNotificationRoleGateOverrides,
  setNotificationRoleGateOverride,
} from "@/lib/supabase/notificationRoleGates";
import { getNotificationOptOuts, setUserNotificationOptOut } from "@/lib/supabase/notificationOptOuts";
import { addExtraRecipient, getExtraRecipients, removeExtraRecipient, routeTrigger, type RoutedPerson } from "@/lib/notify";
import { NOTIFICATION_REGISTRY, type NotificationEvent } from "@/lib/notificationRegistry";

export interface RoutingData {
  overrides: Record<string, string[]>;
  extras: Record<string, string[]>;
  optOuts: Record<string, Set<string>>;
}

export function effectiveRoles(key: string, overrides: Record<string, string[]>): string[] {
  return overrides[key] ?? NOTIFICATION_TRIGGERS.find((t) => t.key === key)?.defaultRoles ?? [];
}

export function routedFor(key: string, data: RoutingData, users: ProfileRow[]): RoutedPerson[] {
  return routeTrigger(users as any, effectiveRoles(key, data.overrides), data.extras[key] ?? [], data.optOuts[key] ?? new Set());
}

export async function loadRoutingData(): Promise<RoutingData> {
  const [overrides, extras, optOuts] = await Promise.all([getNotificationRoleGateOverrides(), getExtraRecipients(), getNotificationOptOuts()]);
  return { overrides, extras, optOuts };
}

/** Bell notification to the signed-in admin only, marked TEST. */
export function useSendTestToMe() {
  const { uid } = useAuth();
  return useCallback(
    async (event: NotificationEvent): Promise<string> => {
      const me = uid ? await getMyProfileId(uid) : null;
      if (!me) throw new Error("Couldn't find your profile.");
      await createNotification({
        recipientId: me,
        senderId: me,
        senderName: "Notification Organizer (test)",
        body: `🧪 TEST: ${event.name}. This is only a test from Notification Organizer. Nothing happened and nobody else got it.`,
        linkTo: "/m/admin/notification-organizer",
        eventKey: event.key,
        isTest: true,
      });
      return "Sent to your bell. Check the bell icon.";
    },
    [uid]
  );
}

const personName = (p: { display_name: string | null; email: string | null }) => p.display_name || p.email || "(no name)";
const ROLE_OPTIONS = Object.entries(ROLE_LABELS).filter(([code]) => code !== "SUPERSUPERADMIN");

interface AuditRow {
  id: string;
  kind: string;
  action: string;
  trigger_key: string;
  target: string;
  target_name: string | null;
  changed_by_name: string | null;
  created_at: string;
}

export function RoutingTab({ users, focusKey, onRoutingChanged }: { users: ProfileRow[]; focusKey?: string | null; onRoutingChanged?: () => void }) {
  const [data, setData] = useState<RoutingData | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [audit, setAudit] = useState<AuditRow[] | null>(null);
  const [auditMissing, setAuditMissing] = useState(false);
  const [reload, setReload] = useState(0);

  useEffect(() => {
    let cancelled = false;
    loadRoutingData().then((d) => !cancelled && setData(d)).catch((e) => !cancelled && setError(String(e)));
    supabase
      .from("notification_config_audit")
      .select("id, kind, action, trigger_key, target, target_name, changed_by_name, created_at")
      .order("created_at", { ascending: false })
      .limit(200)
      .then(({ data: rows, error: err }) => {
        if (cancelled) return;
        if (err) setAuditMissing(true);
        else setAudit((rows ?? []) as AuditRow[]);
      });
    return () => { cancelled = true; };
  }, [reload]);

  // Jump to the alert picked from the Registry's Edit button.
  useEffect(() => {
    if (!data || !focusKey) return;
    const el = document.getElementById(`routing-${focusKey}`);
    el?.scrollIntoView({ behavior: "smooth", block: "start" });
  }, [data, focusKey]);

  if (error) return <div className="rounded-lg border border-rose-500/30 bg-rose-500/10 px-3 py-2 text-xs text-rose-300">{error}</div>;
  if (!data) return <div className="panel p-8 text-sm text-muted-foreground flex items-center gap-2"><Loader2 className="h-4 w-4 animate-spin" /> Loading routing…</div>;

  const triggerName = (k: string) => NOTIFICATION_TRIGGERS.find((t) => t.key === k)?.label ?? k;

  return (
    <div className="space-y-4">
      <p className="text-xs text-muted-foreground">
        These alerts go to <b>roles</b> you pick, plus any <b>extra people</b>, minus anyone <b>opted out</b>. Other notifications go to a
        fixed person (e.g. "the employee who asked") and are listed in the Registry. Every change here is saved in the audit trail below.
      </p>
      {[...new Set(NOTIFICATION_TRIGGERS.map((t) => t.module ?? "Other"))].map((m) => (
        <div key={m} className="space-y-3">
          <h2 className="text-xs font-bold uppercase tracking-wider text-muted-foreground pt-2">{m}</h2>
          {NOTIFICATION_TRIGGERS.filter((t) => (t.module ?? "Other") === m).map((t) => (
            <TriggerCard key={t.key} triggerKey={t.key} data={data} users={users} highlight={focusKey === t.key} onChanged={() => { setReload((n) => n + 1); onRoutingChanged?.(); }} />
          ))}
        </div>
      ))}

      <div className="panel p-0 overflow-hidden">
        <h2 className="text-sm font-semibold px-4 pt-3 pb-2 flex items-center gap-2"><History className="h-4 w-4" /> Audit trail</h2>
        {auditMissing ? (
          <p className="px-4 pb-4 text-xs text-amber-200">Run migration 0504 to start recording routing changes.</p>
        ) : !audit || audit.length === 0 ? (
          <p className="px-4 pb-4 text-xs text-muted-foreground">No routing changes recorded yet.</p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-xs">
              <thead>
                <tr className="bg-white/5 border-y border-white/10 text-muted-foreground">
                  <th className="px-3 py-2 text-left font-semibold">When</th>
                  <th className="px-3 py-2 text-left font-semibold">Who</th>
                  <th className="px-3 py-2 text-left font-semibold">Alert</th>
                  <th className="px-3 py-2 text-left font-semibold">Change</th>
                </tr>
              </thead>
              <tbody>
                {audit.map((a) => (
                  <tr key={a.id} className="border-b border-white/5">
                    <td className="px-3 py-1.5 whitespace-nowrap text-muted-foreground">{new Date(a.created_at).toLocaleString()}</td>
                    <td className="px-3 py-1.5">{a.changed_by_name ?? "—"}</td>
                    <td className="px-3 py-1.5">{triggerName(a.trigger_key)}</td>
                    <td className="px-3 py-1.5">
                      {a.kind === "role_gate"
                        ? `${a.action === "added" ? "Role added" : "Role removed"}: ${ROLE_LABELS[a.target] ?? a.target}`
                        : a.kind === "opt_out"
                        ? `${a.target_name ?? a.target} ${a.action === "added" ? "opted out" : "opted back in"}`
                        : `${a.action === "added" ? "Extra person added" : "Extra person removed"}: ${a.target_name ?? a.target}`}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
}

function TriggerCard({ triggerKey, data, users, onChanged, highlight }: { triggerKey: string; data: RoutingData; users: ProfileRow[]; onChanged: () => void; highlight?: boolean }) {
  const trig = NOTIFICATION_TRIGGERS.find((t) => t.key === triggerKey)!;
  const event = NOTIFICATION_REGISTRY.find((e) => e.roleGateKey === triggerKey);
  const roles = effectiveRoles(triggerKey, data.overrides);
  const usingDefault = !data.overrides[triggerKey];
  const routed = useMemo(() => routedFor(triggerKey, data, users), [triggerKey, data, users]);
  const extras = (data.extras[triggerKey] ?? []).map((id) => users.find((u) => u.id === id)).filter(Boolean) as ProfileRow[];
  const optedOut = [...(data.optOuts[triggerKey] ?? new Set<string>())].map((uid) => users.find((u) => u.firebase_uid === uid)).filter(Boolean) as ProfileRow[];

  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState<string[]>(roles);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);
  const [showWho, setShowWho] = useState(!!highlight);
  const [addExtra, setAddExtra] = useState("");
  const [addOptOut, setAddOptOut] = useState("");
  const sendTest = useSendTestToMe();

  const run = async (fn: () => Promise<unknown>, done: string) => {
    setBusy(true);
    setMsg(null);
    try {
      await fn();
      setMsg(done);
      onChanged();
    } catch (e) {
      setMsg(`Not saved: ${e instanceof Error ? e.message : String(e)}`);
    } finally {
      setBusy(false);
    }
  };

  const saveRoles = () => {
    const added = draft.filter((r) => !roles.includes(r));
    const removed = roles.filter((r) => !draft.includes(r));
    if (added.length === 0 && removed.length === 0) return setEditing(false);
    const lines = [
      `Change who gets "${trig.label}"?`,
      added.length ? `Add: ${added.map((r) => ROLE_LABELS[r] ?? r).join(", ")}` : "",
      removed.length ? `Remove: ${removed.map((r) => ROLE_LABELS[r] ?? r).join(", ")}` : "",
      draft.length === 0 ? "\nNo roles picked: it goes back to the default roles." : "",
    ].filter(Boolean);
    if (!window.confirm(lines.join("\n"))) return;
    void run(async () => { await setNotificationRoleGateOverride(triggerKey, draft); setEditing(false); }, "Roles saved.");
  };

  const activeUsers = users.filter((u) => u.is_active !== false).sort((a, b) => personName(a).localeCompare(personName(b)));

  return (
    <div id={`routing-${triggerKey}`} className={`panel scroll-mt-4 ${highlight ? "ring-2 ring-primary/60" : ""}`}>
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <h3 className="text-sm font-semibold">{trig.label}</h3>
          <p className="text-xs text-muted-foreground mt-0.5 max-w-3xl">{trig.description}</p>
          {trig.alsoGoesTo && <p className="text-xs text-amber-200/90 mt-0.5">Also always goes to {trig.alsoGoesTo}.</p>}
        </div>
        <div className="flex items-center gap-2 shrink-0">
          <button type="button" className={`btn text-xs px-2.5 py-1 ${routed.length === 0 ? "border-rose-500/50 text-rose-300" : ""}`} onClick={() => setShowWho((v) => !v)}>
            {routed.length === 0 ? "Nobody gets this!" : `Who gets it: ${routed.length}`}
          </button>
          {event && (
            <button
              type="button"
              disabled={busy}
              className="btn text-xs px-2.5 py-1 inline-flex items-center gap-1"
              title="Puts one TEST notification in your own bell. Nobody else gets it."
              onClick={() => run(() => sendTest(event), "Test sent to your bell.")}
            >
              <Send className="h-3 w-3" /> Send a test to me
            </button>
          )}
        </div>
      </div>

      {showWho && (
        <div className="mt-3 flex flex-wrap gap-1.5">
          {routed.length === 0 && <span className="text-xs text-rose-300">No active person matches. Add a role or an extra person.</span>}
          {routed.map((p) => (
            <span key={p.id} className="px-2 py-0.5 rounded bg-white/10 text-[11px]">
              {personName(p)} <span className="text-muted-foreground">· {p.via === "extra" ? "extra" : ROLE_LABELS[p.role ?? ""] ?? p.role}</span>
            </span>
          ))}
        </div>
      )}

      <div className="mt-3 grid lg:grid-cols-3 gap-4 text-xs">
        <div>
          <div className="font-semibold uppercase tracking-wide text-muted-foreground mb-1.5">
            Roles {usingDefault && <span className="normal-case font-normal">(default)</span>}
          </div>
          {!editing ? (
            <>
              <div className="flex flex-wrap gap-1">
                {roles.length === 0 ? <span className="text-muted-foreground">No roles, only extra people.</span> : roles.map((r) => <span key={r} className="px-1.5 py-0.5 rounded bg-primary/15 text-primary">{ROLE_LABELS[r] ?? r}</span>)}
              </div>
              <button type="button" className="mt-2 text-primary hover:underline" onClick={() => { setDraft(roles); setEditing(true); }}>Edit roles</button>
            </>
          ) : (
            <>
              <div className="max-h-48 overflow-y-auto grid grid-cols-2 gap-x-3 gap-y-1 rounded border border-white/10 p-2">
                {ROLE_OPTIONS.map(([code, label]) => (
                  <label key={code} className="flex items-center gap-1.5 cursor-pointer">
                    <input type="checkbox" checked={draft.includes(code)} onChange={(e) => setDraft((d) => (e.target.checked ? [...d, code] : d.filter((x) => x !== code)))} />
                    {label}
                  </label>
                ))}
              </div>
              <div className="mt-2 flex gap-2">
                <button type="button" disabled={busy} className="btn text-xs px-2.5 py-1" onClick={saveRoles}>Save roles</button>
                <button type="button" className="btn text-xs px-2.5 py-1" onClick={() => setEditing(false)}>Cancel</button>
                {!usingDefault && (
                  <button
                    type="button"
                    disabled={busy}
                    className="text-xs text-muted-foreground hover:underline"
                    onClick={() => window.confirm(`Put "${trig.label}" back to its default roles?`) && run(async () => { await setNotificationRoleGateOverride(triggerKey, []); setEditing(false); }, "Back to default roles.")}
                  >
                    Use defaults
                  </button>
                )}
              </div>
            </>
          )}
        </div>

        <div>
          <div className="font-semibold uppercase tracking-wide text-muted-foreground mb-1.5">Extra people</div>
          <div className="flex flex-wrap gap-1">
            {extras.length === 0 && <span className="text-muted-foreground">None</span>}
            {extras.map((p) => (
              <span key={p.id} className={`inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-white/10 ${p.is_active === false ? "line-through opacity-60" : ""}`}>
                {personName(p)}{p.is_active === false && " (inactive)"}
                <button type="button" disabled={busy} title="Remove" onClick={() => window.confirm(`Stop sending "${trig.label}" to ${personName(p)} as an extra person?`) && run(() => removeExtraRecipient(triggerKey, p.id), "Removed.")}>
                  <X className="h-3 w-3" />
                </button>
              </span>
            ))}
          </div>
          <div className="mt-2 flex gap-1.5">
            <select value={addExtra} onChange={(e) => setAddExtra(e.target.value)} className="glass-input text-xs py-1 px-2 rounded-md flex-1 min-w-0">
              <option value="">Add a person…</option>
              {activeUsers.filter((u) => !extras.some((x) => x.id === u.id)).map((u) => <option key={u.id} value={u.id}>{personName(u)}</option>)}
            </select>
            <button
              type="button"
              disabled={!addExtra || busy}
              className="btn text-xs px-2 py-1 inline-flex items-center gap-1 disabled:opacity-50"
              onClick={() => {
                const p = users.find((u) => u.id === addExtra);
                if (p && window.confirm(`Send "${trig.label}" to ${personName(p)} too?`)) void run(async () => { await addExtraRecipient(triggerKey, p.id); setAddExtra(""); }, "Added.");
              }}
            >
              <UserPlus className="h-3 w-3" /> Add
            </button>
          </div>
        </div>

        <div>
          <div className="font-semibold uppercase tracking-wide text-muted-foreground mb-1.5">Opted out</div>
          <div className="flex flex-wrap gap-1">
            {optedOut.length === 0 && <span className="text-muted-foreground">Nobody</span>}
            {optedOut.map((p) => (
              <span key={p.id} className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-white/10">
                {personName(p)}
                <button type="button" disabled={busy} title="Opt back in" onClick={() => window.confirm(`Start sending "${trig.label}" to ${personName(p)} again?`) && run(() => setUserNotificationOptOut(p.firebase_uid, triggerKey, false), "Opted back in.")}>
                  <X className="h-3 w-3" />
                </button>
              </span>
            ))}
          </div>
          <div className="mt-2 flex gap-1.5">
            <select value={addOptOut} onChange={(e) => setAddOptOut(e.target.value)} className="glass-input text-xs py-1 px-2 rounded-md flex-1 min-w-0">
              <option value="">Opt someone out…</option>
              {routed.filter((p) => p.firebase_uid).map((p) => <option key={p.id} value={p.id}>{personName(p)}</option>)}
            </select>
            <button
              type="button"
              disabled={!addOptOut || busy}
              className="btn text-xs px-2 py-1 inline-flex items-center gap-1 disabled:opacity-50"
              onClick={() => {
                const p = routed.find((u) => u.id === addOptOut);
                if (p?.firebase_uid && window.confirm(`Stop sending "${trig.label}" to ${personName(p)}?`)) void run(async () => { await setUserNotificationOptOut(p.firebase_uid!, triggerKey, true); setAddOptOut(""); }, "Opted out.");
              }}
            >
              <UserMinus className="h-3 w-3" /> Opt out
            </button>
          </div>
        </div>
      </div>
      {msg && <div className={`mt-3 text-xs ${msg.startsWith("Not saved") ? "text-rose-300" : "text-emerald-300"}`}>{msg}</div>}
    </div>
  );
}
