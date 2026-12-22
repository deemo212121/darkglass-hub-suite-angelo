/**
 * Overall Expenses ← payroll runs and technicians' reviewed reports (Tech / US
 * Office / PH Office Payroll), run when the page opens, after the Daily Mileage
 * sync (mileage already in its lines is taken out of the pay).
 * Plan in lib/branchPayroll.ts (planPayrollSync). READS payroll only;
 * writes ONLY Branch Bills — its own "AHS Payroll" bills. Never payroll.
 */

import { getCompanyUsers } from "./users";
import { addBranchExpense, appendBranchExpenseLines, deleteBranchExpense, getBranchExpenses } from "./branchExpenses";
import { getPayrollPays } from "./branchPayroll";
import { AHS_PAYROLL_VENDOR, payrollBillLine, payrollSyncNote, planPayrollSync, type PayrollSyncPlan } from "@/lib/branchPayroll";

export interface PayrollSyncResult {
  /** Bills made, changed or removed this time. */
  saved: number;
  manual: PayrollSyncPlan["manual"];
  noBranch: PayrollSyncPlan["noBranch"];
  belowZero: PayrollSyncPlan["belowZero"];
}

export async function autoSyncPayroll(): Promise<PayrollSyncResult> {
  const [existing, users] = await Promise.all([getBranchExpenses(), getCompanyUsers()]);
  const pays = await getPayrollPays("2000-01-01", "9999-12-31", users, existing);
  const plan = planPayrollSync(pays, existing);
  let saved = 0;
  for (const g of plan.create) {
    await addBranchExpense({
      branch: g.branch, category: g.category, otherLabel: "", vendor: AHS_PAYROLL_VENDOR, amount: g.total,
      // Filed in the month the pay period ends (it's paid after it ends).
      expenseDate: `${g.end.slice(0, 7)}-01`, periodStart: g.start, periodEnd: g.end, notes: payrollSyncNote(g), receipts: [],
    }, g.pays.map(payrollBillLine));
    saved++;
  }
  for (const g of plan.update) {
    await appendBranchExpenseLines(g.billId, g.total, g.pays.map(payrollBillLine), payrollSyncNote(g));
    saved++;
  }
  for (const id of plan.remove) {
    await deleteBranchExpense(id);
    saved++;
  }
  return { saved, manual: plan.manual, noBranch: plan.noBranch, belowZero: plan.belowZero };
}
