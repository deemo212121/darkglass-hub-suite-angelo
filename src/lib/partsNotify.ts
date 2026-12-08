/**
 * Shared "notify Parts Manager" helper — used by the Parts hub's "Done"
 * button (m.$module.tsx). The notified role(s) may be someone's PRIMARY
 * role (Firestore users_index.userType, stamped once at account
 * creation) or an EXTRA role (Supabase profiles.extra_roles, which
 * Firestore has no concept of) — merges both lookups and sends once so
 * nobody with both ends up double-notified.
 *
 * Which role(s) to notify is itself configurable — see
 * notificationRoleGates.ts's "parts_done_digest" trigger (defaults to
 * Parts Manager) — so this takes the effective role list as a param
 * instead of hardcoding "Parts Manager"/"PARTS_MANAGER".
 */
import { getFirebaseUidsForRoles } from "@/lib/supabase/users";
import { sendNotification, getUidsForFirestoreRole, type AppNotification } from "@/lib/firebase/notifications";
import { ROLE_LABELS } from "@/lib/roleLabels";
import { filterOptedIn } from "@/lib/supabase/notificationOptOuts";
import { supabase } from "@/lib/supabase/client";
import { createNotification } from "@/lib/supabase/notifications";
import { getExtraRecipients } from "@/lib/notify";

/** Notification Organizer registry key for each parts trigger. */
const EVENT_KEY: Record<string, string> = {
  parts_restock: "parts.restock",
  parts_cross_inventory: "parts.cross_inventory",
  parts_done_digest: "parts.done_digest",
};

/**
 * Returns how many people actually got notified (post opt-out filtering) — used to log the Done-button activity, see partsDoneActivityLog.ts.
 *
 * Delivered to the normal bell (notifications table) so every recipient sees
 * it — the older Firebase bell is only read by HR accounts. Anyone with no
 * profile row (Firebase-only account) still gets the Firebase copy, as before.
 * Extra people from Admin → Notification Organizer → Routing are included.
 */
export async function notifyPartsManagers(
  companyId: string | null,
  roleCodes: string[],
  triggerKey: string,
  payload: Omit<AppNotification, "id" | "uid" | "isRead" | "createdAt">
): Promise<number> {
  const firestoreLookups = await Promise.all(
    roleCodes.map((code) => getUidsForFirestoreRole(ROLE_LABELS[code] || code, companyId ?? ""))
  );
  const supabaseUids = await getFirebaseUidsForRoles(roleCodes);
  const candidates = Array.from(new Set([...firestoreLookups.flat(), ...supabaseUids]));
  const uids = await filterOptedIn(candidates, triggerKey);

  // Firebase uid -> active profile id, plus Extra people for this trigger.
  const profileByUid = new Map<string, string>();
  if (uids.length > 0) {
    const { data } = await supabase.from("profiles").select("id, firebase_uid").eq("is_active", true).in("firebase_uid", uids);
    for (const p of data ?? []) profileByUid.set(p.firebase_uid as string, p.id as string);
  }
  const profileIds = new Set(profileByUid.values());
  const extras = (await getExtraRecipients())[triggerKey] ?? [];
  if (extras.length > 0) {
    const { data } = await supabase.from("profiles").select("id, firebase_uid").eq("is_active", true).in("id", extras);
    const extraUids = (data ?? []).map((p) => p.firebase_uid as string).filter(Boolean);
    const allowed = new Set(await filterOptedIn(extraUids, triggerKey));
    for (const p of data ?? []) if (!p.firebase_uid || allowed.has(p.firebase_uid as string)) profileIds.add(p.id as string);
  }
  const firebaseOnly = uids.filter((uid) => !profileByUid.has(uid));

  const text = [payload.title, payload.body].filter(Boolean).join(" — ");
  const linkTo = payload.link ?? (payload.ticketNo ? `/ticket/${payload.ticketNo}` : null);
  const results = await Promise.allSettled(
    [...profileIds].map((id) => createNotification({ recipientId: id, senderId: null, senderName: null, body: text, linkTo, eventKey: EVENT_KEY[triggerKey] ?? null }))
  );
  if (firebaseOnly.length > 0) await sendNotification(firebaseOnly, payload);
  const firstFail = results.find((r): r is PromiseRejectedResult => r.status === "rejected");
  // Same as before: if nobody got it, the caller sees the error.
  if (firstFail && results.every((r) => r.status === "rejected") && firebaseOnly.length === 0) throw firstFail.reason;
  return results.filter((r) => r.status === "fulfilled").length + firebaseOnly.length;
}
