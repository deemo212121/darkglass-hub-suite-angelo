import { beforeEach, describe, expect, it, vi } from "vitest";

// setPartStatusWithNote changes only status + note, and only while the part
// is still in the status the caller saw.

const db = vi.hoisted(() => {
  const state = { row: null as null | { id: string; status: string | null; note: string | null }, updates: [] as any[], filters: [] as string[] };
  const builder = () => {
    const q = { op: "select", payload: null as any, eq: {} as Record<string, unknown>, or: "" };
    const run = () => {
      if (q.op === "update") {
        const row = state.row;
        const statusOk = q.or ? row && (row.status == null || row.status === "") : row && row.status === q.eq.status;
        state.filters.push(q.or || `status=${String(q.eq.status)}`);
        if (!row || !statusOk) return { data: [], error: null };
        state.updates.push(q.payload);
        Object.assign(row, q.payload);
        return { data: [{ id: row.id }], error: null };
      }
      return { data: null, error: null };
    };
    const b: any = {
      select: () => b,
      update: (p: any) => ((q.op = "update"), (q.payload = p), b),
      eq: (k: string, v: unknown) => ((q.eq[k] = v), b),
      or: (f: string) => ((q.or = f), b),
      maybeSingle: async () => ({ data: state.row ? { ...state.row } : null, error: null }),
      then: (resolve: any, reject: any) => Promise.resolve(run()).then(resolve, reject),
    };
    return b;
  };
  return { state, builder };
});

vi.mock("./client", () => ({ supabase: { from: () => db.builder() } }));

import { setPartStatusWithNote } from "./tickets";

beforeEach(() => {
  db.state.row = null;
  db.state.updates = [];
  db.state.filters = [];
});

describe("setPartStatusWithNote", () => {
  it("writes the new status and appends the note line, nothing else", async () => {
    db.state.row = { id: "p1", status: "Need PO", note: "ETA 12/2" };
    expect(await setPartStatusWithNote("p1", "Need PO", "Cancelled", "Ticket cancelled 11/30/2026: …")).toBe("updated");
    expect(db.state.updates).toEqual([{ status: "Cancelled", note: "ETA 12/2\nTicket cancelled 11/30/2026: …" }]);
    expect(db.state.filters).toEqual(["status=Need PO"]);
  });

  it("skips a part whose status changed since it was read", async () => {
    db.state.row = { id: "p1", status: "Part Ready", note: null };
    expect(await setPartStatusWithNote("p1", "PO Made", "PNN", "x")).toBe("changed");
    expect(db.state.updates).toEqual([]);
  });

  it("handles a blank status (null in the database) and an empty note", async () => {
    db.state.row = { id: "p1", status: null, note: null };
    expect(await setPartStatusWithNote("p1", "", "Cancelled", "line")).toBe("updated");
    expect(db.state.updates).toEqual([{ status: "Cancelled", note: "line" }]);
    expect(db.state.filters).toEqual(["status.is.null,status.eq."]);
  });

  it("missing part → missing", async () => {
    expect(await setPartStatusWithNote("gone", "Need PO", "Cancelled", "x")).toBe("missing");
  });
});
