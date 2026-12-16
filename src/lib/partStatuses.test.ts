import { describe, expect, it } from "vitest";
import { PART_STATUS_OPTIONS, isCxHomeStatus, shouldBePoMade } from "./partStatuses";

describe("shouldBePoMade (Submit POs)", () => {
  it("a part with a PO # that is blank or Need PO becomes PO Made", () => {
    expect(["", "  ", null, undefined, "Need PO", "need po "].map((status) => shouldBePoMade({ poNo: "SA-1-AV", status }))).toEqual([true, true, true, true, true, true]);
  });

  it("every other status stays as it is", () => {
    const changed = PART_STATUS_OPTIONS.filter((status) => shouldBePoMade({ poNo: "SA-1-AV", status }));
    expect(changed).toEqual(["Need PO"]);
  });

  it("a part with no PO # is never touched", () => {
    expect(["", "Need PO", "Used"].map((status) => shouldBePoMade({ poNo: " ", status }))).toEqual([false, false, false]);
  });
});

describe("isCxHomeStatus", () => {
  it("reads the tech app's old spelling too", () => {
    expect(["CX Home", "Cx Home", "Cx Received", ""].map(isCxHomeStatus)).toEqual([true, true, false, false]);
  });
});
