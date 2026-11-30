/**
 * What's still attached to a person — shown before deactivating them in
 * Admin → User Management so open work can be handed to someone else.
 * Read-only: nothing here changes or moves anything. Each lookup fails on its
 * own (a missing table / no access just leaves that line out).
 */
import { supabase } from "./client";
import { isClosedStatus } from "@/lib/ticketData";

export interface LinkedItem {
  /** Where it lives, e.g. "Tickets → Ticket List". */
  where: string;
  /** What, e.g. "3 open tickets assigned: 12345, 12346, 12347". */
  what: string;
}

const listSome = (xs: string[], n = 5) => (xs.length > n ? `${xs.slice(0, n).join(", ")} +${xs.length - n} more` : xs.join(", "));
const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

export async function getUserLinkedItems(profileId: string, name: string): Promise<LinkedItem[]> {
  const out: LinkedItem[] = [];
  const tryAdd = async (fn: () => Promise<LinkedItem | null>) => {
    try {
      const item = await fn();
      if (item) out.push(item);
    } catch (err) {
      console.warn("Linked-items lookup skipped:", err);
    }
  };

  await Promise.all([
    // Open tickets still assigned by name.
    tryAdd(async () => {
      if (!name.trim()) return null;
      const { data, error } = await supabase.from("tickets").select("ticket_no, status").ilike("technician", name.trim()).limit(2000);
      if (error) throw error;
      const open = (data ?? []).filter((t: any) => !isClosedStatus(t.status ?? "")).map((t: any) => String(t.ticket_no));
      return open.length ? { where: "Tickets → Ticket List", what: `${plural(open.length, "open ticket")} assigned: ${listSome(open)}` } : null;
    }),
    // Their own requests still waiting on a decision.
    tryAdd(async () => {
      const { count, error } = await supabase.from("employee_requests").select("id", { count: "exact", head: true }).eq("profile_id", profileId).eq("status", "pending");
      if (error) throw error;
      return count ? { where: "Requests (Self-Service)", what: `${plural(count, "pending request")}` } : null;
    }),
    tryAdd(async () => {
      const { count, error } = await supabase.from("pto_requests").select("id", { count: "exact", head: true }).eq("profile_id", profileId).eq("status", "pending");
      if (error) throw error;
      return count ? { where: "Leave / PTO", what: `${plural(count, "pending leave request")}` } : null;
    }),
    // Truck Stock pulls they asked for that are still open.
    tryAdd(async () => {
      const { data, error } = await supabase.from("truck_stock_pull_requests").select("part_no, status").eq("requested_by", profileId).in("status", ["pending", "approved"]);
      if (error) throw error;
      return data?.length ? { where: "Logistics → Truck Stock → Requests", what: `${plural(data.length, "open part pull")}: ${listSome(data.map((r: any) => r.part_no))}` } : null;
    }),
    // Email accounts they connected (sending stops working if their Google access goes).
    tryAdd(async () => {
      const [hr, hiring] = await Promise.all([
        supabase.from("hr_gmail_connections").select("region, connected_email").eq("connected_by", profileId),
        supabase.from("hiring_gmail_accounts").select("connected_email").eq("connected_by", profileId),
      ]);
      const emails = [...(hr.data ?? []), ...(hiring.data ?? [])].map((r: any) => r.connected_email).filter(Boolean);
      return emails.length ? { where: "Email connections", what: `Connected by them: ${listSome(emails)}` } : null;
    }),
    // Branches they're the Senior Branch Manager for in Approval Chain.
    tryAdd(async () => {
      const { data, error } = await supabase.from("senior_branch_manager_branches").select("branch").eq("profile_id", profileId);
      if (error) throw error;
      return data?.length ? { where: "Admin → Approval Chain", what: `Senior Branch Manager for: ${listSome(data.map((r: any) => r.branch))}` } : null;
    }),
    // Branch Commission picks.
    tryAdd(async () => {
      const { data, error } = await supabase.from("branch_commission_branch_managers").select("branch").eq("profile_id", profileId);
      if (error) throw error;
      return data?.length ? { where: "Accounting → Branch Commission", what: `Picked as manager for: ${listSome(data.map((r: any) => r.branch))}` } : null;
    }),
  ]);
  return out;
}
