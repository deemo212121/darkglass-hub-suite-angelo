/**
 * Logistics → Truck Stock → "Delete branch stock" (migration 0484): wipe one
 * branch's Truck Stock list for a clean reset. A full copy of what's removed
 * is saved first, so the History list can Revert it.
 *
 *  - mode "stock": only truck_stock rows; Used and Missing stay as history.
 *  - mode "all":   truck_stock + truck_stock_used + truck_stock_missing.
 *
 * eBay is always kept in sync: units still Listed on eBay are never deleted.
 * A row whose units are all Listed stays as it is; a row with some Listed
 * keeps just those units (same row, so the listing and a later sale still
 * use it). Each saved row carries _ebay_kept so Revert adds back only what
 * was removed, on top of whatever that row holds then.
 *
 * Revert puts back only rows that aren't there now (matched by branch + part
 * #, and for Used by ticket #), so stock added since the delete is never
 * doubled; the ones it skipped are returned.
 */
import { supabase } from "./client";
import { branchMatchKey } from "@/lib/branchName";
import { allocateOnEbay, getOnEbayCounts } from "./truckStockEbay";

export type BranchDeleteMode = "stock" | "all";

export interface BranchDeletePreview {
  branch: string;
  stockRows: any[];
  usedRows: any[];
  missingRows: any[];
  /** Units that will be removed (units Listed on eBay are kept). */
  units: number;
  /** Rows that keep some or all units because they're Listed on eBay: row id → units kept. */
  ebayKept: Map<string, number>;
  ebayKeptUnits: number;
  /** Things still connected to this branch's stock — warned about, not blocking. */
  warnings: string[];
}

export interface BranchDeleteRecord {
  id: string;
  branch: string;
  mode: BranchDeleteMode;
  parts: number;
  units: number;
  usedCount: number;
  missingCount: number;
  warnings: string[];
  deletedByName: string;
  deletedAt: string;
  revertedAt: string | null;
  revertedByName: string | null;
  revertNote: string | null;
  stockRows: any[];
  usedRows: any[];
  missingRows: any[];
}

export function isBranchDeleteMigrationMissing(message: string): boolean {
  return /truck_stock_branch_deletes/i.test(message) && /does not exist|schema cache|could not find/i.test(message);
}

async function readAll(table: string, filter?: (q: any) => any): Promise<any[]> {
  const all: any[] = [];
  for (let from = 0; ; from += 1000) {
    let q = supabase.from(table).select("*");
    if (filter) q = filter(q);
    const { data, error } = await q.order("id").range(from, from + 999);
    if (error) throw new Error(`${table}: ${error.message}`);
    all.push(...(data ?? []));
    if ((data ?? []).length < 1000) return all;
  }
}

const sameBranch = (key: string) => (r: any) => branchMatchKey(r.branch) === key;

/**
 * Every Truck Stock, Used and Missing row of these branches (matched like
 * the delete), or of every branch when none are given — read fresh, for a
 * backup download. A table that can't be read fails the whole read, so a
 * backup is never silently missing a part of it.
 */
export async function readTruckStockForBackup(branches?: string[]): Promise<{ stock: any[]; used: any[]; missing: any[] }> {
  const [stock, used, missing] = await Promise.all([readAll("truck_stock"), readAll("truck_stock_used"), readAll("truck_stock_missing")]);
  if (!branches) return { stock, used, missing };
  const keys = new Set(branches.map((b) => branchMatchKey(b)));
  const inBranches = (r: any) => keys.has(branchMatchKey(r.branch));
  return { stock: stock.filter(inBranches), used: used.filter(inBranches), missing: missing.filter(inBranches) };
}
const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/** Everything one branch holds, and what's still connected to it. */
export async function previewBranchDelete(branch: string): Promise<BranchDeletePreview> {
  return (await previewBranchesDelete([branch]))[0];
}

/** Same as previewBranchDelete for several branches, reading each table once. */
export async function previewBranchesDelete(branches: string[]): Promise<BranchDeletePreview[]> {
  const [stock, used, missing, pulls, transfers, ebay] = await Promise.all([
    readAll("truck_stock"),
    readAll("truck_stock_used").catch(() => []),
    readAll("truck_stock_missing").catch(() => []),
    supabase.from("truck_stock_pull_requests").select("part_no, branch, quantity, status").in("status", ["pending", "approved"]),
    supabase.from("truck_stock_transfer_requests").select("part_no, from_branch, to_branch, quantity, status").in("status", ["pending", "approved"]),
    getOnEbayCounts().catch(() => new Map<string, number>()),
  ]);
  // Which rows hold the units Listed on eBay — the same rows a sale is taken from.
  const onEbayByRow = allocateOnEbay(
    stock.map((r) => ({ id: r.id, branch: r.branch, partNo: r.part_no, quantity: Number(r.quantity) || 0, status: r.status })),
    ebay,
  );
  return branches.map((branch) => {
    const key = branchMatchKey(branch);
    const stockRows = stock.filter(sameBranch(key));
    const warnings: string[] = [];
    const pullRows = (pulls.data ?? []).filter(sameBranch(key));
    const pendingPulls = pullRows.filter((p: any) => p.status === "pending");
    const transitPulls = pullRows.filter((p: any) => p.status === "approved");
    if (pendingPulls.length)
      warnings.push(`${plural(pendingPulls.length, "pending part pull")} reserved from this branch (${pendingPulls.map((p: any) => p.part_no).slice(0, 5).join(", ")}). If one is rejected later, its units are added back as a new row.`);
    if (transitPulls.length) warnings.push(`${plural(transitPulls.length, "part pull")} from this branch still in transit.`);
    const tr = (transfers.data ?? []).filter((t: any) => branchMatchKey(t.from_branch) === key || branchMatchKey(t.to_branch) === key);
    if (tr.length) warnings.push(`${plural(tr.length, "open transfer")} to or from this branch.`);
    const ebayKept = new Map<string, number>();
    for (const r of stockRows) {
      const n = Math.min(onEbayByRow.get(r.id) ?? 0, Math.max(0, Number(r.quantity) || 0));
      if (n > 0) ebayKept.set(r.id, n);
    }
    const ebayKeptUnits = [...ebayKept.values()].reduce((a, b) => a + b, 0);
    const total = stockRows.reduce((sum, r) => sum + Math.max(0, Number(r.quantity) || 0), 0);
    return {
      branch,
      stockRows,
      usedRows: used.filter(sameBranch(key)),
      missingRows: missing.filter(sameBranch(key)),
      units: total - ebayKeptUnits,
      ebayKept,
      ebayKeptUnits,
      warnings,
    };
  });
}

async function deleteIds(table: string, ids: string[]) {
  for (let i = 0; i < ids.length; i += 200) {
    const { error } = await supabase.from(table).delete().in("id", ids.slice(i, i + 200));
    if (error) throw new Error(`${table}: ${error.message}`);
  }
}

/** Saves the copy, then deletes. Returns the history record's id. */
export async function deleteBranchStock(preview: BranchDeletePreview, mode: BranchDeleteMode, byName: string): Promise<string> {
  const used = mode === "all" ? preview.usedRows : [];
  const missing = mode === "all" ? preview.missingRows : [];
  const { data, error } = await supabase
    .from("truck_stock_branch_deletes")
    .insert({
      branch: preview.branch,
      mode,
      stock_rows: preview.stockRows.map((r) => (preview.ebayKept.has(r.id) ? { ...r, _ebay_kept: preview.ebayKept.get(r.id) } : r)),
      used_rows: used,
      missing_rows: missing,
      parts: preview.stockRows.length,
      units: preview.units,
      warnings: preview.warnings,
      deleted_by_name: byName,
    })
    .select("id")
    .single();
  if (error) throw new Error(error.message);
  // Missing first (it points at stock rows), then Used, then stock.
  await deleteIds("truck_stock_missing", missing.map((r) => r.id));
  await deleteIds("truck_stock_used", used.map((r) => r.id));
  // Rows with units on eBay keep just those units (all Listed = untouched); the rest go.
  for (const r of preview.stockRows) {
    const kept = preview.ebayKept.get(r.id);
    if (!kept || kept >= (Number(r.quantity) || 0)) continue;
    const { error: upErr } = await supabase.from("truck_stock").update({ quantity: kept }).eq("id", r.id);
    if (upErr) throw new Error(`truck_stock: ${upErr.message}`);
  }
  await deleteIds("truck_stock", preview.stockRows.filter((r) => !preview.ebayKept.has(r.id)).map((r) => r.id));
  return data.id;
}

function mapRecord(r: any): BranchDeleteRecord {
  return {
    id: r.id,
    branch: r.branch,
    mode: r.mode,
    parts: r.parts ?? 0,
    units: r.units ?? 0,
    usedCount: (r.used_rows ?? []).length,
    missingCount: (r.missing_rows ?? []).length,
    warnings: r.warnings ?? [],
    deletedByName: r.deleted_by_name ?? "",
    deletedAt: r.deleted_at,
    revertedAt: r.reverted_at ?? null,
    revertedByName: r.reverted_by_name ?? null,
    revertNote: r.revert_note ?? null,
    stockRows: r.stock_rows ?? [],
    usedRows: r.used_rows ?? [],
    missingRows: r.missing_rows ?? [],
  };
}

export async function getBranchDeleteHistory(limit = 50): Promise<BranchDeleteRecord[]> {
  const { data, error } = await supabase.from("truck_stock_branch_deletes").select("*").order("deleted_at", { ascending: false }).limit(limit);
  if (error) throw new Error(error.message);
  return (data ?? []).map(mapRecord);
}

// Columns a re-insert may carry (company_id / stamps come from the triggers).
const strip = (r: any, drop: string[]) => {
  const o: Record<string, unknown> = { ...r };
  for (const k of ["company_id", "created_at", "updated_at", "_ebay_kept", ...drop]) delete o[k];
  return o;
};

async function insertAll(table: string, rows: Record<string, unknown>[]) {
  for (let i = 0; i < rows.length; i += 200) {
    const { error } = await supabase.from(table).insert(rows.slice(i, i + 200));
    if (error) throw new Error(`${table}: ${error.message}`);
  }
}

/**
 * Put a delete back. Rows already there again (same branch + part #; Used:
 * + ticket #) are skipped and listed, so nothing is doubled.
 */
export async function revertBranchDelete(rec: BranchDeleteRecord, byName: string): Promise<{ restored: number; skipped: string[] }> {
  const key = branchMatchKey(rec.branch);
  const [stockNow, usedNow] = await Promise.all([
    readAll("truck_stock"),
    rec.usedRows.length ? readAll("truck_stock_used") : Promise.resolve([]),
  ]);
  const partKey = (r: any) => String(r.part_no ?? "").trim().toLowerCase();
  const keptOf = (r: any) => Math.max(0, Number(r._ebay_kept) || 0);
  const keptIds = new Set(rec.stockRows.filter((r) => keptOf(r) > 0).map((r) => r.id));
  // Rows kept for eBay are still the branch's own rows — they don't count as "back in stock".
  const haveStock = new Set(stockNow.filter((r) => sameBranch(key)(r) && !keptIds.has(r.id)).map(partKey));
  const haveIds = new Set(stockNow.map((r) => r.id));
  const nowById = new Map(stockNow.map((r) => [r.id, r]));
  const haveUsed = new Set(usedNow.filter(sameBranch(key)).map((r) => `${partKey(r)}|${String(r.ticket_no ?? "").trim().toLowerCase()}`));
  const skipped: string[] = [];

  // Rows kept for eBay: add back only the units that were removed, on top of what the row holds now
  // (so eBay sales since then still count).
  let topped = 0;
  for (const r of rec.stockRows) {
    const kept = keptOf(r);
    if (kept <= 0) continue;
    const removed = Math.max(0, (Number(r.quantity) || 0) - kept);
    if (removed <= 0) continue;
    const now = nowById.get(r.id);
    if (now) {
      const { error } = await supabase.from("truck_stock").update({ quantity: (Number(now.quantity) || 0) + removed }).eq("id", r.id);
      if (error) throw new Error(`truck_stock: ${error.message}`);
    } else {
      await insertAll("truck_stock", [strip({ ...r, quantity: removed }, [])]);
    }
    topped++;
  }
  const stock = rec.stockRows.filter((r) => {
    if (keptOf(r) > 0) return false;
    if (haveStock.has(partKey(r))) { skipped.push(`${r.part_no} (already in stock again)`); return false; }
    return true;
  });
  const used = rec.usedRows.filter((r) => {
    if (haveUsed.has(`${partKey(r)}|${String(r.ticket_no ?? "").trim().toLowerCase()}`)) { skipped.push(`${r.part_no} Used on ${r.ticket_no || "—"} (already there)`); return false; }
    return true;
  });
  // Same ids back, so Missing rows can point at their stock rows again.
  await insertAll("truck_stock", stock.map((r) => strip(r, [])));
  await insertAll("truck_stock_used", used.map((r) => strip(r, [])));
  const restoredIds = new Set([...haveIds, ...stock.map((r) => r.id)]);
  await insertAll(
    "truck_stock_missing",
    rec.missingRows.map((r) => strip({ ...r, truck_stock_id: restoredIds.has(r.truck_stock_id) ? r.truck_stock_id : null }, [])),
  );
  const restored = topped + stock.length + used.length + rec.missingRows.length;
  const { error } = await supabase
    .from("truck_stock_branch_deletes")
    .update({ reverted_at: new Date().toISOString(), reverted_by_name: byName, revert_note: skipped.length ? `Skipped: ${skipped.join("; ")}` : null })
    .eq("id", rec.id);
  if (error) throw new Error(error.message);
  return { restored, skipped };
}
