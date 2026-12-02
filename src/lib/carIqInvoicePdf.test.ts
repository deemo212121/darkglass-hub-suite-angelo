import { describe, expect, it } from "vitest";
import { carIqBreakdown, parseCarIqInvoiceItems, type PdfTextItem } from "./carIqInvoicePdf";

// Positions copied from a real Car IQ / Element Pay invoice's Vehicle
// Activity Report (text columns share the heading's left edge, numbers its
// right edge); names and places made up.
const HEAD: Array<[string, number, number]> = [
  ["Date", 44, 13.6], ["Driver", 92, 17.7], ["Service", 146, 21.9], ["Location", 188, 25.1], ["Odometer", 339.1, 29.2],
  ["MPG", 384.5, 13.8], ["Product", 410, 23.1], ["Units", 465.1, 15.2], ["Unit Price", 494.1, 28.2], ["Amount", 544.2, 23],
];
const heading = (y: number): PdfTextItem[] => HEAD.map(([str, x, w]) => ({ str, x, y, w }));
const row = (y: number, date: string, driver: string, location: string, product: string, units: string, price: string, amount: string): PdfTextItem[] => [
  { str: date, x: 44, y, w: 31.5 },
  { str: driver, x: 92, y, w: 35 },
  { str: "Fuel", x: 146, y, w: 11.8 },
  { str: location, x: 188, y, w: 65 },
  { str: product, x: 410, y, w: 21.2 },
  // right-aligned: they start left of their heading
  { str: units, x: 480.3 - units.length * 3.1, y, w: units.length * 3.1 },
  { str: price, x: 522.3 - 19.9, y, w: 19.9 },
  { str: amount, x: 567.2 - 20.1, y, w: 20.1 },
];
const vehicle = (y: number, name: string, model: string, vin: string, total: string): PdfTextItem[] => [
  { str: name, x: 36, y, w: 64 },
  { str: model, x: 36, y: y - 9, w: 52 },
  { str: `Total: ${total}`, x: 116, y: y - 9, w: 43 },
  { str: vin, x: 36, y: y - 18, w: 61 },
];

const page3: PdfTextItem[] = [
  { str: "Invoice No. 1234567-000001", x: 402, y: 743, w: 170 },
  { str: "Billing Period", x: 524, y: 727, w: 48 },
  { str: "11/02/2026 - 11/08/2026", x: 476, y: 715, w: 97 },
  { str: "Vehicle Activity Report", x: 36, y: 680, w: 133 },
  { str: "Total", x: 404, y: 615, w: 20 },
  { str: "$180.00", x: 527, y: 615, w: 40 },
  ...vehicle(550, "1FAKEVIN00000001", "Other Make/Model", "1FAKEVIN00000001", "$100.00"),
  ...heading(517),
  row(501, "11/03/2026", "Pat Driver", "Shell – MEMPHIS, TN", "Regular", "15.794", "$3.799", "$60.00"),
  row(491, "11/02/2026", "Pat Driver", "Exxon – MEMPHIS, TN", "Regular Et", "10.5", "$3.809", "$40.00"),
].flat();
// The second vehicle's table runs onto the next page: heading repeated, no vehicle block.
const page4: PdfTextItem[] = [
  { str: "Invoice No. 1234567-000001", x: 402, y: 743, w: 170 },
  ...vehicle(700, "2005 Dodge Ram 2500", "2005 DODGE RAM 2500", "3FAKEVIN000706835", "$80.00"),
  ...heading(670),
  row(655, "11/04/2026", "Sam Tech", "Shell – SAVANNAH, GA", "Mid/Plus 2", "22.062", "$6.799", "$50.00"),
].flat();
const page5: PdfTextItem[] = [...heading(680), row(664, "11/02/2026", "Sam Tech", "Wawa – NORFOLK, VA", "Regular", "8.1", "$3.700", "$30.00")].flat();

describe("Car IQ invoice → breakdown", () => {
  const inv = parseCarIqInvoiceItems([[], [], page3, page4, page5])!;

  it("reads every purchase under the right heading, with its vehicle", () => {
    expect(inv.invoiceNo).toBe("1234567-000001");
    expect(inv.billingPeriod).toBe("11/02/2026 - 11/08/2026");
    expect(inv.total).toBe(180);
    expect(inv.purchases).toHaveLength(4);
    const ram = inv.purchases.find((p) => p.location.startsWith("Shell – SAVANNAH"))!;
    expect(ram).toMatchObject({ date: "11/04/2026", driver: "Sam Tech", service: "Fuel", product: "Mid/Plus 2", units: "22.062", unitPrice: "$6.799", amount: 50, vehicle: "2005 DODGE RAM 2500 · …706835" });
    // continued onto page 5 → still the Ram
    expect(inv.purchases.find((p) => p.location.startsWith("Wawa"))!.vehicle).toBe("2005 DODGE RAM 2500 · …706835");
    // "Other Make/Model" → the VIN
    expect(inv.purchases.find((p) => p.product === "Regular Et")!.vehicle).toBe("1FAKEVIN00000001");
    expect(inv.warnings).toEqual([]);
  });

  it("sorts by date and keeps the columns that have data", () => {
    const b = carIqBreakdown(inv);
    expect(b.columns).toEqual(["Date", "Driver", "Vehicle", "Service", "Location", "Product", "Units", "Unit Price"]);
    expect(b.lines.map((l) => l.cells[0])).toEqual(["11/02/2026", "11/02/2026", "11/03/2026", "11/04/2026"]);
    expect(b.lines.reduce((s, l) => s + l.amount, 0)).toBe(180);
  });

  it("flags totals that don't add up", () => {
    const short = parseCarIqInvoiceItems([page3.filter((i) => i.str !== "$40.00" && i.str !== "11/02/2026")])!;
    expect(short.warnings.join(" ")).toMatch(/add up to \$60\.00, the invoice says \$100\.00/);
    expect(short.warnings.join(" ")).toMatch(/invoice total is \$180\.00/);
  });

  it("isn't fooled by other PDFs", () => {
    expect(parseCarIqInvoiceItems([[{ str: "Payroll stub", x: 40, y: 700, w: 60 }]])).toBeNull();
  });
});
