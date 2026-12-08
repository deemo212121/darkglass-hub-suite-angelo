/**
 * Firestore-backed notification system.
 * Collection: notifications/{uid}/items/{notifId}
 *
 * Supports:
 *  - System-triggered alerts (parts, claims, tech EOD)
 *  - Targeted delivery to specific UIDs or role groups
 *  - Real-time unread count via onSnapshot
 */
import {
  collection,
  doc,
  addDoc,
  getDocs,
  updateDoc,
  deleteDoc,
  onSnapshot,
  query,
  where,
  orderBy,
  serverTimestamp,
  Timestamp,
  type Unsubscribe,
} from "firebase/firestore";
import { db, isFirebaseReady } from "./config";
import { logSends } from "../supabase/notificationLog";

export type NotifKind =
  | "system"
  | "part_status_change"
  | "cross_inventory_request"
  | "tech_eod_reminder"
  | "restock_auto"
  | "claim_part_tamper"
  | "warning_mistake_issued"
  | "jotform_submission";

export interface AppNotification {
  id: string;
  uid: string;           // recipient uid
  kind: NotifKind;
  title: string;
  body: string;
  link?: string;         // optional route to navigate to
  ticketNo?: string;     // attach a ticket number for deep-link
  isRead: boolean;
  /** Gmail-style flag to come back to later — independent of isRead. Absent on existing docs written before this field existed; treat as false. */
  starred?: boolean;
  createdAt: string;     // ISO string
  // Jotform's "Label: value, Label: value…" summary of every submitted
  // answer — only present on kind: "jotform_submission" notifications.
  answers?: string;
  // Any file-upload answers, re-hosted in Firebase Storage (see
  // src/lib/server/jotformBridge.ts) — only present on jotform_submission.
  photos?: string[];
  // Short summaries of any attachment that failed to mirror to Storage —
  // surfaced so a failure is visible here instead of only a server log.
  attachmentErrors?: string[];
}

// ─── Write ─────────────────────────────────────────────────────────────────

/** Send a notification to one or more UIDs. */
export async function sendNotification(
  recipientUids: string[],
  payload: Omit<AppNotification, "id" | "uid" | "isRead" | "createdAt">
): Promise<void> {
  if (!isFirebaseReady() || !db) return;
  // Firestore rejects a field explicitly set to `undefined` (unlike `null`
  // or simply omitting it) — strip those out so callers can pass optional
  // fields like `link`/`ticketNo` as `undefined` without the whole write
  // failing. Without this, addDoc() throws and the notification never
  // saves, silently, unless the caller happens to await + catch it.
  const cleanPayload = Object.fromEntries(
    Object.entries(payload).filter(([, v]) => v !== undefined)
  ) as typeof payload;
  // Notification Organizer log (best-effort, never changes the send).
  const preview = [payload.title, payload.body].filter(Boolean).join(" — ");
  const log = (uid: string, err?: unknown) =>
    void logSends([{
      channel: "in_app_firebase",
      status: err ? "failed" : "sent",
      source: "firebase-sender",
      recipientRef: uid,
      body: preview,
      linkTo: payload.link ?? null,
      error: err ? (err instanceof Error ? err.message : String(err)) : null,
    }]);
  await Promise.all(
    recipientUids.map((uid) =>
      addDoc(collection(db!, "notifications", uid, "items"), {
        ...cleanPayload,
        uid,
        isRead: false,
        createdAt: serverTimestamp(),
      }).then(
        (ref) => { log(uid); return ref; },
        (err) => { log(uid, err); throw err; }
      )
    )
  );
}

/**
 * Firebase uids whose users_index.userType (their PRIMARY role, stamped
 * once at account creation — see src/lib/firebase/users.ts) matches
 * roleLabel. Exported separately from sendNotificationToRole so callers
 * that also need to cross-check Supabase's extra_roles (which this
 * legacy Firestore index has no concept of) can merge both lookups
 * before sending, instead of double-notifying anyone in both sets.
 */
export async function getUidsForFirestoreRole(roleLabel: string, companyId: string): Promise<string[]> {
  if (!isFirebaseReady() || !db) return [];
  const q = query(
    collection(db!, "users_index"),
    where("userType", "==", roleLabel),
    where("companyId", "==", companyId)
  );
  const snap = await getDocs(q);
  return snap.docs.map((d) => d.data().uid as string).filter(Boolean);
}

/** Convenience: notify by role label (looks up users from users_index). */
export async function sendNotificationToRole(
  roleLabel: string,
  companyId: string,
  payload: Omit<AppNotification, "id" | "uid" | "isRead" | "createdAt">
): Promise<void> {
  const uids = await getUidsForFirestoreRole(roleLabel, companyId);
  if (uids.length > 0) await sendNotification(uids, payload);
}

/** Notify specific named users (Naveen, Ian, Tina) by display name. */
export async function sendNotificationToUsers(
  displayNames: string[],
  companyId: string,
  payload: Omit<AppNotification, "id" | "uid" | "isRead" | "createdAt">
): Promise<void> {
  if (!isFirebaseReady() || !db) return;
  const uids: string[] = [];
  for (const name of displayNames) {
    const q = query(
      collection(db!, "users_index"),
      where("displayName", "==", name),
      where("companyId", "==", companyId)
    );
    const snap = await getDocs(q);
    snap.docs.forEach((d) => {
      const uid = d.data().uid as string;
      if (uid) uids.push(uid);
    });
  }
  if (uids.length > 0) await sendNotification(uids, payload);
}

// ─── Read ───────────────────────────────────────────────────────────────────

export async function getNotifications(uid: string): Promise<AppNotification[]> {
  if (!isFirebaseReady() || !db) return [];
  const q = query(
    collection(db!, "notifications", uid, "items"),
    orderBy("createdAt", "desc")
  );
  const snap = await getDocs(q);
  return snap.docs.map((d) => ({
    id: d.id,
    ...(d.data() as Omit<AppNotification, "id" | "createdAt">),
    createdAt:
      d.data().createdAt instanceof Timestamp
        ? (d.data().createdAt as Timestamp).toDate().toISOString()
        : String(d.data().createdAt ?? ""),
  }));
}

export function subscribeNotifications(
  uid: string,
  onChange: (items: AppNotification[]) => void
): Unsubscribe {
  if (!isFirebaseReady() || !db) return () => {};
  const q = query(
    collection(db!, "notifications", uid, "items"),
    orderBy("createdAt", "desc")
  );
  return onSnapshot(q, (snap) => {
    const items = snap.docs.map((d) => ({
      id: d.id,
      ...(d.data() as Omit<AppNotification, "id" | "createdAt">),
      createdAt:
        d.data().createdAt instanceof Timestamp
          ? (d.data().createdAt as Timestamp).toDate().toISOString()
          : String(d.data().createdAt ?? ""),
    }));
    onChange(items);
  });
}

export async function markNotificationRead(uid: string, notifId: string): Promise<void> {
  if (!isFirebaseReady() || !db) return;
  await updateDoc(doc(db!, "notifications", uid, "items", notifId), { isRead: true });
}

export async function markNotificationUnread(uid: string, notifId: string): Promise<void> {
  if (!isFirebaseReady() || !db) return;
  await updateDoc(doc(db!, "notifications", uid, "items", notifId), { isRead: false });
}

export async function setNotificationStarred(uid: string, notifId: string, starred: boolean): Promise<void> {
  if (!isFirebaseReady() || !db) return;
  await updateDoc(doc(db!, "notifications", uid, "items", notifId), { starred });
}

export async function deleteNotification(uid: string, notifId: string): Promise<void> {
  if (!isFirebaseReady() || !db) return;
  await deleteDoc(doc(db!, "notifications", uid, "items", notifId));
}

export async function markAllNotificationsRead(uid: string): Promise<void> {
  if (!isFirebaseReady() || !db) return;
  const q = query(
    collection(db!, "notifications", uid, "items"),
    where("isRead", "==", false)
  );
  const snap = await getDocs(q);
  await Promise.all(snap.docs.map((d) => updateDoc(d.ref, { isRead: true })));
}
