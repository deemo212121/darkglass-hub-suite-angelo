/**
 * Truck Stock — Parts Manager approval-workflow notifications.
 *
 * Every Truck Stock pull now goes through a Parts Manager / Admin approval
 * step (see truckStockRequests.ts) instead of completing immediately, no
 * matter who requests it — submitting and approving are always separate
 * steps, even for the same person. This module pings the approvers when a
 * new request needs review, and pings the requester back once it's
 * approved or rejected.
 *
 * Previously this used sendNotificationToRole()/sendNotificationToUsers()
 * (Firestore's `users_index` collection) — legacy, and never populated by
 * this app's actual Supabase-based user provisioning, so it silently
 * delivered to zero recipients. Rewritten to use the real bell-icon
 * notifications table (src/lib/supabase/notifications.ts), the same one
 * NotificationsMenu.tsx actually reads from.
 */

import { supabase } from "./supabase/client";
import { createNotification } from "./supabase/notifications";
import { getEffectiveNotificationRoles } from "./supabase/notificationRoleGates";
import { filterOptedIn } from "./supabase/notificationOptOuts";

/**
 * Whether the given role/branch can approve/reject a pull request FROM
 * `sourceBranch` (the branch Truck Stock is being decremented at — that
 * branch's own Parts Manager is who actually knows whether that stock is
 * really free to give up). Admin/SuperAdmin can act on any branch, same
 * as every other approval gate in this app.
 */
export function canApproveTruckStockPull(
  primaryRole: string | null | undefined,
  extraRoles: string[] | null | undefined,
  assignedBranch: string | null | undefined,
  sourceBranch: string,
): boolean {
  const all = [primaryRole, ...(extraRoles ?? [])]
    .map((r) => String(r ?? "").trim().toUpperCase())
    .filter(Boolean);
  if (all.some((r) => r === "ADMIN" || r === "SUPERADMIN")) return true;
  if (!all.includes("PARTS_MANAGER")) return false;
  return String(assignedBranch ?? "").trim().toLowerCase() === sourceBranch.trim().toLowerCase();
}

/**
 * Approver-role holders assigned to `branch` specifically — falls back to
 * every approver-role holder company-wide if nobody is assigned there, so
 * a request never silently strands with zero possible approvers just
 * because a branch has no one on file yet. Shared by both the
 * ticket-driven pull requests below (branch = where stock is being
 * pulled FROM) and the branch transfer requests further down (branch =
 * where stock is being sent TO).
 *
 * Which roles count as "approver" for this purpose is configurable — see
 * notificationRoleGates.ts's "truck_stock_approver" trigger (defaults to
 * Parts Manager, Admin, SuperAdmin), and a specific person can be opted
 * out on top of that (notificationOptOuts.ts) even if their role
 * qualifies. Note this only controls who gets NOTIFIED/considered here —
 * canApproveTruckStockPull's own hardcoded "Admin/SuperAdmin can always
 * approve anything" rule is a separate authorization check, not a
 * notification-routing one, and stays as-is.
 */
async function findApproverProfileIdsForBranch(branch: string): Promise<string[]> {
  const approverRoles = await getEffectiveNotificationRoles("truck_stock_approver");
  if (approverRoles.length === 0) return [];
  const { data, error } = await supabase
    .from("profiles")
    .select("id, firebase_uid, role, extra_roles, assigned_branch")
    .eq("is_active", true);
  if (error) {
    console.warn("[truckStockNotify] findApproverProfileIdsForBranch error:", error.message);
    return [];
  }
  const rows = data ?? [];
  const isApprover = (r: any) => {
    const roles = [r.role, ...(r.extra_roles ?? [])].map((v: unknown) => String(v ?? "").trim().toUpperCase());
    return roles.some((v) => approverRoles.includes(v));
  };
  // filterOptedIn works in firebase_uid space; keep a uid->profile-id map
  // so the return value can stay in profile-id space (what createNotification expects).
  const idByUid = new Map<string, string>();
  for (const r of rows) {
    if (r.firebase_uid) idByUid.set(r.firebase_uid as string, r.id as string);
  }
  const optedInIds = async (matched: any[]) => {
    const uids = matched.map((r) => r.firebase_uid as string).filter(Boolean);
    const optedIn = await filterOptedIn(uids, "truck_stock_approver");
    return optedIn.map((uid) => idByUid.get(uid)).filter((id): id is string => Boolean(id));
  };
  const atBranch = rows.filter(
    (r: any) => isApprover(r) && String(r.assigned_branch ?? "").trim().toLowerCase() === branch.trim().toLowerCase()
  );
  if (atBranch.length > 0) return optedInIds(atBranch);
  // Fallback: nobody on file for this branch specifically — notify every
  // company-wide approver-role holder instead.
  return optedInIds(rows.filter(isApprover));
}

/**
 * A part marked MISSING on Truck Stock (migration 0478): ping that branch's
 * Parts Manager(s) — same people as a pull request from that branch
 * (findApproverProfileIdsForBranch, company-wide if nobody's on file there).
 * Fire-and-forget.
 */
export async function notifyPartsManagerOfMissing(payload: {
  actorName: string;
  partNo: string;
  qty: number;
  branch: string;
  storageLocation?: string;
  note?: string;
}): Promise<void> {
  try {
    const recipientIds = await findApproverProfileIdsForBranch(payload.branch);
    if (recipientIds.length === 0) return;
    const body =
      `${payload.actorName} marked ${payload.qty} × ${payload.partNo} MISSING at ${payload.branch}` +
      `${payload.storageLocation ? ` (bin ${payload.storageLocation})` : ""}${payload.note ? ` — "${payload.note}"` : ""}. ` +
      `It's on Truck Stock's Missing list until someone marks it Found.`;
    await Promise.all(
      recipientIds.map((id) =>
        createNotification({
          recipientId: id,
          senderId: null,
          senderName: payload.actorName,
          body,
          linkTo: "/m/parts/part-inventory?tab=truck-stock&view=missing",
        }).catch((e) => console.warn("[truckStockNotify] notify missing failed:", e)),
      ),
    );
  } catch (err) {
    console.warn("[truckStockNotify] notifyPartsManagerOfMissing skipped:", err);
  }
}

/** Ping the source branch's Parts Manager(s) that a pull request needs review. Fire-and-forget. */
export async function notifyPartsManagerOfPullRequest(payload: {
  actorName: string;
  ticketNo: string;
  partNo: string;
  qty: number;
  branch: string;
  storageLocation?: string;
  /** The truck_stock_pull_requests.id this notification is about — lets the
   * Truck Stock Requests tab scroll to and highlight this exact row instead
   * of just landing on the general Pending list. */
  requestId?: string;
}): Promise<void> {
  try {
    const recipientIds = await findApproverProfileIdsForBranch(payload.branch);
    if (recipientIds.length === 0) return;
    const body =
      `${payload.actorName} requested to pull ${payload.qty} × ${payload.partNo} from Truck Stock ` +
      `(${payload.branch}${payload.storageLocation ? ` @ ${payload.storageLocation}` : ""}) for ticket ` +
      `${payload.ticketNo}. Needs your approval.`;
    const linkTo = payload.requestId
      ? `/m/parts/part-inventory?tab=truck-stock-requests&requestId=${encodeURIComponent(payload.requestId)}`
      : "/m/parts/part-inventory?tab=truck-stock-requests";
    await Promise.all(
      recipientIds.map((id) =>
        createNotification({
          recipientId: id,
          senderId: null,
          senderName: payload.actorName,
          body,
          // Deep-links straight into the Truck Stock Requests tab (see the
          // ?tab=/?requestId= handling in PartInventory.tsx) instead of just
          // landing on Part Inventory's default tab, where the pending
          // request isn't visible at all.
          linkTo,
        }).catch((e) => console.warn("[truckStockNotify] notify parts manager failed:", e)),
      ),
    );
  } catch (err) {
    console.warn("[truckStockNotify] notifyPartsManagerOfPullRequest skipped:", err);
  }
}

/**
 * Ping the TICKET's own branch's Parts Manager(s) once a pull is approved —
 * unlike a transfer (where the approver already IS the destination's own
 * PM), a pull's approval comes from the SOURCE branch, so the destination
 * (the branch that'll actually receive and use the part) would otherwise
 * have no way to know to watch for it short of manually browsing the In
 * Transit tab. Fire-and-forget.
 */
export async function notifyPartsManagerOfPullInTransit(payload: {
  actorName: string;
  ticketNo: string;
  partNo: string;
  qty: number;
  sourceBranch: string;
  destBranch: string;
  requestId?: string;
}): Promise<void> {
  try {
    if (!payload.destBranch) return;
    const recipientIds = await findApproverProfileIdsForBranch(payload.destBranch);
    if (recipientIds.length === 0) return;
    const qtyLabel = `${payload.qty} unit${payload.qty === 1 ? "" : "s"}`;
    const body =
      `${qtyLabel} of ${payload.partNo} for Ticket ${payload.ticketNo} approved by ${payload.actorName} — in transit from ` +
      `${payload.sourceBranch} to ${payload.destBranch}. Mark Received once it physically arrives.`;
    const linkTo = payload.requestId
      ? `/m/parts/part-inventory?tab=truck-stock-requests&requestId=${encodeURIComponent(payload.requestId)}`
      : "/m/parts/part-inventory?tab=truck-stock-requests";
    await Promise.all(
      recipientIds.map((id) =>
        createNotification({
          recipientId: id,
          senderId: null,
          senderName: payload.actorName,
          body,
          linkTo,
        }).catch((e) => console.warn("[truckStockNotify] notify destination parts manager (pull in transit) failed:", e)),
      ),
    );
  } catch (err) {
    console.warn("[truckStockNotify] notifyPartsManagerOfPullInTransit skipped:", err);
  }
}

/** Ping the requester once their pull request has been approved or rejected. Fire-and-forget. */
export async function notifyRequesterOfPullDecision(payload: {
  requesterId: string | null;
  approved: boolean;
  partNo: string;
  qty: number;
  ticketNo: string;
  reason?: string;
  reviewerName?: string | null;
  reviewerId?: string | null;
}): Promise<void> {
  try {
    if (!payload.requesterId) return;
    const qtyLabel = `${payload.qty} unit${payload.qty === 1 ? "" : "s"}`;
    const body = payload.approved
      ? `Part ${payload.partNo} for Ticket ${payload.ticketNo} is Approved. Your Truck Stock request (${qtyLabel}) is now PO Made and in transit.`
      : `Part ${payload.partNo} for Ticket ${payload.ticketNo} is Rejected.` +
        `${payload.reason ? ` Reason: ${payload.reason}` : ""} Please order it from a distributor instead.`;
    await createNotification({
      recipientId: payload.requesterId,
      senderId: payload.reviewerId ?? null,
      senderName: payload.reviewerName || "Parts Manager",
      body,
      linkTo: `/ticket/${payload.ticketNo}`,
    });
  } catch (err) {
    console.warn("[truckStockNotify] notifyRequesterOfPullDecision skipped:", err);
  }
}

/** Ping the requester once the ticket's own branch confirms the pulled part actually arrived. Fire-and-forget. */
export async function notifyRequesterOfPullReceived(payload: {
  requesterId: string | null;
  partNo: string;
  qty: number;
  ticketNo: string;
  branch: string;
  receiverName?: string | null;
  receiverId?: string | null;
}): Promise<void> {
  try {
    if (!payload.requesterId) return;
    const qtyLabel = `${payload.qty} unit${payload.qty === 1 ? "" : "s"}`;
    const body = `${qtyLabel} of ${payload.partNo} for Ticket ${payload.ticketNo} arrived from ${payload.branch} — Part Ready.`;
    await createNotification({
      recipientId: payload.requesterId,
      senderId: payload.receiverId ?? null,
      senderName: payload.receiverName || "Parts Manager",
      body,
      linkTo: `/ticket/${payload.ticketNo}`,
    });
  } catch (err) {
    console.warn("[truckStockNotify] notifyRequesterOfPullReceived skipped:", err);
  }
}

// ---------------------------------------------------------------------
// Branch-to-branch Truck Stock transfer requests (migration 0164) —
// distinct workflow from the ticket-driven pulls above: moves existing
// stock from one branch to another, so approval is scoped to the
// DESTINATION branch's own Parts Manager, not any Parts Manager
// company-wide. Shares canApproveTruckStockPull/
// findApproverProfileIdsForBranch above (branch = the destination here,
// vs. the source for a pull request) — same role/branch-matching rule
// either way, just a different meaning for which branch is being checked.
// ---------------------------------------------------------------------

// Truck Stock Requests is now one unified tab for both pulls and transfers
// (see TruckStockRequestsPage.tsx) — same deep-link target as
// notifyPartsManagerOfPullRequest below.
const TRANSFER_LINK = "/m/parts/part-inventory?tab=truck-stock-requests";

/** Ping the destination branch's Parts Manager(s) that a transfer request needs review. Fire-and-forget. */
export async function notifyPartsManagerOfTransferRequest(payload: {
  actorName: string;
  partNo: string;
  qty: number;
  fromBranch: string;
  toBranch: string;
  requestId?: string;
}): Promise<void> {
  try {
    const recipientIds = await findApproverProfileIdsForBranch(payload.toBranch);
    if (recipientIds.length === 0) return;
    const body =
      `${payload.actorName} requested to transfer ${payload.qty} × ${payload.partNo} from ${payload.fromBranch} ` +
      `to ${payload.toBranch}. Needs your approval.`;
    const linkTo = payload.requestId ? `${TRANSFER_LINK}&requestId=${encodeURIComponent(payload.requestId)}` : TRANSFER_LINK;
    await Promise.all(
      recipientIds.map((id) =>
        createNotification({
          recipientId: id,
          senderId: null,
          senderName: payload.actorName,
          body,
          linkTo,
        }).catch((e) => console.warn("[truckStockNotify] notify destination parts manager failed:", e)),
      ),
    );
  } catch (err) {
    console.warn("[truckStockNotify] notifyPartsManagerOfTransferRequest skipped:", err);
  }
}

/** Ping the requester once their transfer request has been approved or rejected. Fire-and-forget. */
export async function notifyRequesterOfTransferDecision(payload: {
  requesterId: string | null;
  approved: boolean;
  partNo: string;
  qty: number;
  fromBranch: string;
  toBranch: string;
  reason?: string;
  reviewerName?: string | null;
  reviewerId?: string | null;
  requestId?: string;
}): Promise<void> {
  try {
    if (!payload.requesterId) return;
    const qtyLabel = `${payload.qty} unit${payload.qty === 1 ? "" : "s"}`;
    const body = payload.approved
      ? `Your transfer request for ${qtyLabel} of ${payload.partNo} (${payload.fromBranch} → ${payload.toBranch}) is Approved and now in transit.`
      : `Your transfer request for ${qtyLabel} of ${payload.partNo} (${payload.fromBranch} → ${payload.toBranch}) is Rejected.` +
        `${payload.reason ? ` Reason: ${payload.reason}` : ""}`;
    const linkTo = payload.requestId ? `${TRANSFER_LINK}&requestId=${encodeURIComponent(payload.requestId)}` : TRANSFER_LINK;
    await createNotification({
      recipientId: payload.requesterId,
      senderId: payload.reviewerId ?? null,
      senderName: payload.reviewerName || "Parts Manager",
      body,
      linkTo,
    });
  } catch (err) {
    console.warn("[truckStockNotify] notifyRequesterOfTransferDecision skipped:", err);
  }
}

/** Ping the requester once the destination branch confirms the parts actually arrived. Fire-and-forget. */
export async function notifyRequesterOfTransferReceived(payload: {
  requesterId: string | null;
  partNo: string;
  qty: number;
  fromBranch: string;
  toBranch: string;
  receiverName?: string | null;
  receiverId?: string | null;
  requestId?: string;
}): Promise<void> {
  try {
    if (!payload.requesterId) return;
    const qtyLabel = `${payload.qty} unit${payload.qty === 1 ? "" : "s"}`;
    const body = `${qtyLabel} of ${payload.partNo} arrived at ${payload.toBranch} (from ${payload.fromBranch}) — transfer complete.`;
    const linkTo = payload.requestId ? `${TRANSFER_LINK}&requestId=${encodeURIComponent(payload.requestId)}` : TRANSFER_LINK;
    await createNotification({
      recipientId: payload.requesterId,
      senderId: payload.receiverId ?? null,
      senderName: payload.receiverName || "Parts Manager",
      body,
      linkTo,
    });
  } catch (err) {
    console.warn("[truckStockNotify] notifyRequesterOfTransferReceived skipped:", err);
  }
}

/**
 * "Remind" bell on Truck Stock Requests — pings the Parts Manager(s) of the
 * branch whose step it is (same people notified when the request was made):
 * "approve" = a pending pull (source branch) or transfer (destination);
 * "receive" = in transit, waiting on the destination to Mark Received.
 * The sender is never notified. Returns how many people were reminded.
 */
export async function remindTruckStockApprovers(payload: {
  requestId: string;
  kind: "pull" | "transfer";
  step: "approve" | "receive";
  /** The branch whose Parts Manager acts on this step. */
  branch: string;
  partNo: string;
  qty: number;
  fromBranch: string;
  toBranch: string | null;
  ticketNo: string | null;
  senderId: string | null;
  senderName: string;
}): Promise<number> {
  const recipientIds = (await findApproverProfileIdsForBranch(payload.branch)).filter((id) => id !== payload.senderId);
  if (recipientIds.length === 0) throw new Error(`No Parts Manager on file for ${payload.branch} to remind.`);
  const item = `${payload.qty} × ${payload.partNo}`;
  const body =
    payload.step === "receive"
      ? `🔔 Reminder: ${item} is in transit to ${payload.toBranch || payload.branch} — please Mark Received once it arrives.`
      : payload.kind === "pull"
        ? `🔔 Reminder: the pull of ${item} from ${payload.fromBranch} Truck Stock${payload.ticketNo ? ` for ticket ${payload.ticketNo}` : ""} is still waiting on your approval.`
        : `🔔 Reminder: the transfer of ${item} from ${payload.fromBranch} to ${payload.toBranch} is still waiting on your approval.`;
  const linkTo = `${TRANSFER_LINK}&requestId=${encodeURIComponent(payload.requestId)}`;
  await Promise.all(
    recipientIds.map((id) => createNotification({ recipientId: id, senderId: payload.senderId, senderName: payload.senderName, body, linkTo }))
  );
  return recipientIds.length;
}

/**
 * A ticket was set to CL-Cancelled while it still has Truck Stock pulls open —
 * tell each source branch's Parts Manager so the part goes back on the shelf
 * (pending: Cancel & put back in stock on Truck Stock → Requests; in transit:
 * send it back). Fire-and-forget.
 */
export async function notifyPartsManagerOfCancelledTicketPulls(payload: {
  actorName: string;
  ticketNo: string;
  pulls: Array<{ id: string; partNo: string; branch: string; quantity: number; status: string }>;
}): Promise<void> {
  for (const p of payload.pulls) {
    try {
      const recipientIds = await findApproverProfileIdsForBranch(p.branch);
      const body =
        `Ticket ${payload.ticketNo} was cancelled by ${payload.actorName}, but ${p.quantity} × ${p.partNo} from ${p.branch} Truck Stock is still ` +
        (p.status === "pending" ? "reserved for it (pending) — cancel the pull to put it back in stock." : "in transit for it — the part should come back to the shelf.");
      await Promise.all(
        recipientIds.map((id) =>
          createNotification({
            recipientId: id,
            senderId: null,
            senderName: payload.actorName,
            body,
            linkTo: `/m/parts/part-inventory?tab=truck-stock-requests&requestId=${encodeURIComponent(p.id)}`,
          }).catch((e) => console.warn("[truckStockNotify] cancelled-ticket notify failed:", e)),
        ),
      );
    } catch (err) {
      console.warn("[truckStockNotify] notifyPartsManagerOfCancelledTicketPulls skipped:", err);
    }
  }
}

/** A whole branch's Truck Stock list was deleted (or put back) — tell that branch's Parts Manager(s). Fire-and-forget. */
export async function notifyBranchStockReset(payload: { actorName: string; branch: string; parts: number; reverted?: boolean }): Promise<void> {
  try {
    const recipientIds = await findApproverProfileIdsForBranch(payload.branch);
    const body = payload.reverted
      ? `${payload.actorName} put ${payload.branch}'s Truck Stock list back (Revert of a branch delete).`
      : `${payload.actorName} deleted ${payload.branch}'s whole Truck Stock list (${payload.parts} part${payload.parts === 1 ? "" : "s"}) for a clean reset. It can be reverted from Truck Stock → Delete branch stock → History.`;
    await Promise.all(
      recipientIds.map((id) =>
        createNotification({ recipientId: id, senderId: null, senderName: payload.actorName, body, linkTo: "/m/parts/part-inventory?tab=truck-stock" }).catch((e) =>
          console.warn("[truckStockNotify] branch reset notify failed:", e),
        ),
      ),
    );
  } catch (err) {
    console.warn("[truckStockNotify] notifyBranchStockReset skipped:", err);
  }
}
