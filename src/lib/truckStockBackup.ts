/**
 * Truck Stock backup file: one Excel workbook with a Truck Stock, a Used and
 * a Missing tab, built from the database rows (as read by
 * readTruckStockForBackup, or the copy a branch delete saved). The Truck
 * Stock and Used tabs have the page's Export columns, so Import reads them
 * back; the Missing tab says "Missing" in its Status column, so Import puts
 * those on the Missing list, not on the shelf.
 */
import {
  TRUCK_STOCK_EXPORT_HEADERS,
  TRUCK_STOCK_USED_EXPORT_HEADERS,
  downloadTruckStockWorkbook,
  usedDateText,
  type WorkbookSheet,
} from "@/lib/truckStockFile";
import { truckStockStatusOption } from "@/lib/truckStockOptions";
import { toTruckStockStatus } from "@/lib/supabase/truckStock";

export const TRUCK_STOCK_MISSING_BACKUP_HEADERS = ["Branch", "Part No", "Qty", "Description", "Stored At", "Notes", "Status", "Reported", "Reported By", "Found", "Found By"];

/** Database rows (snake_case, as stored). */
export type TruckStockBackupRows = { stock: any[]; used: any[]; missing: any[] };

const text = (v: unknown) => (v == null ? "" : String(v));
const qty = (v: unknown) => Number(v ?? 0) || 0;
const day = (iso: unknown) => {
  if (!iso) return "";
  const d = new Date(String(iso));
  return Number.isNaN(d.getTime()) ? "" : d.toLocaleDateString("en-US");
};
const byBranchThenPart = (a: any, b: any) =>
  text(a.branch).localeCompare(text(b.branch)) || text(a.part_no).localeCompare(text(b.part_no), undefined, { numeric: true });

export function truckStockBackupSheets(rows: TruckStockBackupRows): WorkbookSheet[] {
  return [
    {
      name: "Truck Stock",
      headers: TRUCK_STOCK_EXPORT_HEADERS,
      rows: [...rows.stock].sort(byBranchThenPart).map((r) => [
        text(r.branch),
        text(r.part_no),
        text(r.storage_location),
        text(r.description),
        text(r.manufacturer),
        qty(r.quantity),
        truckStockStatusOption(toTruckStockStatus(r.status)).label,
        text(r.notes),
        day(r.created_at),
      ]),
    },
    {
      name: "Used",
      headers: TRUCK_STOCK_USED_EXPORT_HEADERS,
      rows: [...rows.used].sort(byBranchThenPart).map((r) => [
        text(r.branch),
        text(r.part_no),
        text(r.ticket_no),
        qty(r.quantity),
        usedDateText(text(r.used_date)),
        text(r.tech),
        text(r.storage_location),
        text(r.description),
        text(r.notes),
        "Used",
      ]),
    },
    {
      name: "Missing",
      headers: TRUCK_STOCK_MISSING_BACKUP_HEADERS,
      rows: [...rows.missing].sort(byBranchThenPart).map((r) => [
        text(r.branch),
        text(r.part_no),
        qty(r.quantity),
        text(r.description),
        text(r.storage_location),
        text(r.notes),
        "Missing",
        day(r.reported_at),
        text(r.reported_by_name),
        day(r.found_at),
        text(r.found_by_name),
      ]),
    },
  ];
}

/** "Atlanta" → "Atlanta"; several → "3_branches"; none → "all_branches". Safe for a file name. */
export function truckStockBackupLabel(branches?: string[]): string {
  const label = !branches || branches.length === 0 ? "all_branches" : branches.length === 1 ? branches[0] : `${branches.length}_branches`;
  return label.replace(/[^A-Za-z0-9]+/g, "_").replace(/^_|_$/g, "");
}

/** Downloads `truck_stock_backup_<label>_<date>.xlsx` (or `<prefix>_<label>_<date>.xlsx`). */
export async function downloadTruckStockBackup(rows: TruckStockBackupRows, branches?: string[], prefix = "truck_stock_backup"): Promise<void> {
  await downloadTruckStockWorkbook(`${prefix}_${truckStockBackupLabel(branches)}`, truckStockBackupSheets(rows));
}
