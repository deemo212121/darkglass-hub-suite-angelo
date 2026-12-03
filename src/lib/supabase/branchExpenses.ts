import { supabase } from "./client";
import type { BranchExpense, BranchExpenseCategory, BranchExpenseFile, BranchExpenseLine } from "@/lib/branchExpenses";

/** Accounting → Expenses → Other Expenses (migration 0444; line_items 0447). */

const BASE_SELECT =
  "id, branch, category, other_label, vendor, amount, expense_date, period_start, period_end, notes, receipts, created_by_name, created_at, updated_by_name, updated_at";
const SELECT = `${BASE_SELECT}, line_items, account_number`;

/** Before migration 0447 / 0452 there is no line_items / account_number column — the page still loads without them. */
const missingLineItems = (message: string) => /line_items|account_number/i.test(message);

function mapRow(r: any): BranchExpense {
  return {
    id: r.id,
    branch: r.branch,
    category: r.category,
    otherLabel: r.other_label ?? "",
    vendor: r.vendor ?? "",
    accountNumber: r.account_number ?? "",
    amount: Number(r.amount) || 0,
    expenseDate: r.expense_date,
    periodStart: r.period_start ?? null,
    periodEnd: r.period_end ?? null,
    notes: r.notes ?? "",
    receipts: Array.isArray(r.receipts) ? r.receipts : [],
    lineItems: Array.isArray(r.line_items) ? r.line_items : [],
    createdByName: r.created_by_name ?? null,
    createdAt: r.created_at,
    updatedByName: r.updated_by_name ?? null,
    updatedAt: r.updated_at,
  };
}

const friendly = (message: string) =>
  /branch_expenses|relation .* does not exist|schema cache/i.test(message) ? "Run migration 0444 in Supabase first." : message;

export async function getBranchExpenses(): Promise<BranchExpense[]> {
  const out: BranchExpense[] = [];
  let select = SELECT;
  for (let from = 0; ; from += 1000) {
    const { data, error } = await supabase
      .from("branch_expenses")
      .select(select)
      .order("expense_date", { ascending: false })
      .order("created_at", { ascending: false })
      .range(from, from + 999);
    if (error && select === SELECT && missingLineItems(error.message)) { select = BASE_SELECT; from -= 1000; continue; }
    if (error) throw new Error(friendly(error.message));
    out.push(...(data ?? []).map(mapRow));
    if (!data || data.length < 1000) break;
  }
  return out;
}

export interface BranchExpenseInput {
  branch: string;
  category: BranchExpenseCategory;
  otherLabel: string;
  vendor: string;
  /** Only sent when filled in, so saving still works before migration 0452. */
  accountNumber?: string;
  amount: number;
  expenseDate: string;
  periodStart: string | null;
  periodEnd: string | null;
  notes: string;
  receipts: BranchExpenseFile[];
}

const toRow = (i: BranchExpenseInput) => ({
  branch: i.branch.trim(),
  category: i.category,
  other_label: i.category === "other" ? i.otherLabel.trim() : "",
  vendor: i.vendor.trim(),
  amount: Math.round(i.amount * 100) / 100,
  expense_date: i.expenseDate,
  period_start: i.periodStart || null,
  period_end: i.periodEnd || null,
  notes: i.notes.trim(),
  receipts: i.receipts,
  ...(i.accountNumber?.trim() ? { account_number: i.accountNumber.trim() } : {}),
});

/**
 * company_id and who added it are stamped by the database (trigger, from the
 * signed-in profile) — never sent from here: the app's companyId is the
 * company's code (e.g. "COMP001"), not the uuid the column holds.
 */
export async function addBranchExpense(input: BranchExpenseInput, lineItems: BranchExpenseLine[] = []): Promise<string> {
  const row = lineItems.length ? { ...toRow(input), line_items: lineItems } : toRow(input);
  const { data, error } = await supabase.from("branch_expenses").insert(row).select("id").single();
  if (error && /account_number/i.test(error.message)) throw new Error("Run migration 0452 in Supabase first (it adds Account #).");
  if (error && lineItems.length && missingLineItems(error.message)) throw new Error("Run migration 0447 in Supabase first (it keeps each Car IQ transaction).");
  if (error) throw new Error(friendly(error.message));
  return (data as { id: string }).id;
}

export async function updateBranchExpense(id: string, input: BranchExpenseInput): Promise<void> {
  // Clearing an account # has to reach the database too (toRow leaves a blank one out).
  const row = input.accountNumber !== undefined ? { ...toRow(input), account_number: input.accountNumber.trim() } : toRow(input);
  const { error } = await supabase.from("branch_expenses").update(row).eq("id", id);
  if (error && /account_number/i.test(error.message)) throw new Error("Run migration 0452 in Supabase first (it adds Account #).");
  if (error) throw new Error(friendly(error.message));
}

export async function setBranchExpenseReceipts(id: string, receipts: BranchExpenseFile[]): Promise<void> {
  const { error } = await supabase.from("branch_expenses").update({ receipts }).eq("id", id);
  if (error) throw new Error(friendly(error.message));
}

/** Sync Expense Records: new records added to a bill it made before — its amount, lines and note move with them. */
export async function appendBranchExpenseLines(id: string, amount: number, lineItems: BranchExpenseLine[], notes: string): Promise<void> {
  const { error } = await supabase
    .from("branch_expenses")
    .update({ amount: Math.round(amount * 100) / 100, line_items: lineItems, notes })
    .eq("id", id);
  if (error && missingLineItems(error.message)) throw new Error("Run migration 0447 in Supabase first.");
  if (error) throw new Error(friendly(error.message));
}

/** Super Admin's "Delete all" — every bill in view, in batches. */
export async function deleteBranchExpenses(ids: string[]): Promise<void> {
  for (let i = 0; i < ids.length; i += 200) {
    const { error } = await supabase.from("branch_expenses").delete().in("id", ids.slice(i, i + 200));
    if (error) throw new Error(friendly(error.message));
  }
}

export async function deleteBranchExpense(id: string): Promise<void> {
  const { error } = await supabase.from("branch_expenses").delete().eq("id", id);
  if (error) throw new Error(friendly(error.message));
}

/**
 * The Car IQ purchases saved by Overall Expenses → Import Car IQ (the
 * transactions Excel), made between `from` and `to` ("YYYY-MM-DD") — for
 * giving a Car IQ invoice's lines their real purchase date. Read only.
 */
export async function getCarIqPurchases(from: string, to: string): Promise<BranchExpenseLine[]> {
  const out: BranchExpenseLine[] = [];
  for (let start = 0; ; start += 1000) {
    const { data, error } = await supabase
      .from("branch_expenses")
      .select("line_items, period_start, period_end, expense_date")
      .eq("category", "cariq_transactions")
      .range(start, start + 999);
    if (error) throw new Error(friendly(error.message));
    for (const r of data ?? []) {
      for (const l of (Array.isArray((r as any).line_items) ? (r as any).line_items : []) as BranchExpenseLine[]) {
        if (l && l.date >= from && l.date <= to) out.push(l);
      }
    }
    if (!data || data.length < 1000) break;
  }
  return out;
}
