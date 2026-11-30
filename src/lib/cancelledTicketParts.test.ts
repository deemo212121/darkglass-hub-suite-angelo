import { describe, expect, it } from "vitest";
import {
  cancelledPartChange,
  cancelledPartChoices,
  cancelledPartGroup,
  cancelledPartHint,
  defaultCancelledPartAction,
  needsCancelledPartReview,
} from "./cancelledTicketParts";

describe("cancelledPartGroup", () => {
  it("sorts the real part statuses", () => {
    expect(["Need PO", "", null, "Hold for Estimation"].map(cancelledPartGroup)).toEqual(["not-ordered", "not-ordered", "not-ordered", "not-ordered"]);
    expect(["PO Made", "Back Order"].map(cancelledPartGroup)).toEqual(["ordered", "ordered"]);
    expect(["Part Ready", "Tech Pickup", "Hold for next vist", "hold for next visit"].map(cancelledPartGroup)).toEqual(["in-hand", "in-hand", "in-hand", "in-hand"]);
    expect(["Used", "Claimed", "CX Home", "RA - PNN", "PNN", "Cancelled", "Not Used & Stocked", "Defective"].map(cancelledPartGroup).every((g) => g === "settled")).toBe(true);
  });
});

describe("defaults", () => {
  it("not ordered → Cancelled, ordered → return when it arrives, in hand → PNN, settled → leave", () => {
    expect(defaultCancelledPartAction({ status: "Need PO" })).toBe("cancel");
    expect(defaultCancelledPartAction({ status: "PO Made" })).toBe("return-on-arrival");
    expect(defaultCancelledPartAction({ status: "Part Ready" })).toBe("pnn");
    expect(defaultCancelledPartAction({ status: "Used" })).toBe("leave");
  });

  it("a Need PO part with a pending Truck Stock pull is left alone (its stock is reserved until the pull is rejected)", () => {
    const part = { status: "Need PO", pendingTruckStockPull: true };
    expect(cancelledPartChoices(part)).toEqual(["leave"]);
    expect(cancelledPartHint(part)).toMatch(/Reject it on Truck Stock Requests/);
  });

  it("names the distributor when an order can't be cancelled from AHS", () => {
    expect(cancelledPartHint({ status: "PO Made", partDist: "Marcone-162468" })).toMatch(/Cancel it with Marcone-162468 if it hasn't shipped/);
  });
});

describe("needsCancelledPartReview", () => {
  it("not ordered and in-hand parts always need a decision; settled ones never", () => {
    expect(needsCancelledPartReview({ status: "Need PO" })).toBe(true);
    expect(needsCancelledPartReview({ status: "Tech Pickup" })).toBe(true);
    expect(needsCancelledPartReview({ status: "Used" })).toBe(false);
    expect(needsCancelledPartReview({ status: "PNN" })).toBe(false);
  });

  it("an ordered part only until it has the return note — then again once it's received", () => {
    const change = cancelledPartChange("return-on-arrival", "PO Made", "2026-11-30", "Ana");
    expect(change).toEqual({ status: "PO Made", noteLine: expect.stringMatching(/^Ticket cancelled 11\/30\/2026: return this part/) });
    expect(needsCancelledPartReview({ status: "PO Made", note: "" })).toBe(true);
    expect(needsCancelledPartReview({ status: "PO Made", note: `ETA 12/2\n${change!.noteLine}` })).toBe(false);
    // Part Receive later marks it here → in hand → asked again (PNN).
    expect(needsCancelledPartReview({ status: "Part Ready", note: change!.noteLine })).toBe(true);
  });
});

describe("cancelledPartChange", () => {
  it("gives the new status and a dated note line naming who did it", () => {
    expect(cancelledPartChange("cancel", "Need PO", "2026-11-30", "Ana Cruz")).toEqual({
      status: "Cancelled",
      noteLine: "Ticket cancelled 11/30/2026: part not needed, set to Cancelled (Ana Cruz).",
    });
    expect(cancelledPartChange("pnn", "Part Ready", "2026-11-30", "")?.status).toBe("PNN");
    expect(cancelledPartChange("stock", "Tech Pickup", "2026-11-30", "")?.status).toBe("Not Used & Stocked");
    expect(cancelledPartChange("leave", "Need PO", "2026-11-30", "Ana")).toBeNull();
  });
});
