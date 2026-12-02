import { describe, expect, it } from "vitest";
import * as XLSX from "xlsx";
import {
  markOowAlreadySaved,
  normalizePaymentMethod,
  oowGroupTotals,
  oowSheetPeriod,
  oowTotalOff,
  oowTotals,
  oowYearByMonth,
  parseOowSheet,
  readOowDate,
  stateForLocation,
  type OowBranch,
} from "./oowPayments";

// Claims' real monthly sheets (CSV exports), read the way the page reads a file.
const NOV = `,,,,,,,,,,,,
,,,,,,,,,,,,
CLAIMED,DATE COLLECTED,TICKET#,LOCATION,STATE,DX,LABOR,PARTS,MILEAGE,TAX,TOTAL,PAYMENT METHOD,Remarks
11/2,11/2,O-9014984699,Memphis,TN,$240.00,$75.00,,,$30.71,$345.71,cc,
11/9,10/27,O-7348128070,Atlanta,,$240.00,,,$3.00,$18.83,$261.83,cc,
11/9,11/9,O-7348128070,Atlanta,,,$125.00,$500.00,,$48.44,$673.44,cc,
11/11,11/4,O-6622163149,Memphis,TN,$120.00,,,,$11.70,$131.70,cc,
11/11,11/11,O-6622163149,Memphis,TN,,$80.00,$80.00,,$15.60,$175.60,cc,
11/11,11/4,O-6013170122-1,"Jackson, MS",,$120.00,,,,,$120.00,check,
11/11,11/11,O-6013170122-1,"Jackson, MS",,,$80.00,$360.00,,,$440.00,check,
11/11,10/13,O-2253336406-1,New Orleans,,$120.00,$80.00,,$12.00,$20.14,$232.14,cc,
11/11,11/11,O-2253336406-1,New Orleans,,,$80.00,$165.00,,$15.68,$260.68,cc,
11/13,11/12,O-2055156030BL,Birmingham,,$100.00,,,,,$100.00,cc,
11/18,10/1,O-3145371251-1,St. Louis,,$120.00,,,,,$120.00,cc,
11/18,11/13,O-2059072676BL,Birmingham,,$100.00,,,,,$100.00,cc,
11/18,11/18,O-2059072676BL,Birmingham,,,$70.00,$190.00,,,$260.00,cc,`;

const OCT = `,,,,,,,,,,,,,,,
,,,,,,,,,,,,,,,
CLAIMED,DATE COLLECTED,TICKET#,LOCATION,STATE,DX,LABOR,PARTS,MILEAGE,TAX,TOTAL,PAYMENT METHOD,Remarks,,STATE,SUM of TOTAL
10/6,10/2,O-2059997165BL-1,Birmingham,AL,,$60.00,$230.00,,,$290.00,cc,,,AL,"$1,750.60"
10/7,10/7,O-2567975539BL,Huntsville,AL,$100.00,,,,$9.00,$109.00,cc,,,FL,$166.56
10/12,10/1,O-3343398915BL,Montgomery,AL,$100.00,,,,$9.00,$109.00,cc,,,GA,$139.10
10/28,10/8,O-3344308613-1,Montgomery,AL,$120.00,$80.00,,,$18.00,$218.00,cc,,,MO,$120.00
10/12,10/12,O-3343398915BL,Montgomery,AL,,$50.00,$190.00,,$21.60,$261.60,cc,,,TN,"$1,384.45"
10/28,10/21,O-3344308613-1,Montgomery,AL,,$80.00,$500.00,,$52.20,$632.20,cc,,,VA,$127.20
10/21,10/21,O-3343206880,Montgomery,AL,$120.00,,,,$10.80,$130.80,check,,,Grand Total,"$3,687.91"
10/1,9/4,O-9088129529-2,Jacksonville,FL,$120.00,,,$36.40,$10.16,$166.56,cc,,,,
10/26,10/5,O-4785386967-1,Savannah,GA,$120.00,,,,$19.10,$139.10,cc,,,,
10/8,9/27,O-6365753984,St. Louis,MO,$120.00,,,,,$120.00,cc,,,,
10/1,9/22,O-8657654264BL,Chattanooga,TN,$100.00,,,,$9.75,$109.75,check,,,,
10/23,10/15,O-7062640455-1,Chattanooga,TN,$120.00,,,$20.20,$12.62,$152.82,cash,,,,
10/1,9/30,O-8657654264BL,Chattanooga,TN,,,$333.44,,,$333.44,check,,,,
10/23,10/23,O-7062640455-1,Chattanooga,TN,,$80.00,$44.03,,$11.16,$135.19,cash,,,,
10/16,10/6,O-4238831818BL,Chattanooga,TN,$100.00,,,,$9.25,$109.25,check,,,,
10/16,10/16,O-4238831818BL,Chattanooga,TN,,$80.00,$320.00,,$37.00,$437.00,check,,,,
10/15,10/15,O-6154262461BL-1,Nashville,TN,$100.00,,,,$7.00,$107.00,cc,,,,
10/9,10/9,O-9738369062,Norfolk,VA,$120.00,,,,$7.20,$127.20,cc,,,,`;

const SEPT = `,,,,,,,,,,,,,,,,STATE,SUM of TOTAL
,,,,,,,,,,,,,,,,AL,"$1,823.04"
CLAIMED,DATE COLLECTED,TICKET#,LOCATION,STATE,DX,LABOR,PARTS,MILEAGE,TAX,TOTAL,PAYMENT METHOD,Remarks,,,,FL,$430.05
9/3,8/24,O-3347991909BL,Montgomery,AL,$100.00,,,,$9.00,$109.00,cc,,,,,GA,$163.80
9/3,9/3,O-3347991909BL,Montgomery,AL,,$80.00,$80.00,,$14.40,$174.40,cc,,,,,MO,$120.00
9/4,9/3,O-2052811722BL,Birmingham,AL,$100.00,,,,,$100.00,cc,,,,,TN,"$2,188.20"
9/10,9/10,O-2282079442,Mobile,AL,$120.00,,,$81.60,$14.11,$215.71,check,,,,,VA,$133.56
9/15,9/8,O-3027432671BL,Montgomery,AL,$100.00,,,,$9.00,$109.00,cc,,,,,Grand Total,"$4,858.65"
9/24,9/24,O-2283342325,Mobile,AL,$120.00,,,$52.80,$11.33,$184.13,check,,,,,,
9/24,8/10,O-3345460438BL-2,Montgomery,AL,$100.00,,,,,$100.00,cc,,,,,,
9/30,9/4,O-2055680268BL,Birmingham,AL,$100.00,,,,,$100.00,check,,,,,,
9/30,9/30,O-2055680268BL,Birmingham,AL,,$100.00,$500.00,,,$600.00,check,,,,,,
9/30,9/30,O-3345313027,Huntsville,AL,$120.00,,,,$10.80,$130.80,cc,,,,,,
9/14,9/14,O-8502768564,Destin,FL,$120.00,$80.00,,$30.05,,$230.05,cc,,,,,,
9/28,9/28,O-4422269211,Jacksonville,FL,$120.00,,,$80.00,,$200.00,cash,,,,,,
9/17,9/17,O-7628229558,Columbus,GA,$120.00,,,$43.80,,$163.80,check,,,,,,
9/10,9/9,O-3144012347,St. Louis,MO,$120.00,,,,,$120.00,check,,,,,,
9/3,8/6,O-7274844811BL,Chattanooga,TN,$100.00,,,,$9.75,$109.75,cc,,,,,,
9/3,9/1,O-7274844811BL,Chattanooga,TN,,$60.00,$520.00,,$50.70,$630.70,cc,,,,,,
9/9,9/5,O-4233046210BL,Chattanooga,TN,$100.00,,,,$9.25,$109.25,check,,,,,,
9/14,9/14,O-615-715-9204,Nashville,TN,,$80.00,,,$7.80,$87.80,cc,,,,,,
9/15,6/8,O-9013511183-3,Memphis,TN,$120.00,,,,$11.70,$131.70,check,,,,,,
9/21,9/16,O-9893305348BL,Chattanooga,TN,$100.00,,,,$9.25,$109.25,cash,,,,,,
9/24,9/10,O-4233094319BL,Chattanooga,TN,$100.00,,,,$9.75,$109.75,cash,,,,,,
9/24,9/24,O-4233094319BL,Chattanooga,TN,,$140.00,$760.00,,,$900.00,check,,,,,,
9/28,9/26,O-3826512E1,Richmond,VA,$120.00,,,$6.00,$7.56,$133.56,cc,refunded 10/1,,,,,`;

const BRANCHES: OowBranch[] = [
  { location: "Atlanta", state: "GA" },
  { location: "Memphis", state: "TN" },
  { location: "Jackson,MS", state: "MS" },
  { location: "Jackson,TN", state: "TN" },
  { location: "New Orleans", state: "LA" },
  { location: "Birmingham", state: "AL" },
  { location: "St. Louis", state: "MO" },
];

/** What the page does with a chosen file. */
function readFile(name: string, csv: string) {
  const wb = XLSX.read(csv, { type: "string", raw: true });
  const rows = XLSX.utils.sheet_to_json<unknown[]>(wb.Sheets[wb.SheetNames[0]], { header: 1, defval: null, raw: true });
  return parseOowSheet(name, rows, BRANCHES, 2030)!;
}

describe("parseOowSheet — Claims' monthly sheets", () => {
  it("November: every payment, dates placed in 2026 (collected 10/27 for a 11/9 claim stays 2026)", () => {
    const rows = readFile("OOW - NOV 2026.csv", NOV);
    expect(rows).toHaveLength(13);
    expect(rows.every((r) => r.problems.length === 0 && r.warnings.length === 0)).toBe(true);
    expect(rows[1]).toMatchObject({ ticketNo: "O-7348128070", claimedDate: "2026-11-09", collectedDate: "2026-10-27", location: "Atlanta", state: "GA", dx: 240, mileage: 3, tax: 18.83, total: 261.83, paymentMethod: "cc" });
    expect(oowTotals(rows)).toMatchObject({ payments: 13, tickets: 8, total: 3221.1 });
  });

  it("fills a blank State from the branch, and uses AHS's branch spelling", () => {
    const rows = readFile("OOW - NOV 2026.csv", NOV);
    const jackson = rows.find((r) => r.ticketNo === "O-6013170122-1")!;
    expect(jackson).toMatchObject({ location: "Jackson,MS", state: "MS", paymentMethod: "check" });
    expect(rows.find((r) => r.ticketNo === "O-3145371251-1")).toMatchObject({ state: "MO", collectedDate: "2026-10-01" });
  });

  it("October: by-state totals match the sheet's own pivot (SUM of TOTAL), and the pivot's columns are ignored", () => {
    const rows = readFile("OOW - OCT 2026.csv", OCT);
    expect(rows).toHaveLength(18);
    expect(rows.every((r) => r.problems.length === 0)).toBe(true);
    const byState = Object.fromEntries(oowGroupTotals(rows, (r) => r.state).map((g) => [g.key, g.totals.total]));
    expect(byState).toEqual({ AL: 1750.6, FL: 166.56, GA: 139.1, MO: 120, TN: 1384.45, VA: 127.2 });
    expect(oowTotals(rows).total).toBe(3687.91);
    expect(rows.find((r) => r.ticketNo === "O-9088129529-2")).toMatchObject({ claimedDate: "2026-10-01", collectedDate: "2026-09-04" });
  });

  it("September: pivot above the header row, remarks kept, a June collection stays in 2026", () => {
    const rows = readFile("OOW - SEPT 2026.csv", SEPT);
    expect(rows).toHaveLength(23);
    const byState = Object.fromEntries(oowGroupTotals(rows, (r) => r.state).map((g) => [g.key, g.totals.total]));
    expect(byState).toEqual({ AL: 1823.04, FL: 430.05, GA: 163.8, MO: 120, TN: 2188.2, VA: 133.56 });
    expect(oowTotals(rows).total).toBe(4858.65);
    expect(rows.find((r) => r.ticketNo === "O-9013511183-3")).toMatchObject({ claimedDate: "2026-09-15", collectedDate: "2026-06-08" });
    expect(rows.find((r) => r.ticketNo === "O-3826512E1")).toMatchObject({ remarks: "refunded 10/1", paymentMethod: "cc" });
    expect(rows.find((r) => r.ticketNo === "O-615-715-9204")).toMatchObject({ labor: 80, tax: 7.8, total: 87.8 });
  });

  it("a sheet without CLAIMED / TICKET# headers is not an OOW sheet", () => {
    expect(parseOowSheet("Pivot", [["STATE", "SUM of TOTAL"], ["AL", "$1.00"]], BRANCHES, 2026)).toBeNull();
  });

  it("flags rows it can't save and totals that don't add up", () => {
    const rows = parseOowSheet(
      "OOW - JAN 2027",
      [
        ["CLAIMED", "DATE COLLECTED", "TICKET#", "LOCATION", "STATE", "DX", "LABOR", "PARTS", "MILEAGE", "TAX", "TOTAL", "PAYMENT METHOD"],
        ["1/4", "12/28", "o-1", "Memphis", "", "$100.00", "", "", "", "", "$110.00", "Credit Card"],
        ["", "1/4", "O-2", "Memphis", "TN", "$100.00", "", "", "", "", "$100.00", "cash"],
        ["1/5", "1/5", "O-3", "Memphis", "TN", "", "", "", "", "", "", "cash"],
        ["", "", "", "", "", "", "", "", "", "", "$310.00", ""],
        ["TOTAL", "", "", "", "", "", "", "", "", "", "$310.00", ""],
      ],
      BRANCHES,
      2026,
    )!;
    expect(rows).toHaveLength(3);
    expect(rows[0]).toMatchObject({ ticketNo: "O-1", claimedDate: "2027-01-04", collectedDate: "2026-12-28", state: "TN", total: 110, paymentMethod: "cc", problems: [] });
    expect(rows[0].warnings[0]).toMatch(/sheet's total is kept/);
    expect(oowTotalOff(rows[0])).toBe(true);
    expect(rows[1].problems).toEqual(["No claimed date"]);
    expect(rows[2].problems).toEqual(["No amounts"]);
  });
});

describe("dates", () => {
  it("reads Excel day numbers, full dates and year-less ones", () => {
    expect(readOowDate(46328)).toEqual({ year: 2026, month: 11, day: 2 });
    expect(readOowDate("11/2/2026")).toEqual({ year: 2026, month: 11, day: 2 });
    expect(readOowDate("11/2/26")).toEqual({ year: 2026, month: 11, day: 2 });
    expect(readOowDate("2026-11-02")).toEqual({ year: 2026, month: 11, day: 2 });
    expect(readOowDate("11/2")).toEqual({ year: null, month: 11, day: 2 });
    expect(readOowDate("13/2")).toBeNull();
    expect(readOowDate("cc")).toBeNull();
  });

  it("takes the month and year from the sheet or file name", () => {
    expect(oowSheetPeriod("OOW - SEPT 2026.csv")).toEqual({ year: 2026, month: 9 });
    expect(oowSheetPeriod("OOW - NOV 2026")).toEqual({ year: 2026, month: 11 });
    expect(oowSheetPeriod("Sheet1")).toEqual({ year: null, month: null });
  });
});

describe("payment method, state", () => {
  it("normalizes what the sheets write", () => {
    expect(["cc", "CC", "Credit Card", "visa", "c.c."].map(normalizePaymentMethod)).toEqual(["cc", "cc", "cc", "cc", "cc"]);
    expect(["check", "Check #1042", "chk"].map(normalizePaymentMethod)).toEqual(["check", "check", "check"]);
    expect(normalizePaymentMethod("Cash")).toBe("cash");
    expect(normalizePaymentMethod("Zelle")).toBe("Zelle");
    expect(normalizePaymentMethod("")).toBe("");
  });

  it("state from a ', XX' ending or the branch list", () => {
    expect(stateForLocation("Jackson, TN", BRANCHES)).toBe("TN");
    expect(stateForLocation("st louis", BRANCHES)).toBe("MO");
    expect(stateForLocation("Nowhere", BRANCHES)).toBe("");
  });
});

describe("import again / report", () => {
  it("importing the same sheet twice adds nothing; a real repeat is added once the first is saved", () => {
    const rows = readFile("OOW - NOV 2026.csv", NOV);
    expect(markOowAlreadySaved(rows, rows).every((p) => p.alreadySaved)).toBe(true);
    const twice = [rows[0], { ...rows[0], rowNumber: 99 }];
    expect(markOowAlreadySaved(twice, [rows[0]]).map((p) => p.alreadySaved)).toEqual([true, false]);
  });

  it("a year's months, by claimed or collected date", () => {
    const rows = [...readFile("OOW - NOV 2026.csv", NOV), ...readFile("OOW - OCT 2026.csv", OCT)];
    const byClaimed = oowYearByMonth(rows, 2026, "claimed");
    expect(byClaimed).toHaveLength(12);
    expect(byClaimed[10].totals.total).toBe(3221.1);
    expect(byClaimed[9].totals.total).toBe(3687.91);
    const byCollected = oowYearByMonth(rows, 2026, "collected");
    // Collected in September, claimed in October: 9/4, 9/27, 9/22, 9/30.
    expect(byCollected[8].totals.payments).toBe(4);
  });
});
