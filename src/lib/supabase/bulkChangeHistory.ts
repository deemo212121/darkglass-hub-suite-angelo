/**
 * History + Revert for bulk deletes and imports (migration 0487):
 * Daily Mileage (Delete ticked trips, Import) and Truck Stock (Import).
 *
 * Before a bulk change, read the rows it will touch (readRows); after it,
 * read them again and save both copies (saveBulkChange). Revert puts each
 * row back — but only rows still exactly as the change left them; anything
 * edited since (approved, re-counted, sold…) is skipped and listed, so a
 * revert never overwrites newer work.
 */
import { supabase } from "./client";

export type BulkModule = "daily-mileage" | "truck-stock";
export type BulkAction = "delete" | "import";

export interface BulkEntry {
  table: string;
  id: string;
  /** null = the change added this row. */
  before: Record<string, unknown> | null;
  /** null = the change removed this row. */
  after: Record<string, unknown> | null;
}

export interface BulkChangeRecord {
  id: string;
  module: BulkModule;
  action: BulkAction;
  label: string;
  entries: BulkEntry[];
  added: number;
  updated: number;
  removed: number;
  changedByName: string;
  changedAt: string;
  revertedAt: string | null;
  revertedByName: string | null;
  revertNote: string | null;
}

export function isBulkHistoryMigrationMissing(message: string): boolean {
  return /bulk_change_history/i.test(message) && /does not exist|schema cache|could not find/i.test(message);
}

/** The rows with these ids, as they are now (id → row). */
export async function readRows(table: string, ids: string[]): Promise<Map<string, Record<string, unknown>>> {
  const out = new Map<string, Record<string, unknown>>();
  const unique = [...new Set(ids.filter(Boolean))];
  for (let i = 0; i < unique.length; i += 200) {
    const { data, error } = await supabase.from(table).select("*").in("id", unique.slice(i, i + 200));
    if (error) throw new Error(`${table}: ${error.message}`);
    for (const r of data ?? []) out.set(String((r as any).id), r as Record<string, unknown>);
  }
  return out;
}

/** before/after copies → entries; rows the same before and after are left out. */
export function diffEntries(table: string, before: Map<string, Record<string, unknown>>, after: Map<string, Record<string, unknown>>): BulkEntry[] {
  const out: BulkEntry[] = [];
  for (const id of new Set([...before.keys(), ...after.keys()])) {
    const b = before.get(id) ?? null;
    const a = after.get(id) ?? null;
    if (b && a && sameRow(b, a)) continue;
    out.push({ table, id, before: b, after: a });
  }
  return out;
}

/** Save one bulk change. Returns false (and saves nothing) when there's nothing to save. */
export async function saveBulkChange(input: { module: BulkModule; action: BulkAction; label: string; entries: BulkEntry[]; byName: string }): Promise<boolean> {
  if (input.entries.length === 0) return false;
  const { error } = await supabase.from("bulk_change_history").insert({
    module: input.module,
    action: input.action,
    label: input.label,
    entries: input.entries,
    added: input.entries.filter((e) => !e.before).length,
    updated: input.entries.filter((e) => e.before && e.after).length,
    removed: input.entries.filter((e) => !e.after).length,
    changed_by_name: input.byName,
  });
  if (error) throw new Error(error.message);
  return true;
}

/** Fails quietly (false) when migration 0487 hasn't been run — so the change itself still goes through. */
export async function trySaveBulkChange(input: Parameters<typeof saveBulkChange>[0]): Promise<{ saved: boolean; error?: string }> {
  try {
    return { saved: await saveBulkChange(input) };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    console.warn("Bulk change history not saved:", msg);
    return { saved: false, error: isBulkHistoryMigrationMissing(msg) ? "run migration 0487 in Supabase to keep History" : msg };
  }
}

export async function getBulkChangeHistory(module: BulkModule, limit = 50): Promise<BulkChangeRecord[]> {
  const { data, error } = await supabase
    .from("bulk_change_history")
    .select("*")
    .eq("module", module)
    .order("changed_at", { ascending: false })
    .limit(limit);
  if (error) throw new Error(error.message);
  return (data ?? []).map((r: any) => ({
    id: r.id,
    module: r.module,
    action: r.action,
    label: r.label ?? "",
    entries: r.entries ?? [],
    added: r.added ?? 0,
    updated: r.updated ?? 0,
    removed: r.removed ?? 0,
    changedByName: r.changed_by_name ?? "",
    changedAt: r.changed_at,
    revertedAt: r.reverted_at ?? null,
    revertedByName: r.reverted_by_name ?? null,
    revertNote: r.revert_note ?? null,
  }));
}

// Stamps the database sets on every write — not "a change" when comparing.
const IGNORED = new Set(["updated_at", "updated_by", "updated_by_name"]);
function sameRow(a: Record<string, unknown>, b: Record<string, unknown>): boolean {
  const keys = new Set([...Object.keys(a), ...Object.keys(b)]);
  for (const k of keys) {
    if (IGNORED.has(k)) continue;
    if (JSON.stringify(a[k] ?? null) !== JSON.stringify(b[k] ?? null)) return false;
  }
  return true;
}
// Columns a write may not carry (set by the database).
const writable = (r: Record<string, unknown>) => {
  const o = { ...r };
  for (const k of ["company_id", "created_at", "updated_at"]) delete o[k];
  return o;
};

/** Undo a bulk change. Rows edited since are skipped and listed. */
export async function revertBulkChange(
  rec: BulkChangeRecord,
  byName: string,
  describe: (e: BulkEntry) => string,
): Promise<{ restored: number; skipped: string[] }> {
  const skipped: string[] = [];
  let restored = 0;
  const byTable = new Map<string, BulkEntry[]>();
  for (const e of rec.entries) {
    if (!byTable.has(e.table)) byTable.set(e.table, []);
    byTable.get(e.table)!.push(e);
  }
  for (const [table, entries] of byTable) {
    const now = await readRows(table, entries.map((e) => e.id));
    const toDelete: string[] = [];
    const toInsert: Record<string, unknown>[] = [];
    const toUpdate: BulkEntry[] = [];
    for (const e of entries) {
      const cur = now.get(e.id) ?? null;
      if (!e.after) {
        // Removed by the change: put it back, unless it's there again.
        if (cur) skipped.push(`${describe(e)} (already there)`);
        else toInsert.push(writable(e.before!));
      } else if (!cur) {
        // Gone since: an added row is already undone; an updated one can't be.
        if (e.before) skipped.push(`${describe(e)} (deleted since)`);
      } else if (!sameRow(cur, e.after)) {
        skipped.push(`${describe(e)} (changed since)`);
      } else if (!e.before) {
        toDelete.push(e.id);
      } else {
        toUpdate.push(e);
      }
    }
    // Added rows go first (an import may have added a row with the same
    // branch + part # a removed one had), then removed rows come back, then
    // updated rows take their old values.
    for (let i = 0; i < toDelete.length; i += 200) {
      const { error } = await supabase.from(table).delete().in("id", toDelete.slice(i, i + 200));
      if (error) throw new Error(`${table}: ${error.message}`);
    }
    for (let i = 0; i < toInsert.length; i += 200) {
      const { error } = await supabase.from(table).insert(toInsert.slice(i, i + 200));
      if (error) throw new Error(`${table}: ${error.message}`);
    }
    for (const e of toUpdate) {
      const { error } = await supabase.from(table).update(writable(e.before!)).eq("id", e.id);
      if (error) throw new Error(`${table}: ${error.message}`);
    }
    restored += toDelete.length + toInsert.length + toUpdate.length;
  }
  const { error } = await supabase
    .from("bulk_change_history")
    .update({ reverted_at: new Date().toISOString(), reverted_by_name: byName, revert_note: skipped.length ? `Skipped: ${skipped.join("; ")}` : null })
    .eq("id", rec.id);
  if (error) throw new Error(error.message);
  return { restored, skipped };
}
