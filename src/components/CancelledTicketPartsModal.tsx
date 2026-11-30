/**
 * "Parts on a cancelled ticket" — lists a CL-Cancelled ticket's parts that
 * still need a decision and what to do with each (rules and defaults:
 * src/lib/cancelledTicketParts.ts). The ticket page opens it right after a
 * ticket is cancelled there, and from the banner over Part Transaction on
 * any cancelled ticket that still has such parts (bulk imports, the mobile
 * app and Work Planner cancel tickets too). The host does the writes.
 */
import { useEffect, useState } from "react";
import { createPortal } from "react-dom";
import {
  CANCELLED_PART_ACTION_LABELS,
  cancelledPartChoices,
  cancelledPartHint,
  defaultCancelledPartAction,
  type CancelledPartAction,
} from "@/lib/cancelledTicketParts";

export interface CancelledPartRow {
  id: string;
  partNo: string;
  partDesc: string;
  partDist: string;
  status: string;
  poNo: string;
  note: string;
  quantity: number;
  pendingTruckStockPull: boolean;
}

export interface CancelledPartChoice {
  part: CancelledPartRow;
  action: CancelledPartAction;
  /** "truck-stock" only: the branch it goes to and, optionally, where on the shelf. */
  branch?: string;
  storageLocation?: string;
}

interface Props {
  open: boolean;
  ticketNo: string;
  parts: CancelledPartRow[];
  /** Parts already used / returned / closed — not shown, just counted. */
  settledCount: number;
  /** Opened straight after cancelling (wording only). */
  justCancelled: boolean;
  /** Branches offered for Move to Truck Stock, and the one picked to start with ("" = none). */
  truckStockBranches: string[];
  defaultBranch: string;
  onClose: () => void;
  /** Throws to keep the window open with the message. */
  onApply: (changes: CancelledPartChoice[]) => Promise<void>;
}

export function CancelledTicketPartsModal({ open, ticketNo, parts, settledCount, justCancelled, truckStockBranches, defaultBranch, onClose, onApply }: Props) {
  const [actions, setActions] = useState<Record<string, CancelledPartAction>>({});
  const [targets, setTargets] = useState<Record<string, { branch: string; storageLocation: string }>>({});
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    setActions(Object.fromEntries(parts.map((p) => [p.id, defaultCancelledPartAction(p)])));
    setTargets(Object.fromEntries(parts.map((p) => [p.id, { branch: defaultBranch, storageLocation: "" }])));
    setError(null);
  }, [open, parts, defaultBranch]);

  if (!open || typeof document === "undefined") return null;

  const changes: CancelledPartChoice[] = parts
    .map((part) => {
      const action = actions[part.id] ?? defaultCancelledPartAction(part);
      const t = targets[part.id] ?? { branch: defaultBranch, storageLocation: "" };
      return action === "truck-stock" ? { part, action, branch: t.branch, storageLocation: t.storageLocation } : { part, action };
    })
    .filter((c) => c.action !== "leave");
  const missingBranch = changes.filter((c) => c.action === "truck-stock" && !c.branch?.trim()).map((c) => c.part.partNo);
  const setTarget = (id: string, patch: Partial<{ branch: string; storageLocation: string }>) =>
    setTargets((prev) => ({ ...prev, [id]: { ...(prev[id] ?? { branch: defaultBranch, storageLocation: "" }), ...patch } }));

  const apply = async () => {
    if (changes.length === 0 || missingBranch.length > 0) return;
    setBusy(true);
    setError(null);
    try {
      await onApply(changes);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  return createPortal(
    <div className="fixed inset-0 z-50 grid place-items-center bg-black/70 p-4">
      <div className="w-full max-w-5xl rounded-md bg-slate-950 ring-1 ring-white/10 shadow-2xl flex flex-col max-h-[90vh]">
        <div className="bg-amber-600 text-white px-4 py-2 flex items-center justify-between rounded-t-md">
          <span className="font-semibold tracking-wide">Parts on a cancelled ticket — {ticketNo}</span>
          <button type="button" aria-label="Close" onClick={() => !busy && onClose()} className="text-white/90 hover:text-white text-lg leading-none px-2">
            ✕
          </button>
        </div>

        <p className="px-4 pt-3 text-sm text-slate-300">
          {justCancelled ? "This ticket is now cancelled." : "This ticket is cancelled."} Cancelling doesn't change its parts, so choose what
          happens to each one. Nothing changes until you press Apply.
        </p>

        <div className="overflow-auto px-4 py-3">
          <table className="w-full text-sm">
            <thead className="bg-slate-800/60 text-slate-300 text-xs uppercase tracking-wide">
              <tr>
                <th className="px-2 py-1 text-left">Part No</th>
                <th className="px-2 py-1 text-left">Description</th>
                <th className="px-2 py-1 text-left">Distributor</th>
                <th className="px-2 py-1 text-left">Status</th>
                <th className="px-2 py-1 text-left">PO #</th>
                <th className="px-2 py-1 text-left w-72">What to do</th>
              </tr>
            </thead>
            <tbody>
              {parts.map((part) => {
                const choices = cancelledPartChoices(part);
                const hint = cancelledPartHint(part);
                return (
                  <tr key={part.id} className="border-t border-white/5 align-top">
                    <td className="px-2 py-2 font-semibold text-slate-100">{part.partNo || "—"}</td>
                    <td className="px-2 py-2 text-slate-300">{part.partDesc || "—"}</td>
                    <td className="px-2 py-2 text-slate-300">{part.partDist || "—"}</td>
                    <td className="px-2 py-2 text-slate-300">{part.status || "(blank)"}</td>
                    <td className="px-2 py-2 text-slate-400">{part.poNo || "—"}</td>
                    <td className="px-2 py-2">
                      <select
                        value={actions[part.id] ?? choices[0]}
                        onChange={(e) => setActions((prev) => ({ ...prev, [part.id]: e.target.value as CancelledPartAction }))}
                        disabled={busy || choices.length === 1}
                        className="w-full rounded border border-white/15 bg-slate-900 px-2 py-1 text-sm text-slate-100 disabled:opacity-60"
                      >
                        {choices.map((c) => (
                          <option key={c} value={c}>{CANCELLED_PART_ACTION_LABELS[c]}</option>
                        ))}
                      </select>
                      {(actions[part.id] ?? choices[0]) === "truck-stock" && (
                        <div className="mt-1 flex gap-1">
                          <select
                            value={targets[part.id]?.branch ?? defaultBranch}
                            onChange={(e) => setTarget(part.id, { branch: e.target.value })}
                            disabled={busy}
                            aria-label="Truck Stock branch"
                            className={`w-1/2 rounded border bg-slate-900 px-2 py-1 text-xs text-slate-100 ${
                              targets[part.id]?.branch ?? defaultBranch ? "border-white/15" : "border-rose-500/60"
                            }`}
                          >
                            <option value="">Branch…</option>
                            {truckStockBranches.map((b) => (
                              <option key={b} value={b}>{b}</option>
                            ))}
                          </select>
                          <input
                            value={targets[part.id]?.storageLocation ?? ""}
                            onChange={(e) => setTarget(part.id, { storageLocation: e.target.value })}
                            disabled={busy}
                            placeholder="Storage location (optional)"
                            aria-label="Storage location"
                            className="w-1/2 rounded border border-white/15 bg-slate-900 px-2 py-1 text-xs text-slate-100 placeholder:text-slate-500"
                          />
                        </div>
                      )}
                      {hint && <div className="mt-1 text-[11px] leading-snug text-slate-400">{hint}</div>}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
          {settledCount > 0 && (
            <p className="mt-2 text-xs text-slate-500">
              {settledCount} other part{settledCount === 1 ? " is" : "s are"} already used, returned or closed. No change.
            </p>
          )}
        </div>

        {error && (
          <div className="mx-4 mb-2 rounded border border-rose-500/30 bg-rose-500/10 px-3 py-2 text-sm text-rose-300">{error}</div>
        )}

        <div className="px-4 py-3 border-t border-white/10 flex items-center justify-between gap-2">
          <span className="text-xs text-slate-400">
            {changes.length} of {parts.length} part{parts.length === 1 ? "" : "s"} will change
            {missingBranch.length > 0 && (
              <span className="ml-2 text-rose-300">· Pick a Truck Stock branch for {missingBranch.join(", ")}</span>
            )}
          </span>
          <div className="flex gap-2">
            <button
              type="button"
              onClick={() => !busy && onClose()}
              disabled={busy}
              className="rounded border border-white/15 bg-slate-800 px-4 py-1.5 text-sm font-semibold text-slate-200 hover:bg-slate-700 disabled:opacity-50"
            >
              Not now
            </button>
            <button
              type="button"
              onClick={() => void apply()}
              disabled={busy || changes.length === 0 || missingBranch.length > 0}
              className={`rounded border px-4 py-1.5 text-sm font-semibold transition ${
                !busy && changes.length > 0 && missingBranch.length === 0
                  ? "border-amber-400/40 bg-amber-600/30 text-amber-100 hover:bg-amber-600/50"
                  : "border-white/10 bg-slate-800 text-slate-500 cursor-not-allowed"
              }`}
            >
              {busy ? "Applying…" : "Apply"}
            </button>
          </div>
        </div>
      </div>
    </div>,
    document.body,
  );
}
