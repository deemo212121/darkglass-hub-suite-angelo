/**
 * Every alert whose recipients admins can change in Admin → Notification
 * Organizer → Routing. Plain data (no Supabase client) so the browser and
 * the server (Cloudflare Worker) read the same list.
 *
 * Who gets one = active people with any of its roles (primary or extra role;
 * per-company overrides in notification_role_gates, else `defaultRoles`)
 * + its Extra people (notification_extra_recipients, migration 0504)
 * − anyone opted out (notification_user_opt_outs).
 *
 * `defaultRoles` / `fallbackExtraIds` are exactly who got each alert before
 * it moved here, so nothing changes until an admin edits it.
 */
export interface NotificationTrigger {
  key: string;
  label: string;
  description: string;
  defaultRoles: string[];
  /** Grouping on the Routing tab. */
  module?: string;
  /** People who get it on top of the roles and can't be changed here (e.g. the employee's own manager). */
  alsoGoesTo?: string;
  /** Extra people used only if the Extra people table isn't there yet (before migration 0504). */
  fallbackExtraIds?: string[];
}

// Former hard-coded extra recipients of the "was hired" notification
// (Naveen Lakhani, Yujung Chris Yong, Lou Basco) — now Extra people on
// hr_candidate_hired (migration 0504). Kept only as the fallback above.
import { HIRE_NOTIFICATION_EXTRA_RECIPIENT_IDS } from "./hireNotificationRecipients";

export const NOTIFICATION_TRIGGERS: NotificationTrigger[] = [
  // ---------- Parts ----------
  {
    key: "parts_restock",
    module: "Parts",
    label: "Part Restock Notice",
    description: "Sent when a Daily Collection entry is marked \"Restock\" — a part is back in stock.",
    defaultRoles: ["PARTS_MANAGER"],
  },
  {
    key: "parts_cross_inventory",
    module: "Parts",
    label: "Cross-Branch Inventory Request",
    description: "Sent when someone uses a part from another branch's inventory.",
    defaultRoles: ["PARTS_MANAGER"],
  },
  {
    key: "parts_done_digest",
    module: "Parts",
    label: "Parts \"Done\" Branch Digest",
    description: "Sent when the Parts hub's Done button reports a branch's Collections/Pickup/Received progress.",
    defaultRoles: ["PARTS_MANAGER"],
  },
  {
    key: "truck_stock_approver",
    module: "Parts",
    label: "Truck Stock Approval Request",
    description: "Who gets notified about a new Truck Stock pull/transfer request for their branch.",
    defaultRoles: ["PARTS_MANAGER", "ADMIN", "SUPERADMIN"],
  },

  // ---------- HR ----------
  {
    key: "jotform_submission_hr",
    module: "HR",
    label: "Jotform Submission",
    description:
      "Sent when any Jotform form gets a submission. Note: who can see the Jotform Submissions tab on the HR Dashboard is a separate check (isJotformHrRole in roleLabels.ts) — widening this can notify someone who can't open the tab.",
    defaultRoles: ["HR", "HR_MANAGER", "ADMIN", "SUPERADMIN", "MANAGER", "SENIOR_MANAGER"],
  },
  {
    key: "custom_form_submission",
    module: "HR",
    label: "Custom Form Submission",
    description: "Sent when an AHS custom form is submitted. A form with its own \"Set Notifications\" picks goes only to those people instead.",
    defaultRoles: ["HR", "HR_MANAGER", "ADMIN", "SUPERADMIN", "MANAGER", "SENIOR_MANAGER"],
  },
  {
    key: "hr_form_signed",
    module: "HR",
    label: "HR Form Signed (≈45 forms)",
    description: "A message when an employee signs or submits an HR form (W-4, I-9, agreements, warning form, COE, promotion …). The person who signed never gets their own.",
    defaultRoles: ["HR", "HR_MANAGER"],
  },
  {
    key: "hr_form_inconsistency",
    module: "HR",
    label: "Form Inconsistency Found",
    description: "Sent when a newly signed form doesn't match the employee's other forms or is missing information.",
    defaultRoles: ["HR", "HR_MANAGER"],
  },
  {
    key: "hr_candidate_hired",
    module: "HR",
    label: "Candidate Hired",
    description: "Sent when a candidate is marked Hired (Hiring tab, or a manager's Hire answer on a trainee).",
    defaultRoles: ["BRANCH_MANAGER", "SENIOR_BRANCH_MANAGER"],
    fallbackExtraIds: HIRE_NOTIFICATION_EXTRA_RECIPIENT_IDS,
  },
  {
    key: "hr_trainee_started",
    module: "HR",
    label: "New Technician / Parts Manager Trainee",
    description: "Sent when a Technician or Parts Manager candidate is moved to Training.",
    defaultRoles: ["SENIOR_MANAGER"],
  },
  {
    key: "hr_ph_trainee",
    module: "HR",
    label: "New PH Staff Trainee",
    description: "Sent when a Philippines staff trainee starts (new Trainee account, Master List switch, or a PH candidate moved to Training).",
    defaultRoles: ["HR", "HR_MANAGER"],
  },

  // ---------- Attendance ----------
  {
    key: "attendance_grace_alert",
    module: "Attendance",
    label: "Not Clocked In / Out After Grace",
    description: "Every 5 minutes: someone passed their grace time without clocking in or out (and the 3-days-in-a-row escalation).",
    defaultRoles: ["HR", "HR_MANAGER", "FINANCE", "ACCOUNTING_MANAGER"],
    alsoGoesTo: "the employee's own manager / CSR team leader (always)",
  },
  {
    key: "attendance_late_clock_out",
    module: "Attendance",
    label: "Late Clock-Out",
    description: "Hourly: a technician's Time Out is much later than their last Work Done plus drive time.",
    defaultRoles: ["HR", "HR_MANAGER"],
  },

  // ---------- IT / Admin ----------
  {
    key: "it_ticket_new",
    module: "IT / Admin",
    label: "New IT Ticket",
    description: "Sent when someone submits an IT ticket.",
    defaultRoles: ["IT", "ADMIN", "SUPERADMIN"],
  },
  {
    key: "it_password_reset_request",
    module: "IT / Admin",
    label: "Password Reset Request Needs IT",
    description: "Sent when someone asks for a password reset that can't be done automatically.",
    defaultRoles: ["IT", "ADMIN", "SUPERADMIN"],
  },
  {
    key: "it_email_connection_expired",
    module: "IT / Admin",
    label: "Gmail Connection Expired",
    description: "Daily: a connected Gmail login expired, so its emails stop sending.",
    defaultRoles: ["IT"],
  },
  {
    key: "live_chat_new",
    module: "IT / Admin",
    label: "New Live Chat Inquiry",
    description: "Sent when a website visitor starts a live chat.",
    defaultRoles: ["ADMIN", "SUPERADMIN", "CSR_MANAGER", "BIZOPS_MANAGER", "BIZOPS_SENIOR_MANAGER", "BIZOPS_TEAM_LEADER", "BIZOPS_ASSOCIATE", "CSR_AGENT", "CSR_TEAM_LEADER"],
  },
  {
    key: "api_health_alert",
    module: "IT / Admin",
    label: "API Failing Alert",
    description: "Sent when an outside service (ServicePower, Marcone, …) fails 3 times in a row. Naveen, Ian and Tina (formerly hard-coded by first name) are Extra people (migration 0504).",
    defaultRoles: ["ADMIN", "MANAGER", "CLAIMS_MANAGER", "PARTS_MANAGER"],
  },
  {
    key: "locked_ticket_part_edit",
    module: "Tickets",
    label: "Locked Ticket: Unauthorized Part Edit",
    description: "Sent when someone tries to change a part on a locked ticket. Naveen, Ian and Tina (formerly hard-coded by first name) are Extra people (migration 0504).",
    defaultRoles: [],
  },
];

export function triggerByKey(key: string): NotificationTrigger | undefined {
  return NOTIFICATION_TRIGGERS.find((t) => t.key === key);
}

/** Pure routing: who gets a trigger. Works on any profile list (browser or server). */
export function pickRecipients<P extends { id: string; firebase_uid?: string | null; role: string | null; extra_roles: string[] | null; is_active?: boolean | null }>(
  people: P[],
  roles: string[],
  extraIds: string[],
  optedOutUids: Set<string>
): Array<P & { via: "role" | "extra" }> {
  const roleSet = new Set(roles.map((r) => r.toUpperCase()));
  const extra = new Set(extraIds);
  const out: Array<P & { via: "role" | "extra" }> = [];
  for (const p of people) {
    if (p.is_active === false) continue;
    if (p.firebase_uid && optedOutUids.has(p.firebase_uid)) continue;
    const byRole = [p.role, ...(p.extra_roles ?? [])].some((r) => roleSet.has(String(r ?? "").trim().toUpperCase()));
    if (byRole) out.push({ ...p, via: "role" });
    else if (extra.has(p.id)) out.push({ ...p, via: "extra" });
  }
  return out;
}
