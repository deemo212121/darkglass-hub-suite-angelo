/** Duplicates taken out of Overall Expenses' total by hand (migration 0529). Rules in lib/overallRemoved.ts. */
import { supabase } from "./client";
import type { RemovedLine, TakeOut } from "@/lib/overallRemoved";

const TABLE = "overall_expense_removed";
const tableMissing = (msg: string) => msg.includes(TABLE) && /does not exist|schema cache|could not find/i.test(msg);
const friendly = (msg: string) =>
  tableMissing(msg) ? "Remove needs migration 0529_other_expenses_in_overall.sql. Run it in the Supabase SQL Editor first (again, if it was run before)." : msg;

/** Nothing is removed yet when the table isn't there. */
export async function getOverallRemoved(): Promise<RemovedLine[]> {
  const out: RemovedLine[] = [];
  for (let from = 0; ; from += 1000) {
    const { data, error } = await supabase.from(TABLE).select("key, twin, amount, label, removed_by_name, removed_at").order("removed_at").order("key").range(from, from + 999);
    if (error) { if (tableMissing(error.message)) return []; throw new Error(error.message); }
    out.push(...(data ?? []).map((r: any) => ({ key: r.key, twin: r.twin, amount: Number(r.amount) || 0, label: r.label ?? "", by: r.removed_by_name ?? "", at: r.removed_at ?? "" })));
    if (!data || data.length < 1000) return out;
  }
}

export async function addOverallRemoved(lines: TakeOut[], label: string): Promise<void> {
  const { data, error } = await supabase.from(TABLE).upsert(lines.map((l) => ({ key: l.key, twin: l.twin, amount: l.amount, label })), { onConflict: "company_id,key" }).select("key");
  if (error) throw new Error(friendly(error.message));
  if ((data?.length ?? 0) < lines.length) throw new Error("Nothing was removed. Only Accounting, Admin and Super Admin can do this.");
}

/** Count them in the total again. */
export async function putBackOverallRemoved(keys: string[]): Promise<void> {
  for (let i = 0; i < keys.length; i += 50) {
    const { error } = await supabase.from(TABLE).delete().in("key", keys.slice(i, i + 50));
    if (error) throw new Error(friendly(error.message));
  }
}
