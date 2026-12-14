import { supabase } from "./client";

export const EBAY_ORDER_STATUSES = ["Shipped", "Cancelled", "Returned", "Refunded", "Pending"] as const;
export type EbayOrderStatus = (typeof EBAY_ORDER_STATUSES)[number];

/** Listed = on eBay now (counts as "On eBay" on Truck Stock); Sold comes off Truck Stock; Ended = taken down unsold (migration 0477). */
export const EBAY_LISTING_STATUSES = ["Listed", "Sold", "Ended"] as const;
export type EbayListingStatus = (typeof EBAY_LISTING_STATUSES)[number];

// Fallback only — used before the real, company-managed list (ebay_accounts,
// edited on the Assignments tab) has loaded.
export const EBAY_SALES_ACCOUNTS = ["Ebay (warehouse_101)", "Ebay (tekp07)"];

export interface EbayAccount {
  id: string;
  name: string;
}

export async function getEbayAccounts(): Promise<EbayAccount[]> {
  const { data, error } = await supabase.from("ebay_accounts").select("id, name").order("name", { ascending: true });
  if (error) throw error;
  return (data || []).map((r: any) => ({ id: r.id, name: r.name }));
}

export async function createEbayAccount(name: string): Promise<EbayAccount> {
  const { data, error } = await supabase.from("ebay_accounts").insert({ name }).select("id, name").single();
  if (error) throw error;
  return { id: data.id, name: data.name };
}

export async function deleteEbayAccount(id: string): Promise<void> {
  const { error } = await supabase.from("ebay_accounts").delete().eq("id", id);
  if (error) throw error;
}

// The branches this feature offers everywhere (Orders/Listings branch
// pickers, Assignments, Daily Branch Report) are exactly the branches
// with a row here — each one's "cent value" is the fixed cents a
// listing price for that branch always ends in (e.g. Atlanta -> $X.97).
export interface EbayBranchCent {
  branch: string;
  cents: number;
}

export async function getEbayBranchCents(): Promise<EbayBranchCent[]> {
  const { data, error } = await supabase.from("ebay_branch_cents").select("branch, cents").order("branch", { ascending: true });
  if (error) throw error;
  return (data || []).map((r: any) => ({ branch: r.branch, cents: r.cents }));
}

export async function upsertEbayBranchCent(branch: string, cents: number): Promise<void> {
  const { error } = await supabase.from("ebay_branch_cents").upsert({ branch, cents }, { onConflict: "company_id,branch" });
  if (error) throw error;
}

export async function deleteEbayBranchCent(branch: string): Promise<void> {
  const { error } = await supabase.from("ebay_branch_cents").delete().eq("branch", branch);
  if (error) throw error;
}

export interface EbayOrderRow {
  id: string;
  orderExtId: string;
  partNo: string;
  quantity: number;
  status: string;
  orderEarnings: number;
  orderDate: string;
  salesAccount: string;
  branch: string;
  notes: string;
  createdAt: string;
  /** Migration 0514: the listing picked as the one that sold ("Yes, that one"). */
  listingId?: string | null;
  /** Migration 0514: Independent sale — never sells a listing. */
  noListing?: boolean;
  /** Migration 0516: the Shipped order this return / refund is for. */
  returnOf?: string | null;
  /** Migration 0516: ticked "put it back on Truck Stock". */
  returnRestock?: boolean;
  /** Migration 0516: units this return actually put back on Truck Stock. */
  returnRestockedQty?: number;
  /** Migration 0524: the branch the returned part was put back at (null = the row the sale came off). */
  returnRestockBranch?: string | null;
}

export interface EbayListingRow {
  id: string;
  partNo: string;
  ebayAccount: string;
  branch: string;
  price: number;
  quantity: number;
  listedDate: string;
  status: string;
  createdAt: string;
  /** Migration 0477 — set by the database, never sent from here. */
  /** The Shipped order that sold it (auto-matched), if any. */
  soldOrderId: string | null;
  /** Units this Sold listing took off Truck Stock (put back if it leaves Sold). */
  stockTaken: number;
  stockRowId: string | null;
  /** Marked "Sold only" — Truck Stock left as it was. */
  stockSkip: boolean;
}

function mapOrder(r: any): EbayOrderRow {
  return {
    id: r.id,
    orderExtId: r.order_ext_id || "",
    partNo: r.part_no || "",
    quantity: r.quantity ?? 0,
    status: r.status || "",
    orderEarnings: Number(r.order_earnings) || 0,
    orderDate: r.order_date || "",
    salesAccount: r.sales_account || "",
    branch: r.branch || "",
    notes: r.notes || "",
    createdAt: r.created_at || "",
    listingId: r.listing_id ?? null,
    noListing: r.no_listing === true,
    returnOf: r.return_of ?? null,
    returnRestock: r.return_restock === true,
    returnRestockedQty: Number(r.return_restocked_qty) || 0,
    returnRestockBranch: r.return_restock_branch ?? null,
  };
}

function mapListing(r: any): EbayListingRow {
  return {
    id: r.id,
    partNo: r.part_no || "",
    ebayAccount: r.ebay_account || "",
    branch: r.branch || "",
    price: Number(r.price) || 0,
    quantity: r.quantity ?? 0,
    listedDate: r.listed_date || "",
    status: r.status || "",
    createdAt: r.created_at || "",
    soldOrderId: r.sold_order_id ?? null,
    stockTaken: Number(r.stock_taken) || 0,
    stockRowId: r.stock_row_id ?? null,
    stockSkip: r.stock_skip === true,
  };
}

export async function getEbayOrders(startDate: string, endDate: string): Promise<EbayOrderRow[]> {
  const { data, error } = await supabase
    .from("ebay_orders")
    .select("*")
    .gte("order_date", startDate)
    .lte("order_date", endDate)
    .order("order_date", { ascending: false })
    .order("created_at", { ascending: false });
  if (error) throw error;
  return (data || []).map(mapOrder);
}

// ---------- Search (any date) + Orders by "Date Added" ----------

/** Most rows one search returns — enough for a part # / order # lookup. */
export const EBAY_SEARCH_LIMIT = 200;

/**
 * What someone typed → an ilike pattern: partial, any case, and spaces /
 * dashes match anything in between ("10 15047" finds "10-15047-97413").
 * Characters that mean something in a PostgREST filter are dropped.
 */
function ebaySearchPattern(raw: string): string | null {
  const parts = raw.replace(/[%_*,()\\"'.:]/g, " ").split(/[\s-]+/).filter(Boolean);
  return parts.length ? `%${parts.join("%")}%` : null;
}

/** Listings whose Part # matches, on any Listed Date (not just the page's date range). */
export async function searchEbayListings(query: string): Promise<EbayListingRow[]> {
  const pattern = ebaySearchPattern(query);
  if (!pattern) return [];
  const { data, error } = await supabase
    .from("ebay_listings")
    .select("*")
    .ilike("part_no", pattern)
    .order("listed_date", { ascending: false })
    .order("created_at", { ascending: false })
    .limit(EBAY_SEARCH_LIMIT);
  if (error) throw error;
  return (data || []).map(mapListing);
}

/** Orders whose Order ID (also when saved as a full eBay link) or Part # matches, on any date. */
export async function searchEbayOrders(query: string): Promise<EbayOrderRow[]> {
  const pattern = ebaySearchPattern(query);
  if (!pattern) return [];
  const { data, error } = await supabase
    .from("ebay_orders")
    .select("*")
    .or(`order_ext_id.ilike.${pattern},part_no.ilike.${pattern}`)
    .order("created_at", { ascending: false })
    .limit(EBAY_SEARCH_LIMIT);
  if (error) throw error;
  return (data || []).map(mapOrder);
}

/**
 * Orders entered into AHS between these two days (the "Date Added"
 * column), whatever their eBay Order Date — days are the viewer's own
 * local days, the same way the Date Added column shows them.
 */
export async function getEbayOrdersAddedBetween(startDate: string, endDate: string): Promise<EbayOrderRow[]> {
  const from = new Date(`${startDate}T00:00:00`);
  const to = new Date(`${endDate}T00:00:00`);
  to.setDate(to.getDate() + 1);
  const { data, error } = await supabase
    .from("ebay_orders")
    .select("*")
    .gte("created_at", from.toISOString())
    .lt("created_at", to.toISOString())
    .order("created_at", { ascending: false });
  if (error) throw error;
  return (data || []).map(mapOrder);
}

export async function createEbayOrder(input: {
  orderExtId: string;
  partNo: string;
  quantity: number;
  status: string;
  orderEarnings: number;
  orderDate: string;
  salesAccount: string;
  branch: string;
  notes?: string;
  /** The listing that sold ("Yes, that one" — migration 0514). */
  listingId?: string | null;
  /** Independent sale: no listing is marked Sold (migration 0514). */
  noListing?: boolean;
  /** The Shipped order this return / refund is for (migration 0516). */
  returnOf?: string | null;
  /** Put the returned units back on Truck Stock (migration 0516). */
  returnRestock?: boolean;
  /** …at this branch — where eBay returns are mailed (migration 0524). Blank = the row the sale came off. */
  returnRestockBranch?: string | null;
}): Promise<EbayOrderRow> {
  const base = {
    order_ext_id: input.orderExtId || null,
    part_no: input.partNo || null,
    quantity: input.quantity,
    status: input.status,
    order_earnings: input.orderEarnings,
    order_date: input.orderDate,
    sales_account: input.salesAccount,
    branch: input.branch,
    notes: input.notes || null,
  };
  const choice: Record<string, unknown> = {};
  if (input.listingId) choice.listing_id = input.listingId;
  if (input.noListing) choice.no_listing = true;
  if (input.returnOf) {
    choice.return_of = input.returnOf;
    choice.return_restock = !!input.returnRestock;
    if (input.returnRestock && input.returnRestockBranch?.trim()) choice.return_restock_branch = input.returnRestockBranch.trim();
  }
  if (Object.keys(choice).length > 0) {
    const { data, error } = await supabase.from("ebay_orders").insert({ ...base, ...choice }).select("*").single();
    if (!error) return mapOrder(data);
    // Migration 0514 not run yet: refuse rather than let the database pick a listing on its own.
    if (/listing_id|no_listing/.test(error.message || "")) {
      throw new Error("Run migration 0514_ebay_order_listing_choice.sql in Supabase first (it lets an order say which listing sold).");
    }
    if (/return_restock_branch/.test(error.message || "")) {
      throw new Error("Run migration 0524_ebay_return_restock_branch.sql in Supabase first (it puts a returned part back at the branch it was mailed to).");
    }
    if (/return_of|return_restock/.test(error.message || "")) {
      throw new Error("Run migration 0516_ebay_order_return_link.sql in Supabase first (it lets a return say which order it is for).");
    }
    throw error;
  }
  const { data, error } = await supabase.from("ebay_orders").insert(base).select("*").single();
  if (error) throw error;
  return mapOrder(data);
}

export async function updateEbayOrder(
  id: string,
  patch: Partial<Pick<EbayOrderRow, "orderExtId" | "partNo" | "quantity" | "status" | "orderEarnings" | "salesAccount" | "branch" | "orderDate" | "notes">>
): Promise<void> {
  const payload: Record<string, unknown> = {};
  if (patch.orderExtId !== undefined) payload.order_ext_id = patch.orderExtId || null;
  if (patch.partNo !== undefined) payload.part_no = patch.partNo || null;
  if (patch.quantity !== undefined) payload.quantity = patch.quantity;
  if (patch.status !== undefined) payload.status = patch.status;
  if (patch.orderEarnings !== undefined) payload.order_earnings = patch.orderEarnings;
  if (patch.salesAccount !== undefined) payload.sales_account = patch.salesAccount;
  if (patch.branch !== undefined) payload.branch = patch.branch;
  if (patch.orderDate !== undefined) payload.order_date = patch.orderDate;
  if (patch.notes !== undefined) payload.notes = patch.notes || null;
  const { error } = await supabase.from("ebay_orders").update(payload).eq("id", id);
  if (error) throw error;
}

/** The Sold listings these orders sold (ebay_listings.sold_order_id), 200 orders per request. */
export async function getListingsSoldByOrders(orderIds: string[]): Promise<EbayListingRow[]> {
  const ids = [...new Set(orderIds.filter((id) => /^[0-9a-f-]{36}$/i.test(id)))];
  const out: EbayListingRow[] = [];
  for (let i = 0; i < ids.length; i += 200) {
    const { data, error } = await supabase.from("ebay_listings").select("*").in("sold_order_id", ids.slice(i, i + 200));
    if (error) throw error;
    out.push(...(data ?? []).map(mapListing));
  }
  return out;
}

/** Like-for-like text: trimmed, any case, only letters and digits. */
function ebayMatchKey(raw: string): string {
  return (raw || "").toUpperCase().replace(/[^A-Z0-9]/g, "");
}

/**
 * The Shipped orders a new return / refund could be for: same Order ID
 * first, then the same Part # (dated on or before the return). Any date.
 */
export async function findOrdersForReturn(input: { orderExtId: string; partNo: string; orderDate: string }): Promise<{ order: EbayOrderRow; sameOrderId: boolean }[]> {
  const idKey = ebayMatchKey(input.orderExtId);
  const partKey = ebayMatchKey(input.partNo);
  const found = new Map<string, EbayOrderRow>();
  const look = async (column: "order_ext_id" | "part_no", raw: string) => {
    const pattern = ebaySearchPattern(raw);
    if (!pattern) return;
    const { data, error } = await supabase
      .from("ebay_orders")
      .select("*")
      .eq("status", "Shipped")
      .ilike(column, pattern)
      .order("order_date", { ascending: false })
      .limit(50);
    if (error) throw error;
    for (const r of data || []) found.set(r.id, mapOrder(r));
  };
  await Promise.all([look("order_ext_id", input.orderExtId), look("part_no", input.partNo)]);
  const out: { order: EbayOrderRow; sameOrderId: boolean }[] = [];
  for (const o of found.values()) {
    if (o.returnOf) continue;
    const oKey = ebayMatchKey(o.orderExtId);
    const sameOrderId = !!idKey && (oKey === idKey || (idKey.length >= 10 && oKey.includes(idKey)));
    const samePart = !!partKey && ebayMatchKey(o.partNo).startsWith(partKey);
    if (sameOrderId || (samePart && (!input.orderDate || !o.orderDate || o.orderDate <= input.orderDate))) out.push({ order: o, sameOrderId });
  }
  out.sort((a, b) => Number(b.sameOrderId) - Number(a.sameOrderId) || b.order.orderDate.localeCompare(a.order.orderDate));
  return out.slice(0, 10);
}

/** Orders with this same Order ID (also when saved as a full eBay link) and one of these statuses — any date. */
export async function findOrdersByOrderId(orderExtId: string, statuses: string[]): Promise<EbayOrderRow[]> {
  const idKey = ebayMatchKey(orderExtId);
  const pattern = ebaySearchPattern(orderExtId);
  if (!idKey || !pattern) return [];
  const { data, error } = await supabase
    .from("ebay_orders")
    .select("*")
    .in("status", statuses)
    .ilike("order_ext_id", pattern)
    .order("order_date", { ascending: false })
    .limit(50);
  if (error) throw error;
  return (data || []).map(mapOrder).filter((o) => {
    const k = ebayMatchKey(o.orderExtId);
    return k === idKey || (idKey.length >= 10 && k.includes(idKey));
  });
}

/** Return links for these orders: their returns (return_of in ids) and the orders they return. */
export async function getReturnLinks(orders: EbayOrderRow[]): Promise<{ returnsByOrder: Map<string, EbayOrderRow[]>; originals: Map<string, EbayOrderRow> }> {
  const returnsByOrder = new Map<string, EbayOrderRow[]>();
  const originals = new Map<string, EbayOrderRow>();
  const uuid = (id: string | null | undefined): id is string => !!id && /^[0-9a-f-]{36}$/i.test(id);
  const ids = [...new Set(orders.map((o) => o.id).filter(uuid))];
  const origIds = [...new Set(orders.map((o) => o.returnOf).filter(uuid))];
  for (let i = 0; i < ids.length; i += 200) {
    const { data, error } = await supabase.from("ebay_orders").select("*").in("return_of", ids.slice(i, i + 200));
    if (error) {
      if (/return_of/.test(error.message || "")) return { returnsByOrder, originals }; // 0516 not run yet
      throw error;
    }
    for (const r of data || []) {
      const row = mapOrder(r);
      const list = returnsByOrder.get(row.returnOf!) || [];
      list.push(row);
      returnsByOrder.set(row.returnOf!, list);
    }
  }
  for (let i = 0; i < origIds.length; i += 200) {
    const { data, error } = await supabase.from("ebay_orders").select("*").in("id", origIds.slice(i, i + 200));
    if (error) throw error;
    for (const r of data || []) originals.set(r.id, mapOrder(r));
  }
  return { returnsByOrder, originals };
}

/**
 * Revert to listing: the order's listing goes back to Listed (and its stock
 * back), and the order becomes Independent — still Shipped, its Qty now comes
 * straight off Truck Stock. The database does both (migration 0514).
 */
export async function makeEbayOrderIndependent(id: string): Promise<void> {
  const { error } = await supabase.from("ebay_orders").update({ no_listing: true, listing_id: null }).eq("id", id);
  if (error) {
    if (/listing_id|no_listing/.test(error.message || "")) {
      throw new Error("Run migration 0514_ebay_order_listing_choice.sql in Supabase first.");
    }
    throw error;
  }
}

export async function deleteEbayOrder(id: string): Promise<void> {
  const { error } = await supabase.from("ebay_orders").delete().eq("id", id);
  if (error) throw error;
}

export async function getEbayListings(startDate: string, endDate: string): Promise<EbayListingRow[]> {
  const { data, error } = await supabase
    .from("ebay_listings")
    .select("*")
    .gte("listed_date", startDate)
    .lte("listed_date", endDate)
    .order("listed_date", { ascending: false })
    .order("created_at", { ascending: false });
  if (error) throw error;
  return (data || []).map(mapListing);
}

/** Listings marked Sold between these dates (status_changed_at, migration 0477) — any listed date. */
export async function getEbayListingsSoldBetween(startDate: string, endDate: string): Promise<EbayListingRow[]> {
  const end = new Date(`${endDate}T00:00:00`);
  end.setDate(end.getDate() + 1);
  const { data, error } = await supabase
    .from("ebay_listings")
    .select("*")
    .eq("status", "Sold")
    .gte("status_changed_at", new Date(`${startDate}T00:00:00`).toISOString())
    .lt("status_changed_at", end.toISOString())
    .limit(5000);
  if (error) return [];
  return (data || []).map(mapListing);
}

// A listing stays active until it's marked Sold / Ended (or removed), regardless
// of when it was originally listed — so "Total Listed per branch" reads
// ALL currently-Listed rows, not just the ones inside the date-range
// picker used for the Listings table itself.
export async function getActiveEbayListings(): Promise<EbayListingRow[]> {
  const { data, error } = await supabase.from("ebay_listings").select("*").eq("status", "Listed");
  if (error) throw error;
  return (data || []).map(mapListing);
}

export async function createEbayListing(input: {
  partNo: string;
  ebayAccount: string;
  branch: string;
  price: number;
  quantity: number;
  listedDate: string;
  status: string;
}): Promise<EbayListingRow> {
  const { data, error } = await supabase
    .from("ebay_listings")
    .insert({
      part_no: input.partNo || null,
      ebay_account: input.ebayAccount,
      branch: input.branch,
      price: input.price,
      quantity: input.quantity,
      listed_date: input.listedDate,
      status: input.status,
    })
    .select("*")
    .single();
  if (error) throw error;
  return mapListing(data);
}

export async function updateEbayListing(
  id: string,
  patch: Partial<Pick<EbayListingRow, "partNo" | "ebayAccount" | "branch" | "price" | "quantity" | "listedDate" | "status">>
): Promise<void> {
  const payload: Record<string, unknown> = {};
  if (patch.partNo !== undefined) payload.part_no = patch.partNo || null;
  if (patch.ebayAccount !== undefined) payload.ebay_account = patch.ebayAccount;
  if (patch.branch !== undefined) payload.branch = patch.branch;
  if (patch.price !== undefined) payload.price = patch.price;
  if (patch.quantity !== undefined) payload.quantity = patch.quantity;
  if (patch.listedDate !== undefined) payload.listed_date = patch.listedDate;
  if (patch.status !== undefined) payload.status = patch.status;
  const { error } = await supabase.from("ebay_listings").update(payload).eq("id", id);
  if (error) throw error;
}

export async function deleteEbayListing(id: string): Promise<void> {
  const { error } = await supabase.from("ebay_listings").delete().eq("id", id);
  if (error) throw error;
}

/**
 * Listed → Sold / Ended, or back to Listed (migration 0477). The database
 * takes a sale off Truck Stock (unless skipStock — "Sold only") and puts it
 * back when the listing leaves Sold. Returns the saved row, so the caller
 * sees what was taken.
 */
export async function setEbayListingStatus(id: string, status: EbayListingStatus, opts: { skipStock?: boolean } = {}): Promise<EbayListingRow> {
  const payload: Record<string, unknown> = { status };
  if (status === "Sold") payload.stock_skip = opts.skipStock === true;
  const { data, error } = await supabase.from("ebay_listings").update(payload).eq("id", id).select("*").single();
  if (error) throw error;
  return mapListing(data);
}

/** True when migration 0477 (Ended status, Truck Stock link) hasn't been run yet. */
export function isListingStockMigrationMissing(message: string): boolean {
  return /stock_skip|stock_taken|ebay_listings_status_check|schema cache/i.test(message);
}

// ---------- Per-branch settings (Assigned staff, Listings status) + daily Comments ----------
// Backs the "Summary" tab's stacked-by-day branch rollup, matching the
// team's existing BRANCH/ASSIGNED/LISTINGS/SALES/RETURNS report.

export const EBAY_LISTINGS_STATUSES = ["All Listed", "Paused"] as const;
export type EbayListingsStatus = (typeof EBAY_LISTINGS_STATUSES)[number];

export interface EbayBranchSetting {
  branch: string;
  assignedTo: string;
}

export interface EbayBranchDailyNote {
  branch: string;
  noteDate: string;
  comment: string;
  /** That branch's Listings status for this one day, edited directly on the Daily Branch Report — absent means "no entry yet for this day, defaults to All Listed." */
  listingsStatus: string | null;
}

/** One branch's dated status timeline — every day it had an explicit entry, oldest first. Used to resolve "what was the status on day X" (the most recent entry at or before X, or "All Listed" if none). */
export interface EbayBranchStatusChange {
  branch: string;
  date: string;
  status: string;
}

export async function getEbayBranchSettings(): Promise<EbayBranchSetting[]> {
  const { data, error } = await supabase.from("ebay_branch_settings").select("*");
  if (error) throw error;
  return (data || []).map((r: any) => ({
    branch: r.branch,
    assignedTo: r.assigned_to || "",
  }));
}

export async function upsertEbayBranchSetting(
  branch: string,
  patch: Partial<Pick<EbayBranchSetting, "assignedTo">>
): Promise<void> {
  const payload: Record<string, unknown> = { branch };
  if (patch.assignedTo !== undefined) payload.assigned_to = patch.assignedTo || null;
  const { error } = await supabase.from("ebay_branch_settings").upsert(payload, { onConflict: "company_id,branch" });
  if (error) throw error;
}

export async function getEbayBranchDailyNotes(startDate: string, endDate: string): Promise<EbayBranchDailyNote[]> {
  const { data, error } = await supabase
    .from("ebay_branch_daily_notes")
    .select("*")
    .gte("note_date", startDate)
    .lte("note_date", endDate);
  if (error) throw error;
  return (data || []).map((r: any) => ({
    branch: r.branch,
    noteDate: r.note_date,
    comment: r.comment || "",
    listingsStatus: r.listings_status || null,
  }));
}

export async function upsertEbayBranchDailyNote(
  branch: string,
  noteDate: string,
  patch: { comment?: string; listingsStatus?: string }
): Promise<void> {
  const payload: Record<string, unknown> = { branch, note_date: noteDate };
  if (patch.comment !== undefined) payload.comment = patch.comment || null;
  if (patch.listingsStatus !== undefined) payload.listings_status = patch.listingsStatus;
  const { error } = await supabase.from("ebay_branch_daily_notes").upsert(payload, { onConflict: "company_id,branch,note_date" });
  if (error) throw error;
}

// All-time (not date-range-limited) history of dated status overrides,
// so a report for any date — including ones before the current
// date-range picker's window — can resolve "what was the status then."
export async function getEbayBranchStatusHistory(): Promise<EbayBranchStatusChange[]> {
  const { data, error } = await supabase
    .from("ebay_branch_daily_notes")
    .select("branch, note_date, listings_status")
    .not("listings_status", "is", null)
    .order("note_date", { ascending: true });
  if (error) throw error;
  return (data || []).map((r: any) => ({ branch: r.branch, date: r.note_date, status: r.listings_status as string }));
}

// ---------- Excel import (EbayImportModal) ----------

/** Which of these eBay order IDs already exist (any date) — for skipping duplicates on import. */
export async function getExistingEbayOrderExtIds(ids: string[]): Promise<Set<string>> {
  const found = new Set<string>();
  const unique = [...new Set(ids.filter(Boolean))];
  for (let i = 0; i < unique.length; i += 200) {
    const { data, error } = await supabase.from("ebay_orders").select("order_ext_id").in("order_ext_id", unique.slice(i, i + 200));
    if (error) throw error;
    for (const r of data || []) if (r.order_ext_id) found.add(String(r.order_ext_id));
  }
  return found;
}

type NewEbayOrder = Omit<EbayOrderRow, "id" | "createdAt">;
type NewEbayListing = Omit<EbayListingRow, "id" | "createdAt" | "soldOrderId" | "stockTaken" | "stockRowId" | "stockSkip">;

/** Insert many orders (chunks of 500). Returns the new row ids, so the import can be undone. */
export async function bulkCreateEbayOrders(rows: NewEbayOrder[]): Promise<string[]> {
  const ids: string[] = [];
  for (let i = 0; i < rows.length; i += 500) {
    const { data, error } = await supabase
      .from("ebay_orders")
      .insert(
        rows.slice(i, i + 500).map((r) => ({
          order_ext_id: r.orderExtId || null,
          part_no: r.partNo || null,
          quantity: r.quantity,
          status: r.status,
          order_earnings: r.orderEarnings,
          order_date: r.orderDate,
          sales_account: r.salesAccount,
          branch: r.branch,
          notes: r.notes || null,
        }))
      )
      .select("id");
    if (error) throw error;
    ids.push(...(data || []).map((d: any) => d.id));
  }
  return ids;
}

/** Insert many listings (chunks of 500). Returns the new row ids. */
export async function bulkCreateEbayListings(rows: NewEbayListing[]): Promise<string[]> {
  const ids: string[] = [];
  for (let i = 0; i < rows.length; i += 500) {
    const { data, error } = await supabase
      .from("ebay_listings")
      .insert(
        rows.slice(i, i + 500).map((r) => ({
          part_no: r.partNo || null,
          ebay_account: r.ebayAccount,
          branch: r.branch,
          price: r.price,
          quantity: r.quantity,
          listed_date: r.listedDate,
          status: r.status,
        }))
      )
      .select("id");
    if (error) throw error;
    ids.push(...(data || []).map((d: any) => d.id));
  }
  return ids;
}

/** Undo an import. */
export async function deleteEbayRowsByIds(table: "ebay_orders" | "ebay_listings", ids: string[]): Promise<void> {
  for (let i = 0; i < ids.length; i += 200) {
    const { error } = await supabase.from(table).delete().in("id", ids.slice(i, i + 200));
    if (error) throw error;
  }
}
