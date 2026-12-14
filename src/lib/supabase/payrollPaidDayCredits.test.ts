import { describe, expect, it, vi } from "vitest";

vi.mock("./client", () => ({ supabase: {} }));

import { creditDatesByProfile, type PaidDayCredit } from "./payrollPaidDayCredits";

const credit = (over: Partial<PaidDayCredit>): PaidDayCredit => ({
  id: "c1",
  profileId: "daven",
  date: "2026-11-26",
  reason: "On call Thanksgiving",
  addedByName: "Accounting",
  addedAt: "2026-12-14T15:00:00Z",
  removedAt: null,
  removedByName: null,
  ...over,
});

describe("paid day credits", () => {
  it("groups live credits by employee and leaves removed ones out", () => {
    const map = creditDatesByProfile([
      credit({}),
      credit({ id: "c2", date: "2026-11-27", removedAt: "2026-12-14T16:00:00Z" }),
      credit({ id: "c3", profileId: "other", date: "2026-12-01" }),
    ]);
    expect([...(map.get("daven") ?? [])]).toEqual(["2026-11-26"]);
    expect([...(map.get("other") ?? [])]).toEqual(["2026-12-01"]);
  });
});
