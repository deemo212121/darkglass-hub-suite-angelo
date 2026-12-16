// Every value a part's `parts.status` can hold — the ticket page's Part
// Transaction dropdown and Part Receive's Part Status column both read this.
export const PART_STATUS_OPTIONS = [
  "Back Order",
  "Cancelled",
  "Claimed",
  "CX Home",
  "Cx Received",
  "Defective",
  "Dropship",
  "Hold for Estimation",
  "Hold for next vist",
  "In Review",
  "Lost",
  "Need PO",
  "Not Used & Stocked",
  "PAID",
  "Part Ready",
  "PNN",
  "PO Made",
  "RA - Defect",
  "RA- DMG",
  "RA - PNN",
  "RA - Qty Discrepancy",
  "SQT Received",
  "Tech Pickup",
  "Transfer to Another Ticket",
  "Used",
] as const;

/** Shipped to the customer's home instead of the office ("to Customer Home" on the order popup). */
export const CX_HOME_STATUS = "CX Home";

/** The tech app used to save it as "Cx Home", so the case doesn't matter. */
export const isCxHomeStatus = (status: string | null | undefined) =>
  String(status ?? "").trim().toLowerCase() === CX_HOME_STATUS.toLowerCase();

/**
 * A part that has a PO # but still reads as not ordered (blank or Need PO):
 * Submit POs sets it to PO Made. Any later status (Part Ready, Tech Pickup,
 * Used, Claimed, CX Home, RA - …) is further along and must stay.
 */
export const shouldBePoMade = (part: { poNo?: string | null; status?: string | null }) => {
  const status = String(part.status ?? "").trim().toLowerCase();
  return !!String(part.poNo ?? "").trim() && (status === "" || status === "need po");
};
