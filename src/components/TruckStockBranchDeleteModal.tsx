/**
 * Logistics → Truck Stock → "Delete branch stock": wipe one or more
 * branches' lists for a clean reset (migration 0484). Admin and above only;
 * the Password Check "Truck Stock → Delete branch stock" (Every time by
 * default). Shows what's there and what's still connected (open pulls /
 * transfers / eBay listings — warned, not blocked), downloads a backup, then
 * deletes. Each branch gets its own History entry with Revert and Download.
 * A backup (Excel: Truck Stock, Used, Missing — src/lib/truckStockBackup.ts)
 * can also be downloaded any time for the picked branches or all of them.
 */
import { useEffect, useMemo, useState } from "react";
import { createPortal } from "react-dom";
import { AlertTriangle, Download, History, Loader2, Search, Trash2, Undo2, X } from "lucide-react";
import { PasswordGateModal } from "@/components/PasswordGateModal";
import { needsPassword } from "@/lib/passwordChecks";
import {
  deleteBranchStock,
  getBranchDeleteHistory,
  isBranchDeleteMigrationMissing,
  previewBranchesDelete,
  readTruckStockForBackup,
  revertBranchDelete,
  type BranchDeleteMode,
  type BranchDeletePreview,
  type BranchDeleteRecord,
} from "@/lib/supabase/truckStockBranchDelete";
import { logModuleActivity } from "@/lib/supabase/moduleActivityLog";
import { notifyBranchStockReset } from "@/lib/truckStockNotify";
import { downloadTruckStockBackup } from "@/lib/truckStockBackup";

// Set up on Password and Email Management → Password Checks (own login password or a set one; Every time by default).
const GATE_KEY = "truck-stock-branch-delete";
const plural = (n: number, one: string, many = `${one}s`) => `${n.toLocaleString()} ${n === 1 ? one : many}`;

export function TruckStockBranchDeleteModal({
  branchOptions,
  actorName,
  onChanged,
  onClose,
}: {
  branchOptions: string[];
  actorName: string;
  /** Reload the page's lists after a delete or revert. */
  onChanged: () => Promise<void> | void;
  onClose: () => void;
}) {
  const [tab, setTab] = useState<"delete" | "history">("delete");
  const [picked, setPicked] = useState<string[]>([]);
  const [search, setSearch] = useState("");
  const [mode, setMode] = useState<BranchDeleteMode>("stock");
  const [previews, setPreviews] = useState<BranchDeletePreview[] | null>(null);
  const [loadingPreview, setLoadingPreview] = useState(false);
  const [typed, setTyped] = useState("");
  const [askPassword, setAskPassword] = useState<null | { kind: "delete" } | { kind: "revert"; rec: BranchDeleteRecord }>(null);
  const [working, setWorking] = useState(false);
  const [progress, setProgress] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [history, setHistory] = useState<BranchDeleteRecord[] | null>(null);
  const [migrationMissing, setMigrationMissing] = useState(false);
  // Which backup is downloading: the picked branches, all of them, or a History entry's id.
  const [backingUp, setBackingUp] = useState<string | null>(null);

  const loadHistory = () =>
    getBranchDeleteHistory()
      .then((h) => { setHistory(h); setMigrationMissing(false); })
      .catch((err) => {
        const msg = err instanceof Error ? err.message : String(err);
        if (isBranchDeleteMigrationMissing(msg)) setMigrationMissing(true);
        else setError(msg);
        setHistory([]);
      });
  useEffect(() => { void loadHistory(); }, []);

  const pickedKey = [...picked].sort().join("|");
  useEffect(() => {
    setPreviews(null);
    setTyped("");
    if (picked.length === 0) return;
    let cancelled = false;
    setLoadingPreview(true);
    setError(null);
    previewBranchesDelete([...picked].sort())
      .then((p) => { if (!cancelled) setPreviews(p); })
      .catch((err) => { if (!cancelled) setError(err instanceof Error ? err.message : String(err)); })
      .finally(() => { if (!cancelled) setLoadingPreview(false); });
    return () => { cancelled = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pickedKey]);

  const shownBranches = useMemo(
    () => branchOptions.filter((b) => b.toLowerCase().includes(search.trim().toLowerCase())),
    [branchOptions, search],
  );
  const toggle = (b: string) => setPicked((prev) => (prev.includes(b) ? prev.filter((x) => x !== b) : [...prev, b]));

  const hasRows = (p: BranchDeletePreview) => p.stockRows.length > 0 || (mode === "all" && (p.usedRows.length > 0 || p.missingRows.length > 0));
  const toDelete = (previews ?? []).filter(hasRows);
  const totals = toDelete.reduce(
    (t, p) => ({ parts: t.parts + p.stockRows.length, units: t.units + p.units, used: t.used + p.usedRows.length, missing: t.missing + p.missingRows.length, ebay: t.ebay + p.ebayKeptUnits }),
    { parts: 0, units: 0, used: 0, missing: 0, ebay: 0 },
  );
  // One branch: type its name. Several: type "delete N branches".
  const confirmText = toDelete.length === 1 ? toDelete[0].branch : `delete ${toDelete.length} branches`;
  const confirmed = toDelete.length > 0 && typed.trim().toLowerCase() === confirmText.toLowerCase();

  const runDelete = async () => {
    if (toDelete.length === 0) return;
    setWorking(true);
    setError(null);
    setNotice(null);
    const done: string[] = [];
    try {
      // Fresh look right before deleting, so the copy saved is exactly what's removed.
      setProgress("Checking again…");
      const fresh = (await previewBranchesDelete(toDelete.map((p) => p.branch))).filter(hasRows);
      if (fresh.length === 0) {
        setNotice("Nothing is left to delete at the picked branches.");
        return;
      }
      // The backup is exactly what was just read (stock, Used and Missing of these branches).
      setProgress("Downloading the backup…");
      await downloadTruckStockBackup(
        { stock: fresh.flatMap((p) => p.stockRows), used: fresh.flatMap((p) => p.usedRows), missing: fresh.flatMap((p) => p.missingRows) },
        fresh.map((p) => p.branch),
        "truck_stock_before_delete",
      );
      for (const [i, p] of fresh.entries()) {
        setProgress(`Deleting ${p.branch} (${i + 1} of ${fresh.length})…`);
        await deleteBranchStock(p, mode, actorName);
        done.push(p.branch);
        void logModuleActivity({
          module: "truck-stock",
          actorName,
          action: "truck_stock_branch_deleted",
          targetType: "truck_stock",
          targetLabel: `${p.branch} — ${plural(p.stockRows.length, "part")}, ${plural(p.units, "unit")}${mode === "all" ? `, ${p.usedRows.length} used, ${p.missingRows.length} missing` : ""} (${mode === "all" ? "everything" : "stock only"})`,
          details: { branch: p.branch, mode, parts: p.stockRows.length, units: p.units, used: mode === "all" ? p.usedRows.length : 0, missing: mode === "all" ? p.missingRows.length : 0, keptForEbay: p.ebayKeptUnits, warnings: p.warnings },
        });
        void notifyBranchStockReset({ actorName, branch: p.branch, parts: p.stockRows.length });
      }
      setNotice(`Deleted ${done.join(", ")}. A backup downloaded, and each branch can be reverted from History.`);
      setPicked([]);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      setError(
        isBranchDeleteMigrationMissing(msg)
          ? "Run migration 0484_truck_stock_branch_deletes.sql in Supabase first — nothing was deleted."
          : `${done.length ? `Deleted ${done.join(", ")}, then stopped: ` : ""}${msg}`,
      );
    } finally {
      setProgress(null);
      setWorking(false);
      await onChanged();
      await loadHistory();
    }
  };

  // A backup any time: the picked branches, or every branch ("all"). Read fresh, not the page's list.
  const downloadBackup = async (which: "picked" | "all") => {
    setBackingUp(which);
    setError(null);
    setNotice(null);
    try {
      const branches = which === "all" ? undefined : [...picked].sort();
      const rows = await readTruckStockForBackup(branches);
      if (rows.stock.length + rows.used.length + rows.missing.length === 0) {
        setNotice("Nothing to back up — the picked branches have no Truck Stock, Used or Missing rows.");
        return;
      }
      await downloadTruckStockBackup(rows, branches);
      const where = !branches ? "all branches" : branches.length === 1 ? branches[0] : `${branches.length} branches`;
      setNotice(
        `Backup downloaded (${where}): ${plural(rows.stock.length, "Truck Stock row")}, ${rows.used.length.toLocaleString()} used, ${rows.missing.length.toLocaleString()} missing.`,
      );
    } catch (err) {
      setError(`The backup didn't download: ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setBackingUp(null);
    }
  };

  // What a delete removed, from the copy History keeps.
  const downloadDeleted = async (rec: BranchDeleteRecord) => {
    setBackingUp(rec.id);
    setError(null);
    try {
      const on = new Date(rec.deletedAt).toLocaleDateString("en-CA");
      // A row kept for eBay (_ebay_kept units stayed in stock): only the units removed; all kept = not removed.
      const stock = rec.stockRows.flatMap((r) => {
        const kept = Math.max(0, Number(r._ebay_kept) || 0);
        if (!kept) return [r];
        const removed = Math.max(0, (Number(r.quantity) || 0) - kept);
        return removed > 0 ? [{ ...r, quantity: removed }] : [];
      });
      await downloadTruckStockBackup({ stock, used: rec.usedRows, missing: rec.missingRows }, [rec.branch], `truck_stock_deleted_${on}`);
    } catch (err) {
      setError(`The download didn't work: ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setBackingUp(null);
    }
  };

  const runRevert = async (rec: BranchDeleteRecord) => {
    setWorking(true);
    setError(null);
    setNotice(null);
    try {
      const { restored, skipped } = await revertBranchDelete(rec, actorName);
      void logModuleActivity({
        module: "truck-stock",
        actorName,
        action: "truck_stock_branch_delete_reverted",
        targetType: "truck_stock",
        targetLabel: `${rec.branch} — ${restored} row(s) put back${skipped.length ? `, ${skipped.length} skipped` : ""}`,
        details: { branch: rec.branch, restored, skipped },
      });
      void notifyBranchStockReset({ actorName, branch: rec.branch, parts: restored, reverted: true });
      setNotice(
        `${rec.branch}: ${restored} row(s) put back.` +
          (skipped.length ? ` Skipped ${skipped.length} already there again: ${skipped.slice(0, 5).join("; ")}${skipped.length > 5 ? "…" : ""}` : ""),
      );
      await onChanged();
      await loadHistory();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setWorking(false);
    }
  };

  return createPortal(
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4" onClick={() => !working && onClose()}>
      <div className="w-full max-w-3xl max-h-[90vh] overflow-y-auto rounded-xl border border-white/10 bg-slate-900 shadow-2xl" onClick={(e) => e.stopPropagation()}>
        <div className="flex items-center justify-between border-b border-white/10 px-5 py-3">
          <h2 className="flex items-center gap-2 text-base font-semibold text-rose-200">
            <Trash2 className="h-4 w-4" /> Delete branch stock
          </h2>
          <button type="button" onClick={onClose} disabled={working} className="text-slate-400 hover:text-white disabled:opacity-40"><X className="h-4 w-4" /></button>
        </div>
        <div className="flex gap-1 border-b border-white/10 px-5 pt-2 text-sm">
          {(["delete", "history"] as const).map((t) => (
            <button
              key={t}
              type="button"
              onClick={() => setTab(t)}
              className={`-mb-px border-b-2 px-3 py-1.5 ${tab === t ? "border-rose-400 text-white" : "border-transparent text-slate-400 hover:text-white"}`}
            >
              {t === "delete" ? "Delete" : <span className="inline-flex items-center gap-1"><History className="h-3.5 w-3.5" /> History{history?.length ? ` (${history.length})` : ""}</span>}
            </button>
          ))}
        </div>

        <div className="space-y-3 px-5 py-4 text-sm">
          {migrationMissing && (
            <p className="rounded-md border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-xs text-amber-200">
              Run migration <code>0484_truck_stock_branch_deletes.sql</code> in Supabase first — until then nothing can be deleted (the copy for Revert has nowhere to go).
            </p>
          )}
          {error && <p className="rounded-md border border-red-500/30 bg-red-500/10 px-3 py-2 text-xs text-red-300">{error}</p>}
          {notice && <p className="rounded-md border border-emerald-500/30 bg-emerald-500/10 px-3 py-2 text-xs text-emerald-200">{notice}</p>}

          {tab === "delete" ? (
            <>
              <div className="flex flex-wrap items-center gap-2 rounded-md border border-sky-500/25 bg-sky-500/5 px-3 py-2">
                <Download className="h-4 w-4 shrink-0 text-sky-300" />
                <p className="mr-auto min-w-[12rem] flex-1 text-xs text-sky-100">
                  <span className="font-semibold">Download a backup</span> — an Excel copy of the Truck Stock, Used and Missing lists as they are now.
                  One also downloads by itself right before a delete.
                </p>
                <button
                  type="button"
                  onClick={() => void downloadBackup("picked")}
                  disabled={working || backingUp !== null || picked.length === 0}
                  title={picked.length === 0 ? "Pick branches below first" : undefined}
                  className="inline-flex items-center gap-1 rounded-md border border-sky-500/40 bg-sky-500/10 px-2.5 py-1 text-xs font-medium text-sky-200 hover:bg-sky-500/20 disabled:opacity-40"
                >
                  {backingUp === "picked" ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Download className="h-3.5 w-3.5" />}
                  Picked branches{picked.length > 0 ? ` (${picked.length})` : ""}
                </button>
                <button
                  type="button"
                  onClick={() => void downloadBackup("all")}
                  disabled={working || backingUp !== null}
                  className="inline-flex items-center gap-1 rounded-md border border-sky-500/40 bg-sky-500/10 px-2.5 py-1 text-xs font-medium text-sky-200 hover:bg-sky-500/20 disabled:opacity-40"
                >
                  {backingUp === "all" ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Download className="h-3.5 w-3.5" />}
                  All branches
                </button>
              </div>

              <div className="grid gap-4 sm:grid-cols-[1fr_auto]">
                <div>
                  <div className="flex items-center justify-between">
                    <span className="text-[11px] font-semibold uppercase tracking-wide text-slate-400">Branches {picked.length > 0 && <span className="text-rose-200">· {picked.length} picked</span>}</span>
                    {picked.length > 0 && (
                      <button type="button" onClick={() => setPicked([])} disabled={working} className="text-[11px] text-sky-300 hover:text-white">Clear</button>
                    )}
                  </div>
                  <div className="relative mt-1">
                    <Search className="pointer-events-none absolute left-2 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-slate-500" />
                    <input value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Find a branch…" className="glass-input w-full rounded-md py-1.5 pl-7 pr-2 text-sm" />
                  </div>
                  <div className="mt-1 max-h-44 overflow-y-auto rounded-md border border-white/10">
                    {shownBranches.length === 0 ? (
                      <p className="px-3 py-2 text-xs text-slate-500">No branch matches.</p>
                    ) : (
                      shownBranches.map((b) => (
                        <label key={b} className={`flex cursor-pointer items-center gap-2 px-3 py-1 text-sm hover:bg-white/5 ${picked.includes(b) ? "bg-rose-500/10 text-white" : "text-slate-300"}`}>
                          <input type="checkbox" checked={picked.includes(b)} onChange={() => toggle(b)} disabled={working} className="h-3.5 w-3.5 accent-rose-500" />
                          {b}
                        </label>
                      ))
                    )}
                  </div>
                </div>
                <div className="sm:w-60">
                  <span className="text-[11px] font-semibold uppercase tracking-wide text-slate-400">What to delete</span>
                  <div className="mt-1 space-y-1.5">
                    <label className="flex items-start gap-2 text-xs">
                      <input type="radio" checked={mode === "stock"} onChange={() => setMode("stock")} disabled={working} className="mt-0.5" />
                      <span><span className="font-semibold text-white">Stock only</span> — Used and Missing stay as history.</span>
                    </label>
                    <label className="flex items-start gap-2 text-xs">
                      <input type="radio" checked={mode === "all"} onChange={() => setMode("all")} disabled={working} className="mt-0.5" />
                      <span><span className="font-semibold text-rose-200">Everything</span> — stock, Used and Missing.</span>
                    </label>
                  </div>
                </div>
              </div>

              {loadingPreview && <p className="flex items-center gap-2 text-xs text-slate-400"><Loader2 className="h-3.5 w-3.5 animate-spin" /> Checking {plural(picked.length, "branch", "branches")}…</p>}

              {previews && previews.length > 0 && (
                <div className="space-y-2 rounded-md border border-white/10 bg-white/[0.03] px-3 py-2.5">
                  <p className="text-[11px] font-semibold uppercase tracking-wide text-slate-400">
                    Will be deleted: <span className="text-white">{plural(totals.parts, "part")}</span> ({plural(totals.units, "unit")})
                    {mode === "all" && <span className="text-rose-200"> + {totals.used} used, {totals.missing} missing</span>}
                  </p>
                  {totals.ebay > 0 && (
                    <p className="text-xs text-sky-200">
                      {plural(totals.ebay, "unit")} still Listed on eBay stay in stock, so the listings keep their part and sales still come off it.
                    </p>
                  )}
                  <div className="overflow-x-auto">
                    <table className="w-full text-xs">
                      <thead>
                        <tr className="border-b border-white/10 text-left text-[10px] uppercase tracking-wide text-slate-500">
                          <th className="px-2 py-1">Branch</th>
                          <th className="px-2 py-1 text-right">Parts</th>
                          <th className="px-2 py-1 text-right">Units</th>
                          <th className="px-2 py-1 text-right">Kept for eBay</th>
                          <th className={`px-2 py-1 text-right ${mode === "all" ? "" : "text-slate-600 line-through"}`}>Used</th>
                          <th className={`px-2 py-1 text-right ${mode === "all" ? "" : "text-slate-600 line-through"}`}>Missing</th>
                          <th className="px-2 py-1">Still connected</th>
                        </tr>
                      </thead>
                      <tbody>
                        {previews.map((p) => (
                          <tr key={p.branch} className="border-b border-white/5 align-top">
                            <td className="px-2 py-1.5 font-semibold text-white">{p.branch}{!hasRows(p) && <div className="text-[10px] font-normal text-slate-500">nothing to delete</div>}</td>
                            <td className="px-2 py-1.5 text-right tabular-nums">{p.stockRows.length}</td>
                            <td className="px-2 py-1.5 text-right tabular-nums">{p.units}</td>
                            <td className={`px-2 py-1.5 text-right tabular-nums ${p.ebayKeptUnits ? "text-sky-200" : "text-slate-600"}`}>{p.ebayKeptUnits}</td>
                            <td className={`px-2 py-1.5 text-right tabular-nums ${mode === "all" ? "" : "text-slate-600"}`}>{p.usedRows.length}</td>
                            <td className={`px-2 py-1.5 text-right tabular-nums ${mode === "all" ? "" : "text-slate-600"}`}>{p.missingRows.length}</td>
                            <td className="px-2 py-1.5">
                              {p.warnings.length === 0 ? (
                                <span className="text-emerald-300/80">—</span>
                              ) : (
                                p.warnings.map((w) => (
                                  <p key={w} className="flex items-start gap-1 text-amber-200"><AlertTriangle className="mt-0.5 h-3 w-3 shrink-0" /> {w}</p>
                                ))
                              )}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                  {mode === "all" && (totals.used > 0 || totals.missing > 0) && (
                    <p className="flex items-start gap-1.5 text-xs text-rose-200">
                      <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" /> Everything also removes these branches' Used and Missing history. Revert brings it back.
                    </p>
                  )}
                  {toDelete.some((p) => p.stockRows.length > 0) && (
                    <details className="text-xs text-slate-300">
                      <summary className="cursor-pointer text-slate-400">See the parts ({totals.parts.toLocaleString()})</summary>
                      {/* One section per branch, every part listed — none cut off. */}
                      <div className="mt-1 max-h-72 space-y-1 overflow-y-auto rounded border border-white/5 p-1">
                        {toDelete
                          .filter((p) => p.stockRows.length > 0)
                          .map((p) => (
                            <details key={p.branch} open={toDelete.length === 1}>
                              <summary className="cursor-pointer rounded bg-white/5 px-2 py-1 font-semibold text-white">
                                {p.branch} <span className="font-normal text-slate-400">· {plural(p.stockRows.length, "part")}</span>
                              </summary>
                              <table className="w-full text-[11px]">
                                <tbody>
                                  {p.stockRows.map((r) => (
                                    <tr key={r.id} className="border-b border-white/5">
                                      <td className="px-2 py-0.5 font-mono">{r.part_no}</td>
                                      <td className="px-2 py-0.5 text-slate-400">{r.description}</td>
                                      <td className="px-2 py-0.5 text-slate-500">{r.storage_location}</td>
                                      <td className="px-2 py-0.5 text-right tabular-nums">{r.quantity}</td>
                                    </tr>
                                  ))}
                                </tbody>
                              </table>
                            </details>
                          ))}
                      </div>
                    </details>
                  )}
                </div>
              )}

              {previews && toDelete.length > 0 && (
                <label className="block">
                  <span className="text-xs text-slate-300">Type <span className="font-semibold text-white">{confirmText}</span> to confirm</span>
                  <input value={typed} onChange={(e) => setTyped(e.target.value)} disabled={working} placeholder={confirmText} className="glass-input mt-1 w-full rounded-md px-2 py-1.5 text-sm" />
                </label>
              )}
              {previews && previews.length > 0 && toDelete.length === 0 && <p className="text-xs text-slate-400">Nothing to delete at the picked branches.</p>}

              <div className="flex items-center justify-end gap-2 pt-1">
                <p className="mr-auto text-[11px] text-slate-500">{progress ?? "Your password is asked, then a backup downloads before anything is deleted."}</p>
                <button type="button" onClick={onClose} disabled={working} className="btn text-sm px-4 py-2">Cancel</button>
                <button
                  type="button"
                  onClick={() => (needsPassword(GATE_KEY) ? setAskPassword({ kind: "delete" }) : void runDelete())}
                  disabled={!confirmed || working || migrationMissing}
                  className="inline-flex items-center gap-1.5 rounded-md bg-rose-600 px-4 py-2 text-sm font-semibold text-white hover:bg-rose-700 disabled:opacity-40"
                >
                  {working ? <Loader2 className="h-4 w-4 animate-spin" /> : <Trash2 className="h-4 w-4" />}
                  {toDelete.length > 1 ? `Delete ${toDelete.length} branches` : `Delete ${toDelete[0]?.branch ?? "branch"} stock`}
                </button>
              </div>
            </>
          ) : history === null ? (
            <p className="text-xs text-slate-400">Loading…</p>
          ) : history.length === 0 ? (
            <p className="py-6 text-center text-xs text-slate-400">No branch has been deleted yet.</p>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-xs">
                <thead>
                  <tr className="border-b border-white/10 text-left text-[10px] uppercase tracking-wide text-slate-400">
                    <th className="px-2 py-1.5">Branch</th>
                    <th className="px-2 py-1.5">What</th>
                    <th className="px-2 py-1.5">Deleted</th>
                    <th className="px-2 py-1.5"></th>
                  </tr>
                </thead>
                <tbody>
                  {history.map((h) => (
                    <tr key={h.id} className="border-b border-white/5 align-top">
                      <td className="px-2 py-2 font-semibold text-white">{h.branch}</td>
                      <td className="px-2 py-2">
                        {plural(h.parts, "part")}, {plural(h.units, "unit")}
                        {h.mode === "all" && <span className="text-rose-200"> + {h.usedCount} used, {h.missingCount} missing</span>}
                        <div className="text-[10px] text-slate-500">{h.mode === "all" ? "Everything" : "Stock only"}</div>
                      </td>
                      <td className="px-2 py-2 text-slate-300">
                        {h.deletedByName || "—"}
                        <div className="text-[10px] text-slate-500">{new Date(h.deletedAt).toLocaleString()}</div>
                      </td>
                      <td className="px-2 py-2 text-right">
                        <button
                          type="button"
                          disabled={working || backingUp !== null}
                          onClick={() => void downloadDeleted(h)}
                          title="Download what this delete removed (Excel: Truck Stock, Used, Missing)"
                          className="mb-1 inline-flex items-center gap-1 rounded-md border border-white/15 bg-white/5 px-2.5 py-1 text-[11px] font-medium text-slate-200 hover:bg-white/10 disabled:opacity-40"
                        >
                          {backingUp === h.id ? <Loader2 className="h-3 w-3 animate-spin" /> : <Download className="h-3 w-3" />} Download
                        </button>
                        <br />
                        {h.revertedAt ? (
                          <span className="text-[11px] text-emerald-300" title={h.revertNote || undefined}>
                            Reverted by {h.revertedByName || "—"}
                            <div className="text-[10px] text-slate-500">{new Date(h.revertedAt).toLocaleString()}</div>
                            {h.revertNote && <div className="max-w-[14rem] text-[10px] text-amber-200/80">{h.revertNote}</div>}
                          </span>
                        ) : (
                          <button
                            type="button"
                            disabled={working}
                            onClick={() => {
                              if (!confirm(`Put ${h.branch}'s deleted Truck Stock back (${plural(h.parts, "part")})?\n\nParts already in stock there again are skipped, so nothing is doubled.`)) return;
                              if (needsPassword(GATE_KEY)) setAskPassword({ kind: "revert", rec: h });
                              else void runRevert(h);
                            }}
                            className="inline-flex items-center gap-1 rounded-md border border-sky-500/40 bg-sky-500/10 px-2.5 py-1 text-[11px] font-medium text-sky-200 hover:bg-sky-500/20 disabled:opacity-40"
                          >
                            <Undo2 className="h-3 w-3" /> Revert
                          </button>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      </div>

      {askPassword && (
        <div onClick={(e) => e.stopPropagation()}>
          <PasswordGateModal
            gateKey={GATE_KEY}
            title={askPassword.kind === "delete" ? (toDelete.length > 1 ? `Delete ${toDelete.length} branches' Truck Stock` : `Delete ${toDelete[0]?.branch ?? ""} Truck Stock`) : `Revert ${askPassword.rec.branch}'s delete`}
            onUnlocked={() => {
              const job = askPassword;
              setAskPassword(null);
              if (job.kind === "delete") void runDelete();
              else void runRevert(job.rec);
            }}
            onCancel={() => setAskPassword(null)}
          />
        </div>
      )}
    </div>,
    document.body,
  );
}
