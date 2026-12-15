/** Company expenses (migration 0483) — Expenses → Flash Tech → Other Expenses. */
import { supabase } from "./client";
import { parseBreakdown, type CompanyExpense, type CompanyExpenseBreakdown, type CompanyExpenseFile } from "@/lib/companyExpenses";

const COLUMNS_0483 = "id, amount, expense_date, category, branch, memo, account, receipts, import_source, created_by_name, created_at, updated_by_name";
/** Columns from later migrations — dropped from the read once it shows they aren't in yet (0494 breakdown, 0529 overall_decision). */
const laterColumns = new Set(["breakdown", "overall_decision"]);
const columnMissing = (msg: string, column: string) => msg.includes(column) && /does not exist|schema cache|could not find/i.test(msg);
const breakdownMissing = (msg: string) => columnMissing(msg, "breakdown");
const PAGE = 1000;

const needs0483 = (msg: string) =>
  /company_expenses/.test(msg) && /does not exist|schema cache|not find/i.test(msg)
    ? "Other Expenses needs migration 0483 — run it in the Supabase SQL Editor first."
    : msg;

function mapRow(r: any): CompanyExpense {
  return {
    id: r.id,
    amount: Number(r.amount) || 0,
    expenseDate: r.expense_date ?? "",
    category: r.category ?? "",
    branch: r.branch ?? "Company",
    memo: r.memo ?? "",
    account: r.account ?? "",
    receipts: (Array.isArray(r.receipts) ? r.receipts : [])
      .filter((f: any) => f && typeof f.url === "string")
      .map((f: any) => ({ url: f.url as string, path: typeof f.path === "string" ? f.path : null, name: typeof f.name === "string" ? f.name : "" })),
    importSource: r.import_source ?? null,
    createdByName: r.created_by_name ?? null,
    createdAt: r.created_at ?? "",
    updatedByName: r.updated_by_name ?? null,
    breakdown: parseBreakdown(r.breakdown),
    overallDecision: r.overall_decision === "add" || r.overall_decision === "skip" ? r.overall_decision : null,
  };
}

/** Every company expense, newest date first. Throws (with the migration hint) when the table is missing. */
export async function getCompanyExpenseRows(): Promise<CompanyExpense[]> {
  const all: CompanyExpense[] = [];
  for (let from = 0; ; from += PAGE) {
    const read = (columns: string) =>
      supabase
        .from("company_expenses")
        .select(columns)
        .order("expense_date", { ascending: false })
        .order("created_at", { ascending: false })
        // Lines of one import share the same time: without this, a page could repeat one and skip another.
        .order("id", { ascending: true })
        .range(from, from + PAGE - 1);
    const columns = () => [COLUMNS_0483, ...laterColumns].join(", ");
    let { data, error } = await read(columns());
    for (let gone = error && [...laterColumns].find((c) => columnMissing(error!.message, c)); gone; gone = error && [...laterColumns].find((c) => columnMissing(error!.message, c))) {
      laterColumns.delete(gone);
      ({ data, error } = await read(columns()));
    }
    if (error) throw new Error(needs0483(error.message));
    all.push(...(data ?? []).map(mapRow));
    if (!data || data.length < PAGE) break;
  }
  return all;
}

export type CompanyExpenseInput = Pick<CompanyExpense, "amount" | "expenseDate" | "category" | "branch" | "memo" | "account">;

const toDb = (e: CompanyExpenseInput) => ({
  amount: Math.round(e.amount * 100) / 100,
  expense_date: e.expenseDate,
  category: e.category.trim(),
  branch: e.branch.trim() || "Company",
  memo: e.memo.trim(),
  account: e.account.trim(),
});

/** Adds it and returns its id (attachments are uploaded under that id, then saved with setCompanyExpenseReceipts). */
export async function addCompanyExpense(e: CompanyExpenseInput): Promise<string> {
  const { data, error } = await supabase.from("company_expenses").insert(toDb(e)).select("id").single();
  if (error) throw new Error(needs0483(error.message));
  return data.id as string;
}

export async function setCompanyExpenseReceipts(id: string, receipts: CompanyExpenseFile[]): Promise<void> {
  const { error } = await supabase
    .from("company_expenses")
    .update({ receipts: receipts.map((f) => ({ url: f.url, path: f.path, name: f.name })) })
    .eq("id", id);
  if (error) {
    throw new Error(/receipts/.test(error.message) && /column|schema cache/i.test(error.message)
      ? "Attachments need the latest migration 0483 (receipts column) - run it again in the Supabase SQL Editor."
      : needs0483(error.message));
  }
}

/** Saves the lines under one expense (migration 0494). */
export async function setCompanyExpenseBreakdown(id: string, b: CompanyExpenseBreakdown): Promise<void> {
  const clean = {
    columns: b.columns.map((c) => c.trim()),
    amountLabel: b.amountLabel.trim() || "Amount",
    lines: b.lines.map((l) => ({ cells: b.columns.map((_, i) => (l.cells[i] ?? "").trim()), amount: Math.round((Number(l.amount) || 0) * 100) / 100 })),
    ...(b.source && b.lines.length > 0 ? { source: b.source } : {}),
  };
  const { error } = await supabase.from("company_expenses").update({ breakdown: clean }).eq("id", id);
  if (error) {
    throw new Error(breakdownMissing(error.message)
      ? "The breakdown needs migration 0494_company_expense_breakdown.sql — run it in the Supabase SQL Editor first."
      : needs0483(error.message));
  }
}

export async function updateCompanyExpense(id: string, e: CompanyExpenseInput): Promise<void> {
  const { error } = await supabase.from("company_expenses").update(toDb(e)).eq("id", id);
  if (error) throw new Error(needs0483(error.message));
}

/** Overall Expenses: count this line in the total ("add"), leave it out ("skip"), or back to automatic (null). Only this column changes. */
export async function setCompanyExpenseOverallDecision(id: string, decision: "add" | "skip" | null): Promise<void> {
  const { data, error } = await supabase.from("company_expenses").update({ overall_decision: decision }).eq("id", id).select("id");
  if (error) {
    throw new Error(columnMissing(error.message, "overall_decision")
      ? "This button needs migration 0529_other_expenses_in_overall.sql — run it in the Supabase SQL Editor first."
      : needs0483(error.message));
  }
  if (!data?.length) throw new Error("Nothing was changed — only Accounting, Admin and Super Admin can do this.");
  laterColumns.add("overall_decision");
}

export async function deleteCompanyExpense(id: string): Promise<void> {
  const { error } = await supabase.from("company_expenses").delete().eq("id", id);
  if (error) throw new Error(needs0483(error.message));
}

/** Import Excel: saves in batches of 200; returns how many went in. */
export async function importCompanyExpenses(rows: CompanyExpenseInput[], source: string, onProgress?: (done: number) => void): Promise<number> {
  let done = 0;
  for (let i = 0; i < rows.length; i += 200) {
    const chunk = rows.slice(i, i + 200).map((r) => ({ ...toDb(r), import_source: source }));
    const { error } = await supabase.from("company_expenses").insert(chunk);
    if (error) throw new Error(`${needs0483(error.message)}${done ? ` (${done} saved before this)` : ""}`);
    done += chunk.length;
    onProgress?.(done);
  }
  return done;
}
