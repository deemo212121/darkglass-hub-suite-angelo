/**
 * "Connect Gmail" — lets one company Admin connect their own Google
 * account (OAuth authorization-code flow, `gmail.send` scope — the app can
 * only SEND mail as that account, never read/manage their inbox), then
 * Payroll can send individual payslip emails from that connected address.
 * Same shape as googleDriveBridge.ts (drive.file scope) — reuses the same
 * OAuth client (GOOGLE_DRIVE_CLIENT_ID/SECRET) with an additional
 * registered redirect URI (this file's own pathname) rather than a second
 * Google Cloud OAuth client.
 *
 * ONE connection PER REGION per company ('US' or 'PH' — matching
 * AccountingDashboard.tsx's US/PH Payroll toggle), not one company-wide
 * connection — each region's payslips should come from its own address.
 * The refresh token is stored server-side only (see migration
 * 0113_hr_gmail_connections.sql) — regular users only ever see
 * connected/not-connected status (+ who connected it and which address)
 * via get_gmail_connection_status(p_region), never the token itself.
 *
 * TESTING PHASE: only a per-employee "send one payslip" action exists
 * (?action=send-payslip) — there is deliberately no bulk "send all"
 * action yet, so this can be tried on a single employee before any wider
 * rollout. One pathname (/api/gmail) handles:
 *  - ?action=connect&region=US|PH&idToken=...  — redirects to Google's
 *    consent screen for that region's connection.
 *  - ?code=...&state=...                       — Google's own OAuth callback.
 *  - ?action=send-payslip (POST)                — body { idToken, profileId,
 *    periodStart, periodEnd, hoursWorked, overtimeHours, hourlyRate,
 *    grossPay, pdfBase64? } — emails that ONE employee their payslip for
 *    that period, from whichever region's connection matches the
 *    employee's OWN assigned_branch (never a client-supplied region — see
 *    resolveEmployeeRegion below — so a caller can't accidentally send a
 *    PH employee's payslip from the US-connected account or vice versa).
 *    When pdfBase64 is supplied (AccountingDashboard.tsx renders the real
 *    "PAYSLIP" template to a PDF client-side via captureHtmlToPdfBlob,
 *    since PDF rendering needs a real browser DOM this server runtime
 *    doesn't have — see payslipTemplate.ts), it's attached as a real PDF
 *    and the email body is just a short cover note; otherwise falls back
 *    to a plain-text numbers summary.
 */

import { withEmailLog } from "./notificationLogServer";
import { withIncludedRoles } from "../roleLabels";
import { resolveDefaultPassword } from "./defaultPasswordBridge";
import { verifyFirebaseToken } from "./supabaseTokenBridge";
import { peekOAuthState, readOAuthState, signOAuthState } from "./oauthState";
import { CANDIDATE_EMAIL_SENDER_ROLES, DEFAULT_PASSWORD_MARKER, emailBodyHtml, fillDefaultPassword, isValidEmail, parseEmailList, parseSignatureImage } from "../hiringEmails";

export interface EnvBag {
  supabaseUrl: string;
  supabaseServiceKey: string;
  firebaseProjectId: string;
  googleClientId: string;
  googleClientSecret: string;
  /** The app's real public domain — for links sent in emails (e.g. the
   *  hiring credentials email's login link). Optional: falls back to the
   *  production domain below rather than failing every action if unset,
   *  since it's not needed by most of this file's actions. */
  appUrl: string;
}

// Fallback when VITE_APP_URL isn't set in this environment — this app's
// actual production domain, same one src/lib/appUrl.ts's client-side
// getAppUrl() points at via that env var.
const DEFAULT_APP_URL = "https://adminhubsolution.com";

export function readEnv(env?: Record<string, string | undefined>): EnvBag | { error: string } {
  const getEnv = (k: string): string | undefined => env?.[k] ?? (typeof process !== "undefined" ? process.env?.[k] : undefined);
  const g = globalThis as any;
  const supabaseUrl = (g.__SUPABASE_URL__ && g.__SUPABASE_URL__ !== "" ? g.__SUPABASE_URL__ : undefined) ?? getEnv("VITE_SUPABASE_URL");
  const supabaseServiceKey = (g.__SUPABASE_SERVICE_KEY__ && g.__SUPABASE_SERVICE_KEY__ !== "" ? g.__SUPABASE_SERVICE_KEY__ : undefined) ?? getEnv("SUPABASE_SERVICE_KEY");
  const firebaseProjectId = (g.__FIREBASE_PROJECT_ID__ && g.__FIREBASE_PROJECT_ID__ !== "" ? g.__FIREBASE_PROJECT_ID__ : undefined) ?? getEnv("VITE_FIREBASE_PROJECT_ID");
  const googleClientId = getEnv("GOOGLE_DRIVE_CLIENT_ID");
  const googleClientSecret = getEnv("GOOGLE_DRIVE_CLIENT_SECRET");
  const appUrl = (getEnv("VITE_APP_URL") || DEFAULT_APP_URL).replace(/\/+$/, "");

  if (!supabaseUrl) return { error: "Server missing VITE_SUPABASE_URL" };
  if (!supabaseServiceKey) return { error: "Server missing SUPABASE_SERVICE_KEY" };
  if (!firebaseProjectId) return { error: "Server missing VITE_FIREBASE_PROJECT_ID" };
  if (!googleClientId) return { error: "Server missing GOOGLE_DRIVE_CLIENT_ID" };
  if (!googleClientSecret) return { error: "Server missing GOOGLE_DRIVE_CLIENT_SECRET" };
  return { supabaseUrl, supabaseServiceKey, firebaseProjectId, googleClientId, googleClientSecret, appUrl };
}

// "PARTS" isn't a real geographic region — it's the ticket page's Part
// Transaction "Send" (drop-ship request) connection slot, added later
// (migration 0168) so it's independently connectable instead of forced to
// reuse whichever Payroll US/PH mailbox happens to be connected. Same
// table/RPCs/connect-flow, just a third allowed value. "ATTENDANCE"
// (migration 0217) is the grace-period warning emails slot — see
// attendanceAlerts.ts, which sends through it directly (not via an
// action= branch in this file, since that job already runs server-side).
// "HR_HIRING" (migration 0249) was the Hiring panel's single slot; it now only
// decides where the connect round-trip lands. Hiring sends use
// hiring_gmail_accounts instead (migration 0428, resolveHiringSender below),
// since every HR person connects their own.
// "FLASH_TECH" (migration 0267/0268) sends the "trip turned Open" alert — same
// as ATTENDANCE, only ever sent by flashTechOpenAlerts.ts's cron job
// directly, not via an action= branch here.
export type Region = "US" | "PH" | "PARTS" | "IT_1" | "IT_2" | "IT_3" | "ATTENDANCE" | "HR_HIRING" | "FLASH_TECH";
const VALID_REGIONS = new Set<Region>(["US", "PH", "PARTS", "IT_1", "IT_2", "IT_3", "ATTENDANCE", "HR_HIRING", "FLASH_TECH"]);
function parseRegion(value: string | null | undefined): Region | null {
  const upper = String(value ?? "").toUpperCase();
  return VALID_REGIONS.has(upper as Region) ? (upper as Region) : null;
}
/** Same rule as AccountingDashboard.tsx's country derivation — assigned_branch === "Philippines" is the only PH signal. */
function resolveEmployeeRegion(assignedBranch: string | null): Region {
  return assignedBranch === "Philippines" ? "PH" : "US";
}

/** "John Smith" -> "John.Smith" — same convention ReportHRDaily.tsx's own deriveLoginName uses for the Add User deep-link prefill; kept in sync manually since this file can't import a component. */
function deriveLoginName(fullName: string): string {
  const parts = fullName.trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return "";
  if (parts.length === 1) return parts[0];
  return `${parts[0]}.${parts[parts.length - 1]}`;
}

// email+profile (not just gmail.send) so the connect step can look up and
// store both the connected address AND the Google account's own display
// name, for the "Connected as: x" UI — profile is required for the name;
// userinfo.email alone only returns the address.
const GMAIL_SCOPES = "https://www.googleapis.com/auth/gmail.send https://www.googleapis.com/auth/userinfo.email https://www.googleapis.com/auth/userinfo.profile";
const TOKEN_ENDPOINT = "https://oauth2.googleapis.com/token";
const AUTH_ENDPOINT = "https://accounts.google.com/o/oauth2/v2/auth";
const USERINFO_ENDPOINT = "https://www.googleapis.com/oauth2/v2/userinfo";
const GMAIL_SEND_ENDPOINT = "https://gmail.googleapis.com/gmail/v1/users/me/messages/send";

const CONNECT_ROLES = new Set(["ADMIN", "SUPERADMIN"]);
const PAYSLIP_SENDER_ROLES = new Set(["ADMIN", "SUPERADMIN", "FINANCE", "ACCOUNTING_MANAGER"]);
// Same role set ticket.$ticketNo.tsx's own canOrderParts/canEditParts checks
// already gate the Part Transaction table's edit/delete controls with
// (PARTS_ORDER_ONLY_ROLES ∪ PARTS_EDIT_ONLY_ROLES) — sending a drop-ship
// request is no more sensitive than editing that same table, so it reuses
// the identical set rather than the payslip-only Admin/SuperAdmin/Finance
// gate above.
const DROPSHIP_SENDER_ROLES = new Set([
  "PARTS", "PARTS_MANAGER", "PARTS_TEAM_LEADER", "CLAIMS", "CLAIMS_MANAGER",
  "MANAGER", "SENIOR_MANAGER", "BRANCH_MANAGER", "SENIOR_BRANCH_MANAGER",
  "BIZOPS_MANAGER", "BIZOPS_SENIOR_MANAGER", "BIZOPS_TEAM_LEADER", "BIZOPS_ASSOCIATE", "TRIAGE_USER", "TRIAGE_MANAGER",
  "ADMIN", "SUPERADMIN",
]);

// Matches ItTicketsPage.tsx's own IT_ADMIN_ROLES (who can Manage/Send on
// that page) — sending an IT ticket email is no more sensitive than that.
const IT_TICKET_SENDER_ROLES = new Set(["IT", "ADMIN", "SUPERADMIN"]);

// Same audience as the Hiring panel itself (HR_ADMIN_ROLES in ReportHRDaily.tsx) —
// sending a new hire their login credentials is gated no tighter than being
// able to see the Hiring table at all.
function b64urlEncode(input: string): string {
  return btoa(unescape(encodeURIComponent(input))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

// ---- profiles / connections (Supabase REST, service-role key) ----

export async function fetchProfileByFirebaseUid(
  env: EnvBag,
  firebaseUid: string
): Promise<{ id: string; companyId: string; role: string | null; extraRoles: string[]; name: string } | null> {
  const url =
    `${env.supabaseUrl}/rest/v1/profiles?select=id,company_id,role,extra_roles,display_name,username,email` +
    `&firebase_uid=eq.${encodeURIComponent(firebaseUid)}&limit=1`;
  const res = await fetch(url, { headers: { apikey: env.supabaseServiceKey, Authorization: `Bearer ${env.supabaseServiceKey}` } });
  if (!res.ok) throw new Error(`Supabase profile lookup failed (${res.status}): ${await res.text()}`);
  const rows = (await res.json()) as Array<{ id: string; company_id: string; role: string | null; extra_roles: string[] | null; display_name: string | null; username: string | null; email: string }>;
  const r = rows[0];
  if (!r) return null;
  return { id: r.id, companyId: r.company_id, role: r.role, extraRoles: r.extra_roles ?? [], name: r.display_name || r.username || r.email };
}

/**
 * Admin/SuperAdmin can always connect; an Admin can also grant extra roles per
 * slot (gmail_connect_role_gates, migration 0329 — the ticket page gear).
 * Checks the primary role and every extra role. A missing table (migration not
 * run yet) just means no extra grants.
 */
async function canConnectGmailSlot(
  env: EnvBag,
  profile: { companyId: string; role: string | null; extraRoles: string[] },
  region: string
): Promise<boolean> {
  // withIncludedRoles: IT counts as Super Admin (ROLE_INCLUDES), same as everywhere else.
  const roles = withIncludedRoles([profile.role, ...profile.extraRoles]).map((r) => String(r).toUpperCase());
  if (roles.some((r) => CONNECT_ROLES.has(r) || r === "SUPERSUPERADMIN")) return true;
  const url =
    `${env.supabaseUrl}/rest/v1/gmail_connect_role_gates?select=role` +
    `&company_id=eq.${encodeURIComponent(profile.companyId)}&region=eq.${encodeURIComponent(region)}`;
  const res = await fetch(url, { headers: { apikey: env.supabaseServiceKey, Authorization: `Bearer ${env.supabaseServiceKey}` } });
  if (!res.ok) return false;
  const granted = new Set(((await res.json()) as Array<{ role: string }>).map((g) => g.role.toUpperCase()));
  return roles.some((r) => granted.has(r));
}

async function fetchProfileById(
  env: EnvBag,
  profileId: string
): Promise<{ id: string; companyId: string; name: string; email: string; assignedBranch: string | null; username: string | null; technicianId: string | null } | null> {
  const url = `${env.supabaseUrl}/rest/v1/profiles?select=id,company_id,display_name,username,email,assigned_branch,technician_id&id=eq.${encodeURIComponent(profileId)}&limit=1`;
  const res = await fetch(url, { headers: { apikey: env.supabaseServiceKey, Authorization: `Bearer ${env.supabaseServiceKey}` } });
  if (!res.ok) throw new Error(`Supabase profile lookup failed (${res.status}): ${await res.text()}`);
  const rows = (await res.json()) as Array<{ id: string; company_id: string; display_name: string | null; username: string | null; email: string; assigned_branch: string | null; technician_id: string | null }>;
  const r = rows[0];
  if (!r) return null;
  return { id: r.id, companyId: r.company_id, name: r.display_name || r.username || r.email, email: r.email, assignedBranch: r.assigned_branch, username: r.username, technicianId: r.technician_id };
}

export async function fetchGmailConnection(env: EnvBag, companyId: string, region: Region): Promise<{ refreshToken: string; connectedEmail: string | null } | null> {
  const url = `${env.supabaseUrl}/rest/v1/hr_gmail_connections?select=refresh_token,connected_email&company_id=eq.${encodeURIComponent(companyId)}&region=eq.${region}&limit=1`;
  const res = await fetch(url, { headers: { apikey: env.supabaseServiceKey, Authorization: `Bearer ${env.supabaseServiceKey}` } });
  if (!res.ok) throw new Error(`Supabase Gmail connection lookup failed (${res.status}): ${await res.text()}`);
  const rows = (await res.json()) as Array<{ refresh_token: string; connected_email: string | null }>;
  const r = rows[0];
  return r ? { refreshToken: r.refresh_token, connectedEmail: r.connected_email } : null;
}

// ---- Hiring panel Gmail accounts (migration 0428) ----

const holdsCandidateEmailRole = (profile: { role: string | null; extraRoles: string[] }) =>
  [profile.role, ...profile.extraRoles].some((r) => r && CANDIDATE_EMAIL_SENDER_ROLES.has(r.toUpperCase()));

/** What a Gmail connect's signed state says (see oauthState.ts). */
const GMAIL_STATE_PURPOSE = "gmail-connect";
interface GmailConnectClaims {
  companyId: string;
  profileId: string;
  region: string;
  /** A Hiring panel account (hiring_gmail_accounts) rather than a fixed slot. */
  hiringAccount?: boolean;
  /** "email-vault": started from Password and Email Management → Email Connections (Reconnect) — go back there. */
  returnTo?: string;
}

async function upsertHiringGmailAccount(
  env: EnvBag,
  companyId: string,
  connectedBy: { id: string; name: string },
  connectedAccountName: string,
  connectedEmail: string,
  refreshToken: string
): Promise<void> {
  // "shared" is left out, so reconnecting an account keeps its setting.
  const res = await fetch(`${env.supabaseUrl}/rest/v1/hiring_gmail_accounts?on_conflict=company_id,connected_email`, {
    method: "POST",
    headers: {
      apikey: env.supabaseServiceKey,
      Authorization: `Bearer ${env.supabaseServiceKey}`,
      "Content-Type": "application/json",
      Prefer: "resolution=merge-duplicates,return=minimal",
    },
    body: JSON.stringify({
      company_id: companyId,
      connected_by: connectedBy.id,
      connected_by_name: connectedBy.name,
      connected_account_name: connectedAccountName,
      connected_email: connectedEmail.toLowerCase(),
      refresh_token: refreshToken,
    }),
  });
  if (!res.ok) throw new Error(`Supabase Hiring Gmail upsert failed (${res.status}): ${await res.text()}`);
}

/**
 * The account a Hiring email goes out from. It must be in the sender's company
 * and be their own or shared with HR. An Admin gets no exception here: they can
 * disconnect anyone's account, but not send as them.
 */
async function resolveHiringSender(
  env: EnvBag,
  caller: { id: string; companyId: string },
  accountId: string
): Promise<{ ok: true; accessToken: string; fromEmail: string } | { ok: false; status: number; body: Record<string, unknown> }> {
  if (!/^[0-9a-f-]{36}$/i.test(accountId)) return { ok: false, status: 400, body: { error: "Pick which Gmail to send from." } };
  const res = await fetch(
    `${env.supabaseUrl}/rest/v1/hiring_gmail_accounts?select=company_id,connected_by,connected_email,refresh_token,shared&id=eq.${encodeURIComponent(accountId)}&limit=1`,
    { headers: { apikey: env.supabaseServiceKey, Authorization: `Bearer ${env.supabaseServiceKey}` } }
  );
  if (!res.ok) throw new Error(`Supabase Hiring Gmail lookup failed (${res.status}): ${await res.text()}`);
  const [account] = (await res.json()) as Array<{ company_id: string; connected_by: string | null; connected_email: string; refresh_token: string; shared: boolean }>;
  if (!account || account.company_id !== caller.companyId) {
    return { ok: false, status: 404, body: { error: "That Gmail account isn't connected anymore. Pick another one." } };
  }
  if (account.connected_by !== caller.id && !account.shared) {
    return { ok: false, status: 403, body: { error: "You can only send from your own Gmail or one shared with HR." } };
  }
  try {
    return { ok: true, accessToken: await refreshAccessToken(env, account.refresh_token), fromEmail: account.connected_email };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    if (msg.includes("invalid_grant")) {
      return {
        ok: false,
        status: 409,
        body: { error: `The Gmail connection for ${account.connected_email} has expired or was revoked. Click "Connect my Gmail" on the Hiring panel to reconnect it, then try again.`, reauthRequired: true },
      };
    }
    throw err;
  }
}

/**
 * A signature the sender may use: their own or one shared with HR, in their
 * company. Admins get no exception, so nobody can sign an email as a coworker.
 * Always read here, never taken from the request.
 */
async function resolveHiringSignature(
  env: EnvBag,
  caller: { id: string; companyId: string },
  signatureId: string
): Promise<{ ok: true; image: { mimeType: string; base64: string } } | { ok: false; status: number; error: string }> {
  const gone = { ok: false as const, status: 404, error: "That signature isn't available anymore. Pick another one." };
  if (!/^[0-9a-f-]{36}$/i.test(signatureId)) return gone;
  const res = await fetch(`${env.supabaseUrl}/rest/v1/hiring_email_signatures?select=company_id,created_by,shared,image&id=eq.${encodeURIComponent(signatureId)}&limit=1`, {
    headers: { apikey: env.supabaseServiceKey, Authorization: `Bearer ${env.supabaseServiceKey}` },
  });
  if (!res.ok) throw new Error(`Supabase signature lookup failed (${res.status}): ${await res.text()}`);
  const [row] = (await res.json()) as Array<{ company_id: string; created_by: string | null; shared: boolean; image: string }>;
  if (!row || row.company_id !== caller.companyId) return gone;
  if (row.created_by !== caller.id && !row.shared) {
    return { ok: false, status: 403, error: "You can only use your own signature or one shared with HR." };
  }
  const image = parseSignatureImage(row.image);
  if (!image) return { ok: false, status: 409, error: "That signature's photo couldn't be used. Upload it again, or pick None to send without one." };
  return { ok: true, image };
}

async function upsertGmailConnection(
  env: EnvBag,
  companyId: string,
  region: Region,
  connectedByProfileId: string,
  connectedByName: string,
  connectedAccountName: string,
  connectedEmail: string,
  refreshToken: string
): Promise<void> {
  const url = `${env.supabaseUrl}/rest/v1/hr_gmail_connections?on_conflict=company_id,region`;
  const res = await fetch(url, {
    method: "POST",
    headers: {
      apikey: env.supabaseServiceKey,
      Authorization: `Bearer ${env.supabaseServiceKey}`,
      "Content-Type": "application/json",
      Prefer: "resolution=merge-duplicates,return=minimal",
    },
    body: JSON.stringify({
      company_id: companyId,
      region,
      connected_by: connectedByProfileId,
      connected_by_name: connectedByName,
      connected_account_name: connectedAccountName,
      connected_email: connectedEmail,
      refresh_token: refreshToken,
    }),
  });
  if (!res.ok) throw new Error(`Supabase Gmail connection upsert failed (${res.status}): ${await res.text()}`);
}

// ---- Google OAuth token exchange ----

async function exchangeCodeForTokens(env: EnvBag, code: string, redirectUri: string): Promise<{ refreshToken: string }> {
  const res = await fetch(TOKEN_ENDPOINT, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ client_id: env.googleClientId, client_secret: env.googleClientSecret, code, redirect_uri: redirectUri, grant_type: "authorization_code" }),
  });
  if (!res.ok) throw new Error(`Google token exchange failed (${res.status}): ${await res.text()}`);
  const data = (await res.json()) as { refresh_token?: string; access_token?: string };
  if (!data.refresh_token) throw new Error("Google did not return a refresh token — try connecting again");
  return { refreshToken: data.refresh_token };
}

export async function refreshAccessToken(env: EnvBag, refreshToken: string): Promise<string> {
  const res = await fetch(TOKEN_ENDPOINT, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ client_id: env.googleClientId, client_secret: env.googleClientSecret, refresh_token: refreshToken, grant_type: "refresh_token" }),
  });
  if (!res.ok) throw new Error(`Google access token refresh failed (${res.status}): ${await res.text()}`);
  const data = (await res.json()) as { access_token: string };
  return data.access_token;
}

async function fetchConnectedProfile(accessToken: string): Promise<{ email: string; name: string }> {
  const res = await fetch(USERINFO_ENDPOINT, { headers: { Authorization: `Bearer ${accessToken}` } });
  if (!res.ok) throw new Error(`Google userinfo lookup failed (${res.status}): ${await res.text()}`);
  const data = (await res.json()) as { email?: string; name?: string };
  if (!data.email) throw new Error("Google did not return an email address for this account");
  // Falls back to the email itself if Google has no display name set (rare, but the field is optional).
  return { email: data.email, name: data.name || data.email };
}

// ---- Gmail API (v1) ----

function fmtMoney(n: number): string {
  return `$${n.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

/** RFC 2045 recommends wrapping base64 body content at 76 chars — Gmail's API is lenient about this, but staying compliant costs nothing. */
function wrapBase64(b64: string): string {
  return b64.replace(/(.{76})/g, "$1\r\n");
}

/**
 * RFC 2047 "encoded word" for a non-ASCII header value (e.g. an em dash in
 * a Subject line). Header fields are US-ASCII per RFC 2822/5322 unless
 * wrapped this way — dropping raw UTF-8 bytes straight into `Subject:`
 * (this file used to) isn't valid, and mail clients that tolerate it
 * anyway don't agree on which charset to assume the bytes are in, which is
 * exactly how "—" turned into "Â¢Â€Â"" garbage in a sent subject line.
 * ASCII-only values pass through unchanged — nothing to fix there, and it
 * stays more readable in transit/logs.
 */
function encodeHeaderValue(value: string): string {
  // eslint-disable-next-line no-control-regex
  if (/^[\x00-\x7F]*$/.test(value)) return value;
  return `=?UTF-8?B?${btoa(unescape(encodeURIComponent(value)))}?=`;
}

export async function sendGmailMessage(accessToken: string, fromEmail: string, toEmail: string, subject: string, body: string, ccEmail?: string): Promise<void> {
  const message = [
    `From: ${fromEmail}`,
    `To: ${toEmail}`,
    ...(ccEmail ? [`Cc: ${ccEmail}`] : []),
    `Subject: ${encodeHeaderValue(subject)}`,
    "Content-Type: text/plain; charset=UTF-8",
    "",
    body,
  ].join("\r\n");
  const res = await fetch(GMAIL_SEND_ENDPOINT, {
    method: "POST",
    headers: { Authorization: `Bearer ${accessToken}`, "Content-Type": "application/json" },
    body: JSON.stringify({ raw: b64urlEncode(message) }),
  });
  if (!res.ok) throw new Error(`Gmail send failed (${res.status}): ${await res.text()}`);
}

/**
 * Same as sendGmailMessage but with one PDF attached — b64urlEncode can't
 * be reused for the message envelope here since the attachment's base64
 * bytes must stay standard base64 (+/ and = padding) verbatim; only the
 * OUTER envelope (the whole raw MIME message handed to Gmail's API) is
 * base64url-encoded, per the Gmail API's own requirement.
 */
async function sendGmailMessageWithAttachment(
  accessToken: string,
  fromEmail: string,
  toEmail: string,
  subject: string,
  body: string,
  attachment: { filename: string; mimeType: string; base64Data: string }
): Promise<void> {
  const boundary = `boundary_${crypto.randomUUID()}`;
  const message = [
    `From: ${fromEmail}`,
    `To: ${toEmail}`,
    `Subject: ${encodeHeaderValue(subject)}`,
    "MIME-Version: 1.0",
    `Content-Type: multipart/mixed; boundary="${boundary}"`,
    "",
    `--${boundary}`,
    "Content-Type: text/plain; charset=UTF-8",
    "",
    body,
    "",
    `--${boundary}`,
    `Content-Type: ${attachment.mimeType}; name="${attachment.filename}"`,
    `Content-Disposition: attachment; filename="${attachment.filename}"`,
    "Content-Transfer-Encoding: base64",
    "",
    wrapBase64(attachment.base64Data),
    "",
    `--${boundary}--`,
  ].join("\r\n");
  const res = await fetch(GMAIL_SEND_ENDPOINT, {
    method: "POST",
    headers: { Authorization: `Bearer ${accessToken}`, "Content-Type": "application/json" },
    body: JSON.stringify({ raw: b64urlEncode(message) }),
  });
  if (!res.ok) throw new Error(`Gmail send failed (${res.status}): ${await res.text()}`);
}

/**
 * sendGmailMessage plus a signature photo after the last line. The photo is
 * embedded in the email (cid:) rather than linked, so email apps show it
 * without a "load images" step. The plain-text part is there for apps that
 * only read text.
 */
async function sendGmailMessageWithSignature(
  accessToken: string,
  fromEmail: string,
  toEmail: string,
  subject: string,
  body: string,
  ccEmail: string | undefined,
  image: { mimeType: string; base64: string }
): Promise<void> {
  const related = `related_${crypto.randomUUID()}`;
  const alternative = `alternative_${crypto.randomUUID()}`;
  const cid = `signature.${crypto.randomUUID()}@usihs`;
  const filename = `signature.${image.mimeType.split("/")[1]}`;
  const utf8Base64 = (text: string) => wrapBase64(btoa(unescape(encodeURIComponent(text))));
  const message = [
    `From: ${fromEmail}`,
    `To: ${toEmail}`,
    ...(ccEmail ? [`Cc: ${ccEmail}`] : []),
    `Subject: ${encodeHeaderValue(subject)}`,
    "MIME-Version: 1.0",
    `Content-Type: multipart/related; boundary="${related}"`,
    "",
    `--${related}`,
    `Content-Type: multipart/alternative; boundary="${alternative}"`,
    "",
    `--${alternative}`,
    "Content-Type: text/plain; charset=UTF-8",
    "Content-Transfer-Encoding: base64",
    "",
    utf8Base64(body),
    "",
    `--${alternative}`,
    "Content-Type: text/html; charset=UTF-8",
    "Content-Transfer-Encoding: base64",
    "",
    utf8Base64(emailBodyHtml(body, cid)),
    "",
    `--${alternative}--`,
    "",
    `--${related}`,
    `Content-Type: ${image.mimeType}; name="${filename}"`,
    "Content-Transfer-Encoding: base64",
    `Content-ID: <${cid}>`,
    `Content-Disposition: inline; filename="${filename}"`,
    "",
    wrapBase64(image.base64),
    "",
    `--${related}--`,
  ].join("\r\n");
  const res = await fetch(GMAIL_SEND_ENDPOINT, {
    method: "POST",
    headers: { Authorization: `Bearer ${accessToken}`, "Content-Type": "application/json" },
    body: JSON.stringify({ raw: b64urlEncode(message) }),
  });
  if (!res.ok) throw new Error(`Gmail send failed (${res.status}): ${await res.text()}`);
}

export async function handleGmailRequest(request: Request, env?: Record<string, string | undefined>): Promise<Response> {
  const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

  const url = new URL(request.url);
  const envResult = readEnv(env);
  if ("error" in envResult) return json(envResult, 500);
  const envBag = envResult;

  // Google's own redirect back to us — registered as this OAuth client's
  // (additional) redirect_uri.
  // Every region's connect button lives on Accounting Dashboard except
  // ATTENDANCE (Attendance Monitoring's Settings tab), HR_HIRING (the
  // Hiring tab on hr-dashboard), and FLASH_TECH (the Flash Tech page) —
  // this is the only thing that decides where the OAuth round-trip lands
  // the user back.
  // Builds the redirect via URL/URLSearchParams (not string concatenation)
  // since ATTENDANCE/HR_HIRING's return pages already carry their own
  // ?tab=... query string — naively appending "?gmailConnected=..." after
  // it would produce an invalid double-"?" URL.
  const returnUrlFor = (origin: string, region: Region, extraParams: Record<string, string>, returnTo?: string) => {
    if (returnTo === "email-vault") {
      const v = new URL("/m/admin/email-vault", origin);
      v.searchParams.set("view", "connections");
      for (const [k, val] of Object.entries(extraParams)) v.searchParams.set(k, val);
      return v.toString();
    }
    const path =
      region === "ATTENDANCE" ? "/m/dashboard/attendance-monitoring"
      : region === "HR_HIRING" ? "/m/hr/hr-dashboard"
      : region === "FLASH_TECH" ? "/m/hr/flash-tech"
      : "/m/accounting/accounting-dashboard";
    const u = new URL(path, origin);
    if (region === "ATTENDANCE") u.searchParams.set("tab", "settings");
    if (region === "HR_HIRING") u.searchParams.set("tab", "hiring");
    for (const [k, v] of Object.entries(extraParams)) u.searchParams.set(k, v);
    return u.toString();
  };

  const code = url.searchParams.get("code");
  const state = url.searchParams.get("state");
  if (code && state) {
    const appOrigin = url.origin;
    let region: Region = "US";
    let returnTo: string | undefined;
    try {
      // Only for choosing which of our pages to go back to if this fails.
      region = parseRegion(peekOAuthState(state)?.region as string) ?? "US";
      returnTo = (peekOAuthState(state) as { returnTo?: string } | null)?.returnTo;
      const claims = await readOAuthState<GmailConnectClaims>(envBag.supabaseServiceKey, GMAIL_STATE_PURPOSE, state);
      if (!claims) throw new Error("Invalid or expired Gmail connect state");
      const claimedRegion = parseRegion(claims.region);
      if (!claimedRegion) throw new Error("Gmail connect: invalid slot");
      region = claimedRegion;
      const person = await fetchProfileById(envBag, claims.profileId);
      if (!person || person.companyId !== claims.companyId) throw new Error("Gmail connect: profile not found");
      const redirectUri = `${url.origin}${url.pathname}`;
      const { refreshToken } = await exchangeCodeForTokens(envBag, code, redirectUri);
      const accessToken = await refreshAccessToken(envBag, refreshToken);
      const { email: connectedEmail, name: connectedAccountName } = await fetchConnectedProfile(accessToken);
      if (claims.hiringAccount) {
        await upsertHiringGmailAccount(envBag, claims.companyId, person, connectedAccountName, connectedEmail, refreshToken);
      } else {
        await upsertGmailConnection(envBag, claims.companyId, region, person.id, person.name, connectedAccountName, connectedEmail, refreshToken);
      }
      return Response.redirect(returnUrlFor(appOrigin, region, { gmailConnected: "1", gmailRegion: region }, claims.returnTo), 302);
    } catch (err) {
      console.error("[gmail] callback error:", err);
      return Response.redirect(returnUrlFor(appOrigin, region, { gmailConnected: "0", gmailRegion: region }, returnTo), 302);
    }
  }
  if (url.searchParams.get("error")) {
    // The user hit "Cancel" on Google's consent screen. state is still
    // echoed back by Google even on a denied/cancelled consent, so this
    // can still route back to the right page instead of always assuming
    // Accounting Dashboard.
    const peeked = peekOAuthState(state) as { region?: string; returnTo?: string } | null;
    const region = parseRegion(peeked?.region as string) ?? "US";
    return Response.redirect(returnUrlFor(url.origin, region, { gmailConnected: "0" }, peeked?.returnTo), 302);
  }

  if (url.searchParams.get("action") === "connect") {
    const idToken = url.searchParams.get("idToken");
    const region = parseRegion(url.searchParams.get("region"));
    if (!idToken) return json({ error: "Missing idToken" }, 400);
    if (!region) return json({ error: "Missing or invalid Gmail connection slot" }, 400);
    try {
      const claims = await verifyFirebaseToken(idToken, envBag.firebaseProjectId);
      const profile = await fetchProfileByFirebaseUid(envBag, claims.sub);
      if (!profile) return json({ error: "Profile not found" }, 404);
      if (!(await canConnectGmailSlot(envBag, profile, region))) {
        return json({ error: "You do not have permission to connect this Gmail. Ask an Admin to grant your role access." }, 403);
      }
      const returnTo = url.searchParams.get("returnTo") === "email-vault" ? "email-vault" : undefined;
      const state = await signOAuthState(envBag.supabaseServiceKey, GMAIL_STATE_PURPOSE, { companyId: profile.companyId, profileId: profile.id, region, ...(returnTo ? { returnTo } : {}) });
      const redirectUri = `${url.origin}${url.pathname}`;
      const authUrl = new URL(AUTH_ENDPOINT);
      // Reconnect: Google pre-picks the account that was connected, so the slot doesn't switch to another one by mistake.
      const loginHint = url.searchParams.get("loginHint");
      if (loginHint && /^[^\s@]+@[^\s@]+$/.test(loginHint)) authUrl.searchParams.set("login_hint", loginHint);
      authUrl.searchParams.set("client_id", envBag.googleClientId);
      authUrl.searchParams.set("redirect_uri", redirectUri);
      authUrl.searchParams.set("response_type", "code");
      authUrl.searchParams.set("scope", GMAIL_SCOPES);
      authUrl.searchParams.set("access_type", "offline");
      authUrl.searchParams.set("prompt", "consent");
      authUrl.searchParams.set("state", state);
      return Response.redirect(authUrl.toString(), 302);
    } catch (err) {
      console.error("[gmail] connect error:", err);
      return json({ error: err instanceof Error ? err.message : "Connect failed" }, 500);
    }
  }

  // Hiring panel → "Connect my Gmail". HR, Admin or Super Admin; the account is
  // saved under whoever started this, and starts out theirs alone. Google's
  // account chooser is forced so someone signed into several picks the right one.
  if (url.searchParams.get("action") === "connect-hiring-account") {
    const idToken = url.searchParams.get("idToken");
    if (!idToken) return json({ error: "Missing idToken" }, 400);
    try {
      const claims = await verifyFirebaseToken(idToken, envBag.firebaseProjectId);
      const profile = await fetchProfileByFirebaseUid(envBag, claims.sub);
      if (!profile) return json({ error: "Profile not found" }, 404);
      if (!holdsCandidateEmailRole(profile)) return json({ error: "Only HR, Admin and Super Admin can connect a Hiring Gmail." }, 403);
      const state = await signOAuthState(envBag.supabaseServiceKey, GMAIL_STATE_PURPOSE, { companyId: profile.companyId, profileId: profile.id, region: "HR_HIRING", hiringAccount: true });
      const authUrl = new URL(AUTH_ENDPOINT);
      authUrl.searchParams.set("client_id", envBag.googleClientId);
      authUrl.searchParams.set("redirect_uri", `${url.origin}${url.pathname}`);
      authUrl.searchParams.set("response_type", "code");
      authUrl.searchParams.set("scope", GMAIL_SCOPES);
      authUrl.searchParams.set("access_type", "offline");
      authUrl.searchParams.set("prompt", "select_account consent");
      authUrl.searchParams.set("state", state);
      return Response.redirect(authUrl.toString(), 302);
    } catch (err) {
      console.error("[gmail] connect-hiring-account error:", err);
      return json({ error: err instanceof Error ? err.message : "Connect failed" }, 500);
    }
  }

  if (url.searchParams.get("action") === "send-payslip") {
    if (request.method !== "POST") return json({ error: "Method not allowed" }, 405);
    try {
      const payload = (await request.json().catch(() => ({}))) as Record<string, unknown>;
      const idToken = typeof payload.idToken === "string" ? payload.idToken : "";
      const profileId = typeof payload.profileId === "string" ? payload.profileId : "";
      if (!idToken) return json({ error: "Missing idToken" }, 400);
      if (!profileId) return json({ error: "Missing profileId" }, 400);

      const claims = await verifyFirebaseToken(idToken, envBag.firebaseProjectId);
      const caller = await fetchProfileByFirebaseUid(envBag, claims.sub);
      if (!caller) return json({ error: "Profile not found" }, 403);
      if (!caller.role || !PAYSLIP_SENDER_ROLES.has(caller.role.toUpperCase())) {
        return json({ error: "Only Admin or Finance can send payslip emails" }, 403);
      }

      const target = await fetchProfileById(envBag, profileId);
      if (!target || target.companyId !== caller.companyId) return json({ error: "Employee not found" }, 404);
      if (!target.email) return json({ error: `${target.name} has no email on file` }, 400);

      // Derived from the EMPLOYEE's own record, never trusted from the
      // client — a caller can't accidentally (or deliberately) send a PH
      // employee's payslip from the US-connected account or vice versa.
      const region = resolveEmployeeRegion(target.assignedBranch);
      const connection = await fetchGmailConnection(envBag, caller.companyId, region);
      if (!connection) return json({ error: `Gmail is not connected for ${region} payroll yet. Connect it above first.` }, 409);

      const periodStart = String(payload.periodStart ?? "");
      const periodEnd = String(payload.periodEnd ?? "");
      const hoursWorked = Number(payload.hoursWorked ?? 0);
      const overtimeHours = Number(payload.overtimeHours ?? 0);
      const hourlyRate = Number(payload.hourlyRate ?? 0);
      const grossPay = Number(payload.grossPay ?? 0);
      // Rendered client-side (captureHtmlToPdfBlob needs a real browser DOM,
      // which this server runtime doesn't have — see AccountingDashboard.tsx's
      // handleSendPayslip) and handed over as base64 to attach as-is.
      const pdfBase64 = typeof payload.pdfBase64 === "string" ? payload.pdfBase64 : "";

      let accessToken: string;
      try {
        accessToken = await refreshAccessToken(envBag, connection.refreshToken);
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        // Google rejects a dead/revoked refresh token this way — no amount
        // of retrying or re-refreshing fixes it (there's nothing left to
        // refresh from); the only fix is redoing the OAuth consent flow to
        // mint a new one. Most common cause for an internal tool: the
        // Google Cloud OAuth consent screen is still in "Testing"
        // publishing status, where refresh tokens hard-expire 7 days after
        // being issued regardless of activity — publish it to Production
        // to stop this recurring every week.
        if (msg.includes("invalid_grant")) {
          return json({
            error: `Your ${region} Gmail connection has expired or was revoked. Click "Connect Gmail" for ${region} Payroll above to reconnect, then try again.`,
            reauthRequired: true,
            region,
          }, 409);
        }
        throw err;
      }
      const fromEmail = connection.connectedEmail || "me";
      const subject = `Your Payslip: ${periodStart} to ${periodEnd}`;

      if (pdfBase64) {
        const body = [
          `Hi ${target.name},`,
          "",
          `Please find attached your payslip for the period ${periodStart} to ${periodEnd}.`,
          "",
          "If you have any questions about your payslip, please contact HR or Finance.",
        ].join("\n");
        const filename = `Payslip-${periodStart}-to-${periodEnd}.pdf`;
        await withEmailLog({ supabaseUrl: envBag.supabaseUrl, serviceKey: envBag.supabaseServiceKey, companyId: caller.companyId, eventKey: "email.payslip", to: target.email, subject, recipientId: target.id }, () => sendGmailMessageWithAttachment(accessToken, fromEmail, target.email, subject, body, {
          filename,
          mimeType: "application/pdf",
          base64Data: pdfBase64,
        }));
      } else {
        // Fallback: no PDF supplied, send the same plain-text summary as before.
        const body = [
          `Hi ${target.name},`,
          "",
          `Here is your payslip for the period ${periodStart} to ${periodEnd}:`,
          "",
          `Regular Hours: ${hoursWorked.toFixed(1)}`,
          `Overtime Hours: ${overtimeHours.toFixed(1)}`,
          `Hourly Rate: ${fmtMoney(hourlyRate)}`,
          `Gross Pay: ${fmtMoney(grossPay)}`,
          "",
          "If you have any questions about your payslip, please contact HR or Finance.",
        ].join("\n");
        await withEmailLog({ supabaseUrl: envBag.supabaseUrl, serviceKey: envBag.supabaseServiceKey, companyId: caller.companyId, eventKey: "email.payslip", to: target.email, subject, recipientId: target.id }, () => sendGmailMessage(accessToken, fromEmail, target.email, subject, body));
      }

      return json({ ok: true, sentTo: target.email, region });
    } catch (err) {
      console.error("[gmail] send-payslip error:", err);
      return json({ error: err instanceof Error ? err.message : "Send failed" }, 500);
    }
  }

  // Per-part-row "Send" action on a ticket's Part Transaction table (see
  // ticket.$ticketNo.tsx) — a free-text drop-ship request the caller
  // composes and edits themselves in a preview before sending, unlike
  // send-payslip's fixed template. Subject/body/recipient/cc are all
  // caller-supplied; only the FROM account (which connected Gmail mailbox
  // to send through) is server-resolved, same trust boundary as payslips.
  if (url.searchParams.get("action") === "send-dropship-request") {
    if (request.method !== "POST") return json({ error: "Method not allowed" }, 405);
    try {
      const payload = (await request.json().catch(() => ({}))) as Record<string, unknown>;
      const idToken = typeof payload.idToken === "string" ? payload.idToken : "";
      // Its own independent connection slot (see migration 0168) — not
      // resolved from the ticket's US/PH branch like Payroll is, so this
      // never actually varies per-request, but stays parseRegion-checked
      // for consistency with the other actions in this file.
      const region = parseRegion(typeof payload.region === "string" ? payload.region : "") ?? "PARTS";
      const to = typeof payload.to === "string" ? payload.to.trim() : "";
      const cc = typeof payload.cc === "string" ? payload.cc.trim() : "";
      const subject = typeof payload.subject === "string" ? payload.subject.trim() : "";
      const body = typeof payload.body === "string" ? payload.body : "";
      const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
      if (!idToken) return json({ error: "Missing idToken" }, 400);
      if (!to) return json({ error: "Recipient email is required" }, 400);
      if (!EMAIL_RE.test(to)) return json({ error: "Invalid recipient email address" }, 400);
      // CC supports multiple addresses — comma/semicolon-separated (the
      // usual convention), but also tolerate plain whitespace since browser
      // autofill often drops addresses in without a comma between them.
      const ccList = cc
        .split(/[,;\s]+/)
        .map((addr) => addr.trim())
        .filter((addr) => addr.length > 0);
      if (ccList.some((addr) => !EMAIL_RE.test(addr))) {
        return json({ error: "Invalid CC email address" }, 400);
      }
      const ccHeader = ccList.join(", ");
      if (!subject.trim()) return json({ error: "Subject is required" }, 400);
      if (!body.trim()) return json({ error: "Message body is required" }, 400);

      const claims = await verifyFirebaseToken(idToken, envBag.firebaseProjectId);
      const caller = await fetchProfileByFirebaseUid(envBag, claims.sub);
      if (!caller) return json({ error: "Profile not found" }, 403);
      if (!caller.role || !DROPSHIP_SENDER_ROLES.has(caller.role.toUpperCase())) {
        return json({ error: "Not authorized to send drop-ship requests" }, 403);
      }

      const connection = await fetchGmailConnection(envBag, caller.companyId, region);
      if (!connection) return json({ error: `Gmail is not connected for ${region} yet. An Admin can connect it from the Accounting Dashboard.` }, 409);

      let accessToken: string;
      try {
        accessToken = await refreshAccessToken(envBag, connection.refreshToken);
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        if (msg.includes("invalid_grant")) {
          return json({
            error: `The ${region} Gmail connection has expired or was revoked. An Admin needs to reconnect it from the Accounting Dashboard, then try again.`,
            reauthRequired: true,
            region,
          }, 409);
        }
        throw err;
      }
      const fromEmail = connection.connectedEmail || "me";
      await withEmailLog({ supabaseUrl: envBag.supabaseUrl, serviceKey: envBag.supabaseServiceKey, companyId: caller.companyId, eventKey: "email.dropship_request", to: to, subject }, () => sendGmailMessage(accessToken, fromEmail, to, subject, body, ccHeader || undefined));

      return json({ ok: true, sentTo: to });
    } catch (err) {
      console.error("[gmail] send-dropship-request error:", err);
      return json({ error: err instanceof Error ? err.message : "Send failed" }, 500);
    }
  }

  // Password and Email Management → Email Connections: every Google
  // connection of the caller's company and whether it still works
  // (emailConnectionHealth.ts). Sends nothing. IT / Admin / Super Admin.
  if (url.searchParams.get("action") === "check-all-connections") {
    if (request.method !== "POST") return json({ error: "Method not allowed" }, 405);
    try {
      const payload = (await request.json().catch(() => ({}))) as Record<string, unknown>;
      const idToken = typeof payload.idToken === "string" ? payload.idToken : "";
      if (!idToken) return json({ error: "Missing idToken" }, 400);
      const claims = await verifyFirebaseToken(idToken, envBag.firebaseProjectId);
      const caller = await fetchProfileByFirebaseUid(envBag, claims.sub);
      if (!caller) return json({ error: "Profile not found" }, 403);
      const held = withIncludedRoles([caller.role, ...caller.extraRoles]);
      if (!held.some((r) => r === "IT" || r === "ADMIN" || r === "SUPERADMIN")) return json({ error: "Only IT, Admin or Super Admin can check email connections." }, 403);
      const { checkCompanyConnections } = await import("./emailConnectionHealth");
      return json({ ok: true, rows: await checkCompanyConnections(envBag, caller.companyId), checkedAt: new Date().toISOString() });
    } catch (err) {
      console.error("[gmail] check-all-connections error:", err);
      return json({ error: err instanceof Error ? err.message : "Check failed" }, 500);
    }
  }

  // IT Tickets' connection check — does this IT slot's Google sign-in still
  // work? Asks Google for a fresh access token with the saved refresh token
  // (the same first step every send does). Sends no email, changes nothing.
  // "expired" = Google refused it (invalid_grant): the account must be reconnected.
  if (url.searchParams.get("action") === "check-it-connection") {
    if (request.method !== "POST") return json({ error: "Method not allowed" }, 405);
    try {
      const payload = (await request.json().catch(() => ({}))) as Record<string, unknown>;
      const idToken = typeof payload.idToken === "string" ? payload.idToken : "";
      const region = parseRegion(typeof payload.region === "string" ? payload.region : "");
      if (!idToken) return json({ error: "Missing idToken" }, 400);
      if (!region || !region.startsWith("IT_")) return json({ error: "Missing or invalid slot" }, 400);
      const claims = await verifyFirebaseToken(idToken, envBag.firebaseProjectId);
      const caller = await fetchProfileByFirebaseUid(envBag, claims.sub);
      if (!caller) return json({ error: "Profile not found" }, 403);
      // IT is Super Admin / Admin with an IT label — primary or extra role (withIncludedRoles).
      if (!withIncludedRoles([caller.role, ...caller.extraRoles]).some((r) => IT_TICKET_SENDER_ROLES.has(r))) {
        return json({ error: "Not authorized" }, 403);
      }
      const connection = await fetchGmailConnection(envBag, caller.companyId, region);
      if (!connection) return json({ status: "not_connected" });
      try {
        await refreshAccessToken(envBag, connection.refreshToken);
        return json({ status: "ok" });
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        if (msg.includes("invalid_grant")) return json({ status: "expired", message: "Google says this sign-in has expired or was revoked — reconnect it." });
        return json({ status: "error", message: msg.slice(0, 300) });
      }
    } catch (err) {
      console.error("[gmail] check-it-connection error:", err);
      return json({ error: err instanceof Error ? err.message : "Check failed" }, 500);
    }
  }

  // IT Tickets' "Send" — unlike every other send action, the FROM account
  // is caller-SELECTED (one of up to 3 connected IT_1/IT_2/IT_3 slots),
  // not server-resolved to one fixed slot, so region has no fallback
  // default here: a missing/invalid one is a real error, not "pick PARTS".
  if (url.searchParams.get("action") === "send-it-ticket-email") {
    if (request.method !== "POST") return json({ error: "Method not allowed" }, 405);
    try {
      const payload = (await request.json().catch(() => ({}))) as Record<string, unknown>;
      const idToken = typeof payload.idToken === "string" ? payload.idToken : "";
      const region = parseRegion(typeof payload.region === "string" ? payload.region : "");
      const to = typeof payload.to === "string" ? payload.to.trim() : "";
      const cc = typeof payload.cc === "string" ? payload.cc.trim() : "";
      const subject = typeof payload.subject === "string" ? payload.subject.trim() : "";
      const body = typeof payload.body === "string" ? payload.body : "";
      const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
      if (!idToken) return json({ error: "Missing idToken" }, 400);
      if (!region || !region.startsWith("IT_")) return json({ error: "Missing or invalid sender — pick a connected Gmail account" }, 400);
      if (!to) return json({ error: "Recipient email is required" }, 400);
      if (!EMAIL_RE.test(to)) return json({ error: "Invalid recipient email address" }, 400);
      const ccList = cc
        .split(/[,;\s]+/)
        .map((addr) => addr.trim())
        .filter((addr) => addr.length > 0);
      if (ccList.some((addr) => !EMAIL_RE.test(addr))) {
        return json({ error: "Invalid CC email address" }, 400);
      }
      const ccHeader = ccList.join(", ");
      if (!subject.trim()) return json({ error: "Subject is required" }, 400);
      if (!body.trim()) return json({ error: "Message body is required" }, 400);

      const claims = await verifyFirebaseToken(idToken, envBag.firebaseProjectId);
      const caller = await fetchProfileByFirebaseUid(envBag, claims.sub);
      if (!caller) return json({ error: "Profile not found" }, 403);
      // IT is Super Admin / Admin with an IT label — primary or extra role (withIncludedRoles).
      if (!withIncludedRoles([caller.role, ...caller.extraRoles]).some((r) => IT_TICKET_SENDER_ROLES.has(r))) {
        return json({ error: "Not authorized to send IT ticket emails" }, 403);
      }

      const connection = await fetchGmailConnection(envBag, caller.companyId, region);
      if (!connection) return json({ error: `That Gmail account isn't connected yet — connect it first.` }, 409);

      let accessToken: string;
      try {
        accessToken = await refreshAccessToken(envBag, connection.refreshToken);
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        if (msg.includes("invalid_grant")) {
          return json({
            error: `That Gmail connection has expired or was revoked — reconnect it, then try again.`,
            reauthRequired: true,
            region,
          }, 409);
        }
        throw err;
      }
      const fromEmail = connection.connectedEmail || "me";
      await withEmailLog({ supabaseUrl: envBag.supabaseUrl, serviceKey: envBag.supabaseServiceKey, companyId: caller.companyId, eventKey: "email.it_ticket", to: to, subject }, () => sendGmailMessage(accessToken, fromEmail, to, subject, body, ccHeader || undefined));

      return json({ ok: true, sentTo: to, sentFrom: fromEmail });
    } catch (err) {
      console.error("[gmail] send-it-ticket-email error:", err);
      return json({ error: err instanceof Error ? err.message : "Send failed" }, 500);
    }
  }

  // Hiring panel's "Send Credentials" — emails a just-created employee
  // their derived login username, the company's default password
  // (Login Security → Default Password — defaultPasswordBridge.ts; they must
  // change it on first login), and the fixed
  // company Unique ID ("USIHS") — all 3 are fixed/derived, not read from
  // the profile's own stored fields (a saved username can be inconsistent
  // with the Firstname.Lastname login convention; Unique ID is a constant
  // for every employee, not a per-person value). Always the single fixed
  // HR_HIRING slot, no per-employee region resolution like send-payslip needs.
  if (url.searchParams.get("action") === "send-hiring-credentials") {
    if (request.method !== "POST") return json({ error: "Method not allowed" }, 405);
    try {
      const payload = (await request.json().catch(() => ({}))) as Record<string, unknown>;
      const idToken = typeof payload.idToken === "string" ? payload.idToken : "";
      const profileId = typeof payload.profileId === "string" ? payload.profileId : "";
      const accountId = typeof payload.accountId === "string" ? payload.accountId : "";
      if (!idToken) return json({ error: "Missing idToken" }, 400);
      if (!profileId) return json({ error: "Missing profileId" }, 400);

      const claims = await verifyFirebaseToken(idToken, envBag.firebaseProjectId);
      const caller = await fetchProfileByFirebaseUid(envBag, claims.sub);
      if (!caller) return json({ error: "Profile not found" }, 403);
      if (!holdsCandidateEmailRole(caller)) {
        return json({ error: "Not authorized to send hiring credential emails" }, 403);
      }

      const target = await fetchProfileById(envBag, profileId);
      if (!target || target.companyId !== caller.companyId) return json({ error: "Employee not found" }, 404);
      if (!target.email) return json({ error: `${target.name} has no email on file` }, 400);

      const sender = await resolveHiringSender(envBag, caller, accountId);
      if (!sender.ok) return json(sender.body, sender.status);
      const { accessToken, fromEmail } = sender;
      const defaultPassword = await resolveDefaultPassword(envBag, caller.companyId, env);
      if (!defaultPassword) {
        return json({ error: "No default password is set yet. An Admin can set one in Login Security → Default Password." }, 409);
      }
      const subject = "Your AHS account details";
      const body = [
        `Hi ${target.name},`,
        "",
        "Here are your account details for AHS:",
        "",
        `Username: ${deriveLoginName(target.name)}`,
        `Default password: ${defaultPassword}`,
        `Unique ID: USIHS`,
        "",
        `Log in here: ${envBag.appUrl}`,
        "",
        "You'll be required to set a new password the first time you log in.",
        "If anything here looks incorrect, please contact HR.",
      ]
        .filter((line): line is string => line !== null)
        .join("\n");
      await withEmailLog({ supabaseUrl: envBag.supabaseUrl, serviceKey: envBag.supabaseServiceKey, companyId: caller.companyId, eventKey: "email.account_details", to: target.email, subject, recipientId: target.id }, () => sendGmailMessage(accessToken, fromEmail, target.email, subject, body));

      return json({ ok: true, sentTo: target.email });
    } catch (err) {
      console.error("[gmail] send-hiring-credentials error:", err);
      return json({ error: err instanceof Error ? err.message : "Send failed" }, 500);
    }
  }

  // Hiring table → Actions: the Congratulatory and Status Update emails
  // (CandidateEmailDialog.tsx). HR writes the final text in the dialog, so this
  // sends what it's given — after checking the sender, the From account they
  // picked, and that the candidate is in their company. The one thing it fills
  // in is the default-password marker: the page can't read that password, and
  // this reply never contains it. The page logs the send to hr_activity_log
  // afterwards.
  if (url.searchParams.get("action") === "send-candidate-email" || url.searchParams.get("action") === "send-candidate-email-default-password") {
    if (request.method !== "POST") return json({ error: "Method not allowed" }, 405);
    try {
      const payload = (await request.json().catch(() => ({}))) as Record<string, unknown>;
      const text = (key: string) => (typeof payload[key] === "string" ? (payload[key] as string) : "");
      const idToken = text("idToken");
      const candidateId = text("candidateId");
      const to = text("to").trim();
      const ccList = parseEmailList(text("cc"));
      const subject = text("subject").replace(/[\r\n]+/g, " ").trim();
      const draft = text("body");
      const accountId = text("accountId");
      const signatureId = text("signatureId");
      if (!idToken) return json({ error: "Missing idToken" }, 400);
      if (!candidateId) return json({ error: "Missing candidateId" }, 400);
      if (!isValidEmail(to)) return json({ error: "Enter a valid recipient email address." }, 400);
      if (ccList.some((a) => !isValidEmail(a))) return json({ error: "Check the CC addresses." }, 400);
      if (!subject || subject.length > 300) return json({ error: "Enter a subject of 300 characters or fewer." }, 400);
      if (!draft.trim() || draft.length > 20000) return json({ error: "Enter an email body of 20,000 characters or fewer." }, 400);

      const claims = await verifyFirebaseToken(idToken, envBag.firebaseProjectId);
      const caller = await fetchProfileByFirebaseUid(envBag, claims.sub);
      if (!caller) return json({ error: "Profile not found" }, 403);
      if (!holdsCandidateEmailRole(caller)) return json({ error: "Not authorized to email candidates" }, 403);

      const candidateRes = await fetch(`${envBag.supabaseUrl}/rest/v1/hr_candidates?select=company_id&id=eq.${encodeURIComponent(candidateId)}&limit=1`, {
        headers: { apikey: envBag.supabaseServiceKey, Authorization: `Bearer ${envBag.supabaseServiceKey}` },
      });
      if (!candidateRes.ok) throw new Error(`Supabase candidate lookup failed (${candidateRes.status}): ${await candidateRes.text()}`);
      const [candidate] = (await candidateRes.json()) as Array<{ company_id: string }>;
      if (!candidate || candidate.company_id !== caller.companyId) return json({ error: "Candidate not found" }, 404);

      const sender = await resolveHiringSender(envBag, caller, accountId);
      if (!sender.ok) return json(sender.body, sender.status);
      const cc = ccList.length ? ccList.join(", ") : undefined;
      let body = draft;
      if (draft.includes(DEFAULT_PASSWORD_MARKER)) {
        // Stops rather than emailing the candidate the marker.
        const defaultPassword = await resolveDefaultPassword(envBag, caller.companyId, env);
        if (!defaultPassword) {
          return json({ error: "No default password is set yet. An Admin can set one in Login Security → Default Password." }, 409);
        }
        body = fillDefaultPassword(draft, defaultPassword);
      }
      if (signatureId) {
        // Stops rather than quietly sending without it — HR asked for this signature.
        const signature = await resolveHiringSignature(envBag, caller, signatureId);
        if (!signature.ok) return json({ error: signature.error }, signature.status);
        await withEmailLog({ supabaseUrl: envBag.supabaseUrl, serviceKey: envBag.supabaseServiceKey, companyId: caller.companyId, eventKey: "email.candidate", to: to, subject }, () => sendGmailMessageWithSignature(sender.accessToken, sender.fromEmail, to, subject, body, cc, signature.image));
      } else {
        await withEmailLog({ supabaseUrl: envBag.supabaseUrl, serviceKey: envBag.supabaseServiceKey, companyId: caller.companyId, eventKey: "email.candidate", to: to, subject }, () => sendGmailMessage(sender.accessToken, sender.fromEmail, to, subject, body, cc));
      }
      return json({ ok: true, sentTo: to, sentFrom: sender.fromEmail });
    } catch (err) {
      console.error("[gmail] send-candidate-email error:", err);
      return json({ error: err instanceof Error ? err.message : "Send failed" }, 500);
    }
  }

  // Fires the moment a manager's checkbox is checked on Attendance
  // Monitoring's Settings tab (migration 0217) — a one-off confirmation so
  // they know they're now enrolled, distinct from the actual grace-warning
  // emails attendanceAlerts.ts sends later. Same ATTENDANCE connection slot.
  if (url.searchParams.get("action") === "send-attendance-enrollment-email") {
    if (request.method !== "POST") return json({ error: "Method not allowed" }, 405);
    try {
      const payload = (await request.json().catch(() => ({}))) as Record<string, unknown>;
      const idToken = typeof payload.idToken === "string" ? payload.idToken : "";
      const managerProfileId = typeof payload.managerProfileId === "string" ? payload.managerProfileId : "";
      if (!idToken) return json({ error: "Missing idToken" }, 400);
      if (!managerProfileId) return json({ error: "Missing managerProfileId" }, 400);

      const claims = await verifyFirebaseToken(idToken, envBag.firebaseProjectId);
      const caller = await fetchProfileByFirebaseUid(envBag, claims.sub);
      if (!caller) return json({ error: "Profile not found" }, 403);
      // Checks extra_roles too, not just the primary role — matches
      // AttendanceMonitoringPage.tsx's own isSuperAdmin gate (which also
      // admits SUPERADMIN held as an extra role), so someone who can see
      // and use the Settings tab in the first place is never rejected here.
      const isCallerSuperAdmin = withIncludedRoles([caller.role, ...caller.extraRoles]).includes("SUPERADMIN");
      if (!isCallerSuperAdmin) {
        return json({ error: "Only a SuperAdmin can enroll managers" }, 403);
      }

      const manager = await fetchProfileById(envBag, managerProfileId);
      if (!manager || manager.companyId !== caller.companyId) return json({ error: "Manager not found" }, 404);
      if (!manager.email) return json({ error: `${manager.name} has no email on file — can't notify them.` }, 400);

      const connection = await fetchGmailConnection(envBag, caller.companyId, "ATTENDANCE");
      if (!connection) return json({ error: `Gmail is not connected for Attendance warnings yet. Connect it above first.` }, 409);

      let accessToken: string;
      try {
        accessToken = await refreshAccessToken(envBag, connection.refreshToken);
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        if (msg.includes("invalid_grant")) {
          return json({
            error: `The Attendance Gmail connection has expired or was revoked. Click "Connect Gmail" above to reconnect, then try again.`,
            reauthRequired: true,
            region: "ATTENDANCE",
          }, 409);
        }
        throw err;
      }
      const fromEmail = connection.connectedEmail || "me";
      const subject = "You're Now Getting Attendance Alerts";
      const body = [
        `Hi ${manager.name},`,
        "",
        "You'll now get a quick heads-up email whenever one of your team members hasn't clocked in or out yet — sent while there's still time before it counts as missed, so you can check in with them if needed.",
        "",
        "No action is needed right now. If you weren't expecting this, please reply to this email or contact IT.",
      ].join("\n");
      await withEmailLog({ supabaseUrl: envBag.supabaseUrl, serviceKey: envBag.supabaseServiceKey, companyId: caller.companyId, eventKey: "email.attendance_enrollment", to: manager.email, subject, recipientId: manager.id }, () => sendGmailMessage(accessToken, fromEmail, manager.email, subject, body));

      return json({ ok: true, sentTo: manager.email });
    } catch (err) {
      console.error("[gmail] send-attendance-enrollment-email error:", err);
      return json({ error: err instanceof Error ? err.message : "Send failed" }, 500);
    }
  }

  // Test-send for the Settings tab's "Test Mode" — sends the exact same
  // batched grace-warning shape attendanceAlerts.ts's real cron sends, but
  // to a caller-supplied list of FAKE employee names (never touches
  // profiles/timecard_entries/attendance_alerts — nothing here is real,
  // nothing needs cleanup), so a SuperAdmin can verify the email actually
  // arrives without waiting for a real employee to hit their real grace
  // window. Clearly marked [TEST] so it's never mistaken for a real alert.
  if (url.searchParams.get("action") === "send-attendance-test-warning-email") {
    if (request.method !== "POST") return json({ error: "Method not allowed" }, 405);
    try {
      const payload = (await request.json().catch(() => ({}))) as Record<string, unknown>;
      const idToken = typeof payload.idToken === "string" ? payload.idToken : "";
      const managerProfileId = typeof payload.managerProfileId === "string" ? payload.managerProfileId : "";
      const employeeNames = Array.isArray(payload.employeeNames)
        ? payload.employeeNames.filter((n): n is string => typeof n === "string" && n.trim().length > 0)
        : [];
      if (!idToken) return json({ error: "Missing idToken" }, 400);
      if (!managerProfileId) return json({ error: "Missing managerProfileId" }, 400);
      if (employeeNames.length === 0) return json({ error: "No test employees to include — add at least one first." }, 400);

      const claims = await verifyFirebaseToken(idToken, envBag.firebaseProjectId);
      const caller = await fetchProfileByFirebaseUid(envBag, claims.sub);
      if (!caller) return json({ error: "Profile not found" }, 403);
      const isCallerSuperAdmin = withIncludedRoles([caller.role, ...caller.extraRoles]).includes("SUPERADMIN");
      if (!isCallerSuperAdmin) return json({ error: "Only a SuperAdmin can send a test." }, 403);

      const manager = await fetchProfileById(envBag, managerProfileId);
      if (!manager || manager.companyId !== caller.companyId) return json({ error: "Manager not found" }, 404);
      if (!manager.email) return json({ error: `${manager.name} has no email on file — can't notify them.` }, 400);

      const connection = await fetchGmailConnection(envBag, caller.companyId, "ATTENDANCE");
      if (!connection) return json({ error: `Gmail is not connected for Attendance warnings yet. Connect it above first.` }, 409);

      let accessToken: string;
      try {
        accessToken = await refreshAccessToken(envBag, connection.refreshToken);
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        if (msg.includes("invalid_grant")) {
          return json({
            error: `The Attendance Gmail connection has expired or was revoked. Click "Connect Gmail" above to reconnect, then try again.`,
            reauthRequired: true,
            region: "ATTENDANCE",
          }, 409);
        }
        throw err;
      }
      const fromEmail = connection.connectedEmail || "me";
      const subject = "[TEST] Attendance grace warning";
      const body = [
        `Hi ${manager.name},`,
        "",
        `This is a TEST message — none of the names below are real employees, and nothing about this test was recorded anywhere.`,
        "",
        "Not yet clocked in (still within grace time):",
        ...employeeNames.map((n) => `• ${n}`),
        "",
        "This is what a real grace-warning email looks like.",
      ].join("\n");
      await withEmailLog({ supabaseUrl: envBag.supabaseUrl, serviceKey: envBag.supabaseServiceKey, companyId: caller.companyId, eventKey: "email.attendance_grace", to: manager.email, subject, recipientId: manager.id, isTest: true }, () => sendGmailMessage(accessToken, fromEmail, manager.email, subject, body));

      return json({ ok: true, sentTo: manager.email });
    } catch (err) {
      console.error("[gmail] send-attendance-test-warning-email error:", err);
      return json({ error: err instanceof Error ? err.message : "Send failed" }, 500);
    }
  }

  return json({ error: "Unknown request" }, 400);
}
