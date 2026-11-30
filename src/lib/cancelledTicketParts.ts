/**
 * What happens to a ticket's parts once the ticket is CL-Cancelled.
 *
 * Cancelling a ticket changes nothing on its parts by itself (no code or
 * trigger touches them), so without this a cancelled ticket's "Need PO"
 * part stays on the Part Order queue, a part already ordered gets received
 * like any other, and a part in hand never reaches Part Return. The ticket
 * page's "Parts on a cancelled ticket" window (CancelledTicketPartsModal)
 * lists the parts that still need a decision, with these defaults:
 *
 *   not ordered (Need PO, blank, Hold for Estimation) → Cancelled
 *       — off the Part Order queue. Not when a Truck Stock pull is still
 *       pending: that stock is reserved, and only "Cancel & put back in
 *       stock" (the Reject button on Truck Stock → Requests, relabelled for
 *       a cancelled ticket) gives it back and sets the part to Need PO again
 *       (approving it would stamp it PO Made), so that part is left for the
 *       Parts Manager, who also gets a bell when the ticket is cancelled.
 *   ordered, not here yet (PO Made, Back Order) → stays as is, with a note
 *       to return it when it arrives (AHS can't cancel a distributor
 *       order). Once Part Receive marks it here it's "in hand" and comes up
 *       again. "Cancelled" is there for an order cancelled with the
 *       distributor.
 *   in hand (Part Ready, Tech Pickup, Hold for next visit) → PNN (Part Not
 *       Needed), which puts it on Part Return; or Move to Truck Stock: Not
 *       Used & Stocked AND added to a branch's Truck Stock (that status alone
 *       never adds anything to stock — addPartToTruckStock, truckStock.ts).
 *   anything else (Used, CX Home, RA - …, Cancelled, PNN, …) is already
 *       settled and isn't touched.
 *
 * Pure rules only — the writes are setPartStatusWithNote (tickets.ts).
 */

export type CancelledPartGroup = "not-ordered" | "ordered" | "in-hand" | "settled";
export type CancelledPartAction = "cancel" | "return-on-arrival" | "pnn" | "truck-stock" | "leave";

export interface CancelledPartInput {
  status: string | null | undefined;
  note?: string | null;
  /** Truck Stock is kept per part #, so a part without one can't be moved there. */
  partNo?: string | null;
  /** A Truck Stock pull for this part is still waiting for the Parts Manager. */
  pendingTruckStockPull?: boolean;
}

/** Every note line written here starts with this — how an ordered part's decision is remembered. */
export const CANCELLED_TICKET_NOTE_PREFIX = "Ticket cancelled";

const norm = (s: string | null | undefined) => String(s ?? "").trim().toLowerCase();

const NOT_ORDERED = new Set(["", "need po", "hold for estimation"]);
const ORDERED = new Set(["po made", "back order"]);
// "Hold for next vist" is the stored spelling (partStatuses.ts); the right one is accepted too.
const IN_HAND = new Set(["part ready", "tech pickup", "hold for next vist", "hold for next visit"]);

export function cancelledPartGroup(status: string | null | undefined): CancelledPartGroup {
  const s = norm(status);
  if (NOT_ORDERED.has(s)) return "not-ordered";
  if (ORDERED.has(s)) return "ordered";
  if (IN_HAND.has(s)) return "in-hand";
  return "settled";
}

/** An ordered part already got the "return it when it arrives" note. */
const hasReturnNote = (note: string | null | undefined) =>
  String(note ?? "").split("\n").some((line) => line.trim().startsWith(CANCELLED_TICKET_NOTE_PREFIX));

/**
 * Does this part on a cancelled ticket still need a decision? Not ordered
 * and in-hand parts always do (they shouldn't stay that way on a cancelled
 * ticket); an ordered one until it has the return note.
 */
export function needsCancelledPartReview(part: CancelledPartInput): boolean {
  const group = cancelledPartGroup(part.status);
  if (group === "not-ordered" || group === "in-hand") return true;
  if (group === "ordered") return !hasReturnNote(part.note);
  return false;
}

export const CANCELLED_PART_ACTION_LABELS: Record<CancelledPartAction, string> = {
  cancel: "Cancelled — not needed",
  "return-on-arrival": "Return it when it arrives",
  pnn: "PNN — return to the distributor",
  "truck-stock": "Move to Truck Stock",
  leave: "Leave as is",
};

export function cancelledPartChoices(part: CancelledPartInput): CancelledPartAction[] {
  switch (cancelledPartGroup(part.status)) {
    case "not-ordered":
      return part.pendingTruckStockPull ? ["leave"] : ["cancel", "leave"];
    case "ordered":
      return ["return-on-arrival", "cancel", "leave"];
    case "in-hand":
      return String(part.partNo ?? "").trim() ? ["pnn", "truck-stock", "leave"] : ["pnn", "leave"];
    default:
      return ["leave"];
  }
}

export function defaultCancelledPartAction(part: CancelledPartInput): CancelledPartAction {
  return cancelledPartChoices(part)[0];
}

/** One line under the part in the window — why it's offered what it is. */
export function cancelledPartHint(part: CancelledPartInput & { partDist?: string | null }): string {
  switch (cancelledPartGroup(part.status)) {
    case "not-ordered":
      return part.pendingTruckStockPull
        ? "A Truck Stock pull for this part is waiting for approval. On Truck Stock → Requests it's marked Ticket cancelled: press Cancel & put back in stock there, then set this part to Cancelled here."
        : "Not ordered yet. Cancelled takes it off the Part Order queue.";
    case "ordered": {
      const dist = String(part.partDist ?? "").trim() || "the distributor";
      return `Already ordered. AHS can't cancel the order. Cancel it with ${dist} if it hasn't shipped, otherwise return it when it arrives.`;
    }
    case "in-hand":
      return "In hand. PNN puts it on Part Return. Move to Truck Stock sets it to Not Used & Stocked and adds it to that branch's stock.";
    default:
      return "";
  }
}

/** "2026-11-30" → "11/30/2026". */
function usDate(iso: string): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(iso);
  return m ? `${m[2]}/${m[3]}/${m[1]}` : iso;
}

/**
 * The part's new status and the note line to add, or null for "leave".
 * "return-on-arrival" keeps the status and only adds the note;
 * "truck-stock" needs the branch (and optional storage location) it goes to.
 */
export function cancelledPartChange(
  action: CancelledPartAction,
  currentStatus: string | null | undefined,
  todayIso: string,
  byName: string,
  target: { branch?: string; storageLocation?: string } = {},
): { status: string; noteLine: string } | null {
  const by = byName.trim() ? ` (${byName.trim()})` : "";
  const head = `${CANCELLED_TICKET_NOTE_PREFIX} ${usDate(todayIso)}:`;
  switch (action) {
    case "cancel":
      return { status: "Cancelled", noteLine: `${head} part not needed, set to Cancelled${by}.` };
    case "return-on-arrival":
      return {
        status: String(currentStatus ?? ""),
        noteLine: `${head} return this part to the distributor when it arrives, don't give it to a technician${by}.`,
      };
    case "pnn":
      return { status: "PNN", noteLine: `${head} part not needed, set to PNN to return to the distributor${by}.` };
    case "truck-stock": {
      const branch = String(target.branch ?? "").trim();
      if (!branch) return null;
      const storage = String(target.storageLocation ?? "").trim();
      return {
        status: "Not Used & Stocked",
        noteLine: `${head} part not needed, moved to Truck Stock at ${branch}${storage ? ` @ ${storage}` : ""}${by}.`,
      };
    }
    default:
      return null;
  }
}
