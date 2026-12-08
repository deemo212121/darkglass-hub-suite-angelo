/**
 * Notification delivery log (migration 0503) — read by Admin → Notification
 * Organizer. Bell notifications are logged by a database trigger; the older
 * Firebase bell and the HR form DMs log their own rows through logSends().
 *
 * Logging is best-effort and can never change or block a send: logSends()
 * never throws, and stops trying for the session if the table isn't there
 * yet (before migration 0503 is run).
 */
import { supabase } from "./client";

export type LogChannel = "in_app" | "in_app_firebase" | "dm" | "email";
export type LogStatus = "generated" | "queued" | "sent" | "delivered" | "read" | "failed";

export interface NotificationLogRow {
  id: string;
  notification_id: string | null;
  event_key: string | null;
  channel: LogChannel;
  status: LogStatus;
  recipient_id: string | null;
  recipient_ref: string | null;
  sender_id: string | null;
  sender_name: string | null;
  body_preview: string | null;
  link_to: string | null;
  error: string | null;
  attempts: number;
  is_test: boolean;
  source: string;
  created_at: string;
  sent_at: string | null;
  read_at: string | null;
  failed_at: string | null;
  recipient_deleted_at: string | null;
}

const COLUMNS =
  "id, notification_id, event_key, channel, status, recipient_id, recipient_ref, sender_id, sender_name, body_preview, link_to, error, attempts, is_test, source, created_at, sent_at, read_at, failed_at, recipient_deleted_at";

export interface LogQuery {
  /** ISO date-time, inclusive. */
  since?: string;
  until?: string;
  channel?: LogChannel | "";
  status?: LogStatus | "";
  recipientId?: string;
  limit?: number;
}

export type LogFetchResult = { ok: true; rows: NotificationLogRow[] } | { ok: false; missingTable: boolean; error: string };

/** Newest first. Admin and above only (RLS). */
export async function fetchNotificationLog(q: LogQuery = {}): Promise<LogFetchResult> {
  let query = supabase.from("notification_log").select(COLUMNS).order("created_at", { ascending: false }).limit(q.limit ?? 2000);
  if (q.since) query = query.gte("created_at", q.since);
  if (q.until) query = query.lte("created_at", q.until);
  if (q.channel) query = query.eq("channel", q.channel);
  if (q.status) query = query.eq("status", q.status);
  if (q.recipientId) query = query.eq("recipient_id", q.recipientId);
  const { data, error } = await query;
  if (error) {
    const missingTable = /notification_log/.test(error.message) && /(does not exist|schema cache|not find)/i.test(error.message);
    return { ok: false, missingTable, error: error.message };
  }
  return { ok: true, rows: (data ?? []) as NotificationLogRow[] };
}

export interface LogSendInput {
  channel: LogChannel;
  status: "sent" | "failed";
  source: string;
  recipientId?: string | null;
  recipientRef?: string | null;
  senderId?: string | null;
  senderName?: string | null;
  body?: string | null;
  linkTo?: string | null;
  error?: string | null;
  eventKey?: string | null;
}

let loggingOff = false;

/** Record sends / failures. Never throws; safe to call without awaiting. */
export async function logSends(rows: LogSendInput[]): Promise<void> {
  if (loggingOff || rows.length === 0) return;
  try {
    const now = new Date().toISOString();
    const { error } = await supabase.from("notification_log").insert(
      rows.map((r) => ({
        channel: r.channel,
        status: r.status,
        source: r.source,
        event_key: r.eventKey ?? null,
        recipient_id: r.recipientId ?? null,
        recipient_ref: r.recipientRef ?? null,
        sender_id: r.senderId ?? null,
        sender_name: r.senderName ?? null,
        body_preview: r.body ? r.body.slice(0, 300) : null,
        link_to: r.linkTo ?? null,
        error: r.error ? r.error.slice(0, 500) : null,
        sent_at: r.status === "sent" ? now : null,
        failed_at: r.status === "failed" ? now : null,
      }))
    );
    if (error) {
      // Table not created yet (0503 not run) or no permission — stop trying this session.
      if (/notification_log|permission|policy|schema cache/i.test(error.message)) loggingOff = true;
      console.warn("[notificationLog] not logged:", error.message);
    }
  } catch (err) {
    console.warn("[notificationLog] not logged:", err);
  }
}
