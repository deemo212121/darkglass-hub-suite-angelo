/**
 * Bell-icon notifications — a dedicated table (see migration 0035),
 * separate from the internal messenger's dm_threads/messages. Sending one
 * of these never creates or touches a DM thread, so it only ever shows up
 * in the recipient's notification bell, not their Messages inbox.
 */

import { supabase } from "./client";

export interface NotificationRow {
  id: string;
  recipientId: string;
  senderId: string | null;
  senderName: string | null;
  body: string;
  linkTo: string | null;
  isRead: boolean;
  /** Gmail-style flag to come back to later — independent of read/unread. See migration 0189. */
  starred: boolean;
  createdAt: string;
}

function mapRow(row: any): NotificationRow {
  return {
    id: row.id,
    recipientId: row.recipient_id,
    senderId: row.sender_id ?? null,
    senderName: row.sender_name ?? null,
    body: row.body,
    linkTo: row.link_to ?? null,
    isRead: Boolean(row.read_at),
    starred: Boolean(row.starred),
    createdAt: row.created_at,
  };
}

const SELECT_COLUMNS = "id, recipient_id, sender_id, sender_name, body, link_to, read_at, starred, created_at";

/** The bell-icon feed for the caller, newest first. */
export async function getMyNotifications(profileId: string, limit = 30): Promise<NotificationRow[]> {
  if (!profileId) return [];
  const { data, error } = await supabase
    .from("notifications")
    .select(SELECT_COLUMNS)
    .eq("recipient_id", profileId)
    .order("created_at", { ascending: false })
    .limit(limit);
  if (error) {
    console.error("getMyNotifications error:", error.message);
    return [];
  }
  return (data ?? []).map(mapRow);
}

// Set once a send finds the 0504 columns missing, so later sends skip them.
let tagColumnsMissing = false;

/**
 * Send a bell notification to one recipient.
 *
 * Optional (Notification Organizer, migration 0504):
 *  - eventKey: the registry event (src/lib/notificationRegistry.ts) it belongs to
 *  - idempotencyKey: the same key never lands twice for one person (a repeat is skipped quietly)
 *  - isTest: a test send from the Organizer
 * A failed send is recorded in the Organizer's log before the error is thrown as before.
 */
export async function createNotification(input: {
  recipientId: string;
  senderId: string | null;
  senderName: string | null;
  body: string;
  linkTo?: string | null;
  eventKey?: string | null;
  idempotencyKey?: string | null;
  isTest?: boolean;
}): Promise<void> {
  const base = {
    recipient_id: input.recipientId,
    sender_id: input.senderId,
    sender_name: input.senderName,
    body: input.body,
    link_to: input.linkTo || null,
  };
  const tags: Record<string, unknown> = {};
  if (input.eventKey) tags.event_key = input.eventKey;
  if (input.idempotencyKey) tags.idempotency_key = input.idempotencyKey;
  if (input.isTest) tags.is_test = true;
  const hasTags = Object.keys(tags).length > 0 && !tagColumnsMissing;

  let { error } = await supabase.from("notifications").insert(hasTags ? { ...base, ...tags } : base);
  // 0504 not run yet: send without the tags rather than not at all.
  if (error && hasTags && /(event_key|idempotency_key|is_test)/.test(error.message)) {
    tagColumnsMissing = true;
    ({ error } = await supabase.from("notifications").insert(base));
  }
  if (error) {
    // Same alert already delivered to this person (idempotency key) — not a failure.
    if (input.idempotencyKey && (error as { code?: string }).code === "23505") return;
    console.error("createNotification error:", error.message);
    const { logSends } = await import("./notificationLog");
    void logSends([{
      channel: "in_app", status: "failed", source: "bell-sender", eventKey: input.eventKey ?? null,
      recipientId: input.recipientId, senderId: input.senderId, senderName: input.senderName,
      body: input.body, linkTo: input.linkTo ?? null, error: error.message,
    }]);
    throw new Error(error.message);
  }
}

export async function markNotificationRead(id: string): Promise<void> {
  const { error } = await supabase
    .from("notifications")
    .update({ read_at: new Date().toISOString() })
    .eq("id", id)
    .is("read_at", null);
  if (error) console.warn("markNotificationRead:", error.message);
}

export async function markNotificationUnread(id: string): Promise<void> {
  const { error } = await supabase
    .from("notifications")
    .update({ read_at: null })
    .eq("id", id);
  if (error) console.warn("markNotificationUnread:", error.message);
}

export async function markAllNotificationsRead(profileId: string): Promise<void> {
  const { error } = await supabase
    .from("notifications")
    .update({ read_at: new Date().toISOString() })
    .eq("recipient_id", profileId)
    .is("read_at", null);
  if (error) console.warn("markAllNotificationsRead:", error.message);
}

export async function setNotificationStarred(id: string, starred: boolean): Promise<void> {
  const { error } = await supabase.from("notifications").update({ starred }).eq("id", id);
  if (error) console.warn("setNotificationStarred:", error.message);
}

/** Permanently removes one notification — RLS (migration 0035) already scopes this to the caller's own recipient_id, so no profileId check is needed here. */
export async function deleteNotification(id: string): Promise<void> {
  const { error } = await supabase.from("notifications").delete().eq("id", id);
  if (error) console.warn("deleteNotification:", error.message);
}

/** Live-append any new notification addressed to me. Returns an unsubscribe function. */
export function subscribeToMyNotifications(profileId: string, onInsert: (row: NotificationRow) => void): () => void {
  const channelName = `notifications-${profileId}-${Date.now()}-${Math.random().toString(36).slice(2)}`;
  const sub = supabase
    .channel(channelName)
    .on(
      "postgres_changes",
      { event: "INSERT", schema: "public", table: "notifications", filter: `recipient_id=eq.${profileId}` },
      (payload: any) => {
        const row = payload?.new;
        if (row) onInsert(mapRow(row));
      }
    )
    .subscribe();
  return () => {
    try { supabase.removeChannel(sub); } catch { /* ignore */ }
  };
}
