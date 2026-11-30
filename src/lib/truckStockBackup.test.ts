import { describe, expect, it } from "vitest";
import { truckStockBackupLabel, truckStockBackupSheets } from "./truckStockBackup";
import { parseTruckStockTables, type ImportTable } from "./truckStockFile";

// The Delete branch stock backup: one workbook, Truck Stock / Used / Missing
// tabs, from database rows — and Import reads it back the right way.

const rows = {
  stock: [
    { branch: "Atlanta", part_no: "WR55X10942", storage_location: "B3", description: "THERMISTOR", manufacturer: "GE", quantity: 2, status: "in_stock", notes: "", created_at: "2026-11-02T15:00:00Z" },
    { branch: "Atlanta", part_no: "00010664460001", storage_location: "", description: "BOARD", manufacturer: "", quantity: 1, status: "ebay", notes: "listed", created_at: null },
  ],
  used: [{ branch: "Atlanta", part_no: "WD21X32938", ticket_no: "SA-1", quantity: 1, used_date: "2026-11-20", tech: "Ana", storage_location: "A1", description: "CONTROL", notes: "" }],
  missing: [{ branch: "Atlanta", part_no: "WH49X10170", quantity: 1, description: "PUMP", storage_location: "C2", notes: "", reported_at: "2026-11-21T15:00:00Z", reported_by_name: "Ben", found_at: null, found_by_name: null }],
};

describe("truckStockBackupSheets", () => {
  it("makes the three tabs, sorted by branch then part #, part # kept as text", () => {
    const sheets = truckStockBackupSheets(rows);
    expect(sheets.map((s) => s.name)).toEqual(["Truck Stock", "Used", "Missing"]);
    expect(sheets[0].rows.map((r) => r[1])).toEqual(["00010664460001", "WR55X10942"]);
    expect(sheets[0].rows[1]).toEqual(["Atlanta", "WR55X10942", "B3", "THERMISTOR", "GE", 2, expect.any(String), "", expect.stringMatching(/^11\/2\/2026$/)]);
    expect(sheets[1].rows[0]).toEqual(["Atlanta", "WD21X32938", "SA-1", 1, "11/20/2026", "Ana", "A1", "CONTROL", "", "Used"]);
    expect(sheets[2].rows[0].slice(0, 7)).toEqual(["Atlanta", "WH49X10170", 1, "PUMP", "C2", "", "Missing"]);
  });

  it("Import reads it back: stock as stock, Used as used parts, Missing onto the Missing list (never the shelf)", () => {
    const tables: ImportTable[] = truckStockBackupSheets(rows).map((s) => ({
      name: s.name,
      rows: [s.headers, ...s.rows.map((r) => r.map((c) => String(c)))],
    }));
    const parsed = parseTruckStockTables(tables);
    expect(parsed.read).toEqual(["Truck Stock", "Used", "Missing"]);
    const stock = parsed.parts.find((p) => p.partNo === "WR55X10942");
    expect(stock).toMatchObject({ quantity: 2, storageLocation: "B3", status: "in_stock", canAdd: true });
    expect(parsed.used).toEqual([expect.objectContaining({ partNo: "WD21X32938", ticketNo: "SA-1", usedDate: "2026-11-20" })]);
    expect(parsed.missing).toEqual([expect.objectContaining({ partNo: "WH49X10170", quantity: 1 })]);
    const missingAsPart = parsed.parts.find((p) => p.partNo === "WH49X10170");
    expect(missingAsPart?.canAdd ?? false).toBe(false);
  });

  it("empty lists still give the three tabs (headers only)", () => {
    expect(truckStockBackupSheets({ stock: [], used: [], missing: [] }).map((s) => s.rows.length)).toEqual([0, 0, 0]);
  });
});

describe("truckStockBackupLabel", () => {
  it("names the file after the branch, the number of branches, or all", () => {
    expect(truckStockBackupLabel(["Jackson, MS"])).toBe("Jackson_MS");
    expect(truckStockBackupLabel(["Atlanta", "Columbus"])).toBe("2_branches");
    expect(truckStockBackupLabel()).toBe("all_branches");
  });
});
