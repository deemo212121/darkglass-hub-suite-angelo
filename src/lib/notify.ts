/**
 * Notification routing (Notification Organizer, Phases 2–4).
 *
 * Who gets a role-configurable alert = active people whose role (primary or
 * extra) is in the trigger's roles (notification_role_gates, else its
 * defaults) + the trigger's Extra people (notification_extra_recipients),
 * minus anyone opted out (notification_user_opt_outs). Admins edit all three
 * in Admin → Notification Organizer → Routing.
 *
 * notifyTrigger() sends to that list through the normal bell
 * (createNotification), so everyone sees it — not the older Firebase bell
 * that only HR reads.
 */
import { supabase } from "@/lib/supabase/client";
import { createNotification } from "@/lib/supabase/notifications";
import { getEffectiveNotificationRoles } from "@/lib/supabase/notificationRoleGates";
import { pickRecipients, triggerByKey } from "@/lib/notificationTriggers";

export interface RoutedPerson {
  id: string;
  firebase_uid: string | null;
  display_name: string | null;
  email: string | null;
  role: string | null;
  extra_roles: string[] | null;
  is_active: boolean;
  /** Why they get it: their role, or listed as an extra person. */
  via: "role" | "extra";
}

/**
 * trigger_key -> profile ids. Before migration 0504 (no table yet) each
 * trigger's fallbackExtraIds are used, so nobody drops off.
 */
export async function getExtraRecipients(): Promise<Record<string, string[]>> {
  const { data, error } = await supabase.from("notification_extra_recipients").select("trigger_key, profile_id");
  if (error) {
    const { NOTIFICATION_TRIGGERS } = await import("@/lib/notificationTriggers");
    return Object.fromEntries(NOTIFICATION_TRIGGERS.filter((t) => t.fallbackExtraIds?.length).map((t) => [t.key, [...t.fallbackExtraIds!]]));
  }
  const out: Record<string, string[]> = {};
  for (const r of data ?? []) (out[r.trigger_key as string] ??= []).push(r.profile_id as string);
  return out;
}

export async function addExtraRecipient(triggerKey: string, profileId: string): Promise<void> {
  const { error } = await supabase.from("notification_extra_recipients").insert({ trigger_key: triggerKey, profile_id: profileId });
  if (error && (error as { code?: string }).code !== "23505") throw new Error(error.message);
}

export async function removeExtraRecipient(triggerKey: string, profileId: string): Promise<void> {
  const { error } = await supabase.from("notification_extra_recipients").delete().eq("trigger_key", triggerKey).eq("profile_id", profileId);
  if (error) throw new Error(error.message);
}

/** Pure: who gets a trigger, given the routing data. */
export function routeTrigger(
  people: Omit<RoutedPerson, "via">[],
  roles: string[],
  extraIds: string[],
  optedOutUids: Set<string>
): RoutedPerson[] {
  return pickRecipients(people, roles, extraIds, optedOutUids);
}

/** Live lookup of who gets a trigger right now. */
export async function resolveTriggerRecipients(triggerKey: string): Promise<RoutedPerson[]> {
  const [roles, extras, optRes, peopleRes] = await Promise.all([
    getEffectiveNotificationRoles(triggerKey),
    getExtraRecipients(),
    supabase.from("notification_user_opt_outs").select("firebase_uid").eq("trigger_key", triggerKey),
    supabase.from("profiles").select("id, firebase_uid, display_name, email, role, extra_roles, is_active").eq("is_active", true),
  ]);
  if (peopleRes.error) throw new Error(peopleRes.error.message);
  const opted = new Set((optRes.data ?? []).map((r: any) => r.firebase_uid as string));
  return routeTrigger((peopleRes.data ?? []) as any, roles, extras[triggerKey] ?? [], opted);
}

/**
 * Profile ids routed for a trigger, minus `exclude` (e.g. whoever caused it).
 * If routing can't be read, falls back to the trigger's default roles + fallback extras
 * so an alert never silently goes to nobody because of a lookup error.
 */
export async function routedRecipientIds(triggerKey: string, exclude: (string | null | undefined)[] = []): Promise<string[]> {
  const skip = new Set(exclude.filter(Boolean) as string[]);
  try {
    return (await resolveTriggerRecipients(triggerKey)).map((p) => p.id).filter((id) => !skip.has(id));
  } catch (err) {
    console.warn(`[notify] routing lookup failed for ${triggerKey}, using defaults:`, err);
    const t = triggerByKey(triggerKey);
    const { data } = await supabase.from("profiles").select("id, firebase_uid, role, extra_roles, is_active").eq("is_active", true);
    return pickRecipients((data ?? []) as any[], t?.defaultRoles ?? [], t?.fallbackExtraIds ?? [], new Set())
      .map((p) => p.id as string)
      .filter((id) => !skip.has(id));
  }
}

/**
 * Send one bell notification to everyone routed for `triggerKey`.
 * Never throws; returns how many got it / failed (failures are logged by createNotification).
 */
export async function notifyTrigger(
  triggerKey: string,
  eventKey: string,
  msg: { senderId?: string | null; senderName?: string | null; body: string; linkTo?: string | null; idempotencyKey?: string | null }
): Promise<{ sent: number; failed: number }> {
  let people: RoutedPerson[] = [];
  try {
    people = await resolveTriggerRecipients(triggerKey);
  } catch (err) {
    console.warn(`[notify] couldn't find recipients for ${triggerKey}:`, err);
    return { sent: 0, failed: 0 };
  }
  const results = await Promise.allSettled(
    people.map((p) =>
      createNotification({
        recipientId: p.id,
        senderId: msg.senderId ?? null,
        senderName: msg.senderName ?? null,
        body: msg.body,
        linkTo: msg.linkTo ?? null,
        eventKey,
        idempotencyKey: msg.idempotencyKey ?? null,
      })
    )
  );
  const failed = results.filter((r) => r.status === "rejected").length;
  return { sent: results.length - failed, failed };
}
