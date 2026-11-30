import { beforeEach, describe, expect, it, vi } from "vitest";

// addPartToTruckStock: one row per branch + part #. Adds to an IN STOCK row,
// creates one when there's none, never touches a row in another status.

const db = vi.hoisted(() => {
  const state = {
    rows: [] as Array<{ id: string; branch: string; part_no: string; quantity: number; status: string; storage_location: string | null }>,
    inserts: [] as any[],
    updates: [] as any[],
    likes: [] as string[],
    /** Simulate someone changing the quantity between our read and our write, this many times. */
    raceUpdates: 0,
  };
  const builder = () => {
    const q = { op: "select", payload: null as any, eq: {} as Record<string, unknown>, ilike: {} as Record<string, string> };
    const unlike = (s: string) => s.replace(/\\(.)/g, "$1").toLowerCase();
    const match = () => state.rows.filter((r) => r.branch.toLowerCase() === unlike(q.ilike.branch) && r.part_no.toLowerCase() === unlike(q.ilike.part_no));
    const run = () => {
      if (q.op === "insert") {
        state.inserts.push(q.payload);
        state.rows.push({ id: `new${state.rows.length}`, ...q.payload });
        return { error: null };
      }
      if (q.op === "update") {
        const row = state.rows.find((r) => r.id === q.eq.id);
        if (state.raceUpdates > 0) {
          state.raceUpdates -= 1;
          if (row) row.quantity += 1; // the other person's change lands first
          return { data: [], error: null };
        }
        if (!row || row.quantity !== q.eq.quantity) return { data: [], error: null };
        state.updates.push(q.payload);
        Object.assign(row, q.payload);
        return { data: [{ id: row.id }], error: null };
      }
      return { data: null, error: null };
    };
    const b: any = {
      select: () => b,
      insert: (p: any) => ((q.op = "insert"), (q.payload = p), b),
      update: (p: any) => ((q.op = "update"), (q.payload = p), b),
      eq: (k: string, v: unknown) => ((q.eq[k] = v), b),
      ilike: (k: string, v: string) => ((q.ilike[k] = v), state.likes.push(v), b),
      maybeSingle: async () => {
        const r = match()[0];
        return { data: r ? { ...r } : null, error: null };
      },
      then: (resolve: any, reject: any) => Promise.resolve(run()).then(resolve, reject),
    };
    return b;
  };
  return { state, builder };
});

vi.mock("./client", () => ({ supabase: { from: () => db.builder() } }));

import { addPartToTruckStock } from "./truckStock";

beforeEach(() => {
  Object.assign(db.state, { rows: [], inserts: [], updates: [], likes: [], raceUpdates: 0 });
});

const args = { branch: "Atlanta", partNo: "WD21X32938", qty: 1, description: "MACHINE CONTROL BOARD", storageLocation: "B3", notes: "From cancelled ticket SA-1" };

describe("addPartToTruckStock", () => {
  it("creates an IN STOCK row when the branch has none for that part #", async () => {
    expect(await addPartToTruckStock(args)).toEqual({ outcome: "created", quantity: 1 });
    expect(db.state.inserts).toEqual([
      { branch: "Atlanta", part_no: "WD21X32938", description: "MACHINE CONTROL BOARD", quantity: 1, storage_location: "B3", notes: "From cancelled ticket SA-1", status: "in_stock" },
    ]);
  });

  it("adds to an IN STOCK row, keeping its storage location", async () => {
    db.state.rows.push({ id: "r1", branch: "Atlanta", part_no: "wd21x32938", quantity: 2, status: "in_stock", storage_location: "A1" });
    expect(await addPartToTruckStock({ ...args, qty: 2 })).toEqual({ outcome: "added", quantity: 4 });
    expect(db.state.updates).toEqual([{ quantity: 4 }]);
    expect(db.state.inserts).toEqual([]);
  });

  it("fills the storage location only when the row has none", async () => {
    db.state.rows.push({ id: "r1", branch: "Atlanta", part_no: "WD21X32938", quantity: 0, status: "in_stock", storage_location: null });
    await addPartToTruckStock(args);
    expect(db.state.updates).toEqual([{ quantity: 1, storage_location: "B3" }]);
  });

  it("never writes to a row in another status (SOLD, EBAY, …)", async () => {
    db.state.rows.push({ id: "r1", branch: "Atlanta", part_no: "WD21X32938", quantity: 3, status: "sold", storage_location: null });
    expect(await addPartToTruckStock(args)).toEqual({ outcome: "blocked", status: "sold" });
    expect(db.state.updates).toEqual([]);
    expect(db.state.inserts).toEqual([]);
  });

  it("re-reads and adds on top when someone changed the quantity in between", async () => {
    db.state.rows.push({ id: "r1", branch: "Atlanta", part_no: "WD21X32938", quantity: 2, status: "in_stock", storage_location: "A1" });
    db.state.raceUpdates = 1;
    expect(await addPartToTruckStock(args)).toEqual({ outcome: "added", quantity: 4 });
  });

  it("matches the part # as written — _ and % aren't wildcards", async () => {
    await addPartToTruckStock({ ...args, partNo: "AB_12%" });
    expect(db.state.likes).toContain("AB\\_12\\%");
  });
});
