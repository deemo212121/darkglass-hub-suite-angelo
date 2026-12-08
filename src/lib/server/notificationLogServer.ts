/**
 * Server-side email logging for Admin → Notification Organizer
 * (notification_log, migration 0503).
 *
 * Records only the subject and recipient address — never the email body
 * (some carry passwords or pay). "sent" means Gmail accepted the message;
 * it does NOT mean it was delivered or opened.
 *
 * Best-effort: never throws, never changes whether or how the email is
 * sent, and gives up after 3 seconds.
 */

export interface EmailLogContext {
  supabaseUrl: string;
  serviceKey: string;
  companyId: string | null | undefined;
  eventKey: string;
  to: string;
  subject: string;
  recipientId?: string | null;
  isTest?: boolean;
}

async function writeEmailLog(ctx: EmailLogContext, status: "sent" | "failed", err?: unknown): Promise<void> {
  if (!ctx.companyId || !ctx.supabaseUrl || !ctx.serviceKey) return;
  try {
    const now = new Date().toISOString();
    await fetch(`${ctx.supabaseUrl}/rest/v1/notification_log`, {
      method: "POST",
      headers: {
        apikey: ctx.serviceKey,
        Authorization: `Bearer ${ctx.serviceKey}`,
        "Content-Type": "application/json",
        Prefer: "return=minimal",
      },
      body: JSON.stringify({
        company_id: ctx.companyId,
        event_key: ctx.eventKey,
        channel: "email",
        status,
        recipient_id: ctx.recipientId ?? null,
        recipient_ref: ctx.to.slice(0, 300),
        sender_name: "Email",
        body_preview: ctx.subject.slice(0, 300),
        error: err ? (err instanceof Error ? err.message : String(err)).slice(0, 500) : null,
        is_test: !!ctx.isTest,
        source: "email-sender",
        sent_at: status === "sent" ? now : null,
        failed_at: status === "failed" ? now : null,
      }),
      signal: typeof AbortSignal !== "undefined" && "timeout" in AbortSignal ? AbortSignal.timeout(3000) : undefined,
    });
  } catch {
    /* logging must never affect the email */
  }
}

export interface ServerRoutedPerson {
  id: string;
  firebase_uid: string | null;
  role: string | null;
  extra_roles: string[] | null;
  via: "role" | "extra";
}

/**
 * Who gets a role-configurable alert, read on the server with the service
 * key: the trigger's roles (company override, else defaults) + Extra people
 * − opted-out people, active profiles of `companyId` only. Same rules as
 * the browser (notificationTriggers.ts pickRecipients).
 *
 * If the routing tables can't be read, the trigger's defaults are used, so
 * an alert never goes to nobody because of a lookup error. Throws only if
 * the profile list itself can't be read.
 */
export async function routedRecipientsServer(
  env: { supabaseUrl: string; serviceKey: string },
  companyId: string,
  triggerKey: string
): Promise<ServerRoutedPerson[]> {
  const { triggerByKey, pickRecipients } = await import("@/lib/notificationTriggers");
  const t = triggerByKey(triggerKey);
  const headers = { apikey: env.serviceKey, Authorization: `Bearer ${env.serviceKey}` };
  const get = async <T,>(path: string): Promise<T[] | null> => {
    try {
      const r = await fetch(`${env.supabaseUrl}/rest/v1/${path}`, { headers });
      return r.ok ? ((await r.json()) as T[]) : null;
    } catch {
      return null;
    }
  };
  const c = encodeURIComponent(companyId);
  const k = encodeURIComponent(triggerKey);
  const [gates, extras, optOuts, people] = await Promise.all([
    get<{ role: string }>(`notification_role_gates?select=role&company_id=eq.${c}&trigger_key=eq.${k}`),
    get<{ profile_id: string }>(`notification_extra_recipients?select=profile_id&company_id=eq.${c}&trigger_key=eq.${k}`),
    get<{ firebase_uid: string }>(`notification_user_opt_outs?select=firebase_uid&company_id=eq.${c}&trigger_key=eq.${k}`),
    get<{ id: string; firebase_uid: string | null; role: string | null; extra_roles: string[] | null }>(
      `profiles?select=id,firebase_uid,role,extra_roles&company_id=eq.${c}&is_active=eq.true`
    ),
  ]);
  if (!people) throw new Error("couldn't read profiles");
  const roles = gates && gates.length > 0 ? gates.map((g) => g.role) : t?.defaultRoles ?? [];
  const extraIds = extras ? extras.map((e) => e.profile_id) : [...(t?.fallbackExtraIds ?? [])];
  const opted = new Set((optOuts ?? []).map((o) => o.firebase_uid));
  return pickRecipients(people, roles, extraIds, opted);
}

/**
 * Notification Organizer, Phase 2: server alerts still written to the older
 * Firebase bell only reach HR / HR Manager accounts (the only ones whose bell
 * reads Firebase). This puts the same alert in the normal bell
 * (`notifications`) for every NON-HR recipient, so each person sees it once.
 * HR keeps getting the Firebase copy as before.
 *
 * `idempotencyKey` stops a retried webhook from adding it twice (needs
 * migration 0504; before that the rows are added without it).
 * Best-effort: never throws.
 */
export async function bellForNonHrRecipients(
  env: { supabaseUrl: string; serviceKey: string },
  companyId: string,
  firebaseUids: string[],
  msg: { title: string; body: string; link?: string | null; eventKey: string; idempotencyKey?: string | null; senderName?: string | null }
): Promise<void> {
  if (!companyId || firebaseUids.length === 0 || !env.supabaseUrl || !env.serviceKey) return;
  const headers = {
    apikey: env.serviceKey,
    Authorization: `Bearer ${env.serviceKey}`,
    "Content-Type": "application/json",
    Prefer: "return=minimal",
  };
  try {
    const uniq = Array.from(new Set(firebaseUids));
    const res = await fetch(
      `${env.supabaseUrl}/rest/v1/profiles?select=id,role,extra_roles&company_id=eq.${encodeURIComponent(companyId)}&is_active=eq.true` +
        `&firebase_uid=in.(${uniq.map((u) => `"${encodeURIComponent(u)}"`).join(",")})`,
      { headers }
    );
    if (!res.ok) return;
    const people = (await res.json()) as Array<{ id: string; role: string | null; extra_roles: string[] | null }>;
    const nonHr = people.filter(
      (p) => ![p.role, ...(p.extra_roles ?? [])].some((r) => ["HR", "HR_MANAGER"].includes(String(r ?? "").toUpperCase()))
    );
    if (nonHr.length === 0) return;
    const text = [msg.title, msg.body].filter(Boolean).join(" — ");
    const base = (id: string) => ({
      company_id: companyId,
      recipient_id: id,
      sender_id: null,
      sender_name: msg.senderName ?? null,
      body: text,
      link_to: msg.link ?? null,
    });
    const tagged = (id: string) => ({ ...base(id), event_key: msg.eventKey, idempotency_key: msg.idempotencyKey ?? null });
    const post = (rows: unknown[]) => fetch(`${env.supabaseUrl}/rest/v1/notifications`, { method: "POST", headers, body: JSON.stringify(rows) });

    let r = await post(nonHr.map((p) => tagged(p.id)));
    if (r.status === 400 && /(event_key|idempotency_key)/.test(await r.clone().text())) {
      r = await post(nonHr.map((p) => base(p.id))); // 0504 not run yet
    }
    if (r.status === 409) {
      // Some already have it (retried webhook) — add the rest one by one.
      await Promise.all(nonHr.map((p) => post([tagged(p.id)]).catch(() => undefined)));
    }
  } catch (err) {
    console.warn("[bellForNonHrRecipients] not added to the bell:", err);
  }
}

/** Runs `send` exactly as before, then records sent / failed. Re-throws the send's own error unchanged. */
export async function withEmailLog<T>(ctx: EmailLogContext, send: () => Promise<T>): Promise<T> {
  let result: T;
  try {
    result = await send();
  } catch (err) {
    await writeEmailLog(ctx, "failed", err);
    throw err;
  }
  await writeEmailLog(ctx, "sent");
  return result;
}
