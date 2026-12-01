/** OOW payments (migration 0486) — Claims → OOW Monthly Report. Rules: lib/oowPayments.ts. */
import { supabase } from "./client";
import { round2, type OowPayment, type OowPaymentInput } from "@/lib/oowPayments";

const COLUMNS = "id, ticket_no, claimed_date, collected_date, location, state, dx, labor, parts, mileage, tax, total, payment_method, remarks, import_source, created_by_name, updated_by_name, updated_at";
const PAGE = 1000;

export function isOowMigrationMissing(msg: string): boolean {
  return /oow_payments/.test(msg) && /does not exist|schema cache|not find/i.test(msg);
}

const withHint = (msg: string) =>
  isOowMigrationMissing(msg) ? "The OOW Monthly Report needs migration 0486 — run it in the Supabase SQL Editor first." : msg;

function mapRow(r: any): OowPayment {
  return {
    id: r.id,
    ticketNo: r.ticket_no ?? "",
    claimedDate: r.claimed_date ?? "",
    collectedDate: r.collected_date ?? "",
    location: r.location ?? "",
    state: r.state ?? "",
    dx: Number(r.dx) || 0,
    labor: Number(r.labor) || 0,
    parts: Number(r.parts) || 0,
    mileage: Number(r.mileage) || 0,
    tax: Number(r.tax) || 0,
    total: Number(r.total) || 0,
    paymentMethod: r.payment_method ?? "",
    remarks: r.remarks ?? "",
    importSource: r.import_source ?? null,
    createdByName: r.created_by_name ?? null,
    updatedByName: r.updated_by_name ?? null,
    updatedAt: r.updated_at ?? "",
  };
}

const toDb = (p: OowPaymentInput) => ({
  ticket_no: p.ticketNo.trim().toUpperCase(),
  claimed_date: p.claimedDate,
  collected_date: p.collectedDate || null,
  location: p.location.trim(),
  state: p.state.trim().toUpperCase(),
  dx: round2(p.dx),
  labor: round2(p.labor),
  parts: round2(p.parts),
  mileage: round2(p.mileage),
  tax: round2(p.tax),
  total: round2(p.total),
  payment_method: p.paymentMethod.trim(),
  remarks: p.remarks.trim(),
});

/** Every OOW payment, newest claimed first. Throws (with the migration hint) when the table is missing. */
export async function getOowPayments(): Promise<OowPayment[]> {
  const all: OowPayment[] = [];
  for (let from = 0; ; from += PAGE) {
    const { data, error } = await supabase
      .from("oow_payments")
      .select(COLUMNS)
      .order("claimed_date", { ascending: false })
      .order("id", { ascending: true })
      .range(from, from + PAGE - 1);
    if (error) throw new Error(withHint(error.message));
    all.push(...(data ?? []).map(mapRow));
    if (!data || data.length < PAGE) break;
  }
  return all;
}

export async function addOowPayment(p: OowPaymentInput): Promise<void> {
  const { error } = await supabase.from("oow_payments").insert(toDb(p));
  if (error) throw new Error(withHint(error.message));
}

export async function updateOowPayment(id: string, p: OowPaymentInput): Promise<void> {
  const { data, error } = await supabase.from("oow_payments").update(toDb(p)).eq("id", id).select("id");
  if (error) throw new Error(withHint(error.message));
  if (!data?.length) throw new Error("Not saved — this payment was deleted, or you don't have access to change it.");
}

export async function deleteOowPayment(id: string): Promise<void> {
  const { data, error } = await supabase.from("oow_payments").delete().eq("id", id).select("id");
  if (error) throw new Error(withHint(error.message));
  if (!data?.length) throw new Error("Not deleted — it was already gone, or you don't have access to delete it.");
}

/** Import: saves in batches of 200; returns how many went in. */
export async function importOowPayments(rows: OowPaymentInput[], source: string, onProgress?: (done: number) => void): Promise<number> {
  let done = 0;
  for (let i = 0; i < rows.length; i += 200) {
    const chunk = rows.slice(i, i + 200).map((r) => ({ ...toDb(r), import_source: source }));
    const { error } = await supabase.from("oow_payments").insert(chunk);
    if (error) throw new Error(`${withHint(error.message)}${done ? ` (${done} saved before this)` : ""}`);
    done += chunk.length;
    onProgress?.(done);
  }
  return done;
}

export interface OowTicketInfo {
  ticketNo: string;
  location: string;
  status: string;
  technician: string;
  warranty: string;
}

/** These ticket #s as AHS has them (exact match), keyed by upper-case ticket #. Missing ones aren't in AHS. */
export async function getOowTicketInfo(ticketNos: string[]): Promise<Map<string, OowTicketInfo>> {
  const wanted = Array.from(new Set(ticketNos.map((t) => t.trim().toUpperCase()).filter(Boolean)));
  const out = new Map<string, OowTicketInfo>();
  for (let i = 0; i < wanted.length; i += 100) {
    const { data, error } = await supabase
      .from("tickets")
      .select("ticket_no, location, status, technician, warranty")
      .in("ticket_no", wanted.slice(i, i + 100));
    if (error) throw new Error(error.message);
    for (const t of data ?? []) {
      out.set(String(t.ticket_no).toUpperCase(), {
        ticketNo: t.ticket_no,
        location: t.location ?? "",
        status: t.status ?? "",
        technician: t.technician ?? "",
        warranty: t.warranty ?? "",
      });
    }
  }
  return out;
}
