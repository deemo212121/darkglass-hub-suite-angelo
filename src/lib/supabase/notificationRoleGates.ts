/**
 * Per-company overrides for which role(s) get notified by each of the
 * app's role-configurable notification triggers — see migration 0171
 * (notification_role_gates), same shape/semantics as
 * module_role_gate_overrides (moduleRoleGates.ts): a trigger with no
 * override rows falls back to its own hardcoded defaultRoles below, and
 * editing a trigger always replaces its whole allowed-role set, never a
 * partial diff.
 *
 * Scope is deliberately limited to notifications that are genuinely
 * "which role should hear about this" in nature — not every notification
 * in the app fits that shape. Some go to named individuals (e.g. the
 * unauthorized-part-edit alert on the ticket page) or back to whoever
 * originally requested something (Truck Stock approve/reject/received) —
 * those aren't role-configurable and aren't listed here.
 */
import { supabase } from "./client";

// The trigger list lives in a plain file the server can import too.
import { NOTIFICATION_TRIGGERS, type NotificationTrigger } from "@/lib/notificationTriggers";
export { NOTIFICATION_TRIGGERS, type NotificationTrigger };

export async function getNotificationRoleGateOverrides(): Promise<Record<string, string[]>> {
  const { data, error } = await supabase.from("notification_role_gates").select("trigger_key, role");
  if (error) {
    console.error("getNotificationRoleGateOverrides error:", error.message);
    return {};
  }
  const out: Record<string, string[]> = {};
  for (const row of data ?? []) {
    (out[row.trigger_key] ??= []).push(row.role);
  }
  return out;
}

/** Replaces the complete allowed-role set for one trigger. Admin/SuperAdmin only — enforced by RLS. */
export async function setNotificationRoleGateOverride(triggerKey: string, allowedRoles: string[]): Promise<void> {
  const { error: deleteError } = await supabase.from("notification_role_gates").delete().eq("trigger_key", triggerKey);
  if (deleteError) throw new Error(deleteError.message);
  if (allowedRoles.length === 0) return;
  const { error: insertError } = await supabase
    .from("notification_role_gates")
    .insert(allowedRoles.map((role) => ({ trigger_key: triggerKey, role })));
  if (insertError) throw new Error(insertError.message);
}

/** Effective role list for one trigger — its override if it has any rows, else its hardcoded default. */
export async function getEffectiveNotificationRoles(triggerKey: string): Promise<string[]> {
  const overrides = await getNotificationRoleGateOverrides();
  if (overrides[triggerKey]) return overrides[triggerKey];
  return NOTIFICATION_TRIGGERS.find((t) => t.key === triggerKey)?.defaultRoles ?? [];
}
