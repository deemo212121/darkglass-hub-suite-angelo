/**
 * History of bulk deletes / imports on one page (migration 0485), each with
 * Revert. Used by Daily Mileage (Delete ticked trips, Import) and Truck Stock
 * (Import). Revert only puts back rows still exactly as the change left
 * them; anything edited since is skipped and listed.
 */
import { useEffect, useState } from "react";
import { createPortal } from "react-dom";
import { History, Undo2, X } from "lucide-react";
import { PasswordGateModal } from "@/components/PasswordGateModal";
import { needsPassword } from "@/lib/passwordChecks";
import {
  getBulkChangeHistory,
  isBulkHistoryMigrationMissing,
  revertBulkChange,
  type BulkChangeRecord,
  type BulkEntry,
  type BulkModule,
} from "@/lib/supabase/bulkChangeHistory";
import { logModuleActivity } from "@/lib/supabase/moduleActivityLog";

const plural = (n: number, one: string, many = `${one}s`) => `${n.toLocaleString()} ${n === 1 ? one : many}`;

export function BulkChangeHistoryModal({
  module,
  title,
  actorName,
  gateKey,
  canRevert,
  describe,
  onChanged,
  onClose,
}: {
  module: BulkModule;
  title: string;
  actorName: string;
  /** Password Checks key asked before a Revert (skipped when that check is off). */
  gateKey?: string;
  canRevert: boolean;
  /** One row in words, e.g. "Mobile · 5304531011" — used in the skipped list. */
  describe: (e: BulkEntry) => string;
  /** Reload the page's lists after a revert. */
  onChanged: () => Promise<void> | void;
  onClose: () => void;
}) {
  const [history, setHistory] = useState<BulkChangeRecord[] | null>(null);
  const [migrationMissing, setMigrationMissing] = useState(false);
  const [working, setWorking] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [askPassword, setAskPassword] = useState<BulkChangeRecord | null>(null);
  const [open, setOpen] = useState<string | null>(null);

  const load = () =>
    getBulkChangeHistory(module)
      .then((h) => setHistory(h))
      .catch((err) => {
        const msg = err instanceof Error ? err.message : String(err);
        if (isBulkHistoryMigrationMissing(msg)) setMigrationMissing(true);
        else setError(msg);
        setHistory([]);
      });
  useEffect(() => { void load(); }, [module]);

  const runRevert = async (rec: BulkChangeRecord) => {
    setWorking(true);
    setError(null);
    setNotice(null);
    try {
      const { restored, skipped } = await revertBulkChange(rec, actorName, describe);
      void logModuleActivity({
        module: module === "truck-stock" ? "truck-stock" : "payroll",
        actorName,
        action: "bulk_change_reverted",
        targetType: module,
        targetLabel: `${rec.label} — ${restored} row(s) put back${skipped.length ? `, ${skipped.length} skipped` : ""}`,
        details: { historyId: rec.id, restored, skipped },
      });
      setNotice(
        `Reverted: ${plural(restored, "row")} put back.` +
          (skipped.length ? ` Skipped ${skipped.length} changed since: ${skipped.slice(0, 5).join("; ")}${skipped.length > 5 ? "…" : ""}` : ""),
      );
      await load();
      await onChanged();
    } catch (err) {
      setError(`Revert stopped: ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setWorking(false);
    }
  };

  return createPortal(
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4" onClick={() => !working && onClose()}>
      <div className="w-full max-w-3xl max-h-[90vh] overflow-y-auto rounded-xl border border-white/10 bg-slate-900 shadow-2xl" onClick={(e) => e.stopPropagation()}>
        <div className="flex items-center justify-between border-b border-white/10 px-5 py-3">
          <h2 className="flex items-center gap-2 text-base font-semibold text-white">
            <History className="h-4 w-4" /> {title}
          </h2>
          <button type="button" onClick={onClose} disabled={working} className="text-slate-400 hover:text-white disabled:opacity-40"><X className="h-4 w-4" /></button>
        </div>
        <div className="space-y-3 px-5 py-4 text-sm">
          {migrationMissing && (
            <p className="rounded-md border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-xs text-amber-200">
              Run migration <code>0485_bulk_change_history.sql</code> in Supabase first. Until then deletes and imports still work, but aren't kept here.
            </p>
          )}
          {error && <p className="rounded-md border border-red-500/30 bg-red-500/10 px-3 py-2 text-xs text-red-300">{error}</p>}
          {notice && <p className="rounded-md border border-emerald-500/30 bg-emerald-500/10 px-3 py-2 text-xs text-emerald-200">{notice}</p>}
          <p className="text-[11px] text-slate-500">Revert puts back only rows that are still exactly as the change left them. Anything edited since is skipped and listed.</p>
          {history === null ? (
            <p className="text-xs text-slate-400">Loading…</p>
          ) : history.length === 0 ? (
            <p className="py-6 text-center text-xs text-slate-400">Nothing yet.</p>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-xs">
                <thead>
                  <tr className="border-b border-white/10 text-left text-[10px] uppercase tracking-wide text-slate-400">
                    <th className="px-2 py-1.5">What</th>
                    <th className="px-2 py-1.5">Rows</th>
                    <th className="px-2 py-1.5">By</th>
                    <th className="px-2 py-1.5"></th>
                  </tr>
                </thead>
                <tbody>
                  {history.map((h) => (
                    <tr key={h.id} className="border-b border-white/5 align-top">
                      <td className="px-2 py-2">
                        <span className={`mr-1.5 rounded px-1.5 py-0.5 text-[10px] font-semibold uppercase ${h.action === "delete" ? "bg-rose-500/15 text-rose-200" : "bg-sky-500/15 text-sky-200"}`}>{h.action}</span>
                        <span className="text-white">{h.label}</span>
                        <button type="button" onClick={() => setOpen(open === h.id ? null : h.id)} className="ml-2 text-[10px] text-slate-400 underline hover:text-white">
                          {open === h.id ? "hide" : "see rows"}
                        </button>
                        {open === h.id && (
                          <ul className="mt-1 max-h-48 space-y-0.5 overflow-y-auto text-[11px] text-slate-300">
                            {h.entries.map((e) => (
                              <li key={`${e.table}:${e.id}`}>
                                <span className={!e.before ? "text-emerald-300" : !e.after ? "text-rose-300" : "text-amber-200"}>{!e.before ? "added" : !e.after ? "removed" : "changed"}</span> · {describe(e)}
                              </li>
                            ))}
                          </ul>
                        )}
                      </td>
                      <td className="px-2 py-2 whitespace-nowrap text-slate-300">
                        {h.added > 0 && <div>{h.added} added</div>}
                        {h.updated > 0 && <div>{h.updated} changed</div>}
                        {h.removed > 0 && <div>{h.removed} removed</div>}
                      </td>
                      <td className="px-2 py-2 text-slate-300">
                        {h.changedByName || "—"}
                        <div className="text-[10px] text-slate-500">{new Date(h.changedAt).toLocaleString()}</div>
                      </td>
                      <td className="px-2 py-2 text-right">
                        {h.revertedAt ? (
                          <span className="text-[11px] text-emerald-300">
                            Reverted by {h.revertedByName || "—"}
                            <div className="text-[10px] text-slate-500">{new Date(h.revertedAt).toLocaleString()}</div>
                            {h.revertNote && <div className="max-w-[14rem] text-[10px] text-amber-200/80">{h.revertNote}</div>}
                          </span>
                        ) : canRevert ? (
                          <button
                            type="button"
                            disabled={working}
                            onClick={() => {
                              if (!confirm(`Revert "${h.label}"?\n\nAdded rows are removed, removed rows come back and changed rows get their old values. Rows edited since are skipped.`)) return;
                              if (gateKey && needsPassword(gateKey)) setAskPassword(h);
                              else void runRevert(h);
                            }}
                            className="inline-flex items-center gap-1 rounded-md border border-sky-500/40 bg-sky-500/10 px-2.5 py-1 text-[11px] font-medium text-sky-200 hover:bg-sky-500/20 disabled:opacity-40"
                          >
                            <Undo2 className="h-3 w-3" /> Revert
                          </button>
                        ) : null}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      </div>

      {askPassword && gateKey && (
        <div onClick={(e) => e.stopPropagation()}>
          <PasswordGateModal
            gateKey={gateKey}
            title={`Revert: ${askPassword.label}`}
            onUnlocked={() => {
              const rec = askPassword;
              setAskPassword(null);
              void runRevert(rec);
            }}
            onCancel={() => setAskPassword(null)}
          />
        </div>
      )}
    </div>,
    document.body,
  );
}
