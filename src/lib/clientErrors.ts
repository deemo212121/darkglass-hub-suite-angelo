/**
 * Screen errors (migration 0486, AHS Server Status → Screen Errors): records
 * what goes wrong on people's screens, quietly — nothing is shown to them.
 *
 *   crash   — a page that failed to show (reportPageCrash, from the root ErrorComponent)
 *   error   — a script error (window "error")
 *   promise — a failed action nothing caught (window "unhandledrejection")
 *   request — a database / app-server request refused (400+) or with no connection
 *   toast   — a red error message the app showed (sonner toast.error)
 *
 * The same error is sent at most once every 5 minutes per tab, and at most 30
 * per tab, batched every few seconds. Requests the app expects to fail and
 * handles itself (a migration not run yet, a cancelled request) are left out.
 * If the table isn't there yet (0486 not run), it stops trying.
 */
import { toast } from "sonner";
import { supabase } from "./supabase/client";

type Kind = "crash" | "error" | "promise" | "request" | "toast";

const TABLE = "client_errors";
const MAX_PER_TAB = 30;
const SAME_AGAIN_MS = 5 * 60_000;

let installed = false;
let disabled = false;
let userName: string | null = null;
let signedIn = false;
let sentCount = 0;
const lastSent = new Map<string, number>();
let queue: Record<string, unknown>[] = [];
let timer: ReturnType<typeof setTimeout> | null = null;

const clip = (s: string, n: number) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);

function device(): string {
  const w = window.innerWidth;
  return w < 640 ? "phone" : w < 1024 ? "tablet" : "computer";
}

function textOf(v: unknown): { message: string; details: string } {
  if (v instanceof Error) return { message: v.message || v.name || "Error", details: v.stack ?? "" };
  if (typeof v === "string") return { message: v, details: "" };
  if (v && typeof v === "object") {
    const o = v as Record<string, unknown>;
    const message = typeof o.message === "string" ? o.message : "";
    let details = "";
    try { details = JSON.stringify(v); } catch { /* circular */ }
    return { message: message || details || "Unknown error", details };
  }
  return { message: String(v ?? "Unknown error"), details: "" };
}

function flush() {
  timer = null;
  if (disabled || queue.length === 0 || !signedIn) return;
  const batch = queue;
  queue = [];
  void supabase
    .from(TABLE)
    .insert(batch)
    .then(({ error }) => {
      if (!error) return;
      // Table not there yet (0486 not run): stop for this tab. Anything else: drop this batch only.
      if (/client_errors/i.test(error.message) && /does not exist|schema cache|could not find/i.test(error.message)) disabled = true;
      console.warn("Screen errors not recorded:", error.message);
    });
}

/** Record one error (deduped / capped). */
export function reportClientError(kind: Kind, message: string, details = "") {
  if (typeof window === "undefined" || disabled) return;
  const msg = clip(message.trim() || "Unknown error", 1000);
  const path = clip(window.location.pathname + window.location.search, 300);
  const key = `${kind}|${msg}|${window.location.pathname}`;
  const now = Date.now();
  if ((lastSent.get(key) ?? 0) > now - SAME_AGAIN_MS) return;
  if (sentCount >= MAX_PER_TAB) return;
  lastSent.set(key, now);
  sentCount++;
  queue.push({
    kind,
    path,
    message: msg,
    details: details ? clip(details, 4000) : null,
    user_name: userName ? clip(userName, 200) : null,
    device: device(),
    browser: clip(navigator.userAgent, 300),
    git_sha: ((globalThis as { __GIT_SHA__?: string }).__GIT_SHA__ ?? "").slice(0, 64) || null,
  });
  if (!timer) timer = setTimeout(flush, 4000);
}

/** A page that failed to show. */
export function reportPageCrash(err: unknown) {
  const { message, details } = textOf(err);
  reportClientError("crash", message, details);
}

/** Who is signed in — errors before sign-in aren't sent (the database couldn't say who). */
export function setClientErrorUser(name: string | null, isSignedIn: boolean) {
  userName = name;
  signedIn = isSignedIn;
  if (signedIn && queue.length && !timer) timer = setTimeout(flush, 4000);
}

// Failures the app expects and handles itself — not worth a row.
const EXPECTED = /PGRST205|PGRST204|42P01|42703|does not exist|schema cache|could not find the|AbortError|aborted/i;

function requestUrl(input: RequestInfo | URL): string {
  return typeof input === "string" ? input : input instanceof URL ? input.href : (input as Request).url;
}

function watchedRequest(url: string): URL | null {
  try {
    const u = new URL(url, window.location.origin);
    if (u.pathname.includes(`/rest/v1/${TABLE}`)) return null;
    if (/\/(rest|storage|functions)\/v1\//.test(u.pathname)) return u;
    if (u.origin === window.location.origin && u.pathname.startsWith("/api/")) return u;
    return null;
  } catch {
    return null;
  }
}

/** Install once (root component). Returns nothing to undo: it lasts the tab. */
export function installClientErrorCapture() {
  if (installed || typeof window === "undefined") return;
  installed = true;

  window.addEventListener("error", (event) => {
    const e = event as ErrorEvent;
    // A failed <img> / <script> load has no message — skip those.
    if (!e.message && !e.error) return;
    const { message, details } = textOf(e.error ?? e.message);
    reportClientError("error", message, details || `${e.filename ?? ""}:${e.lineno ?? ""}`);
  });
  window.addEventListener("unhandledrejection", (event) => {
    const { message, details } = textOf((event as PromiseRejectionEvent).reason);
    if (EXPECTED.test(message)) return;
    reportClientError("promise", message, details);
  });

  // Red error messages the app shows.
  const t = toast as unknown as { error: (msg: unknown, data?: unknown) => unknown };
  const originalError = t.error;
  t.error = (msg: unknown, data?: unknown) => {
    try {
      const text = typeof msg === "string" ? msg : textOf(msg).message;
      const desc = data && typeof data === "object" && typeof (data as { description?: unknown }).description === "string" ? (data as { description: string }).description : "";
      reportClientError("toast", text, desc);
    } catch { /* never break the toast */ }
    return originalError(msg, data);
  };

  // Requests the database / app server refused.
  const originalFetch = window.fetch;
  window.fetch = function (this: unknown, input: RequestInfo | URL, init?: RequestInit) {
    const p = originalFetch.call(this ?? window, input, init);
    const u = watchedRequest(requestUrl(input));
    if (!u) return p;
    const method = (init?.method ?? (input instanceof Request ? input.method : "GET")).toUpperCase();
    const where = `${method} ${u.pathname.replace(/^\/rest\/v1\//, "")}`;
    p.then(
      (res) => {
        if (res.ok || res.status === 401) return;
        res
          .clone()
          .text()
          .then((body) => {
            let message = body;
            try { const j = JSON.parse(body); message = j.message || j.error || j.msg || body; } catch { /* not JSON */ }
            if (EXPECTED.test(body)) return;
            reportClientError("request", `${where} → ${res.status}: ${clip(String(message), 400)}`, clip(body, 3000));
          })
          .catch(() => {});
      },
      (err) => {
        const { message } = textOf(err);
        if (EXPECTED.test(message) || init?.signal?.aborted) return;
        reportClientError("request", `${where} → no connection: ${message}`);
      },
    );
    return p;
  };

  // Send what's waiting before the tab closes.
  window.addEventListener("pagehide", () => flush());
}
