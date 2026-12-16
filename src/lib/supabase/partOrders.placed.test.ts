import { beforeEach, describe, expect, it, vi } from "vitest";

// Once Marcone / Encompass has accepted an order, a failure to record it in
// AHS must not delete our PO row or look like "nothing happened" — a retry
// would order the parts twice.

const db = vi.hoisted(() => {
  const state = {
    inserts: [] as any[],
    deletes: 0,
    partUpdates: [] as Array<{ id: string; patch: any }>,
    failPartIds: new Set<string>(),
    failInsert: false,
  };
  const builder = (table: string) => {
    const q: { op: string; payload: any; filters: Record<string, unknown> } = { op: "select", payload: null, filters: {} };
    const run = () => {
      if (table === "part_orders" && q.op === "insert") {
        if (state.failInsert) return { error: { message: "insert blocked" } };
        state.inserts.push(q.payload);
        return { error: null };
      }
      if (table === "part_orders" && q.op === "delete") {
        state.deletes += 1;
        return { error: null };
      }
      if (table === "parts" && q.op === "update") {
        const id = String(q.filters.id);
        if (state.failPartIds.has(id)) return { error: { message: "permission denied" } };
        state.partUpdates.push({ id, patch: q.payload });
        return { error: null };
      }
      return { data: null, error: null };
    };
    const b: any = {
      select: () => b,
      insert: (p: any) => ((q.op = "insert"), (q.payload = p), b),
      update: (p: any) => ((q.op = "update"), (q.payload = p), b),
      delete: () => ((q.op = "delete"), b),
      eq: (k: string, v: unknown) => ((q.filters[k] = v), b),
      maybeSingle: async () => ({ data: null, error: null }),
      then: (resolve: any, reject: any) => Promise.resolve(run()).then(resolve, reject),
    };
    return b;
  };
  return { state, builder };
});

const api = vi.hoisted(() => ({
  marconeRequest: vi.fn(),
  encompassCreateOrder: vi.fn(),
  encompassOrderStatus: vi.fn(),
}));

vi.mock("./client", () => ({ supabase: { from: (t: string) => db.builder(t) } }));
vi.mock("@/lib/marconeApi", () => ({ marconeRequest: api.marconeRequest, marconeLookupPart: vi.fn() }));
vi.mock("@/lib/encompassApi", () => ({
  encompassCreateOrder: api.encompassCreateOrder,
  encompassOrderStatus: api.encompassOrderStatus,
  encompassLookupPart: vi.fn(),
}));

import { OrderPlacedNotSavedError, placeEncompassOrder, placeMarconeOrder, type MarconeOrderPayload } from "./partOrders";

const payload = (): MarconeOrderPayload => ({
  ticketNo: "SA-1",
  purchaseOrderNumber: "SA-1-AV",
  shipMethod: "FedEx Ground",
  shipTo: { name: "AHS", street1: "1 Main", street2: "", city: "Atlanta", state: "GA", zip: "30303", phone: "", email: "" },
  lineItems: [
    { partId: "p1", partNumber: "WH1", description: "Pump", quantity: 1, unitPrice: 10, make: "GEH" },
    { partId: "p2", partNumber: "WH2", description: "Belt", quantity: 1, unitPrice: 5, make: "GEH" },
  ],
} as MarconeOrderPayload);

beforeEach(() => {
  vi.stubEnv("VITE_MARCONE_ACCOUNT_NUMBER", "162468");
  Object.assign(db.state, { inserts: [], deletes: 0, partUpdates: [], failPartIds: new Set<string>(), failInsert: false });
  api.marconeRequest.mockReset().mockResolvedValue({ success: true, data: { orderNumbers: ["78999999"] } });
  api.encompassCreateOrder.mockReset().mockResolvedValue({ success: true });
  api.encompassOrderStatus.mockReset().mockResolvedValue({ records: [{ orderNumber: "E555", parts: [] }] });
});

describe("placeMarconeOrder", () => {
  it("saves the PO and marks every part PO Made with Marcone's order #", async () => {
    const r = await placeMarconeOrder(payload());
    expect(r.affectedPartIds).toEqual(["p1", "p2"]);
    expect(db.state.inserts).toHaveLength(1);
    expect(db.state.partUpdates.map((u) => [u.id, u.patch.status, u.patch.po_no, u.patch.order_no, u.patch.ship_method])).toEqual([
      ["p1", "PO Made", "SA-1-AV", "78999999", "FedEx Ground"],
      ["p2", "PO Made", "SA-1-AV", "78999999", "FedEx Ground"],
    ]);
  });

  it("to Customer Home: the parts go to CX Home, the PO row stays PO Made", async () => {
    await placeMarconeOrder({ ...payload(), toCustomerHome: true });
    expect(db.state.partUpdates.map((u) => [u.id, u.patch.status, u.patch.po_no])).toEqual([
      ["p1", "CX Home", "SA-1-AV"],
      ["p2", "CX Home", "SA-1-AV"],
    ]);
    expect(db.state.inserts.map((o) => o.status)).toEqual(["PO Made"]);
  });

  it("to Customer Home: a part that won't update says to set it to CX Home by hand", async () => {
    db.state.failPartIds.add("p1");
    const err = await placeMarconeOrder({ ...payload(), toCustomerHome: true }).catch((e) => e);
    expect(err.message).toMatch(/Set it to CX Home with PO SA-1-AV on the ticket/);
  });

  it("a part that won't update keeps the PO row, still updates the others, and says the order WAS placed", async () => {
    db.state.failPartIds.add("p1");
    const err = await placeMarconeOrder(payload()).catch((e) => e);
    expect(err).toBeInstanceOf(OrderPlacedNotSavedError);
    expect(err.message).toMatch(/Marcone order 78999999 for PO SA-1-AV WAS placed/);
    expect(err.message).toMatch(/WH1 \(permission denied\)/);
    expect(err.message).toMatch(/Don't place it again/);
    expect(err.poNo).toBe("SA-1-AV");
    expect(db.state.deletes).toBe(0);
    expect(db.state.inserts).toHaveLength(1);
    expect(db.state.partUpdates.map((u) => u.id)).toEqual(["p2"]);
  });

  it("a PO row that won't save still reports the order as placed", async () => {
    db.state.failInsert = true;
    const err = await placeMarconeOrder(payload()).catch((e) => e);
    expect(err).toBeInstanceOf(OrderPlacedNotSavedError);
    expect(err.message).toMatch(/WAS placed, but AHS couldn't save it: insert blocked/);
    expect(err.message).toMatch(/Add PO SA-1-AV in PO Management/);
  });

  it("an order Marcone declined is a plain error — nothing saved, safe to retry", async () => {
    api.marconeRequest.mockResolvedValue({ success: true, data: { orderNumbers: [], reason: "Out of stock" } });
    const err = await placeMarconeOrder(payload()).catch((e) => e);
    expect(err).not.toBeInstanceOf(OrderPlacedNotSavedError);
    expect(err.message).toMatch(/Out of stock/);
    expect(db.state.inserts).toHaveLength(0);
    expect(db.state.partUpdates).toHaveLength(0);
  });
});

describe("placeEncompassOrder", () => {
  it("a part that won't update keeps the PO row and says the order WAS placed", async () => {
    db.state.failPartIds.add("p2");
    const err = await placeEncompassOrder(payload()).catch((e) => e);
    expect(err).toBeInstanceOf(OrderPlacedNotSavedError);
    expect(err.message).toMatch(/Encompass order E555 for PO SA-1-AV WAS placed and is in PO Management/);
    expect(err.message).toMatch(/WH2 \(permission denied\)/);
    expect(db.state.deletes).toBe(0);
    expect(db.state.partUpdates.map((u) => u.id)).toEqual(["p1"]);
  });

  it("to Customer Home: the parts go to CX Home, the PO row stays PO Made", async () => {
    await placeEncompassOrder({ ...payload(), toCustomerHome: true });
    expect(db.state.partUpdates.map((u) => u.patch.status)).toEqual(["CX Home", "CX Home"]);
    expect(db.state.inserts.map((o) => o.status)).toEqual(["PO Made"]);
  });

  it("not ticked: the parts stay PO Made", async () => {
    await placeEncompassOrder({ ...payload(), toCustomerHome: false });
    expect(db.state.partUpdates.map((u) => u.patch.status)).toEqual(["PO Made", "PO Made"]);
  });

  it("a failed createOrder is a plain error — nothing saved", async () => {
    api.encompassCreateOrder.mockResolvedValue({ success: false, error: "bad ship-to" });
    const err = await placeEncompassOrder(payload()).catch((e) => e);
    expect(err).not.toBeInstanceOf(OrderPlacedNotSavedError);
    expect(db.state.inserts).toHaveLength(0);
  });
});
