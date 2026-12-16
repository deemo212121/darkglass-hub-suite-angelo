import { createFileRoute, useNavigate, Link } from "@tanstack/react-router";
import { runTour, takeQueuedTour } from "@/lib/tours/runTour";
import { TICKET_TOURS, ALL_TICKET_TOURS, PRACTICE_TICKET_NO, canSeeTicketTour, TICKET_TOUR_DEPARTMENT } from "@/lib/tours/ticketTours";
import { missingRequiredPhotoTypes } from "@/lib/photoTypes";
import React, { useState, useEffect, useMemo, useCallback, useRef } from "react";
import { AppHeader } from "@/components/Header";
import { Footer } from "@/components/Footer";
import { PartInfoModal, type PartInfoVendor } from "@/components/PartInfoModal";
import { DistBrandSelect } from "@/components/DistBrandSelect";
import type { MarconePartInfo } from "@/lib/marconeApi";
import type { EncompassPartInfo } from "@/lib/encompassApi";
import { savePartOrder, createPartOrderFromTicket, placeMarconeOrder, isMarconeDist, placeEncompassOrder, isEncompassDist, orderedPartStatus, OrderPlacedNotSavedError, type MarconeOrderPayload, type ShipToAddress } from "@/lib/supabase/partOrders";
import { getPartAddresses, getLocations } from "@/lib/supabase/locationManagement";
import { PART_STATUS_OPTIONS, shouldBePoMade } from "@/lib/partStatuses";
import { partQuantityWarning, partQuantityConfirmText } from "@/lib/partQuantity";
import { Copy, Compass, Map as MapIcon, CalendarDays, Send, ExternalLink, Pencil, Lock, Smartphone, ClipboardCheck, RotateCcw, ChevronDown, X, Search, Settings } from "lucide-react";
import { useAuth } from "@/lib/auth";
import { isFirebaseReady, auth as firebaseAuth } from "@/lib/firebase/config";
import { getGmailConnectionStatus, getGmailConnectRoles, disconnectGmail, type GmailConnectionStatus, type GmailRegion } from "@/lib/supabase/gmailConnection";
import { GmailConnectRolesModal } from "@/components/GmailConnectRolesModal";
import { getRecentDropshipRecipients, recordDropshipRecipient, type DropshipRecipient } from "@/lib/supabase/dropshipRecipients";
import { useIsPhone } from "@/lib/device";
import { TicketPhotos } from "@/components/TicketPhotos";
import { MarconePartsOrderModal, type AddressBookEntry, type MarconePartLine } from "@/components/MarconePartsOrderModal";
import { TruckStockBatchModal, type TruckStockBatchSelection } from "@/components/TruckStockBatchModal";
import { CancelledTicketPartsModal, type CancelledPartChoice, type CancelledPartRow } from "@/components/CancelledTicketPartsModal";
import { cancelledPartChange, cancelledPartGroup, needsCancelledPartReview } from "@/lib/cancelledTicketParts";
import { ACTIVE_LOCATIONS, normalizeLocationName } from "@/lib/locations";
import { truckStockStatusOption } from "@/lib/truckStockOptions";
import { TicketSidebar } from "@/components/TicketSidebar";
import { TechTipsPanel } from "@/components/TechTipsPanel";
import { TIME_FRAMES } from "@/lib/timeframes";
import { CLAIM_STATUSES, CLAIM_TOS, PAYMENT_METHODS } from "@/lib/claimDropdowns";
import { resolveTierCode } from "@/lib/tierCodes";
import { CANCEL_REASONS } from "@/lib/operationsBranchMetrics";
import { getCompanyMapProvider, type MapProvider } from "@/lib/supabase/companySettings";
import type { TechnicianOption } from "@/lib/supabase/users";
import { computeOfficeDistanceMiles } from "@/lib/mapEngine";
import { isZipCovered } from "@/lib/zipCoverage";
import { ensureCompanyZipCoverage } from "@/lib/zipCoverageLoader";
import {
  buildSquaretradeUrlFromToken,
  extractSquaretradeUrl,
  getSquaretradeUrl,
  buildServicePowerWorkorderUrl,
  setSquaretradeUrl,
} from "@/lib/squaretradeUrl";
import { 
  loadTickets, 
  updateTicket, 
  getTicketByNumber, 
  updateTicketVisits, 
  updateTicketParts, 
  type Ticket 
} from "@/lib/ticketData";
import {
  getTicketByNumber as sbGetTicketByNumber,
  getCompanyTickets as sbGetCompanyTickets,
  getTicketVisits as sbGetTicketVisits,
  addTicketVisit as sbAddTicketVisit,
  updateTicketVisit as sbUpdateTicketVisit,
  deleteTicketVisit as sbDeleteTicketVisit,
  updateTicketStatus as sbUpdateTicketStatus,
  updateTicketMisdiagnosed as sbUpdateTicketMisdiagnosed,
  updateTicketAssignment as sbUpdateTicketAssignment,
  updateTicketCustomer as sbUpdateTicketCustomer,
  updateTicketFields as sbUpdateTicketFields,
  getTicketParts as sbGetTicketParts,
  addTicketPart as sbAddTicketPart,
  updateTicketPart as sbUpdateTicketPart,
  setPartStatusWithNote as sbSetPartStatusWithNote,
  deleteTicketPart as sbDeleteTicketPart,
  getPartSuggestions,
  partMarkupTotal,
  getTicketSquaretradeUrl as sbGetTicketSquaretradeUrl,
  setTicketSquaretradeUrl as sbSetTicketSquaretradeUrl,
  type PartSuggestion,
} from "@/lib/supabase/tickets";
import { getTicketComments, addTicketComment } from "@/lib/supabase/comments";
import { getTicketAlerts, addTicketAlert, removeTicketAlert, type TicketAlert } from "@/lib/supabase/ticketAlerts";
import { getModelResources, saveModelResources } from "@/lib/supabase/modelResources";
import { parseServicePerformed, composeServicePerformed, emptyServicePerformed } from "@/lib/servicePerformedNotes";
import { usePersistedTab } from "@/lib/usePersistedTab";
import { canManageMisdiagnosed, canSetCancelledStatus } from "@/lib/roleLabels";
import { useOnClCancelList } from "@/lib/supabase/clCancelPeople";
import { isDataClosedStatus, SHORT_PAID_DATA_CLOSE_MESSAGE, shortPaidDataCloseBlocked } from "@/lib/shortPaidDataClose";
import { todayISO } from "@/lib/localDate";
import { sameBranch } from "@/lib/branchName";

// Product category options for the ticket Product Information dropdown.
const PRODUCT_CATEGORY_OPTIONS = [
  "Air Conditioner", "Bed", "Coffee Machines", "Compactor", "Cooktop", "Dehumidifier",
  "Dishwasher", "Disposer", "Drawer", "Dresser", "Dryer", "Duct", "Electric Cooktop",
  "Electric Oven range", "Electrical System", "Evaporator", "Fan", "Food Center", "Furnace",
  "Heater", "Home Theather", "Hood", "Ice Maker", "Laundry", "LCD TV", "LED TV", "Matress",
  "Microwave", "Mobile", "Monitor", "OLED TV", "Oven", "PDP TV", "Plasma TV", "Projection TV",
  "Range", "Refrigerator", "Trash Compactor", "TV", "Vacuum Cleaner", "Vent", "Washer",
  "Washer Dryer", "Window", "Wine Cellar",
];

// Warranty type options.
const WARRANTY_TYPE_OPTIONS = [
  "Concession L", "Concession LP", "Concession P", "Ext Labor Wty", "Ext Part Wty", "Ext Wty",
  "In warranty", "Labor only Wty", "Out-of-warranty", "Part only Wty", "Special Part 5 year",
  "Unknown", "SERVICE CONTRACT",
];

// Claim company options.
const CLAIM_COMPANY_OPTIONS = [
  "AIG WARRANTY", "ASSURANT SOLUTIONS", "assurion", "Centricity", "Fidelity Home Insurance",
  "Frigidaire", "GE CUSTOMER CARE", "Hisense", "LG", "Midea", "MIELE", "NEW", "Nsa",
  "ONPOINT WARRANTY", "SAFEWARE", "SERVICE POWER", "Speed Queen", "SQUARE TRADE", "SS",
  "SS 4930403", "SS 6488757",
];

// Part Transaction's "Dist." (distributor) options. Most are national/
// company-wide, and a location can also have its own dedicated distributor
// branch — when it does, that location's own entries show first, followed
// by the full company-wide list (e.g. Birmingham and Montgomery share a
// Marcone/Encompass branch, listed at the top of their tickets' dropdown).
const UNIVERSAL_PART_DISTRIBUTORS = [
  "AIG", "Electrolux", "Encompass", "GE", "LG", "Marcone-162468", "Midea",
  "Miele", "NSA", "OW", "SB", "Sharp", "SP", "Squaretrade", "SS",
];
const LOCATION_PART_DISTRIBUTORS: Record<string, string[]> = {
  Birmingham: ["Marcone- Birmingham / Montgomery", "Encompass-Birmingham / Montgomery"],
  Montgomery: ["Marcone- Birmingham / Montgomery", "Encompass-Birmingham / Montgomery"],
};

/** Part lookup stock line: "in stock: 12 (Richmond 5, Baltimore 7)" — only warehouses that have it, top 4. */
function stockSummary(total: number, warehouses: { name?: string; qty: number }[]): string {
  if (total <= 0) return "out of stock";
  const withStock = warehouses.filter((w) => w.qty > 0).sort((a, b) => b.qty - a.qty);
  const shown = withStock.slice(0, 4).map((w) => `${w.name || "Warehouse"} ${w.qty}`);
  if (withStock.length > 4) shown.push(`+${withStock.length - 4} more`);
  return `in stock: ${total}${shown.length ? ` (${shown.join(", ")})` : ""}`;
}

function partDistOptionsForLocation(location: string | null | undefined): string[] {
  return [...(LOCATION_PART_DISTRIBUTORS[(location || "").trim()] ?? []), ...UNIVERSAL_PART_DISTRIBUTORS];
}

// Map a ServicePower "Warranty Info" value to our AHS Warranty Type dropdown.
//  - Sales fulfillment  -> In warranty
//  - Concessions        -> Concession LP
//  - Service Contract   -> In warranty
//  - Out of warranty    -> Out-of-warranty
//  - In warranty        -> In warranty
function mapServicePowerWarranty(spWarranty: string | undefined | null): string {
  const v = (spWarranty || "").trim().toLowerCase();
  if (!v) return "";
  if (v.includes("sales fulfillment")) return "In warranty";
  if (v.includes("concession")) return "Concession LP";
  if (v.includes("service contract")) return "In warranty";
  if (v.includes("out of warranty") || v.includes("out-of-warranty")) return "Out-of-warranty";
  if (v.includes("in warranty")) return "In warranty";
  return spWarranty || "";
}

// Short acronym for the header ribbon based on the warranty type.
function warrantyAcronym(warrantyType: string | undefined | null): string {
  const v = (warrantyType || "").trim().toLowerCase();
  if (!v) return "—";
  if (v === "in warranty") return "IW";
  if (v.includes("out-of-warranty") || v.includes("out of warranty")) return "OOW";
  if (v === "concession l") return "CL";
  if (v === "concession lp") return "CLP";
  if (v === "concession p") return "CP";
  if (v.includes("ext labor")) return "ELW";
  if (v.includes("ext part")) return "EPW";
  if (v.includes("ext wty")) return "EW";
  if (v.includes("labor only")) return "LOW";
  if (v.includes("part only")) return "POW";
  if (v.includes("special part")) return "SP5";
  if (v.includes("service contract")) return "SC";
  if (v === "unknown") return "UNK";
  return (warrantyType || "").toUpperCase();
}

// Format a ServicePower date string to YYYY-MM-DD for display in call info.
function formatSpDate(dateStr: string | null | undefined): string {
  if (!dateStr) return "";
  try {
    const clean = String(dateStr).replace(/[-+]\d{2}:\d{2}$/, "");
    const d = new Date(clean);
    if (isNaN(d.getTime())) return String(dateStr);
    const mm = String(d.getMonth() + 1).padStart(2, "0");
    const dd = String(d.getDate()).padStart(2, "0");
    return `${d.getFullYear()}-${mm}-${dd}`;
  } catch {
    return String(dateStr);
  }
}

// Format a ServicePower running-note date as "MM/DD/YYYY HH:MM:SS" so it
// matches the layout the Customer Notes section uses for the legacy dummy
// rows. ServicePower returns ISO 8601 strings (e.g. "2026-06-29T05:39:26Z");
// if parsing fails we return the raw value rather than dropping the note.
function formatSpNoteDate(dateStr: string | null | undefined): string {
  if (!dateStr) return "";
  try {
    const clean = String(dateStr).replace(/[-+]\d{2}:\d{2}$/, "");
    const d = new Date(clean);
    if (isNaN(d.getTime())) return String(dateStr);
    const mm = String(d.getMonth() + 1).padStart(2, "0");
    const dd = String(d.getDate()).padStart(2, "0");
    const yyyy = d.getFullYear();
    const hh = String(d.getHours()).padStart(2, "0");
    const mi = String(d.getMinutes()).padStart(2, "0");
    const ss = String(d.getSeconds()).padStart(2, "0");
    return `${mm}/${dd}/${yyyy} ${hh}:${mi}:${ss}`;
  } catch {
    return String(dateStr);
  }
}


interface TicketData {
  ticketNo: string;
  account: string;
  warranty: string;
  product: string;
  tat: string;
  status: string;
  /** Set by a manager-tier reviewer when the technician's diagnosis was
   * wrong — see the Misdiagnosed checkbox in the ticket header. */
  misdiagnosed?: boolean;
  schedule: string;
  contact: string;
  location: string;
  firstName: string;
  lastName: string;
  address: string;
  address2: string;
  city: string;
  state: string;
  zip: string;
  homePhone: string;
  cellPhone: string;
  altPhone?: string;
  email: string;
  brand: string;
  model: string;
  serialNo: string;
  modelVersion: string;
  redoTicketNo: string;
  // Case number (NSA dispatch caseNumber, or manually entered on New
  // Ticket) — see migration 0056. Its own column (tickets.case_number),
  // separate from redoTicketNo/original_ticket_no above; the two used to
  // share one column, which meant a ticket could never have both.
  caseNumber: string;
  productCategory: string;
  purchaseDate: string;
  warrantyType: string;
  claimCompany: string;
  serviceContract: string;
  accountNo: string;
  manufactureId: string;
  callNo: string;
  ticketSource: string;
  callType: string;
  serviceType: string;
  callStatus: string;
  postingDate: string;
  repeatCall: string;
  contractNo: string;
  copay: string;
  poNumber: string;
  poAmount: string;
  emergency: string;
  authNo: string;
  observationNotes: string;
  problemDescription: string;
  scheduleDate: string;
  schedulePeriod: string;
  /** tickets.cx_preferred_date ("YYYY-MM-DD"); blank = never set, the page shows the schedule date. */
  cxPreferredDate?: string;
  /** "YYYY-MM-DD" the call came in (call_received_date, else created) — decides whether "Past record from ER" is offered. */
  receivedDate?: string;
  technician: string;
  customerNotes: Array<{ date: string; notes: string; by: string }>;
  servicerNotes: Array<{ notes: string; by: string }>;
  // NSA-specific fields (only populated when ticketSource === "NSA")
  nsaStatus?: string;
  nsaRouteName?: string;
  nsaGroupName?: string;
  nsaDeductible?: string;
  nsaScheduleAck?: string;
  nsaSpecialInstructions?: string;
  nsaValidCoverage?: string;
  nsaRequiredCoverage?: string;
  nsaRequiredPart?: string;
  nsaPreAuth?: string;
  nsaCaseNumber?: string;
  nsaMasterCode?: string;
  nsaCoverageExclusions?: string;
}

interface PartTransactionRow {
  id: string;
  partNo: string;
  partDist: string;
  /** Marcone / Encompass brand to order, "<Distributor>|<code>" (DistBrandSelect, migration 0353). */
  distBrand?: string;
  partDesc: string;
  poNo: string;
  poDate: string;
  invoiceNo: string;
  invoiceDate: string;
  quantity: string;
  partPrice: string;
  coreValue: string;
  shipCost: string;
  markup: string;
  totalMarkup: string;
  claimTo: string;
  status: string;
  note: string;
  visitId: string;
  orderNo: string;
  eta: string;
  inTracking: string;
  raDate: string;
  raNo: string;
  outTracking: string;
  creditNo: string;
  hold: string;
  cxPaid: string;
  createdBy: string;
  lastModifiedBy: string;
  /** Read-only, from the hourly distributor credit check (partCreditSync, migration 0406). */
  creditedAt?: string;
  creditSource?: string;
  returnRejectReason?: string;
  /** How many were credited and for how much (migration 0454). */
  creditQty?: number | null;
  creditAmount?: number | null;
}

type PartTransactionDraft = Omit<PartTransactionRow, "id" | "createdBy" | "lastModifiedBy" | "creditedAt" | "creditSource" | "returnRejectReason" | "creditQty" | "creditAmount">;

interface AuditLogEntry {
  id: string;
  timestamp: string;
  by: string;
  action: string;
  field: string;
  before: string;
  after: string;
}

interface VisitLogEntry {
  id: string;
  visitNo: string;
  timestamp: string;
  updatedAt?: string;
  updatedBy?: string;
  updateReason?: string;
  by: string;
  scheduleDate: string;
  technician: string;
  /** Optional assisting technician on a "Two Tech" job (Tech Payroll's per-visit second-tech count). */
  secondTechnician?: string;
  timeSlot: string;
  activity: string;
  actionType: string;
  repairStatus: string;
  repairType: string;
  schedNotes: string;
  reclaim: string;
  visited: string;
  notCompleted: string;
  symptomCx: string;
  diagnosis: string;
  symptomTech: string;
  resolution: string;
  nonCompletionReason: string;
  triageNote: string;
  status: string;
  note: string;
  /** Set once a newer visit supersedes this one — blocks further edits. */
  locked?: boolean;
}

type TicketCopyPayload = {
  ticketNo: string;
  source: string;
  customerName: string;
  primaryPhone: string;
  secondaryPhone: string;
  email1: string;
  address: string;
  city: string;
  zipCode: string;
  state: string;
  addressNote: string;
  model: string;
  serialNo: string;
  modelVersion: string;
  brand: string;
  productCategory: string;
  purchaseDate: string;
  warrantyType: string;
  cxPreferredDate: string;
  callTakenDate: string;
  problemDescription: string;
  caseNumber: string;
};

const TICKET_COPY_KEY_PREFIX = "ahs:ticket-copy:";
const TICKET_AUDIT_KEY_PREFIX = "ahs:ticket-audit:";
const TICKET_VISIT_LOG_KEY_PREFIX = "ahs:ticket-visit-log:";
const TICKET_PART_LOG_KEY_PREFIX = "ahs:ticket-part-log:";
const TICKET_ACTIVE_TAB_KEY_PREFIX = "ahs:ticket-active-tab:";
type TicketDetailsTab = "general" | "tracking";
const TICKET_DETAILS_TABS: TicketDetailsTab[] = ["general", "tracking"];

function formatAuditValue(value: unknown) {
  if (value === null || value === undefined || value === "") return "—";
  return String(value);
}

function getAuditKey(ticketNo: string) {
  return `${TICKET_AUDIT_KEY_PREFIX}${ticketNo}`;
}

function loadAuditEntries(ticketNo: string) {
  if (typeof window === "undefined") return [] as AuditLogEntry[];

  const raw = window.localStorage.getItem(getAuditKey(ticketNo));
  if (!raw) return [] as AuditLogEntry[];

  try {
    const parsed = JSON.parse(raw) as AuditLogEntry[];
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [] as AuditLogEntry[];
  }
}

function saveAuditEntries(ticketNo: string, entries: AuditLogEntry[]) {
  if (typeof window === "undefined") return;
  window.localStorage.setItem(getAuditKey(ticketNo), JSON.stringify(entries));
}

function getVisitLogKey(ticketNo: string) {
  return `${TICKET_VISIT_LOG_KEY_PREFIX}${ticketNo}`;
}

function getPartLogKey(ticketNo: string) {
  return `${TICKET_PART_LOG_KEY_PREFIX}${ticketNo}`;
}

function createEmptyPartDraft(): PartTransactionDraft {
  return {
    partNo: "",
    partDist: "",
    partDesc: "",
    poNo: "",
    poDate: "",
    invoiceNo: "",
    invoiceDate: "",
    quantity: "1",
    partPrice: "",
    coreValue: "",
    shipCost: "",
    markup: "",
    totalMarkup: "",
    claimTo: "",
    status: "Need PO",
    note: "",
    visitId: "",
    orderNo: "",
    eta: "",
    inTracking: "",
    raDate: "",
    raNo: "",
    outTracking: "",
    creditNo: "",
    hold: "No",
    cxPaid: "No",
  };
}

function loadVisitLogEntries(ticketNo: string) {
  if (typeof window === "undefined") return [] as VisitLogEntry[];

  const raw = window.localStorage.getItem(getVisitLogKey(ticketNo));
  if (!raw) return [] as VisitLogEntry[];

  try {
    const parsed = JSON.parse(raw) as VisitLogEntry[];
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [] as VisitLogEntry[];
  }
}

function saveVisitLogEntries(ticketNo: string, entries: VisitLogEntry[]) {
  if (typeof window === "undefined") return;
  window.localStorage.setItem(getVisitLogKey(ticketNo), JSON.stringify(entries));
}

function loadPartRows(ticketNo: string) {
  if (typeof window === "undefined") return [] as PartTransactionRow[];

  const raw = window.localStorage.getItem(getPartLogKey(ticketNo));
  if (!raw) return [] as PartTransactionRow[];

  try {
    const parsed = JSON.parse(raw) as PartTransactionRow[];
    return Array.isArray(parsed) ? parsed.map((row) => normalizePartRow(row)) : [];
  } catch {
    return [] as PartTransactionRow[];
  }
}

function savePartRows(ticketNo: string, rows: PartTransactionRow[]) {
  if (typeof window === "undefined") return;
  window.localStorage.setItem(getPartLogKey(ticketNo), JSON.stringify(rows));
}

function normalizePartRow(row: Partial<PartTransactionRow> & { id: string }): PartTransactionRow {
  return {
    id: row.id,
    partNo: row.partNo || "",
    partDist: row.partDist || "",
    partDesc: row.partDesc || "",
    poNo: row.poNo || "",
    poDate: row.poDate || "",
    invoiceNo: row.invoiceNo || "",
    invoiceDate: row.invoiceDate || "",
    quantity: row.quantity || "",
    partPrice: row.partPrice || "",
    coreValue: row.coreValue || "",
    shipCost: row.shipCost || "",
    markup: row.markup || "",
    totalMarkup: row.totalMarkup || "",
    claimTo: row.claimTo || "",
    status: row.status || "",
    note: row.note || "",
    visitId: row.visitId || "",
    orderNo: row.orderNo || "",
    eta: row.eta || "",
    inTracking: row.inTracking || "",
    raDate: row.raDate || "",
    raNo: row.raNo || "",
    outTracking: row.outTracking || "",
    creditNo: row.creditNo || "",
    hold: row.hold || "No",
    cxPaid: row.cxPaid || "No",
    createdBy: row.createdBy || "Current User",
    lastModifiedBy: row.lastModifiedBy || row.createdBy || "Current User",
  };
}

function getNextVisitNumber(entries: VisitLogEntry[]) {
  const maxStored = entries.reduce((max, entry) => {
    const numeric = Number.parseInt((entry.visitNo ?? "").replace(/\D/g, ""), 10);
    return Number.isFinite(numeric) ? Math.max(max, numeric) : max;
  }, 0);

  // Use whichever is larger: the highest stored number, or the total count.
  // This guarantees a unique, sequential label even when stored visit_no
  // values are missing or duplicated in the database.
  const nextIndex = Math.max(maxStored, entries.length) + 1;

  return `V${nextIndex}`;
}

function createVisitLogEntry(params: Omit<VisitLogEntry, "id" | "timestamp">): VisitLogEntry {
  return {
    id: typeof crypto !== "undefined" && typeof crypto.randomUUID === "function"
      ? crypto.randomUUID()
      : `${Date.now()}-${Math.random().toString(16).slice(2, 10)}`,
    timestamp: new Date().toISOString(),
    ...params,
  };
}

function createPartRow(params: Omit<PartTransactionRow, "id" | "createdBy" | "lastModifiedBy"> & { createdBy: string; lastModifiedBy: string }): PartTransactionRow {
  return {
    id: typeof crypto !== "undefined" && typeof crypto.randomUUID === "function"
      ? crypto.randomUUID()
      : `${Date.now()}-${Math.random().toString(16).slice(2, 10)}`,
    ...params,
  };
}

function summarizeVisitEntry(entry: VisitLogEntry) {
  return [
    ["Visit No", entry.visitNo],
    ["Schedule Date", entry.scheduleDate],
    ["Technician", entry.technician],
    ["Time Slot", entry.timeSlot],
    ["Activity", entry.activity],
    ["Action Type", entry.actionType],
    ["Repair Status", entry.repairStatus],
    ["Repair Type (2nd Tech)", entry.repairType],
    ["Sched Notes (CSR)", entry.schedNotes],
    ["Reclaim", entry.reclaim],
    ["Visited", entry.visited],
    ["Not Completed", entry.notCompleted],
    ["Symptom (Cx)", entry.symptomCx],
    ["Diagnosis", entry.diagnosis],
    ["Symptom (Tech)", entry.symptomTech],
    ["Resolution", entry.resolution],
    ["Non-Completion Reason", entry.nonCompletionReason],
    ["Triage Note", entry.triageNote],
    ["Internal Note", entry.note],
  ]
    .map(([label, value]) => `${label}: ${formatAuditValue(value)}`)
    .join(" | ");
}

// Change-log summaries always start with "Visit No: <value>" (see
// summarizeVisitEntry above) — used to scope the per-visit Change Log to
// just the visit being viewed instead of every visit on the ticket.
function visitLogEntryMatchesVisitNo(summary: string, visitNo: string): boolean {
  return summary.split(" | ")[0] === `Visit No: ${visitNo}`;
}

// Human-readable labels for the ticket-level fields/actions the DB trigger
// (log_ticket_change, see 0001_init.sql) writes to ticket_audit_log. These
// entries have no visit reference at all — they're plain "tickets.status/
// schedule_date/assigned_tech_id changed" rows — so they're attributed to a
// visit below purely by timing (see isNearAnyTimestamp).
const TICKET_LEVEL_AUDIT_FIELDS = new Set(["status", "schedule_date", "assigned_tech_id"]);
const AUDIT_FIELD_LABELS: Record<string, string> = {
  status: "Ticket Status",
  schedule_date: "Ticket Schedule Date",
  assigned_tech_id: "Assigned Technician",
};
const AUDIT_ACTION_LABELS: Record<string, string> = {
  status_change: "Status Change",
  reschedule: "Rescheduled",
  reassign: "Reassigned",
};
function formatAuditField(field: string): string {
  return AUDIT_FIELD_LABELS[field] || field;
}
function formatAuditAction(action: string): string {
  return AUDIT_ACTION_LABELS[action] || action;
}

// Two audit entries represent the SAME real-world edit if their content
// matches and they happened within a minute of each other. Needed because
// every edit produces two independent records of itself — an optimistic
// local entry (client-generated id, persisted to localStorage instantly)
// and the authoritative Supabase row (DB-generated id, `changed_by` a
// resolved profile name) — which never share an id to dedupe on directly.
// Without this, reloading the page after an edit re-fetches the Supabase
// copy and appends it next to the still-cached local one instead of
// recognizing them as one event.
function isSameAuditEvent(a: AuditLogEntry, b: AuditLogEntry): boolean {
  if (a.field !== b.field || a.action !== b.action || a.before !== b.before || a.after !== b.after) return false;
  const ta = new Date(a.timestamp).getTime();
  const tb = new Date(b.timestamp).getTime();
  if (!Number.isFinite(ta) || !Number.isFinite(tb)) return a.id === b.id;
  return Math.abs(ta - tb) <= 60000;
}

// Saving a visit (addVisitLogEntry) writes the visit row, then syncs the
// ticket's own schedule/status from it in two follow-up calls — so a
// reschedule/status_change trigger row lands within ~1s of that save. No
// visit_id exists on ticket_audit_log to join on directly, so time
// proximity is the only way to attribute these ticket-level rows back to
// the visit that caused them. A generous window keeps this robust to
// slower saves without risking bleed into a different visit — visits are
// realistically never saved within seconds of each other.
//
// Anchors are the visit's own "Visit Log" entry timestamps (one per save,
// always accurate) plus its created_at as a fallback for the original
// add — NOT visit.updatedAt, which older rows never actually got bumped
// for (see updateTicketVisit in supabase/tickets.ts, fixed to stamp it
// going forward, but historical edits still only have a stale value there).
const VISIT_AUDIT_CORRELATION_WINDOW_MS = 20000;
function isNearAnyTimestamp(entryTimestamp: string, anchors: string[]): boolean {
  const entryMs = new Date(entryTimestamp).getTime();
  if (!Number.isFinite(entryMs)) return false;
  return anchors.some((anchor) => {
    const anchorMs = new Date(anchor).getTime();
    return Number.isFinite(anchorMs) && Math.abs(entryMs - anchorMs) <= VISIT_AUDIT_CORRELATION_WINDOW_MS;
  });
}

// Pulls one "Label: value" field back out of a summarizePartRow()-style
// snapshot string (e.g. a deleted part's audit-log `before` value) — used
// to show a deleted part's number/description without re-parsing the
// whole snapshot.
function snapshotField(summary: string, label: string): string {
  const match = summary.match(new RegExp(`(?:^|\\| )${label}: ([^|]*)`));
  return match ? match[1].trim() : "";
}

function renderVisitSummary(summary: string, comparedSummary?: string) {
  const summaryParts = summary.split(" | ");
  const comparedParts = comparedSummary?.split(" | ") ?? [];

  return (
    <div className="space-y-1">
      {summaryParts.map((part, index) => {
        const isChanged = comparedSummary ? comparedParts[index] !== part : false;

        return (
          <div
            key={`${part}-${index}`}
            className={isChanged
              ? "rounded-md bg-amber-500/10 px-2 py-1 font-semibold text-amber-200 border border-amber-500/20"
              : "px-2 py-1 text-slate-200"}
            style={{ minHeight: '1.75rem', display: 'flex', alignItems: 'center' }}
          >
            {part}
          </div>
        );
      })}
    </div>
  );
}

// Part Number color coding, driven by that part's status — RED = blocked,
// YELLOW = in the customer's hands / on order, BLUE = installed,
// GREEN = resolved/paid/ready, GREY = parked/inactive, GREY + strikethrough
// = voided/write-off outcomes. Only the Part No text picks up the color;
// the Part Status control/badge itself stays in its normal, unstyled look.
const PART_STATUS_TEXT_COLOR: Record<string, string> = {
  "Cancelled": "text-red-400",
  "Need PO": "text-red-400",

  "CX Home": "text-yellow-500",
  "Cx Received": "text-yellow-500",
  "PO Made": "text-yellow-500",

  "Used": "text-blue-400",

  "Claimed": "text-green-500",
  "Hold for next vist": "text-green-500",
  "PAID": "text-green-500",
  "Part Ready": "text-green-500",
  "SQT Received": "text-green-500",

  "Back Order": "text-slate-400",
  "Defective": "text-slate-400",
  "Dropship": "text-slate-400",
  "Hold for Estimation": "text-slate-400",
  "In Review": "text-slate-400",
  "Not Used & Stocked": "text-slate-400",
  "PNN": "text-slate-400",
  "Tech Pickup": "text-slate-400",
  "Transfer to Another Ticket": "text-slate-400",

  "RA - Defect": "text-slate-400 line-through decoration-2",
  "RA- DMG": "text-slate-400 line-through decoration-2",
  "RA - PNN": "text-slate-400 line-through decoration-2",
  "RA - Qty Discrepancy": "text-slate-400 line-through decoration-2",
  "Lost": "text-slate-400 line-through decoration-2",
};

function partStatusTextClass(status: string): string {
  return PART_STATUS_TEXT_COLOR[status] || "";
}

/** "Total (Markup)" as shown: Part Price × Qty × (1 + Markup %), "" when there's no price (see partMarkupTotal). */
function partMarkupTotalText(row: Pick<PartTransactionRow, "partPrice" | "quantity" | "markup">): string {
  const total = partMarkupTotal(row);
  return total ? total.toFixed(2) : "";
}

function summarizePartRow(row: PartTransactionRow) {
  return [
    ["Part No", row.partNo],
    ["Part Dist", row.partDist],
    ["Part Desc", row.partDesc],
    ["PO No", row.poNo],
    ["P/O Date", row.poDate],
    ["Invoice No", row.invoiceNo],
    ["Invoice Date", row.invoiceDate],
    ["Qty", row.quantity],
    ["Part Price", row.partPrice],
    ["Core Value", row.coreValue],
    ["Ship Cost", row.shipCost],
    ["Markup", row.markup],
    ["Total (Markup)", partMarkupTotalText(row)],
    ["Claim To", row.claimTo],
    ["Status", row.status],
    ["Note", row.note],
    ["Visit ID", row.visitId],
    ["Order #", row.orderNo],
    ["ETA", row.eta],
    ["In Tracking #", row.inTracking],
    ["RA Date", row.raDate],
    ["RA #", row.raNo],
    ["Out Tracking #", row.outTracking],
    ["Credit #", row.creditNo],
    ["Hold", row.hold],
    ["Cx Paid", row.cxPaid],
  ]
    .map(([label, value]) => `${label}: ${formatAuditValue(value)}`)
    .join(" | ");
}

function createAuditEntry(params: Omit<AuditLogEntry, "id" | "timestamp">): AuditLogEntry {
  return {
    id: typeof crypto !== "undefined" && typeof crypto.randomUUID === "function"
      ? crypto.randomUUID()
      : `${Date.now()}-${Math.random().toString(16).slice(2, 10)}`,
    timestamp: new Date().toISOString(),
    ...params,
  };
}

// Branches a cancelled ticket's part can be moved to on Truck Stock (CancelledTicketPartsModal).
// Read each time (not copied at load): Location Management can mark a branch inactive (0513).
const truckStockTargetBranches = (): string[] => ACTIVE_LOCATIONS.filter((l) => l !== "Philippines");

const PART_FIELD_LABELS: Record<keyof Omit<PartTransactionRow, "id" | "createdBy" | "lastModifiedBy" | "creditedAt" | "creditSource" | "returnRejectReason" | "creditQty" | "creditAmount">, string> = {
  partNo: "Part No",
  partDist: "Part Dist.",
  distBrand: "Brand",
  partDesc: "Part Desc",
  poNo: "PO No",
  poDate: "P/O Date",
  invoiceNo: "Invoice No",
  invoiceDate: "Invoice Date",
  quantity: "Qty",
  partPrice: "Part Price",
  coreValue: "Core Value",
  shipCost: "Ship Cost",
  markup: "Markup",
  totalMarkup: "Total (Markup)",
  claimTo: "Claim To",
  status: "Status",
  note: "Note",
  visitId: "Visit ID",
  orderNo: "Order #",
  eta: "ETA",
  inTracking: "In Tracking #",
  raDate: "RA Date",
  raNo: "RA #",
  outTracking: "Out Tracking #",
  creditNo: "Credit #",
  hold: "Hold",
  cxPaid: "Cx Paid",
};

// Default technician pre-filled on a new visit log entry: Nashville tickets
// default to the Nashville Admin placeholder, everything else defaults to
// Memphis Admin (the original, still the fallback for every other branch).
function defaultTechnicianForLocation(location: string | undefined | null): string {
  return String(location || "").trim().toLowerCase() === "nashville" ? "Nashville Admin" : "Memphis Admin";
}

// Compute Turnaround Time (TAT): days elapsed since the ticket was created.
// Accepts common date formats (ISO, MM/DD/YY, MM/DD/YYYY). Returns e.g. "3d".
function computeTAT(created: string | undefined): string {
  if (!created) return "0d";
  let createdDate: Date | null = null;
  const raw = String(created).trim();
  const slash = raw.match(/^(\d{1,2})\/(\d{1,2})\/(\d{2,4})$/);
  if (slash) {
    const mm = parseInt(slash[1], 10) - 1;
    const dd = parseInt(slash[2], 10);
    let yy = parseInt(slash[3], 10);
    if (yy < 100) yy += 2000;
    createdDate = new Date(yy, mm, dd);
  } else {
    const parsed = new Date(raw);
    if (!isNaN(parsed.getTime())) createdDate = parsed;
  }
  if (!createdDate || isNaN(createdDate.getTime())) return "0d";
  const ms = Date.now() - createdDate.getTime();
  const days = Math.max(0, Math.floor(ms / (1000 * 60 * 60 * 24)));
  return `${days}d`;
}

const DEFAULT_TICKET: TicketData = {
  ticketNo: "017151274136",
  account: "SQUARE TRADE",
  warranty: "IW",
  product: "Dryer",
  tat: "0d",
  status: "CSR-Assigned to ASC",
  schedule: "N/A",
  contact: "Sched.",
  location: "Lake Charles",
  firstName: "ROBERT",
  lastName: "CHANCE",
  address: "119 COUNTY RD. 4156",
  address2: "",
  city: "DEWEYVILLE",
  state: "Texas",
  zip: "77614",
  homePhone: "409-221-5089",
  cellPhone: "409-221-5089",
  email: "robert0278@yahoo.com",
  brand: "GENERAL ELECTRIC",
  model: "GTX33EASKWW",
  serialNo: "",
  modelVersion: "",
  redoTicketNo: "",
  caseNumber: "",
  productCategory: "Dryer",
  purchaseDate: "04/11/2025",
  warrantyType: "In warranty",
  claimCompany: "SQUARE TRADE",
  serviceContract: "SQUARE TRADE",
  accountNo: "GSL00002",
  manufactureId: "",
  callNo: "017151274136",
  ticketSource: "",
  callType: "In warranty",
  serviceType: "",
  callStatus: "ACCEPTED / ACCEPTED",
  postingDate: "2026-05-29",
  repeatCall: "",
  contractNo: "",
  copay: "",
  poNumber: "",
  poAmount: "",
  emergency: "",
  authNo: "",
  observationNotes: "",
  problemDescription: "THE START BUTTON IS NOT WORKING IT GETS STUCK WHEN IT S PUSHED DOWN.",
  scheduleDate: "2026-06-05",
  schedulePeriod: "12:00 - 17:00 AFTERNOON",
  technician: "",
  customerNotes: [
    {
      date: "05/29/2026 04:36:35",
      notes: "Allstate call created: model & issue details. Repair date: 2026-06-05. Time Slot: 12-17. Parts have been sent. Tracking numbers will be updated once available.",
      by: "SQTRADE1",
    },
  ],
  servicerNotes: [],
};

/** Sample parts shown on the practice ticket (Guides tours) — on screen only; every parts action is blocked there. */
const PRACTICE_PARTS: PartTransactionRow[] = [
  {
    id: "practice-part-1", partNo: "WE04X24719", partDist: "Marcone", partDesc: "BUTTON START ASM (practice)",
    poNo: "", poDate: "", invoiceNo: "", invoiceDate: "", quantity: "1",
    partPrice: "14.93", coreValue: "0", shipCost: "0", markup: "0", totalMarkup: "14.93", claimTo: "",
    status: "Need PO", note: "Practice part — not ordered yet", visitId: "", orderNo: "", eta: "",
    inTracking: "", raDate: "", raNo: "", outTracking: "", creditNo: "", hold: "No", cxPaid: "No",
    createdBy: "Guides", lastModifiedBy: "Guides",
  },
  {
    id: "practice-part-2", partNo: "WE49X21826", partDist: "Marcone", partDesc: "IDLER PULLEY (practice)",
    poNo: "TOUR-DEMO-AV", poDate: "2026-10-01", invoiceNo: "", invoiceDate: "", quantity: "1",
    partPrice: "38.20", coreValue: "0", shipCost: "0", markup: "0", totalMarkup: "38.20", claimTo: "",
    status: "PO Made", note: "Practice part — ordered", visitId: "", orderNo: "PRACTICE-ORDER", eta: "2026-10-07",
    inTracking: "1Z-PRACTICE", raDate: "", raNo: "", outTracking: "", creditNo: "", hold: "No", cxPaid: "No",
    createdBy: "Guides", lastModifiedBy: "Guides",
  },
  {
    id: "practice-part-3", partNo: "WE12X20435", partDist: "In-House", partDesc: "DRUM BELT (practice)",
    poNo: "INH-PRACTICE", poDate: "2026-09-30", invoiceNo: "", invoiceDate: "", quantity: "1",
    partPrice: "9.50", coreValue: "0", shipCost: "0", markup: "0", totalMarkup: "9.50", claimTo: "",
    status: "Part Ready", note: "Practice part — received, ready for the tech", visitId: "", orderNo: "", eta: "",
    inTracking: "", raDate: "", raNo: "", outTracking: "", creditNo: "", hold: "No", cxPaid: "No",
    createdBy: "Guides", lastModifiedBy: "Guides",
  },
];

const TICKET_DATA: Record<string, TicketData> = {
  "017151274136": DEFAULT_TICKET,
  // Guides practice ticket (PRACTICE_TICKET_NO): made-up details, lives only
  // here — never saved to the database, so it can't show up in lists or reports.
  [PRACTICE_TICKET_NO]: {
    ...DEFAULT_TICKET,
    ticketNo: PRACTICE_TICKET_NO,
    callNo: PRACTICE_TICKET_NO,
    account: "PRACTICE",
    status: "CSR-Assigned to ASC",
    location: "Atlanta",
    firstName: "PRACTICE",
    lastName: "CUSTOMER",
    address: "123 TRAINING WAY",
    address2: "",
    city: "ATLANTA",
    state: "Georgia",
    zip: "30301",
    homePhone: "555-0100",
    cellPhone: "555-0100",
    email: "practice.customer@example.com",
    brand: "GENERAL ELECTRIC",
    model: "GTX33EASKWW",
    serialNo: "PRACTICE-0001",
    accountNo: "PRACTICE",
    problemDescription: "PRACTICE TICKET — DRYER WILL NOT START. (Used by Guides tours; nothing here is real or saved.)",
    customerNotes: [
      { date: "10/05/2026 09:00:00", notes: "Practice note: customer prefers a morning visit. (Sample text for the Guides tour.)", by: "GUIDES" },
    ],
  },
  "039873174136": {
    ...DEFAULT_TICKET,
    ticketNo: "039873174136",
    account: "SQUARE TRADE",
    product: "Dryer",
    status: "CL-Claimed",
    schedule: "2026-05-28 09:30 AM",
    firstName: "ROBERT",
    lastName: "CHANCE",
    city: "DEWEYVILLE",
    problemDescription: "CLAIMED TICKET FOR THE SAME CUSTOMER EMAIL.",
    callNo: "039873174136",
    customerNotes: [
      {
        date: "05/20/2026 09:12:02",
        notes: "Related claim created and linked to the same customer profile.",
        by: "SQTRADE1",
      },
    ],
  },
  "026000671769DF1": {
    ...DEFAULT_TICKET,
    ticketNo: "026000671769DF1",
    account: "GSL00002",
    warranty: "IW",
    product: "Washer",
    tat: "3d",
    status: "OP-Waiting for Part",
    schedule: "05/18/26",
    contact: "Y",
    location: "Atlanta",
    firstName: "ROSE",
    lastName: "PHILLIPS",
    city: "ELLENWOOD",
    zip: "30294",
    homePhone: "404.640.7141",
    cellPhone: "404.640.7141",
    email: "rose.phillips@example.com",
    brand: "IH",
    model: "DV45K7600EW",
    productCategory: "Washer",
    warrantyType: "In warranty",
    claimCompany: "GSL00002",
    accountNo: "GSL00002",
    callNo: "026000671769DF1",
    callType: "In warranty",
    callStatus: "ACCEPTED / ACCEPTED",
    postingDate: "2026-05-15",
    scheduleDate: "2026-05-18",
    schedulePeriod: "08:00 - 12:00 MORNING",
    technician: "Nathan Napora",
    problemDescription: "WASHER IS NOT SPINNING.",
  },
  "1007208750-10": {
    ...DEFAULT_TICKET,
    ticketNo: "1007208750-10",
    account: "GSL00002",
    warranty: "IW",
    product: "Dryer",
    tat: "1d",
    status: "CSR-Assigned to ASC",
    schedule: "05/19/26",
    contact: "N",
    location: "Atlanta",
    firstName: "CHARLES",
    lastName: "MCDONALD",
    city: "GREENSBORO",
    state: "GA",
    homePhone: "404.680.4022",
    cellPhone: "404.680.4022",
    email: "charles.mcdonald@example.com",
    brand: "IH",
    model: "FRUF2020AW",
    productCategory: "Dryer",
    warrantyType: "In warranty",
    claimCompany: "GSL00002",
    accountNo: "GSL00002",
    callNo: "1007208750-10",
    callType: "SMS",
    callStatus: "CSR-Assigned to ASC",
    postingDate: "2026-05-17",
    scheduleDate: "2026-05-19",
    schedulePeriod: "N/A",
    technician: "",
    problemDescription: "DRYER ISSUE FROM THE TICKET LIST. DETAILS SHOULD MATCH THE LIST ENTRY.",
    customerNotes: [
      {
        date: "05/17/2026 10:05:44",
        notes: "Imported from the ticket list record for Charles Mcdonald.",
        by: "SYSTEM",
      },
    ],
  },
  "SA-3458831": {
    ...DEFAULT_TICKET,
    ticketNo: "SA-3458831",
    account: "GSL00002",
    warranty: "IW",
    product: "Dryer",
    tat: "0d",
    status: "CSR-Assigned to ASC",
    schedule: "05/21/26",
    contact: "N",
    location: "Atlanta",
    firstName: "NEAL",
    lastName: "MARKET",
    city: "GREENSBORO",
    state: "GA",
    homePhone: "706.817.2900",
    cellPhone: "706.817.2900",
    email: "neal.market@example.com",
    brand: "IH",
    model: "GNE27JYMFFS",
    productCategory: "Dryer",
    warrantyType: "In warranty",
    claimCompany: "GSL00002",
    accountNo: "GSL00002",
    callNo: "SA-3458831",
    callType: "SMS",
    callStatus: "CSR-Assigned to ASC",
    postingDate: "2026-05-18",
    scheduleDate: "2026-05-21",
    schedulePeriod: "N/A",
    technician: "",
    problemDescription: "TICKET FROM THE LIST VIEW: NEEDS FULL DETAILS TO OPEN HERE.",
    customerNotes: [
      {
        date: "05/18/2026 08:14:11",
        notes: "Ticket entered from list view and opened from the ticket number field.",
        by: "SYSTEM",
      },
    ],
  },
  "26000679102DF": {
    ...DEFAULT_TICKET,
    ticketNo: "26000679102DF",
    account: "GSL00002",
    warranty: "IW",
    product: "Cooktop",
    tat: "1d",
    status: "CSR-Assigned to ASC",
    schedule: "05/19/26",
    contact: "N",
    location: "Atlanta",
    firstName: "BRIAN",
    lastName: "ROWE",
    city: "SHADY DALE",
    state: "GA",
    zip: "30071",
    homePhone: "706.366.1043",
    cellPhone: "706.366.1043",
    email: "brian.rowe@example.com",
    brand: "IH",
    model: "FCRE3083AS",
    productCategory: "Cooktop",
    warrantyType: "In warranty",
    claimCompany: "GSL00002",
    accountNo: "GSL00002",
    callNo: "26000679102DF",
    callType: "SMS",
    callStatus: "CSR-Assigned to ASC",
    postingDate: "2026-05-17",
    scheduleDate: "2026-05-19",
    schedulePeriod: "N/A",
    technician: "",
    problemDescription: "COOKTOP IS NOT HEATING CORRECTLY.",
  },
};

function ModelResourceButton(props: {
  label: string;
  urls: string[];
  onEdit: () => void;
}) {
  const { label, urls, onEdit } = props;
  const [open, setOpen] = useState(false);
  const containerRef = useRef<HTMLDivElement>(null);
  const hasLinks = urls.length > 0;

  useEffect(() => {
    if (!open) return;
    const onDocClick = (e: MouseEvent) => {
      if (containerRef.current && !containerRef.current.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener("mousedown", onDocClick);
    return () => document.removeEventListener("mousedown", onDocClick);
  }, [open]);

  return (
    <div ref={containerRef} className="relative inline-flex items-center rounded-lg border border-slate-600/60 bg-slate-800/70 text-xs overflow-hidden">
      {hasLinks ? (
        urls.length === 1 ? (
          <a
            href={urls[0]}
            target="_blank"
            rel="noopener noreferrer"
            className="px-3 py-1 flex items-center gap-1.5 text-blue-300 hover:bg-blue-600/20 transition-colors"
            title={urls[0]}
          >
            <ExternalLink className="h-3.5 w-3.5" />
            <span className="font-semibold">{label}</span>
          </a>
        ) : (
          <button
            type="button"
            onClick={() => setOpen((v) => !v)}
            className="px-3 py-1 flex items-center gap-1.5 text-blue-300 hover:bg-blue-600/20 transition-colors"
            title={`${urls.length} ${label} links`}
          >
            <ExternalLink className="h-3.5 w-3.5" />
            <span className="font-semibold">{label}</span>
            <span className="text-[10px] uppercase tracking-wide text-blue-400/80">({urls.length})</span>
          </button>
        )
      ) : (
        <button
          type="button"
          onClick={onEdit}
          className="px-3 py-1 flex items-center gap-1.5 text-slate-400 hover:text-slate-200 hover:bg-slate-700/60 transition-colors"
          title={`Add ${label} link`}
        >
          <ExternalLink className="h-3.5 w-3.5" />
          <span className="font-semibold">{label}</span>
          <span className="text-[10px] uppercase tracking-wide text-slate-500">Add</span>
        </button>
      )}
      {hasLinks && (
        <button
          type="button"
          onClick={onEdit}
          className="px-2 py-1 border-l border-slate-600/60 text-slate-400 hover:text-slate-200 hover:bg-slate-700/60 transition-colors"
          title={`Edit ${label} links`}
          aria-label={`Edit ${label} links`}
        >
          <Pencil className="h-3.5 w-3.5" />
        </button>
      )}
      {open && urls.length > 1 && (
        <div className="absolute left-0 top-full mt-1 z-20 min-w-[220px] max-w-[360px] rounded-lg border border-slate-600/60 bg-slate-800 shadow-2xl py-1">
          {urls.map((u, i) => (
            <a
              key={i}
              href={u}
              target="_blank"
              rel="noopener noreferrer"
              className="block px-3 py-1.5 text-blue-300 hover:bg-blue-600/20 truncate"
              title={u}
              onClick={() => setOpen(false)}
            >
              {label} {i + 1}
            </a>
          ))}
        </div>
      )}
    </div>
  );
}

function buildTicketCopyPayload(ticket: TicketData): TicketCopyPayload {
  const customerName = `${ticket.firstName} ${ticket.lastName}`.trim();
  return {
    ticketNo: ticket.ticketNo,
    source: "Redo",
    customerName,
    primaryPhone: ticket.homePhone || ticket.cellPhone,
    secondaryPhone: ticket.cellPhone === ticket.homePhone ? "" : ticket.cellPhone,
    email1: ticket.email,
    address: ticket.address,
    city: ticket.city,
    zipCode: ticket.zip,
    state: ticket.state,
    addressNote: `Copied from ticket ${ticket.ticketNo}`,
    model: ticket.model,
    serialNo: ticket.serialNo,
    modelVersion: "",
    brand: ticket.brand,
    productCategory: ticket.productCategory,
    purchaseDate: ticket.purchaseDate,
    warrantyType: ticket.warrantyType,
    cxPreferredDate: ticket.cxPreferredDate || ticket.scheduleDate || "",
    callTakenDate: ticket.postingDate,
    problemDescription: ticket.problemDescription,
    caseNumber: ticket.caseNumber,
  };
}

export const Route = createFileRoute("/ticket/$ticketNo")({
  ssr: false,
  head: () => ({
    meta: [{
      title: `Ticket Details — Admin Hub Solutions`,
    }],
  }),
  component: TicketDetailsPage,
});

function TicketDetailsPage() {
  const { ticketNo } = Route.useParams();
  const navigate = useNavigate();
  const { email: currentUserEmail, ready: authReady, displayName: currentUserName, role: currentUserRole, extraRoles: currentUserExtraRoles, companyId: currentCompanyId, uid, isFrozen, isTrainee: currentUserIsTrainee } = useAuth();
  // Tech-only required-field gating: technicians (and anyone using the mobile
  // tech app) must fill Cause of Failure + Service Performed before saving a
  // visit. On desktop / web for other roles these stay optional.
  const isPhone = useIsPhone();
  const isTechRole = useMemo(() => {
    // Primary role AND extraRoles — a secondary TECHNICIAN role must gate
    // this the same as a primary one, matching every other role check in
    // this file (canManageMisdiagnosed, PART_LOCK_BYPASS_ROLES, etc.).
    // Checking only currentUserRole let anyone with TECHNICIAN as a
    // secondary role submit a visit on desktop with Cause of Failure /
    // Service Performed left blank.
    const roles = [currentUserRole, ...(currentUserExtraRoles ?? [])].map((r) => String(r || "").toUpperCase());
    return roles.includes("TECHNICIAN");
  }, [currentUserRole, currentUserExtraRoles]);
  const requireTechVisitFields = isPhone || isTechRole;
  // Remembered per-ticket so a full page reload lands back on whichever
  // tab (e.g. Service Tracking) the user had open, instead of resetting to
  // General every time.
  const [activeTab, setActiveTab] = usePersistedTab<TicketDetailsTab>(
    `${TICKET_ACTIVE_TAB_KEY_PREFIX}${ticketNo}`,
    TICKET_DETAILS_TABS,
    "general",
  );
  // Tracking tab's Tech Tips section starts collapsed.
  const [techTipsOpen, setTechTipsOpen] = useState(false);
  const [newServicerNote, setNewServicerNote] = useState("");
  const [servicerComments, setServicerComments] = useState<Array<{ id: string; body: string; authorName: string; authorRole: string; createdAt: string }>>([]);
  const [newVisitStatus, setNewVisitStatus] = useState("Visited");
  const [newVisitNote, setNewVisitNote] = useState("");
  const [newVisitScheduleDate, setNewVisitScheduleDate] = useState("");
  const [newVisitTechnician, setNewVisitTechnician] = useState("Memphis Admin");
  // Optional assisting technician on a "Two Tech" job — feeds Tech Payroll's
  // per-visit second-technician count, distinct from the "2 Man Job" repair_type.
  const [newVisitSecondTechnician, setNewVisitSecondTechnician] = useState("");
  const [newVisitTimeSlot, setNewVisitTimeSlot] = useState("");
  const [newVisitActivity, setNewVisitActivity] = useState("");
  const [newVisitActionType, setNewVisitActionType] = useState("SCHEDULE");
  const [newVisitRepairStatus, setNewVisitRepairStatus] = useState("");
  const [newVisitCancelReason, setNewVisitCancelReason] = useState("");
  const [newVisitRepairType, setNewVisitRepairType] = useState("");
  const [newVisitReclaim, setNewVisitReclaim] = useState("");
  const [newVisitVisited, setNewVisitVisited] = useState("Visited");
  const [newVisitNotCompleted, setNewVisitNotCompleted] = useState("No");
  const [newVisitSymptomCx, setNewVisitSymptomCx] = useState("");
  const [newVisitDiagnosis, setNewVisitDiagnosis] = useState("");
  const [newVisitSymptomTech, setNewVisitSymptomTech] = useState("");
  const [newVisitResolution, setNewVisitResolution] = useState("");
  const [newVisitNonCompletionReason, setNewVisitNonCompletionReason] = useState("");
  const [newVisitTriageNote, setNewVisitTriageNote] = useState("");
  // "Past record from ER" (ER history backfill, migration 0408) — see addVisitLogEntry / savePartRow.
  const [newVisitPastRecord, setNewVisitPastRecord] = useState(false);
  const [partPastRecord, setPartPastRecord] = useState(false);
  const [newVisitSchedNotes, setNewVisitSchedNotes] = useState("");
  const [selectedTicket, setSelectedTicket] = useState(ticketNo);
  
  // Alert message system — real Supabase-backed (ticket_alerts), not
  // localStorage, so an alert flagged for mobile can actually reach a
  // technician's phone.
  const [alertMessages, setAlertMessages] = useState<TicketAlert[]>([]);
  const [newAlertMessage, setNewAlertMessage] = useState("");
  const [newAlertShowInternal, setNewAlertShowInternal] = useState(true);
  const [newAlertMobilePopup, setNewAlertMobilePopup] = useState(false);
  const [editingVisitId, setEditingVisitId] = useState<string | null>(null);
  const [visitFormMode, setVisitFormMode] = useState<"edit" | "view">("edit");
  const [isVisitModalOpen, setIsVisitModalOpen] = useState(false);
  // ServicePower Running Notes modal (next to Add Visit).
  const [isRunningNotesOpen, setIsRunningNotesOpen] = useState(false);
  const [runningNotes, setRunningNotes] = useState<Array<{
    date: string; body: string; addedBy: string; isInternal: boolean;
  }>>([]);
  const [runningNotesLoading, setRunningNotesLoading] = useState(false);
  const [runningNotesError, setRunningNotesError] = useState<string | null>(null);
  const [newRunningNote, setNewRunningNote] = useState("");
  const [newRunningNoteVisibility, setNewRunningNoteVisibility] = useState<"internal" | "external">("internal");
  const [postingRunningNote, setPostingRunningNote] = useState(false);
  const [runningNotePostError, setRunningNotePostError] = useState<string | null>(null);
  // NSA Estimates panel — NSA has no equivalent AHS UI to extend (unlike
  // Running Notes/SP), so this is a standalone panel just for NSA tickets.
  const [nsaEstimates, setNsaEstimates] = useState<Array<{
    estimateID: number;
    submissionStatusCode: string;
    processedStatusCode: string;
    totalAmount: number;
    lines: Array<{ coverageTypeCode: string; amount: number }>;
  }>>([]);
  const [nsaEstimatesLoading, setNsaEstimatesLoading] = useState(false);
  const [nsaEstimatesError, setNsaEstimatesError] = useState<string | null>(null);
  const [viewingVisitEntry, setViewingVisitEntry] = useState<VisitLogEntry | null>(null);
  const [isPartModalOpen, setIsPartModalOpen] = useState(false);
  const [viewingPartEntry, setViewingPartEntry] = useState<PartTransactionRow | null>(null);
  const [isPartListModalOpen, setIsPartListModalOpen] = useState(false);
  // Per-row "Send" on the Part Transaction table — a free-text drop-ship
  // request (e.g. "please ship this backordered part to our office")
  // composed from the row's PO#/Part# plus the ticket branch's address
  // (defaultShipTo, already computed for the Marcone modal above), edited
  // and previewed before it actually goes out via the company's connected
  // Gmail account (see /api/gmail?action=send-dropship-request).
  // Usually one row, but a checkbox beside each row's Send button lets HR
  // select several parts on the SAME PO and bulk them into one email
  // (distributors often want one message listing every backordered part
  // for a PO rather than a separate email per part).
  const [dropshipRows, setDropshipRows] = useState<PartTransactionRow[]>([]);
  const [dropshipSelectedIds, setDropshipSelectedIds] = useState<Set<string>>(new Set());
  // Recent recipients (company-wide, see migration 0169) — lets HR pick a
  // distributor they've sent to before instead of retyping it every time.
  const [dropshipRecent, setDropshipRecent] = useState<DropshipRecipient[]>([]);
  const [dropshipRecentError, setDropshipRecentError] = useState<string | null>(null);
  const [dropshipTo, setDropshipTo] = useState("");
  // CC is a set of confirmed "chips" (Enter/comma/blur commits the text
  // box's current contents as one) rather than one free-typed string —
  // avoids ambiguity over what counts as a separator between addresses.
  const [dropshipCc, setDropshipCc] = useState<string[]>([]);
  const [dropshipCcInput, setDropshipCcInput] = useState("");
  const [dropshipSubject, setDropshipSubject] = useState("");
  const [dropshipBody, setDropshipBody] = useState("");
  const [dropshipSending, setDropshipSending] = useState(false);
  const [dropshipError, setDropshipError] = useState<string | null>(null);
  const [dropshipSent, setDropshipSent] = useState(false);
  // Gmail connection status shown right in the Part Transaction toolbar —
  // previously only visible/manageable from the Accounting Dashboard, which
  // meant whoever needed to use "Send" here had no way to tell (or fix)
  // whether it would actually work without navigating away first.
  const [gmailStatus, setGmailStatus] = useState<GmailConnectionStatus | null>(null);
  const [gmailStatusLoading, setGmailStatusLoading] = useState(false);
  const [gmailConnecting, setGmailConnecting] = useState(false);
  const [gmailDisconnecting, setGmailDisconnecting] = useState(false);
  // Which deleted-part audit entry (by entry.id) currently has its full
  // before-deletion snapshot expanded in the Part Transaction Log modal.
  const [expandedDeletedPartLogId, setExpandedDeletedPartLogId] = useState<string | null>(null);
  const currentEditor = currentUserEmail ?? "Current User";
  const [auditEntries, setAuditEntries] = useState<AuditLogEntry[]>([]);
  const [auditEntriesLoaded, setAuditEntriesLoaded] = useState(false);
  // Caller's Supabase profile id (for stamping ticket_audit_log.changed_by)
  // and a profile-id -> display-name map (for rendering changed_by back to
  // a readable name in the Change Log, since the column stores a UUID).
  const [myProfileId, setMyProfileId] = useState<string | null>(null);
  const [profileNameById, setProfileNameById] = useState<Record<string, string>>({});
  // Real Supabase ticket UUID (tickets.id) — not part of the mapped
  // TicketData shape, but needed to scope shared audit-log reads/writes
  // (ticket_audit_log.ticket_id) to this ticket. Declared here (rather than
  // alongside ticketData below) since effects earlier in this component
  // already depend on it.
  const [ticketDbId, setTicketDbId] = useState<string | null>(null);
  const [visitLogEntries, setVisitLogEntries] = useState<VisitLogEntry[]>([]);
  const [visitsLoaded, setVisitsLoaded] = useState(false);
  // Visit History cards: the latest visit is expanded by default, every
  // older one starts collapsed (header row only). This set holds ids whose
  // expanded state has been manually flipped AWAY from that default — so
  // isVisitExpanded below XORs membership against "is this the latest
  // visit", rather than storing expanded/collapsed directly. That means the
  // default (latest = open) always recomputes live off current data instead
  // of needing to be seeded once when visitLogEntries first loads (which
  // happens asynchronously) or re-seeded whenever a new visit is added.
  const [visitExpandOverrides, setVisitExpandOverrides] = useState<Set<string>>(new Set());
  const toggleVisitExpanded = (id: string) => {
    setVisitExpandOverrides((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };
  const [partRows, setPartRows] = useState<PartTransactionRow[]>([]);
  const [partRowsLoaded, setPartRowsLoaded] = useState(false);
  // Marcone Parts Order modal state — pre-filtered Marcone parts and the
  // pre-fetched address book. The modal owns its own form state; this only
  // gates open/closed + which parts to seed it with.
  const [marconeModal, setMarconeModal] = useState<{ open: boolean; parts: PartTransactionRow[] }>({ open: false, parts: [] });
  // Encompass shares the exact same modal component (its UI was never
  // Marcone-specific) — separate state since the two can each hold
  // different in-flight selections independently.
  const [encompassModal, setEncompassModal] = useState<{ open: boolean; parts: PartTransactionRow[] }>({ open: false, parts: [] });
  // Truck Stock batch modal — opens from the new Truck Stock button next
  // to Submit POs. Lets the user fulfill Need PO parts from an in-house
  // branch with one confirmation, instead of placing distributor POs.
  const [truckStockModal, setTruckStockModal] = useState<{ open: boolean; parts: PartTransactionRow[] }>({ open: false, parts: [] });
  // "Parts on a cancelled ticket" window — a snapshot of the parts taken when it opens.
  const [cancelPartsReview, setCancelPartsReview] = useState<{ open: boolean; parts: CancelledPartRow[]; settledCount: number; justCancelled: boolean }>(
    { open: false, parts: [], settledCount: 0, justCancelled: false },
  );
  const [partAddressBook, setPartAddressBook] = useState<AddressBookEntry[]>([]);
  const [defaultShipTo, setDefaultShipTo] = useState<ShipToAddress>({
    name: "", street1: "", street2: "", city: "", state: "", zip: "", phone: "", email: "",
  });
  // Claim Transaction rows — lives in component state for now; persistence
  // can land later. One row per claim submission (Visit Log linkage,
  // claim # + status, fee columns, payment, etc).
  interface ClaimTransactionRow {
    id: string;
    claimTo: string;
    visitLogId: string;
    claimNo: string;
    claimDate: string;
    claimStatus: string;
    laborFee: string;
    partFee: string;
    diagnoseFee: string;
    shippingFee: string;
    extraMileFee: string;
    otherFee: string;
    taxFee: string;
    totalFee: string;
    paymentMethod: string;
    mileage: string;
    ccLast4: string;
    note: string;
  }
  const [claimRows, setClaimRows] = useState<ClaimTransactionRow[]>([]);
  const [claimNote, setClaimNote] = useState("");
  // Inline draft for adding a NEW claim transaction (mirrors partDraft pattern).
  // Filled by the editable two-row block at the top of the Claim table; on
  // Save the draft is appended to claimRows and reset.
  const createEmptyClaimDraft = (): Omit<ClaimTransactionRow, "id"> => ({
    claimTo: "",
    visitLogId: "",
    claimNo: "",
    claimDate: "",
    claimStatus: "",
    laborFee: "",
    partFee: "",
    diagnoseFee: "",
    shippingFee: "",
    extraMileFee: "",
    otherFee: "",
    taxFee: "",
    totalFee: "",
    paymentMethod: "",
    mileage: "",
    ccLast4: "",
    note: "",
  });
  const [claimDraft, setClaimDraft] = useState<Omit<ClaimTransactionRow, "id">>(createEmptyClaimDraft);
  const [editingClaimId, setEditingClaimId] = useState<string | null>(null);
  // All company tickets (for the Related Tickets matcher on the tracking tab).
  const [allCompanyTickets, setAllCompanyTickets] = useState<any[]>([]);

  // Load all company tickets once so we can find related ones.
  useEffect(() => {
    if (!authReady) return;
    let cancelled = false;
    sbGetCompanyTickets()
      .then((rows) => { if (!cancelled) setAllCompanyTickets(rows as any[]); })
      .catch((err) => { console.error("Failed to load company tickets:", err); });
    return () => { cancelled = true; };
  }, [authReady]);
  const [editingPartId, setEditingPartId] = useState<string | null>(null);
  // Per-row edits that haven't been saved yet. Keyed by part row id. The
  // saved rows are always rendered as input cells (no separate "edit"
  // mode); changes the user types go into rowEdits[row.id] and stay
  // pending until they click the global Update button (next to Submit
  // POs). Empty patches are cleaned up so we never persist a no-op.
  const [rowEdits, setRowEdits] = useState<Record<string, Partial<PartTransactionRow>>>({});
  const [rowEditsSaving, setRowEditsSaving] = useState(false);
  const [partDraft, setPartDraft] = useState<PartTransactionDraft>(createEmptyPartDraft());
  // Marcone /parts/lookup state for the inline Add row's "Lookup" button.
  const [marconeLookupBusy, setMarconeLookupBusy] = useState(false);
  const [marconeLookupMsg, setMarconeLookupMsg] = useState<{ kind: "ok" | "err"; text: string } | null>(null);
  // Last successful Lookup — enables the magnifying glass (Part Info popup) for that part.
  const [partInfoLookup, setPartInfoLookup] = useState<
    { partNumber: string; vendor: PartInfoVendor; marcone?: MarconePartInfo; encompass?: EncompassPartInfo } | null
  >(null);
  const [partInfoOpen, setPartInfoOpen] = useState(false);
  // 🔍 on a saved part row: Part Info for that row's part number (looks it up itself).
  const [rowPartInfo, setRowPartInfo] = useState<{ partNumber: string; vendor: PartInfoVendor } | null>(null);
  // Which Part No the draft's current partDesc/partPrice/coreValue actually
  // belong to — either the last part a Lookup was run for, or (when editing
  // an existing row) that row's own saved part number. Lets handleMarconeLookup
  // tell "re-checking the same part, don't clobber what's there" apart from
  // "user typed a different Part No, this stale data is from the last part
  // and must be replaced" — see handleMarconeLookup's guard below.
  const lastMarconeFillPartNoRef = React.useRef<string | null>(null);
  // Paired with the ref above: which Part Dist. that fill actually came
  // from. Part No alone isn't enough — switching Part Dist. (e.g. Encompass
  // -> Marcone) for the SAME part number must still be treated as stale and
  // replaced, since the on-screen price/description belong to the OLD
  // distributor's answer, not the one about to be looked up.
  const lastMarconeFillDistRef = React.useRef<string | null>(null);
  // The last Lookup's stock answer, for the Part No + Part Dist. it was run
  // for. Add / Save writes "No stock at <vendor> (MM/DD)" into the row's Note
  // when it was out of stock — the Lookup banner itself is gone once the form
  // clears, so without this the saved part never shows it.
  const lastLookupStockRef = React.useRef<{ partNo: string; partDist: string; vendor: string; inStock: boolean } | null>(null);
  // ServicePower status sending
  const [spStatus, setSpStatus] = useState("");
  const [spStatusSending, setSpStatusSending] = useState(false);

  // ServicePower call-info sync (pull Call Service Information by call/ticket number)
  const [spCallSyncing, setSpCallSyncing] = useState(false);
  const [spCallSyncMsg, setSpCallSyncMsg] = useState<string | null>(null);
  const autoSyncedRef = React.useRef<string | null>(null);

  // Distance (miles) from the office location to this ticket's address.
  const [officeDistanceMiles, setOfficeDistanceMiles] = useState<number | null>(null);

  // Company-wide map provider (see migration 0050) — set from /m/admin.
  // This page has no embedded map, but the mileage figure below still goes
  // through Google's Distance Matrix (real driving miles) in Google mode,
  // or straight-line distance via Geoapify geocoding in Leaflet mode.
  const [mapProvider, setMapProvider] = useState<MapProvider | null>(null);
  useEffect(() => {
    let cancelled = false;
    getCompanyMapProvider().then((p) => { if (!cancelled) setMapProvider(p); });
    return () => { cancelled = true; };
  }, []);

  // Edit mode state for customer information
  const [isEditingCustomerInfo, setIsEditingCustomerInfo] = useState(false);
  const [editedCustomerInfo, setEditedCustomerInfo] = useState<Partial<TicketData>>({});
  // Edit mode state for problem description
  const [isEditingProblem, setIsEditingProblem] = useState(false);
  const [editedProblem, setEditedProblem] = useState("");

  // Edit mode state for product information
  const [isEditingProductInfo, setIsEditingProductInfo] = useState(false);
  const [editedProductInfo, setEditedProductInfo] = useState<Partial<TicketData>>({});

  // Per-model reference links (Exploded View / Service Bulletin / Tech Data
  // Sheet), each supporting multiple URLs. Shared across every ticket
  // carrying the same model number. Loaded from Supabase whenever the
  // ticket's model changes.
  const [modelResources, setModelResources] = useState<{
    explodedViewUrls: string[];
    serviceBulletinUrls: string[];
    techDataSheetUrls: string[];
  }>({ explodedViewUrls: [], serviceBulletinUrls: [], techDataSheetUrls: [] });
  const [modelResourceModal, setModelResourceModal] = useState<
    | null
    | { kind: "exploded" | "bulletin" | "techDataSheet"; values: string[] }
  >(null);
  const [modelResourceSaving, setModelResourceSaving] = useState(false);

  // Part suggestions for the Add Part row — past COMPLETED tickets sharing
  // this model number or a similar-sounding problem description. Loaded
  // once the ticket's model/problem description are known; re-runs if
  // either changes (e.g. after editing Product Information).
  const [partSuggestions, setPartSuggestions] = useState<PartSuggestion[]>([]);
  // "Suggested (from past tickets)" chips start collapsed.
  const [partSuggestionsOpen, setPartSuggestionsOpen] = useState(false);
  const [partSuggestionsLoading, setPartSuggestionsLoading] = useState(false);

  // Edit mode state for schedule information
  const [isEditingScheduleInfo, setIsEditingScheduleInfo] = useState(false);
  const [editedScheduleInfo, setEditedScheduleInfo] = useState<Partial<TicketData>>({});

  // Inline edit state for the Redo Ticket # input on the Visit Log
  // sidebar. Persists to tickets.original_ticket_no via the same
  // updateTicketFields path used by the Product Info edit form. Stored
  // separately from the Product Info draft so a quick redo-number edit
  // doesn't force the user into the full product-info modal.
  const [editingRedoTicket, setEditingRedoTicket] = useState(false);
  const [redoTicketDraft, setRedoTicketDraft] = useState("");
  const [savingRedoTicket, setSavingRedoTicket] = useState(false);

  // Resolve the caller's Supabase profile id once auth is ready — needed to
  // stamp ticket_audit_log.changed_by on entries this browser writes.
  useEffect(() => {
    if (!authReady || !uid) return;
    let cancelled = false;
    (async () => {
      try {
        const { getMyProfileId } = await import("@/lib/supabase/users");
        const id = await getMyProfileId(uid);
        if (!cancelled) setMyProfileId(id);
      } catch (err) {
        console.error("Failed to resolve profile id for audit log:", err);
      }
    })();
    return () => { cancelled = true; };
  }, [authReady, uid]);

  // Company roster for resolving ticket_audit_log.changed_by (a profile
  // UUID) back to a readable name in the Change Log.
  useEffect(() => {
    if (!authReady) return;
    let cancelled = false;
    (async () => {
      try {
        const { getCompanyUsers } = await import("@/lib/supabase/users");
        const rows = await getCompanyUsers();
        if (cancelled) return;
        const map: Record<string, string> = {};
        rows.forEach((p: any) => { map[p.id] = p.display_name || p.email || p.id; });
        setProfileNameById(map);
      } catch (err) {
        console.error("Failed to load profiles for audit log display:", err);
      }
    })();
    return () => { cancelled = true; };
  }, [authReady]);

  // Merge in the shared (Supabase) audit trail for this ticket, so edits
  // made from any device show up in the Change Log here too — not just the
  // entries this specific browser wrote to localStorage.
  useEffect(() => {
    if (!ticketDbId) return;
    let cancelled = false;
    (async () => {
      try {
        const { getTicketAuditLog } = await import("@/lib/supabase/tickets");
        const rows = await getTicketAuditLog({ ticketId: ticketDbId });
        if (cancelled) return;
        const mapped: AuditLogEntry[] = rows.map((r) => ({
          id: r.id,
          timestamp: r.createdAt,
          by: (r.changedBy && profileNameById[r.changedBy]) || r.changedBy || "Unknown",
          action: r.action,
          field: r.field,
          before: r.beforeValue ?? "—",
          after: r.afterValue ?? "—",
        }));
        setAuditEntries((prev) => {
          // Drop any prior entry that represents the same event as one of
          // the Supabase rows (e.g. this browser's own optimistic echo of an
          // edit it just made) — the Supabase copy replaces it rather than
          // sitting alongside it.
          const withoutDupes = prev.filter((e) => !mapped.some((m) => isSameAuditEvent(e, m)));
          const merged = [...withoutDupes, ...mapped];
          return merged.sort((a, b) => b.timestamp.localeCompare(a.timestamp));
        });
      } catch (err) {
        console.error("Failed to load shared ticket audit log:", err);
      }
    })();
    return () => { cancelled = true; };
  }, [ticketDbId, profileNameById]);

  useEffect(() => {
    // Load audit entries from localStorage
    setAuditEntries(loadAuditEntries(ticketNo));
    setAuditEntriesLoaded(true);

    // Reset loaded flags when ticket changes
    setVisitsLoaded(false);
    setPartRowsLoaded(false);

    // Load visits from Supabase (falls back to empty if none)
    sbGetTicketVisits(ticketNo)
      .then((visits) => {
        setVisitLogEntries(visits as any);
        setVisitsLoaded(true);
      })
      .catch((err) => {
        console.error("Failed to load visits:", err);
        setVisitLogEntries([]);
        setVisitsLoaded(true);
      });
    
    // Practice ticket (Guides): sample parts, kept on screen only.
    if (ticketNo === PRACTICE_TICKET_NO) {
      setPartRows(PRACTICE_PARTS);
      setPartRowsLoaded(true);
    } else
    // Load parts from Supabase
    sbGetTicketParts(ticketNo)
      .then((parts) => {
        setPartRows(parts as any);
        setPartRowsLoaded(true);
      })
      .catch((err) => {
        console.error("Failed to load parts:", err);
        setPartRows([]);
        setPartRowsLoaded(true);
      });

    // Load saved Part Pickup Addresses + branch locations so the Marcone
    // Parts Order modal's Address dropdown is populated without an extra
    // round-trip when the user clicks Submit POs. Best-effort — if either
    // call fails we just open the modal with a minimal address book.
    Promise.all([
      getPartAddresses().catch(() => []),
      getLocations().catch(() => []),
    ]).then(([addrs, locs]) => {
      const book: AddressBookEntry[] = [];
      for (const loc of locs) {
        book.push({
          id: `branch:${loc.id}`,
          label: `${loc.location} — ${[loc.address1, loc.city, loc.state].filter(Boolean).join(", ")}`,
          shipTo: {
            name: loc.location,
            street1: loc.address1 || "",
            street2: loc.address2 || "",
            city: loc.city || "",
            state: loc.state || "",
            zip: loc.zipCode || "",
            phone: loc.phoneNo || "",
            email: loc.email || "",
          },
        });
      }
      for (const a of addrs) {
        book.push({
          id: `part:${a.id}`,
          label: `${a.name} — ${[a.address1, a.city, a.state].filter(Boolean).join(", ")}`,
          shipTo: {
            name: a.name,
            street1: a.address1 || "",
            street2: a.address2 || "",
            city: a.city || "",
            state: a.state || "",
            zip: a.zipCode || "",
            phone: "",
            email: "",
          },
        });
      }
      setPartAddressBook(book);
    });
    
    setEditingPartId(null);
    setPartDraft(createEmptyPartDraft());
    setIsEditingCustomerInfo(false);
    setEditedCustomerInfo({});
    setIsEditingProductInfo(false);
    setEditedProductInfo({});
  }, [ticketNo, authReady]);

  useEffect(() => {
    // Only save audit entries after they've been loaded
    if (!auditEntriesLoaded) return;
    saveAuditEntries(ticketNo, auditEntries);
  }, [auditEntries, ticketNo, auditEntriesLoaded]);

  useEffect(() => {
    // Visits are persisted directly to Supabase in addVisitLogEntry now.
    // This effect intentionally does nothing (kept to preserve hook order).
    if (!visitsLoaded) return;
  }, [ticketNo, visitLogEntries, visitsLoaded]);

  useEffect(() => {
    // Parts are persisted directly to Supabase in savePartRow/deletePart now.
    // This effect intentionally does nothing (kept to preserve hook order).
    if (!partRowsLoaded) return;
  }, [partRows, partRowsLoaded, ticketNo]);

  useEffect(() => {
    // Listen for ticket data changes from Work Planner or other sources
    const handleStorageChange = (e: StorageEvent) => {
      if (e.key === "ahs:tickets:data" || e.key === null) {
        // Reload visits and parts from centralized ticket when data changes (cross-tab)
        const ticket = getTicketByNumber(ticketNo);
        if (ticket) {
          // Don't update loaded flags - just update the data
          // The save useEffect will skip because loaded flags are already true
          setVisitLogEntries(ticket?.visits || []);
          setPartRows(ticket?.parts || []);
        }
      }
    };
    
    // Listen for custom event from same-page updates (like Work Planner drag/drop)
    const handleCustomUpdate = (e: Event) => {
      const customEvent = e as CustomEvent<{ ticketNo: string }>;
      if (customEvent.detail.ticketNo === ticketNo) {
        // Reload visits and parts from centralized ticket  
        const ticket = getTicketByNumber(ticketNo);
        if (ticket) {
          // Don't update loaded flags - just update the data
          setVisitLogEntries(ticket?.visits || []);
          setPartRows(ticket?.parts || []);
          
          // Also reload audit entries
          setAuditEntries(loadAuditEntries(ticketNo));
        }
      }
    };
    
    window.addEventListener("storage", handleStorageChange);
    window.addEventListener("ticket-data-updated", handleCustomUpdate);
    return () => {
      window.removeEventListener("storage", handleStorageChange);
      window.removeEventListener("ticket-data-updated", handleCustomUpdate);
    };
  }, [ticketNo]);

  const appendAuditEntry = (entry: Omit<AuditLogEntry, "id" | "timestamp">) => {
    setAuditEntries((entries) => [createAuditEntry(entry), ...entries]);

    // Write through to the shared Supabase audit trail so this change shows
    // up in the Change Log from any device, not just this browser's
    // localStorage. Best-effort — the local entry above already renders
    // instantly for this session regardless of how this turns out.
    if (ticketDbId) {
      (async () => {
        try {
          const { logTicketAuditEntry } = await import("@/lib/supabase/tickets");
          await logTicketAuditEntry({
            ticketId: ticketDbId,
            action: entry.action,
            field: entry.field,
            beforeValue: entry.before,
            afterValue: entry.after,
            changedBy: myProfileId,
          });
        } catch (err) {
          console.error("Failed to write shared audit log entry:", err);
        }
      })();
    }
  };

  const canFlagMisdiagnosed = canManageMisdiagnosed(currentUserRole, currentUserExtraRoles);

  const toggleMisdiagnosed = async () => {
    if (!ticket || !canFlagMisdiagnosed) return;
    const next = !ticket.misdiagnosed;
    const confirmed = confirm(
      next
        ? "Are you sure you want to flag this ticket as misdiagnosed?"
        : "Are you sure you want to remove the misdiagnosed flag from this ticket?"
    );
    if (!confirmed) return;
    setTicketData((prev) => (prev ? { ...prev, misdiagnosed: next } : prev));
    try {
      await sbUpdateTicketMisdiagnosed(ticketNo, next);
    } catch (err) {
      console.error("Failed to update misdiagnosed flag:", err);
      setTicketData((prev) => (prev ? { ...prev, misdiagnosed: !next } : prev));
      alert(`Failed to update misdiagnosed flag: ${err instanceof Error ? err.message : "Unknown error"}`);
      return;
    }
    appendAuditEntry({
      by: currentEditor,
      action: next ? "Flagged as misdiagnosed" : "Unflagged as misdiagnosed",
      field: "Misdiagnosed",
      before: next ? "No" : "Yes",
      after: next ? "Yes" : "No",
    });
  };

  // Self-heal: the ticket's status should always mirror the latest visit's
  // repair status. That invariant used to get silently broken by editing an
  // older, not-yet-locked visit (see isLatestVisit above) — tickets that
  // already drifted out of sync stay wrong forever otherwise, since nothing
  // else re-checks this after the fact. Runs once visits have actually
  // loaded, and only writes when there's a real mismatch to fix.
  useEffect(() => {
    if (!ticket || !visitsLoaded || !ticketDbId || visitLogEntries.length === 0) return;
    const latest = visitLogEntries[0];
    const latestStatus = latest.repairStatus?.trim();
    if (!latestStatus || latestStatus === ticket.status) return;
    const staleStatus = ticket.status;
    // CL-Claimed / CL-Data-Closed are set on the ticket itself (Pre-Claim,
    // Sync Status, Claim List) — never on a visit, whose status still says
    // e.g. CL-Ready to Complete. Opening a claimed ticket used to knock it
    // back to that (26001513643DF, Paid and data-closed, went back to Ready
    // to Complete when opened — 72 times since July). CL-Cancelled too, when
    // it's set on the ticket (Import Bulk Tickets): 26001610215DF, cancelled
    // by the 10/30 import, went back to OP-Reschedule Follow up when opened.
    // Only a visit logged after the status was set moves it; the time is
    // read fresh, since this page may have just set the status itself.
    const isTicketSetStatus = (s: string | undefined) => /^cl-(claimed|data[- ]closed|cancelled)$/i.test(String(s ?? "").trim());
    (async () => {
      try {
        if (isTicketSetStatus(staleStatus)) {
          const fresh = await sbGetTicketByNumber(ticketNo).catch(() => null);
          const visitLoggedAt = Date.parse(latest.timestamp || "");
          const statusSetAt = Date.parse(fresh?.statusChangedAt || "");
          if (!fresh || (isTicketSetStatus(fresh.status) && !(visitLoggedAt > statusSetAt))) return;
        }
        await sbUpdateTicketStatus(ticketNo, latestStatus);
        setTicketData((prev) => (prev ? { ...prev, status: latestStatus } : prev));
        appendAuditEntry({
          by: "System",
          action: "Resynced ticket status from latest visit",
          field: "status",
          before: staleStatus,
          after: latestStatus,
        });
      } catch (err) {
        console.error("Failed to resync ticket status from latest visit:", err);
      }
    })();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [visitsLoaded, visitLogEntries, ticketDbId]);

  const handleSendSpStatus = async () => {
    if (!spStatus) {
      alert("Please select a status to send to ServicePower.");
      return;
    }

    setSpStatusSending(true);
    try {
      // Record the status change to the ticket's audit trail.
      appendAuditEntry({
        by: currentEditor,
        action: "Sent SP Status",
        field: "ServicePower Status",
        before: ticket?.callStatus || "—",
        after: spStatus,
      });

      // Reflect the sent status on the ticket's call status locally / in Supabase.
      await sbUpdateTicketStatus(ticketNo, spStatus).catch((e) =>
        console.warn("SP status sync skipped:", e)
      );

      alert(`ServicePower status "${spStatus}" sent.`);
      setSpStatus("");
    } catch (err) {
      console.error("Failed to send SP status:", err);
      alert(`Failed to send SP status: ${err instanceof Error ? err.message : "Unknown error"}`);
    } finally {
      setSpStatusSending(false);
    }
  };

  // Pull Call Service Information from ServicePower using the ticket number as
  // the call number. Maps the returned CallInfo block into the displayed fields.
  const handleSyncCallInfo = async (silent = false) => {
    setSpCallSyncing(true);
    if (!silent) setSpCallSyncMsg(null);
    // eslint-disable-next-line no-console
    console.log("[SP auto-sync] starting for ticket:", ticketNo);
    try {
      const { fetchServicePowerCalls } = await import("@/lib/servicePowerSync");
      const result = await fetchServicePowerCalls({ callNo: ticketNo });
      // eslint-disable-next-line no-console
      console.log("[SP auto-sync] response:", {
        success: result.success,
        callsCount: (result.calls || []).length,
        error: result.error,
        rawXmlSnippet: String(result.rawXml || "").slice(0, 600),
      });
      if (!result.success) {
        const msg = typeof result.error === "string"
          ? result.error
          : result.error?.description || result.error?.message || "Lookup failed";
        if (!silent) setSpCallSyncMsg(`ServicePower lookup failed: ${msg}`);
        return;
      }
      const call = (result.calls || []).find(
        (c: any) => String(c?.callNumber ?? "").trim() === ticketNo.trim()
      ) || (result.calls || [])[0];
      if (!call) {
        if (!silent) setSpCallSyncMsg("No matching call found in ServicePower for this ticket number.");
        return;
      }

      const product = call.product || {};
      const mfgSourceMap: Record<string, string> = {
        I565: "SQUARE TRADE", I455: "ASSURANT SOLUTIONS", B100: "CENTRICITY",
        I404: "GE", I406: "GE", I402: "GE",
      };
      const mfgCode = String(call.mfgId ?? "").trim().toUpperCase();
      const mfgName = String(call.mfgName ?? "").trim();
      // Prefer the friendly source name SP returned; fall back to our code map;
      // last resort is the raw MfgId code.
      const source = (mfgName || mfgSourceMap[mfgCode] || mfgCode || "").toUpperCase();

      // Raw warranty as ServicePower sent it (could be a code like "SC"/"IW"
      // or a full text label like "Service Contract").
      const rawWarrantyValue = String(call.warrantyType ?? "").trim();
      const rawWarrantyUpper = rawWarrantyValue.toUpperCase();
      const wtypeMap: Record<string, string> = {
        SC: "Service Contract", IW: "In warranty", OW: "Out of warranty", OOW: "Out of warranty",
      };
      const rawWarranty = wtypeMap[rawWarrantyUpper] || rawWarrantyValue || "";

      // ServicePower exposes a "Warranty Info" label at the product level too.
      // The parser tries several tag names; fall back to grepping the raw XML.
      const productWarrantyInfo = String((product as any).warrantyInfo ?? "").trim();
      const productXmlBlob = String((product as any).rawXml ?? "");
      const xmlHasServiceContract = /service\s*contract/i.test(productXmlBlob);

      // The badge next to "Warranty Type" mirrors ServicePower's Product
      // Details > Warranty Info verbatim. Detect "Service Contract" from any
      // signal SP exposes:
      const hasServiceContract =
        rawWarrantyUpper === "SC" ||
        /service\s*contract/i.test(rawWarrantyValue) ||
        /service\s*contract/i.test(String(rawWarranty)) ||
        /service\s*contract/i.test(productWarrantyInfo) ||
        Boolean(String(product.serviceContractNumber ?? "").trim()) ||
        Boolean(String(product.serviceContractExpireDate ?? "").trim()) ||
        xmlHasServiceContract;

      const warrantyInfoBadge = hasServiceContract
        ? "SERVICE CONTRACT"
        : (productWarrantyInfo || rawWarranty || "").toUpperCase();

      // Diagnostic: surface the raw SP fields so we can see why the badge
      // resolves the way it does. Safe to keep — only logs in the user's own
      // browser console.
      console.log("[SP auto-sync]", {
        callNumber: call.callNumber,
        mfgId: call.mfgId,
        mfgName: call.mfgName,
        resolvedSource: source,
        warrantyTypeRaw: call.warrantyType,
        warrantyTypeMapped: rawWarranty,
        productWarrantyInfo,
        serviceContractNumber: product.serviceContractNumber,
        serviceContractExpireDate: product.serviceContractExpireDate,
        xmlHasServiceContract,
        hasServiceContract,
        warrantyInfoBadge,
        productXmlSnippet: productXmlBlob.slice(0, 500),
        callXmlSnippet: String(call.callRawXml || "").slice(0, 800),
      });

      // Account No for any ServicePower-sourced ticket is the servicer
      // account we authenticated as (the credential used to call the SOAP
      // API), NOT the manufacturer-supplied source label. Pull it from the
      // configured env var first; fall back to whatever SP echoed back.
      const configuredAcct =
        (import.meta as any).env?.VITE_SERVICEPOWER_SERVICER_ACCOUNT ||
        (import.meta as any).env?.VITE_SERVICEPOWER_USER_ID ||
        "";
      const accountNo = configuredAcct || call.servicerAccount || "";

      // Customer phone refresh: pull straight from the SP consumer block so
      // General Information and Service Tracking always show what SP has on
      // file right now. SP returns "0" / blank for missing numbers — strip
      // those. Phone1 is home, Phone2/CellPhone is the secondary number.
      const cleanSpPhone = (v: any) => {
        const s = String(v ?? "").trim();
        return s === "0" || s === "" ? "" : s;
      };
      const consumer = call.consumer || {};
      const spHomePhone = cleanSpPhone(consumer.phone1);
      const spCellPhone = cleanSpPhone(consumer.phone2) || cleanSpPhone(consumer.cellPhone);

      // If a user previously edited the customer info via "Edit Customer
      // Info" form, lock the entire customer record from auto-sync overwrite.
      // The flag protects name, address, phones, email, etc. — anything they
      // changed stays.
      let customerLocked = false;
      try {
        const { supabase } = await import("@/lib/supabase/client");
        const { data: ticketRow } = await supabase
          .from("tickets")
          .select("customer_id")
          .eq("ticket_no", ticketNo)
          .maybeSingle();
        if (ticketRow?.customer_id) {
          const { data: customerRow } = await supabase
            .from("customers")
            .select("edited_by_user")
            .eq("id", ticketRow.customer_id)
            .maybeSingle();
          customerLocked = Boolean((customerRow as any)?.edited_by_user);
        }
      } catch (e) {
        console.warn("[SP auto-sync] customer lock check skipped:", e);
      }
      const phoneEditedByUser = customerLocked;

      setTicketData((prev) => {
        if (!prev) return prev;
        return {
          ...prev,
          accountNo: accountNo || prev.accountNo,
          manufactureId: mfgCode || prev.manufactureId,
          callNo: call.callNumber || ticketNo,
          ticketSource: source || prev.ticketSource,
          callType: rawWarranty || prev.callType,
          serviceType: call.serviceType || prev.serviceType,
          callStatus: call.callStatus || prev.callStatus,
          postingDate: formatSpDate(call.callCreatedOn) || prev.postingDate,
          repeatCall: /^y/i.test(String(call.repeatCall || "")) ? "YES" : "NO",
          contractNo: product.serviceContractNumber || prev.contractNo,
          copay: product.copayAmount ?? prev.copay,
          poNumber: product.poNumber || prev.poNumber,
          poAmount: product.poAmount ?? prev.poAmount,
          authNo: call.authNo || prev.authNo,
          observationNotes: call.problemDesc || prev.observationNotes,
          serviceContract: warrantyInfoBadge || prev.serviceContract,
          // Trust SP for phone numbers UNLESS a user already edited them.
          // Their saved value wins; otherwise we sync from the live call so
          // General Info and Service Tracking match what SP currently has.
          homePhone: phoneEditedByUser ? prev.homePhone : (spHomePhone || prev.homePhone),
          cellPhone: phoneEditedByUser ? prev.cellPhone : (spCellPhone || prev.cellPhone),
        };
      });

      // Persist the refreshed phones to Supabase so the next page load doesn't
      // revert to a stale number. Skip when a user has manually edited.
      if (!phoneEditedByUser && (spHomePhone || spCellPhone)) {
        try {
          const { updateTicketCustomer } = await import("@/lib/supabase/tickets");
          await updateTicketCustomer(
            ticketNo,
            {
              phone: spHomePhone || undefined,
              secondPhone: spCellPhone || undefined,
            },
            { markEdited: false },
          );
        } catch (e) {
          console.warn("[SP auto-sync] customer phone save skipped:", e);
        }
      }
      setSpCallSyncMsg("Call Service Information synced from ServicePower.");
    } catch (err) {
      if (!silent) setSpCallSyncMsg(
        `Failed to sync: ${err instanceof Error ? err.message : String(err)}`
      );
    } finally {
      setSpCallSyncing(false);
    }
  };

  const partAuditEntries = useMemo(
    () => auditEntries.filter((entry) => entry.field === "Part Transaction"),
    [auditEntries],
  );
  // deletePartRow already logs a full before-deletion snapshot (via
  // summarizePartRow) on every delete — this just surfaces those entries in
  // the Part Transaction Log modal so a deleted part (and who deleted it)
  // stays visible instead of silently vanishing once it's gone from partRows.
  const deletedPartAuditEntries = useMemo(
    () => partAuditEntries.filter((entry) => entry.action === "Deleted part transaction"),
    [partAuditEntries],
  );
  // Who has flagged/unflagged this ticket as misdiagnosed, most recent
  // first — shown inline next to the checkbox itself rather than folded
  // into the visit-scoped change log below, since this isn't tied to any
  // one visit.
  const misdiagnosedAuditEntries = useMemo(
    () => auditEntries.filter((entry) => entry.field === "Misdiagnosed"),
    [auditEntries],
  );
  // Scoped to "Visit Log" entries; further narrowed to one specific visit
  // (via visitLogEntryMatchesVisitNo) at the render site, same pattern as
  // partAuditEntries below.
  const visitAuditEntries = useMemo(
    () => auditEntries.filter((entry) => entry.field === "Visit Log"),
    [auditEntries],
  );
  // Ticket-level trigger rows (status/reschedule/reassign) — these have no
  // visit reference, so they're matched to a specific visit by timing at
  // the render site (see isNearAnyTimestamp) rather than filtered here.
  const ticketLevelAuditEntries = useMemo(
    () => auditEntries.filter((entry) => TICKET_LEVEL_AUDIT_FIELDS.has(entry.field)),
    [auditEntries],
  );
  // Everything shown in a specific visit's Change Log: its own "Visit Log"
  // entries plus whichever ticket-level status/reschedule rows happened
  // right around that visit's save.
  const visitChangeLogEntries = useMemo(() => {
    if (!viewingVisitEntry) return [] as AuditLogEntry[];
    const visitSpecific = visitAuditEntries.filter((e) =>
      visitLogEntryMatchesVisitNo(e.before, viewingVisitEntry.visitNo) ||
      visitLogEntryMatchesVisitNo(e.after, viewingVisitEntry.visitNo)
    );
    const anchors = [viewingVisitEntry.timestamp, ...visitSpecific.map((e) => e.timestamp)].filter(Boolean);
    const ticketLevel = ticketLevelAuditEntries.filter((e) => isNearAnyTimestamp(e.timestamp, anchors));
    return [...visitSpecific, ...ticketLevel].sort((a, b) => b.timestamp.localeCompare(a.timestamp));
  }, [visitAuditEntries, ticketLevelAuditEntries, viewingVisitEntry]);
  const partCountLabel = useMemo(
    () => `${partRows.length} distinct record${partRows.length === 1 ? "" : "s"} found`,
    [partRows.length],
  );
  // Live, read-only readout of parts currently marked "Used" - not a
  // section of Service Performed (a tech doesn't type it in), attached
  // only to the latest visit log entry (visitLogEntries[0]) wherever that
  // visit is displayed. Parts don't reliably link to a specific visit
  // (parts.visit_id is null on every real row in production), so this is
  // ticket-wide rather than pretending to scope per visit.
  const usedPartsText = useMemo(() => {
    const used = partRows.filter((p) => p.status === "Used");
    if (used.length === 0) return "";
    return used
      .map((p) => `- ${p.partNo || "?"} — ${p.partDesc || "part"}${p.quantity ? ` (qty ${p.quantity})` : ""}`)
      .join("\n");
  }, [partRows]);

  const handleTicketChange = (newTicketNo: string) => {
    if (newTicketNo.trim()) {
      setSelectedTicket(newTicketNo);
      navigate({ to: `/ticket/${newTicketNo}` });
    }
  };

  const handleInputChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    setSelectedTicket(e.target.value);
  };

  const handleKeyPress = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === "Enter") {
      handleTicketChange(selectedTicket);
    }
  };

  // Sync selected ticket with URL parameter
  useEffect(() => {
    setSelectedTicket(ticketNo);
  }, [ticketNo]);

  // Load photo count for the Claims Readiness checklist — visible to every
  // role now, so this loads for everyone, not just Admin/Claims/BizOps.
  // Uses listTicketPhotos from Firebase Storage — non-blocking, best-effort.
  const [ticketPhotoCount, setTicketPhotoCount] = useState<number | null>(null);
  // What each photo shows (lib/photoTypes.ts) — empty strings for photos uploaded before types existed.
  const [ticketPhotoTypes, setTicketPhotoTypes] = useState<string[]>([]);
  useEffect(() => {
    if (!authReady) return;
    let cancelled = false;
    (async () => {
      try {
        const { listTicketPhotos } = await import("@/lib/firebase/storage");
        const cid = currentCompanyId || "COMP001";
        // TicketPhotos.tsx (the Attachments tab and Mobile Tech App) both
        // upload under category "service" — .../tickets/{ticketNo}/service/…
        // — not the bare ticket folder, so this has to match that same
        // subpath or listAll() finds nothing (subfolders are prefixes, not
        // items) and the checklist always reads "no photos" even when there
        // are some.
        const photos = await listTicketPhotos(cid, `${ticketNo}/service`);
        if (!cancelled) {
          setTicketPhotoCount(photos.length);
          setTicketPhotoTypes(photos.map((p) => p.photoType || ""));
        }
      } catch {
        if (!cancelled) setTicketPhotoCount(0);
      }
    })();
    return () => { cancelled = true; };
  }, [ticketNo, authReady, currentCompanyId]);

  // Load ticket from centralized system
  const [ticketData, setTicketData] = useState<TicketData | null>(null);
  // (ticketDbId is declared earlier alongside myProfileId/profileNameById —
  // effects above this point already depend on it.)

  useEffect(() => {
    // Load ticket from Supabase first; fall back to centralized/hardcoded.
    const loadTicketData = async () => {
      let centralTicket: Ticket | null = null;
      try {
        centralTicket = await sbGetTicketByNumber(ticketNo);
      } catch (err) {
        console.error("Supabase ticket load failed, falling back:", err);
      }
      if (!centralTicket) {
        centralTicket = getTicketByNumber(ticketNo) ?? null;
      }
      setTicketDbId((centralTicket as any)?._id ?? null);
      if (centralTicket) {
        // Map centralized Ticket to TicketData format
        const mapped: TicketData = {
          ticketNo: centralTicket.ticketNo,
          account: centralTicket.account || "",
          warranty: warrantyAcronym(mapServicePowerWarranty(centralTicket.warranty)),
          product: centralTicket.model,
          tat: computeTAT(centralTicket.created),
          status: centralTicket.status,
          misdiagnosed: centralTicket.misdiagnosed === "Y",
          schedule: centralTicket.schedule,
          contact: centralTicket.contact || "",
          location: centralTicket.location,
          firstName: centralTicket.firstName || "",
          lastName: centralTicket.lastName || "",
          address: centralTicket.address || "",
          address2: (centralTicket as any).address2 || "",
          city: centralTicket.city,
          state: centralTicket.state || "",
          zip: centralTicket.zip || "",
          homePhone: centralTicket.phone,
          cellPhone: centralTicket.secondPhone || "",
          altPhone: (centralTicket as any).altPhone || "",
          email: centralTicket.email || "",
          brand: centralTicket.manufacturer,
          model: centralTicket.model,
          serialNo: centralTicket.serial || "",
          modelVersion: (centralTicket as any).modelVersion || "",
          redoTicketNo: (centralTicket as any).originalTicketNo || "",
          caseNumber: (centralTicket as any).caseNumber || "",
          productCategory: centralTicket.productType || "",
          purchaseDate: centralTicket.purchaseDate || "",
          warrantyType: mapServicePowerWarranty(centralTicket.warranty) || centralTicket.warranty,
          claimCompany: (centralTicket as any).claimCompany || "",
          // Service Contract badge shows the RAW ServicePower warranty info
          // (e.g. "Service Contract", "In Warranty"). Auto-sync fills it from
          // the live ServicePower call. Leave blank until the sync resolves so
          // we never duplicate the AHS-mapped Warranty Type next to it.
          serviceContract: "",
          accountNo: (centralTicket as any).accountNo || "",
          manufactureId: (centralTicket as any).manufactureId || "",
          callNo: centralTicket.ticketNo || "",
          ticketSource: centralTicket.ticketSource || centralTicket.account || "",
          callType: centralTicket.type || "",
          serviceType: (centralTicket as any).serviceType || "",
          callStatus: centralTicket.status,
          postingDate: centralTicket.created,
          repeatCall: centralTicket.redo ? "YES" : "NO",
          contractNo: (centralTicket as any).contractNo || "",
          copay: (centralTicket as any).copay || "",
          poNumber: (centralTicket as any).poNumber || "",
          poAmount: (centralTicket as any).poAmount || "",
          emergency: (centralTicket as any).emergency || "",
          authNo: (centralTicket as any).authNo || "",
          observationNotes: (centralTicket as any).observationNotes || "",
          problemDescription: centralTicket.problemDescription || centralTicket.internalNote || "",
          scheduleDate: centralTicket.schedule,
          // ServicePower's appointment window string, lives on
          // tickets.time_slot and surfaces as Ticket.schedulePeriod.
          schedulePeriod: (centralTicket as any).schedulePeriod || "",
          cxPreferredDate: centralTicket.cxPreferredDate || "",
          receivedDate: centralTicket.callReceivedDate || centralTicket.created || "",
          technician: centralTicket.technician,
          customerNotes: [],
          servicerNotes: [],
          // NSA-specific — fetched live from NSA API when ticketSource === "NSA"
          nsaStatus: (centralTicket as any).nsaStatus || "",
          nsaRouteName: (centralTicket as any).nsaRouteName || "",
          nsaGroupName: (centralTicket as any).nsaGroupName || "",
          nsaDeductible: (centralTicket as any).nsaDeductible || "",
          nsaScheduleAck: (centralTicket as any).nsaScheduleAck || "",
          nsaSpecialInstructions: (centralTicket as any).nsaSpecialInstructions || "",
          nsaValidCoverage: (centralTicket as any).nsaValidCoverage || "",
          nsaRequiredCoverage: (centralTicket as any).nsaRequiredCoverage || "",
          nsaRequiredPart: (centralTicket as any).nsaRequiredPart || "",
          nsaPreAuth: (centralTicket as any).nsaPreAuth || "",
          nsaCaseNumber: (centralTicket as any).nsaCaseNumber || (centralTicket as any).originalTicketNo || "",
          nsaMasterCode: (centralTicket as any).nsaMasterCode || "",
          nsaCoverageExclusions: (centralTicket as any).nsaCoverageExclusions || "",
        };
        setTicketData(mapped);
      } else {
        // Fallback to hardcoded data if not in centralized system
        setTicketData(TICKET_DATA[ticketNo] || null);
      }
    };
    
    loadTicketData();
    
    // Listen for ticket updates
    const handleStorageChange = (e: StorageEvent) => {
      if (e.key === "ahs:tickets:data" || e.key === null) {
        loadTicketData();
      }
    };
    
    window.addEventListener("storage", handleStorageChange);
    return () => window.removeEventListener("storage", handleStorageChange);
  }, [ticketNo, authReady]);

  // Real alert messages — fetched once ticketDbId resolves above (the FK
  // needs the real Supabase ticket id, not just the human ticket_no).
  useEffect(() => {
    if (!ticketDbId) return;
    let cancelled = false;
    getTicketAlerts(ticketDbId)
      .then((rows) => { if (!cancelled) setAlertMessages(rows); })
      .catch((err) => console.error("getTicketAlerts error:", err));
    return () => { cancelled = true; };
  }, [ticketDbId]);

  const ticket = ticketData;
  // "Past record from ER" (visit modal, part row) is only offered on tickets
  // received before the cutover to AHS — the ER history backfill. Remove
  // this, the two checkboxes and their branches once the backfill is done.
  const ER_CUTOVER_DATE = "2026-11-01";
  const erPastRecordAllowed = !!ticket?.receivedDate && ticket.receivedDate.slice(0, 10) < ER_CUTOVER_DATE;

  // Out of Coverage (like USAPP's "*** Out-of-Coverage ***"): the customer ZIP
  // isn't in Location Management or the built-in map — the same check that
  // picks a ticket's branch and fills Tickets -> No-Coverage Tickets. null
  // until coverage has loaded, so a ZIP added in Location Management isn't
  // flagged while the list is still on its way.
  const [zipCovered, setZipCovered] = useState<boolean | null>(null);
  const ticketZip = ticket?.zip ?? null;
  const hasTicket = !!ticket;
  useEffect(() => {
    if (!hasTicket) return;
    let cancelled = false;
    setZipCovered(null);
    ensureCompanyZipCoverage()
      .catch((err) => console.warn("Ticket coverage check: coverage list didn't load, using the built-in map:", err))
      .then(() => { if (!cancelled) setZipCovered(isZipCovered(ticketZip)); });
    return () => { cancelled = true; };
  }, [ticketZip, hasTicket]);
  const outOfCoverage = zipCovered === false;

  // Squaretrade tickets need a per-ticket appointment-completion URL so the
  // claims team can finish the repair. We persist whatever the user pastes
  // (full URL or just the token) keyed by ticket number; the modal below
  // lets them update it inline.
  const [squaretradeUrl, setSquaretradeUrlState] = useState<string>("");
  const [squaretradeEditOpen, setSquaretradeEditOpen] = useState(false);
  const [squaretradeDraft, setSquaretradeDraft] = useState("");

  // The link is saved on the ticket (migration 0403) so everyone gets it;
  // this browser's copy shows first and is moved onto the ticket when the
  // ticket has none yet.
  useEffect(() => {
    const local = getSquaretradeUrl(ticketNo);
    setSquaretradeUrlState(local);
    let cancelled = false;
    void sbGetTicketSquaretradeUrl(ticketNo).then((fromTicket) => {
      if (cancelled || fromTicket === null) return; // migration 0403 not run — keep the browser copy
      if (fromTicket) {
        setSquaretradeUrl(ticketNo, fromTicket);
        setSquaretradeUrlState(fromTicket);
      } else if (local) {
        void sbSetTicketSquaretradeUrl(ticketNo, local).catch(() => {});
      }
    });
    return () => { cancelled = true; };
  }, [ticketNo]);

  /** Saves the link on the ticket and in this browser. `quiet` = found automatically, so no message if the ticket save fails. */
  const saveSquaretradeLink = useCallback(async (url: string, quiet = false) => {
    const saved = setSquaretradeUrl(ticketNo, url);
    setSquaretradeUrlState(saved);
    try {
      await sbSetTicketSquaretradeUrl(ticketNo, saved);
    } catch (err) {
      if (quiet) console.warn("Square Trade link not saved on the ticket:", err);
      else alert(err instanceof Error ? err.message : String(err));
    }
  }, [ticketNo]);

  // Load per-model reference links (Exploded View / Service Bulletin / Tech
  // Data Sheet) when the ticket's model changes. Shared across every ticket
  // with the same model number — saving here updates the resource for all
  // of them.
  useEffect(() => {
    const model = String(ticket?.model || "").trim();
    if (!model) {
      setModelResources({ explodedViewUrls: [], serviceBulletinUrls: [], techDataSheetUrls: [] });
      return;
    }
    let cancelled = false;
    getModelResources(model)
      .then((res) => {
        if (cancelled) return;
        setModelResources({
          explodedViewUrls: res.explodedViewUrls,
          serviceBulletinUrls: res.serviceBulletinUrls,
          techDataSheetUrls: res.techDataSheetUrls,
        });
      })
      .catch((err) => console.error("getModelResources error:", err));
    return () => { cancelled = true; };
  }, [ticket?.model]);

  // Part suggestions — past completed tickets sharing this model or a
  // similar-sounding problem. Re-runs on model/problem description change
  // (e.g. right after editing Product Information/Problem Description).
  useEffect(() => {
    const model = String(ticket?.model || "").trim();
    const problem = String(ticket?.problemDescription || "").trim();
    if (!model && !problem) {
      setPartSuggestions([]);
      return;
    }
    let cancelled = false;
    setPartSuggestionsLoading(true);
    getPartSuggestions(model, problem, ticket?.ticketNo)
      .then((rows) => { if (!cancelled) setPartSuggestions(rows); })
      .catch((err) => console.error("getPartSuggestions error:", err))
      .finally(() => { if (!cancelled) setPartSuggestionsLoading(false); });
    return () => { cancelled = true; };
  }, [ticket?.model, ticket?.problemDescription, ticket?.ticketNo]);

  const handleSaveModelResource = async () => {
    if (!modelResourceModal) return;
    const model = String(ticket?.model || "").trim();
    if (!model) {
      alert("This ticket has no model number. Set a model first before linking resources.");
      return;
    }
    const cleaned = modelResourceModal.values.map((v) => v.trim()).filter(Boolean);
    setModelResourceSaving(true);
    try {
      const updated = await saveModelResources(model, {
        explodedViewUrls: modelResourceModal.kind === "exploded" ? cleaned : modelResources.explodedViewUrls,
        serviceBulletinUrls: modelResourceModal.kind === "bulletin" ? cleaned : modelResources.serviceBulletinUrls,
        techDataSheetUrls: modelResourceModal.kind === "techDataSheet" ? cleaned : modelResources.techDataSheetUrls,
      });
      setModelResources({
        explodedViewUrls: updated.explodedViewUrls,
        serviceBulletinUrls: updated.serviceBulletinUrls,
        techDataSheetUrls: updated.techDataSheetUrls,
      });
      setModelResourceModal(null);
    } catch (err) {
      console.error("saveModelResources error:", err);
      alert(`Failed to save links: ${err instanceof Error ? err.message : "Unknown error"}`);
    } finally {
      setModelResourceSaving(false);
    }
  };

  // Auto-pull Call Service Information from ServicePower once the ticket has
  // loaded. Runs once per ticket number. Skipped for NSA-sourced tickets
  // (they don't exist in ServicePower and the call would corrupt the fields).
  useEffect(() => {
    if (!ticketData) return;
    if (autoSyncedRef.current === ticketNo) return;
    // Skip SP auto-sync entirely for NSA tickets — SP doesn't know about them
    // and the sync would overwrite ticketSource, account, etc. with blank/wrong values.
    if (String(ticketData.ticketSource || "").toUpperCase().includes("NSA")) {
      autoSyncedRef.current = ticketNo; // mark as "done" so it never retries
      return;
    }
    autoSyncedRef.current = ticketNo;
    // eslint-disable-next-line no-console
    console.log("[SP auto-sync] effect firing for ticket:", ticketNo);
    handleSyncCallInfo(true);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ticketData, ticketNo]);

  // Auto-fetch live NSA dispatch details when the ticket source is NSA.
  // Populates the NSA Dispatch Information section without requiring a manual sync.
  useEffect(() => {
    if (!ticketData) return;
    const src = String(ticketData.ticketSource || "").toUpperCase();
    if (!src.includes("NSA")) return;
    let cancelled = false;
    (async () => {
      try {
        const { getNsaDispatch } = await import("@/lib/nsaApi");
        const dispatch = await getNsaDispatch(ticketNo);
        if (cancelled || !dispatch) return;
        setTicketData((prev) => {
          if (!prev) return prev;
          return {
            ...prev,
            nsaStatus: dispatch.status ?? prev.nsaStatus,
            nsaRouteName: dispatch.routeName ?? dispatch.route ?? prev.nsaRouteName,
            nsaGroupName: dispatch.groupName ?? dispatch.group ?? prev.nsaGroupName,
            nsaDeductible: dispatch.deductible != null ? String(dispatch.deductible) : prev.nsaDeductible,
            nsaScheduleAck: dispatch.scheduleAck ?? dispatch.scheduleACK ?? prev.nsaScheduleAck,
            nsaSpecialInstructions: dispatch.specialInstructions ?? prev.nsaSpecialInstructions,
            nsaValidCoverage: dispatch.validCoverage ?? prev.nsaValidCoverage,
            nsaRequiredCoverage: dispatch.requiredCoverage ?? prev.nsaRequiredCoverage,
            nsaRequiredPart: dispatch.requiredPart != null ? String(dispatch.requiredPart) : prev.nsaRequiredPart,
            nsaPreAuth: dispatch.preAuth ?? prev.nsaPreAuth,
            nsaCaseNumber: dispatch.caseNumber ?? prev.nsaCaseNumber,
            nsaMasterCode: dispatch.masterCode ?? prev.nsaMasterCode,
            nsaCoverageExclusions: dispatch.coverageExclusions ?? prev.nsaCoverageExclusions,
          };
        });
      } catch (err) {
        // Non-fatal — NSA data is supplemental; ticket still works without it
        console.warn("[NSA auto-fetch] failed:", err);
      }
    })();
    return () => { cancelled = true; };
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ticketData?.ticketSource, ticketNo]);

  // Pick a default Ship-To for the Marcone Parts Order modal: the ticket's
  // branch row in the address book if we have it; fall back to the
  // currently-signed-in user's email as the recipient. Recomputes any time
  // the ticket's branch or the address book reloads.
  useEffect(() => {
    if (partAddressBook.length === 0) return;
    const branchEntry = partAddressBook.find((a) =>
      a.id.startsWith("branch:") && sameBranch(a.shipTo.name, ticket?.location),
    );
    const next = branchEntry?.shipTo ?? null;
    setDefaultShipTo({
      name: next?.name || ticket?.location || "",
      street1: next?.street1 || "",
      street2: next?.street2 || "",
      city: next?.city || "",
      state: next?.state || "",
      zip: next?.zip || "",
      phone: next?.phone || "",
      email: next?.email || currentUserEmail || "",
    });
  }, [partAddressBook, ticket?.location, currentUserEmail]);

  // "to Customer Home" on the Marcone / Encompass Parts Order popup: the
  // ticket's customer as the Ship-To (name, address, phone — digits only, as
  // the branch phones are). Null when the ticket has no customer address.
  const customerShipTo = useMemo<ShipToAddress | null>(() => {
    if (!ticket) return null;
    const name = [ticket.firstName, ticket.lastName].filter(Boolean).join(" ").trim() || String((ticket as any).customer ?? "").trim();
    const street1 = String(ticket.address ?? "").trim();
    if (!street1) return null;
    const phone = String(ticket.homePhone || ticket.cellPhone || (ticket as any).phone || "").replace(/\D/g, "");
    return {
      name,
      street1,
      street2: String(ticket.address2 ?? "").trim(),
      city: String(ticket.city ?? "").trim(),
      state: String(ticket.state ?? "").trim().toUpperCase(),
      zip: String(ticket.zip ?? "").trim(),
      phone,
      email: "",
    };
  }, [ticket?.firstName, ticket?.lastName, ticket?.address, ticket?.address2, ticket?.city, ticket?.state, ticket?.zip, ticket?.homePhone, ticket?.cellPhone]);


  // Compute DRIVING miles from the office to this ticket's address (shared
  // with Need Claim List's bulk version — see computeOfficeDistanceMiles in
  // mapEngine.ts for the full Google/Leaflet + Electrolux-override logic).
  useEffect(() => {
    if (!ticket || !mapProvider) { setOfficeDistanceMiles(null); return; }
    let cancelled = false;
    computeOfficeDistanceMiles(ticket, mapProvider).then((miles) => {
      if (!cancelled) setOfficeDistanceMiles(miles);
    });
    return () => { cancelled = true; };
  }, [ticket?.account, ticket?.location, ticket?.address, ticket?.city, ticket?.state, ticket?.zip, mapProvider]);

  // Compute related tickets: any OTHER company ticket sharing a key field with
  // this one (email, phone, zip, customer name, address, model, or serial).
  // The "Matched" column lists which fields matched.
  const relatedTickets = useMemo(() => {
    if (!ticket) return [] as Array<any & { _matched: string[] }>;
    const norm = (v: unknown) => String(v ?? "").trim().toLowerCase();
    const cur = {
      email: norm(ticket.email),
      phone: norm(ticket.homePhone || (ticket as any).phone),
      cell: norm(ticket.cellPhone),
      zip: norm(ticket.zip),
      name: norm([ticket.firstName, ticket.lastName].filter(Boolean).join(" ") || (ticket as any).customer),
      address: norm(ticket.address),
      model: norm(ticket.model),
      serial: norm((ticket as any).serial),
    };
    const out: Array<any> = [];
    for (const t of allCompanyTickets) {
      if (!t || t.ticketNo === ticket.ticketNo) continue;
      const matched: string[] = [];
      const tName = norm([t.firstName, t.lastName].filter(Boolean).join(" ") || t.customer);
      const tPhone = norm(t.phone || t.homePhone);
      const tCell = norm(t.secondPhone || t.cellPhone);
      if (cur.email && norm(t.email) === cur.email) matched.push("Same Email");
      if (cur.phone && (tPhone === cur.phone || tCell === cur.phone)) matched.push("Same Phone");
      if (cur.cell && cur.cell !== cur.phone && (tPhone === cur.cell || tCell === cur.cell)) matched.push("Same Phone");
      if (cur.name && tName === cur.name) matched.push("Same Name");
      if (cur.address && norm(t.address) === cur.address) matched.push("Same Address");
      if (cur.zip && norm(t.zip) === cur.zip && cur.name && tName === cur.name) matched.push("Same Zip+Name");
      if (cur.model && norm(t.model) === cur.model && cur.name && tName === cur.name) matched.push("Same Model");
      if (cur.serial && norm(t.serial) === cur.serial) matched.push("Same Serial");
      if (matched.length) out.push({ ...t, _matched: Array.from(new Set(matched)) });
    }
    return out;
  }, [ticket, allCompanyTickets]);

  const addServicerNote = async () => {
    const body = newServicerNote.trim();
    if (!body) return;
    try {
      const added = await addTicketComment(
        ticketNo,
        body,
        currentUserName || currentUserEmail || "User",
        currentUserRole || ""
      );
      setServicerComments((prev) => [...prev, added]);
      appendAuditEntry({
        by: currentEditor,
        action: "Added servicer note",
        field: "Servicer Notes",
        before: "—",
        after: body,
      });
      setNewServicerNote("");
    } catch (e) {
      console.error("addServicerNote failed", e);
    }
  };

  // Load the shared servicer-notes thread (same table the mobile app writes to).
  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const rows = await getTicketComments(ticketNo);
        if (!cancelled) setServicerComments(rows);
      } catch (e) {
        console.error("load servicer comments failed", e);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [ticketNo]);

  const startEditingCustomerInfo = () => {
    if (ticket) {
      // Only fields the user can actually edit are pre-loaded into the form
      // (address fields + phone numbers). Name and email are intentionally
      // omitted — they're shown as read-only labels in the form.
      setEditedCustomerInfo({
        address: ticket.address,
        address2: ticket.address2,
        city: ticket.city,
        state: ticket.state,
        zip: ticket.zip,
        homePhone: ticket.homePhone,
        cellPhone: ticket.cellPhone,
        altPhone: ticket.altPhone,
      });
      setIsEditingCustomerInfo(true);
    }
  };

  const saveCustomerInfo = () => {
    if (!ticket) return;

    // Only address fields + phone numbers are auditable from this form.
    // Name and email are read-only.
    const fieldsToCheck: (keyof TicketData)[] = ["address", "address2", "city", "state", "zip", "homePhone", "cellPhone", "altPhone"];

    fieldsToCheck.forEach((field) => {
      const oldValue = formatAuditValue(ticket[field]);
      const newValue = formatAuditValue(editedCustomerInfo[field]);

      if (oldValue !== newValue) {
        appendAuditEntry({
          by: currentEditor,
          action: "Updated customer information",
          field: field.charAt(0).toUpperCase() + field.slice(1).replace(/([A-Z])/g, " $1"),
          before: oldValue,
          after: newValue,
        });

        (ticket[field] as any) = editedCustomerInfo[field];
      }
    });

    // Update centralized ticket system. Name + email are read-only on this
    // form so we always pass the existing values through unchanged.
    updateTicket(ticketNo, {
      firstName: ticket.firstName,
      lastName: ticket.lastName,
      address: editedCustomerInfo.address ?? ticket.address,
      city: editedCustomerInfo.city ?? ticket.city,
      zip: editedCustomerInfo.zip ?? ticket.zip,
      phone: editedCustomerInfo.homePhone ?? ticket.homePhone,
      email: ticket.email,
    });

    // Persist to Supabase (source of truth). Customer details live in the
    // linked `customers` row. Name + email are intentionally NOT written —
    // they're read-only in the UI so we leave whatever's in the row alone.
    sbUpdateTicketCustomer(ticketNo, {
      address: editedCustomerInfo.address ?? ticket.address,
      address2: editedCustomerInfo.address2 ?? ticket.address2,
      city: editedCustomerInfo.city ?? ticket.city,
      state: editedCustomerInfo.state ?? ticket.state,
      zip: editedCustomerInfo.zip ?? ticket.zip,
      phone: editedCustomerInfo.homePhone ?? ticket.homePhone,
      secondPhone: editedCustomerInfo.cellPhone ?? ticket.cellPhone,
      altPhone: editedCustomerInfo.altPhone ?? ticket.altPhone,
    }).catch((err) => {
      console.error("Failed to save customer info to Supabase:", err);
      alert(`Failed to save customer info: ${err instanceof Error ? err.message : "Unknown error"}`);
    });

    setIsEditingCustomerInfo(false);
    setEditedCustomerInfo({});
  };

  const cancelEditingCustomerInfo = () => {
    setIsEditingCustomerInfo(false);
    setEditedCustomerInfo({});
  };

  const startEditingProblem = () => {
    if (ticket) {
      setEditedProblem(ticket.problemDescription || "");
      setIsEditingProblem(true);
    }
  };

  const saveProblemDescription = () => {
    if (!ticket) return;
    const newValue = editedProblem.trim();
    const oldValue = ticket.problemDescription || "";
    if (newValue !== oldValue) {
      appendAuditEntry({
        by: currentEditor,
        action: "Updated problem description",
        field: "Problem Description",
        before: oldValue,
        after: newValue,
      });
      (ticket as any).problemDescription = newValue;
      updateTicket(ticketNo, { problemDescription: newValue } as any);
      sbUpdateTicketFields(ticketNo, { problemDescription: newValue }).catch((err) => {
        console.error("Failed to save problem description:", err);
        alert(`Failed to save problem description: ${err instanceof Error ? err.message : "Unknown error"}`);
      });
    }
    setIsEditingProblem(false);
  };

  const cancelEditingProblem = () => {
    setIsEditingProblem(false);
    setEditedProblem("");
  };

  const startEditingProductInfo = () => {
    if (ticket) {
      setEditedProductInfo({
        brand: ticket.brand,
        model: ticket.model,
        serialNo: ticket.serialNo,
        modelVersion: ticket.modelVersion,
        redoTicketNo: ticket.redoTicketNo,
        caseNumber: ticket.caseNumber,
        productCategory: ticket.productCategory,
        purchaseDate: ticket.purchaseDate,
        warrantyType: ticket.warrantyType,
        claimCompany: ticket.claimCompany,
      });
      setIsEditingProductInfo(true);
    }
  };

  const saveProductInfo = async () => {
    if (!ticket) return;

    const fieldsToCheck: Array<keyof TicketData> = ["brand", "model", "serialNo", "modelVersion", "redoTicketNo", "caseNumber", "productCategory", "purchaseDate", "warrantyType", "claimCompany"];
    fieldsToCheck.forEach((field) => {
      const oldValue = formatAuditValue(ticket[field]);
      const newValue = formatAuditValue(editedProductInfo[field]);

      if (oldValue !== newValue) {
        appendAuditEntry({
          by: currentUserEmail || "Unknown",
          action: "Updated",
          field: String(field),
          before: oldValue,
          after: newValue,
        });

        (ticket[field] as any) = editedProductInfo[field];
      }
    });

    // Update centralized ticket system (in-memory + localStorage cache)
    updateTicket(ticketNo, {
      manufacturer: editedProductInfo.brand || ticket.brand,
      model: editedProductInfo.model || ticket.model,
      serial: editedProductInfo.serialNo || ticket.serialNo,
      modelVersion: editedProductInfo.modelVersion ?? ticket.modelVersion,
      originalTicketNo: editedProductInfo.redoTicketNo ?? ticket.redoTicketNo,
      caseNumber: editedProductInfo.caseNumber ?? ticket.caseNumber,
      productType: editedProductInfo.productCategory || ticket.productCategory,
      purchaseDate: editedProductInfo.purchaseDate || ticket.purchaseDate,
      warranty: editedProductInfo.warrantyType || ticket.warrantyType,
      claimCompany: editedProductInfo.claimCompany ?? ticket.claimCompany,
    });

    // Persist to Supabase (source of truth). The `tickets` row is updated
    // and `product_edited_by_user` is flipped to true so the ServicePower
    // sync stops overwriting these columns on future runs.
    try {
      await sbUpdateTicketFields(ticketNo, {
        manufacturer: editedProductInfo.brand ?? ticket.brand,
        model: editedProductInfo.model ?? ticket.model,
        serial: editedProductInfo.serialNo ?? ticket.serialNo,
        modelVersion: editedProductInfo.modelVersion ?? ticket.modelVersion,
        productType: editedProductInfo.productCategory ?? ticket.productCategory,
        purchaseDate: editedProductInfo.purchaseDate ?? ticket.purchaseDate,
        warranty: editedProductInfo.warrantyType ?? ticket.warrantyType,
        claimCompany: editedProductInfo.claimCompany ?? ticket.claimCompany,
        originalTicketNo: editedProductInfo.redoTicketNo ?? ticket.redoTicketNo,
        caseNumber: editedProductInfo.caseNumber ?? ticket.caseNumber,
      });
    } catch (err) {
      console.error("Failed to persist product info:", err);
      alert(`Could not save Product Info to the database: ${err instanceof Error ? err.message : "Unknown error"}\n\nYour changes are still applied locally; please retry the save.`);
      // Keep edit mode open so the user can retry without losing input.
      return;
    }

    setIsEditingProductInfo(false);
    setEditedProductInfo({});
  };

  const cancelEditingProductInfo = () => {
    setIsEditingProductInfo(false);
    setEditedProductInfo({});
  };

  const startEditingScheduleInfo = () => {
    if (ticket) {
      setEditedScheduleInfo({
        scheduleDate: ticket.scheduleDate,
        schedulePeriod: ticket.schedulePeriod,
        cxPreferredDate: ticket.cxPreferredDate || "",
        technician: ticket.technician,
      });
      setIsEditingScheduleInfo(true);
    }
  };

  const saveScheduleInfo = async () => {
    if (!ticket) return;

    const fieldsToCheck: (keyof TicketData)[] = ["scheduleDate", "schedulePeriod", "cxPreferredDate", "technician"];
    // Sent only when it changed, so saving a schedule doesn't depend on migration 0408.
    const cxPreferredChanged = (editedScheduleInfo.cxPreferredDate ?? "") !== (ticket.cxPreferredDate ?? "");

    fieldsToCheck.forEach((field) => {
      const oldValue = formatAuditValue(ticket[field]);
      const newValue = formatAuditValue(editedScheduleInfo[field]);

      if (oldValue !== newValue) {
        appendAuditEntry({
          by: currentEditor,
          action: "Updated schedule information",
          field: field.charAt(0).toUpperCase() + field.slice(1).replace(/([A-Z])/g, " $1"),
          before: oldValue,
          after: newValue,
        });

        (ticket[field] as any) = editedScheduleInfo[field];
      }
    });

    // Update centralized in-memory ticket map for any consumers reading
    // through getTicketByNumber (legacy code paths).
    updateTicket(ticketNo, {
      schedule: editedScheduleInfo.scheduleDate || ticket.scheduleDate,
      technician: editedScheduleInfo.technician || ticket.technician,
    });

    // Persist the change to Supabase so the value survives reloads and
    // also feeds the Work Map / Work Planner (both read schedule_date and
    // time_slot from the tickets table). Falls back silently if the
    // ticket isn't in Supabase yet (e.g. local-only fake tickets).
    try {
      await sbUpdateTicketAssignment(ticketNo, {
        technician: editedScheduleInfo.technician ?? ticket.technician,
        scheduleDate: editedScheduleInfo.scheduleDate ?? ticket.scheduleDate,
        timeSlot: editedScheduleInfo.schedulePeriod ?? ticket.schedulePeriod ?? "",
        ...(cxPreferredChanged ? { cxPreferredDate: editedScheduleInfo.cxPreferredDate ?? "" } : {}),
      });
    } catch (err) {
      console.warn("saveScheduleInfo: Supabase update skipped", err);
    }

    setIsEditingScheduleInfo(false);
    setEditedScheduleInfo({});
  };

  const cancelEditingScheduleInfo = () => {
    setIsEditingScheduleInfo(false);
    setEditedScheduleInfo({});
  };

  // Start editing the Redo Ticket # inline. Seeds the draft with the
  // value currently on the ticket so the user can append/replace.
  const startEditingRedoTicket = () => {
    setRedoTicketDraft(String(ticket?.redoTicketNo ?? ""));
    setEditingRedoTicket(true);
  };

  const cancelEditingRedoTicket = () => {
    setEditingRedoTicket(false);
    setRedoTicketDraft("");
  };

  // Persist the Redo Ticket # to Supabase (tickets.original_ticket_no
  // via updateTicketFields), update the in-memory ticket so the UI
  // reflects the change without a reload, append an audit entry.
  const saveRedoTicket = async () => {
    if (!ticket) return;
    const next = redoTicketDraft.trim();
    const prev = String(ticket.redoTicketNo ?? "");
    if (next === prev) {
      setEditingRedoTicket(false);
      return;
    }
    setSavingRedoTicket(true);
    try {
      await sbUpdateTicketFields(ticketNo, { originalTicketNo: next });
      // Reflect change locally so the field re-renders immediately.
      (ticket as any).redoTicketNo = next;
      appendAuditEntry({
        by: currentEditor,
        action: "Updated Redo Ticket #",
        field: "Redo Ticket #",
        before: prev || "NONE",
        after: next || "NONE",
      });
      setEditingRedoTicket(false);
      setRedoTicketDraft("");
    } catch (err) {
      console.error("Failed to save Redo Ticket #", err);
      alert(
        `Failed to save Redo Ticket #: ${err instanceof Error ? err.message : "Unknown error"}`,
      );
    } finally {
      setSavingRedoTicket(false);
    }
  };

  const addVisitLogEntry = async () => {
    if (visitFormMode === "view") {
      return;
    }

    const trimmedNote = newVisitNote.trim();
    // Required fields:
    //  - Action Type
    //  - Repair Status (drives the ticket's status; must always be set)
    if (!newVisitActionType) {
      alert("Please select an Action Type.");
      return;
    }
    if (!newVisitRepairStatus.trim()) {
      alert("Repair Status is required before a visit log can be submitted.");
      // Pop the field into view and focus it.
      const el = document.getElementById("visit-repair-status-modal") as HTMLSelectElement | null;
      if (el) {
        el.scrollIntoView({ behavior: "smooth", block: "center" });
        setTimeout(() => el.focus(), 80);
      }
      return;
    }
    if (newVisitRepairStatus === "CL-Cancelled") {
      if (!canSetCancelled) {
        alert("Only BizOps (Team Leader and up) can set Repair Status to CL-Cancelled.");
        return;
      }
      if (!newVisitCancelReason.trim()) {
        alert("A cancellation reason is required when Repair Status is CL-Cancelled.");
        const el = document.getElementById("visit-cancel-reason-modal") as HTMLSelectElement | null;
        if (el) {
          el.scrollIntoView({ behavior: "smooth", block: "center" });
          setTimeout(() => el.focus(), 80);
        }
        return;
      }
    }
    // A short-paid claim stays CL-Claimed unless Accounting closes it (shortPaidDataClose.ts).
    if (isDataClosedStatus(newVisitRepairStatus) && !isDataClosedStatus(ticket?.status)) {
      const blocked = await shortPaidDataCloseBlocked(newVisitRepairStatus, [ticketNo], currentUserRole, currentUserExtraRoles).catch((e) => {
        console.warn("short-paid check failed:", e);
        return null;
      });
      if (!blocked) {
        alert("Couldn't check whether ServicePower short-paid this claim. Please try again.");
        return;
      }
      if (blocked.size) {
        alert(SHORT_PAID_DATA_CLOSE_MESSAGE);
        return;
      }
    }
    // Cause of Failure (diagnosis) + Service Performed (resolution) are
    // required before a technician can submit / complete a visit. Office
    // roles on the web aren't blocked — only technicians and anyone using
    // the mobile tech app must fill them in.
    if (requireTechVisitFields) {
      if (!newVisitDiagnosis.trim()) {
        alert("Cause of Failure (Tech) is required before a visit can be completed.");
        const el = document.getElementById("visit-diagnosis-modal") as HTMLTextAreaElement | null;
        if (el) {
          el.scrollIntoView({ behavior: "smooth", block: "center" });
          setTimeout(() => el.focus(), 80);
        }
        return;
      }
      if (!parseServicePerformed(newVisitResolution).notes.trim()) {
        alert("Service Performed (Tech) is required before a visit can be completed.");
        const el = document.getElementById("visit-resolution-modal") as HTMLTextAreaElement | null;
        if (el) {
          el.scrollIntoView({ behavior: "smooth", block: "center" });
          setTimeout(() => el.focus(), 80);
        }
        return;
      }
    }

    // A past record copied from ER (only offered on a new visit, on tickets received
    // before the cutover): saved with its real date and marked er_backfill — it never
    // supersedes / locks the latest visit, and never changes the ticket's status,
    // technician or schedule date.
    const pastRecord = !editingVisitId && newVisitPastRecord && erPastRecordAllowed;
    if (pastRecord && !newVisitScheduleDate) {
      alert("A past record from ER needs the visit's date (Schedule Date).");
      return;
    }
    const existingVisit = editingVisitId ? visitLogEntries.find((entry) => entry.id === editingVisitId) ?? null : null;
    // Normalize away the Parts Used hint / any in-progress label damage
    // regardless of whether the field was blurred before Save was clicked.
    const composedResolution = composeServicePerformed(parseServicePerformed(newVisitResolution));

    const visitEntry: VisitLogEntry = {
      ...(existingVisit ?? createVisitLogEntry({
        visitNo: getNextVisitNumber(visitLogEntries),
        by: currentEditor,
        scheduleDate: newVisitScheduleDate,
        technician: newVisitTechnician,
        secondTechnician: newVisitSecondTechnician || undefined,
        timeSlot: newVisitTimeSlot,
        activity: newVisitActivity,
        actionType: newVisitActionType,
        repairStatus: newVisitRepairStatus,
        repairType: newVisitRepairType,
        schedNotes: newVisitSchedNotes,
        reclaim: newVisitReclaim,
        visited: newVisitVisited,
        notCompleted: newVisitNotCompleted,
        symptomCx: newVisitSymptomCx,
        diagnosis: newVisitDiagnosis,
        symptomTech: newVisitSymptomTech,
        resolution: composedResolution,
        nonCompletionReason: newVisitNonCompletionReason,
        triageNote: newVisitTriageNote,
        status: newVisitStatus,
        note: trimmedNote,
        locked: false,
      })),
      by: currentEditor,
      scheduleDate: newVisitScheduleDate,
      technician: newVisitTechnician,
      secondTechnician: newVisitSecondTechnician || undefined,
      timeSlot: newVisitTimeSlot,
      activity: newVisitActivity,
      actionType: newVisitActionType,
      repairStatus: newVisitRepairStatus,
      repairType: newVisitRepairType,
      schedNotes: newVisitSchedNotes,
      reclaim: newVisitReclaim,
      visited: newVisitVisited,
      notCompleted: newVisitNotCompleted,
      symptomCx: newVisitSymptomCx,
      diagnosis: newVisitDiagnosis,
      symptomTech: newVisitSymptomTech,
      resolution: composedResolution,
      nonCompletionReason: newVisitNonCompletionReason,
      triageNote: newVisitTriageNote,
      status: newVisitStatus,
      note: trimmedNote,
    };

    visitEntry.updatedAt = editingVisitId ? new Date().toISOString() : undefined;
    visitEntry.updatedBy = editingVisitId ? (myProfileId ?? undefined) : undefined;

    // A brand-new visit supersedes whichever visit was previously the latest
    // (visitLogEntries[0] — the log is newest-first). Auto-mark that one as
    // rescheduled and lock it so it can't be edited afterward — only the
    // newest visit's repair status should ever drive the ticket status:
    // e.g. adding V3 flips V2 to "OP-Reschedule Follow up" and locks it,
    // while V3's own repair status becomes the ticket's status below.
    const previousLatestVisit = !editingVisitId && !pastRecord ? visitLogEntries[0] ?? null : null;
    const supersededVisit: VisitLogEntry | null = previousLatestVisit
      ? { ...previousLatestVisit, repairStatus: "OP-Reschedule Follow up", locked: true }
      : null;

    // Set once the ticket's status really changed to CL-Cancelled below.
    let cancelledNow = false;
    // Persist the visit to Supabase
    try {
      if (editingVisitId) {
        await sbUpdateTicketVisit(editingVisitId, visitEntry as any);
      } else {
        const saved = await sbAddTicketVisit(ticketNo, visitEntry as any, { pastRecordFromEr: pastRecord });
        // adopt the DB-generated id so future edits target the right row
        visitEntry.id = saved.id;
      }
      if (supersededVisit) {
        await sbUpdateTicketVisit(supersededVisit.id, supersededVisit as any).catch((e) =>
          console.warn("previous visit reschedule sync skipped:", e)
        );
      }
      // Only the LATEST visit should ever drive the ticket's status/
      // assignment — adding a new visit always qualifies (it becomes the
      // new latest), but editing an existing one only qualifies if it's
      // still the current latest. Without this guard, editing an older
      // visit (e.g. fixing a typo in V1's notes on a ticket that already
      // has V2/V3) would silently overwrite the ticket's status/schedule
      // with that older visit's values. Older visits added before the
      // locking feature existed were never retroactively locked, so their
      // Edit button is still clickable — this is the real backstop.
      const isLatestVisit = !pastRecord && (!editingVisitId || editingVisitId === visitLogEntries[0]?.id);
      if (isLatestVisit) {
        // Sync the ticket itself with this visit: schedule date, technician, slot.
        await sbUpdateTicketAssignment(ticketNo, {
          technician: newVisitTechnician,
          scheduleDate: newVisitScheduleDate,
          timeSlot: newVisitTimeSlot,
        }).catch((e) => console.warn("assignment sync skipped:", e));
        // Set the ticket's status from the visit's REPAIR STATUS (not the visit status).
        if (newVisitRepairStatus) {
          await sbUpdateTicketStatus(ticketNo, newVisitRepairStatus).then(
            () => { if (newVisitRepairStatus === "CL-Cancelled") cancelledNow = true; },
            (e) => console.warn("status update skipped:", e),
          );
        }
        // A CL-Cancelled status requires a reason — recorded in its own
        // column (Ticket List's "Cancellation Reason" column), not embedded
        // in Internal Note. Only BizOps Manager+ can actually reach this
        // (see canSetCancelled below).
        if (newVisitRepairStatus === "CL-Cancelled" && newVisitCancelReason) {
          try {
            await sbUpdateTicketFields(ticketNo, { cancellationReason: newVisitCancelReason });
          } catch (e) {
            console.warn("cancellation reason update skipped:", e);
          }
        }
        // Newly cancelled with Truck Stock pulls still open → the Parts Manager's bell.
        // Only once the status really changed (cancelledNow) — not when that save failed.
        if (cancelledNow && ticket?.status !== "CL-Cancelled" && ticketDbId) {
          void (async () => {
            try {
              const { getOpenPullsForTicket } = await import("@/lib/supabase/truckStockRequests");
              const { notifyPartsManagerOfCancelledTicketPulls } = await import("@/lib/truckStockNotify");
              const pulls = await getOpenPullsForTicket(ticketDbId);
              if (pulls.length > 0) await notifyPartsManagerOfCancelledTicketPulls({ actorName: currentUserName || currentUserEmail || "Someone", ticketNo, pulls });
            } catch (e) {
              console.warn("cancelled-ticket Truck Stock bell skipped:", e);
            }
          })();
        }
      }
    } catch (err) {
      console.error("Failed to save visit:", err);
      alert(`Failed to save visit: ${err instanceof Error ? err.message : "Unknown error"}`);
      return;
    }

    setVisitLogEntries((entries) => {
      if (editingVisitId) {
        return entries.map((entry) => (entry.id === editingVisitId ? visitEntry : entry));
      }

      const withReschedule = supersededVisit
        ? entries.map((entry) => (entry.id === supersededVisit.id ? supersededVisit : entry))
        : entries;
      // A past record is older than what's logged — it goes below, not on top as the latest.
      if (pastRecord) return [...withReschedule, visitEntry];
      return [visitEntry, ...withReschedule];
    });
    appendAuditEntry({
      by: currentEditor,
      action: editingVisitId ? "Updated visit log" : pastRecord ? "Added visit log (past record from ER)" : "Added visit log",
      field: "Visit Log",
      before: existingVisit ? summarizeVisitEntry(existingVisit) : "—",
      after: summarizeVisitEntry(visitEntry),
    });
    if (supersededVisit && previousLatestVisit) {
      appendAuditEntry({
        by: currentEditor,
        action: "Auto-rescheduled prior visit",
        field: "Visit Log",
        before: `Visit ${previousLatestVisit.visitNo} - ${previousLatestVisit.repairStatus || "—"}`,
        after: `Visit ${previousLatestVisit.visitNo} - OP-Reschedule Follow up`,
      });
    }

    clearVisitForm();
    setIsVisitModalOpen(false);
    // Just cancelled here (not an edit of an already-cancelled ticket's
    // visit) → what happens to its parts. Opens only if some need a decision.
    if (cancelledNow && String(ticket?.status ?? "").trim().toLowerCase() !== "cl-cancelled") {
      void openCancelledPartsReview(true);
    }
  };

  const clearVisitForm = () => {
    setEditingVisitId(null);
    setVisitFormMode("edit");
    setNewVisitNote("");
    setNewVisitStatus("Visited");
    setNewVisitScheduleDate("");
    setNewVisitTechnician(defaultTechnicianForLocation(ticket?.location));
    setNewVisitSecondTechnician("");
    setNewVisitTimeSlot("");
    setNewVisitActivity("");
    setNewVisitActionType("SCHEDULE");
    setNewVisitRepairStatus("");
    setNewVisitCancelReason("");
    setNewVisitRepairType("");
    setNewVisitReclaim("");
    setNewVisitVisited("Visited");
    setNewVisitNotCompleted("No");
    setNewVisitSymptomCx("");
    setNewVisitDiagnosis("");
    setNewVisitSymptomTech("");
    setNewVisitResolution(composeServicePerformed(emptyServicePerformed()));
    setNewVisitNonCompletionReason("");
    setNewVisitTriageNote("");
    setNewVisitSchedNotes("");
    setNewVisitPastRecord(false);
  };

  const openVisitCreateModal = () => {
    clearVisitForm();
    setIsVisitModalOpen(true);
  };

  // Raw XML from the last running-notes fetch (both getCallNotes and
  // getCallInfo). The Squaretrade URL extractor scans this so we can
  // catch the Appointment Completion URL even when it lives inside a
  // SP field we don't have a dedicated parser for (SpecialInstructions,
  // ProblemDesc, etc).
  const [runningNotesRawXml, setRunningNotesRawXml] = useState<string>("");

  // ---- ServicePower Running Notes ----------------------------------------
  const isNsaTicket = String(ticket?.ticketSource || "").toUpperCase().includes("NSA");

  const loadRunningNotes = useCallback(async () => {
    if (!ticketNo) return;
    setRunningNotesLoading(true);
    setRunningNotesError(null);
    try {
      if (isNsaTicket) {
        // NSA has no equivalent of SP's getCallInfo raw-XML fallback, and
        // nothing here scans for a Squaretrade-style URL on NSA tickets —
        // clear it so a stale SP payload from a prior ticket view can't
        // linger in the extractor's input.
        setRunningNotesRawXml("");
        const { fetchNsaRunningNotes } = await import("@/lib/nsaApi");
        const result = await fetchNsaRunningNotes(ticketNo);
        if (!result.success) {
          setRunningNotesError(result.error || "Failed to load NSA communications.");
          setRunningNotes([]);
        } else {
          setRunningNotes(result.notes);
        }
        return;
      }
      const { fetchServicePowerNotes } = await import("@/lib/servicePowerNotes");
      const result = await fetchServicePowerNotes(ticketNo);
      // Stash both XML payloads concatenated so the URL extractor can
      // search anywhere in them (notes thread + work-order details).
      setRunningNotesRawXml(`${result.rawXml ?? ""}\n${result.rawCallInfoXml ?? ""}`);
      if (!result.success) {
        setRunningNotesError(result.error || "Failed to load running notes.");
        setRunningNotes([]);
      } else {
        setRunningNotes(result.notes.map((n) => ({
          date: n.date,
          body: n.body,
          addedBy: n.addedBy,
          isInternal: n.isInternal,
        })));
      }
    } catch (err) {
      setRunningNotesError(err instanceof Error ? err.message : String(err));
      setRunningNotes([]);
      setRunningNotesRawXml("");
    } finally {
      setRunningNotesLoading(false);
    }
  }, [ticketNo, isNsaTicket]);

  const openRunningNotesModal = () => {
    setIsRunningNotesOpen(true);
    setNewRunningNote("");
    setRunningNotePostError(null);
    void loadRunningNotes();
  };

  // Auto-fetch ServicePower Running Notes when a ticket loads so the
  // "Customer Notes" section on the General tab mirrors what the warranty
  // company (Allstate / Squaretrade / etc.) wrote on SP — without the user
  // having to open the Running Notes modal first.
  useEffect(() => {
    if (!ticketNo) return;
    void loadRunningNotes();
  }, [ticketNo, loadRunningNotes]);

  const loadNsaEstimates = useCallback(async () => {
    if (!ticketNo || !isNsaTicket) return;
    setNsaEstimatesLoading(true);
    setNsaEstimatesError(null);
    try {
      const { getNsaEstimates } = await import("@/lib/nsaApi");
      const estimates = await getNsaEstimates(ticketNo);
      setNsaEstimates(estimates.map((e) => ({
        estimateID: e.estimateID,
        submissionStatusCode: e.submissionStatusCode ?? "",
        processedStatusCode: e.processedStatusCode ?? "",
        totalAmount: e.totalAmount ?? 0,
        lines: (e.lines ?? []).map((l) => ({ coverageTypeCode: l.coverageTypeCode, amount: l.amount })),
      })));
    } catch (err) {
      setNsaEstimatesError(err instanceof Error ? err.message : String(err));
      setNsaEstimates([]);
    } finally {
      setNsaEstimatesLoading(false);
    }
  }, [ticketNo, isNsaTicket]);

  // Auto-fetch NSA Estimates the same way Customer Notes auto-fetches above.
  useEffect(() => {
    if (!ticketNo || !isNsaTicket) return;
    void loadNsaEstimates();
  }, [ticketNo, isNsaTicket, loadNsaEstimates]);

  // Auto-sync the per-ticket Squaretrade Appointment Completion URL from
  // ServicePower whenever notes refresh. Squaretrade typically embeds
  // the ticket-specific confirmappointment URL inside the running-notes
  // thread, but on some tickets it only appears in the call-info
  // payload (special instructions / problem description / a SP field
  // we don't have a dedicated parser for). To catch both cases we scan
  // the parsed note bodies first, and fall back to the raw XML from
  // both getCallNotes and getCallInfo — any URL anywhere in those
  // payloads gets picked up.
  useEffect(() => {
    if (!ticketNo) return;
    const accountName = String(ticket?.account || "").toLowerCase().replace(/\s+/g, "");
    if (!accountName.includes("squaretrade")) return;
    const notesBlob = runningNotes.map((n) => n.body || "").join("\n");
    const fullBlob = [notesBlob, runningNotesRawXml].filter(Boolean).join("\n");
    if (!fullBlob) return;
    const found = extractSquaretradeUrl(fullBlob);
    if (!found) return;
    const current = getSquaretradeUrl(ticketNo);
    if (current === found) return;
    void saveSquaretradeLink(found, true);
  }, [ticketNo, ticket?.account, runningNotes, runningNotesRawXml, saveSquaretradeLink]);

  // Compose the Customer Notes list shown on the General tab. We always
  // prefer the live SP running notes when available (so the customer-facing
  // thread stays in sync with what the warranty company posted). The
  // legacy ticket.customerNotes array is only used as a fallback when SP
  // returned nothing — otherwise dummy seeds would inflate the count.
  const displayedCustomerNotes = useMemo(() => {
    const fromSp = runningNotes.map((n) => ({
      // Render SP's ISO date in the same "MM/DD/YYYY HH:MM:SS" style the
      // existing Customer Notes block uses, so the design stays consistent.
      date: formatSpNoteDate(n.date),
      notes: n.body,
      by: n.addedBy || "ServicePower",
      isInternal: n.isInternal,
    }));
    const fromTicket = (ticket?.customerNotes ?? []) as Array<{ date: string; notes: string; by: string }>;
    // SP is the source of truth. If it returned at least one note, show
    // only those (de-duped by date+body). Only fall back to the
    // ticket-stored notes when SP came back empty.
    const source = fromSp.length > 0 ? fromSp : fromTicket.map((n) => ({ ...n, isInternal: false }));
    const seen = new Set<string>();
    const merged: Array<{ date: string; notes: string; by: string; isInternal: boolean }> = [];
    for (const note of source) {
      const key = `${(note.date || "").trim()}::${(note.notes || "").trim()}`;
      if (seen.has(key)) continue;
      seen.add(key);
      merged.push(note);
    }
    // Chronological: first note at the top, most recent at the bottom so
    // dispatchers read the thread the way it was written on SP.
    merged.sort((a, b) => (a.date || "").localeCompare(b.date || ""));
    return merged;
  }, [runningNotes, ticket?.customerNotes]);

  const closeRunningNotesModal = () => {
    setIsRunningNotesOpen(false);
    setRunningNotePostError(null);
    setNewRunningNote("");
  };

  const submitRunningNote = async () => {
    // No addNsaCommunications wiring here — the UI hides this form for NSA
    // tickets, but guard the handler too in case that ever changes.
    if (isNsaTicket) return;
    const noteBody = newRunningNote.trim();
    if (!noteBody) return;
    setPostingRunningNote(true);
    setRunningNotePostError(null);
    try {
      const { addServicePowerNote } = await import("@/lib/servicePowerNotes");
      const isInternal = newRunningNoteVisibility === "internal";
      // SP threads notes by AddedBy. Use our servicer account so the warranty
      // company sees the note as coming from us, not the logged-in agent's
      // email (which leaks employee identities).
      const servicerAccount =
        (import.meta as any).env?.VITE_SERVICEPOWER_SERVICER_ACCOUNT || "GSL00002";
      const result = await addServicePowerNote({
        callNo: ticketNo,
        note: noteBody,
        addedBy: servicerAccount,
        isInternal,
      });
      if (!result.success) {
        setRunningNotePostError(result.error || "Failed to post note to ServicePower.");
        return;
      }
      // Optimistically append to the local thread; the next refresh will sync.
      setRunningNotes((prev) => [
        ...prev,
        {
          date: new Date().toISOString(),
          body: noteBody,
          addedBy: servicerAccount,
          isInternal,
        },
      ]);
      setNewRunningNote("");
      // Trigger a fresh fetch so SP-formatted timestamps land in place.
      void loadRunningNotes();
    } catch (err) {
      setRunningNotePostError(err instanceof Error ? err.message : String(err));
    } finally {
      setPostingRunningNote(false);
    }
  };

  const openVisitEditModal = (entry: VisitLogEntry) => {
    // Locked (superseded) visits are still editable — notes, diagnosis,
    // schedule, etc. can all be corrected — just not the Repair Status,
    // which stays "OP-Reschedule Follow up" (see the Repair Status field
    // below). isLatestVisit already keeps any edit to a non-latest visit
    // from touching the ticket's live status/assignment, regardless of
    // which fields changed, so this is safe to allow.
    loadVisitForEdit(entry);
    setIsVisitModalOpen(true);
  };

  const loadVisitForEdit = (entry: VisitLogEntry) => {
    setVisitFormMode("edit");
    setEditingVisitId(entry.id);
    // Preserve the entry's actual stored value for every field, including
    // when it's blank — these four (status, actionType, visited,
    // notCompleted) previously fell back to a non-blank default ("Visited"/
    // "No") whenever the stored value was empty. status/visited/
    // notCompleted have no visible form control at all, so that default
    // silently overwrote a blank field with a fabricated value on every
    // save, no matter what the user actually edited.
    setNewVisitStatus(entry.status || "");
    setNewVisitNote(entry.note || "");
    setNewVisitScheduleDate(entry.scheduleDate || "");
    setNewVisitTechnician(entry.technician || "");
    setNewVisitSecondTechnician(entry.secondTechnician || "");
    setNewVisitTimeSlot(entry.timeSlot || "");
    setNewVisitActivity(entry.activity || "");
    setNewVisitActionType(entry.actionType || "");
    setNewVisitRepairStatus(entry.repairStatus || "");
    setNewVisitRepairType(entry.repairType || "");
    setNewVisitReclaim(entry.reclaim || "");
    setNewVisitVisited(entry.visited || "");
    setNewVisitNotCompleted(entry.notCompleted || "");
    setNewVisitSymptomCx(entry.symptomCx || "");
    setNewVisitDiagnosis(entry.diagnosis || "");
    setNewVisitSymptomTech(entry.symptomTech || "");
    setNewVisitResolution(
      entry.resolution
        ? composeServicePerformed(parseServicePerformed(entry.resolution))
        : composeServicePerformed(emptyServicePerformed()),
    );
    setNewVisitNonCompletionReason(entry.nonCompletionReason || "");
    setNewVisitTriageNote(entry.triageNote || "");
    setNewVisitSchedNotes(entry.schedNotes || "");
  };

  const loadVisitForView = (entry: VisitLogEntry) => {
    setVisitFormMode("view");
    setEditingVisitId(null);
    setViewingVisitEntry(entry);
  };

  const deleteVisitLogEntry = async (visitId: string) => {
    if (!confirm("Remove this visit log entry?")) return;

    const entryToDelete = visitLogEntries.find((entry) => entry.id === visitId) ?? null;
    if (!entryToDelete) return;

    // Deleting the current latest visit (visitLogEntries[0] — newest-first)
    // un-supersedes whichever visit is now the latest: unlock it and put its
    // repair status back in the driver's seat for the ticket's status.
    const wasLatest = visitLogEntries[0]?.id === visitId;
    const remaining = visitLogEntries.filter((entry) => entry.id !== visitId);
    const newLatest = wasLatest ? remaining[0] ?? null : null;
    const unlockedVisit: VisitLogEntry | null = newLatest && newLatest.locked
      ? { ...newLatest, locked: false }
      : null;

    try {
      await sbDeleteTicketVisit(visitId);
      if (unlockedVisit) {
        await sbUpdateTicketVisit(unlockedVisit.id, unlockedVisit as any);
        if (unlockedVisit.repairStatus) {
          await sbUpdateTicketStatus(ticketNo, unlockedVisit.repairStatus).catch((e) =>
            console.warn("status update skipped:", e)
          );
        }
      }
    } catch (err) {
      console.error("Failed to delete visit:", err);
      alert(`Failed to delete visit: ${err instanceof Error ? err.message : "Unknown error"}`);
      return;
    }

    setVisitLogEntries((entries) => {
      const next = entries.filter((entry) => entry.id !== visitId);
      return unlockedVisit ? next.map((entry) => (entry.id === unlockedVisit.id ? unlockedVisit : entry)) : next;
    });
    appendAuditEntry({
      by: currentEditor,
      action: "Deleted visit log",
      field: "Visit Log",
      before: summarizeVisitEntry(entryToDelete),
      after: "Removed",
    });
    if (unlockedVisit) {
      appendAuditEntry({
        by: currentEditor,
        action: "Unlocked visit after deletion",
        field: "Visit Log",
        before: `Visit ${unlockedVisit.visitNo} - locked`,
        after: `Visit ${unlockedVisit.visitNo} - unlocked, now the latest visit`,
      });
    }

    if (editingVisitId === visitId) {
      clearVisitForm();
    }
  };

  const closeVisitView = () => {
    setViewingVisitEntry(null);
    setVisitFormMode("edit");
  };

  // Part viewing functions
  const loadPartForView = (part: PartTransactionRow) => {
    setViewingPartEntry(part);
    setIsPartModalOpen(true);
  };

  const closePartView = () => {
    setViewingPartEntry(null);
    setIsPartModalOpen(false);
  };

  // Submit PO for a part
  const submitPartPO = async (part: PartTransactionRow) => {
    // Check if part already has a PO
    if (part.poNo) {
      alert(`This part already has PO #${part.poNo}. Cannot create duplicate PO.`);
      return;
    }

    // Check if status is already "PO Made"
    if (part.status === 'PO Made') {
      alert('This part already has status "PO Made". Cannot create duplicate PO.');
      return;
    }

    if (!confirm(`Submit PO for part ${part.partNo}?`)) return;

    // Create PO from part
    const partOrder = createPartOrderFromTicket(ticketNo, part);
    await savePartOrder(partOrder);

    // Persist the part's status/PO change to Supabase
    const updatedPart = {
      ...part,
      status: 'PO Made',
      poNo: partOrder.poNo,
      poDate: partOrder.poDate,
    };
    try {
      await sbUpdateTicketPart(part.id, updatedPart as any);
    } catch (err) {
      console.error("Failed to update part PO:", err);
      alert(`Failed to save PO on part: ${err instanceof Error ? err.message : "Unknown error"}`);
      return;
    }

    // Update part status to "PO Made" and add PO number (local state)
    const updatedParts = partRows.map(p => (p.id === part.id ? updatedPart : p));
    setPartRows(updatedParts);

    // Add audit entry
    appendAuditEntry({
      by: currentEditor,
      action: "Submitted PO",
      field: "Part Transaction",
      before: `${part.partNo} - Status: ${part.status || 'No status'}`,
      after: `${part.partNo} - Status: PO Made - PO #: ${partOrder.poNo}`,
    });

    alert(`PO ${partOrder.poNo} created successfully! View it in Part Order page.`);
  };

  // Helper: silent batch submission for non-Marcone parts (existing legacy
  // path). Creates one PO per part, stamps PO Made + PO#, persists to
  // Supabase, and appends audit entries. Returns the list of PO numbers
  // created so the caller can surface them in the success toast.
  const submitSilentPOs = async (parts: PartTransactionRow[]): Promise<string[]> => {
    if (parts.length === 0) return [];
    const poNumbers: string[] = [];
    const updatedRows: PartTransactionRow[] = [];
    const ordersToSave: ReturnType<typeof createPartOrderFromTicket>[] = [];
    const updatedParts = partRows.map(part => {
      const needsPO = parts.some(p => p.id === part.id);
      if (needsPO) {
        const partOrder = createPartOrderFromTicket(ticketNo, part);
        ordersToSave.push(partOrder);
        poNumbers.push(partOrder.poNo);

        appendAuditEntry({
          by: currentEditor,
          action: "Submitted PO (Batch)",
          field: "Part Transaction",
          before: `${part.partNo} - Status: ${part.status || 'No status'}`,
          after: `${part.partNo} - Status: PO Made - PO #: ${partOrder.poNo}`,
        });

        const updated = {
          ...part,
          status: 'PO Made',
          poNo: partOrder.poNo,
          poDate: partOrder.poDate,
        };
        updatedRows.push(updated);
        return updated;
      }
      return part;
    });

    try {
      await Promise.all(ordersToSave.map((o) => savePartOrder(o)));
    } catch (err) {
      console.error("Failed to save some POs:", err);
    }
    try {
      await Promise.all(updatedRows.map((p) => sbUpdateTicketPart(p.id, p as any)));
    } catch (err) {
      console.error("Failed to persist batch POs:", err);
      alert(`Some PO updates failed to save: ${err instanceof Error ? err.message : "Unknown error"}`);
    }
    setPartRows(updatedParts);
    return poNumbers;
  };

  // Submit POs for all parts that need them. Splits Marcone parts (which
  // open the Marcone Parts Order modal for CSR review) from non-Marcone
  // parts (which go through the existing silent batch flow).
  // Practice ticket (Guides tours): every parts action stops here — Submit POs
  // could otherwise open the Marcone/Encompass popup and place a real order.
  const practiceBlocked = () => {
    if (ticketNo !== PRACTICE_TICKET_NO) return false;
    alert("This is the practice ticket for Guides — nothing here is saved or ordered. Open a real ticket to do this for real.");
    return true;
  };

  const submitAllPOs = async () => {
    if (practiceBlocked()) return;
    if (!canOrderParts) {
      alert("Only Parts Team Leader, Parts Manager, Admin, or Super Admin can submit part orders.");
      return;
    }
    // First, fix any parts that have a PO number but still say Need PO / no status
    const partsToFix = partRows.filter(shouldBePoMade);
    if (partsToFix.length > 0) {
      const fixedParts = partRows.map(part => {
        if (shouldBePoMade(part)) {
          appendAuditEntry({
            by: currentEditor,
            action: "Auto-corrected status",
            field: "Part Transaction",
            before: `${part.partNo} - Status: ${part.status || 'No status'} - PO #: ${part.poNo}`,
            after: `${part.partNo} - Status: PO Made - PO #: ${part.poNo}`,
          });
          return { ...part, status: 'PO Made' };
        }
        return part;
      });
      setPartRows(fixedParts);
      // Persist the status fixes
      await Promise.all(
        partsToFix.map((part) =>
          sbUpdateTicketPart(part.id, { ...part, status: 'PO Made' } as any).catch((e) =>
            console.warn("status fix persist skipped:", e)
          )
        )
      );
    }

    // Filter parts that need PO
    const partsNeedingPO = partRows.filter(part =>
      !part.poNo &&
      part.status !== 'PO Made' &&
      part.status !== 'Cancelled' &&
      (part.status === 'Need PO' || part.status === 'Tech Pickup' || part.status === 'Part Ready' || !part.status)
    );

    if (partsNeedingPO.length === 0) {
      if (partsToFix.length === 0) {
        alert('No parts need PO submission. All parts either already have POs or are cancelled.');
      }
      return;
    }

    // Split: Marcone and Encompass each go through their own review modal
    // (same component, different data + submit handler); everything else
    // takes the silent batch path so the user isn't blocked on confirming
    // each distributor separately.
    const marconeParts = partsNeedingPO.filter((p) => isMarconeDist(p.partDist));
    const encompassParts = partsNeedingPO.filter((p) => isEncompassDist(p.partDist));
    const otherParts = partsNeedingPO.filter((p) => !isMarconeDist(p.partDist) && !isEncompassDist(p.partDist));

    // Kick off silent submission for everything else immediately; the modal
    // opening doesn't need to wait on it. If sets are non-empty we surface
    // a combined success message after the modal(s) close.
    let silentPoNumbers: string[] = [];
    if (otherParts.length > 0) {
      silentPoNumbers = await submitSilentPOs(otherParts);
    }

    if (marconeParts.length > 0) setMarconeModal({ open: true, parts: marconeParts });
    if (encompassParts.length > 0) setEncompassModal({ open: true, parts: encompassParts });
    if (marconeParts.length > 0 || encompassParts.length > 0) return;

    // No Marcone/Encompass parts — show the silent-only result.
    if (silentPoNumbers.length > 0) {
      alert(`${silentPoNumbers.length} PO(s) created successfully:\n${silentPoNumbers.join('\n')}\n\nView them in Part Order page.`);
    }
  };

  // The distributor took the order but AHS couldn't fully record it
  // (OrderPlacedNotSavedError). Close the order window instead of leaving
  // Place Order clickable (a retry would order the parts twice), reload
  // the parts so the grid shows what did save, and say what to fix by hand.
  const handleOrderPlacedNotSaved = async (err: OrderPlacedNotSavedError, distributor: string, close: () => void) => {
    appendAuditEntry({
      by: currentEditor,
      action: `Submitted PO (${distributor} Modal) - not fully saved`,
      field: "Part Transaction",
      before: `PO #: ${err.poNo}`,
      after: err.message,
    });
    try {
      const parts = await sbGetTicketParts(ticketNo);
      setPartRows(parts as any);
    } catch (refreshErr) {
      console.warn(`Failed to refresh parts after ${distributor} order:`, refreshErr);
    }
    close();
    alert(err.message);
  };

  // Handler the Marcone Parts Order modal calls when the user clicks Place
  // Order. Routes to placeMarconeOrder, reloads parts from Supabase so the
  // grid reflects the canonical state, then closes the modal.
  const handleMarconePlaceOrder = async (payload: MarconeOrderPayload) => {
    let result: Awaited<ReturnType<typeof placeMarconeOrder>>;
    try {
      result = await placeMarconeOrder(payload);
    } catch (err) {
      if (err instanceof OrderPlacedNotSavedError) {
        await handleOrderPlacedNotSaved(err, "Marcone", () => setMarconeModal({ open: false, parts: [] }));
        return;
      }
      throw err; // nothing was ordered — the modal shows it and the user can retry
    }
    const { poNo, marconeOrderNo } = result;
    // Audit log every line so reviewers can see who did what.
    for (const line of payload.lineItems) {
      const after = [
        `${line.partNumber}`,
        `Status: ${orderedPartStatus(payload)}`,
        `PO #: ${poNo}`,
        `Ship: ${payload.shipMethod}`,
        marconeOrderNo ? `Marcone Order: ${marconeOrderNo}` : null,
      ].filter(Boolean).join(" - ");
      appendAuditEntry({
        by: currentEditor,
        action: "Submitted PO (Marcone Modal)",
        field: "Part Transaction",
        before: `${line.partNumber}`,
        after,
      });
    }
    // Reload parts so the grid picks up the new statuses + PO numbers
    // + Marcone Order # the order returned. ETA / tracking / invoice
    // come from /orders/orderstatus once Marcone has shipped.
    try {
      const parts = await sbGetTicketParts(ticketNo);
      setPartRows(parts as any);
    } catch (err) {
      console.warn("Failed to refresh parts after Marcone order:", err);
    }
    setMarconeModal({ open: false, parts: [] });
    const summary = [
      `Marcone PO ${poNo} placed — ${payload.lineItems.length} part${payload.lineItems.length === 1 ? "" : "s"}.`,
      marconeOrderNo ? `Marcone Order #: ${marconeOrderNo}` : null,
      payload.toCustomerHome ? `Shipping to the customer's home. Part status: ${orderedPartStatus(payload)}.` : null,
      "ETA, tracking, and invoice # will populate once Marcone ships.",
    ].filter(Boolean).join("\n");
    alert(summary);
  };

  // Handler the Encompass Parts Order modal calls when the user clicks
  // Place Order. Mirrors handleMarconePlaceOrder exactly — same modal
  // component, different vendor call underneath.
  const handleEncompassPlaceOrder = async (payload: MarconeOrderPayload) => {
    let result: Awaited<ReturnType<typeof placeEncompassOrder>>;
    try {
      result = await placeEncompassOrder(payload);
    } catch (err) {
      if (err instanceof OrderPlacedNotSavedError) {
        await handleOrderPlacedNotSaved(err, "Encompass", () => setEncompassModal({ open: false, parts: [] }));
        return;
      }
      throw err; // nothing was ordered — the modal shows it and the user can retry
    }
    const { poNo, encompassOrderNo } = result;
    for (const line of payload.lineItems) {
      const after = [
        `${line.partNumber}`,
        `Status: ${orderedPartStatus(payload)}`,
        `PO #: ${poNo}`,
        `Ship: ${payload.shipMethod}`,
        encompassOrderNo ? `Encompass Order: ${encompassOrderNo}` : null,
      ].filter(Boolean).join(" - ");
      appendAuditEntry({
        by: currentEditor,
        action: "Submitted PO (Encompass Modal)",
        field: "Part Transaction",
        before: `${line.partNumber}`,
        after,
      });
    }
    try {
      const parts = await sbGetTicketParts(ticketNo);
      setPartRows(parts as any);
    } catch (err) {
      console.warn("Failed to refresh parts after Encompass order:", err);
    }
    setEncompassModal({ open: false, parts: [] });
    const summary = [
      `Encompass PO ${poNo} placed — ${payload.lineItems.length} part${payload.lineItems.length === 1 ? "" : "s"}.`,
      encompassOrderNo ? `Encompass Order #: ${encompassOrderNo}` : null,
      payload.toCustomerHome ? `Shipping to the customer's home. Part status: ${orderedPartStatus(payload)}.` : null,
      "ETA, tracking, and invoice # will populate once Encompass ships.",
    ].filter(Boolean).join("\n");
    alert(summary);
  };

  // ── Truck Stock batch flow ──
  // Open the Truck Stock modal with every part on the ticket that
  // currently needs a PO. The modal itself fetches the matching
  // truck_stock rows and lets the user pick a source branch per part.
  const openTruckStockBatch = () => {
    if (practiceBlocked()) return;
    if (partsEditDisabled) {
      alert(`Parts are locked because this ticket is "${ticket?.status}". Only Parts / Claims / Admin / Manager / Branch Manager roles can edit them.`);
      return;
    }
    const candidates = partRows.filter((part) =>
      !part.poNo &&
      part.status !== "PO Made" &&
      part.status !== "Cancelled" &&
      (part.status === "Need PO" || part.status === "Tech Pickup" || part.status === "Part Ready" || !part.status),
    );
    if (candidates.length === 0) {
      alert("No parts currently need PO. Nothing to source from Truck Stock.");
      return;
    }
    setTruckStockModal({ open: true, parts: candidates });
  };

  // Pull the requested parts from truck_stock. Every pull — regardless of
  // who requests it, including Admin/Parts Manager themselves — reserves
  // the stock immediately (so a second requester can't also claim the same
  // units) but leaves the Part Transaction line "Need PO" and lands a
  // pending row in truck_stock_pull_requests. It only becomes PO Made once
  // someone with approval authority acts on it from the Truck Stock
  // Requests tab (see migration 0047 / truckStockRequests.ts) — submitting
  // and approving are always separate steps, even for the same person.
  const handleTruckStockBatchConfirm = async (selections: TruckStockBatchSelection[]) => {
    if (!ticketDbId) return;
    const { decrementTruckStock } = await import("@/lib/supabase/truckStock");
    const { createTruckStockPullRequest } = await import("@/lib/supabase/truckStockRequests");
    const { notifyPartsManagerOfPullRequest } = await import("@/lib/truckStockNotify");
    const today = todayISO();
    const updates: Array<{ partId: string; nextRow: PartTransactionRow; branch: string; pulled: number; storage: string; requestId?: string }> = [];

    // Step 1: reserve stock for each selection. If any one fails we stop
    // and surface the error — earlier successful decrements stay applied
    // (Supabase doesn't have a multi-row transactional client here, and
    // the source rows are independent).
    for (const sel of selections) {
      const part = truckStockModal.parts.find((p) => p.id === sel.partId);
      if (!part) continue;
      try {
        await decrementTruckStock({
          branch: sel.branch,
          partNo: part.partNo,
          qty: sel.quantity,
        });
      } catch (err) {
        throw new Error(`${part.partNo}: ${err instanceof Error ? err.message : String(err)}`);
      }

      const noteAdd = `Truck Stock pull requested: ${sel.quantity} from ${sel.branch}${sel.storageLocation ? ` @ ${sel.storageLocation}` : ""} on ${today} — pending Parts Manager approval.`;
      const nextRow: PartTransactionRow = {
        ...part,
        note: part.note ? `${part.note}\n${noteAdd}` : noteAdd,
        lastModifiedBy: currentEditor,
      };
      const update: { partId: string; nextRow: PartTransactionRow; branch: string; pulled: number; storage: string; requestId?: string } =
        { partId: sel.partId, nextRow, branch: sel.branch, pulled: sel.quantity, storage: sel.storageLocation };
      updates.push(update);
      try {
        update.requestId = await createTruckStockPullRequest({
          ticketId: ticketDbId,
          partId: part.id,
          partNo: part.partNo,
          branch: sel.branch,
          storageLocation: sel.storageLocation,
          quantity: sel.quantity,
        });
      } catch (err) {
        console.error(`Failed to create Truck Stock pull request for ${part.partNo}:`, err);
      }
    }

    // Step 2: persist each updated part row to Supabase.
    for (const u of updates) {
      try {
        await sbUpdateTicketPart(u.partId, u.nextRow as any);
      } catch (err) {
        console.warn(`Failed to persist truck-stock update for ${u.nextRow.partNo}:`, err);
      }
      appendAuditEntry({
        by: currentEditor,
        action: "Requested Truck Stock Pull",
        field: PART_FIELD_LABELS.status,
        before: "Need PO",
        after: `${u.nextRow.partNo} - Pending Parts Manager approval - From: ${u.branch}${u.storage ? ` @ ${u.storage}` : ""}`,
      });
    }

    // Step 3: apply updates locally so the grid refreshes immediately.
    setPartRows((prev) =>
      prev.map((row) => {
        const u = updates.find((x) => x.partId === row.id);
        return u ? u.nextRow : row;
      }),
    );
    setTruckStockModal({ open: false, parts: [] });

    // Step 4: notify every Parts Manager a decision is needed.
    for (const u of updates) {
      void notifyPartsManagerOfPullRequest({
        actorName: currentUserName || currentUserEmail || "Someone",
        ticketNo,
        partNo: u.nextRow.partNo,
        qty: u.pulled,
        branch: u.branch,
        storageLocation: u.storage,
        requestId: u.requestId,
      });
    }

    alert(
      `Requested ${updates.length} part${updates.length === 1 ? "" : "s"} from Truck Stock. The Parts Manager has been notified and needs to approve before ${updates.length === 1 ? "it's" : "they're"} marked PO Made.`,
    );
  };

  // ── Sync parts from ServicePower running notes ──
  // The warranty company (Squaretrade / Allstate) posts structured
  // part-order and tracking notes onto the SP work order. This handler
  // parses those notes, creates a Need-PO part row for each new part the
  // claims team announced, and overlays tracking number + carrier onto
  // existing rows when a "tracking details" note arrives.
  const [syncingNotesParts, setSyncingNotesParts] = useState(false);

  const syncPartsFromNotes = useCallback(async () => {
    if (!ticketNo) return;
    if (ticketNo === PRACTICE_TICKET_NO) {
      alert("This is the practice ticket for Guides — nothing here is saved or ordered. Open a real ticket to do this for real.");
      return;
    }
    if (runningNotes.length === 0) {
      alert("No ServicePower running notes loaded yet. Hit Refresh on Customer Notes first.");
      return;
    }
    const { aggregateSquaretradeParts } = await import("@/lib/squaretradeNotesParser");
    const parsed = aggregateSquaretradeParts(runningNotes);
    if (parsed.size === 0) {
      alert("No part-order or tracking notes found in this ticket's ServicePower thread.");
      return;
    }

    setSyncingNotesParts(true);
    try {
      // Snapshot current rows so duplicate part numbers update in place.
      const byPartNo = new Map<string, PartTransactionRow>();
      for (const row of partRows) {
        const key = String(row.partNo || "").trim().toUpperCase();
        if (key && !byPartNo.has(key)) byPartNo.set(key, row);
      }

      const insertions: PartTransactionRow[] = [];
      const updates: Array<{ id: string; next: PartTransactionRow }> = [];

      // Squaretrade tickets carry SQTRADE-style claim-to. Fall back to
      // whatever the user typically uses (Squaretrade dist).
      const claimTo = "Squaretrade";
      const partDist = "Squaretrade";

      for (const p of parsed.values()) {
        const key = p.partNo.toUpperCase();
        const existing = byPartNo.get(key);
        if (existing) {
          // Merge tracking / description / quantity onto the existing
          // row, but only when SP actually has something new to give us.
          // Manual edits on our side always win — we never overwrite a
          // tracking number, description, or quantity the dispatcher
          // already typed.
          const next: PartTransactionRow = {
            ...existing,
            partDesc: existing.partDesc || p.partDesc,
            quantity: existing.quantity || p.quantity || "1",
            inTracking: existing.inTracking || p.trackingNumber,
            note: existing.note ||
              [p.shippingProvider && `Carrier: ${p.shippingProvider}`, p.requiresReturn && `Requires return: ${p.requiresReturn}`]
                .filter(Boolean)
                .join(" | "),
            lastModifiedBy: currentEditor,
          };
          // Skip the round-trip if nothing actually changed — keeps
          // already-tracked parts (e.g. WE04X24719 already has its
          // tracking number) from being touched and from inflating the
          // "N rows updated" alert.
          const sameAsExisting =
            next.partDesc === existing.partDesc &&
            next.quantity === existing.quantity &&
            next.inTracking === existing.inTracking &&
            next.note === existing.note;
          if (sameAsExisting) continue;
          updates.push({ id: existing.id, next });
          continue;
        }

        const newId =
          typeof crypto !== "undefined" && typeof crypto.randomUUID === "function"
            ? crypto.randomUUID()
            : `${Date.now()}-${Math.random().toString(16).slice(2, 10)}`;

        const nextRow: PartTransactionRow = {
          id: newId,
          partNo: p.partNo,
          partDist,
          partDesc: p.partDesc,
          poNo: "",
          poDate: "",
          invoiceNo: "",
          invoiceDate: "",
          quantity: p.quantity || "1",
          partPrice: "",
          coreValue: "",
          shipCost: "",
          markup: "",
          totalMarkup: "",
          claimTo,
          status: "Need PO",
          note: [
            "Imported from SP customer notes",
            p.shippingProvider && `Carrier: ${p.shippingProvider}`,
            p.requiresReturn && `Requires return: ${p.requiresReturn}`,
          ].filter(Boolean).join(" | "),
          visitId: "",
          orderNo: "",
          eta: "",
          inTracking: p.trackingNumber,
          raDate: "",
          raNo: "",
          outTracking: "",
          creditNo: "",
          hold: "No",
          cxPaid: "No",
          createdBy: currentEditor,
          lastModifiedBy: currentEditor,
        };
        insertions.push(nextRow);
      }

      // Persist updates first (cheaper roundtrips) then new rows.
      for (const u of updates) {
        try {
          await sbUpdateTicketPart(u.id, u.next as any);
        } catch (err) {
          console.error("Failed to update part from notes:", err);
        }
      }
      const insertedWithIds: PartTransactionRow[] = [];
      for (const row of insertions) {
        try {
          const saved = await sbAddTicketPart(ticketNo, row as any);
          insertedWithIds.push({ ...row, id: saved.id });
        } catch (err) {
          console.error("Failed to insert part from notes:", err);
        }
      }

      // Reflect changes in the grid immediately. Newly inserted rows go at
      // the end, not the front — P1..Pn are assigned by array position (see
      // the `P{index + 1}` label in the parts table) and P1 must stay the
      // oldest part.
      setPartRows((prev) => {
        const next = prev.map((row) => {
          const u = updates.find((x) => x.id === row.id);
          return u ? u.next : row;
        });
        return [...next, ...insertedWithIds];
      });

      // Audit log entries so the timeline shows who imported what.
      for (const row of insertedWithIds) {
        appendAuditEntry({
          by: currentEditor,
          action: "Imported part from SP customer notes",
          field: "Part Transaction",
          before: "—",
          after: `${row.partNo} - ${row.partDesc || "(no description)"} - Qty ${row.quantity} - Need PO`,
        });
      }
      for (const u of updates) {
        appendAuditEntry({
          by: currentEditor,
          action: "Updated part tracking from SP notes",
          field: "Part Transaction",
          before: u.id,
          after: `${u.next.partNo} - Tracking: ${u.next.inTracking || "(none)"}`,
        });
      }

      alert(
        `Sync complete: added ${insertedWithIds.length} new part${insertedWithIds.length === 1 ? "" : "s"}, updated ${updates.length} existing row${updates.length === 1 ? "" : "s"}.`,
      );
    } finally {
      setSyncingNotesParts(false);
    }
  }, [ticketNo, runningNotes, partRows, currentEditor]);

  // ── Sync from Assurant Claim ──
  // When the ticket is an Assurant-flagged claim that's already been
  // claimed on ServicePower's claims portal, the API exposes payment
  // breakdown (paidLaborAmount, paidPartsAmount, etc.) plus the claim
  // number + status. This handler pulls that data and stamps it onto
  // the part transactions so the Claims team doesn't have to retype
  // anything. Only enabled for tickets whose account looks like
  // Assurant and whose status mentions "claim".
  const [syncingClaim, setSyncingClaim] = useState(false);

  const isAssurantClaimedTicket = useMemo(() => {
    const account = String(ticket?.account || "").toLowerCase();
    const status = String(ticket?.status || "").toLowerCase();
    const brand = String(ticket?.brand || "").toLowerCase();
    const claimCompany = String(ticket?.claimCompany || "").toLowerCase();
    // Direct-service manufacturers run their own claim portals — they should
    // never go through Assurant's retrieveClaim even when the Work Order
    // Source string happens to contain "assurant" (e.g. legacy data, or a
    // typo in SP). If the manufacturer or claim company is Electrolux /
    // Frigidaire / GE, treat as direct-service and hide the Assurant Sync
    // from Claim button.
    const DIRECT_SERVICE_BRANDS = [
      "electrolux", "frigidaire", "ge appliance", "general electric",
    ];
    if (
      DIRECT_SERVICE_BRANDS.some((b) => brand.includes(b)) ||
      DIRECT_SERVICE_BRANDS.some((b) => claimCompany.includes(b))
    ) {
      return false;
    }
    if (!account.includes("assurant") && !claimCompany.includes("assurant")) return false;
    return status.includes("claim");
  }, [ticket?.account, ticket?.status, ticket?.brand, ticket?.claimCompany]);

  const syncFromClaim = useCallback(async () => {
    if (!ticketNo) return;
    if (!isAssurantClaimedTicket) {
      alert(
        "Sync from Claim is only available on Assurant tickets whose status indicates the claim has been filed.",
      );
      return;
    }
    setSyncingClaim(true);
    try {
      const { retrieveClaim } = await import("@/lib/servicePowerApiClient");
      // ServicePower's claim retrieval API needs:
      //   - manufacturerName (Assurant variants)
      //   - serviceCenterNumber (our servicer ID that Assurant issued us)
      //   - one of: callNumber / claimNumber / claimIdentifier
      // We try every reasonable combination so we land on whichever
      // permutation SP's tenant happens to accept.
      const manufacturerNames = ["ASSURANT", "ASSURANT SOLUTIONS", "Assurant"];
      // Service-center numbers to try in order. Empty string means
      // "let the server pick its default" (env-driven). Concrete numeric
      // values pulled from the ticket's stored servicer credentials.
      const serviceCenterCandidates = [
        "",
        ticket?.accountNo || "",
        "GSL00002",
      ].filter((v, i, arr) => arr.indexOf(v) === i); // de-dupe
      const queries: Array<{ label: string; params: Record<string, string> }> = [];
      for (const m of manufacturerNames) {
        for (const sc of serviceCenterCandidates) {
          const scLabel = sc ? ` / sc=${sc}` : "";
          queries.push({ label: `${m}${scLabel} / callNumber`, params: { callNumber: ticketNo, manufacturerName: m, ...(sc ? { serviceCenterNumber: sc } : {}) } });
          queries.push({ label: `${m}${scLabel} / claimNumber`, params: { claimNumber: ticketNo, manufacturerName: m, ...(sc ? { serviceCenterNumber: sc } : {}) } });
          queries.push({ label: `${m}${scLabel} / claimIdentifier`, params: { claimIdentifier: ticketNo, manufacturerName: m, ...(sc ? { serviceCenterNumber: sc } : {}) } });
        }
      }

      const attempts: Array<{ label: string; responseCode?: string; claimCount: number; messages?: string }> = [];
      let result: Awaited<ReturnType<typeof retrieveClaim>> | null = null;
      let usedQuery = "";

      for (const q of queries) {
        try {
          const r = await retrieveClaim(q.params as any);
          attempts.push({
            label: q.label,
            responseCode: r.responseCode,
            claimCount: r.claims?.length ?? 0,
            messages: r.messages?.map((m) => m.message).join("; "),
          });
          if (r.responseCode === "OK" && r.claims && r.claims.length > 0) {
            result = r;
            usedQuery = q.label;
            break;
          }
        } catch (err) {
          attempts.push({
            label: q.label,
            responseCode: "ERR",
            claimCount: 0,
            messages: err instanceof Error ? err.message : String(err),
          });
        }
      }

      if (!result) {
        // Log every attempt so we can see exactly what SP returned for
        // each query shape (the SP responseCode / messages help diagnose
        // whether we hit the wrong field or the wrong environment).
        console.error("[syncFromClaim] All retrieveClaim attempts failed", attempts);
        const summary = attempts
          .map((a) => `${a.label}: ${a.responseCode || "?"} (${a.claimCount} claims)${a.messages ? ` — ${a.messages}` : ""}`)
          .join("\n");
        alert(
          `No claim found on ServicePower for ticket #${ticketNo}.\n\n` +
          `Tried:\n${summary}\n\n` +
          `If the claim exists in SP HUB, the API may need a different query field or a different environment. ` +
          `Open DevTools Console for the raw responses.`,
        );
        return;
      }

      console.info(`[syncFromClaim] Matched via ${usedQuery}:`, result.claims);

      // Use the most-recent claim entry (claims for the same call get
      // batched / re-submitted; the last one carries the latest payment
      // breakdown).
      const claim = [...(result.claims ?? [])].sort((a, b) =>
        String(b.editedDate || b.receivedDate || "").localeCompare(
          String(a.editedDate || a.receivedDate || ""),
        ),
      )[0];
      if (!claim) {
        alert("ServicePower returned an empty claim list. Nothing to sync.");
        return;
      }

      // Pretty money formatter shared with the audit log entries.
      const money = (n: number) =>
        Number.isFinite(n) ? `$${n.toFixed(2)}` : "$0.00";
      const fmtDate = (yyyymmdd: string) => {
        if (!yyyymmdd || yyyymmdd.length !== 8) return yyyymmdd || "";
        return `${yyyymmdd.slice(0, 4)}-${yyyymmdd.slice(4, 6)}-${yyyymmdd.slice(6, 8)}`;
      };

      // Build a single audit-friendly summary line we can reuse on every
      // part-row note and the audit entry.
      const summary =
        `Claim #${claim.claimNumber} — ${claim.claimStatusDescription || claim.claimStatusCode}. ` +
        `Paid: ${money(claim.paymentAmount)} (Labor ${money(claim.paidLaborAmount)} · Parts ${money(claim.paidPartsAmount)} · Travel ${money(claim.paidTravelAmount)}). ` +
        `Payment date ${fmtDate(claim.paymentDate)}.`;

      // Update every existing part row. If there are no rows yet, just
      // record a single audit entry — there's nothing to stamp parts on.
      const updates: Array<{ id: string; next: PartTransactionRow }> = [];
      for (const row of partRows) {
        const next: PartTransactionRow = {
          ...row,
          status: "Claimed",
          claimTo: row.claimTo || claim.brandName || "Assurant",
          creditNo: row.creditNo || claim.claimNumber,
          cxPaid: claim.paymentAmount > 0 ? "Yes" : row.cxPaid,
          note: row.note ? `${row.note}\n${summary}` : summary,
          lastModifiedBy: currentEditor,
        };
        // Skip if nothing actually changed.
        const same =
          next.status === row.status &&
          next.claimTo === row.claimTo &&
          next.creditNo === row.creditNo &&
          next.cxPaid === row.cxPaid &&
          next.note === row.note;
        if (!same) updates.push({ id: row.id, next });
      }

      for (const u of updates) {
        try {
          await sbUpdateTicketPart(u.id, u.next as any);
        } catch (err) {
          console.error("Failed to update part from claim:", err);
        }
      }

      setPartRows((prev) =>
        prev.map((row) => {
          const u = updates.find((x) => x.id === row.id);
          return u ? u.next : row;
        }),
      );

      appendAuditEntry({
        by: currentEditor,
        action: "Synced from Assurant Claim",
        field: "Part Transaction",
        before: `${partRows.length} part rows`,
        after: summary,
      });

      alert(
        `Synced from claim:\n\n${summary}\n\n` +
        `${updates.length} part row${updates.length === 1 ? "" : "s"} updated.`,
      );
    } catch (err) {
      console.error("[syncFromClaim] failed:", err);
      alert(
        `Failed to retrieve claim from ServicePower: ${err instanceof Error ? err.message : String(err)}`,
      );
    } finally {
      setSyncingClaim(false);
    }
  }, [ticketNo, isAssurantClaimedTicket, partRows, currentEditor]);

  // Alert message system — real Supabase-backed (ticket_alerts).
  const addAlertMessage = async () => {
    const text = newAlertMessage.trim();
    if (!text || !ticketDbId) return;
    try {
      const alertEntry = await addTicketAlert(ticketDbId, {
        text,
        showInternal: newAlertShowInternal,
        mobilePopup: newAlertMobilePopup,
        createdBy: myProfileId,
      });
      setAlertMessages((messages) => [alertEntry, ...messages]);
      appendAuditEntry({
        by: currentEditor,
        action: "Added alert message",
        field: "Alert Messages",
        before: "—",
        after: text,
      });
      setNewAlertMessage("");
      setNewAlertShowInternal(true);
      setNewAlertMobilePopup(false);
    } catch (err) {
      console.error("addAlertMessage failed:", err);
      alert(`Failed to save alert: ${err instanceof Error ? err.message : String(err)}`);
    }
  };

  const removeAlertMessage = async (alertId: string) => {
    const alertToRemove = alertMessages.find((msg) => msg.id === alertId);
    if (!alertToRemove || !confirm("Remove this alert message?")) return;
    try {
      await removeTicketAlert(alertId);
      setAlertMessages((messages) => messages.filter((msg) => msg.id !== alertId));
      appendAuditEntry({
        by: currentEditor,
        action: "Removed alert message",
        field: "Alert Messages",
        before: alertToRemove.text,
        after: "Removed",
      });
    } catch (err) {
      console.error("removeAlertMessage failed:", err);
      alert(`Failed to remove alert: ${err instanceof Error ? err.message : String(err)}`);
    }
  };

  const closeVisitModal = () => {
    setIsVisitModalOpen(false);
    clearVisitForm();
  };

  // Part Transaction lock: once the ticket has been Claimed or Data Closed,
  // only the Claims department (or Naveen) is allowed to change a part
  // status. Anyone else who tries triggers a notification to Naveen / Ian /
  // Tina and the change is rejected. UI elements are also disabled for
  // non-Claims users so it's clear up front.
  const PART_LOCK_STATUSES = useMemo(
    () => new Set([
      "cl-claimed",
      "claimed",
      "cl-data closed",
      "data closed",
    ]),
    [],
  );
  const isTicketPartLocked = useMemo(() => {
    const s = String(ticket?.status || "").trim().toLowerCase();
    return PART_LOCK_STATUSES.has(s);
  }, [ticket?.status, PART_LOCK_STATUSES]);
  // Roles allowed to edit Part Transactions on a locked (Claimed /
  // Data Closed) ticket. Parts + Claims teams and their managers are
  // the day-to-day editors; Admins, Managers and Branch Managers can
  // override. CSR Manager and below (CSR agents, technicians, triage)
  // stay locked out.
  const PART_LOCK_BYPASS_ROLES = useMemo(
    () => new Set([
      "CLAIMS",
      "CLAIMS_MANAGER",
      "PARTS",
      "PARTS_MANAGER",
      "PARTS_TEAM_LEADER",
      "MANAGER",
      "SENIOR_MANAGER",
      "ADMIN",
      "SUPERADMIN",
      "BRANCH_MANAGER",
      "SENIOR_BRANCH_MANAGER",
      "BIZOPS_MANAGER",
      "BIZOPS_SENIOR_MANAGER",
      "BIZOPS_TEAM_LEADER",
      "BIZOPS_ASSOCIATE",
    ]),
    [],
  );
  // currentUserExtraRoles comes from useAuth() (destructured above) — every
  // multi-role check below piles up the caller's primary role and their
  // extra_roles the same way.

  // Live technician list for the Add Visit / Edit Schedule dropdowns —
  // every ACTIVE technician (primary role TECHNICIAN/TECHNICIAN_MANAGER, or
  // either in extra_roles, so multi-role users like Daven Hodge (BizOps +
  // Tech) show up), sourced from getCompanyTechnicians() — the same
  // is_active-filtered roster used by Work Planner and every other
  // technician picker in the app. The ticket's own currently-assigned
  // technician is always folded in, even if they're no longer an active
  // TECHNICIAN-role user, so an existing assignment never silently
  // disappears from its own dropdown.
  const [liveTechnicians, setLiveTechnicians] = useState<TechnicianOption[]>([]);
  useEffect(() => {
    if (!authReady) return;
    let cancelled = false;
    (async () => {
      try {
        const { getCompanyTechnicians } = await import("@/lib/supabase/users");
        const rows = await getCompanyTechnicians();
        if (!cancelled) setLiveTechnicians(rows);
      } catch (err) {
        console.warn("technician roster load failed:", err);
        if (!cancelled) setLiveTechnicians([]);
      }
    })();
    return () => { cancelled = true; };
  }, [authReady]);
  const technicianOptions = useMemo(() => {
    const names = new Set<string>(liveTechnicians.map((t) => t.name));
    // Memphis Admin / Nashville Admin (see defaultTechnicianForLocation
    // above) are the per-branch catch-all placeholders, not real technician
    // profiles -- always offer both rather than only showing whichever one
    // this ticket already happens to be set to.
    names.add("Memphis Admin");
    names.add("Nashville Admin");
    if (ticket?.technician) names.add(ticket.technician);
    return Array.from(names).sort((a, b) => a.localeCompare(b));
  }, [liveTechnicians, ticket?.technician]);

  // Guided tour handed over from Guides (e.g. "Working a ticket (CSR)").
  const tourStartedRef = useRef(false);
  const [tourMenuOpen, setTourMenuOpen] = useState(false);
  const myTicketTours = ALL_TICKET_TOURS.filter((t) => canSeeTicketTour(TICKET_TOUR_DEPARTMENT[t.id] ?? "", currentUserRole, currentUserExtraRoles));
  useEffect(() => {
    if (!ticket || tourStartedRef.current) return;
    const tourId = takeQueuedTour(`ticket:${ticketNo}`);
    const def = tourId ? TICKET_TOURS[tourId] : undefined;
    if (!def) return;
    tourStartedRef.current = true;
    // Let the page finish laying out first. Deliberately not cleared on
    // re-render: the ticket refreshes a few times while it loads, and
    // cancelling here meant the tour never started.
    window.setTimeout(() => void runTour(def, { setTab: (tab) => setActiveTab(tab as TicketDetailsTab) }), 900);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ticket, ticketNo]);

  const isClaimsRole = useMemo(() => {
    const primary = String(currentUserRole || "").toUpperCase();
    if (PART_LOCK_BYPASS_ROLES.has(primary)) return true;
    return currentUserExtraRoles.some((r) =>
      PART_LOCK_BYPASS_ROLES.has(String(r).toUpperCase()),
    );
  }, [currentUserRole, currentUserExtraRoles, PART_LOCK_BYPASS_ROLES]);
  const isNaveen = useMemo(() => {
    const n = String(currentUserName || "").trim().toLowerCase();
    return n === "naveen" || n.startsWith("naveen ");
  }, [currentUserName]);
  // Disable edits to existing rows for non-Claims users once the ticket is
  // locked. Adding brand-new rows is also blocked when the lock is on.
  const partsEditDisabled = isTicketPartLocked && !isClaimsRole && !isNaveen;

  // Claim Transaction section visibility — deliberately narrow: only
  // Super Admin and the Claims department can see (or interact with) the
  // claim transaction grid. Everyone else, including plain Admin/Manager/
  // Branch-level roles, never sees the section. Naveen also retained as an
  // explicit allow by name (matches the Part-lock allow-list semantics so
  // the two surfaces stay symmetrical).
  const CLAIM_VIEW_ROLES = useMemo(
    () => new Set([
      "CLAIMS",
      "CLAIMS_MANAGER",
      "CLAIMS_TEAM_LEADER",
      "SUPERADMIN",
    ]),
    [],
  );
  const canSeeClaimTransaction = useMemo(() => {
    // OFFLINE DEMO MODE: no role backend, so surface the Claim Transaction
    // section for every demo account (matches the collaborator's layout where
    // it sits right below Part Transaction).
    if (!isFirebaseReady()) return true;
    if (isNaveen) return true;
    const primary = String(currentUserRole || "").toUpperCase();
    if (CLAIM_VIEW_ROLES.has(primary)) return true;
    return currentUserExtraRoles.some((r) =>
      CLAIM_VIEW_ROLES.has(String(r).toUpperCase()),
    );
  }, [currentUserRole, currentUserExtraRoles, CLAIM_VIEW_ROLES, isNaveen]);

  // Claims Readiness — what's missing before this ticket can go to Claims.
  // Visible to EVERY role (not just Admin/Claims/BizOps) since the whole
  // point is helping whoever's working the ticket see what's left, not
  // gatekeeping the information. Computed once here so both the compact
  // header alert (next to the ticket actions) and the full checklist
  // further down the page read the same values.
  const claimsReadiness = useMemo(() => {
    if (!ticket) return null;

    // NOTE: ticket.problemDescription is the customer's original
    // complaint, auto-populated from NSA/ServicePower at sync time — it
    // exists before any service happens, so it can't be used as evidence a
    // technician documented their work.
    const hasServiceNotes = Boolean(
      visitLogEntries.some(v => (v as any).resolution?.trim() || (v as any).diagnosis?.trim())
    );
    // Required photo types (Model & Serial, Before, After, Invoice). A ticket
    // whose photos were all uploaded before types existed keeps the old rule
    // (any photo counts) so older tickets don't suddenly turn red.
    const anyTypedPhoto = ticketPhotoTypes.some(Boolean);
    const missingPhotoTypes = missingRequiredPhotoTypes(ticketPhotoTypes);
    const hasPhotos = anyTypedPhoto
      ? missingPhotoTypes.length === 0
      : (ticketPhotoCount !== null && ticketPhotoCount > 0) || partRows.some(p => (p as any).inTracking);
    const hasCorrectPartStatus = partRows.length === 0 || partRows.every(p => {
      const s = String((p as any).status || "").toLowerCase();
      return s && s !== "tech pickup" && s !== "need po" && s !== "";
    });
    // Same-day: the most recent visit must have been created/updated on
    // the same calendar day as the visit's schedule date. Also passes if
    // there's no visit yet (nothing to check).
    const hasSameDayUpdate = (() => {
      if (visitLogEntries.length === 0) return true; // no visit logged yet — N/A
      const latest = visitLogEntries[0];
      const schedDate = String((latest as any).scheduleDate || "").slice(0, 10);
      if (!schedDate) return true; // no date set — can't evaluate
      const ts = (latest as any).updatedAt || (latest as any).createdAt || (latest as any).timestamp;
      if (!ts) return false;
      const updatedDay = new Date(ts).toISOString().slice(0, 10);
      const onTime = updatedDay === schedDate;
      // Also check if photos were uploaded (if we have a photo count and
      // the visit was today, photos being present means same-day upload is
      // satisfied)
      const visitWasToday = schedDate === todayISO();
      const photosSatisfied = ticketPhotoCount !== null && ticketPhotoCount > 0 && visitWasToday;
      return onTime || photosSatisfied;
    })();
    // Warranty case — check if case number / warranty agent note is present
    const warrantyStatuses = [
      "unsuccessful repair", "infestation", "physical damage",
      "unrepairable", "model/serial mismatch", "no fault found",
    ];
    const needsWarrantyCall = visitLogEntries.some(v => {
      const rs = String((v as any).repairStatus || "").toLowerCase();
      return warrantyStatuses.some(w => rs.includes(w.split(" ")[0]));
    });
    const hasWarrantyCase = !needsWarrantyCall || Boolean(
      visitLogEntries.some(v =>
        (v as any).note?.toLowerCase().includes("case") ||
        (v as any).note?.toLowerCase().includes("agent")
      )
    );

    const items = [
      {
        label: "Warranty Call (if required)",
        done: hasWarrantyCase,
        detail: needsWarrantyCall
          ? "Special scenario detected — ensure case number & agent name are in visit notes"
          : "Not required for this ticket",
        skip: !needsWarrantyCall,
      },
      {
        label: "Service Notes Complete",
        done: hasServiceNotes,
        detail: "Diagnosis, issue found, part used/needed, repair result must be documented",
      },
      {
        label: "Required Photos Uploaded",
        done: hasPhotos,
        detail: ticketPhotoCount === null
          ? "Checking photo count…"
          : anyTypedPhoto
            ? missingPhotoTypes.length === 0
              ? "Model & Serial, Before-Work, After-Work and Invoice / Repair Order photos uploaded"
              : `Missing: ${missingPhotoTypes.map((t) => t.label).join(", ")} — upload them in Attachments`
            : ticketPhotoCount > 0
              ? `${ticketPhotoCount} photo${ticketPhotoCount !== 1 ? "s" : ""} uploaded (no types yet) — set each photo's type in Attachments: Model & Serial, Before-Work, After-Work, Invoice / Repair Order`
              : "No photos found — Model & Serial, Before-Work, After-Work and Invoice / Repair Order are required",
      },
      {
        label: "Part Status Correct",
        done: hasCorrectPartStatus,
        detail: partRows.length === 0 ? "No parts on this ticket" : "All parts marked with correct status (not stuck as Tech Pickup)",
        // No parts ordered yet is a genuine "nothing to check" state, same
        // as Warranty Call's skip — not evidence anything was actually
        // verified correct.
        skip: partRows.length === 0,
      },
      {
        label: "Same-Day Updates",
        done: hasSameDayUpdate,
        detail: visitLogEntries.length === 0 ? "No visit logged yet" : "Notes, photos, part status, warranty info updated same day as visit",
        // No visit yet means there's nothing to have been "same-day" about
        // — not evidence anything was verified.
        skip: visitLogEntries.length === 0,
      },
    ];

    const allDone = items.every(i => i.skip || i.done);
    const doneCount = items.filter(i => i.skip || i.done).length;
    return { items, allDone, doneCount };
  }, [ticket, visitLogEntries, partRows, ticketPhotoCount, ticketPhotoTypes]);

  // CSR-only accounts (agents, team leaders, CSR managers) should see
  // the Part Transaction table but not the write-side toolbar (View
  // Log / Sync Parts from Notes / Truck Stock / Submit POs / Update).
  // Anyone with a Parts / Claims / Manager / Admin / Branch role — or
  // a mixed CSR + one of those in extra_roles — still sees the buttons.
  const CSR_ONLY_ROLES = useMemo(
    () => new Set([
      "CSR",
      "CSR_AGENT",
      "CSR_TEAM_LEADER",
      "CSR_MANAGER",
    ]),
    [],
  );
  // Triage identifies the part a repair needs, so they can add/edit parts on
  // an open ticket — but unlike PART_LOCK_BYPASS_ROLES above, they do NOT
  // bypass the post-claim lock; once a ticket is Claimed / Data Closed it's
  // still Parts/Claims/Manager-only. Kept as its own set (rather than folded
  // into PART_LOCK_BYPASS_ROLES) specifically so the lock-bypass stays
  // untouched for Triage.
  const TRIAGE_PART_ROLES = useMemo(
    () => new Set(["TRIAGE_USER", "TRIAGE_MANAGER"]),
    [],
  );
  const canUsePartToolbar = useMemo(() => {
    if (isNaveen) return true;
    const primary = String(currentUserRole || "").toUpperCase();
    const allRoles = [primary, ...currentUserExtraRoles.map((r) => String(r).toUpperCase())];
    // If they hold ANY non-CSR role we consider valid for parts, allow it.
    if (allRoles.some((r) => PART_LOCK_BYPASS_ROLES.has(r) || TRIAGE_PART_ROLES.has(r))) return true;
    // If the user is *only* a CSR-family role, hide the toolbar.
    if (allRoles.every((r) => CSR_ONLY_ROLES.has(r) || !r)) return false;
    // Everyone else (Technician, Dispatcher, etc.) also loses the toolbar
    // per current business rule.
    return false;
  }, [currentUserRole, currentUserExtraRoles, isNaveen, PART_LOCK_BYPASS_ROLES, TRIAGE_PART_ROLES, CSR_ONLY_ROLES]);

  // Split of PART_LOCK_BYPASS_ROLES (plus Triage, see TRIAGE_PART_ROLES
  // above) into two tiers — everyone who can see the Part Transaction
  // toolbar (canUsePartToolbar) falls into one of these, but which specific
  // actions they can actually use depends on which tier they're in. Team
  // Leaders/Admins procure (Submit POs); the day-to-day Parts/Claims/
  // Manager tier — plus Triage, who identifies the part during diagnosis,
  // plus SUPERADMIN (a real per-company admin in this app, same tier as
  // ADMIN for in-company operational data) — maintains the part records
  // themselves (add/edit/delete/Update). SUPERADMIN is deliberately in
  // both sets (order AND edit), same as any mixed-role user (e.g. primary
  // ADMIN + extra_roles PARTS_MANAGER) gets the union of both, same as
  // every other multi-role check in this file.
  const PARTS_ORDER_ONLY_ROLES = useMemo(
    () => new Set(["PARTS_TEAM_LEADER", "PARTS_MANAGER", "ADMIN", "SUPERADMIN"]),
    [],
  );
  const PARTS_EDIT_ONLY_ROLES = useMemo(
    () => new Set([
      "PARTS",
      "PARTS_MANAGER",
      "CLAIMS",
      "CLAIMS_MANAGER",
      "MANAGER",
      "SENIOR_MANAGER",
      "BRANCH_MANAGER",
      "SENIOR_BRANCH_MANAGER",
      "BIZOPS_MANAGER",
      "BIZOPS_SENIOR_MANAGER",
      "BIZOPS_TEAM_LEADER",
      "BIZOPS_ASSOCIATE",
      "TRIAGE_USER",
      "TRIAGE_MANAGER",
      "SUPERADMIN",
    ]),
    [],
  );
  const canOrderParts = useMemo(() => {
    if (isNaveen) return true;
    const primary = String(currentUserRole || "").toUpperCase();
    const allRoles = [primary, ...currentUserExtraRoles.map((r) => String(r).toUpperCase())];
    return allRoles.some((r) => PARTS_ORDER_ONLY_ROLES.has(r));
  }, [currentUserRole, currentUserExtraRoles, isNaveen, PARTS_ORDER_ONLY_ROLES]);
  const canEditParts = useMemo(() => {
    if (isNaveen) return true;
    const primary = String(currentUserRole || "").toUpperCase();
    const allRoles = [primary, ...currentUserExtraRoles.map((r) => String(r).toUpperCase())];
    return allRoles.some((r) => PARTS_EDIT_ONLY_ROLES.has(r));
  }, [currentUserRole, currentUserExtraRoles, isNaveen, PARTS_EDIT_ONLY_ROLES]);

  // Only BizOps Team Leader / Manager (+ BizOps Senior Manager, and the usual Admin/
  // Superadmin platform override) may move a ticket to CL-Cancelled and
  // record its Cancellation Reason. A CSR can still flag CL-Need Cancel and
  // explain why in the free-text Internal Note — but the actual cancel + the
  // structured reason only happen after BizOps verifies it.
  // Main or secondary role; a trainee only once HR has granted access (roleLabels.ts).
  // …or on Approval Chain → Philippines → "Who can set CL-Cancelled".
  const onClCancelList = useOnClCancelList();
  const canSetCancelled = useMemo(
    () => canSetCancelledStatus(currentUserRole, currentUserExtraRoles, currentUserIsTrainee, onClCancelList),
    [currentUserRole, currentUserExtraRoles, currentUserIsTrainee, onClCancelList],
  );

  // ── Parts on a cancelled ticket (src/lib/cancelledTicketParts.ts) ──
  // Cancelling doesn't touch the parts, so a cancelled ticket's Need PO part
  // stays on the Part Order queue and a part in hand never reaches Part
  // Return. The window opens right after a cancel on this page; the banner
  // over Part Transaction covers tickets cancelled anywhere else (bulk
  // import, mobile app, Work Planner, No-Coverage Tickets).
  const isCancelledTicket = String(ticket?.status ?? "").trim().toLowerCase() === "cl-cancelled";
  const cancelReviewCount = useMemo(
    () => (isCancelledTicket ? partRows.filter((p) => needsCancelledPartReview(p)).length : 0),
    [isCancelledTicket, partRows],
  );

  // Opens the window with the parts that still need a decision (none → it
  // doesn't open). Pending Truck Stock pulls are looked up so those parts
  // aren't offered "Cancelled" while their stock is still reserved.
  const openCancelledPartsReview = async (justCancelled: boolean) => {
    if (!canEditParts) return;
    const pendingPullPartIds = new Set<string>();
    if (ticketDbId) {
      try {
        const { getTruckStockPullRequests } = await import("@/lib/supabase/truckStockRequests");
        for (const r of await getTruckStockPullRequests("pending")) if (r.ticketId === ticketDbId) pendingPullPartIds.add(r.partId);
      } catch (err) {
        console.warn("pending Truck Stock pulls not checked:", err);
      }
    }
    const rows: CancelledPartRow[] = partRows
      .filter((p) => needsCancelledPartReview(p))
      .map((p) => ({
        id: p.id,
        partNo: p.partNo,
        partDesc: p.partDesc,
        partDist: p.partDist,
        status: p.status ?? "",
        poNo: p.poNo,
        note: p.note ?? "",
        quantity: Number(p.quantity) || 1,
        pendingTruckStockPull: pendingPullPartIds.has(p.id),
      }));
    if (rows.length === 0) return;
    setCancelPartsReview({ open: true, parts: rows, settledCount: partRows.length - rows.length, justCancelled });
  };

  // Writes only status + a note line per part, and only while the part is
  // still in the status the window showed (setPartStatusWithNote) — a part
  // someone moved in the meantime is skipped and named, not overwritten.
  // Move to Truck Stock: the branch's row for that part # is checked first
  // (a SOLD / EBAY / USED … row is refused before the part is touched —
  // addPartToTruckStock), then the part, then the stock is added.
  const applyCancelledPartsReview = async (changes: CancelledPartChoice[]) => {
    const today = todayISO();
    const done: string[] = [];
    const skipped: string[] = [];
    const failed: string[] = [];
    for (const { part, action, branch, storageLocation } of changes) {
      const label = part.partNo || "(no part #)";
      const change = cancelledPartChange(action, part.status, today, currentUserName || currentEditor, { branch, storageLocation });
      if (!change) continue;
      const toTruckStock = action === "truck-stock" && !!branch;
      try {
        if (toTruckStock) {
          const { truckStockRowFor } = await import("@/lib/supabase/truckStock");
          const row = await truckStockRowFor(branch!, part.partNo);
          if (row && row.status !== "in_stock") {
            failed.push(`${label}: its Truck Stock row at ${branch} is ${truckStockStatusOption(row.status).label}, so it wasn't moved. Change that row on the Truck Stock page, then try again`);
            continue;
          }
        }
        const outcome = await sbSetPartStatusWithNote(part.id, part.status, change.status, change.noteLine);
        if (outcome !== "updated") {
          skipped.push(label);
          continue;
        }
        let stockNote = "";
        if (toTruckStock) {
          try {
            const { addPartToTruckStock } = await import("@/lib/supabase/truckStock");
            const r = await addPartToTruckStock({
              branch: branch!,
              partNo: part.partNo,
              qty: part.quantity,
              description: part.partDesc,
              storageLocation,
              notes: `From cancelled ticket ${ticketNo}`,
            });
            if (r.outcome === "blocked") {
              failed.push(`${label} is Not Used & Stocked, but its Truck Stock row at ${branch} just became ${truckStockStatusOption(r.status).label}, so it wasn't added. Add ${part.quantity} on the Truck Stock page`);
            } else {
              stockNote = ` - Truck Stock ${branch}: ${r.outcome === "created" ? "new row" : "now"} ${r.quantity}`;
            }
          } catch (err) {
            failed.push(`${label} is Not Used & Stocked, but adding it to Truck Stock at ${branch} failed (${err instanceof Error ? err.message : String(err)}). Add ${part.quantity} on the Truck Stock page`);
          }
        }
        done.push(toTruckStock && stockNote ? `${label} → Truck Stock ${branch}` : label);
        appendAuditEntry({
          by: currentEditor,
          action: "Cancelled ticket - part reviewed",
          field: PART_FIELD_LABELS.status,
          before: `${part.partNo} - ${part.status || "(blank)"}`,
          after: `${part.partNo} - ${change.status || "(blank)"}${cancelledPartGroup(part.status) === "ordered" && change.status === part.status ? " - return when it arrives" : ""}${stockNote}`,
        });
      } catch (err) {
        failed.push(`${label} (${err instanceof Error ? err.message : String(err)})`);
      }
    }
    try {
      setPartRows((await sbGetTicketParts(ticketNo)) as any);
    } catch (err) {
      console.warn("Failed to refresh parts after the cancelled-ticket review:", err);
    }
    setCancelPartsReview((s) => ({ ...s, open: false }));
    alert(
      [
        done.length > 0 ? `Updated ${done.length} part${done.length === 1 ? "" : "s"}: ${done.join(", ")}.` : "No parts were updated.",
        skipped.length > 0 ? `Not changed, someone changed ${skipped.length === 1 ? "it" : "them"} in the meantime: ${skipped.join(", ")}. Check ${skipped.length === 1 ? "it" : "them"} on the ticket.` : null,
        failed.length > 0 ? `Not done:\n- ${failed.join(".\n- ")}.` : null,
      ].filter(Boolean).join("\n"),
    );
  };

  const notifyUnauthorizedPartEdit = useCallback(async (attemptedRow: PartTransactionRow | null) => {
    if (!currentCompanyId) return;
    try {
      // Who gets it: Admin → Notification Organizer → Routing ("locked_ticket_part_edit").
      // Migration 0511 moved the former hard-coded Naveen / Ian / Tina there as Extra people.
      const { notifyTrigger } = await import("@/lib/notify");
      await notifyTrigger("locked_ticket_part_edit", "tickets.locked_part_edit", {
        senderName: currentUserName || currentUserEmail || null,
        body:
          `Locked ticket: unauthorized part edit attempt — ` +
          `${currentUserName || currentUserEmail || "A user"} (${currentUserRole || "no role"}) tried to change a part on ticket ${ticketNo} ` +
          `while it was in status "${ticket?.status || "?"}". ` +
          (attemptedRow ? `Part: ${attemptedRow.partNo || "(new)"} → ${partDraft.status || "(no status)"}.` : ""),
        linkTo: `/ticket/${ticketNo}`,
      });
    } catch (err) {
      console.warn("notifyUnauthorizedPartEdit failed:", err);
    }
  }, [currentCompanyId, currentUserName, currentUserEmail, currentUserRole, ticketNo, ticket?.status, partDraft.status]);

  const clearPartForm = () => {
    setEditingPartId(null);
    setPartDraft(createEmptyPartDraft());
    lastMarconeFillPartNoRef.current = null;
    lastMarconeFillDistRef.current = null;
    lastLookupStockRef.current = null;
  };

  // ── Marcone /parts/lookup — autofill Description / List Price / Core / Stock ──
  const handleMarconeLookup = async () => {
    const partNumber = partDraft.partNo.trim();
    const partDist = partDraft.partDist.trim();
    if (!partDist) {
      setMarconeLookupMsg({ kind: "err", text: "Pick Part Dist. first." });
      return;
    }
    // Marcone and Encompass are the only distributors we have an API for
    // right now. Other distributors (GE, AIG, ...) need their own
    // integrations.
    const isMarcone = isMarconeDist(partDist);
    const isEncompass = isEncompassDist(partDist);
    if (!isMarcone && !isEncompass) {
      setMarconeLookupMsg({
        kind: "err",
        text: `Lookup not available for ${partDist}. Currently wired for Marcone and Encompass only.`,
      });
      return;
    }
    if (!partNumber) {
      setMarconeLookupMsg({ kind: "err", text: "Enter a Part No first." });
      return;
    }
    setMarconeLookupBusy(true);
    setMarconeLookupMsg(null);
    lastLookupStockRef.current = null;
    try {
      // The inline Lookup is for vendor info only now — in-house
      // truck-stock fulfilment is handled by the dedicated Truck Stock
      // button next to Submit POs. That separation keeps the Lookup
      // banner short and focused on what the distributor can supply.
      //
      // Patch the draft only for fields the user hasn't typed yet; never
      // overwrite Part No, Visit ID, or the Part Dist. they picked. "Hasn't
      // typed yet" only holds if the existing value actually belongs to
      // THIS part number — otherwise it's stale leftover description/price
      // from whatever part was looked up before the user changed Part No,
      // and must be replaced rather than preserved.
      const isRefetchOfSamePart =
        lastMarconeFillPartNoRef.current === partNumber && lastMarconeFillDistRef.current === partDist;

      if (isMarcone) {
        const { marconeLookupPart } = await import("@/lib/marconeApi");
        const result = await marconeLookupPart({ partNumber, quantity: Number(partDraft.quantity) || 1 });
        if (result.notFound) {
          setMarconeLookupMsg({ kind: "err", text: `Marcone: ${partNumber} not found.` });
          return;
        }
        if (!result.success || !result.data) {
          setMarconeLookupMsg({ kind: "err", text: `Marcone error: ${result.error || "request failed"}` });
          return;
        }
        const d = result.data;
        setPartDraft((prev) => ({
          ...prev,
          partDesc: (isRefetchOfSamePart && prev.partDesc) || d.description || "",
          partPrice: (isRefetchOfSamePart && prev.partPrice) || (d.netPrice ?? d.listPrice ?? "").toString(),
          coreValue: (isRefetchOfSamePart && prev.coreValue) || (d.coreValue ?? "").toString(),
        }));
        lastMarconeFillPartNoRef.current = partNumber;
        lastMarconeFillDistRef.current = partDist;
        const stockLine = stockSummary(d.totalAvailable ?? 0, (d.inventory ?? []).map((w) => ({ name: w.warehouseName, qty: Number(w.quantityAvailable ?? 0) || 0 })));
        lastLookupStockRef.current = { partNo: partNumber, partDist, vendor: "Marcone", inStock: (d.totalAvailable ?? 0) > 0 };
        const discLine = d.isDiscontinued ? " · discontinued" : "";
        setPartInfoLookup({ partNumber, vendor: "marcone", marcone: d });
        setMarconeLookupMsg({
          kind: "ok",
          text: `Found ${d.make || ""} ${d.partNumber || partNumber} · Marcone: ${stockLine}${discLine}.`,
        });
        return;
      }

      // isEncompass
      const { encompassLookupPart } = await import("@/lib/encompassApi");
      const result = await encompassLookupPart({ partNumber });
      if (result.notFound) {
        setMarconeLookupMsg({ kind: "err", text: `Encompass: ${partNumber} not found.` });
        return;
      }
      if (!result.success || !result.data) {
        setMarconeLookupMsg({ kind: "err", text: `Encompass error: ${result.error || "request failed"}` });
        return;
      }
      const d = result.data;
      setPartDraft((prev) => ({
        ...prev,
        partDesc: (isRefetchOfSamePart && prev.partDesc) || d.description || "",
        partPrice: (isRefetchOfSamePart && prev.partPrice) || (d.partPrice ?? d.listPrice ?? "").toString(),
        coreValue: (isRefetchOfSamePart && prev.coreValue) || (d.corePrice ?? "").toString(),
      }));
      lastMarconeFillPartNoRef.current = partNumber;
      lastMarconeFillDistRef.current = partDist;
      setPartInfoLookup({ partNumber, vendor: "encompass", encompass: d });
      const stockLine = stockSummary(d.totalAvailable, d.availabilityByLocation.map((l) => ({ name: l.name || l.number, qty: l.available })));
      lastLookupStockRef.current = { partNo: partNumber, partDist, vendor: "Encompass", inStock: d.totalAvailable > 0 };
      setMarconeLookupMsg({
        kind: "ok",
        text: `Found ${d.mfgName || ""} ${d.partNumber || partNumber} · Encompass: ${stockLine}.`,
      });
    } catch (err) {
      setMarconeLookupMsg({
        kind: "err",
        text: err instanceof Error ? err.message : String(err),
      });
    } finally {
      setMarconeLookupBusy(false);
    }
  };

  // ── Refresh a single part row's status from Marcone /orders/orderstatus ──
  // Pulls live ETA / invoice / tracking back to the Part Transaction row.
  // Only meaningful when the row has an `orderNo` we got from Marcone's
  // /orders/purchaseorder response. Other distributors keep using the
  // legacy manual ETA / invoice fields.
  //
  // Manual click only — there is no background auto-poll for now. The
  // user explicitly removed it; if needed later, restore the useEffect
  // that called syncMarconeOrderStatus({ silent: true }) on an interval.
  const [marconeRefreshingId, setMarconeRefreshingId] = useState<string | null>(null);

  // Common shape both vendors' order-status responses get normalized into
  // before the shared patch/promotion/audit logic below (which doesn't
  // care which vendor the data came from).
  type OrderStatusInfo = {
    eta?: string;
    invoiceNumber?: string;
    invoiceDate?: string;
    trackingNumbers?: string;
    status?: string;
    orderNumber?: string;
  };

  // Core sync routine. `silent` controls UI feedback. Currently only the
  // manual button calls it (silent: false). Returns true when the row
  // picked up at least one new field.
  const syncMarconeOrderStatus = async (
    row: PartTransactionRow,
    options: { silent: boolean },
  ): Promise<boolean> => {
    const isMarcone = isMarconeDist(row.partDist);
    const isEncompass = isEncompassDist(row.partDist);
    if (!row.orderNo?.trim() || (!isMarcone && !isEncompass)) return false;
    const vendorLabel = isMarcone ? "Marcone" : "Encompass";

    let info: OrderStatusInfo;
    if (isMarcone) {
      const { marconeOrderStatus } = await import("@/lib/marconeApi");
      const result = await marconeOrderStatus({ orderNumber: row.orderNo.trim() });
      if (!result.success || !result.data) {
        if (!options.silent) {
          alert(`Marcone order status failed: ${result.error || "no data returned"}`);
        } else {
          console.warn(`[marcone auto-sync] ${row.partNo} (${row.orderNo}) failed:`, result.error || "no data");
        }
        return false;
      }
      info = result.data;
    } else {
      const { encompassOrderStatus } = await import("@/lib/encompassApi");
      const result = await encompassOrderStatus({ referenceNumber: row.orderNo.trim() });
      const record = result.records[0];
      if (!result.success || !record) {
        if (!options.silent) {
          alert(`Encompass order status failed: ${result.error || "no data returned"}`);
        } else {
          console.warn(`[encompass auto-sync] ${row.partNo} (${row.orderNo}) failed:`, result.error || "no data");
        }
        return false;
      }
      const part = record.parts.find((p) => p.partNumber === row.partNo) || record.parts[0];
      info = {
        eta: part?.eta,
        invoiceNumber: record.invoiceNumber,
        invoiceDate: record.invoiceDate,
        trackingNumbers: (part?.outboundTrackings || []).map((t) => t.trackingNumber).filter(Boolean).join(", ") || undefined,
        status: part?.status,
        orderNumber: record.orderNumber,
      };
    }

    const patch: Record<string, unknown> = {};
    if (info.eta && info.eta !== row.eta) patch.eta = info.eta;
    if (info.invoiceNumber && info.invoiceNumber !== row.invoiceNo) patch.invoice_no = info.invoiceNumber;
    if (info.invoiceDate && info.invoiceDate !== row.invoiceDate) patch.invoice_date = info.invoiceDate;
    if (info.trackingNumbers && info.trackingNumbers !== row.inTracking) patch.in_tracking = info.trackingNumbers;

    // Status promotion rules after a Marcone status refresh:
    //   - "PO Made" stays "PO Made" while the part is in transit, even
    //     when Marcone hands back an invoice # or a tracking #. The
    //     part isn't physically with us yet, so promoting to
    //     "Part Ready" is misleading.
    //   - Back-order from Marcone bubbles up to "Back Order".
    //   - Tech Pickup / Used / Part Ready / Cx Home / etc. stay where
    //     they are; the dispatcher set those manually for a reason.
    // The grid still picks up the tracking #, invoice #, and ETA so
    // the row reflects the carrier's progress — we just don't promote
    // the part status on the strength of an in-flight shipment.
    const ms = (info.status || "").toLowerCase();
    let nextStatus = row.status;
    if (ms.includes("back") && row.status === "PO Made") nextStatus = "Back Order";
    if (nextStatus !== row.status) patch.status = nextStatus;

    if (Object.keys(patch).length === 0) {
      if (!options.silent) {
        alert(
          `${vendorLabel} order ${info.orderNumber || row.orderNo} — status: ${info.status || "pending"}. ` +
          "No new ETA, invoice, or tracking yet.",
        );
      }
      return false;
    }

    const nextRow: PartTransactionRow = {
      ...row,
      ...(info.eta ? { eta: info.eta } : {}),
      ...(info.invoiceNumber ? { invoiceNo: info.invoiceNumber } : {}),
      ...(info.invoiceDate ? { invoiceDate: info.invoiceDate } : {}),
      ...(info.trackingNumbers ? { inTracking: info.trackingNumbers } : {}),
      ...(nextStatus !== row.status ? { status: nextStatus } : {}),
      lastModifiedBy: currentEditor,
    };
    await sbUpdateTicketPart(row.id, nextRow as any);
    setPartRows((prev) => prev.map((r) => (r.id === row.id ? nextRow : r)));

    appendAuditEntry({
      by: options.silent ? `Auto-sync (${vendorLabel})` : currentEditor,
      action: options.silent ? `Auto-synced from ${vendorLabel}` : `Refreshed from ${vendorLabel}`,
      field: "Part Transaction",
      before: `${row.partNo} - Status: ${row.status} - ETA: ${row.eta || "—"} - Tracking: ${row.inTracking || "—"} - Invoice: ${row.invoiceNo || "—"}`,
      after: `${row.partNo} - Status: ${nextStatus} - ETA: ${info.eta || row.eta || "—"} - Tracking: ${info.trackingNumbers || row.inTracking || "—"} - Invoice: ${info.invoiceNumber || row.invoiceNo || "—"}`,
    });

    if (!options.silent) {
      const updates: string[] = [];
      if (info.eta) updates.push(`ETA: ${info.eta}`);
      if (info.invoiceNumber) updates.push(`Invoice #: ${info.invoiceNumber}`);
      if (info.trackingNumbers) updates.push(`Tracking: ${info.trackingNumbers}`);
      if (nextStatus !== row.status) updates.push(`Status: ${nextStatus}`);
      alert(`Refreshed from ${vendorLabel} order ${info.orderNumber || row.orderNo}:\n${updates.join("\n")}`);
    }
    return true;
  };

  const refreshMarconeOrderStatus = async (row: PartTransactionRow) => {
    if (practiceBlocked()) return;
    if (!row.orderNo?.trim()) {
      alert("This part has no vendor Order # to refresh.");
      return;
    }
    if (!isMarconeDist(row.partDist) && !isEncompassDist(row.partDist)) {
      alert("Refresh is only available for Marcone or Encompass parts.");
      return;
    }
    setMarconeRefreshingId(row.id);
    try {
      await syncMarconeOrderStatus(row, { silent: false });
    } catch (err) {
      alert(`Failed to refresh order status: ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setMarconeRefreshingId(null);
    }
  };

  // ── Inline row edit helpers ──
  // Each saved part row renders as inputs/selects driven by the row + any
  // pending edits in rowEdits[rowId]. updateRowField() buffers a change;
  // saveAllRowEdits() flushes everything to Supabase + state + audit log
  // when the user clicks Update.
  const getRowValue = <K extends keyof PartTransactionRow>(row: PartTransactionRow, field: K): PartTransactionRow[K] => {
    const patch = rowEdits[row.id];
    if (patch && field in patch) return patch[field] as PartTransactionRow[K];
    return row[field];
  };
  const updateRowField = <K extends keyof PartTransactionRow>(rowId: string, field: K, value: PartTransactionRow[K]) => {
    if (partsEditDisabled) {
      const row = partRows.find((r) => r.id === rowId) ?? null;
      void notifyUnauthorizedPartEdit(row);
      return;
    }
    setRowEdits((prev) => {
      const existingPatch = prev[rowId] ?? {};
      const original = partRows.find((r) => r.id === rowId);
      // If the user types back the original value, drop the patch entry
      // so the Update button reflects "nothing to save".
      if (original && original[field] === value) {
        const { [field]: _omit, ...rest } = existingPatch;
        if (Object.keys(rest).length === 0) {
          const { [rowId]: _omitRow, ...remaining } = prev;
          return remaining;
        }
        return { ...prev, [rowId]: rest };
      }
      return { ...prev, [rowId]: { ...existingPatch, [field]: value } };
    });
  };
  const dirtyRowCount = Object.keys(rowEdits).length;

  const saveAllRowEdits = async () => {
    if (practiceBlocked()) return;
    if (!canEditParts) {
      alert("Your role can only order parts, not add or edit them. Ask a Parts/Claims/Manager-tier user to make this change.");
      return;
    }
    if (partsEditDisabled) {
      alert(`Parts are locked because this ticket is "${ticket?.status}". Only Parts / Claims / Admin / Manager / Branch Manager roles can edit them.`);
      return;
    }
    if (dirtyRowCount === 0) {
      alert("Nothing to update. Type a change in any cell first.");
      return;
    }
    // Qty sanity check on every row whose Qty was changed (e.g. an invoice number typed into Qty).
    const qtyWarnings: { label: string; warning: string }[] = [];
    for (const [rowId, patch] of Object.entries(rowEdits)) {
      if (patch.quantity === undefined) continue;
      const before = partRows.find((r) => r.id === rowId);
      if (!before || String(before.quantity ?? "").trim() === String(patch.quantity ?? "").trim()) continue;
      const after = { ...before, ...patch };
      const warning = partQuantityWarning(after.quantity, {
        invoiceNo: after.invoiceNo, poNo: after.poNo, orderNo: after.orderNo, partNo: after.partNo, partPrice: after.partPrice,
      });
      if (warning) qtyWarnings.push({ label: after.partNo || "A part", warning });
    }
    if (qtyWarnings.length > 0 && !window.confirm(partQuantityConfirmText(qtyWarnings))) return;
    setRowEditsSaving(true);
    try {
      const merged: Array<{ before: PartTransactionRow; after: PartTransactionRow }> = [];
      for (const [rowId, patch] of Object.entries(rowEdits)) {
        const before = partRows.find((r) => r.id === rowId);
        if (!before) continue;
        const after: PartTransactionRow = {
          ...before,
          ...patch,
          lastModifiedBy: currentEditor,
        };
        after.totalMarkup = partMarkupTotalText(after);
        await sbUpdateTicketPart(rowId, after as any);
        merged.push({ before, after });
      }

      // Apply locally + audit each row's changes field-by-field.
      setPartRows((prev) =>
        prev.map((r) => merged.find((m) => m.after.id === r.id)?.after ?? r),
      );
      for (const { before, after } of merged) {
        for (const key of Object.keys(rowEdits[after.id] ?? {})) {
          const fieldKey = key as keyof PartTransactionRow;
          // PART_FIELD_LABELS doesn't index id / createdBy / lastModifiedBy
          // but row edits never touch those; safe to cast for the lookup.
          const label = (PART_FIELD_LABELS as Record<string, string>)[String(key)] ?? String(key);
          appendAuditEntry({
            by: currentEditor,
            action: "Updated part transaction",
            field: label,
            before: formatAuditValue(before[fieldKey]),
            after: formatAuditValue(after[fieldKey]),
          });
        }
      }
      setRowEdits({});
    } catch (err) {
      alert(`Update failed: ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setRowEditsSaving(false);
    }
  };

  // ── Auto-poll Marcone every 15 minutes ────────────────────────────────
  // Iterates over the ticket's parts and silently syncs each Marcone
  // order that's still in flight (PO Made / Back Order). Rows that are
  // already Used / Tech Pickup / Cancelled don't get polled — Marcone
  // status no longer drives them. Errors stay in the console; the user
  // is never interrupted.
  //
  // (Auto-poll removed by user request. Refresh is manual-only.)

  const loadPartForEdit = (row: PartTransactionRow) => {
    if (partsEditDisabled) {
      alert(`Parts are locked because this ticket is "${ticket?.status}". Only Parts / Claims / Admin / Manager / Branch Manager roles can edit them.`);
      void notifyUnauthorizedPartEdit(row);
      return;
    }
    setEditingPartId(row.id);
    // The loaded description/price genuinely belong to this row's own Part
    // No AND Part Dist. — treat it the same as a prior successful lookup for
    // that pair, so clicking Lookup without changing either won't clobber
    // the saved value.
    lastMarconeFillPartNoRef.current = row.partNo || null;
    lastMarconeFillDistRef.current = row.partDist || null;
    setPartDraft({
      partNo: row.partNo || "",
      partDist: row.partDist || "",
      partDesc: row.partDesc || "",
      poNo: row.poNo || "",
      poDate: row.poDate || "",
      invoiceNo: row.invoiceNo || "",
      invoiceDate: row.invoiceDate || "",
      quantity: row.quantity || "1",
      partPrice: row.partPrice || "",
      coreValue: row.coreValue || "",
      shipCost: row.shipCost || "",
      markup: row.markup || "",
      totalMarkup: row.totalMarkup || "",
      claimTo: row.claimTo || "",
      status: row.status || "",
      note: row.note || "",
      visitId: row.visitId || "",
      orderNo: row.orderNo || "",
      eta: row.eta || "",
      inTracking: row.inTracking || "",
      raDate: row.raDate || "",
      raNo: row.raNo || "",
      outTracking: row.outTracking || "",
      creditNo: row.creditNo || "",
      hold: row.hold || "No",
      cxPaid: row.cxPaid || "No",
    });
  };

  const savePartRow = async () => {
    if (practiceBlocked()) return;
    if (!canEditParts) {
      alert("Your role can only order parts, not add or edit them. Ask a Parts/Claims/Manager-tier user to make this change.");
      return;
    }
    // Friendly validation — alert which required fields are missing so the
    // user knows what to fill instead of getting a silent no-op. Part
    // Status used to require Visit ID too, but that blocks brand-new
    // tickets that have no visit yet; we now treat Visit ID as optional.
    const missing: string[] = [];
    if (!partDraft.partNo.trim()) missing.push("Part No");
    if (!partDraft.partDist.trim()) missing.push("Part Dist.");
    if (!partDraft.quantity.trim()) missing.push("Qty");
    if (!partDraft.status.trim()) missing.push("Part Status");
    if (missing.length > 0) {
      alert(`Please fill: ${missing.join(", ")}.`);
      return;
    }

    // Lock gate — only Claims (or Naveen) can touch parts once the ticket is
    // Claimed / Data Closed. Anyone else gets blocked + a notification fires.
    if (partsEditDisabled) {
      const existing = editingPartId ? partRows.find((r) => r.id === editingPartId) ?? null : null;
      alert(`Parts are locked because this ticket is "${ticket?.status}". Only Parts / Claims / Admin / Manager / Branch Manager roles can edit them.`);
      void notifyUnauthorizedPartEdit(existing);
      return;
    }

    // Qty sanity check (e.g. an invoice number typed into Qty) — new lines, or an edit that changed Qty.
    {
      const before = editingPartId ? partRows.find((r) => r.id === editingPartId) ?? null : null;
      if (!before || String(before.quantity ?? "").trim() !== partDraft.quantity.trim()) {
        const warning = partQuantityWarning(partDraft.quantity, {
          invoiceNo: partDraft.invoiceNo, poNo: partDraft.poNo, orderNo: partDraft.orderNo, partNo: partDraft.partNo, partPrice: partDraft.partPrice,
        });
        if (warning && !window.confirm(partQuantityConfirmText([{ label: partDraft.partNo.trim() || "This part", warning }]))) return;
      }
    }

    const rowId = editingPartId ?? (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function"
      ? crypto.randomUUID()
      : `${Date.now()}-${Math.random().toString(16).slice(2, 10)}`);

    const totalMarkup = partMarkupTotalText(partDraft);

    // Auto-set status to "PO Made" if PO number is provided and status is not already set or is "Need PO"
    let finalStatus = partDraft.status.trim();
    if (partDraft.poNo.trim() && (!finalStatus || finalStatus === 'Need PO')) {
      finalStatus = 'PO Made';
    }

    // Lookup said this part (same Part No + Part Dist.) is out of stock — keep that on the row.
    const lookup = lastLookupStockRef.current;
    const typedNote = partDraft.note.trim();
    const noStockNote =
      lookup && !lookup.inStock && lookup.partNo.toUpperCase() === partDraft.partNo.trim().toUpperCase() && lookup.partDist === partDraft.partDist.trim()
        ? `No stock at ${lookup.vendor} (${new Date().toLocaleDateString("en-US", { month: "2-digit", day: "2-digit" })})`
        : "";
    const finalNote = noStockNote && !/no stock/i.test(typedNote) ? [typedNote, noStockNote].filter(Boolean).join(" · ") : typedNote;

    const nextRow: PartTransactionRow = {
      id: rowId,
      partNo: partDraft.partNo.trim(),
      partDist: partDraft.partDist.trim(),
      partDesc: partDraft.partDesc.trim(),
      poNo: partDraft.poNo.trim(),
      poDate: partDraft.poDate.trim(),
      invoiceNo: partDraft.invoiceNo.trim(),
      invoiceDate: partDraft.invoiceDate.trim(),
      quantity: partDraft.quantity.trim(),
      partPrice: partDraft.partPrice.trim(),
      coreValue: partDraft.coreValue.trim(),
      shipCost: partDraft.shipCost.trim(),
      markup: partDraft.markup.trim(),
      totalMarkup,
      claimTo: partDraft.claimTo.trim(),
      status: finalStatus,
      note: finalNote,
      visitId: partDraft.visitId.trim(),
      orderNo: partDraft.orderNo.trim(),
      eta: partDraft.eta.trim(),
      inTracking: partDraft.inTracking.trim(),
      raDate: partDraft.raDate.trim(),
      raNo: partDraft.raNo.trim(),
      outTracking: partDraft.outTracking.trim(),
      creditNo: partDraft.creditNo.trim(),
      hold: partDraft.hold.trim() || "No",
      cxPaid: partDraft.cxPaid.trim() || "No",
      createdBy: editingPartId ? (partRows.find((row) => row.id === editingPartId)?.createdBy || currentEditor) : currentEditor,
      lastModifiedBy: currentEditor,
    };

    // Persist to Supabase
    try {
      if (editingPartId) {
        await sbUpdateTicketPart(editingPartId, nextRow as any);
      } else {
        const saved = await sbAddTicketPart(ticketNo, nextRow as any);
        nextRow.id = saved.id; // adopt DB-generated id
      }
    } catch (err) {
      console.error("Failed to save part:", err);
      alert(`Failed to save part: ${err instanceof Error ? err.message : "Unknown error"}`);
      return;
    }

    setPartRows((rows) => {
      if (editingPartId) {
        const existingRow = rows.find((row) => row.id === editingPartId) ?? null;
        appendAuditEntry({
          by: currentEditor,
          action: "Updated part transaction",
          field: "Part Transaction",
          before: existingRow ? summarizePartRow(existingRow) : "—",
          after: summarizePartRow(nextRow),
        });
        return rows.map((row) => (row.id === editingPartId ? nextRow : row));
      }

      appendAuditEntry({
        by: currentEditor,
        action: "Added part transaction",
        field: "Part Transaction",
        before: "—",
        after: summarizePartRow(nextRow),
      });
      // Append, don't prepend — P1..Pn are assigned by array position
      // (see the `P{index + 1}` label in the parts table), and P1 must
      // stay the oldest part. Prepending here used to bump every existing
      // part's number up and relabel the brand-new part P1.
      return [...rows, nextRow];
    });

    // Auto-create/update PO in PO Management when part has "Need PO" status or becomes ordered —
    // never for a past record from ER (that part was ordered in ER; a PO here would be dated today).
    const partIsPastRecord = !editingPartId && partPastRecord && erPastRecordAllowed;
    if (partIsPastRecord) {
      appendAuditEntry({ by: currentEditor, action: "Part is a past record from ER (no PO created)", field: "Part Transaction", before: "—", after: summarizePartRow(nextRow) });
      setPartPastRecord(false);
    } else if (nextRow.status === "Need PO" || nextRow.status === "PO Made" || nextRow.poNo.trim()) {
      const partOrder = createPartOrderFromTicket(ticketNo, nextRow);
      await savePartOrder(partOrder);
    }

    clearPartForm();
  };

  // Its own independent connection slot (see migration 0168) — deliberately
  // NOT resolved from the ticket's US/PH branch like Payroll payslips are,
  // so a drop-ship request never goes out from whichever Payroll mailbox
  // happens to be connected. An Admin can still connect the same account
  // to both if they want; nothing forces it to differ.
  const gmailRegion: GmailRegion = "PARTS";
  // Admin/SuperAdmin always; other roles only if an Admin granted them via the gear (migration 0329).
  const myGmailRoles = [currentUserRole, ...(currentUserExtraRoles ?? [])].filter(Boolean).map((r) => String(r).toUpperCase());
  const isGmailAdmin = myGmailRoles.some((r) => r === "ADMIN" || r === "SUPERADMIN" || r === "SUPERSUPERADMIN");
  const [gmailConnectRoles, setGmailConnectRolesState] = useState<string[]>([]);
  const [gmailRolesOpen, setGmailRolesOpen] = useState(false);
  useEffect(() => {
    let cancelled = false;
    getGmailConnectRoles(gmailRegion).then((roles) => !cancelled && setGmailConnectRolesState(roles));
    return () => { cancelled = true; };
  }, [gmailRegion]);
  const canConnectGmail = isGmailAdmin || gmailConnectRoles.some((r) => myGmailRoles.includes(r.toUpperCase()));

  const loadGmailStatus = useCallback(async () => {
    setGmailStatusLoading(true);
    try {
      setGmailStatus(await getGmailConnectionStatus(gmailRegion));
    } catch (err) {
      console.error("Failed to load Gmail connection status:", err);
    } finally {
      setGmailStatusLoading(false);
    }
  }, [gmailRegion]);

  useEffect(() => {
    if (!authReady || !ticket) return;
    void loadGmailStatus();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [authReady, !!ticket, gmailRegion]);

  const handleConnectGmailHere = async () => {
    setGmailConnecting(true);
    try {
      const idToken = await firebaseAuth?.currentUser?.getIdToken(false);
      if (!idToken) { alert("You need to be logged in to connect Gmail."); return; }
      // A real navigation (not fetch) — Google's consent screen has to run in the top-level window.
      window.location.href = `/api/gmail?action=connect&region=${gmailRegion}&idToken=${encodeURIComponent(idToken)}`;
    } finally {
      setGmailConnecting(false);
    }
  };

  const handleDisconnectGmailHere = async () => {
    if (!confirm(`Disconnect the Parts/Drop-Ship Gmail account? "Send" on part rows won't work until it's reconnected.`)) return;
    setGmailDisconnecting(true);
    try {
      await disconnectGmail(gmailRegion);
      await loadGmailStatus();
    } catch (err) {
      alert(err instanceof Error ? err.message : "Failed to disconnect Gmail.");
    } finally {
      setGmailDisconnecting(false);
    }
  };

  const openDropshipModal = (rows: PartTransactionRow[]) => {
    if (practiceBlocked()) return;
    if (rows.length === 0) return;
    setDropshipRows(rows);
    setDropshipTo("");
    setDropshipCc([]);
    setDropshipCcInput("");
    setDropshipError(null);
    setDropshipSent(false);
    setDropshipRecent([]);
    setDropshipRecentError(null);
    // Pre-fill from the most-recently-used recipient — most POs on the
    // same ticket go to the same distributor, so this saves retyping on
    // every single send. Guarded with functional updates so it never
    // clobbers anything the user already started typing while this was
    // still in flight; the "Recent" chips below still let them switch to
    // a different distributor if this one's wrong for this PO.
    getRecentDropshipRecipients().then((list) => {
      setDropshipRecent(list);
      if (list.length > 0) {
        setDropshipTo((prev) => prev || list[0].toEmail);
        setDropshipCc((prev) => (prev.length > 0 ? prev : list[0].ccEmails));
      }
    }).catch((err) => {
      setDropshipRecentError(err instanceof Error ? err.message : "Couldn't load recent recipients.");
    });
    const primary = rows[0];
    const isBulk = rows.length > 1;
    setDropshipSubject(`Drop-Ship Request — PO# ${primary.poNo || "N/A"}`);
    const addressLines = [
      defaultShipTo.street1,
      defaultShipTo.street2,
      [defaultShipTo.city, defaultShipTo.state, defaultShipTo.zip].filter(Boolean).join(", "),
    ].filter(Boolean);
    setDropshipBody(
      [
        "Good day,",
        "",
        isBulk
          ? "The following parts for the order below are currently on backorder. Could you please have these parts drop-shipped to our office."
          : "The part for the order below is currently on backorder. Could you please have this part drop-shipped to our office.",
        "",
        "Order Details:",
        `PO #: ${primary.poNo || "N/A"}`,
        ...(isBulk
          ? ["Parts:", "", ...rows.map((r) => `- ${r.partNo || "?"} - ${r.partDesc || "Part"}`)]
          : [`PART #: ${primary.partNo || "N/A"}`]),
        "Address:",
        ...(addressLines.length > 0 ? addressLines : [defaultShipTo.name || "—"]),
        "",
        "Thank you,",
        currentUserName || "",
      ].join("\n"),
    );
  };
  const closeDropshipModal = () => {
    setDropshipRows([]);
  };
  const toggleDropshipSelect = (id: string) => {
    setDropshipSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };
  // Bulk-send only makes sense within one PO — mixing POs into a single
  // email would misrepresent which parts belong to which order.
  const openBulkDropshipModal = () => {
    if (practiceBlocked()) return;
    const rows = partRows.filter((r) => dropshipSelectedIds.has(r.id));
    if (rows.length === 0) return;
    const distinctPos = new Set(rows.map((r) => r.poNo || ""));
    if (distinctPos.size > 1) {
      alert("Selected parts have different PO #s. Bulk Send only works for parts on the same PO — select parts from one PO at a time.");
      return;
    }
    openDropshipModal(rows);
  };
  const CC_EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
  // Commits whatever's currently typed into the CC box as chip(s) — split
  // the same lenient way the server does (comma/semicolon/whitespace), so
  // pasting a whole list at once and pressing Enter once still works.
  const commitDropshipCcInput = () => {
    const parts = dropshipCcInput
      .split(/[,;\s]+/)
      .map((p) => p.trim())
      .filter((p) => p.length > 0);
    if (parts.length === 0) return;
    const valid = parts.filter((p) => CC_EMAIL_RE.test(p));
    const invalid = parts.filter((p) => !CC_EMAIL_RE.test(p));
    if (valid.length > 0) {
      setDropshipCc((prev) => [...prev, ...valid.filter((p) => !prev.includes(p))]);
    }
    setDropshipCcInput(invalid.join(", "));
    if (invalid.length === 0) setDropshipError(null);
  };
  const removeDropshipCc = (email: string) => {
    setDropshipCc((prev) => prev.filter((e) => e !== email));
  };
  const applyDropshipRecent = (entry: DropshipRecipient) => {
    setDropshipTo(entry.toEmail);
    setDropshipCc(entry.ccEmails);
    setDropshipCcInput("");
  };

  const handleSendDropshipRequest = async () => {
    if (dropshipRows.length === 0) return;
    const to = dropshipTo.trim();
    if (!to) {
      setDropshipError("Recipient email is required.");
      return;
    }
    // Pick up anything still sitting in the CC box that wasn't committed
    // with Enter/comma yet, so it isn't silently dropped on send.
    const pendingCc = dropshipCcInput
      .split(/[,;\s]+/)
      .map((p) => p.trim())
      .filter((p) => p.length > 0);
    if (pendingCc.some((p) => !CC_EMAIL_RE.test(p))) {
      setDropshipError(`Invalid CC email address: ${pendingCc.find((p) => !CC_EMAIL_RE.test(p))}`);
      return;
    }
    const ccList = [...dropshipCc, ...pendingCc.filter((p) => !dropshipCc.includes(p))];
    const cc = ccList.join(", ");
    setDropshipSending(true);
    setDropshipError(null);
    try {
      const idToken = await firebaseAuth?.currentUser?.getIdToken();
      if (!idToken) throw new Error("Could not verify your session. Please re-login and try again.");
      const res = await fetch("/api/gmail?action=send-dropship-request", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ idToken, region: gmailRegion, to, cc, subject: dropshipSubject, body: dropshipBody }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || "Failed to send.");
      setDropshipCc(ccList);
      setDropshipCcInput("");
      setDropshipSent(true);
      setDropshipSelectedIds(new Set());
      recordDropshipRecipient(to, ccList).catch((err) => {
        setDropshipRecentError(
          `Sent, but couldn't save "${to}" for next time: ${err instanceof Error ? err.message : "unknown error"}`,
        );
      });
      const partsSummary = dropshipRows.map((r) => r.partNo || "?").join(", ");
      appendAuditEntry({
        by: currentEditor,
        action: "Sent drop-ship request",
        field: "Part Transaction",
        before: "—",
        after: `To: ${to}${cc ? ` (cc: ${cc})` : ""} — PO# ${dropshipRows[0].poNo || "N/A"}, Part# ${partsSummary}`,
      });
    } catch (err) {
      setDropshipError(err instanceof Error ? err.message : "Failed to send.");
    } finally {
      setDropshipSending(false);
    }
  };

  const deletePartRow = async (rowId: string) => {
    if (practiceBlocked()) return;
    if (!canEditParts) {
      alert("Your role can only order parts, not add or edit them. Ask a Parts/Claims/Manager-tier user to make this change.");
      return;
    }
    if (partsEditDisabled) {
      const row = partRows.find((r) => r.id === rowId) ?? null;
      alert(`Parts are locked because this ticket is "${ticket?.status}". Only the Claims department can delete them.`);
      void notifyUnauthorizedPartEdit(row);
      return;
    }
    if (!confirm("Remove this part transaction?")) return;

    const rowToDelete = partRows.find((row) => row.id === rowId) ?? null;
    try {
      await sbDeleteTicketPart(rowId);
    } catch (err) {
      console.error("Failed to delete part:", err);
      alert(`Failed to delete part: ${err instanceof Error ? err.message : "Unknown error"}`);
      return;
    }
    setPartRows((rows) => rows.filter((row) => row.id !== rowId));
    appendAuditEntry({
      by: currentEditor,
      action: "Deleted part transaction",
      field: "Part Transaction",
      before: rowToDelete ? summarizePartRow(rowToDelete) : "—",
      after: "Removed",
    });

    if (editingPartId === rowId) {
      clearPartForm();
    }
  };

  // ---- Claim Transaction helpers -----------------------------------------
  const newClaimId = () =>
    typeof crypto !== "undefined" && typeof crypto.randomUUID === "function"
      ? crypto.randomUUID()
      : `${Date.now()}-${Math.random().toString(16).slice(2, 10)}`;

  const addClaimTransactionRow = () => {
    setClaimRows((rows) => [
      ...rows,
      {
        id: newClaimId(),
        claimTo: "",
        visitLogId: "",
        claimNo: "",
        claimDate: todayISO(),
        claimStatus: "",
        laborFee: "",
        partFee: "",
        diagnoseFee: "",
        shippingFee: "",
        extraMileFee: "",
        otherFee: "",
        taxFee: "",
        totalFee: "",
        paymentMethod: "",
        mileage: "",
        ccLast4: "",
        note: "",
      },
    ]);
    appendAuditEntry({
      by: currentEditor,
      action: "Added claim transaction",
      field: "Claim Transaction",
      before: "—",
      after: "Blank claim row created",
    });
  };

  const updateClaimRow = (
    id: string,
    field: keyof Omit<ClaimTransactionRow, "id">,
    value: string,
  ) => {
    setClaimRows((rows) =>
      rows.map((row) => (row.id === id ? { ...row, [field]: value } : row)),
    );
  };

  const deleteClaimRow = (id: string) => {
    if (!confirm("Remove this claim transaction row?")) return;
    setClaimRows((rows) => rows.filter((row) => row.id !== id));
    appendAuditEntry({
      by: currentEditor,
      action: "Deleted claim transaction",
      field: "Claim Transaction",
      before: "Row removed",
      after: "—",
    });
  };

  // ── Inline Claim draft (mirror of partDraft pattern) ─────────────────────
  const updateClaimDraftField = (
    field: keyof Omit<ClaimTransactionRow, "id">,
    value: string,
  ) => {
    setClaimDraft((d) => ({ ...d, [field]: value }));
  };

  const clearClaimDraft = () => {
    setEditingClaimId(null);
    setClaimDraft(createEmptyClaimDraft());
  };

  const saveClaimDraft = () => {
    if (!claimDraft.claimTo.trim() || !claimDraft.claimNo.trim()) {
      alert("Claim To and Claim # are required.");
      return;
    }
    if (editingClaimId) {
      const before = claimRows.find((r) => r.id === editingClaimId);
      setClaimRows((rows) =>
        rows.map((r) => (r.id === editingClaimId ? { ...claimDraft, id: editingClaimId } : r)),
      );
      appendAuditEntry({
        by: currentEditor,
        action: "Updated claim transaction",
        field: "Claim Transaction",
        before: before ? `${before.claimTo} #${before.claimNo}` : "—",
        after: `${claimDraft.claimTo} #${claimDraft.claimNo}`,
      });
    } else {
      const id = newClaimId();
      setClaimRows((rows) => [...rows, { ...claimDraft, id }]);
      appendAuditEntry({
        by: currentEditor,
        action: "Added claim transaction",
        field: "Claim Transaction",
        before: "—",
        after: `${claimDraft.claimTo} #${claimDraft.claimNo}`,
      });
    }
    clearClaimDraft();
  };

  const loadClaimForEdit = (row: ClaimTransactionRow) => {
    setEditingClaimId(row.id);
    const { id: _id, ...rest } = row;
    setClaimDraft(rest);
  };

  const copyToNewTicket = () => {
    if (!ticket) return;

    const token = typeof crypto !== "undefined" && typeof crypto.randomUUID === "function"
      ? crypto.randomUUID()
      : `${Date.now()}-${Math.random().toString(16).slice(2, 8)}`;
    const payload: TicketCopyPayload = buildTicketCopyPayload(ticket);
    window.localStorage.setItem(`${TICKET_COPY_KEY_PREFIX}${token}`, JSON.stringify(payload));
    window.open(`/m/tickets/new-ticket?copyToken=${encodeURIComponent(token)}`, "_blank", "noopener,noreferrer");
  };

  // ── Share ticket via Internal Messenger ────────────────────────────────────
  // Open a small modal, type a teammate's name (or pick from suggestions),
  // and DM them the ticket number.
  const [isShareModalOpen, setIsShareModalOpen] = useState(false);
  // Claims Readiness compact alert, up near the ticket actions — see
  // claimsReadiness memo for the underlying computation.
  const [claimsReadinessPopoverOpen, setClaimsReadinessPopoverOpen] = useState(false);
  const [shareQuery, setShareQuery] = useState("");
  const [shareMessage, setShareMessage] = useState("");
  const [shareContacts, setShareContacts] = useState<Array<{ id: string; display_name: string | null; email: string | null; role: string | null }>>([]);
  const [shareSending, setShareSending] = useState(false);
  const [shareError, setShareError] = useState<string | null>(null);

  // Lazy-load colleagues once the modal opens.
  useEffect(() => {
    if (!isShareModalOpen || shareContacts.length > 0) return;
    let cancelled = false;
    (async () => {
      try {
        const { getCompanyUsers } = await import("@/lib/supabase/users");
        const rows = await getCompanyUsers();
        if (!cancelled) setShareContacts(rows.filter((r) => r.is_active) as any);
      } catch (err) {
        if (!cancelled) setShareError(err instanceof Error ? err.message : String(err));
      }
    })();
    return () => { cancelled = true; };
  }, [isShareModalOpen, shareContacts.length]);

  // Resolve the typed name to a contact. Exact match first, then a single
  // case-insensitive prefix match. Returns null if nothing or ambiguous.
  const resolveShareContact = (raw: string) => {
    const q = raw.trim().toLowerCase();
    if (!q) return null;
    const exact = shareContacts.find(
      (c) => (c.display_name ?? "").trim().toLowerCase() === q ||
             (c.email ?? "").trim().toLowerCase() === q,
    );
    if (exact) return exact;
    const matches = shareContacts.filter(
      (c) => `${c.display_name ?? ""} ${c.email ?? ""}`.toLowerCase().includes(q),
    );
    return matches.length === 1 ? matches[0] : null;
  };

  const filteredShareContacts = useMemo(() => {
    const q = shareQuery.trim().toLowerCase();
    if (!q) return [];
    return shareContacts.filter(
      (c) => `${c.display_name ?? ""} ${c.email ?? ""}`.toLowerCase().includes(q),
    ).slice(0, 6);
  }, [shareContacts, shareQuery]);

  const sendTicketToContact = async (contact: { id: string; display_name: string | null; email: string | null }) => {
    if (!ticket || !uid) return;
    setShareSending(true);
    setShareError(null);
    try {
      const { getMyProfileId } = await import("@/lib/supabase/users");
      const { getOrCreateDmThread, sendMessage } = await import("@/lib/supabase/messaging");
      const myProfileId = await getMyProfileId(uid);
      if (!myProfileId) throw new Error("Your profile isn't linked yet — open Team Messenger once and try again.");
      const thread = await getOrCreateDmThread(myProfileId, contact.id);
      // Compose: optional note + the ticket reference. MessageBody linkifies
      // `#TICKET` to a clickable link on the recipient's side. The note (if
      // present) goes first so it reads like "Please check on this: #XYZ".
      const note = shareMessage.trim();
      const body = note ? `${note}\n\n#${ticket.ticketNo}` : `#${ticket.ticketNo}`;
      await sendMessage({
        channelId: null,
        dmThreadId: thread.id,
        senderId: myProfileId,
        senderName: currentUserName || currentUserEmail || "User",
        body,
      });
      appendAuditEntry({
        by: currentEditor,
        action: "Shared ticket via messenger",
        field: "Ticket",
        before: "—",
        after: `Sent to ${contact.display_name || contact.email || contact.id}${note ? " with note" : ""}`,
      });
      setIsShareModalOpen(false);
      setShareQuery("");
      setShareMessage("");
      alert(`Ticket sent to ${contact.display_name || contact.email}.`);
    } catch (err) {
      console.error("sendTicketToContact failed:", err);
      setShareError(err instanceof Error ? err.message : String(err));
    } finally {
      setShareSending(false);
    }
  };

  const handleShareSubmit = () => {
    const target = resolveShareContact(shareQuery);
    if (!target) {
      setShareError(
        shareContacts.length === 0
          ? "Teammate list still loading…"
          : "No teammate matches that name. Pick a suggestion or type the exact name."
      );
      return;
    }
    void sendTicketToContact(target);
  };

  // Editable Part Transaction rows used both at the top of the table (Add
  // mode) and inline in place of a saved row (Edit mode). Keeping it as one
  // chunk lets us reuse the same inputs without duplication; rendering it in
  // place keeps the user's scroll position when they click Edit on a row
  // far down the page.
  const renderPartDraftRows = () => (
    <>
      <tr className="bg-slate-900/60 align-top">
        <td className="px-2 py-1.5 text-slate-500 w-10" rowSpan={2}></td>
        <td className="px-1 py-1.5">
          <div className="flex gap-1">
            <input data-tour="part-no" value={partDraft.partNo} onChange={(e) => setPartDraft((d) => ({ ...d, partNo: e.target.value }))} className={`flex-1 min-w-0 rounded border border-white/15 bg-slate-950 px-2 py-1 font-semibold focus:outline-none focus:border-blue-500 ${partDraft.status ? partStatusTextClass(partDraft.status) : "text-white"}`} placeholder="Part No*" />
            <button
              type="button"
              data-tour="part-lookup"
              onClick={handleMarconeLookup}
              disabled={marconeLookupBusy || partsEditDisabled || !partDraft.partNo.trim() || !partDraft.partDist.trim()}
              title={
                !partDraft.partDist.trim()
                  ? "Pick Part Dist. first"
                  : !partDraft.partNo.trim()
                  ? "Enter a Part No first"
                  : "Look up part on Marcone (autofill description, price, stock)"
              }
              className="shrink-0 rounded border border-amber-400/40 bg-amber-500/15 px-2 py-1 text-[10px] font-semibold text-amber-200 hover:bg-amber-500/25 disabled:opacity-40 disabled:cursor-not-allowed transition"
            >
              {marconeLookupBusy ? "…" : "Lookup"}
            </button>
            <button
              type="button"
              onClick={() => setPartInfoOpen(true)}
              disabled={!partInfoLookup || partInfoLookup.partNumber !== partDraft.partNo.trim()}
              title={partInfoLookup && partInfoLookup.partNumber === partDraft.partNo.trim() ? "Part info & warehouse availability" : "Click Lookup first"}
              aria-label="Part info"
              className="shrink-0 rounded border border-sky-400/40 bg-sky-500/15 px-1.5 py-1 text-sky-200 hover:bg-sky-500/25 disabled:opacity-30 disabled:cursor-not-allowed transition"
            >
              <Search className="h-3.5 w-3.5" />
            </button>
            {partInfoOpen && partInfoLookup && (
              <PartInfoModal
                partNumber={partInfoLookup.partNumber}
                initialVendor={partInfoLookup.vendor}
                initialMarcone={partInfoLookup.marcone}
                initialEncompass={partInfoLookup.encompass}
                onClose={() => setPartInfoOpen(false)}
              />
            )}
          </div>
          {marconeLookupMsg ? (
            <div className={`mt-1 text-[10px] ${marconeLookupMsg.kind === "ok" ? "text-emerald-300" : "text-rose-300"}`}>
              {marconeLookupMsg.text}
            </div>
          ) : null}
          {/* Suggested parts from past COMPLETED tickets sharing this model
              number or a similar-sounding problem description — click a
              chip to fill Part No/Description, then Lookup for current
              price/stock. */}
          {partSuggestionsLoading ? (
            <div className="mt-1 text-[10px] text-slate-500">Checking past tickets for suggestions…</div>
          ) : partSuggestions.length > 0 ? (
            <div data-tour="part-suggestions" className="mt-1.5">
              <button
                type="button"
                onClick={() => setPartSuggestionsOpen((o) => !o)}
                aria-expanded={partSuggestionsOpen}
                className="flex items-center gap-1 text-[9px] uppercase tracking-wide text-slate-500 hover:text-slate-300 mb-0.5"
              >
                Suggested (from past tickets) · {partSuggestions.length}
                <ChevronDown className={`h-3 w-3 transition-transform ${partSuggestionsOpen ? "rotate-180" : ""}`} />
              </button>
              {partSuggestionsOpen && (
              <div className="flex flex-wrap gap-1">
                {partSuggestions.map((s) => (
                  <button
                    key={s.partNo}
                    type="button"
                    disabled={partsEditDisabled}
                    onClick={() => setPartDraft((d) => ({ ...d, partNo: s.partNo, partDesc: s.partDesc || d.partDesc }))}
                    title={`Used on ${s.sampleTicketNos.join(", ")}${s.sampleTicketNos.length < s.count ? ` and ${s.count - s.sampleTicketNos.length} more` : ""}`}
                    className="rounded border border-emerald-400/30 bg-emerald-500/10 px-1.5 py-0.5 text-[10px] font-semibold text-emerald-300 hover:bg-emerald-500/20 disabled:opacity-40 disabled:cursor-not-allowed transition"
                  >
                    {s.partNo}
                    {s.partDesc ? ` — ${s.partDesc.length > 28 ? `${s.partDesc.slice(0, 28)}…` : s.partDesc}` : ""}
                    <span className="text-emerald-400/70"> ×{s.count}</span>
                  </button>
                ))}
              </div>
              )}
            </div>
          ) : null}
        </td>
        <td className="px-1 py-1.5">
          <select data-tour="part-dist" value={partDraft.partDist} onChange={(e) => setPartDraft((d) => ({ ...d, partDist: e.target.value }))} className="w-full rounded border border-white/15 bg-slate-950 px-2 py-1 text-white focus:outline-none focus:border-blue-500">
            <option value="">Dist.*</option>
            {/* In-house transfer values like "In-House (Asheville)" are
                stamped by the Use in-house button on the Marcone Lookup
                result — render the current draft value as an option so
                the select doesn't fall back to blank. */}
            {partDraft.partDist.startsWith("In-House (") ? (
              <option value={partDraft.partDist}>{partDraft.partDist}</option>
            ) : null}
            {partDistOptionsForLocation(ticket?.location).map((d) => (
              <option key={d}>{d}</option>
            ))}
          </select>
          <DistBrandSelect
            partNumber={partDraft.partNo}
            partDist={partDraft.partDist}
            value={partDraft.distBrand ?? ""}
            onChange={(v) => setPartDraft((d) => ({ ...d, distBrand: v }))}
            className="mt-1 w-full rounded border border-white/15 bg-slate-950 px-2 py-1 text-[11px] text-white focus:outline-none focus:border-blue-500"
          />
        </td>
        <td className="px-1 py-1.5">
          <input value={partDraft.partDesc} onChange={(e) => setPartDraft((d) => ({ ...d, partDesc: e.target.value }))} className="w-full rounded border border-white/15 bg-slate-950 px-2 py-1 text-white focus:outline-none focus:border-blue-500" placeholder="Description" />
        </td>
        <td className="px-1 py-1.5">
          <input value={partDraft.poNo} onChange={(e) => setPartDraft((d) => ({ ...d, poNo: e.target.value }))} className="w-full rounded border border-white/15 bg-slate-950 px-2 py-1 text-white focus:outline-none focus:border-blue-500" placeholder="PO No (Auto-gen)" />
        </td>
        <td className="px-1 py-1.5">
          <input type="date" value={partDraft.poDate} onChange={(e) => setPartDraft((d) => ({ ...d, poDate: e.target.value }))} className="w-full rounded border border-white/15 bg-slate-950 px-2 py-1 text-white focus:outline-none focus:border-blue-500" title="Auto-populated on PO creation" />
        </td>
        <td className="px-1 py-1.5">
          <input value={partDraft.invoiceNo} onChange={(e) => setPartDraft((d) => ({ ...d, invoiceNo: e.target.value }))} className="w-full rounded border border-white/15 bg-slate-950 px-2 py-1 text-white focus:outline-none focus:border-blue-500" placeholder="Invoice No" />
        </td>
        <td className="px-1 py-1.5">
          <input type="date" value={partDraft.invoiceDate} onChange={(e) => setPartDraft((d) => ({ ...d, invoiceDate: e.target.value }))} className="w-full rounded border border-white/15 bg-slate-950 px-2 py-1 text-white focus:outline-none focus:border-blue-500" />
        </td>
        <td className="px-1 py-1.5">
          <input value={partDraft.quantity} onChange={(e) => setPartDraft((d) => ({ ...d, quantity: e.target.value }))} className="w-20 rounded border border-white/15 bg-slate-950 px-2 py-1 text-white focus:outline-none focus:border-blue-500" placeholder="Qty*" />
        </td>
        <td className="px-1 py-1.5">
          <input value={partDraft.partPrice} onChange={(e) => setPartDraft((d) => ({ ...d, partPrice: e.target.value }))} className="w-full rounded border border-white/15 bg-slate-950 px-2 py-1 text-white focus:outline-none focus:border-blue-500" placeholder="$0.00" />
        </td>
        <td className="px-1 py-1.5">
          <input value={partDraft.coreValue} onChange={(e) => setPartDraft((d) => ({ ...d, coreValue: e.target.value }))} className="w-full rounded border border-white/15 bg-slate-950 px-2 py-1 text-white focus:outline-none focus:border-blue-500" placeholder="$0.00" />
        </td>
        <td className="px-1 py-1.5">
          <input value={partDraft.shipCost} onChange={(e) => setPartDraft((d) => ({ ...d, shipCost: e.target.value }))} className="w-full rounded border border-white/15 bg-slate-950 px-2 py-1 text-white focus:outline-none focus:border-blue-500" placeholder="$0.00" />
        </td>
        <td className="px-1 py-1.5">
          <select value={partDraft.markup || "0"} onChange={(e) => setPartDraft((d) => ({ ...d, markup: e.target.value }))} className="w-full rounded border border-white/15 bg-slate-950 px-2 py-1 text-white focus:outline-none focus:border-blue-500">
            {Array.from({ length: 21 }, (_, i) => i * 5).map((v) => (
              <option key={v} value={String(v)}>{v}%</option>
            ))}
          </select>
        </td>
        <td className="px-1 py-1.5">
          <input value={partDraft.claimTo} onChange={(e) => setPartDraft((d) => ({ ...d, claimTo: e.target.value }))} className="w-full rounded border border-white/15 bg-slate-950 px-2 py-1 text-white focus:outline-none focus:border-blue-500" placeholder="Claim To" />
        </td>
      </tr>
      <tr className="bg-slate-900/40 align-top border-b border-white/10">
        <td className="px-1 py-1.5">
          <select data-tour="part-status" value={partDraft.status} onChange={(e) => setPartDraft((d) => ({ ...d, status: e.target.value }))} className="w-full rounded border border-white/15 bg-slate-950 px-2 py-1 text-white focus:outline-none focus:border-blue-500">
            <option value="">Status*</option>
            {PART_STATUS_OPTIONS.map((s) => <option key={s}>{s}</option>)}
          </select>
        </td>
        <td className="px-1 py-1.5">
          <input value={partDraft.note} onChange={(e) => setPartDraft((d) => ({ ...d, note: e.target.value }))} className="w-full rounded border border-white/15 bg-slate-950 px-2 py-1 text-white focus:outline-none focus:border-blue-500" placeholder="Note" />
        </td>
        <td className="px-1 py-1.5">
          <select value={partDraft.visitId} onChange={(e) => setPartDraft((d) => ({ ...d, visitId: e.target.value }))} className="w-full rounded border border-white/15 bg-slate-950 px-2 py-1 text-white focus:outline-none focus:border-blue-500">
            <option value="">Visit ID*</option>
            {visitLogEntries.map((entry) => (
              <option key={entry.id} value={entry.visitNo}>{entry.visitNo}</option>
            ))}
          </select>
        </td>
        <td className="px-1 py-1.5">
          <input value={partDraft.orderNo} onChange={(e) => setPartDraft((d) => ({ ...d, orderNo: e.target.value }))} className="w-full rounded border border-white/15 bg-slate-950 px-2 py-1 text-white focus:outline-none focus:border-blue-500" placeholder="Order #" />
        </td>
        <td className="px-1 py-1.5">
          <input type="date" value={partDraft.eta} onChange={(e) => setPartDraft((d) => ({ ...d, eta: e.target.value }))} className="w-full rounded border border-white/15 bg-slate-950 px-2 py-1 text-white focus:outline-none focus:border-blue-500" />
        </td>
        <td className="px-1 py-1.5">
          <input value={partDraft.inTracking} onChange={(e) => setPartDraft((d) => ({ ...d, inTracking: e.target.value }))} className="w-full rounded border border-white/15 bg-slate-950 px-2 py-1 text-white focus:outline-none focus:border-blue-500" placeholder="In Track #" />
        </td>
        <td className="px-1 py-1.5">
          <input type="date" value={partDraft.raDate} onChange={(e) => setPartDraft((d) => ({ ...d, raDate: e.target.value }))} className="w-full rounded border border-white/15 bg-slate-950 px-2 py-1 text-white focus:outline-none focus:border-blue-500" />
        </td>
        <td className="px-1 py-1.5">
          <input value={partDraft.raNo} onChange={(e) => setPartDraft((d) => ({ ...d, raNo: e.target.value }))} className="w-full rounded border border-white/15 bg-slate-950 px-2 py-1 text-white focus:outline-none focus:border-blue-500" placeholder="RA #" />
        </td>
        <td className="px-1 py-1.5">
          <input value={partDraft.outTracking} onChange={(e) => setPartDraft((d) => ({ ...d, outTracking: e.target.value }))} className="w-full rounded border border-white/15 bg-slate-950 px-2 py-1 text-white focus:outline-none focus:border-blue-500" placeholder="Out Track #" />
        </td>
        <td className="px-1 py-1.5">
          <input value={partDraft.creditNo} onChange={(e) => setPartDraft((d) => ({ ...d, creditNo: e.target.value }))} className="w-full rounded border border-white/15 bg-slate-950 px-2 py-1 text-white focus:outline-none focus:border-blue-500" placeholder="Credit #" />
        </td>
        <td className="px-2 py-1.5 text-slate-400 text-xs whitespace-nowrap">
          {partMarkupTotalText(partDraft) ? `$${partMarkupTotalText(partDraft)}` : "—"}
        </td>
        <td className="px-2 py-1.5 text-center">
          <input type="checkbox" checked={partDraft.hold === "Hold"} onChange={(e) => setPartDraft((d) => ({ ...d, hold: e.target.checked ? "Hold" : "No" }))} className="accent-blue-500" />
          <div className="text-slate-500 text-[10px]">Hold</div>
        </td>
        <td className="px-2 py-1.5 text-center">
          <input type="checkbox" checked={partDraft.cxPaid === "Paid"} onChange={(e) => setPartDraft((d) => ({ ...d, cxPaid: e.target.checked ? "Paid" : "No" }))} className="accent-blue-500" />
          <div className="text-slate-500 text-[10px]">Paid</div>
        </td>
        <td className="px-2 py-1.5 whitespace-nowrap">
          <button
            type="button"
            data-tour="part-add"
            onClick={savePartRow}
            disabled={partsEditDisabled || !canEditParts}
            className={`rounded border px-3 py-1 text-xs font-semibold transition ${
              partsEditDisabled || !canEditParts
                ? "border-white/10 bg-slate-800 text-slate-500 cursor-not-allowed"
                : "border-blue-400/40 bg-blue-600/30 text-blue-200 hover:bg-blue-600/50"
            }`}
            title={
              partsEditDisabled
                ? "Locked: Parts / Claims / Manager roles only"
                : !canEditParts
                  ? "Your role can only order parts, not add or edit them."
                  : (editingPartId ? "Update part" : "Add part")
            }
          >
            {editingPartId ? "Update" : "Add"}
          </button>
          {editingPartId ? (
            <button type="button" onClick={clearPartForm} className="ml-1 rounded border border-white/15 bg-slate-800 px-3 py-1 text-xs font-semibold text-slate-300 hover:bg-slate-700 transition">
              Cancel
            </button>
          ) : null}
          {erPastRecordAllowed && !editingPartId && (
            <label className="mt-1 flex items-center gap-1 text-[10px] text-amber-300 cursor-pointer" title="A part from ER's history: saved as is, no PO is created.">
              <input type="checkbox" className="accent-amber-500" checked={partPastRecord} onChange={(e) => setPartPastRecord(e.target.checked)} />
              Past record from ER
            </label>
          )}
        </td>
      </tr>
    </>
  );

  // A locked (superseded) visit is still editable — notes, diagnosis,
  // symptoms, resolution, etc. can all be corrected — but Repair Status,
  // Schedule Date, and Technician stay frozen at whatever they were when
  // superseded, since those three drive the ticket's own status/schedule/
  // assignment and only the latest visit should ever be allowed to do that.
  const editingLockedVisit = Boolean(
    editingVisitId && visitLogEntries.find((entry) => entry.id === editingVisitId)?.locked
  );

  // A frozen technician's ticket access is also blocked server-side (see
  // migration 0223's trg_block_frozen_ticket_write trigger) — this early
  // return just keeps them from ever landing on a page they can't act on.
  if (isFrozen) {
    return (
      <>
        <AppHeader />
        <main className="max-w-[1400px] mx-auto px-6 py-8 page-fade-in">
          <div className="panel text-center max-w-md mx-auto">
            <h1 className="text-xl font-semibold">Account frozen</h1>
            <p className="text-sm text-muted-foreground mt-2">Your account has been frozen — you can still open Messages to complete any pending forms, but nothing else is available right now. Contact HR if you have questions.</p>
            <Link
              to="/m/$module/$submodule"
              params={{ module: "admin", submodule: "internal-message-support" }}
              className="btn btn-primary mt-4 inline-flex"
            >
              Go to Messages
            </Link>
          </div>
        </main>
        <Footer />
      </>
    );
  }

  return (
    <>
      <AppHeader />
      {/* Quick-nav rail (hidden under xl). Switches the active tab + scrolls
          tracking sub-section anchors into view. */}
      <TicketSidebar activeTab={activeTab} setActiveTab={setActiveTab} />
      <main className="flex-1 bg-slate-950 py-6">
        {/* Sticky positioning is anchored to the nearest ancestor that's
            taller than this element itself — a dedicated wrapper div sized
            exactly to this box's own height gives it nowhere to "stick"
            (it scrolls away the instant its one-height-tall parent does).
            So this box is a direct child of <main> (which spans the whole
            page, well past this), not wrapped in its own solo container.
            z-10, not z-20 — TicketSidebar's floating rail (fixed, z-20)
            must stay above this box so its hover flyout isn't covered. */}
        <div className="max-w-[1600px] min-[2000px]:max-w-[94vw] mx-auto px-6 sticky top-[64px] z-10 bg-white/8 border border-white/15 rounded-xl p-5 text-white backdrop-blur-md">
            <div className="mb-4 flex items-center gap-4">
              <label htmlFor="ticket-selector" className="text-slate-400 font-semibold whitespace-nowrap">Select Ticket:</label>
              <input
                id="ticket-selector"
                type="text"
                value={selectedTicket}
                onChange={handleInputChange}
                onKeyPress={handleKeyPress}
                placeholder="Enter ticket number... (Press Enter)"
                className="bg-slate-900 border border-white/20 rounded px-3 py-2 text-white text-sm focus:outline-none focus:border-blue-500 placeholder-slate-500 w-64"
              />
              <button
                type="button"
                onClick={copyToNewTicket}
                disabled={!ticket}
                title="Copy to new ticket"
                aria-label="Copy to new ticket"
                className="inline-flex items-center justify-center rounded border border-blue-400/40 bg-blue-500/15 p-2 text-blue-200 transition hover:bg-blue-500/25 disabled:cursor-not-allowed disabled:opacity-50"
              >
                <Copy className="h-4 w-4" />
              </button>
              <button
                type="button"
                onClick={() => setIsShareModalOpen(true)}
                disabled={!ticket}
                title="Send ticket via Internal Messenger"
                aria-label="Send ticket via Internal Messenger"
                className="inline-flex items-center justify-center rounded border border-emerald-400/40 bg-emerald-500/15 p-2 text-emerald-200 transition hover:bg-emerald-500/25 disabled:cursor-not-allowed disabled:opacity-50"
              >
                <Send className="h-4 w-4" />
              </button>
              {/* Guided tours of this page — only your department's (Admin / Super Admin see all). */}
              {myTicketTours.length > 0 && (
              <div className="relative">
                <button
                  type="button"
                  onClick={() => setTourMenuOpen((o) => !o)}
                  disabled={!ticket}
                  title="Take a guided tour of this page"
                  aria-expanded={tourMenuOpen}
                  className="inline-flex items-center gap-1.5 rounded border border-sky-400/40 bg-sky-500/15 px-2.5 py-2 text-xs font-semibold text-sky-200 transition hover:bg-sky-500/25 disabled:cursor-not-allowed disabled:opacity-50"
                >
                  <Compass className="h-4 w-4" /> Tour
                </button>
                {tourMenuOpen && (
                  <>
                    <div className="fixed inset-0 z-30" onClick={() => setTourMenuOpen(false)} />
                    <div className="absolute left-0 top-full mt-1 z-40 w-64 rounded-lg border border-white/10 bg-slate-900 p-1 shadow-2xl">
                      {myTicketTours.map((t) => (
                        <button
                          key={t.id}
                          type="button"
                          onClick={() => {
                            setTourMenuOpen(false);
                            void runTour(t, { setTab: (tab) => setActiveTab(tab as TicketDetailsTab) });
                          }}
                          className="w-full rounded-md px-3 py-2 text-left hover:bg-white/8"
                        >
                          <div className="text-sm font-semibold text-white">{t.title}</div>
                          <div className="text-[11px] text-slate-400">{t.steps.length} steps</div>
                        </button>
                      ))}
                    </div>
                  </>
                )}
              </div>
              )}
              {ticketNo === PRACTICE_TICKET_NO && (
                <span className="rounded border border-amber-400/40 bg-amber-500/15 px-2 py-1 text-xs font-semibold text-amber-200">
                  Practice ticket — made-up details, nothing here is saved
                </span>
              )}

              {/* Claims Readiness — compact alert next to the ticket
                  actions, showing what's missing before this ticket can go
                  to Claims. Visible to everyone; click for the short list
                  of what's left (the full checklist with detail text is
                  further down the page). */}
              {claimsReadiness && (
                <div className="relative" data-tour="ticket-claims-badge">
                  <button
                    type="button"
                    onClick={() => setClaimsReadinessPopoverOpen((v) => !v)}
                    title="Claims Readiness"
                    className={`inline-flex items-center gap-1.5 rounded border p-2 text-xs font-semibold transition ${
                      claimsReadiness.allDone
                        ? "border-emerald-400/40 bg-emerald-500/15 text-emerald-200 hover:bg-emerald-500/25"
                        : "border-amber-400/40 bg-amber-500/15 text-amber-200 hover:bg-amber-500/25"
                    }`}
                  >
                    <ClipboardCheck className="h-4 w-4" />
                    {claimsReadiness.doneCount}/{claimsReadiness.items.length}
                  </button>
                  {claimsReadinessPopoverOpen && (
                    <div className="absolute left-0 top-full z-20 mt-1 w-72 rounded-lg border border-white/10 bg-slate-900 p-3 shadow-xl">
                      <p className="text-xs font-semibold text-slate-200 mb-2">Claims Readiness</p>
                      {claimsReadiness.allDone ? (
                        <p className="text-xs text-emerald-300">✓ Ready for Claims</p>
                      ) : (
                        <ul className="space-y-1">
                          {claimsReadiness.items.filter((item) => !item.skip && !item.done).map((item, i) => (
                            <li key={i} className="text-xs text-rose-300">✗ {item.label}</li>
                          ))}
                        </ul>
                      )}
                    </div>
                  )}
                </div>
              )}

              {/* Redo — same compact badge as Claims Readiness, only on a
                  redo (Repeat Call YES or a Redo Ticket # on file). Opens the
                  original ticket in a new tab when its number is known. */}
              {ticket && (ticket.repeatCall === "YES" || String(ticket.redoTicketNo ?? "").trim() !== "") && (() => {
                const original = String(ticket.redoTicketNo ?? "").trim();
                const cls = "inline-flex items-center gap-1.5 rounded border border-rose-400/40 bg-rose-500/15 p-2 text-xs font-semibold text-rose-200";
                const label = (<><RotateCcw className="h-4 w-4" />REDO{original ? <span className="font-mono font-normal text-rose-200/80">· {original}</span> : null}</>);
                return original ? (
                  <a
                    href={`/ticket/${encodeURIComponent(original)}`}
                    target="_blank"
                    rel="noopener noreferrer"
                    title={`Redo of ticket ${original} — open the original ticket`}
                    className={`${cls} transition hover:bg-rose-500/25`}
                  >
                    {label}
                  </a>
                ) : (
                  <span title="This ticket is a redo (repeat call)" className={cls}>{label}</span>
                );
              })()}

              {/* Alert Messages Display - Inline beside controls. Only
                  alerts flagged "Show internally" clutter this view — a
                  mobile-popup-only alert stays out of the way here. */}
              {(() => {
                const internalAlerts = alertMessages.filter((a) => a.showInternal);
                if (internalAlerts.length === 0) return null;
                return (
                  <div className="flex items-center gap-2 flex-1 min-w-0">
                    {internalAlerts.slice(0, 1).map((alert) => {
                      const by = (alert.createdBy && profileNameById[alert.createdBy]) || alert.createdBy || "Unknown";
                      const when = alert.createdAt ? new Date(alert.createdAt).toLocaleString() : "";
                      return (
                        <div
                          key={alert.id}
                          className="bg-amber-500/30 border-2 border-amber-400/60 rounded px-4 py-2.5 flex items-center gap-3 flex-1 min-w-0 shadow-lg"
                          title={`By ${by} • ${when}`}
                        >
                          <span className="text-amber-200 font-bold text-sm whitespace-nowrap">⚠️ ALERT:</span>
                          {/* Wraps to 2 lines inside the header card; the full text is on hover. */}
                          <span className="text-white font-semibold text-sm line-clamp-2 break-words flex-1 min-w-0" title={alert.text}>{alert.text}</span>
                          <span className="text-amber-200/80 text-xs whitespace-nowrap hidden lg:inline font-medium">
                            {by.split('@')[0]} • {when.split(',')[0]}
                          </span>
                          {alert.mobilePopup && (
                            <span className="hidden lg:inline shrink-0" title="Also pops up for technicians on mobile">
                              <Smartphone className="h-3.5 w-3.5 text-amber-200/80" strokeWidth={2} />
                            </span>
                          )}
                          <button
                            type="button"
                            onClick={() => removeAlertMessage(alert.id)}
                            className="text-amber-200 hover:text-white transition text-sm font-bold whitespace-nowrap ml-2 hover:scale-110"
                          >
                            ✕
                          </button>
                        </div>
                      );
                    })}
                    {internalAlerts.length > 1 && (
                      <span className="text-amber-300 text-sm font-semibold whitespace-nowrap">+{internalAlerts.length - 1} more</span>
                    )}
                  </div>
                );
              })()}
            </div>
            <div>
              <div data-tour="ticket-header" className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
                <h1 className="text-3xl font-bold text-white">Ticket #{ticketNo}</h1>

                {ticket ? (
                  <div className="text-sm text-slate-300 leading-relaxed text-right">
                    <span className="text-slate-400">Account</span>{" "}
                    {(() => {
                      // Squaretrade tickets jump to the appointment-completion
                      // form so the claims team can close out the repair
                      // without leaving the hub. Every other account still
                      // opens the ServicePower workorders dashboard. Each
                      // Squaretrade ticket carries its own token, so we
                      // resolve the URL per-ticket via squaretradeUrl
                      // (falls back to the Squaretrade landing form when
                      // no token has been saved yet).
                      const accountName = String(ticket.account || "").toLowerCase().replace(/\s+/g, "");
                      const isNSA = accountName.includes("nsa") || String(ticket.ticketSource || "").toUpperCase().includes("NSA");
                      const isSquaretrade = !isNSA && accountName.includes("squaretrade");
                      const hasSaved = isSquaretrade && Boolean(squaretradeUrl);
                      const href = isNSA
                        ? "https://nationalservicealliance.com/login.php"
                        : isSquaretrade
                          ? squaretradeUrl || buildServicePowerWorkorderUrl(ticketNo)
                          : `https://hub.servicepower.com/dashboard/workorders/${encodeURIComponent(ticketNo)}`;
                      const title = isNSA
                        ? "Open NSA Service Facility Portal"
                        : isSquaretrade
                          ? hasSaved
                            ? "Open this ticket's Squaretrade appointment completion form in a new tab"
                            : "Opens this work order in ServicePower HUB so you can read the Appointment Completion URL and paste it back here via the pencil icon."
                          : "Open this work order in ServicePower HUB";
                      return (
                        <>
                          <a
                            href={href}
                            target="_blank"
                            rel="noopener noreferrer"
                            title={title}
                            className="font-semibold text-white underline-offset-2 hover:underline hover:text-blue-300 transition-colors"
                          >
                            {ticket.account}
                          </a>
                          {isSquaretrade && (
                            <button
                              type="button"
                              onClick={() => {
                                setSquaretradeDraft(squaretradeUrl);
                                setSquaretradeEditOpen(true);
                              }}
                              title={hasSaved ? "Edit appointment completion URL (auto-synced from ServicePower running notes)" : "Set appointment completion URL for this ticket — usually auto-extracted from ServicePower running notes"}
                              className={`ml-1.5 inline-flex h-5 w-5 items-center justify-center rounded border align-middle transition-colors ${hasSaved ? "border-emerald-400/40 text-emerald-300 hover:bg-emerald-400/10" : "border-amber-400/40 text-amber-300 hover:bg-amber-400/10"}`}
                            >
                              <Pencil className="h-3 w-3" />
                            </button>
                          )}
                        </>
                      );
                    })()}
                    <span className="mx-3 text-slate-600">•</span>
                    <span className="text-slate-400">Warranty</span> <span className="font-semibold text-white">{warrantyAcronym(ticket.warrantyType) }</span>
                    <span className="mx-3 text-slate-600">•</span>
                    <span className="text-slate-400">Status</span> <span className="font-semibold text-blue-300">{ticket.status}</span>
                    <span className="mx-3 text-slate-600">•</span>
                    <span className="text-slate-400">Product</span> <span className="font-semibold text-white">{ticket.productCategory || ticket.product}</span>
                    <span className="mx-3 text-slate-600">•</span>
                    <span className="text-slate-400">TAT</span> <span className="font-semibold text-white">{ticket.tat}</span>
                    <span className="mx-3 text-slate-600">•</span>
                    <span className="text-slate-400">Schedule</span> <span className="font-semibold text-white">{ticket.scheduleDate}</span>
                    <span className="mx-3 text-slate-600">•</span>
                    {/* Tier (Assurant / GE / Miele only) — derived from the
                        customer ZIP + warranty company. Shows the tier
                        code by itself (no dollar amount); "Base" / no
                        match renders as N/A so the ribbon stays clean. */}
                    {(() => {
                      const tier = resolveTierCode(ticket.account, ticket.zip, ticket.accountNo);
                      const display = tier && tier.code && tier.code.toLowerCase() !== "base"
                        ? tier.code
                        : "N/A";
                      return (
                        <>
                          <span className="text-slate-400">Tier</span>{" "}
                          <span className="font-semibold text-white">{display}</span>
                        </>
                      );
                    })()}
                    {/* Misdiagnosed — manager-tier only. Flags that the tech's
                        diagnosis was wrong, which is why the repair ran long.
                        Who set/unset it is captured in the Change Log via
                        appendAuditEntry -> logTicketAuditEntry. */}
                    {canFlagMisdiagnosed && (
                      <>
                        <span className="mx-3 text-slate-600">•</span>
                        <label
                          className={`inline-flex items-center gap-1.5 cursor-pointer select-none align-middle ${ticket.misdiagnosed ? "text-red-300" : "text-slate-400"}`}
                          title="Flag this ticket if the technician's diagnosis was wrong — visible only to managers/admins"
                        >
                          <input
                            type="checkbox"
                            checked={Boolean(ticket.misdiagnosed)}
                            onChange={toggleMisdiagnosed}
                            className="h-3.5 w-3.5 rounded border-white/30 accent-red-500"
                          />
                          <span className="font-semibold">Misdiagnosed</span>
                        </label>
                        {misdiagnosedAuditEntries.length > 0 && (
                          <span
                            className="ml-1.5 text-xs text-slate-500 align-middle cursor-help"
                            title={misdiagnosedAuditEntries
                              .map((e) => `${e.after === "Yes" ? "Flagged" : "Unflagged"} by ${e.by} — ${new Date(e.timestamp).toLocaleString()}`)
                              .join("\n")}
                          >
                            ({misdiagnosedAuditEntries[0].after === "Yes" ? "flagged" : "unflagged"} by {misdiagnosedAuditEntries[0].by}, {new Date(misdiagnosedAuditEntries[0].timestamp).toLocaleDateString()})
                          </span>
                        )}
                      </>
                    )}
                  </div>
                ) : (
                  <div className="w-full mt-3 rounded border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-sm text-amber-200">
                    No ticket data is available for this number yet.
                  </div>
                )}
              </div>
              {ticket && outOfCoverage && (
                <div className="mt-3 rounded-md border border-rose-500/40 bg-rose-500/15 px-3 py-2 text-sm font-semibold text-rose-200">
                  *** Out of Coverage ***{" "}
                  <span className="font-normal text-rose-200/90">
                    {/\d/.test(String(ticket.zip ?? ""))
                      ? `ZIP ${ticket.zip} isn't in our coverage area (Location Management).`
                      : "This ticket has no ZIP code, so it isn't in any branch's coverage."}
                  </span>
                </div>
              )}
            </div>
        </div>

        {/* Tabs replaced by the floating TicketSidebar — kept here as a
            comment marker so it's clear the navigation lives on the rail.

            But the rail is hidden under md (<768px) where it would overlap
            the body. So phone users get a horizontal tab strip in its
            place that switches the same four sections. */}
        <div className="md:hidden sticky top-[64px] z-10 -mx-1 px-1 pb-2">
          <div className="overflow-x-auto">
            <div data-tour="ticket-tabs" className="flex gap-1 rounded-lg border border-white/10 bg-slate-900/85 backdrop-blur-md p-1 shadow-sm shadow-blue-900/20 w-max">
              {([
                { tab: "general", label: "General" },
                { tab: "tracking", label: "Tracking" },
              ] as const).map(({ tab, label }) => (
                <button
                  key={tab}
                  type="button"
                  onClick={() => setActiveTab(tab)}
                  className={`whitespace-nowrap rounded-md px-3 py-1.5 text-xs font-semibold transition-colors ${
                    activeTab === tab
                      ? "bg-blue-500/25 text-white border border-blue-400/40"
                      : "text-slate-300 hover:bg-white/8 hover:text-white border border-transparent"
                  }`}
                >
                  {label}
                </button>
              ))}
            </div>
          </div>
        </div>

        {/* Content */}
        <div className="max-w-[1600px] min-[2000px]:max-w-[94vw] mx-auto px-6 py-6">
        {!ticket ? (
          <div className="rounded-lg border border-white/10 bg-slate-900/50 p-6 text-slate-300">
            <p className="text-lg font-semibold text-white">Ticket not found</p>
            <p className="mt-2 text-sm text-slate-400">
              The ticket number {ticketNo} does not have a matching record in the current sample data.
            </p>
          </div>
        ) : activeTab === "general" && (
          <div className="space-y-8">
            {/* General Information */}
            <div>
              <div className="flex items-center justify-between mb-4">
                <div className="flex items-center gap-3">
                  <h3 className="text-lg font-semibold text-blue-400">General Information</h3>
                  <div className="flex items-center gap-2">
                    <a
                      href="/m/tickets/work-map"
                      target="_blank"
                      rel="noopener noreferrer"
                      title="Open Work Map"
                      className="inline-flex h-8 w-8 items-center justify-center rounded-md border border-white/15 bg-slate-800 text-slate-200 transition hover:border-blue-400/50 hover:text-blue-300"
                    >
                      <MapIcon className="h-4 w-4" />
                    </a>
                    <a
                      href="/m/tickets/work-planner"
                      target="_blank"
                      rel="noopener noreferrer"
                      title="Open Daily Schedule"
                      className="inline-flex h-8 w-8 items-center justify-center rounded-md border border-white/15 bg-slate-800 text-slate-200 transition hover:border-blue-400/50 hover:text-blue-300"
                    >
                      <CalendarDays className="h-4 w-4" />
                    </a>
                    <span
                      className="rounded-md bg-emerald-700/30 border border-emerald-500/40 px-2.5 py-1 text-sm font-bold text-emerald-200"
                      title="Driving distance from office to customer"
                    >
                      {officeDistanceMiles != null ? `${officeDistanceMiles.toFixed(1)} mi` : "— mi"}
                    </span>
                  </div>
                </div>
                <div className="flex gap-2">
                  {!isEditingCustomerInfo ? (
                    <button
                      onClick={startEditingCustomerInfo}
                      className="px-4 py-2 rounded-lg bg-blue-600 hover:bg-blue-700 text-white text-sm font-semibold transition-colors"
                    >
                      Edit Customer Info
                    </button>
                  ) : (
                    <>
                      <button
                        onClick={saveCustomerInfo}
                        className="px-4 py-2 rounded-lg bg-green-600 hover:bg-green-700 text-white text-sm font-semibold transition-colors"
                      >
                        Save
                      </button>
                      <button
                        onClick={cancelEditingCustomerInfo}
                        className="px-4 py-2 rounded-lg bg-slate-700 hover:bg-slate-600 text-white text-sm font-semibold transition-colors"
                      >
                        Cancel
                      </button>
                    </>
                  )}
                </div>
              </div>

              {/* Customer Information - Prominent Display */}
              <div data-tour="ticket-customer" className="space-y-4 mb-8 rounded-lg border border-blue-500/30 bg-blue-900/20 p-4">
                <h4 className="font-semibold text-slate-300 text-sm">Customer</h4>
                {!isEditingCustomerInfo ? (
                  <>
                    <div className="grid grid-cols-3 gap-4 text-sm">
                      <div>
                        <div className="text-slate-500 font-semibold text-xs">Name</div>
                        <div className="text-white font-semibold mt-1">{ticket.firstName} {ticket.lastName}</div>
                      </div>
                      <div>
                        <div className="text-slate-500 font-semibold text-xs">Phone</div>
                        <div className="text-white font-semibold mt-1">{ticket.homePhone || ticket.cellPhone || "—"}</div>
                      </div>
                      <div>
                        <div className="text-slate-500 font-semibold text-xs">Location</div>
                        <div className="text-white font-semibold mt-1">
                          {outOfCoverage ? (
                            <>
                              <span className="text-rose-300">Out of coverage</span>
                              {ticket.location && <span className="ml-1 text-xs font-normal text-slate-400">(filed under {ticket.location})</span>}
                            </>
                          ) : (
                            ticket.location || ticket.city || "—"
                          )}
                        </div>
                      </div>
                    </div>
                    {/* NSA-specific identifiers shown inside customer card */}
                    {String(ticket.ticketSource || "").toUpperCase().includes("NSA") ? (
                      <div className="grid grid-cols-3 gap-4 text-sm mt-3 pt-3 border-t border-orange-500/20">
                        <div>
                          <div className="text-slate-500 font-semibold text-xs">Account No</div>
                          <div className="text-orange-300 font-semibold mt-1">
                            {ticket.accountNo || "MEMPHISUAI"}
                          </div>
                        </div>
                        <div>
                          <div className="text-slate-500 font-semibold text-xs">Case Number</div>
                          <div className="text-white font-semibold mt-1">{ticket.caseNumber || ticket.nsaCaseNumber || "—"}</div>
                        </div>
                        <div>
                          <div className="text-slate-500 font-semibold text-xs">Master Code</div>
                          <div className="text-white font-semibold mt-1">{ticket.nsaMasterCode || String(ticket.ticketNo || "").slice(0, 3) || "—"}</div>
                        </div>
                      </div>
                    ) : ticket.caseNumber ? (
                      // Non-NSA ticket with a manually-entered case number
                      // (New Ticket's "Case Number" field, tickets.case_number,
                      // migration 0056) — same styling as the NSA callout
                      // above, just without the NSA-only Account No / Master
                      // Code fields, which don't apply here.
                      <div className="grid grid-cols-3 gap-4 text-sm mt-3 pt-3 border-t border-white/10">
                        <div>
                          <div className="text-slate-500 font-semibold text-xs">Case Number</div>
                          <div className="text-white font-semibold mt-1">{ticket.caseNumber}</div>
                        </div>
                      </div>
                    ) : null}
                  </>
                ) : (
                  <div className="grid grid-cols-3 gap-4 text-sm">
                    {/* Name is intentionally read-only — only address fields
                        and phone numbers may be edited from the ticket page. */}
                    <div className="col-span-2">
                      <label className="text-slate-500 font-semibold text-xs block mb-1">Name <span className="ml-1 text-[10px] uppercase tracking-wide text-slate-600">read-only</span></label>
                      <div className="px-3 py-2 rounded bg-slate-900/60 border border-slate-700 text-slate-300 text-sm">
                        {ticket.firstName} {ticket.lastName}
                      </div>
                    </div>
                    <div>
                      <label className="text-slate-500 font-semibold text-xs block mb-1">City</label>
                      <input
                        type="text"
                        value={editedCustomerInfo.city || ""}
                        onChange={(e) => setEditedCustomerInfo({ ...editedCustomerInfo, city: e.target.value })}
                        className="w-full px-3 py-2 rounded bg-slate-800 border border-slate-600 text-white text-sm focus:outline-none focus:border-blue-400"
                      />
                    </div>
                  </div>
                )}
              </div>

              {/* Remaining Customer Details */}
              <div className="space-y-4 mb-8 rounded-lg border border-blue-500/30 bg-blue-900/20 p-4">
                <h4 className="font-semibold text-slate-300">Contact Details</h4>
                {!isEditingCustomerInfo ? (
                  <div className="grid grid-cols-2 gap-4 text-sm">
                    <div>
                      <label className="text-slate-500 font-semibold">Address</label>
                      <div className="text-white mt-1">{ticket.address}</div>
                    </div>
                    <div>
                      <label className="text-slate-500 font-semibold">Address 2</label>
                      <div className="text-white mt-1">{ticket.address2 || "—"}</div>
                    </div>
                    <div>
                      <label className="text-slate-500 font-semibold">State/Zip</label>
                      <div className="text-white mt-1">{ticket.state} {ticket.zip}</div>
                      {outOfCoverage && (
                        <span className="mt-1 inline-block rounded bg-rose-700 px-2 py-0.5 text-[11px] font-bold uppercase tracking-wide text-white">Out of coverage</span>
                      )}
                    </div>
                    <div>
                      <label className="text-slate-500 font-semibold">Home Phone</label>
                      <div className="text-white mt-1">{ticket.homePhone}</div>
                    </div>
                    <div>
                      <label className="text-slate-500 font-semibold">Cell Phone</label>
                      <div className="text-white mt-1">{ticket.cellPhone}</div>
                    </div>
                    <div>
                      <label className="text-slate-500 font-semibold">Alternate Phone</label>
                      <div className="text-white mt-1">{ticket.altPhone || "—"}</div>
                    </div>
                    <div>
                      <label className="text-slate-500 font-semibold">Email</label>
                      <div className="text-white mt-1">{ticket.email}</div>
                    </div>
                    {/* Tier Code — derived from warranty company + customer
                        ZIP. Shows the tier code only (no dollar amount);
                        "Base" / no match renders as N/A. */}
                    {(() => {
                      const tier = resolveTierCode(ticket.account, ticket.zip, ticket.accountNo);
                      const display = tier && tier.code && tier.code.toLowerCase() !== "base"
                        ? tier.code
                        : "N/A";
                      const showCompany = tier && display !== "N/A";
                      return (
                        <div>
                          <label className="text-slate-500 font-semibold">Tier Code</label>
                          <div className="text-white mt-1">
                            {display}
                            {showCompany ? (
                              <span className="ml-2 text-xs font-normal text-slate-400">({tier.company})</span>
                            ) : null}
                          </div>
                        </div>
                      );
                    })()}
                  </div>
                ) : (
                  <div className="grid grid-cols-2 gap-4 text-sm">
                    <div>
                      <label className="text-slate-500 font-semibold block mb-1">Address</label>
                      <input
                        type="text"
                        value={editedCustomerInfo.address || ""}
                        onChange={(e) => setEditedCustomerInfo({ ...editedCustomerInfo, address: e.target.value })}
                        className="w-full px-3 py-2 rounded bg-slate-800 border border-slate-600 text-white text-sm focus:outline-none focus:border-blue-400"
                      />
                    </div>
                    <div>
                      <label className="text-slate-500 font-semibold block mb-1">Address 2</label>
                      <input
                        type="text"
                        value={editedCustomerInfo.address2 || ""}
                        onChange={(e) => setEditedCustomerInfo({ ...editedCustomerInfo, address2: e.target.value })}
                        className="w-full px-3 py-2 rounded bg-slate-800 border border-slate-600 text-white text-sm focus:outline-none focus:border-blue-400"
                      />
                    </div>
                    <div>
                      <label className="text-slate-500 font-semibold block mb-1">State</label>
                      <input
                        type="text"
                        value={editedCustomerInfo.state || ""}
                        onChange={(e) => setEditedCustomerInfo({ ...editedCustomerInfo, state: e.target.value })}
                        className="w-full px-3 py-2 rounded bg-slate-800 border border-slate-600 text-white text-sm focus:outline-none focus:border-blue-400"
                      />
                    </div>
                    <div>
                      <label className="text-slate-500 font-semibold block mb-1">Zip Code</label>
                      <input
                        type="text"
                        value={editedCustomerInfo.zip || ""}
                        onChange={(e) => setEditedCustomerInfo({ ...editedCustomerInfo, zip: e.target.value })}
                        className="w-full px-3 py-2 rounded bg-slate-800 border border-slate-600 text-white text-sm focus:outline-none focus:border-blue-400"
                      />
                    </div>
                    <div>
                      <label className="text-slate-500 font-semibold block mb-1">Home Phone</label>
                      <input
                        type="tel"
                        value={editedCustomerInfo.homePhone || ""}
                        onChange={(e) => setEditedCustomerInfo({ ...editedCustomerInfo, homePhone: e.target.value })}
                        className="w-full px-3 py-2 rounded bg-slate-800 border border-slate-600 text-white text-sm focus:outline-none focus:border-blue-400"
                      />
                    </div>
                    <div>
                      <label className="text-slate-500 font-semibold block mb-1">Cell Phone</label>
                      <input
                        type="tel"
                        value={editedCustomerInfo.cellPhone || ""}
                        onChange={(e) => setEditedCustomerInfo({ ...editedCustomerInfo, cellPhone: e.target.value })}
                        className="w-full px-3 py-2 rounded bg-slate-800 border border-slate-600 text-white text-sm focus:outline-none focus:border-blue-400"
                      />
                    </div>
                    <div>
                      <label className="text-slate-500 font-semibold block mb-1">Alternate Phone</label>
                      <input
                        type="tel"
                        value={editedCustomerInfo.altPhone || ""}
                        onChange={(e) => setEditedCustomerInfo({ ...editedCustomerInfo, altPhone: e.target.value })}
                        placeholder="Optional"
                        className="w-full px-3 py-2 rounded bg-slate-800 border border-slate-600 text-white text-sm focus:outline-none focus:border-blue-400"
                      />
                    </div>
                    <div className="col-span-2">
                      <label className="text-slate-500 font-semibold block mb-1">Email <span className="ml-1 text-[10px] uppercase tracking-wide text-slate-600">read-only</span></label>
                      <div className="px-3 py-2 rounded bg-slate-900/60 border border-slate-700 text-slate-300 text-sm">
                        {ticket.email || "—"}
                      </div>
                    </div>
                  </div>
                )}
              </div>

              {/* Product Information */}
              <div data-tour="ticket-product" className="space-y-4 mb-8 rounded-lg border border-blue-500/30 bg-blue-900/20 p-4">
                <div className="flex items-center justify-between gap-2 flex-wrap">
                  <h4 className="font-semibold text-slate-300">Product Information</h4>
                  <div className="flex items-center gap-2 flex-wrap">
                    {/* Per-model reference links — synced across every ticket
                        sharing this model number. Saving here updates them
                        for all matching tickets at once. Each field can hold
                        multiple links. */}
                    <ModelResourceButton
                      label="Exploded View"
                      urls={modelResources.explodedViewUrls}
                      onEdit={() => setModelResourceModal({ kind: "exploded", values: modelResources.explodedViewUrls.length ? modelResources.explodedViewUrls : [""] })}
                    />
                    <ModelResourceButton
                      label="Service Bulletin"
                      urls={modelResources.serviceBulletinUrls}
                      onEdit={() => setModelResourceModal({ kind: "bulletin", values: modelResources.serviceBulletinUrls.length ? modelResources.serviceBulletinUrls : [""] })}
                    />
                    <ModelResourceButton
                      label="Tech Data Sheet"
                      urls={modelResources.techDataSheetUrls}
                      onEdit={() => setModelResourceModal({ kind: "techDataSheet", values: modelResources.techDataSheetUrls.length ? modelResources.techDataSheetUrls : [""] })}
                    />
                    {!isEditingProductInfo ? (
                      <button
                        onClick={startEditingProductInfo}
                        className="px-3 py-1 rounded-lg bg-blue-600/20 hover:bg-blue-600/30 text-blue-300 text-xs font-semibold transition-colors border border-blue-500/30"
                      >
                        Edit Product Info
                      </button>
                    ) : (
                      <div className="flex gap-2">
                        <button
                          onClick={saveProductInfo}
                          className="px-4 py-2 rounded-lg bg-green-600 hover:bg-green-700 text-white text-sm font-semibold transition-colors"
                        >
                          Save
                        </button>
                        <button
                          onClick={cancelEditingProductInfo}
                          className="px-4 py-2 rounded-lg bg-slate-700 hover:bg-slate-600 text-white text-sm font-semibold transition-colors"
                        >
                          Cancel
                        </button>
                      </div>
                    )}
                  </div>
                </div>
                {!isEditingProductInfo ? (
                  <div className="grid grid-cols-2 gap-4 text-sm">
                    <div>
                      <label className="text-slate-500 font-semibold">Brand</label>
                      <div className="text-white mt-1">{ticket.brand || "—"}</div>
                    </div>
                    <div>
                      <label className="text-slate-500 font-semibold">Model Code</label>
                      <div className="text-white mt-1">{ticket.model || "—"}</div>
                    </div>
                    <div>
                      <label className="text-slate-500 font-semibold">Serial No</label>
                      <div className="text-white mt-1">{ticket.serialNo || "—"}</div>
                    </div>
                    <div>
                      <label className="text-slate-500 font-semibold">Model Version</label>
                      <div className="text-white mt-1">{ticket.modelVersion || "—"}</div>
                    </div>
                    <div>
                      <label className="text-slate-500 font-semibold">Redo Ticket #</label>
                      <div className="text-white mt-1">{ticket.redoTicketNo || "NONE"}</div>
                    </div>
                    <div>
                      <label className="text-slate-500 font-semibold">Case Number</label>
                      <div className="text-white mt-1">{ticket.caseNumber || "—"}</div>
                    </div>
                    <div>
                      <label className="text-slate-500 font-semibold">Product Category</label>
                      <div className="text-white mt-1">{ticket.productCategory || "—"}</div>
                    </div>
                    <div>
                      <label className="text-slate-500 font-semibold">Purchase Date</label>
                      <div className="text-white mt-1">{ticket.purchaseDate || "—"}</div>
                    </div>
                    <div>
                      <label className="text-slate-500 font-semibold">Warranty Type</label>
                      <div className="flex items-center gap-2 mt-1">
                        <span className="text-white">{ticket.warrantyType || "—"}</span>
                        {ticket.serviceContract ? (
                          <span className="text-xs font-semibold px-2 py-0.5 rounded bg-amber-500/15 text-amber-300 border border-amber-500/30" title="Synced from ServicePower">
                            {ticket.serviceContract}
                          </span>
                        ) : null}
                      </div>
                    </div>
                    <div className="col-span-2">
                      <label className="text-slate-500 font-semibold">Claim Company</label>
                      <div className="text-white mt-1">{ticket.claimCompany || "—"}</div>
                    </div>
                  </div>
                ) : (
                  <div className="grid grid-cols-2 gap-4 text-sm">
                    <div>
                      <label className="text-slate-400 font-semibold text-xs mb-1 block">Brand</label>
                      <input
                        type="text"
                        value={editedProductInfo.brand || ""}
                        onChange={(e) => setEditedProductInfo({ ...editedProductInfo, brand: e.target.value })}
                        className="w-full px-3 py-2 rounded bg-slate-800 border border-slate-600 text-white text-sm focus:outline-none focus:border-blue-400"
                      />
                    </div>
                    <div>
                      <label className="text-slate-400 font-semibold text-xs mb-1 block">Model Code</label>
                      <input
                        type="text"
                        value={editedProductInfo.model || ""}
                        onChange={(e) => setEditedProductInfo({ ...editedProductInfo, model: e.target.value })}
                        className="w-full px-3 py-2 rounded bg-slate-800 border border-slate-600 text-white text-sm focus:outline-none focus:border-blue-400"
                      />
                    </div>
                    <div>
                      <label className="text-slate-400 font-semibold text-xs mb-1 block">Serial No</label>
                      <input
                        type="text"
                        value={editedProductInfo.serialNo || ""}
                        onChange={(e) => setEditedProductInfo({ ...editedProductInfo, serialNo: e.target.value })}
                        className="w-full px-3 py-2 rounded bg-slate-800 border border-slate-600 text-white text-sm focus:outline-none focus:border-blue-400"
                      />
                    </div>
                    <div>
                      <label className="text-slate-400 font-semibold text-xs mb-1 block">Model Version</label>
                      <input
                        type="text"
                        value={editedProductInfo.modelVersion ?? ""}
                        onChange={(e) => setEditedProductInfo({ ...editedProductInfo, modelVersion: e.target.value })}
                        className="w-full px-3 py-2 rounded bg-slate-800 border border-slate-600 text-white text-sm focus:outline-none focus:border-blue-400"
                      />
                    </div>
                    <div>
                      <label className="text-slate-400 font-semibold text-xs mb-1 block">Redo Ticket #</label>
                      <input
                        type="text"
                        value={editedProductInfo.redoTicketNo ?? ""}
                        onChange={(e) => setEditedProductInfo({ ...editedProductInfo, redoTicketNo: e.target.value })}
                        className="w-full px-3 py-2 rounded bg-slate-800 border border-slate-600 text-white text-sm focus:outline-none focus:border-blue-400"
                      />
                    </div>
                    <div>
                      <label className="text-slate-400 font-semibold text-xs mb-1 block">Case Number</label>
                      <input
                        type="text"
                        value={editedProductInfo.caseNumber ?? ""}
                        onChange={(e) => setEditedProductInfo({ ...editedProductInfo, caseNumber: e.target.value })}
                        className="w-full px-3 py-2 rounded bg-slate-800 border border-slate-600 text-white text-sm focus:outline-none focus:border-blue-400"
                      />
                    </div>
                    <div>
                      <label className="text-slate-400 font-semibold text-xs mb-1 block">Product Category</label>
                      <select
                        value={editedProductInfo.productCategory || ""}
                        onChange={(e) => setEditedProductInfo({ ...editedProductInfo, productCategory: e.target.value })}
                        className="w-full px-3 py-2 rounded bg-slate-800 border border-slate-600 text-white text-sm focus:outline-none focus:border-blue-400"
                      >
                        <option value="">(product category)</option>
                        {PRODUCT_CATEGORY_OPTIONS.map((c) => <option key={c} value={c}>{c}</option>)}
                      </select>
                    </div>
                    <div>
                      <label className="text-slate-400 font-semibold text-xs mb-1 block">Purchase Date</label>
                      <input
                        type="text"
                        value={editedProductInfo.purchaseDate || ""}
                        onChange={(e) => setEditedProductInfo({ ...editedProductInfo, purchaseDate: e.target.value })}
                        className="w-full px-3 py-2 rounded bg-slate-800 border border-slate-600 text-white text-sm focus:outline-none focus:border-blue-400"
                      />
                    </div>
                    <div>
                      <label className="text-slate-400 font-semibold text-xs mb-1 block">Warranty Type</label>
                      <div className="flex items-center gap-2">
                        <select
                          value={editedProductInfo.warrantyType || ""}
                          onChange={(e) => setEditedProductInfo({ ...editedProductInfo, warrantyType: e.target.value })}
                          className="flex-1 px-3 py-2 rounded bg-slate-800 border border-slate-600 text-white text-sm focus:outline-none focus:border-blue-400"
                        >
                          <option value="">(warranty type)</option>
                          {WARRANTY_TYPE_OPTIONS.map((w) => <option key={w} value={w}>{w}</option>)}
                        </select>
                        {ticket.serviceContract ? (
                          <span className="shrink-0 text-xs font-semibold px-2 py-1 rounded bg-amber-500/15 text-amber-300 border border-amber-500/30" title="Service Contract — synced from ServicePower (read-only)">
                            {ticket.serviceContract}
                          </span>
                        ) : null}
                      </div>
                    </div>
                    <div className="col-span-2">
                      <label className="text-slate-400 font-semibold text-xs mb-1 block">Claim Company</label>
                      <select
                        value={editedProductInfo.claimCompany || ""}
                        onChange={(e) => setEditedProductInfo({ ...editedProductInfo, claimCompany: e.target.value })}
                        className="w-full px-3 py-2 rounded bg-slate-800 border border-slate-600 text-white text-sm focus:outline-none focus:border-blue-400"
                      >
                        <option value="">(claim company)</option>
                        {CLAIM_COMPANY_OPTIONS.map((c) => <option key={c} value={c}>{c}</option>)}
                      </select>
                    </div>
                  </div>
                )}
              </div>

              {/* Call Service Information */}
              <div className="space-y-4 mb-8 rounded-lg border border-blue-500/30 bg-blue-900/20 p-4">
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <h4 className="font-semibold text-slate-300">Call Service Information</h4>
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={handleSendSpStatus}
                      disabled={spStatusSending || !spStatus}
                      className="px-3 py-2 rounded-lg bg-blue-600/20 hover:bg-blue-600/30 disabled:opacity-50 disabled:cursor-not-allowed text-blue-300 text-xs font-semibold transition-colors border border-blue-500/30 whitespace-nowrap"
                    >
                      {spStatusSending ? "Sending…" : "Update Status"}
                    </button>
                    <select
                      value={spStatus}
                      onChange={(e) => setSpStatus(e.target.value)}
                      className="px-3 py-2 rounded-lg bg-slate-800 border border-slate-600 text-white text-xs focus:outline-none focus:border-blue-400"
                    >
                      <option value="">Send SP status…</option>
                      <option value="ACCEPTED">ACCEPTED</option>
                      <option value="APPOINTMENT SCHEDULED">APPOINTMENT SCHEDULED</option>
                      <option value="COMPLETED">COMPLETED</option>
                      <option value="CONTACTED">CONTACTED</option>
                      <option value="DIAGNOSED">DIAGNOSED</option>
                      <option value="JOB COMPLETED">JOB COMPLETED</option>
                      <option value="RECEIVED">RECEIVED</option>
                      <option value="REJECT">REJECT</option>
                      <option value="SECOND TRUCK ROLL">SECOND TRUCK ROLL</option>
                      <option value="SHIPPED">SHIPPED</option>
                      <option value="WAITING ON APPROVAL">WAITING ON APPROVAL</option>
                      <option value="WAITING ON CUSTOMER">WAITING ON CUSTOMER</option>
                      <option value="WAITING ON PARTS">WAITING ON PARTS</option>
                      <option value="WAITING ON TECH ASSISTANCE">WAITING ON TECH ASSISTANCE</option>
                      <option value="WORK IN PROCESS">WORK IN PROCESS</option>
                    </select>
                  </div>
                </div>
                {spCallSyncMsg && (
                  <div className="text-xs px-3 py-2 rounded-lg bg-slate-800/70 border border-slate-600 text-slate-300">
                    {spCallSyncMsg}
                  </div>
                )}
                <div className="grid grid-cols-2 gap-4 text-sm">
                  <div>
                    <label className="text-slate-500 font-semibold">Account No</label>
                    <div className="text-white mt-1">
                      {String(ticket.ticketSource || "").toUpperCase().includes("NSA") ? (
                        <a
                          href="https://nationalservicealliance.com/login.php"
                          target="_blank"
                          rel="noopener noreferrer"
                          className="inline-flex items-center gap-1 text-orange-300 hover:text-orange-200 hover:underline font-semibold"
                          title="Open NSA Portal"
                        >
                          {ticket.accountNo || "NSA"}
                          <svg xmlns="http://www.w3.org/2000/svg" className="h-3 w-3" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}><path strokeLinecap="round" strokeLinejoin="round" d="M10 6H6a2 2 0 00-2 2v10a2 2 0 002 2h10a2 2 0 002-2v-4M14 4h6m0 0v6m0-6L10 14" /></svg>
                        </a>
                      ) : (
                        ticket.accountNo || "—"
                      )}
                    </div>
                  </div>
                  <div>
                    <label className="text-slate-500 font-semibold">Manufacture ID</label>
                    <div className="text-white mt-1">{ticket.manufactureId || "—"}</div>
                  </div>
                  <div>
                    <label className="text-slate-500 font-semibold">Call No</label>
                    <div className="text-white mt-1">{ticket.callNo || "—"}</div>
                  </div>
                  <div>
                    <label className="text-slate-500 font-semibold">Ticket Source</label>
                    <div className="text-white mt-1">
                      {String(ticket.ticketSource || "").toUpperCase().includes("NSA") ? (
                        <a
                          href="https://nationalservicealliance.com/login.php"
                          target="_blank"
                          rel="noopener noreferrer"
                          className="inline-flex items-center gap-1 text-orange-300 hover:text-orange-200 hover:underline font-semibold"
                          title="Open NSA Portal"
                        >
                          {ticket.ticketSource}
                          <svg xmlns="http://www.w3.org/2000/svg" className="h-3 w-3" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}><path strokeLinecap="round" strokeLinejoin="round" d="M10 6H6a2 2 0 00-2 2v10a2 2 0 002 2h10a2 2 0 002-2v-4M14 4h6m0 0v6m0-6L10 14" /></svg>
                        </a>
                      ) : (
                        ticket.ticketSource || "—"
                      )}
                    </div>
                  </div>
                  <div>
                    <label className="text-slate-500 font-semibold">Call Type</label>
                    <div className="text-white mt-1">{ticket.callType || "—"}</div>
                  </div>
                  <div>
                    <label className="text-slate-500 font-semibold">Service Type</label>
                    <div className="text-white mt-1">{ticket.serviceType || "—"}</div>
                  </div>
                  <div>
                    <label className="text-slate-500 font-semibold">Call Status</label>
                    <div className="text-blue-300 mt-1 font-semibold">{ticket.callStatus || "—"}</div>
                  </div>
                  <div>
                    <label className="text-slate-500 font-semibold">Posting Date</label>
                    <div className="text-white mt-1">{ticket.postingDate || "—"}</div>
                  </div>
                  <div>
                    <label className="text-slate-500 font-semibold">Repeat Call</label>
                    <div className="text-white mt-1">{ticket.repeatCall || "—"}</div>
                  </div>
                  <div>
                    <label className="text-slate-500 font-semibold">Contract #</label>
                    <div className="text-white mt-1">{ticket.contractNo || "—"}</div>
                  </div>
                  <div>
                    <label className="text-slate-500 font-semibold">Co-Pay</label>
                    <div className="text-white mt-1">{ticket.copay || "—"}</div>
                  </div>
                  <div>
                    <label className="text-slate-500 font-semibold">PO #</label>
                    <div className="text-white mt-1">{ticket.poNumber || "—"}</div>
                  </div>
                  <div>
                    <label className="text-slate-500 font-semibold">PO Amount</label>
                    <div className="text-white mt-1">{ticket.poAmount || "—"}</div>
                  </div>
                  <div>
                    <label className="text-slate-500 font-semibold">Emergency</label>
                    <div className="text-white mt-1">{ticket.emergency || "—"}</div>
                  </div>
                  <div>
                    <label className="text-slate-500 font-semibold">Auth No</label>
                    <div className="text-white mt-1">{ticket.authNo || "—"}</div>
                  </div>
                </div>
              </div>

              {/* NSA Dispatch Information — only shown for NSA-sourced tickets */}
              {String(ticket.ticketSource || "").toUpperCase().includes("NSA") && (
                <div className="space-y-4 mb-8">
                  {/* Section header */}
                  <div className="flex items-center gap-2 border-b border-orange-500/20 pb-2">
                    <h4 className="font-semibold text-slate-300">Call (Service) Information</h4>
                    <span className="px-2 py-0.5 rounded-full text-[10px] font-bold bg-orange-500/20 text-orange-300 border border-orange-500/30 uppercase tracking-wider">NSA</span>
                    <a
                      href="https://nationalservicealliance.com/login.php"
                      target="_blank"
                      rel="noopener noreferrer"
                      className="ml-auto text-xs text-orange-300 hover:text-orange-200 hover:underline flex items-center gap-1"
                    >
                      Open NSA Portal
                      <svg xmlns="http://www.w3.org/2000/svg" className="h-3 w-3" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}><path strokeLinecap="round" strokeLinejoin="round" d="M10 6H6a2 2 0 00-2 2v10a2 2 0 002 2h10a2 2 0 002-2v-4M14 4h6m0 0v6m0-6L10 14" /></svg>
                    </a>
                  </div>

                  {/* Row 1 — identifiers */}
                  <div className="grid grid-cols-2 gap-4 text-sm">
                    <div>
                      <label className="text-slate-500 font-semibold">Ticket No</label>
                      <div className="text-white mt-1 font-mono">{ticket.ticketNo || "—"}</div>
                    </div>
                    <div>
                      <label className="text-slate-500 font-semibold">Posting Date</label>
                      <div className="text-white mt-1">{ticket.postingDate || "—"}</div>
                    </div>
                    <div>
                      <label className="text-slate-500 font-semibold">Account No</label>
                      <div className="text-white mt-1">
                        {ticket.accountNo || "MEMPHISUAI"}
                      </div>
                    </div>
                    <div>
                      <label className="text-slate-500 font-semibold">Case Number</label>
                      <div className="text-white mt-1">{ticket.caseNumber || ticket.nsaCaseNumber || "—"}</div>
                    </div>
                    <div>
                      <label className="text-slate-500 font-semibold">Master Code</label>
                      <div className="text-white mt-1">{ticket.nsaMasterCode || String(ticket.ticketNo || "").slice(0, 3) || "—"}</div>
                    </div>
                    <div>
                      <label className="text-slate-500 font-semibold">Cx Preferred Date</label>
                      <div className="text-white mt-1">{ticket.schedulePeriod || "—"}</div>
                    </div>
                  </div>

                  {/* Row 2 — NSA status + routing */}
                  <div className="grid grid-cols-2 gap-4 text-sm">
                    <div>
                      <label className="text-slate-500 font-semibold">NSA Status</label>
                      <div className="text-orange-300 mt-1 font-semibold capitalize">{ticket.nsaStatus || ticket.callStatus || "—"}</div>
                    </div>
                    <div>
                      <label className="text-slate-500 font-semibold">Route Name</label>
                      <div className="text-white mt-1">{ticket.nsaRouteName || "—"}</div>
                    </div>
                    <div>
                      <label className="text-slate-500 font-semibold">Group Name</label>
                      <div className="text-white mt-1">{ticket.nsaGroupName || "—"}</div>
                    </div>
                    <div>
                      <label className="text-slate-500 font-semibold">Deductible</label>
                      <div className="text-white mt-1">{ticket.nsaDeductible || "—"}</div>
                    </div>
                    <div>
                      <label className="text-slate-500 font-semibold">Schedule ACK</label>
                      <div className="text-white mt-1">
                        {ticket.nsaScheduleAck
                          ? (() => { try { return new Date(ticket.nsaScheduleAck).toLocaleString(); } catch { return ticket.nsaScheduleAck; } })()
                          : "—"}
                      </div>
                    </div>
                    <div>
                      <label className="text-slate-500 font-semibold">Required Part</label>
                      <div className="text-white mt-1">{ticket.nsaRequiredPart === "Y" ? "Yes ✓" : ticket.nsaRequiredPart === "N" ? "No" : ticket.nsaRequiredPart || "—"}</div>
                    </div>
                  </div>

                  {/* Special instructions — prominent amber box when present */}
                  {ticket.nsaSpecialInstructions && (
                    <div className="text-sm">
                      <label className="text-slate-500 font-semibold">Special Instructions</label>
                      <div className="text-amber-200 mt-1 text-xs bg-amber-950/30 rounded px-3 py-2 border border-amber-500/20 leading-relaxed">{ticket.nsaSpecialInstructions}</div>
                    </div>
                  )}

                  {/* Problem Description isn't repeated here — the
                      unconditional "Problem Description" section below
                      (synced from ServicePower) already shows it for every
                      ticket, NSA-sourced or not. */}

                  {/* Coverage + Pre-Auth */}
                  <div className="grid grid-cols-2 gap-4 text-sm">
                    <div>
                      <label className="text-slate-500 font-semibold">Valid Coverage</label>
                      <div className="text-white mt-1">{ticket.nsaValidCoverage || "—"}</div>
                    </div>
                    <div>
                      <label className="text-slate-500 font-semibold">Required Coverage</label>
                      <div className="text-white mt-1">{ticket.nsaRequiredCoverage || "—"}</div>
                    </div>
                  </div>

                  {ticket.nsaCoverageExclusions && (
                    <div className="text-sm">
                      <label className="text-slate-500 font-semibold">Coverage Exclusions</label>
                      <div className="text-slate-300 mt-1 text-xs bg-slate-800/40 rounded px-3 py-2 border border-slate-700">{ticket.nsaCoverageExclusions}</div>
                    </div>
                  )}

                  {ticket.nsaPreAuth && (
                    <div className="text-sm">
                      <label className="text-slate-500 font-semibold">Pre-Auth</label>
                      <div className="text-green-300 mt-1 font-mono text-xs bg-slate-800/60 rounded px-3 py-2 border border-slate-700">{ticket.nsaPreAuth}</div>
                    </div>
                  )}
                </div>
              )}

              {/* Schedule Information */}
              <div data-tour="ticket-schedule" className="space-y-4 mb-8 rounded-lg border border-blue-500/30 bg-blue-900/20 p-4">
                <div className="flex items-center justify-between">
                  <h4 className="font-semibold text-slate-300">Schedule Information</h4>
                  {!isEditingScheduleInfo ? (
                    <button
                      onClick={() => setIsEditingScheduleInfo(true)}
                      className="px-3 py-1 rounded-lg bg-blue-600/20 hover:bg-blue-600/30 text-blue-300 text-xs font-semibold transition-colors border border-blue-500/30"
                    >
                      Edit Schedule
                    </button>
                  ) : (
                    <div className="flex gap-2">
                      <button
                        onClick={saveScheduleInfo}
                        className="px-4 py-2 rounded-lg bg-green-600 hover:bg-green-700 text-white text-sm font-semibold transition-colors"
                      >
                        Save
                      </button>
                      <button
                        onClick={cancelEditingScheduleInfo}
                        className="px-4 py-2 rounded-lg bg-slate-700 hover:bg-slate-600 text-white text-sm font-semibold transition-colors"
                      >
                        Cancel
                      </button>
                    </div>
                  )}
                </div>
                <div className="grid grid-cols-2 gap-4 text-sm">
                  <div>
                    <label className="text-slate-500 font-semibold">Schedule Date (SP)</label>
                    {isEditingScheduleInfo ? (
                      <input
                        type="date"
                        value={editedScheduleInfo.scheduleDate || ticket.scheduleDate}
                        onChange={(e) => setEditedScheduleInfo({ ...editedScheduleInfo, scheduleDate: e.target.value })}
                        className="glass-input w-full mt-1"
                      />
                    ) : (
                      <div className="text-white mt-1">{ticket.scheduleDate || "—"}</div>
                    )}
                  </div>
                  <div>
                    <label className="text-slate-500 font-semibold">Schedule Period</label>
                    {isEditingScheduleInfo ? (
                      <input
                        type="text"
                        value={editedScheduleInfo.schedulePeriod || ticket.schedulePeriod}
                        onChange={(e) => setEditedScheduleInfo({ ...editedScheduleInfo, schedulePeriod: e.target.value })}
                        className="glass-input w-full mt-1"
                        placeholder="AM/PM/Eve"
                      />
                    ) : (
                      <div className="text-white mt-1">{ticket.schedulePeriod}</div>
                    )}
                  </div>
                  <div>
                    {/* The customer's own date (tickets.cx_preferred_date,
                        migration 0408) — it can differ from the schedule
                        date on reschedules. Tickets from before the field
                        existed have none, so they still show the schedule
                        date, marked as such. */}
                    <label className="text-slate-500 font-semibold">Cx Preferred Date</label>
                    {isEditingScheduleInfo ? (
                      <input
                        type="date"
                        value={editedScheduleInfo.cxPreferredDate ?? ""}
                        onChange={(e) => setEditedScheduleInfo({ ...editedScheduleInfo, cxPreferredDate: e.target.value })}
                        className="glass-input w-full mt-1"
                      />
                    ) : ticket.cxPreferredDate ? (
                      <div className="text-white mt-1">{ticket.cxPreferredDate}</div>
                    ) : (
                      <div className="text-white mt-1">
                        {ticket.scheduleDate || "—"}
                        {ticket.scheduleDate && <span className="ml-1 text-xs text-slate-500">(schedule date)</span>}
                      </div>
                    )}
                  </div>
                  <div>
                    <label className="text-slate-500 font-semibold">Technician</label>
                    {isEditingScheduleInfo ? (
                      <select
                        value={editedScheduleInfo.technician || ticket.technician}
                        onChange={(e) => setEditedScheduleInfo({ ...editedScheduleInfo, technician: e.target.value })}
                        className="glass-input w-full mt-1"
                      >
                        <option value="">Not assigned</option>
                        {technicianOptions.map((tech) => (
                          <option key={tech} value={tech}>
                            {tech}
                          </option>
                        ))}
                      </select>
                    ) : (
                      <div className="text-white mt-1">{ticket.technician || "Not assigned"}</div>
                    )}
                  </div>
                </div>
              </div>

              {/* Problem Description (read-only — synced from ServicePower) */}
              <div data-tour="ticket-problem" className="space-y-4 mb-8">
                <h4 className="font-semibold text-slate-300">Problem Description</h4>
                <div className="bg-slate-900/50 border border-white/10 rounded p-4 text-sm text-slate-300">
                  {ticket.problemDescription || "—"}
                </div>
              </div>

              {/* Customer Notes — mirrors ServicePower Running Notes so
                  whatever the warranty company (Allstate / Squaretrade /
                  etc.) types on the SP work order shows up here for the
                  technician. Notes auto-load when the ticket opens; the
                  refresh button forces a fresh pull from SP. */}
              <div data-tour="ticket-notes" className="space-y-4 mb-8">
                <div className="flex items-center justify-between gap-2">
                  <h4 className="font-semibold text-slate-300">Customer Notes</h4>
                  <div className="flex items-center gap-2">
                    {runningNotesLoading && (
                      <span className="text-xs text-slate-400">Syncing from {isNsaTicket ? "NSA" : "ServicePower"}…</span>
                    )}
                    <button
                      type="button"
                      onClick={() => void loadRunningNotes()}
                      disabled={runningNotesLoading}
                      className="rounded border border-white/15 px-2 py-1 text-[11px] font-semibold text-slate-200 transition hover:border-white/30 hover:bg-white/5 disabled:opacity-60"
                      title={isNsaTicket ? "Re-fetch the Communications log from NSA" : "Re-fetch the Running Notes thread from ServicePower"}
                    >
                      Refresh
                    </button>
                  </div>
                </div>
                {runningNotesError && (
                  <div className="rounded border border-amber-400/30 bg-amber-500/10 px-3 py-2 text-xs text-amber-200">
                    Couldn't sync from {isNsaTicket ? "NSA" : "ServicePower"}: {runningNotesError}
                  </div>
                )}
                <div className="space-y-3 max-h-[60vh] overflow-y-auto pr-1">
                  {displayedCustomerNotes.length === 0 && !runningNotesLoading && (
                    <p className="text-slate-500 text-sm">No customer notes yet for this work order.</p>
                  )}
                  {displayedCustomerNotes.map((note, idx) => (
                    <div
                      key={idx}
                      className={`rounded-md border p-3 text-sm ${
                        note.isInternal
                          ? "border-amber-400/30 bg-amber-900/10"
                          : "border-emerald-400/30 bg-emerald-900/10"
                      }`}
                    >
                      <div className="flex items-center justify-between gap-2 text-xs text-slate-400 mb-2">
                        <div className="font-semibold text-slate-300">
                          {note.by}
                          <span className="ml-2 text-slate-500">{note.date}</span>
                        </div>
                        <span
                          className={`rounded-full px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wide ${
                            note.isInternal
                              ? "bg-amber-400/20 text-amber-200"
                              : "bg-emerald-400/20 text-emerald-200"
                          }`}
                        >
                          {note.isInternal ? "Internal" : "External"}
                        </span>
                      </div>
                      <p className="text-slate-300 whitespace-pre-wrap">{note.notes}</p>
                    </div>
                  ))}
                </div>
              </div>

              {/* NSA Estimates — no existing AHS UI to extend (unlike Customer
                  Notes/SP Running Notes above), so this is a standalone panel
                  for NSA tickets only. */}
              {isNsaTicket && (
                <div className="space-y-4 mb-8">
                  <div className="flex items-center justify-between gap-2">
                    <h4 className="font-semibold text-slate-300">Estimates</h4>
                    <div className="flex items-center gap-2">
                      {nsaEstimatesLoading && (
                        <span className="text-xs text-slate-400">Syncing from NSA…</span>
                      )}
                      <button
                        type="button"
                        onClick={() => void loadNsaEstimates()}
                        disabled={nsaEstimatesLoading}
                        className="rounded border border-white/15 px-2 py-1 text-[11px] font-semibold text-slate-200 transition hover:border-white/30 hover:bg-white/5 disabled:opacity-60"
                        title="Re-fetch estimates from NSA"
                      >
                        Refresh
                      </button>
                    </div>
                  </div>
                  {nsaEstimatesError && (
                    <div className="rounded border border-amber-400/30 bg-amber-500/10 px-3 py-2 text-xs text-amber-200">
                      Couldn't sync from NSA: {nsaEstimatesError}
                    </div>
                  )}
                  <div className="space-y-3">
                    {nsaEstimates.length === 0 && !nsaEstimatesLoading && (
                      <p className="text-slate-500 text-sm">No estimates on file for this dispatch.</p>
                    )}
                    {nsaEstimates.map((est) => {
                      const status = est.processedStatusCode || est.submissionStatusCode || "Unknown";
                      const statusLine =
                        status.toLowerCase() === "approved"
                          ? "Current Estimate Approved: See Approval Email for Details."
                          : status.toLowerCase() === "rejected" || status.toLowerCase() === "denied"
                          ? "Current Estimate Rejected: See Rejection Email for Details."
                          : `Current Estimate ${status}.`;
                      return (
                        <div key={est.estimateID} className="bg-slate-900/50 border border-white/10 rounded p-4 text-sm">
                          <div className="flex justify-between items-start mb-2">
                            <div
                              className={
                                status.toLowerCase() === "approved"
                                  ? "text-emerald-400 font-semibold"
                                  : status.toLowerCase() === "rejected" || status.toLowerCase() === "denied"
                                  ? "text-red-400 font-semibold"
                                  : "text-slate-300 font-semibold"
                              }
                            >
                              {statusLine}
                            </div>
                            <div className="text-blue-400 font-semibold">
                              Total: ${est.totalAmount.toFixed(2)}
                            </div>
                          </div>
                          {est.lines.length > 0 && (
                            <table className="w-full mt-2 text-xs">
                              <tbody>
                                {est.lines.map((line, idx) => (
                                  <tr key={idx} className="border-t border-white/5">
                                    <td className="py-1 text-slate-400">{line.coverageTypeCode}</td>
                                    <td className="py-1 text-right text-slate-300">${line.amount.toFixed(2)}</td>
                                  </tr>
                                ))}
                              </tbody>
                            </table>
                          )}
                        </div>
                      );
                    })}
                  </div>
                </div>
              )}

              {/* Claims Readiness Checklist — visible to every role, see claimsReadiness above */}
              {claimsReadiness && (
                <div data-tour="ticket-claims-readiness" className="mb-8 rounded-xl border border-slate-700 overflow-hidden">
                  <div className={`flex items-center justify-between px-4 py-3 ${claimsReadiness.allDone ? "bg-emerald-900/30 border-b border-emerald-700/30" : "bg-slate-900/60 border-b border-slate-700"}`}>
                    <div className="flex items-center gap-2">
                      <span className="text-sm font-semibold text-slate-200">Claims Readiness</span>
                      <span className={`text-xs font-bold px-2 py-0.5 rounded-full ${claimsReadiness.allDone ? "bg-emerald-500/20 text-emerald-300 border border-emerald-500/30" : "bg-amber-500/20 text-amber-300 border border-amber-500/30"}`}>
                        {claimsReadiness.doneCount}/{claimsReadiness.items.length}
                      </span>
                    </div>
                    {claimsReadiness.allDone ? (
                      <span className="text-xs text-emerald-400 font-semibold">✓ Ready for Claims</span>
                    ) : (
                      <span className="text-xs text-amber-400">{claimsReadiness.items.length - claimsReadiness.doneCount} item{claimsReadiness.items.length - claimsReadiness.doneCount !== 1 ? "s" : ""} pending</span>
                    )}
                  </div>
                  <div className="divide-y divide-slate-800">
                    {claimsReadiness.items.map((item, i) => (
                      <div key={i} className={`flex items-start gap-3 px-4 py-3 text-sm ${item.skip ? "opacity-50" : ""}`}>
                        <div className={`mt-0.5 flex-shrink-0 w-5 h-5 rounded-full flex items-center justify-center text-[10px] font-bold ${item.skip ? "bg-slate-700 text-slate-400" : item.done ? "bg-emerald-500/20 text-emerald-400 border border-emerald-500/40" : "bg-rose-500/20 text-rose-400 border border-rose-500/40"}`}>
                          {item.skip ? "—" : item.done ? "✓" : "✗"}
                        </div>
                        <div className="flex-1 min-w-0">
                          <div className={`font-semibold ${item.skip ? "text-slate-500" : item.done ? "text-slate-300" : "text-rose-300"}`}>
                            {item.label}
                          </div>
                          <div className="text-slate-500 text-xs mt-0.5">{item.detail}</div>
                        </div>
                      </div>
                    ))}
                  </div>
                </div>
              )}

              {/* Servicer Notes */}
              <div className="space-y-4 pb-12">
                <h4 className="font-semibold text-slate-300">Servicer Notes</h4>
                <div className="space-y-3 mb-4">
                  {servicerComments.length === 0 && (
                    <p className="text-slate-500 text-sm">No servicer notes yet.</p>
                  )}
                  {servicerComments.map((note) => (
                    <div key={note.id} className="bg-slate-900/50 border border-blue-500/30 rounded p-4 text-sm">
                      <div className="text-blue-400 text-xs mb-1">
                        By: {note.authorName || "User"}
                        {note.authorRole ? ` · ${note.authorRole}` : ""}
                        {note.createdAt ? ` · ${new Date(note.createdAt).toLocaleString("en-US", { month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit" })}` : ""}
                      </div>
                      <p className="text-slate-300">{note.body}</p>
                    </div>
                  ))}
                </div>
                <div className="flex gap-2">
                  <textarea
                    value={newServicerNote}
                    onChange={(e) => setNewServicerNote(e.target.value)}
                    placeholder="Add a new comment..."
                    className="flex-1 bg-slate-900 border border-white/10 rounded px-3 py-2 text-sm text-white placeholder-slate-500 focus:outline-none focus:border-blue-500"
                    rows={3}
                  />
                  <button
                    onClick={addServicerNote}
                    className="bg-blue-600 hover:bg-blue-700 text-white font-semibold py-2 px-4 rounded text-sm transition"
                  >
                    Add
                  </button>
                </div>
              </div>
            </div>
          </div>
        )}

        {activeTab === "tracking" && (
          <div className="space-y-8">
            {/* Tech Tips — the product's repair guide and what the tech
                recorded against it per visit (filled in from the mobile
                app's Tips tab; read-only here). */}
            <div id="section-tech-tips" className="scroll-mt-28">
              <button
                type="button"
                onClick={() => setTechTipsOpen((o) => !o)}
                aria-expanded={techTipsOpen}
                className="flex items-center gap-2 font-semibold text-slate-300 hover:text-white mb-4"
              >
                Tech Tips
                <ChevronDown className={`h-4 w-4 transition-transform ${techTipsOpen ? "rotate-180" : ""}`} />
                {!techTipsOpen && <span className="text-xs font-normal text-slate-500">Repair guide &amp; recorded test readings — click to show</span>}
              </button>
              {techTipsOpen && (
              <div className="rounded-lg border border-white/10 bg-slate-900/40 p-4">
                <TechTipsPanel
                  ticketId={ticketDbId}
                  productType={ticket?.productCategory || ""}
                  model={ticket?.model}
                  symptom={visitLogEntries[0]?.symptomCx || ""}
                  visits={visitLogEntries.map((v, idx) => ({
                    id: v.id,
                    label: `V${visitLogEntries.length - idx}${v.scheduleDate ? ` · ${v.scheduleDate}` : ""}`,
                  }))}
                  editable={false}
                  authorName=""
                />
              </div>
              )}
            </div>

            {/* Related Tickets */}
            <div id="section-related-tickets" className="scroll-mt-28">
              <h4 className="font-semibold text-slate-300 mb-4">Related Tickets</h4>
              <div className="bg-blue-900/20 border border-blue-500/30 rounded p-3 mb-3 text-sm text-slate-400">
                {relatedTickets.length} distinct record{relatedTickets.length === 1 ? "" : "s"} found
              </div>
              <div className="overflow-x-auto border border-white/10 rounded-lg">
                <table className="w-full text-sm">
                  <thead>
                    <tr className="bg-blue-900/50 border-b border-blue-500/30">
                      <th className="px-4 py-3 text-left font-semibold text-blue-300">Ticket No</th>
                      <th className="px-4 py-3 text-left font-semibold text-blue-300">Matched</th>
                      <th className="px-4 py-3 text-left font-semibold text-blue-300">Src/Acct</th>
                      <th className="px-4 py-3 text-left font-semibold text-blue-300">Cx Name</th>
                      <th className="px-4 py-3 text-left font-semibold text-blue-300">Zip</th>
                      <th className="px-4 py-3 text-left font-semibold text-blue-300">Phone</th>
                      <th className="px-4 py-3 text-left font-semibold text-blue-300">Type</th>
                      <th className="px-4 py-3 text-left font-semibold text-blue-300">Schedule</th>
                      <th className="px-4 py-3 text-left font-semibold text-blue-300">Status</th>
                      <th className="px-4 py-3 text-left font-semibold text-blue-300">Brands</th>
                      <th className="px-4 py-3 text-left font-semibold text-blue-300">Model</th>
                      <th className="px-4 py-3 text-left font-semibold text-blue-300">Tech Name</th>
                      <th className="px-4 py-3 text-left font-semibold text-blue-300">Created</th>
                    </tr>
                  </thead>
                  <tbody>
                    {relatedTickets.length === 0 ? (
                      <tr>
                        <td colSpan={13} className="px-4 py-6 text-center text-slate-500">
                          No related tickets found.
                        </td>
                      </tr>
                    ) : (
                      relatedTickets.map((t) => (
                        <tr key={t.ticketNo} className="border-b border-white/5 hover:bg-white/5">
                          <td className="px-4 py-3 font-mono text-blue-400">
                            <a href={`/ticket/${t.ticketNo}`} target="_blank" rel="noopener noreferrer" className="hover:underline">
                              {t.ticketNo}
                            </a>
                          </td>
                          <td className="px-4 py-3">
                            <div className="flex flex-wrap gap-1">
                              {(t._matched as string[]).map((m) => (
                                <span key={m} className="rounded-full bg-green-500/15 text-green-300 text-xs px-2 py-0.5 whitespace-nowrap">{m}</span>
                              ))}
                            </div>
                          </td>
                          <td className="px-4 py-3 text-slate-300">{t.ticketSource || t.manufacturer || "—"}</td>
                          <td className="px-4 py-3 text-slate-300">{t.customer || [t.firstName, t.lastName].filter(Boolean).join(" ") || "—"}</td>
                          <td className="px-4 py-3 text-slate-300">{t.zip || "—"}</td>
                          <td className="px-4 py-3 text-slate-300">{t.phone || t.homePhone || "—"}</td>
                          <td className="px-4 py-3 text-slate-300">{t.warranty || t.type || "—"}</td>
                          <td className="px-4 py-3 text-slate-300">{t.schedule || "—"}</td>
                          <td className="px-4 py-3 text-slate-300">{t.status || "—"}</td>
                          <td className="px-4 py-3 text-slate-300">{t.manufacturer || "—"}</td>
                          <td className="px-4 py-3 font-mono text-xs text-slate-300">{t.model || "—"}</td>
                          <td className="px-4 py-3 text-slate-300">{t.technician || "—"}</td>
                          <td className="px-4 py-3 text-slate-300">{t.created || "—"}</td>
                        </tr>
                      ))
                    )}
                  </tbody>
                </table>
              </div>
            </div>

            {/* Attachments / Photos */}
            <div id="section-attachments" className="scroll-mt-28">
              <div className="bg-slate-900/50 border border-white/10 rounded p-4">
                <TicketPhotos
                  ticketNo={ticketNo}
                  category="service"
                  title="Attachments"
                  uploadedBy={currentEditor}
                  visitOptions={Array.from(new Set(visitLogEntries.map((v: any) => String(v.visitNo || "")).filter(Boolean)))}
                />
              </div>
            </div>

            {/* Part Transaction */}
            <div id="section-part-transaction" className="scroll-mt-28">
              <div className="flex flex-wrap items-center justify-between gap-3 mb-3">
                <div className="flex items-center gap-2">
                  <h4 className="font-semibold text-slate-300">Part Transaction</h4>
                  <div className="text-xs font-semibold text-blue-300">{partCountLabel}</div>
                  {isTicketPartLocked ? (
                    <span
                      className={`ml-2 inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wider ${
                        partsEditDisabled
                          ? "border-amber-400/40 bg-amber-500/15 text-amber-200"
                          : "border-emerald-400/40 bg-emerald-500/15 text-emerald-200"
                      }`}
                      title={
                        partsEditDisabled
                          ? `Ticket is "${ticket?.status}". Only Claims can change parts.`
                          : `Ticket is "${ticket?.status}". Claims-only edit window.`
                      }
                    >
                      🔒 Locked — Claims only
                    </span>
                  ) : null}
                </div>
                {canUsePartToolbar && (
                <div className="flex items-center gap-2">
                  <button 
                    type="button"
                    onClick={() => {
                      if (partRows.length === 0 && deletedPartAuditEntries.length === 0) {
                        alert('No parts to view');
                        return;
                      }
                      setIsPartListModalOpen(true);
                    }}
                    className="rounded border border-blue-400/40 bg-blue-600/20 px-3 py-1.5 text-xs font-semibold text-blue-200 transition hover:bg-blue-600/30"
                    title="View all parts"
                    data-tour="part-view-log"
                  >
                    View Log
                  </button>
                  <button 
                    type="button"
                    data-tour="part-sync-notes"
                    onClick={() => void syncPartsFromNotes()}
                    disabled={partsEditDisabled || syncingNotesParts}
                    className={`rounded border px-3 py-1.5 text-xs font-semibold transition ${
                      partsEditDisabled || syncingNotesParts
                        ? "border-white/10 bg-slate-800 text-slate-500 cursor-not-allowed"
                        : "border-purple-400/40 bg-purple-600/20 text-purple-200 hover:bg-purple-600/30"
                    }`}
                    title={
                      partsEditDisabled
                        ? "Locked: Parts / Claims / Manager roles only"
                        : "Import parts the warranty company announced in SP customer notes (Squaretrade / Allstate). Adds Need-PO rows for new parts and overlays tracking numbers onto existing ones."
                    }
                  >
                    {syncingNotesParts ? "Syncing…" : "Sync Parts from Notes"}
                  </button>
                  <button 
                    type="button"
                    data-tour="part-truck-stock"
                    onClick={openTruckStockBatch}
                    disabled={partsEditDisabled}
                    className={`rounded border px-3 py-1.5 text-xs font-semibold transition ${
                      partsEditDisabled
                        ? "border-white/10 bg-slate-800 text-slate-500 cursor-not-allowed"
                        : "border-emerald-400/40 bg-emerald-600/20 text-emerald-200 hover:bg-emerald-600/30"
                    }`}
                    title={partsEditDisabled ? "Locked: Parts / Claims / Manager roles only" : "Fulfill Need PO parts from in-house Truck Stock"}
                  >
                    Truck Stock
                  </button>
                  <button
                    type="button"
                    data-tour="part-submit-pos"
                    onClick={submitAllPOs}
                    disabled={partsEditDisabled || !canOrderParts}
                    className={`rounded border px-3 py-1.5 text-xs font-semibold transition ${
                      partsEditDisabled || !canOrderParts
                        ? "border-white/10 bg-slate-800 text-slate-500 cursor-not-allowed"
                        : "border-green-400/40 bg-green-600/20 text-green-200 hover:bg-green-600/30"
                    }`}
                    title={
                      partsEditDisabled
                        ? "Locked: Parts / Claims / Manager roles only"
                        : !canOrderParts
                          ? "Only Parts Team Leader, Parts Manager, Admin, or Super Admin can submit part orders."
                          : "Submit POs for parts that need ordering"
                    }
                  >
                    Submit POs
                  </button>
                  <button
                    type="button"
                    data-tour="part-update"
                    onClick={saveAllRowEdits}
                    disabled={partsEditDisabled || !canEditParts || rowEditsSaving || dirtyRowCount === 0}
                    className={`rounded border px-3 py-1.5 text-xs font-semibold transition ${
                      partsEditDisabled || !canEditParts || dirtyRowCount === 0
                        ? "border-white/10 bg-slate-800 text-slate-500 cursor-not-allowed"
                        : "border-blue-400/40 bg-blue-600/30 text-blue-200 hover:bg-blue-600/50"
                    }`}
                    title={
                      partsEditDisabled
                        ? "Locked: Parts / Claims / Manager roles only"
                        : !canEditParts
                        ? "Your role can only order parts, not add or edit them."
                        : dirtyRowCount === 0
                        ? "Edit any cell in a part row, then click Update to save"
                        : `Save changes to ${dirtyRowCount} part row${dirtyRowCount === 1 ? "" : "s"}`
                    }
                  >
                    {rowEditsSaving
                      ? "Saving…"
                      : dirtyRowCount > 0
                      ? `Update (${dirtyRowCount})`
                      : "Update"}
                  </button>
                  {dropshipSelectedIds.size > 0 && (
                    <button
                      type="button"
                      onClick={openBulkDropshipModal}
                      disabled={partsEditDisabled || !canEditParts}
                      className={`rounded border px-3 py-1.5 text-xs font-semibold transition ${
                        partsEditDisabled || !canEditParts
                          ? "border-white/10 bg-slate-800 text-slate-500 cursor-not-allowed"
                          : "border-blue-400/40 bg-blue-600/30 text-blue-200 hover:bg-blue-600/50"
                      }`}
                      title="Email one drop-ship request listing all selected parts (must be the same PO)"
                    >
                      Send Selected ({dropshipSelectedIds.size})
                    </button>
                  )}
                  {/* Auto-sync indicator removed — Marcone order status
                      is now manual-refresh only via the per-row Refresh
                      button. */}
                  {/* Which Gmail account the per-row "Send" (drop-ship
                      request) button will actually send from — previously
                      only visible/manageable from the Accounting Dashboard. */}
                  {gmailStatusLoading ? (
                    <span className="text-[10px] text-slate-500">Gmail…</span>
                  ) : gmailStatus?.connected ? (
                    <span
                      className="flex items-center gap-1 rounded border border-emerald-400/30 bg-emerald-500/10 px-2 py-1 text-[10px] font-semibold text-emerald-300"
                      title={`Send emails from: ${gmailStatus.connectedEmail}`}
                    >
                      ✓ Gmail: {gmailStatus.connectedEmail}
                      {canConnectGmail && (
                        <button
                          type="button"
                          onClick={handleDisconnectGmailHere}
                          disabled={gmailDisconnecting}
                          className="ml-1 text-emerald-400/70 hover:text-emerald-200 disabled:opacity-50"
                          title="Disconnect the Parts/Drop-Ship Gmail account"
                        >
                          ×
                        </button>
                      )}
                    </span>
                  ) : canConnectGmail ? (
                    <button
                      type="button"
                      onClick={handleConnectGmailHere}
                      disabled={gmailConnecting}
                      className="rounded border border-white/15 bg-slate-800 px-3 py-1.5 text-xs font-semibold text-slate-300 transition hover:bg-slate-700 disabled:opacity-50"
                      title={'Connect the Parts/Drop-Ship Gmail account "Send" will email from'}
                    >
                      {gmailConnecting ? "Connecting…" : "Connect Gmail"}
                    </button>
                  ) : (
                    <span className="text-[10px] text-slate-500" title="An Admin needs to connect Gmail before Send will work">
                      Gmail not connected — ask an Admin
                    </span>
                  )}
                  {isGmailAdmin && (
                    <button
                      type="button"
                      onClick={() => setGmailRolesOpen(true)}
                      className="rounded border border-white/15 bg-slate-800 p-1.5 text-slate-300 transition hover:bg-slate-700"
                      title="Choose which roles can connect the Parts/Drop-Ship Gmail"
                      aria-label="Gmail connect permissions"
                    >
                      <Settings className="h-3.5 w-3.5" />
                    </button>
                  )}
                  {rowPartInfo && (
                    <PartInfoModal partNumber={rowPartInfo.partNumber} initialVendor={rowPartInfo.vendor} onClose={() => setRowPartInfo(null)} />
                  )}
                  {gmailRolesOpen && (
                    <GmailConnectRolesModal
                      region={gmailRegion}
                      title="Parts / Drop-Ship Gmail — Connect permission"
                      onClose={() => setGmailRolesOpen(false)}
                      onSaved={setGmailConnectRolesState}
                    />
                  )}
                </div>
                )}
              </div>
              {partsEditDisabled ? (
                <div className="mb-3 rounded-md border border-amber-400/30 bg-amber-500/10 px-3 py-2 text-xs text-amber-200">
                  This ticket is <span className="font-semibold">{ticket?.status}</span>. Part Transactions are locked.
                  Only Parts / Claims / Admin / Manager / Branch Manager roles can edit them. Any attempt will alert Naveen, Ian, and Tina.
                </div>
              ) : null}
              {cancelReviewCount > 0 ? (
                <div className="mb-3 flex flex-wrap items-center justify-between gap-2 rounded-md border border-amber-400/30 bg-amber-500/10 px-3 py-2 text-xs text-amber-200">
                  <span>
                    This ticket is <span className="font-semibold">cancelled</span>, but {cancelReviewCount} part
                    {cancelReviewCount === 1 ? " still needs" : "s still need"} a decision. Until then, parts not ordered stay on the Part
                    Order queue and parts in hand never reach Part Return.
                  </span>
                  {canEditParts ? (
                    <button
                      type="button"
                      onClick={() => void openCancelledPartsReview(false)}
                      className="rounded border border-amber-400/40 bg-amber-600/30 px-3 py-1 font-semibold text-amber-100 hover:bg-amber-600/50"
                    >
                      Review parts
                    </button>
                  ) : (
                    <span className="text-amber-300/80">Parts, BizOps and Manager roles can sort these out.</span>
                  )}
                </div>
              ) : null}

              <div className="overflow-x-auto border border-white/10 rounded-lg">
                <table className="w-full text-xs pt-compact" style={{ minWidth: "1180px" }}>
                  {/* Two-row header */}
                  <thead>
                    <tr className="bg-slate-800 border-b border-white/10 text-slate-300">
                      <th className="px-2 py-2 text-left font-semibold w-10" rowSpan={2}>ID</th>
                      <th className="px-2 py-2 text-left font-semibold">Part No*</th>
                      <th className="px-2 py-2 text-left font-semibold">Part Dist.*</th>
                      <th className="px-2 py-2 text-left font-semibold">Part Description</th>
                      <th className="px-2 py-2 text-left font-semibold">PO No</th>
                      <th className="px-2 py-2 text-left font-semibold">P/O Date</th>
                      <th className="px-2 py-2 text-left font-semibold">Invoice No</th>
                      <th className="px-2 py-2 text-left font-semibold">Invoice Date</th>
                      <th className="px-2 py-2 text-left font-semibold">Qty*</th>
                      <th className="px-2 py-2 text-left font-semibold">Part Price</th>
                      <th className="px-2 py-2 text-left font-semibold">Core Value</th>
                      <th className="px-2 py-2 text-left font-semibold">Ship Cost</th>
                      <th className="px-2 py-2 text-left font-semibold">Markup</th>
                      <th className="px-2 py-2 text-left font-semibold">Claim To</th>
                    </tr>
                    <tr className="bg-slate-800/70 border-b border-white/10 text-slate-400">
                      <th className="px-2 py-2 text-left font-semibold">Part Status*</th>
                      <th className="px-2 py-2 text-left font-semibold">Note</th>
                      <th className="px-2 py-2 text-left font-semibold">Visit ID*</th>
                      <th className="px-2 py-2 text-left font-semibold">Order #</th>
                      <th className="px-2 py-2 text-left font-semibold">ETA</th>
                      <th className="px-2 py-2 text-left font-semibold">In Tracking #</th>
                      <th className="px-2 py-2 text-left font-semibold">RA Date</th>
                      <th className="px-2 py-2 text-left font-semibold">RA #</th>
                      <th className="px-2 py-2 text-left font-semibold">Out Tracking #</th>
                      <th className="px-2 py-2 text-left font-semibold">Credit #</th>
                      <th className="px-2 py-2 text-left font-semibold">Total (Markup)</th>
                      <th className="px-2 py-2 text-left font-semibold">Hold</th>
                      <th className="px-2 py-2 text-left font-semibold">Cx Paid</th>
                      <th className="px-2 py-2 text-left font-semibold">Actions</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-white/5">
                    {/* ── Add inline row (hidden while editing — the editor
                          appears in-place at the row being edited so the
                          page does not jump to the top) ── */}
                    {editingPartId ? null : renderPartDraftRows()}

                    {/* ── Saved rows — every cell is an editable input. The
                          user types changes that buffer into rowEdits; the
                          global Update button (next to Submit POs) flushes
                          them to Supabase. There is no separate "edit
                          mode" or Edit button anymore. ── */}
                    {partRows.length === 0 ? (
                      <tr>
                        <td colSpan={15} className="px-4 py-6 text-center text-slate-500">No parts recorded yet</td>
                      </tr>
                    ) : (
                      partRows.map((row, index) => {
                        const isDirty = !!rowEdits[row.id];
                        const cellWrap = "px-1 py-1";
                        const inputCls = "w-full rounded border border-white/10 bg-slate-950/80 px-2 py-1 text-white focus:outline-none focus:border-blue-500 disabled:opacity-50";
                        const selectCls = inputCls;
                        const val = <K extends keyof PartTransactionRow>(field: K) => getRowValue(row, field);
                        const set = <K extends keyof PartTransactionRow>(field: K, v: PartTransactionRow[K]) =>
                            updateRowField(row.id, field, v);
                        return (
                        <React.Fragment key={row.id}>
                          <tr data-tour="part-row" className={`align-top transition-colors ${isDirty ? "bg-blue-500/10" : "bg-slate-900/30"}`}>
                            <td className="px-2 py-1.5 text-slate-400 font-semibold w-10" rowSpan={2}>
                              P{index + 1}
                              {isDirty ? (
                                <span className="ml-1 inline-block h-1.5 w-1.5 rounded-full bg-blue-400" title="Unsaved changes — click Update to save" />
                              ) : null}
                            </td>
                            <td className={cellWrap}>
                              <div className="flex gap-1">
                                <input value={String(val("partNo") ?? "")} onChange={(e) => set("partNo", e.target.value)} disabled={partsEditDisabled || !canEditParts} className={`w-full min-w-0 rounded border border-white/10 bg-slate-950/80 px-2 py-1 font-semibold focus:outline-none focus:border-blue-500 disabled:opacity-50 ${val("status") ? partStatusTextClass(String(val("status"))) : "text-blue-300"}`} placeholder="Part No*" />
                                <button
                                  type="button"
                                  onClick={() => {
                                    const partNumber = String(val("partNo") ?? "").trim();
                                    if (partNumber) setRowPartInfo({ partNumber, vendor: isEncompassDist(String(val("partDist") ?? "")) ? "encompass" : "marcone" });
                                  }}
                                  disabled={!String(val("partNo") ?? "").trim()}
                                  title="Part info & stock at each warehouse (Marcone / Encompass)"
                                  aria-label="Part info"
                                  className="shrink-0 rounded border border-sky-400/40 bg-sky-500/15 px-1.5 py-1 text-sky-200 hover:bg-sky-500/25 disabled:opacity-30 disabled:cursor-not-allowed transition"
                                >
                                  <Search className="h-3.5 w-3.5" />
                                </button>
                              </div>
                            </td>
                            <td className={cellWrap}>
                              <select value={String(val("partDist") ?? "")} onChange={(e) => set("partDist", e.target.value)} disabled={partsEditDisabled || !canEditParts} className={selectCls}>
                                <option value="">Dist.*</option>
                                {String(val("partDist") ?? "").startsWith("In-House (") ? <option value={String(val("partDist"))}>{String(val("partDist"))}</option> : null}
                                {partDistOptionsForLocation(ticket?.location).map((d) => (
                                  <option key={d}>{d}</option>
                                ))}
                              </select>
                              <DistBrandSelect
                                partNumber={String(val("partNo") ?? "")}
                                partDist={String(val("partDist") ?? "")}
                                value={String(val("distBrand") ?? "")}
                                onChange={(v) => set("distBrand", v)}
                                disabled={partsEditDisabled || !canEditParts}
                                className={`${selectCls} mt-1 text-[11px]`}
                              />
                            </td>
                            <td className={cellWrap}><input value={String(val("partDesc") ?? "")} onChange={(e) => set("partDesc", e.target.value)} disabled={partsEditDisabled || !canEditParts} className={inputCls} placeholder="Description" /></td>
                            <td data-tour="part-po" className={cellWrap}><input value={String(val("poNo") ?? "")} onChange={(e) => set("poNo", e.target.value)} disabled={partsEditDisabled || !canEditParts} className={inputCls} placeholder="PO No" /></td>
                            <td className={cellWrap}><input type="date" value={String(val("poDate") ?? "")} onChange={(e) => set("poDate", e.target.value)} disabled={partsEditDisabled || !canEditParts} className={inputCls} /></td>
                            <td className={cellWrap}><input value={String(val("invoiceNo") ?? "")} onChange={(e) => set("invoiceNo", e.target.value)} disabled={partsEditDisabled || !canEditParts} className={inputCls} placeholder="Invoice No" /></td>
                            <td className={cellWrap}><input type="date" value={String(val("invoiceDate") ?? "")} onChange={(e) => set("invoiceDate", e.target.value)} disabled={partsEditDisabled || !canEditParts} className={inputCls} /></td>
                            <td className={cellWrap}><input value={String(val("quantity") ?? "")} onChange={(e) => set("quantity", e.target.value)} disabled={partsEditDisabled || !canEditParts} className={`${inputCls} w-16`} placeholder="Qty*" /></td>
                            <td className={cellWrap}><input value={String(val("partPrice") ?? "")} onChange={(e) => set("partPrice", e.target.value)} disabled={partsEditDisabled || !canEditParts} className={inputCls} placeholder="$0.00" /></td>
                            <td className={cellWrap}><input value={String(val("coreValue") ?? "")} onChange={(e) => set("coreValue", e.target.value)} disabled={partsEditDisabled || !canEditParts} className={inputCls} placeholder="$0.00" /></td>
                            <td className={cellWrap}><input value={String(val("shipCost") ?? "")} onChange={(e) => set("shipCost", e.target.value)} disabled={partsEditDisabled || !canEditParts} className={inputCls} placeholder="$0.00" /></td>
                            <td className={cellWrap}>
                              <select value={String(val("markup") ?? "0")} onChange={(e) => set("markup", e.target.value)} disabled={partsEditDisabled || !canEditParts} className={selectCls}>
                                {Array.from({ length: 21 }, (_, i) => i * 5).map((v) => (
                                  <option key={v} value={String(v)}>{v}%</option>
                                ))}
                              </select>
                            </td>
                            <td className={cellWrap}><input value={String(val("claimTo") ?? "")} onChange={(e) => set("claimTo", e.target.value)} disabled={partsEditDisabled || !canEditParts} className={inputCls} placeholder="Claim To" /></td>
                          </tr>
                          <tr className={`align-top border-b border-white/5 ${isDirty ? "bg-blue-500/5" : "bg-slate-900/20"}`}>
                            <td className={cellWrap}>
                              <select data-tour="part-row-status" value={String(val("status") ?? "")} onChange={(e) => set("status", e.target.value)} disabled={partsEditDisabled || !canEditParts} className={`${selectCls} text-blue-300 font-semibold`}>
                                <option value="">Status*</option>
                                {PART_STATUS_OPTIONS.map((s) => <option key={s}>{s}</option>)}
                              </select>
                            </td>
                            <td className={cellWrap}><input value={String(val("note") ?? "")} onChange={(e) => set("note", e.target.value)} disabled={partsEditDisabled || !canEditParts} className={inputCls} placeholder="Note" /></td>
                            <td className={cellWrap}>
                              <select value={String(val("visitId") ?? "")} onChange={(e) => set("visitId", e.target.value)} disabled={partsEditDisabled || !canEditParts} className={selectCls}>
                                <option value="">Visit ID*</option>
                                {visitLogEntries.map((entry) => (
                                  <option key={entry.id} value={entry.visitNo}>{entry.visitNo}</option>
                                ))}
                                {/* Stale value from before this became a dropdown, or a
                                    since-deleted visit — keep it selectable so it isn't
                                    silently blanked out. */}
                                {String(val("visitId") ?? "") && !visitLogEntries.some((entry) => entry.visitNo === String(val("visitId") ?? "")) && (
                                  <option value={String(val("visitId") ?? "")}>{String(val("visitId"))} (not found)</option>
                                )}
                              </select>
                            </td>
                            <td className={cellWrap}><input value={String(val("orderNo") ?? "")} onChange={(e) => set("orderNo", e.target.value)} disabled={partsEditDisabled || !canEditParts} className={inputCls} placeholder="Order #" /></td>
                            <td className={cellWrap}><input type="date" value={String(val("eta") ?? "")} onChange={(e) => set("eta", e.target.value)} disabled={partsEditDisabled || !canEditParts} className={inputCls} /></td>
                            <td className={cellWrap}><input value={String(val("inTracking") ?? "")} onChange={(e) => set("inTracking", e.target.value)} disabled={partsEditDisabled || !canEditParts} className={inputCls} placeholder="In Track #" /></td>
                            <td className={cellWrap}><input type="date" value={String(val("raDate") ?? "")} onChange={(e) => set("raDate", e.target.value)} disabled={partsEditDisabled || !canEditParts} className={inputCls} /></td>
                            <td className={cellWrap}><input value={String(val("raNo") ?? "")} onChange={(e) => set("raNo", e.target.value)} disabled={partsEditDisabled || !canEditParts} className={inputCls} placeholder="RA #" /></td>
                            <td className={cellWrap}><input value={String(val("outTracking") ?? "")} onChange={(e) => set("outTracking", e.target.value)} disabled={partsEditDisabled || !canEditParts} className={inputCls} placeholder="Out Track #" /></td>
                            <td className={cellWrap}>
                              <input value={String(val("creditNo") ?? "")} onChange={(e) => set("creditNo", e.target.value)} disabled={partsEditDisabled || !canEditParts} className={inputCls} placeholder="Credit #" />
                              {row.creditedAt ? (
                                <span
                                  className="mt-1 inline-flex items-center rounded-full border border-emerald-400/40 bg-emerald-500/15 px-2 py-0.5 text-[10px] font-semibold text-emerald-300"
                                  title={`Credited by ${row.creditSource || "the distributor"}${row.creditNo ? ` — memo ${row.creditNo}` : ""} · found ${new Date(row.creditedAt).toLocaleDateString()}`}
                                >
                                  Credited{row.creditSource ? ` · ${row.creditSource}` : ""}
                                </span>
                              ) : null}
                              {row.creditedAt && row.creditAmount != null ? (
                                <div className="mt-0.5 whitespace-nowrap text-[10px] font-semibold text-red-300">
                                  Returned {row.creditQty ?? 1} · Credit −${row.creditAmount.toFixed(2)}
                                </div>
                              ) : null}
                              {!row.creditedAt && row.returnRejectReason ? (
                                <span className="mt-1 inline-flex items-center rounded-full border border-red-400/40 bg-red-500/15 px-2 py-0.5 text-[10px] font-semibold text-red-300" title={`Return rejected: ${row.returnRejectReason}`}>
                                  Return rejected
                                </span>
                              ) : null}
                            </td>
                            <td className="px-2 py-1.5 text-slate-300">
                              {(() => {
                                const total = partMarkupTotalText({ partPrice: val("partPrice"), quantity: val("quantity"), markup: val("markup") });
                                return total ? `$${total}` : "—";
                              })()}
                            </td>
                            <td className={cellWrap}>
                              <input type="checkbox" checked={val("hold") === "Hold"} onChange={(e) => set("hold", e.target.checked ? "Hold" : "No")} disabled={partsEditDisabled || !canEditParts} className="accent-blue-500" />
                            </td>
                            <td className={cellWrap}>
                              <input type="checkbox" checked={val("cxPaid") === "Paid"} onChange={(e) => set("cxPaid", e.target.checked ? "Paid" : "No")} disabled={partsEditDisabled || !canEditParts} className="accent-blue-500" />
                            </td>
                            <td className="px-2 py-1.5 whitespace-nowrap">
                              {row.orderNo && (isMarconeDist(row.partDist) || isEncompassDist(row.partDist)) ? (
                                <button
                                  type="button"
                                  data-tour="part-refresh"
                                  onClick={() => refreshMarconeOrderStatus(row)}
                                  disabled={marconeRefreshingId === row.id}
                                  className="rounded border border-amber-400/40 bg-amber-500/15 px-2 py-1 text-xs font-semibold text-amber-200 hover:bg-amber-500/25 mr-1 disabled:opacity-40"
                                  title={`Pull ETA / invoice / tracking from ${isMarconeDist(row.partDist) ? "Marcone" : "Encompass"} for order ${row.orderNo}`}
                                >
                                  {marconeRefreshingId === row.id ? "…" : "Refresh"}
                                </button>
                              ) : null}
                              <button
                                type="button"
                                data-tour="part-send"
                                onClick={() => openDropshipModal([row])}
                                disabled={partsEditDisabled || !canEditParts}
                                className={`rounded border px-2 py-1 text-xs font-semibold transition mr-1 ${
                                  partsEditDisabled || !canEditParts
                                    ? "border-white/10 bg-slate-900 text-slate-500 cursor-not-allowed"
                                    : "border-blue-400/30 bg-blue-500/10 text-blue-300 hover:bg-blue-500/20"
                                }`}
                                title={
                                  partsEditDisabled
                                    ? "Locked: Parts / Claims / Manager roles only"
                                    : !canEditParts
                                      ? "Your role can only order parts, not add or edit them."
                                      : "Email a drop-ship request for this part"
                                }
                              >
                                Send
                              </button>
                              <input
                                type="checkbox"
                                checked={dropshipSelectedIds.has(row.id)}
                                onChange={() => toggleDropshipSelect(row.id)}
                                disabled={partsEditDisabled || !canEditParts}
                                className="accent-blue-500 mr-1 align-middle"
                                title="Select for Bulk Send (parts on the same PO)"
                              />
                              <button
                                type="button"
                                onClick={() => deletePartRow(row.id)}
                                disabled={partsEditDisabled || !canEditParts}
                                className={`rounded border px-2 py-1 text-xs font-semibold transition ${
                                  partsEditDisabled || !canEditParts
                                    ? "border-white/10 bg-slate-900 text-slate-500 cursor-not-allowed"
                                    : "border-rose-400/30 bg-rose-500/10 text-rose-300 hover:bg-rose-500/20"
                                }`}
                                title={
                                  partsEditDisabled
                                    ? "Locked: Parts / Claims / Manager roles only"
                                    : !canEditParts
                                      ? "Your role can only order parts, not add or edit them."
                                      : "Delete part"
                                }
                              >
                                Delete
                              </button>
                            </td>
                          </tr>
                        </React.Fragment>
                        );
                      })
                    )}
                  </tbody>
                  {partRows.length > 0 && (() => {
                    const totals = partRows.reduce((acc, r) => {
                      const qty = parseFloat(r.quantity) || 0;
                      const price = (parseFloat(r.partPrice) || 0) * (qty || 1);
                      acc.qty += qty;
                      acc.partPrice += price;
                      acc.coreValue += parseFloat(r.coreValue) || 0;
                      acc.shipCost += parseFloat(r.shipCost) || 0;
                      // Markup is a percent of the part price, not dollars — to the cent, so it adds up with each row's Total (Markup).
                      acc.markup += Math.round(price * (parseFloat(r.markup) || 0)) / 100;
                      if (r.creditedAt && r.creditAmount != null) acc.credited += r.creditAmount;
                      return acc;
                    }, { qty: 0, partPrice: 0, coreValue: 0, shipCost: 0, markup: 0, credited: 0 });
                    const grand = totals.partPrice + totals.coreValue + totals.shipCost + totals.markup;
                    const money = (n: number) => `$${n.toFixed(2)}`;
                    return (
                      <tfoot>
                        <tr className="bg-yellow-200 text-slate-900 font-semibold text-[11px]">
                          <td className="px-2 py-1.5 uppercase tracking-wide" colSpan={8}>Total</td>
                          <td className="px-2 py-1.5">{totals.qty}</td>
                          <td className="px-2 py-1.5">{money(totals.partPrice)}</td>
                          <td className="px-2 py-1.5">{money(totals.coreValue)}</td>
                          <td className="px-2 py-1.5">{money(totals.shipCost)}</td>
                          <td className="px-2 py-1.5">{money(totals.markup)}</td>
                          <td className="px-2 py-1.5 text-right" colSpan={20}>
                            {totals.credited > 0 && (
                              <span className="mr-4 text-red-700" title="What the distributor credited back on these parts">
                                Credited back: −{money(totals.credited)}
                              </span>
                            )}
                            <span className="mr-2 text-slate-700">Grand Total:</span>
                            <span className="text-slate-900">{money(grand)}</span>
                          </td>
                        </tr>
                      </tfoot>
                    );
                  })()}
                </table>
              </div>
            </div>

            {/* Visit Log */}
            <div id="section-visit-log" className="scroll-mt-28">
              <div className="mb-4 rounded-lg border border-amber-400/20 bg-amber-500/5 p-5">
                <div className="text-sm font-semibold uppercase tracking-[0.16em] text-amber-300">
                  Problem Description
                </div>
                <div className="mt-2 whitespace-pre-wrap text-base leading-relaxed text-slate-200">
                  {ticket?.problemDescription?.trim() ||
                    "No problem description on file for this work order."}
                </div>
              </div>
              <h4 className="font-semibold text-slate-300 mb-4">Visit Log</h4>
              <div className="flex flex-wrap gap-6 text-sm">
                <div>
                  <label className="text-slate-500 font-semibold">Phone</label>
                  <div className="text-white mt-1">{ticket?.homePhone || ticket?.cellPhone || "—"}</div>
                </div>
                <div className="min-w-[200px]">
                  <div className="flex items-center justify-between gap-2">
                    <label className="text-slate-500 font-semibold">Redo Ticket #</label>
                    {!editingRedoTicket && (
                      <button
                        type="button"
                        onClick={startEditingRedoTicket}
                        className="rounded-md border border-blue-400/40 bg-blue-500/20 px-2 py-0.5 text-[11px] font-semibold text-blue-200 transition hover:bg-blue-500/30"
                        title="Update the linked redo ticket number"
                      >
                        Edit
                      </button>
                    )}
                  </div>
                  {editingRedoTicket ? (
                    <div className="mt-1 flex items-center gap-2">
                      <input
                        type="text"
                        value={redoTicketDraft}
                        onChange={(e) => setRedoTicketDraft(e.target.value)}
                        placeholder="e.g. 015789584139"
                        className="flex-1 rounded-md border border-white/15 bg-slate-950 px-3 py-1.5 text-sm text-white placeholder-slate-500 focus:outline-none focus:border-blue-500"
                        autoFocus
                      />
                      <button
                        type="button"
                        onClick={() => void saveRedoTicket()}
                        disabled={savingRedoTicket}
                        className="rounded-md border border-emerald-400/40 bg-emerald-500/20 px-3 py-1.5 text-xs font-semibold text-emerald-200 transition hover:bg-emerald-500/30 disabled:opacity-50"
                      >
                        {savingRedoTicket ? "Saving…" : "Save"}
                      </button>
                      <button
                        type="button"
                        onClick={cancelEditingRedoTicket}
                        disabled={savingRedoTicket}
                        className="rounded-md border border-white/15 bg-slate-950/90 px-3 py-1.5 text-xs font-semibold text-slate-200 transition hover:border-slate-200/40 disabled:opacity-50"
                      >
                        Cancel
                      </button>
                    </div>
                  ) : (
                    <div className="text-white mt-1">{ticket?.redoTicketNo?.trim() || "NONE"}</div>
                  )}
                </div>
                <div>
                  <label className="text-slate-500 font-semibold">Case Number</label>
                  <div className="text-white mt-1">{ticket?.caseNumber?.trim() || "—"}</div>
                </div>
              </div>
              <div className="mt-4 flex flex-wrap gap-2">
                <button type="button" data-tour="ticket-add-visit" onClick={openVisitCreateModal} className="rounded-md border border-blue-400/40 bg-blue-500/20 px-4 py-2 text-sm font-semibold text-blue-200 transition hover:bg-blue-500/30">
                  Add Visit
                </button>
                {/* NSA has no button here — its Communication log is
                    read-only (no posting), so it would be fully redundant
                    with the inline Customer Notes section below, which
                    already shows the exact same data. SP's Running Notes
                    modal stays since it's also where you post a new note. */}
                {!isNsaTicket && (
                  <button
                    type="button"
                    onClick={openRunningNotesModal}
                    className="rounded-md border border-emerald-400/40 bg-emerald-500/20 px-4 py-2 text-sm font-semibold text-emerald-200 transition hover:bg-emerald-500/30"
                    title="View / post ServicePower Running Notes for this work order"
                  >
                    Running Notes
                  </button>
                )}
              </div>
              <div className="mt-4 rounded-lg border border-white/10 bg-slate-900/50 p-4">
                {visitFormMode === "view" ? (
                  <div className="mb-3 rounded-md border border-blue-400/30 bg-blue-500/10 px-3 py-2 text-sm text-blue-200">
                    Viewing a saved visit. Use Edit on the row to make changes.
                  </div>
                ) : null}
                

                <div className="mt-4 border-t border-white/10 pt-4">
                  <div className="mb-3 flex items-center justify-between gap-2">
                    <div className="text-xs font-semibold uppercase tracking-[0.12em] text-slate-400">
                      Visit History
                    </div>
                    <div className="text-xs text-slate-400">
                      {visitLogEntries.length} record{visitLogEntries.length === 1 ? "" : "s"}
                    </div>
                  </div>
                  <div className="space-y-3">
                    {visitLogEntries.length === 0 ? (
                      <div className="rounded-md border border-dashed border-white/10 px-4 py-6 text-center text-sm text-slate-400">
                        No visit logs yet.
                      </div>
                    ) : (
                      (() => {
                        // Assign sequential, unique visit numbers by chronological order
                        // (oldest = V1). This avoids duplicate labels when the stored
                        // visit_no field is missing or repeated in the database.
                        const orderedIds = [...visitLogEntries]
                          .sort((a, b) => new Date(a.timestamp).getTime() - new Date(b.timestamp).getTime())
                          .map((e) => e.id);
                        const visitLabelById = new Map(
                          orderedIds.map((id, i) => [id, `V${i + 1}`])
                        );

                        const latestVisitId = orderedIds[orderedIds.length - 1];

                        return [...visitLogEntries].reverse().map((entry) => {
                        // XOR against the default (latest = expanded, everything
                        // else collapsed) — see visitExpandOverrides' declaration.
                        const isExpanded = visitExpandOverrides.has(entry.id) !== (entry.id === latestVisitId);
                        return (
                        <div key={entry.id} className="rounded-md border border-white/10 bg-slate-950/70 p-4 text-sm">
                          <button
                            type="button"
                            onClick={() => toggleVisitExpanded(entry.id)}
                            className="flex w-full flex-wrap items-start justify-between gap-2 text-left"
                            aria-expanded={isExpanded}
                          >
                            <div className="flex items-center gap-3">
                              {/* Fixed inline colors, not Tailwind's theme-swept blue-*
                                  classes — guarantees this stays readable in both dark
                                  and light mode instead of depending on the light-mode
                                  CSS overrides happening to land on good contrast. */}
                              <div
                                className="flex h-10 w-14 shrink-0 items-center justify-center rounded-md text-lg font-extrabold border-2"
                                style={{ backgroundColor: "#2563eb", color: "#ffffff", borderColor: "#93c5fd" }}
                              >
                                {visitLabelById.get(entry.id) ?? entry.visitNo}
                              </div>
                              <div>
                                <div className="flex items-center gap-2">
                                  <span className="font-semibold text-blue-300">{entry.actionType} / {entry.repairStatus || "No status"}</span>
                                  {entry.locked ? (
                                    <span title="A newer visit has superseded this one — locked from further edits." className="inline-flex items-center gap-1 rounded-full border border-amber-400/30 bg-amber-500/10 px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wide text-amber-300">
                                      <Lock className="h-2.5 w-2.5" /> Locked
                                    </span>
                                  ) : null}
                                </div>
                                <div className="text-xs text-slate-400">
                                  {new Date(entry.timestamp).toLocaleString()}
                                  {entry.updatedAt ? (
                                    <span className="text-amber-300/80">
                                      {" "}·{" "}
                                      {entry.updatedBy
                                        ? `Updated ${new Date(entry.updatedAt).toLocaleString()} by ${profileNameById[entry.updatedBy] || entry.updatedBy}`
                                        : `Auto-rescheduled ${new Date(entry.updatedAt).toLocaleString()} (superseded by a newer visit)`}
                                    </span>
                                  ) : null}
                                </div>
                              </div>
                            </div>
                            <div className="flex items-center gap-2">
                              <div className="text-xs font-semibold text-slate-300">{entry.by}</div>
                              <ChevronDown className={`h-4 w-4 shrink-0 text-slate-400 transition-transform ${isExpanded ? "rotate-180" : ""}`} />
                            </div>
                          </button>
                          {isExpanded && (
                          <>
                          {entry.updatedAt ? (
                            /* Schedule Information — the edited timestamp already shows at
                               the top of the card, so this box just highlights the current
                               schedule/tech/time slot instead of repeating it. */
                            <div className="mt-2 rounded-md border border-amber-400/30 bg-amber-500/10 px-3 py-2">
                              <div className="grid gap-2 text-sm md:grid-cols-3">
                                <div><span className="font-semibold text-amber-200">Schedule:</span> <span className="font-semibold text-white">{entry.scheduleDate || "—"}</span></div>
                                <div><span className="font-semibold text-amber-200">Technician:</span> <span className="font-semibold text-white">{entry.technician || "—"}</span></div>
                                <div><span className="font-semibold text-amber-200">Time Slot:</span> <span className="font-semibold text-white">{entry.timeSlot || "—"}</span></div>
                                {entry.secondTechnician ? (
                                  <div><span className="font-semibold text-amber-200">2nd Technician:</span> <span className="font-semibold text-white">{entry.secondTechnician}</span></div>
                                ) : null}
                              </div>
                            </div>
                          ) : (
                            /* Schedule Information */
                            <div className="mt-3 grid gap-2 text-xs text-slate-300 md:grid-cols-3">
                              <div><span className="font-semibold text-slate-400">Schedule:</span> {entry.scheduleDate || "—"}</div>
                              <div><span className="font-semibold text-slate-400">Technician:</span> {entry.technician || "—"}</div>
                              <div><span className="font-semibold text-slate-400">Time Slot:</span> {entry.timeSlot || "—"}</div>
                              {entry.secondTechnician ? (
                                <div><span className="font-semibold text-slate-400">2nd Technician:</span> {entry.secondTechnician}</div>
                              ) : null}
                            </div>
                          )}

                          {/* CSR Notes - Only show if has content */}
                          {(entry.schedNotes || entry.symptomCx) ? (
                            <div className="mt-3 rounded-md border border-blue-500/20 bg-blue-500/5 p-3 space-y-2">
                              <div className="text-xs font-semibold uppercase tracking-wider text-blue-300">CSR Information</div>
                              {entry.schedNotes ? (
                                <p className="text-sm text-slate-200"><span className="font-semibold text-slate-400">Sched Notes:</span> {entry.schedNotes}</p>
                              ) : null}
                              {entry.symptomCx ? (
                                <p className="text-sm text-slate-200"><span className="font-semibold text-slate-400">Symptom:</span> {entry.symptomCx}</p>
                              ) : null}
                            </div>
                          ) : null}

                          {/* Tech Notes - Only show if has content */}
                          {(entry.diagnosis || entry.resolution || entry.repairType || (usedPartsText && entry.id === visitLogEntries[0]?.id)) ? (
                            <div className="mt-3 rounded-md border border-green-500/20 bg-green-500/5 p-3 space-y-2">
                              <div className="text-xs font-semibold uppercase tracking-wider text-green-300">Technician Information</div>
                              {entry.repairType ? (
                                <p className="text-sm text-slate-200"><span className="font-semibold text-slate-400">Repair Type (2nd Tech):</span> {entry.repairType}</p>
                              ) : null}
                              {entry.diagnosis ? (
                                <p className="text-sm text-slate-200"><span className="font-semibold text-slate-400">Cause of Failure:</span> {entry.diagnosis}</p>
                              ) : null}
                              {entry.resolution ? (
                                <p className="text-sm text-slate-200"><span className="font-semibold text-slate-400">Service Performed:</span> {entry.resolution}</p>
                              ) : null}
                              {usedPartsText && entry.id === visitLogEntries[0]?.id ? (
                                <p className="text-sm text-slate-200 whitespace-pre-wrap"><span className="font-semibold text-slate-400">Parts Used:</span> {"\n"}{usedPartsText}</p>
                              ) : null}
                            </div>
                          ) : null}

                          {/* Additional Notes - Only show if has content */}
                          {(entry.nonCompletionReason || entry.triageNote || entry.note) ? (
                            <div className="mt-3 space-y-2 text-sm text-slate-200">
                              {entry.nonCompletionReason ? (
                                <p><span className="font-semibold text-slate-400">Non-Completion Reason:</span> {entry.nonCompletionReason}</p>
                              ) : null}
                              {entry.triageNote ? (
                                <p><span className="font-semibold text-slate-400">Triage Note:</span> {entry.triageNote}</p>
                              ) : null}
                              {entry.note ? (
                                <p><span className="font-semibold text-slate-400">Internal Note:</span> {entry.note}</p>
                              ) : null}
                            </div>
                          ) : null}
                          <div className="mt-3 flex flex-wrap gap-2">
                            <button type="button" onClick={() => loadVisitForView(entry)} className="rounded-md border border-white/15 bg-slate-900/90 px-3 py-1.5 text-xs font-semibold text-slate-100 transition hover:border-slate-200/40">
                              View
                            </button>
                            <button
                              type="button"
                              onClick={() => openVisitEditModal(entry)}
                              title={entry.locked ? `Visit ${entry.visitNo} was superseded — Repair Status, Schedule Date, and Technician are locked, but everything else can still be edited.` : undefined}
                              className="rounded-md border border-blue-400/40 bg-blue-500/15 px-3 py-1.5 text-xs font-semibold text-blue-200 transition hover:bg-blue-500/25"
                            >
                              Edit
                            </button>
                            <button type="button" onClick={() => deleteVisitLogEntry(entry.id)} className="rounded-md border border-rose-400/40 bg-rose-500/15 px-3 py-1.5 text-xs font-semibold text-rose-200 transition hover:bg-rose-500/25">
                              Delete
                            </button>
                          </div>
                          </>
                          )}
                        </div>
                        );
                      });
                      })()
                    )}
                  </div>
                </div>
              </div>
              {isVisitModalOpen ? (
                <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/80 px-4 py-6 backdrop-blur-sm">
                  <div className="max-h-[90vh] w-full max-w-5xl overflow-y-auto rounded-2xl border border-white/15 bg-slate-900 p-5 text-white shadow-2xl">
                    <div className="flex flex-wrap items-start justify-between gap-3 border-b border-white/10 pb-4">
                      <div>
                        <p className="text-xs font-semibold uppercase tracking-[0.16em] text-slate-400">
                          {editingVisitId ? "Edit Visit" : "Add Visit"}
                        </p>
                        <h3 className="text-xl font-bold text-white">
                          {editingVisitId ? `Visit ${visitLogEntries.find((entry) => entry.id === editingVisitId)?.visitNo || ""}` : getNextVisitNumber(visitLogEntries)}
                        </h3>
                      </div>
                      <button
                        type="button"
                        onClick={closeVisitModal}
                        className="rounded-md border border-white/15 bg-slate-950/90 px-3 py-2 text-sm font-semibold text-slate-200 transition hover:border-slate-200/40"
                      >
                        Close
                      </button>
                    </div>

                    <div className="mt-4 rounded-lg border border-white/10 bg-slate-900/50 p-4">
                      {visitFormMode === "view" ? (
                        <div className="mb-3 rounded-md border border-blue-400/30 bg-blue-500/10 px-3 py-2 text-sm text-blue-200">
                          Viewing a saved visit. Use Edit on the row to make changes.
                        </div>
                      ) : null}
                      <fieldset disabled={visitFormMode === "view"} className="grid gap-3 md:grid-cols-2 xl:grid-cols-3">
                        <div className="space-y-1.5">
                          <label htmlFor="visit-schedule-date-modal" className="text-xs font-semibold uppercase tracking-[0.12em] text-slate-400">
                            Schedule Date{editingLockedVisit ? <span className="ml-1.5 text-[10px] uppercase tracking-wide text-amber-400">Locked</span> : null}
                          </label>
                          <input id="visit-schedule-date-modal" type="date" disabled={editingLockedVisit} value={newVisitScheduleDate} onChange={(event) => setNewVisitScheduleDate(event.target.value)} className="w-full rounded-md border border-white/15 bg-slate-950/90 px-3 py-2 text-sm text-white focus:outline-none focus:border-blue-500 disabled:opacity-50 disabled:cursor-not-allowed" />
                        </div>
                        <div className="space-y-1.5">
                          <label htmlFor="visit-technician-modal" className="text-xs font-semibold uppercase tracking-[0.12em] text-slate-400">
                            Technician{editingLockedVisit ? <span className="ml-1.5 text-[10px] uppercase tracking-wide text-amber-400">Locked</span> : null}
                          </label>
                          <select id="visit-technician-modal" disabled={editingLockedVisit} value={newVisitTechnician} onChange={(event) => setNewVisitTechnician(event.target.value)} className="w-full rounded-md border border-white/15 bg-slate-950/90 px-3 py-2 text-sm text-white focus:outline-none focus:border-blue-500 disabled:opacity-50 disabled:cursor-not-allowed">
                            <option value="">— select —</option>
                            {technicianOptions.map((technician) => (
                              <option key={technician} value={technician}>{technician}</option>
                            ))}
                          </select>
                        </div>
                        <div className="space-y-1.5">
                          <label htmlFor="visit-second-technician-modal" className="text-xs font-semibold uppercase tracking-[0.12em] text-slate-400">
                            2nd Technician{editingLockedVisit ? <span className="ml-1.5 text-[10px] uppercase tracking-wide text-amber-400">Locked</span> : null}
                          </label>
                          <select id="visit-second-technician-modal" disabled={editingLockedVisit} value={newVisitSecondTechnician} onChange={(event) => setNewVisitSecondTechnician(event.target.value)} className="w-full rounded-md border border-white/15 bg-slate-950/90 px-3 py-2 text-sm text-white focus:outline-none focus:border-blue-500 disabled:opacity-50 disabled:cursor-not-allowed">
                            <option value="">— none —</option>
                            {technicianOptions.map((technician) => (
                              <option key={technician} value={technician}>{technician}</option>
                            ))}
                          </select>
                        </div>
                        <div className="space-y-1.5">
                          <label htmlFor="visit-time-slot-modal" className="text-xs font-semibold uppercase tracking-[0.12em] text-slate-400">Time Slot</label>
                          <select id="visit-time-slot-modal" value={newVisitTimeSlot} onChange={(event) => setNewVisitTimeSlot(event.target.value)} className="w-full rounded-md border border-white/15 bg-slate-950/90 px-3 py-2 text-sm text-white focus:outline-none focus:border-blue-500">
                            <option value="">— select —</option>
                            {TIME_FRAMES.map((f) => <option key={f} value={f}>{f}</option>)}
                            <option value="ANYTIME">ANYTIME</option>
                          </select>
                        </div>
                        <div className="space-y-1.5">
                          <label htmlFor="visit-action-type-modal" className="text-xs font-semibold uppercase tracking-[0.12em] text-slate-400">Action Type *</label>
                          <select id="visit-action-type-modal" value={newVisitActionType} onChange={(event) => setNewVisitActionType(event.target.value)} className="w-full rounded-md border border-white/15 bg-slate-950/90 px-3 py-2 text-sm text-white focus:outline-none focus:border-blue-500">
                            <option value="">— select —</option>
                            <option>SCHEDULE</option>
                            <option>ACKNOWLEDGE</option>
                            <option>CALL ATTEMPT</option>
                            <option>CANCEL</option>
                            <option>CLAIM REQUESTED</option>
                            <option>COMPLETED</option>
                            <option>OSR</option>
                            <option>UPDATE INFO.</option>
                            <option>UPDATE</option>
                            <option>RESCHEDULE</option>
                            <option>TRIAGE</option>
                            <option>SUPPORT</option>
                          </select>
                        </div>
                        <div className="space-y-1.5">
                          <label htmlFor="visit-repair-status-modal" className="text-xs font-semibold uppercase tracking-[0.12em] text-slate-400">
                            Repair Status <span className="text-rose-400">*</span>
                            {editingLockedVisit ? <span className="ml-1.5 text-[10px] uppercase tracking-wide text-amber-400">Locked</span> : null}
                          </label>
                          <select
                            id="visit-repair-status-modal"
                            disabled={editingLockedVisit}
                            value={newVisitRepairStatus}
                            onChange={(event) => setNewVisitRepairStatus(event.target.value)}
                            className={`w-full rounded-md border bg-slate-950/90 px-3 py-2 text-sm text-white focus:outline-none focus:border-blue-500 disabled:opacity-50 disabled:cursor-not-allowed ${
                              newVisitRepairStatus.trim() ? "border-white/15" : "border-rose-400/40"
                            }`}
                          >
                            <option value="">— select —</option>
                            {/* Only BizOps Manager+ may move a ticket to CL-Cancelled — everyone
                                else can still flag CL-Need Cancel and explain why in Internal Note. */}
                            {canSetCancelled && <option>CL-Cancelled</option>}
                            <option>CL-Claimed</option>
                            <option>CL-Data-Closed</option>
                            <option>CL-Need Cancel</option>
                            <option>CL-Parts Back Ordered</option>
                            <option>CL-Ready to Complete</option>
                            <option>CSR-Acknowledged</option>
                            <option>CSR-Assigned to ASC</option>
                            <option>CSR-Left Message for Cx</option>
                            <option>CSR-Needs Scheduling</option>
                            <option>OP-Ready for Service</option>
                            <option>OP-Reschedule Follow up</option>
                            <option>OP-UPDATE HOLD</option>
                            <option>OP-Waiting for Part</option>
                            <option>PT-Need PreAuthorization</option>
                            <option>TR-Need PO</option>
                            <option>TR-Need Triage</option>
                          </select>
                        </div>
                        {newVisitRepairStatus === "CL-Cancelled" && canSetCancelled ? (
                          <div className="space-y-1.5">
                            <label htmlFor="visit-cancel-reason-modal" className="text-xs font-semibold uppercase tracking-[0.12em] text-slate-400">
                              Cancellation Reason <span className="text-rose-400">*</span>
                            </label>
                            <select
                              id="visit-cancel-reason-modal"
                              value={newVisitCancelReason}
                              onChange={(event) => setNewVisitCancelReason(event.target.value)}
                              className={`w-full rounded-md border bg-slate-950/90 px-3 py-2 text-sm text-white focus:outline-none focus:border-blue-500 ${
                                newVisitCancelReason.trim() ? "border-white/15" : "border-rose-400/40"
                              }`}
                            >
                              <option value="">— select —</option>
                              {CANCEL_REASONS.map((reason) => (
                                <option key={reason} value={reason}>{reason}</option>
                              ))}
                            </select>
                          </div>
                        ) : null}
                        <div className="space-y-1.5">
                          <label htmlFor="visit-repair-type-modal" className="text-xs font-semibold uppercase tracking-[0.12em] text-slate-400">Repair Type (2nd Tech)</label>
                          <select id="visit-repair-type-modal" value={newVisitRepairType} onChange={(event) => setNewVisitRepairType(event.target.value)} className="w-full rounded-md border border-white/15 bg-slate-950/90 px-3 py-2 text-sm text-white focus:outline-none focus:border-blue-500">
                            <option value="">— select —</option>
                            <option>2 Man Job</option>
                            <option>Back Tub</option>
                            <option>Drum Replacement</option>
                            <option>Major Repair</option>
                            <option>Panel 60 Over</option>
                            <option>Panel 80 Over</option>
                            <option>Seal with Trainee</option>
                            <option>Sealed System</option>
                            <option>Sealed System Follow Up</option>
                            <option>Sealed System(R600)</option>
                            <option>Stacked Unit(Washer Only)</option>
                            <option>Wall Oven</option>
                          </select>
                        </div>
                        <div className="space-y-1.5 xl:col-span-3">
                          <label htmlFor="visit-sched-notes-modal" className="text-xs font-semibold uppercase tracking-[0.12em] text-slate-400">Sched Notes (CSR)</label>
                          <textarea id="visit-sched-notes-modal" value={newVisitSchedNotes} onChange={(event) => setNewVisitSchedNotes(event.target.value)} className="min-h-18 w-full rounded-md border border-white/15 bg-slate-950/90 px-3 py-2 text-sm text-white focus:outline-none focus:border-blue-500" />
                        </div>
                        <div className="space-y-1.5 xl:col-span-3">
                          <label htmlFor="visit-symptom-cx-modal" className="text-xs font-semibold uppercase tracking-[0.12em] text-slate-400">Symptom (CSR)</label>
                          <textarea id="visit-symptom-cx-modal" value={newVisitSymptomCx} onChange={(event) => setNewVisitSymptomCx(event.target.value)} className="min-h-18 w-full rounded-md border border-white/15 bg-slate-950/90 px-3 py-2 text-sm text-white focus:outline-none focus:border-blue-500" />
                        </div>
                        <div className="space-y-1.5 xl:col-span-3">
                          <label htmlFor="visit-diagnosis-modal" className="text-xs font-semibold uppercase tracking-[0.12em] text-slate-400">Cause of Failure (Tech){requireTechVisitFields ? <span className="text-rose-400"> *</span> : null}</label>
                          <textarea id="visit-diagnosis-modal" value={newVisitDiagnosis} onChange={(event) => setNewVisitDiagnosis(event.target.value)} className={`min-h-18 w-full rounded-md border bg-slate-950/90 px-3 py-2 text-sm text-white focus:outline-none focus:border-blue-500 ${requireTechVisitFields && !newVisitDiagnosis.trim() ? "border-rose-500/50" : "border-white/15"}`} />
                        </div>
                        <div className="space-y-1.5 xl:col-span-3">
                          <label htmlFor="visit-resolution-modal" className="text-xs font-semibold uppercase tracking-[0.12em] text-slate-400">Service Performed (Tech){requireTechVisitFields ? <span className="text-rose-400"> *</span> : null}</label>
                          <textarea id="visit-resolution-modal" rows={10} value={newVisitResolution} onChange={(event) => setNewVisitResolution(event.target.value)} onBlur={() => setNewVisitResolution((v) => composeServicePerformed(parseServicePerformed(v)))} className={`min-h-18 w-full rounded-md border bg-slate-950/90 px-3 py-2 text-sm text-white focus:outline-none focus:border-blue-500 ${requireTechVisitFields && !parseServicePerformed(newVisitResolution).notes.trim() ? "border-rose-500/50" : "border-white/15"}`} />
                          {usedPartsText && (!editingVisitId || editingVisitId === visitLogEntries[0]?.id) ? (
                            <p className="mt-2 whitespace-pre-wrap text-xs text-slate-400"><span className="font-semibold">Parts Used (auto, from the Parts tab):</span> {"\n"}{usedPartsText}</p>
                          ) : null}
                        </div>
                        <div className="space-y-1.5 xl:col-span-3">
                          <label htmlFor="visit-non-completion-reason-modal" className="text-xs font-semibold uppercase tracking-[0.12em] text-slate-400">Non-Completion Reason</label>
                          <textarea id="visit-non-completion-reason-modal" value={newVisitNonCompletionReason} onChange={(event) => setNewVisitNonCompletionReason(event.target.value)} className="min-h-18 w-full rounded-md border border-white/15 bg-slate-950/90 px-3 py-2 text-sm text-white focus:outline-none focus:border-blue-500" />
                        </div>
                        <div className="space-y-1.5 xl:col-span-3">
                          <label htmlFor="visit-triage-note-modal" className="text-xs font-semibold uppercase tracking-[0.12em] text-slate-400">Triage Note</label>
                          <textarea id="visit-triage-note-modal" value={newVisitTriageNote} onChange={(event) => setNewVisitTriageNote(event.target.value)} className="min-h-18 w-full rounded-md border border-white/15 bg-slate-950/90 px-3 py-2 text-sm text-white focus:outline-none focus:border-blue-500" />
                        </div>
                        <div className="space-y-1.5 xl:col-span-3">
                          <label htmlFor="visit-note-modal" className="text-xs font-semibold uppercase tracking-[0.12em] text-slate-400">Internal Note</label>
                          <textarea id="visit-note-modal" value={newVisitNote} onChange={(event) => setNewVisitNote(event.target.value)} placeholder="Record what happened during the visit" className="min-h-24 w-full rounded-md border border-white/15 bg-slate-950/90 px-3 py-2 text-sm text-white placeholder:text-slate-500 focus:outline-none focus:border-blue-500" />
                        </div>
                      </fieldset>

                      {erPastRecordAllowed && !editingVisitId && visitFormMode !== "view" && (
                        <label className="mt-4 flex items-start gap-2 rounded-md border border-amber-400/30 bg-amber-500/10 px-3 py-2 text-sm text-amber-100 cursor-pointer">
                          <input type="checkbox" className="mt-0.5 accent-amber-500" checked={newVisitPastRecord} onChange={(e) => setNewVisitPastRecord(e.target.checked)} />
                          <span>
                            Past record from ER
                            <span className="block text-xs text-amber-200/70">
                              Copies a visit from ER&apos;s history with its real date. The ticket&apos;s status, technician and schedule stay as they are, the latest visit isn&apos;t locked, and it doesn&apos;t count toward tech pay.
                            </span>
                          </span>
                        </label>
                      )}

                      <div className="mt-4 flex flex-wrap gap-2">
                        {visitFormMode === "view" ? (
                          <button type="button" onClick={closeVisitModal} className="rounded-md border border-white/15 bg-slate-900/90 px-4 py-2 text-sm font-semibold text-slate-200 transition hover:border-slate-200/40">
                            Close View
                          </button>
                        ) : (
                          <button type="button" onClick={addVisitLogEntry} className="rounded-md border border-blue-400/40 bg-blue-500/20 px-4 py-2 text-sm font-semibold text-blue-200 transition hover:bg-blue-500/30">
                            {editingVisitId ? "Update Visit" : "Save Visit"}
                          </button>
                        )}
                        {editingVisitId && visitFormMode !== "view" ? (
                          <button type="button" onClick={clearVisitForm} className="rounded-md border border-white/15 bg-slate-900/90 px-4 py-2 text-sm font-semibold text-slate-200 transition hover:border-slate-200/40">
                            Cancel Edit
                          </button>
                        ) : null}
                      </div>
                    </div>
                  </div>
                </div>
              ) : null}

              {isRunningNotesOpen ? (
                <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/80 px-4 py-6 backdrop-blur-sm">
                  <div className="max-h-[90vh] w-full max-w-3xl overflow-y-auto rounded-2xl border border-emerald-400/30 bg-slate-900 p-5 text-white shadow-2xl">
                    <div className="flex flex-wrap items-start justify-between gap-3 border-b border-white/10 pb-4">
                      <div>
                        <p className="text-xs font-semibold uppercase tracking-[0.16em] text-emerald-300">
                          ServicePower
                        </p>
                        <h3 className="text-xl font-bold text-white">Running Notes</h3>
                        <p className="mt-1 text-sm text-slate-400">
                          Work Order #{ticketNo}
                        </p>
                      </div>
                      <button
                        type="button"
                        onClick={closeRunningNotesModal}
                        className="rounded-md border border-white/15 bg-slate-950/90 px-3 py-2 text-sm font-semibold text-slate-200 transition hover:border-slate-200/40"
                      >
                        Close
                      </button>
                    </div>

                    <div className="mt-3 rounded-md border border-amber-400/20 bg-amber-900/10 px-3 py-2 text-[11px] text-amber-200/90">
                      ServicePower's Servicer Web Service only returns notes pushed through their public API. Status auto-events and notes typed by staff in SP HUB live in SP's internal application and aren't accessible from our integration.
                    </div>

                    <div className="mt-4 space-y-3 max-h-[40vh] overflow-y-auto rounded-lg border border-white/10 bg-slate-950/40 p-3">
                      {runningNotesLoading ? (
                        <div className="text-sm text-slate-400">Loading notes from ServicePower…</div>
                      ) : runningNotesError ? (
                        <div className="rounded-md border border-red-500/30 bg-red-900/20 px-3 py-2 text-sm text-red-200">
                          {runningNotesError}
                        </div>
                      ) : runningNotes.length === 0 ? (
                        <div className="text-sm text-slate-400">No running notes recorded yet for this work order.</div>
                      ) : (
                        runningNotes.map((n, idx) => (
                          <div
                            key={idx}
                            className={`rounded-md border p-3 ${
                              n.isInternal
                                ? "border-amber-400/30 bg-amber-900/10"
                                : "border-emerald-400/30 bg-emerald-900/10"
                            }`}
                          >
                            <div className="flex items-center justify-between gap-2 text-xs text-slate-400">
                              <div className="font-semibold text-slate-300">
                                {n.addedBy || "—"}
                                <span className="ml-2 text-slate-500">
                                  {n.date
                                    ? new Date(n.date).toLocaleString("en-US", {
                                        month: "2-digit",
                                        day: "2-digit",
                                        year: "numeric",
                                        hour: "2-digit",
                                        minute: "2-digit",
                                      })
                                    : ""}
                                </span>
                              </div>
                              <span
                                className={`rounded-full px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wide ${
                                  n.isInternal
                                    ? "bg-amber-400/20 text-amber-200"
                                    : "bg-emerald-400/20 text-emerald-200"
                                }`}
                              >
                                {n.isInternal ? "Internal" : "External"}
                              </span>
                            </div>
                            <p className="mt-2 whitespace-pre-wrap text-sm text-slate-200">{n.body}</p>
                          </div>
                        ))
                      )}
                    </div>

                    <div className="mt-4 border-t border-white/10 pt-4">
                      <div className="flex items-center justify-between gap-3 mb-2">
                        <p className="text-sm font-semibold text-slate-200">Add a note</p>
                        <div className="inline-flex rounded-md border border-white/15 bg-slate-950/80 p-0.5 text-xs">
                          <button
                            type="button"
                            onClick={() => setNewRunningNoteVisibility("internal")}
                            className={`rounded px-2 py-1 font-semibold ${
                              newRunningNoteVisibility === "internal"
                                ? "bg-amber-500/30 text-amber-200"
                                : "text-slate-400 hover:text-slate-200"
                            }`}
                          >
                            Internal
                          </button>
                          <button
                            type="button"
                            onClick={() => setNewRunningNoteVisibility("external")}
                            className={`rounded px-2 py-1 font-semibold ${
                              newRunningNoteVisibility === "external"
                                ? "bg-emerald-500/30 text-emerald-200"
                                : "text-slate-400 hover:text-slate-200"
                            }`}
                          >
                            External
                          </button>
                        </div>
                      </div>
                      <textarea
                        value={newRunningNote}
                        onChange={(e) => setNewRunningNote(e.target.value)}
                        placeholder="Type your running note. Internal notes are only visible to AHS staff; external notes are sent to the warranty company."
                        className="w-full min-h-[100px] rounded-md border border-white/10 bg-slate-950/60 px-3 py-2 text-sm text-slate-100 placeholder:text-slate-500 focus:border-emerald-400/50 focus:outline-none"
                        disabled={postingRunningNote}
                      />
                      {runningNotePostError ? (
                        <div className="mt-2 rounded-md border border-red-500/30 bg-red-900/20 px-3 py-2 text-xs text-red-200">
                          {runningNotePostError}
                        </div>
                      ) : null}
                      <div className="mt-3 flex justify-end gap-2">
                        <button
                          type="button"
                          onClick={() => void loadRunningNotes()}
                          disabled={runningNotesLoading || postingRunningNote}
                          className="rounded-md border border-white/15 bg-slate-950/90 px-3 py-2 text-sm font-semibold text-slate-200 transition hover:border-slate-200/40 disabled:opacity-60"
                        >
                          Refresh
                        </button>
                        <button
                          type="button"
                          onClick={() => void submitRunningNote()}
                          disabled={postingRunningNote || !newRunningNote.trim()}
                          className="rounded-md border border-emerald-400/40 bg-emerald-500/30 px-4 py-2 text-sm font-semibold text-white transition hover:bg-emerald-500/40 disabled:opacity-60"
                        >
                          {postingRunningNote ? "Sending…" : "Send to ServicePower"}
                        </button>
                      </div>
                    </div>
                  </div>
                </div>
              ) : null}

            </div>

            {viewingVisitEntry ? (
              <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/80 px-4 py-6 backdrop-blur-sm">
                <div className="max-h-[90vh] w-full max-w-4xl overflow-y-auto rounded-2xl border border-white/15 bg-slate-900 p-5 text-white shadow-2xl">
                  <div className="flex flex-wrap items-start justify-between gap-3 border-b border-white/10 pb-4">
                    <div>
                      <p className="text-xs font-semibold uppercase tracking-[0.16em] text-slate-400">Visit Details</p>
                      <h3 className="text-xl font-bold text-white">{viewingVisitEntry.actionType} / {viewingVisitEntry.repairStatus || "No status"}</h3>
                      <p className="mt-1 text-sm text-slate-400">
                        {new Date(viewingVisitEntry.timestamp).toLocaleString()}
                        {viewingVisitEntry.by ? ` by ${viewingVisitEntry.by}` : ""}
                      </p>
                    </div>
                    <button
                      type="button"
                      onClick={closeVisitView}
                      className="rounded-md border border-white/15 bg-slate-950/90 px-3 py-2 text-sm font-semibold text-slate-200 transition hover:border-slate-200/40"
                    >
                      Close
                    </button>
                  </div>

                  {viewingVisitEntry.updatedAt ? (
                    <div className="mt-3 rounded-md border border-amber-400/30 bg-amber-500/10 px-3 py-2 text-sm">
                      <div className="font-semibold text-amber-200">
                        {viewingVisitEntry.updatedBy
                          ? `Updated: ${new Date(viewingVisitEntry.updatedAt).toLocaleString()} by ${profileNameById[viewingVisitEntry.updatedBy] || viewingVisitEntry.updatedBy}`
                          : `Auto-rescheduled: ${new Date(viewingVisitEntry.updatedAt).toLocaleString()} (superseded by a newer visit)`}
                      </div>
                      {viewingVisitEntry.updateReason ? (
                        <div className="mt-1 text-amber-100/90">{viewingVisitEntry.updateReason}</div>
                      ) : null}
                    </div>
                  ) : null}

                  {/* Schedule Information */}
                  <div className="mt-4">
                    <div className="mb-2 text-xs font-semibold uppercase tracking-wider text-slate-400">Schedule Information</div>
                    <div className="grid gap-3 md:grid-cols-3 text-sm text-slate-200">
                      <div className="rounded-lg border border-white/10 bg-slate-950/70 px-3 py-2"><span className="font-semibold text-slate-400">Date:</span> {viewingVisitEntry.scheduleDate || "—"}</div>
                      <div className="rounded-lg border border-white/10 bg-slate-950/70 px-3 py-2"><span className="font-semibold text-slate-400">Technician:</span> {viewingVisitEntry.technician || "—"}</div>
                      <div className="rounded-lg border border-white/10 bg-slate-950/70 px-3 py-2"><span className="font-semibold text-slate-400">Time Slot:</span> {viewingVisitEntry.timeSlot || "—"}</div>
                      {viewingVisitEntry.secondTechnician ? (
                        <div className="rounded-lg border border-white/10 bg-slate-950/70 px-3 py-2"><span className="font-semibold text-slate-400">2nd Technician:</span> {viewingVisitEntry.secondTechnician}</div>
                      ) : null}
                    </div>
                  </div>

                  {/* CSR Information */}
                  {(viewingVisitEntry.schedNotes || viewingVisitEntry.symptomCx) ? (
                    <div className="mt-4">
                      <div className="mb-2 text-xs font-semibold uppercase tracking-wider text-blue-300">CSR Information</div>
                      <div className="space-y-3 text-sm text-slate-200">
                        {viewingVisitEntry.schedNotes ? (
                          <div className="rounded-lg border border-blue-500/20 bg-blue-500/5 px-3 py-2"><span className="font-semibold text-slate-400">Sched Notes:</span> {viewingVisitEntry.schedNotes}</div>
                        ) : null}
                        {viewingVisitEntry.symptomCx ? (
                          <div className="rounded-lg border border-blue-500/20 bg-blue-500/5 px-3 py-2"><span className="font-semibold text-slate-400">Symptom:</span> {viewingVisitEntry.symptomCx}</div>
                        ) : null}
                      </div>
                    </div>
                  ) : null}

                  {/* Technician Information */}
                  {(viewingVisitEntry.repairType || viewingVisitEntry.diagnosis || viewingVisitEntry.resolution || (usedPartsText && viewingVisitEntry.id === visitLogEntries[0]?.id)) ? (
                    <div className="mt-4">
                      <div className="mb-2 text-xs font-semibold uppercase tracking-wider text-green-300">Technician Information</div>
                      <div className="space-y-3 text-sm text-slate-200">
                        {viewingVisitEntry.repairType ? (
                          <div className="rounded-lg border border-green-500/20 bg-green-500/5 px-3 py-2"><span className="font-semibold text-slate-400">Repair Type (2nd Tech):</span> {viewingVisitEntry.repairType}</div>
                        ) : null}
                        {viewingVisitEntry.diagnosis ? (
                          <div className="rounded-lg border border-green-500/20 bg-green-500/5 px-3 py-2"><span className="font-semibold text-slate-400">Cause of Failure:</span> {viewingVisitEntry.diagnosis}</div>
                        ) : null}
                        {viewingVisitEntry.resolution ? (
                          <div className="rounded-lg border border-green-500/20 bg-green-500/5 px-3 py-2"><span className="font-semibold text-slate-400">Service Performed:</span> {viewingVisitEntry.resolution}</div>
                        ) : null}
                        {usedPartsText && viewingVisitEntry.id === visitLogEntries[0]?.id ? (
                          <div className="rounded-lg border border-green-500/20 bg-green-500/5 px-3 py-2 whitespace-pre-wrap"><span className="font-semibold text-slate-400">Parts Used:</span> {"\n"}{usedPartsText}</div>
                        ) : null}
                      </div>
                    </div>
                  ) : null}

                  {/* Additional Notes */}
                  {(viewingVisitEntry.nonCompletionReason || viewingVisitEntry.triageNote || viewingVisitEntry.note) ? (
                    <div className="mt-4">
                      <div className="mb-2 text-xs font-semibold uppercase tracking-wider text-slate-400">Additional Notes</div>
                      <div className="space-y-3 text-sm text-slate-200">
                        {viewingVisitEntry.nonCompletionReason ? (
                          <div className="rounded-lg border border-white/10 bg-slate-950/70 px-3 py-2"><span className="font-semibold text-slate-400">Non-Completion Reason:</span> {viewingVisitEntry.nonCompletionReason}</div>
                        ) : null}
                        {viewingVisitEntry.triageNote ? (
                          <div className="rounded-lg border border-white/10 bg-slate-950/70 px-3 py-2"><span className="font-semibold text-slate-400">Triage Note:</span> {viewingVisitEntry.triageNote}</div>
                        ) : null}
                        {viewingVisitEntry.note ? (
                          <div className="rounded-lg border border-white/10 bg-slate-950/70 px-3 py-2"><span className="font-semibold text-slate-400">Internal Note:</span> {viewingVisitEntry.note}</div>
                        ) : null}
                      </div>
                    </div>
                  ) : null}

                  <div className="mt-6 rounded-lg border border-white/10 bg-slate-900/50 p-4">
                    <div className="flex flex-wrap items-center justify-between gap-2 border-b border-white/10 pb-3">
                      <div>
                        <div className="text-xs font-semibold uppercase tracking-[0.12em] text-slate-400">Change Log</div>
                        <div className="text-sm text-slate-300">Changes to this visit</div>
                      </div>
                      <div className="text-xs font-semibold text-blue-300">
                        {visitChangeLogEntries.length} change{visitChangeLogEntries.length === 1 ? "" : "s"} logged
                      </div>
                    </div>
                    <div className="mt-4 space-y-3">
                      {visitChangeLogEntries.length === 0 ? (
                        <div className="px-4 py-8 text-center text-slate-400">
                          No tracked changes yet.
                        </div>
                      ) : (
                        visitChangeLogEntries.map((entry) => (
                          <div key={entry.id} className="border border-white/10 rounded-lg bg-slate-900/30 hover:bg-slate-900/50 transition">
                            {/* Header Row */}
                            <div className="grid grid-cols-4 gap-3 px-4 py-3 border-b border-white/10 bg-blue-900/20">
                              <div>
                                <div className="text-xs text-blue-300 font-semibold mb-1">Time</div>
                                <div className="text-sm text-slate-300">{new Date(entry.timestamp).toLocaleString()}</div>
                              </div>
                              <div>
                                <div className="text-xs text-blue-300 font-semibold mb-1">Changed By</div>
                                <div className="text-sm text-slate-300 break-words">{entry.by}</div>
                              </div>
                              <div>
                                <div className="text-xs text-blue-300 font-semibold mb-1">Action</div>
                                <div className="text-sm text-slate-300">{formatAuditAction(entry.action)}</div>
                              </div>
                              <div>
                                <div className="text-xs text-blue-300 font-semibold mb-1">Field</div>
                                <div className="text-sm text-slate-300">{formatAuditField(entry.field)}</div>
                              </div>
                            </div>
                            
                            {/* Before/After Row */}
                            <div className="grid grid-cols-2 gap-0">
                              <div className="px-4 py-3 border-r border-white/10">
                                <div className="text-xs text-slate-400 font-semibold mb-2">BEFORE</div>
                                <div className="text-sm text-slate-400">{renderVisitSummary(entry.before)}</div>
                              </div>
                              <div className="px-4 py-3">
                                <div className="text-xs text-green-400 font-semibold mb-2">AFTER</div>
                                <div className="text-sm text-slate-200">{renderVisitSummary(entry.after, entry.before)}</div>
                              </div>
                            </div>
                          </div>
                        ))
                      )}
                    </div>
                  </div>
                </div>
              </div>
            ) : null}
            {canSeeClaimTransaction && (
            <div id="section-claim-transaction" className="scroll-mt-28">
              <div className="flex flex-wrap items-center justify-between gap-3 mb-3">
                <div className="flex items-center gap-2 flex-wrap">
                  <h4 className="font-semibold text-slate-300">Claim Transaction</h4>
                  <span className="text-xs font-semibold text-slate-400">Ticket #:</span>
                  <span className="font-mono text-xs text-blue-300">{ticketNo}</span>
                  {ticket?.ticketSource ? (
                    <span className="rounded-full bg-blue-700/30 border border-blue-500/40 px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wider text-blue-200">
                      {ticket.ticketSource}
                    </span>
                  ) : null}
                  {officeDistanceMiles != null ? (
                    <span className="rounded-md bg-emerald-700/30 border border-emerald-500/40 px-2.5 py-1 text-sm font-bold text-emerald-200">
                      {officeDistanceMiles.toFixed(1)} mi
                    </span>
                  ) : null}
                  <span className="text-xs font-semibold text-blue-300 ml-2">
                    {claimRows.length} distinct record{claimRows.length === 1 ? "" : "s"} found
                  </span>
                </div>
                <div className="flex items-center gap-2">
                  {isAssurantClaimedTicket && (
                    <button
                      type="button"
                      onClick={() => void syncFromClaim()}
                      disabled={syncingClaim}
                      className={`rounded-md border px-3 py-1.5 text-xs font-semibold transition ${
                        syncingClaim
                          ? "border-white/10 bg-slate-800 text-slate-500 cursor-not-allowed"
                          : "border-teal-400/40 bg-teal-500/20 text-teal-200 hover:bg-teal-500/30"
                      }`}
                      title="Pull the filed Assurant claim from ServicePower and stamp claim #, payment amounts, and status onto every part row."
                    >
                      {syncingClaim ? "Syncing…" : "Sync from Claim"}
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => alert("Request Authorization — feature pending. Will post an RFA to ServicePower for this claim.")}
                    className="rounded-md border border-blue-400/40 bg-blue-500/20 px-3 py-1.5 text-xs font-semibold text-blue-200 transition hover:bg-blue-500/30"
                  >
                    Request Authorization
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      appendAuditEntry({
                        by: currentEditor,
                        action: "Updated claim transactions",
                        field: "Claim Transaction",
                        before: "—",
                        after: `${claimRows.length} row(s) saved`,
                      });
                      alert("Claim transactions saved.");
                    }}
                    className="rounded-md border border-emerald-400/40 bg-emerald-500/20 px-3 py-1.5 text-xs font-semibold text-emerald-200 transition hover:bg-emerald-500/30"
                  >
                    Update
                  </button>
                </div>
              </div>
              <textarea
                value={claimNote}
                onChange={(e) => setClaimNote(e.target.value)}
                placeholder="(CLAIM NOTE HERE)"
                className="w-full mb-3 rounded-md border border-yellow-400/30 bg-yellow-100/5 px-3 py-2 text-xs text-slate-100 placeholder:text-slate-500 focus:outline-none focus:border-yellow-300/60"
                rows={2}
              />
              <div className="overflow-x-auto border border-white/10 rounded-lg">
                <table className="w-full text-xs pt-compact" style={{ minWidth: "1400px" }}>
                  {/* Two-row header — mirrors Part Transaction layout */}
                  <thead>
                    <tr className="bg-slate-800 border-b border-white/10 text-slate-300">
                      <th className="px-2 py-2 text-left font-semibold w-10" rowSpan={2}>ID</th>
                      <th className="px-2 py-2 text-left font-semibold">Claim To*</th>
                      <th className="px-2 py-2 text-left font-semibold">Visit Log ID*</th>
                      <th className="px-2 py-2 text-left font-semibold">Claim #*</th>
                      <th className="px-2 py-2 text-left font-semibold">Labor Fee</th>
                      <th className="px-2 py-2 text-left font-semibold">Part Fee</th>
                      <th className="px-2 py-2 text-left font-semibold">Diagnose Fee</th>
                      <th className="px-2 py-2 text-left font-semibold">Shipping Fee</th>
                      <th className="px-2 py-2 text-left font-semibold">Extra Mile Fee</th>
                      <th className="px-2 py-2 text-left font-semibold">Other Fee</th>
                      <th className="px-2 py-2 text-left font-semibold">Tax Fee</th>
                      <th className="px-2 py-2 text-left font-semibold">Total Fee</th>
                      <th className="px-2 py-2 text-left font-semibold">Payment Method</th>
                      <th className="px-2 py-2 text-left font-semibold">Mileage</th>
                      <th className="px-2 py-2 text-left font-semibold" rowSpan={2}>Actions</th>
                    </tr>
                    <tr className="bg-slate-800/70 border-b border-white/10 text-slate-400">
                      <th className="px-2 py-2 text-left font-semibold">Claim Date*</th>
                      <th className="px-2 py-2 text-left font-semibold">Claim Status*</th>
                      <th className="px-2 py-2 text-left font-semibold">CC # (Last 4)</th>
                      <th className="px-2 py-2 text-left font-semibold">App. Labor Fee</th>
                      <th className="px-2 py-2 text-left font-semibold">App. Part Fee</th>
                      <th className="px-2 py-2 text-left font-semibold">App. Diagnose Fee</th>
                      <th className="px-2 py-2 text-left font-semibold">App. Shipping Fee</th>
                      <th className="px-2 py-2 text-left font-semibold">App. Extra Mile Fee</th>
                      <th className="px-2 py-2 text-left font-semibold">App. Other Fee</th>
                      <th className="px-2 py-2 text-left font-semibold">App. Tax Fee</th>
                      <th className="px-2 py-2 text-left font-semibold">App. Total Fee</th>
                      <th className="px-2 py-2 text-left font-semibold">Note</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-white/5">
                    {/* ── Inline Add / Edit draft row (always visible, like Part Transaction) ── */}
                    <tr className="bg-slate-900/60 align-top">
                      <td className="px-2 py-1.5 text-slate-500 w-10" rowSpan={2}></td>
                      <td className="px-1 py-1.5">
                        <select
                          value={claimDraft.claimTo}
                          onChange={(e) => updateClaimDraftField("claimTo", e.target.value)}
                          className="w-full rounded border border-white/15 bg-slate-950 px-2 py-1 text-white focus:outline-none focus:border-blue-500"
                        >
                          <option value="">— Claim To* —</option>
                          {CLAIM_TOS.map((c) => (
                            <option key={c} value={c}>{c}</option>
                          ))}
                        </select>
                      </td>
                      <td className="px-1 py-1.5">
                        <select
                          value={claimDraft.visitLogId}
                          onChange={(e) => updateClaimDraftField("visitLogId", e.target.value)}
                          className="w-full rounded border border-white/15 bg-slate-950 px-2 py-1 text-white focus:outline-none focus:border-blue-500"
                        >
                          <option value="">Visit Log ID*</option>
                          {visitLogEntries.map((v) => (
                            <option key={v.id} value={v.visitNo}>{v.visitNo}</option>
                          ))}
                        </select>
                      </td>
                      <td className="px-1 py-1.5">
                        <input
                          value={claimDraft.claimNo}
                          onChange={(e) => updateClaimDraftField("claimNo", e.target.value)}
                          className="w-full rounded border border-white/15 bg-slate-950 px-2 py-1 text-white focus:outline-none focus:border-blue-500"
                          placeholder="Claim #*"
                        />
                      </td>
                      <td className="px-1 py-1.5">
                        <input value={claimDraft.laborFee} onChange={(e) => updateClaimDraftField("laborFee", e.target.value)} inputMode="decimal" className="w-full rounded border border-white/15 bg-slate-950 px-2 py-1 text-white focus:outline-none focus:border-blue-500" placeholder="$" />
                      </td>
                      <td className="px-1 py-1.5">
                        <input value={claimDraft.partFee} onChange={(e) => updateClaimDraftField("partFee", e.target.value)} inputMode="decimal" className="w-full rounded border border-white/15 bg-slate-950 px-2 py-1 text-white focus:outline-none focus:border-blue-500" placeholder="$" />
                      </td>
                      <td className="px-1 py-1.5">
                        <input value={claimDraft.diagnoseFee} onChange={(e) => updateClaimDraftField("diagnoseFee", e.target.value)} inputMode="decimal" className="w-full rounded border border-white/15 bg-slate-950 px-2 py-1 text-white focus:outline-none focus:border-blue-500" placeholder="$" />
                      </td>
                      <td className="px-1 py-1.5">
                        <input value={claimDraft.shippingFee} onChange={(e) => updateClaimDraftField("shippingFee", e.target.value)} inputMode="decimal" className="w-full rounded border border-white/15 bg-slate-950 px-2 py-1 text-white focus:outline-none focus:border-blue-500" placeholder="$" />
                      </td>
                      <td className="px-1 py-1.5">
                        <input value={claimDraft.extraMileFee} onChange={(e) => updateClaimDraftField("extraMileFee", e.target.value)} inputMode="decimal" className="w-full rounded border border-white/15 bg-slate-950 px-2 py-1 text-white focus:outline-none focus:border-blue-500" placeholder="$" />
                      </td>
                      <td className="px-1 py-1.5">
                        <input value={claimDraft.otherFee} onChange={(e) => updateClaimDraftField("otherFee", e.target.value)} inputMode="decimal" className="w-full rounded border border-white/15 bg-slate-950 px-2 py-1 text-white focus:outline-none focus:border-blue-500" placeholder="$" />
                      </td>
                      <td className="px-1 py-1.5">
                        <input value={claimDraft.taxFee} onChange={(e) => updateClaimDraftField("taxFee", e.target.value)} inputMode="decimal" className="w-full rounded border border-white/15 bg-slate-950 px-2 py-1 text-white focus:outline-none focus:border-blue-500" placeholder="$" />
                      </td>
                      <td className="px-1 py-1.5">
                        <input value={claimDraft.totalFee} onChange={(e) => updateClaimDraftField("totalFee", e.target.value)} inputMode="decimal" className="w-full rounded border border-white/15 bg-slate-950 px-2 py-1 text-white focus:outline-none focus:border-blue-500" placeholder="$" />
                      </td>
                      <td className="px-1 py-1.5">
                        <select
                          value={claimDraft.paymentMethod}
                          onChange={(e) => updateClaimDraftField("paymentMethod", e.target.value)}
                          className="w-full rounded border border-white/15 bg-slate-950 px-2 py-1 text-white focus:outline-none focus:border-blue-500"
                        >
                          <option value="">Payment Method</option>
                          {PAYMENT_METHODS.map((m) => (
                            <option key={m} value={m}>{m}</option>
                          ))}
                        </select>
                      </td>
                      <td className="px-1 py-1.5">
                        <input value={claimDraft.mileage} onChange={(e) => updateClaimDraftField("mileage", e.target.value)} inputMode="decimal" className="w-full rounded border border-white/15 bg-slate-950 px-2 py-1 text-white focus:outline-none focus:border-blue-500" placeholder="Mileage" />
                      </td>
                      <td className="px-2 py-1.5 whitespace-nowrap align-middle" rowSpan={2}>
                        <button
                          type="button"
                          onClick={saveClaimDraft}
                          className="rounded border border-blue-400/40 bg-blue-600/30 px-3 py-1 text-xs font-semibold text-blue-200 hover:bg-blue-600/50 transition"
                        >
                          {editingClaimId ? "Update" : "Add"}
                        </button>
                        {editingClaimId ? (
                          <button type="button" onClick={clearClaimDraft} className="ml-1 rounded border border-white/15 bg-slate-800 px-3 py-1 text-xs font-semibold text-slate-300 hover:bg-slate-700 transition">
                            Cancel
                          </button>
                        ) : null}
                      </td>
                    </tr>
                    <tr className="bg-slate-900/40 align-top border-b border-white/10">
                      <td className="px-1 py-1.5">
                        <input type="date" value={claimDraft.claimDate} onChange={(e) => updateClaimDraftField("claimDate", e.target.value)} className="w-full rounded border border-white/15 bg-slate-950 px-2 py-1 text-white focus:outline-none focus:border-blue-500" />
                      </td>
                      <td className="px-1 py-1.5">
                        <select
                          value={claimDraft.claimStatus}
                          onChange={(e) => updateClaimDraftField("claimStatus", e.target.value)}
                          className="w-full rounded border border-white/15 bg-slate-950 px-2 py-1 text-white focus:outline-none focus:border-blue-500"
                        >
                          <option value="">Claim Status</option>
                          {CLAIM_STATUSES.map((s) => (
                            <option key={s} value={s}>{s}</option>
                          ))}
                        </select>
                      </td>
                      <td className="px-1 py-1.5">
                        <input value={claimDraft.ccLast4} onChange={(e) => updateClaimDraftField("ccLast4", e.target.value)} maxLength={4} inputMode="numeric" className="w-full rounded border border-white/15 bg-slate-950 px-2 py-1 text-white focus:outline-none focus:border-blue-500" placeholder="CC # (Last 4)" />
                      </td>
                      {/* Approved (App.) fees — duplicated bindings until distinct fields land. */}
                      {([
                        "laborFee","partFee","diagnoseFee","shippingFee",
                        "extraMileFee","otherFee","taxFee","totalFee",
                      ] as const).map((key) => (
                        <td key={key} className="px-1 py-1.5">
                          <input value={claimDraft[key]} onChange={(e) => updateClaimDraftField(key, e.target.value)} inputMode="decimal" className="w-full rounded border border-white/10 bg-slate-950/60 px-2 py-1 text-slate-300 focus:outline-none focus:border-blue-500" placeholder="App." />
                        </td>
                      ))}
                      <td className="px-1 py-1.5">
                        <input value={claimDraft.note} onChange={(e) => updateClaimDraftField("note", e.target.value)} className="w-full rounded border border-white/15 bg-slate-950 px-2 py-1 text-white focus:outline-none focus:border-blue-500" placeholder="Note" />
                      </td>
                    </tr>

                    {claimRows.length === 0 ? (
                      <tr>
                        <td colSpan={15} className="px-3 py-6 text-center text-slate-500">
                          No claim transactions yet. Fill the row above and click Add.
                        </td>
                      </tr>
                    ) : (
                      claimRows.map((row, idx) => (
                        <React.Fragment key={row.id}>
                          {/* Row A — Submitted: Claim To, Visit Log, Claim #, fees, Payment, Mileage */}
                          <tr className="bg-slate-900/60 align-top">
                            <td className="px-2 py-1.5 text-slate-400 font-semibold w-10" rowSpan={2}>C{idx + 1}</td>
                            <td className="px-1 py-1.5">
                              <select
                                value={row.claimTo}
                                onChange={(e) => updateClaimRow(row.id, "claimTo", e.target.value)}
                                className="w-full rounded border border-white/15 bg-slate-950 px-2 py-1 text-white focus:outline-none focus:border-blue-500"
                              >
                                <option value="">— Claim To —</option>
                                {CLAIM_TOS.map((c) => (
                                  <option key={c} value={c}>{c}</option>
                                ))}
                              </select>
                            </td>
                            <td className="px-1 py-1.5">
                              <select
                                value={row.visitLogId}
                                onChange={(e) => updateClaimRow(row.id, "visitLogId", e.target.value)}
                                className="w-full rounded border border-white/15 bg-slate-950 px-2 py-1 text-white focus:outline-none focus:border-blue-500"
                              >
                                <option value="">Visit Log ID</option>
                                {visitLogEntries.map((v) => (
                                  <option key={v.id} value={v.visitNo}>{v.visitNo}</option>
                                ))}
                              </select>
                            </td>
                            <td className="px-1 py-1.5">
                              <input
                                value={row.claimNo}
                                onChange={(e) => updateClaimRow(row.id, "claimNo", e.target.value)}
                                className="w-full rounded border border-white/15 bg-slate-950 px-2 py-1 text-white focus:outline-none focus:border-blue-500"
                                placeholder="Claim #"
                              />
                            </td>
                            <td className="px-1 py-1.5">
                              <input
                                value={row.laborFee}
                                onChange={(e) => updateClaimRow(row.id, "laborFee", e.target.value)}
                                inputMode="decimal"
                                className="w-full rounded border border-white/15 bg-slate-950 px-2 py-1 text-white focus:outline-none focus:border-blue-500"
                                placeholder="$"
                              />
                            </td>
                            <td className="px-1 py-1.5">
                              <input
                                value={row.partFee}
                                onChange={(e) => updateClaimRow(row.id, "partFee", e.target.value)}
                                inputMode="decimal"
                                className="w-full rounded border border-white/15 bg-slate-950 px-2 py-1 text-white focus:outline-none focus:border-blue-500"
                                placeholder="$"
                              />
                            </td>
                            <td className="px-1 py-1.5">
                              <input
                                value={row.diagnoseFee}
                                onChange={(e) => updateClaimRow(row.id, "diagnoseFee", e.target.value)}
                                inputMode="decimal"
                                className="w-full rounded border border-white/15 bg-slate-950 px-2 py-1 text-white focus:outline-none focus:border-blue-500"
                                placeholder="$"
                              />
                            </td>
                            <td className="px-1 py-1.5">
                              <input
                                value={row.shippingFee}
                                onChange={(e) => updateClaimRow(row.id, "shippingFee", e.target.value)}
                                inputMode="decimal"
                                className="w-full rounded border border-white/15 bg-slate-950 px-2 py-1 text-white focus:outline-none focus:border-blue-500"
                                placeholder="$"
                              />
                            </td>
                            <td className="px-1 py-1.5">
                              <input
                                value={row.extraMileFee}
                                onChange={(e) => updateClaimRow(row.id, "extraMileFee", e.target.value)}
                                inputMode="decimal"
                                className="w-full rounded border border-white/15 bg-slate-950 px-2 py-1 text-white focus:outline-none focus:border-blue-500"
                                placeholder="$"
                              />
                            </td>
                            <td className="px-1 py-1.5">
                              <input
                                value={row.otherFee}
                                onChange={(e) => updateClaimRow(row.id, "otherFee", e.target.value)}
                                inputMode="decimal"
                                className="w-full rounded border border-white/15 bg-slate-950 px-2 py-1 text-white focus:outline-none focus:border-blue-500"
                                placeholder="$"
                              />
                            </td>
                            <td className="px-1 py-1.5">
                              <input
                                value={row.taxFee}
                                onChange={(e) => updateClaimRow(row.id, "taxFee", e.target.value)}
                                inputMode="decimal"
                                className="w-full rounded border border-white/15 bg-slate-950 px-2 py-1 text-white focus:outline-none focus:border-blue-500"
                                placeholder="$"
                              />
                            </td>
                            <td className="px-1 py-1.5">
                              <input
                                value={row.totalFee}
                                onChange={(e) => updateClaimRow(row.id, "totalFee", e.target.value)}
                                inputMode="decimal"
                                className="w-full rounded border border-white/15 bg-slate-950 px-2 py-1 text-white focus:outline-none focus:border-blue-500"
                                placeholder="$"
                              />
                            </td>
                            <td className="px-1 py-1.5">
                              <select
                                value={row.paymentMethod}
                                onChange={(e) => updateClaimRow(row.id, "paymentMethod", e.target.value)}
                                className="w-full rounded border border-white/15 bg-slate-950 px-2 py-1 text-white focus:outline-none focus:border-blue-500"
                              >
                                <option value="">Payment Method</option>
                                {PAYMENT_METHODS.map((m) => (
                                  <option key={m} value={m}>{m}</option>
                                ))}
                              </select>
                            </td>
                            <td className="px-1 py-1.5">
                              <input
                                value={row.mileage}
                                onChange={(e) => updateClaimRow(row.id, "mileage", e.target.value)}
                                inputMode="decimal"
                                className="w-full rounded border border-white/15 bg-slate-950 px-2 py-1 text-white focus:outline-none focus:border-blue-500"
                                placeholder="Mileage"
                              />
                            </td>
                            <td className="px-2 py-1.5 whitespace-nowrap align-middle" rowSpan={2}>
                              <div className="flex flex-col gap-1">
                                <button
                                  type="button"
                                  onClick={() => loadClaimForEdit(row)}
                                  className="rounded border border-white/15 bg-slate-800 px-2 py-1 text-[10px] font-semibold text-slate-200 hover:bg-slate-700 transition"
                                  title="Edit this claim row"
                                >
                                  Edit
                                </button>
                                <button
                                  type="button"
                                  onClick={() => deleteClaimRow(row.id)}
                                  className="rounded border border-rose-400/30 bg-rose-500/10 px-2 py-1 text-[10px] font-semibold text-rose-300 hover:bg-rose-500/20 transition"
                                >
                                  Delete
                                </button>
                              </div>
                            </td>
                          </tr>
                          {/* Row B — Approved: Claim Date, Claim Status, CC#, App fees, Note */}
                          <tr className="bg-slate-900/40 align-top border-b border-white/10">
                            <td className="px-1 py-1.5">
                              <input
                                type="date"
                                value={row.claimDate}
                                onChange={(e) => updateClaimRow(row.id, "claimDate", e.target.value)}
                                className="w-full rounded border border-white/15 bg-slate-950 px-2 py-1 text-white focus:outline-none focus:border-blue-500"
                              />
                            </td>
                            <td className="px-1 py-1.5">
                              <select
                                value={row.claimStatus}
                                onChange={(e) => updateClaimRow(row.id, "claimStatus", e.target.value)}
                                className="w-full rounded border border-white/15 bg-slate-950 px-2 py-1 text-white focus:outline-none focus:border-blue-500"
                              >
                                <option value="">Claim Status</option>
                                {CLAIM_STATUSES.map((s) => (
                                  <option key={s} value={s}>{s}</option>
                                ))}
                              </select>
                            </td>
                            <td className="px-1 py-1.5">
                              <input
                                value={row.ccLast4}
                                onChange={(e) => updateClaimRow(row.id, "ccLast4", e.target.value)}
                                maxLength={4}
                                inputMode="numeric"
                                className="w-full rounded border border-white/15 bg-slate-950 px-2 py-1 text-white focus:outline-none focus:border-blue-500"
                                placeholder="CC # (Last 4)"
                              />
                            </td>
                            {/* Approved fees — visually de-emphasized (lighter bg) since they
                                shadow the submitted fees above. Distinct keys land later. */}
                            {([
                              "laborFee","partFee","diagnoseFee","shippingFee",
                              "extraMileFee","otherFee","taxFee","totalFee",
                            ] as const).map((key) => (
                              <td key={key} className="px-1 py-1.5">
                                <input
                                  value={row[key]}
                                  onChange={(e) => updateClaimRow(row.id, key, e.target.value)}
                                  inputMode="decimal"
                                  className="w-full rounded border border-white/10 bg-slate-950/60 px-2 py-1 text-slate-300 focus:outline-none focus:border-blue-500"
                                  placeholder="App."
                                />
                              </td>
                            ))}
                            <td className="px-1 py-1.5">
                              <input
                                value={row.note}
                                onChange={(e) => updateClaimRow(row.id, "note", e.target.value)}
                                className="w-full rounded border border-white/15 bg-slate-950 px-2 py-1 text-white focus:outline-none focus:border-blue-500"
                                placeholder="Note"
                              />
                            </td>
                          </tr>
                        </React.Fragment>
                      ))
                    )}
                  </tbody>
                </table>
              </div>
            </div>
            )}

            {/* Part List Modal */}
            {isPartListModalOpen ? (
              <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/80 px-4 py-6 backdrop-blur-sm">
                <div className="max-h-[90vh] w-full max-w-3xl overflow-y-auto rounded-2xl border border-white/15 bg-slate-900 p-5 text-white shadow-2xl">
                  <div className="flex flex-wrap items-start justify-between gap-3 border-b border-white/10 pb-4">
                    <div>
                      <p className="text-xs font-semibold uppercase tracking-[0.16em] text-slate-400">Part Transaction Log</p>
                      <h3 className="text-xl font-bold text-white">Select a part to view details</h3>
                      <p className="text-sm text-slate-400 mt-1">{partRows.length} part{partRows.length === 1 ? '' : 's'} recorded</p>
                    </div>
                    <button
                      type="button"
                      onClick={() => setIsPartListModalOpen(false)}
                      className="rounded-md border border-white/15 bg-slate-950/90 px-3 py-2 text-sm font-semibold text-slate-200 transition hover:border-slate-200/40"
                    >
                      Close
                    </button>
                  </div>

                  {/* Part List */}
                  <div className="mt-4 space-y-3">
                    {partRows.length === 0 ? (
                      <div className="px-4 py-8 text-center text-slate-400">
                        No parts recorded yet.
                      </div>
                    ) : (
                      partRows.map((part) => (
                        <div 
                          key={part.id} 
                          className="border border-white/10 rounded-lg bg-slate-900/50 hover:bg-slate-900/70 transition cursor-pointer"
                          onClick={() => {
                            setIsPartListModalOpen(false);
                            loadPartForView(part);
                          }}
                        >
                          <div className="px-4 py-3">
                            <div className="flex items-start justify-between gap-3">
                              <div className="flex-1">
                                <div className="flex items-center gap-2 mb-2">
                                  <h4 className={`text-base font-semibold ${part.status ? partStatusTextClass(part.status) : "text-white"}`}>{part.partNo}</h4>
                                  {part.status ? (
                                    <span className="rounded border border-white/15 bg-white/5 px-2 py-0.5 text-xs font-semibold text-slate-300">
                                      {part.status}
                                    </span>
                                  ) : null}
                                </div>
                                <div className="grid grid-cols-2 gap-x-4 gap-y-1 text-sm text-slate-300">
                                  <div><span className="text-slate-400">Distributor:</span> {part.partDist || '—'}</div>
                                  <div><span className="text-slate-400">Description:</span> {part.partDesc || '—'}</div>
                                  <div><span className="text-slate-400">Visit ID:</span> {part.visitId || '—'}</div>
                                  <div><span className="text-slate-400">Quantity:</span> {part.quantity || '—'}</div>
                                  {part.poNo ? (
                                    <div><span className="text-slate-400">PO No:</span> {part.poNo}</div>
                                  ) : null}
                                  {part.orderNo ? (
                                    <div><span className="text-slate-400">Order #:</span> {part.orderNo}</div>
                                  ) : null}
                                </div>
                              </div>
                              <button
                                type="button"
                                className="rounded border border-blue-400/40 bg-blue-600/20 px-3 py-1.5 text-xs font-semibold text-blue-200 transition hover:bg-blue-600/30"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  setIsPartListModalOpen(false);
                                  loadPartForView(part);
                                }}
                              >
                                View Details
                              </button>
                            </div>
                          </div>
                        </div>
                      ))
                    )}
                  </div>

                  {/* Deleted parts — same audit trail deletePartRow already
                      writes on every delete, just surfaced here so a removed
                      part (and who removed it) doesn't just vanish. */}
                  {deletedPartAuditEntries.length > 0 && (
                    <div className="mt-6 border-t border-white/10 pt-4">
                      <p className="text-xs font-semibold uppercase tracking-[0.16em] text-slate-400">
                        Deleted Parts
                      </p>
                      <p className="text-sm text-slate-400 mt-1 mb-3">
                        {deletedPartAuditEntries.length} deleted part{deletedPartAuditEntries.length === 1 ? '' : 's'}
                      </p>
                      <div className="space-y-3">
                        {deletedPartAuditEntries.map((entry) => {
                          const expanded = expandedDeletedPartLogId === entry.id;
                          const partNo = snapshotField(entry.before, "Part No") || "(no part #)";
                          const partDesc = snapshotField(entry.before, "Part Desc");
                          return (
                            <div key={entry.id} className="border border-red-500/20 rounded-lg bg-red-950/10">
                              <div className="px-4 py-3">
                                <div className="flex items-start justify-between gap-3">
                                  <div className="flex-1">
                                    <div className="flex items-center gap-2 mb-1">
                                      <h4 className="text-base font-semibold text-slate-400 line-through decoration-2">{partNo}</h4>
                                      <span className="rounded border border-red-400/30 bg-red-500/10 px-2 py-0.5 text-xs font-semibold text-red-300">
                                        Deleted
                                      </span>
                                    </div>
                                    {partDesc ? <div className="text-sm text-slate-400 mb-1">{partDesc}</div> : null}
                                    <div className="text-xs text-slate-500">
                                      Deleted by <span className="text-slate-300">{entry.by}</span> on {new Date(entry.timestamp).toLocaleString()}
                                    </div>
                                  </div>
                                  <button
                                    type="button"
                                    className="rounded border border-white/15 bg-white/5 px-3 py-1.5 text-xs font-semibold text-slate-300 transition hover:bg-white/10"
                                    onClick={() => setExpandedDeletedPartLogId(expanded ? null : entry.id)}
                                  >
                                    {expanded ? "Hide Snapshot" : "View Snapshot"}
                                  </button>
                                </div>
                                {expanded && (
                                  <div className="mt-3 border-t border-white/10 pt-3">
                                    <div className="text-xs text-slate-400 font-semibold mb-2">
                                      Full record at time of deletion
                                    </div>
                                    {renderVisitSummary(entry.before)}
                                  </div>
                                )}
                              </div>
                            </div>
                          );
                        })}
                      </div>
                    </div>
                  )}
                </div>
              </div>
            ) : null}

            {/* Part Details Modal */}
            {viewingPartEntry ? (
              <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/80 px-4 py-6 backdrop-blur-sm">
                <div className="max-h-[90vh] w-full max-w-4xl overflow-y-auto rounded-2xl border border-white/15 bg-slate-900 p-5 text-white shadow-2xl">
                  <div className="flex flex-wrap items-start justify-between gap-3 border-b border-white/10 pb-4">
                    <div>
                      <p className="text-xs font-semibold uppercase tracking-[0.16em] text-slate-400">Part Details</p>
                      <h3 className="flex items-center gap-2 text-xl font-bold">
                        <span className={viewingPartEntry.status ? partStatusTextClass(viewingPartEntry.status) : "text-white"}>
                          {viewingPartEntry.partNo}
                        </span>
                        {viewingPartEntry.status ? (
                          <span className="rounded border border-white/15 bg-white/5 px-2 py-0.5 text-xs font-semibold text-slate-300">
                            {viewingPartEntry.status}
                          </span>
                        ) : (
                          <span className="text-sm font-normal text-slate-400">No status</span>
                        )}
                      </h3>
                      <p className="text-sm text-slate-400 mt-1">Added {new Date(viewingPartEntry.id).toLocaleString()} by {viewingPartEntry.createdBy}</p>
                    </div>
                    <button
                      type="button"
                      onClick={closePartView}
                      className="rounded-md border border-white/15 bg-slate-950/90 px-3 py-2 text-sm font-semibold text-slate-200 transition hover:border-slate-200/40"
                    >
                      Close
                    </button>
                  </div>

                  {/* Part Information */}
                  <div className="mt-4">
                    <div className="mb-2 text-xs font-semibold uppercase tracking-wider text-slate-400">Part Information</div>
                    <div className="grid gap-3 md:grid-cols-3 text-sm text-slate-200">
                      <div className="rounded-lg border border-white/10 bg-slate-950/70 px-3 py-2">
                        <span className="font-semibold text-slate-400">Part No:</span>{" "}
                        <span className={viewingPartEntry.status ? `font-semibold ${partStatusTextClass(viewingPartEntry.status)}` : undefined}>
                          {viewingPartEntry.partNo || "—"}
                        </span>
                      </div>
                      <div className="rounded-lg border border-white/10 bg-slate-950/70 px-3 py-2"><span className="font-semibold text-slate-400">Distributor:</span> {viewingPartEntry.partDist || "—"}</div>
                      <div className="rounded-lg border border-white/10 bg-slate-950/70 px-3 py-2"><span className="font-semibold text-slate-400">Description:</span> {viewingPartEntry.partDesc || "—"}</div>
                      <div className="rounded-lg border border-white/10 bg-slate-950/70 px-3 py-2"><span className="font-semibold text-slate-400">Status:</span> {viewingPartEntry.status || "—"}</div>
                      <div className="rounded-lg border border-white/10 bg-slate-950/70 px-3 py-2"><span className="font-semibold text-slate-400">Visit ID:</span> {viewingPartEntry.visitId || "—"}</div>
                      <div className="rounded-lg border border-white/10 bg-slate-950/70 px-3 py-2"><span className="font-semibold text-slate-400">Quantity:</span> {viewingPartEntry.quantity || "—"}</div>
                    </div>
                  </div>

                  {/* Pricing Information */}
                  {(viewingPartEntry.partPrice || viewingPartEntry.coreValue || viewingPartEntry.shipCost || viewingPartEntry.markup) ? (
                    <div className="mt-4">
                      <div className="mb-2 text-xs font-semibold uppercase tracking-wider text-green-300">Pricing Information</div>
                      <div className="grid gap-3 md:grid-cols-4 text-sm text-slate-200">
                        {viewingPartEntry.partPrice ? (
                          <div className="rounded-lg border border-green-500/20 bg-green-500/5 px-3 py-2"><span className="font-semibold text-slate-400">Part Price:</span> ${viewingPartEntry.partPrice}</div>
                        ) : null}
                        {viewingPartEntry.coreValue ? (
                          <div className="rounded-lg border border-green-500/20 bg-green-500/5 px-3 py-2"><span className="font-semibold text-slate-400">Core Value:</span> ${viewingPartEntry.coreValue}</div>
                        ) : null}
                        {viewingPartEntry.shipCost ? (
                          <div className="rounded-lg border border-green-500/20 bg-green-500/5 px-3 py-2"><span className="font-semibold text-slate-400">Ship Cost:</span> ${viewingPartEntry.shipCost}</div>
                        ) : null}
                        {viewingPartEntry.markup ? (
                          <div className="rounded-lg border border-green-500/20 bg-green-500/5 px-3 py-2"><span className="font-semibold text-slate-400">Markup:</span> {viewingPartEntry.markup}%</div>
                        ) : null}
                        {partMarkupTotalText(viewingPartEntry) ? (
                          <div className="rounded-lg border border-green-500/20 bg-green-500/5 px-3 py-2"><span className="font-semibold text-slate-400">Total:</span> ${partMarkupTotalText(viewingPartEntry)}</div>
                        ) : null}
                      </div>
                    </div>
                  ) : null}

                  {/* Order & Tracking Information */}
                  {(viewingPartEntry.poNo || viewingPartEntry.orderNo || viewingPartEntry.invoiceNo || viewingPartEntry.inTracking) ? (
                    <div className="mt-4">
                      <div className="mb-2 text-xs font-semibold uppercase tracking-wider text-blue-300">Order & Tracking</div>
                      <div className="grid gap-3 md:grid-cols-3 text-sm text-slate-200">
                        {viewingPartEntry.poNo ? (
                          <div className="rounded-lg border border-blue-500/20 bg-blue-500/5 px-3 py-2"><span className="font-semibold text-slate-400">PO No:</span> {viewingPartEntry.poNo}</div>
                        ) : null}
                        {viewingPartEntry.poDate ? (
                          <div className="rounded-lg border border-blue-500/20 bg-blue-500/5 px-3 py-2"><span className="font-semibold text-slate-400">PO Date:</span> {viewingPartEntry.poDate}</div>
                        ) : null}
                        {viewingPartEntry.orderNo ? (
                          <div className="rounded-lg border border-blue-500/20 bg-blue-500/5 px-3 py-2"><span className="font-semibold text-slate-400">Order #:</span> {viewingPartEntry.orderNo}</div>
                        ) : null}
                        {viewingPartEntry.invoiceNo ? (
                          <div className="rounded-lg border border-blue-500/20 bg-blue-500/5 px-3 py-2"><span className="font-semibold text-slate-400">Invoice No:</span> {viewingPartEntry.invoiceNo}</div>
                        ) : null}
                        {viewingPartEntry.invoiceDate ? (
                          <div className="rounded-lg border border-blue-500/20 bg-blue-500/5 px-3 py-2"><span className="font-semibold text-slate-400">Invoice Date:</span> {viewingPartEntry.invoiceDate}</div>
                        ) : null}
                        {viewingPartEntry.eta ? (
                          <div className="rounded-lg border border-blue-500/20 bg-blue-500/5 px-3 py-2"><span className="font-semibold text-slate-400">ETA:</span> {viewingPartEntry.eta}</div>
                        ) : null}
                        {viewingPartEntry.inTracking ? (
                          <div className="rounded-lg border border-blue-500/20 bg-blue-500/5 px-3 py-2"><span className="font-semibold text-slate-400">In Tracking:</span> {viewingPartEntry.inTracking}</div>
                        ) : null}
                      </div>
                    </div>
                  ) : null}

                  {/* Return & Credit Information */}
                  {(viewingPartEntry.raNo || viewingPartEntry.outTracking || viewingPartEntry.creditNo) ? (
                    <div className="mt-4">
                      <div className="mb-2 text-xs font-semibold uppercase tracking-wider text-amber-300">Return & Credit</div>
                      <div className="grid gap-3 md:grid-cols-3 text-sm text-slate-200">
                        {viewingPartEntry.raNo ? (
                          <div className="rounded-lg border border-amber-500/20 bg-amber-500/5 px-3 py-2"><span className="font-semibold text-slate-400">RA #:</span> {viewingPartEntry.raNo}</div>
                        ) : null}
                        {viewingPartEntry.raDate ? (
                          <div className="rounded-lg border border-amber-500/20 bg-amber-500/5 px-3 py-2"><span className="font-semibold text-slate-400">RA Date:</span> {viewingPartEntry.raDate}</div>
                        ) : null}
                        {viewingPartEntry.outTracking ? (
                          <div className="rounded-lg border border-amber-500/20 bg-amber-500/5 px-3 py-2"><span className="font-semibold text-slate-400">Out Tracking:</span> {viewingPartEntry.outTracking}</div>
                        ) : null}
                        {viewingPartEntry.creditNo ? (
                          <div className="rounded-lg border border-amber-500/20 bg-amber-500/5 px-3 py-2"><span className="font-semibold text-slate-400">Credit #:</span> {viewingPartEntry.creditNo}</div>
                        ) : null}
                      </div>
                    </div>
                  ) : null}

                  {/* Additional Notes */}
                  {(viewingPartEntry.note || viewingPartEntry.claimTo) ? (
                    <div className="mt-4">
                      <div className="mb-2 text-xs font-semibold uppercase tracking-wider text-slate-400">Additional Information</div>
                      <div className="space-y-3 text-sm text-slate-200">
                        {viewingPartEntry.note ? (
                          <div className="rounded-lg border border-white/10 bg-slate-950/70 px-3 py-2"><span className="font-semibold text-slate-400">Note:</span> {viewingPartEntry.note}</div>
                        ) : null}
                        {viewingPartEntry.claimTo ? (
                          <div className="rounded-lg border border-white/10 bg-slate-950/70 px-3 py-2"><span className="font-semibold text-slate-400">Claim To:</span> {viewingPartEntry.claimTo}</div>
                        ) : null}
                        <div className="grid grid-cols-2 gap-3">
                          <div className="rounded-lg border border-white/10 bg-slate-950/70 px-3 py-2">
                            <span className="font-semibold text-slate-400">Hold:</span> {viewingPartEntry.hold === "Hold" ? <span className="ml-2 rounded bg-amber-500/20 px-2 py-0.5 text-amber-300">Hold</span> : "No"}
                          </div>
                          <div className="rounded-lg border border-white/10 bg-slate-950/70 px-3 py-2">
                            <span className="font-semibold text-slate-400">Cx Paid:</span> {viewingPartEntry.cxPaid === "Paid" ? <span className="ml-2 rounded bg-green-500/20 px-2 py-0.5 text-green-300">Paid</span> : "No"}
                          </div>
                        </div>
                      </div>
                    </div>
                  ) : null}

                  {/* Change Log for this specific part */}
                  <div className="mt-6 rounded-lg border border-white/10 bg-slate-900/50 p-4">
                    <div className="flex flex-wrap items-center justify-between gap-2 border-b border-white/10 pb-3">
                      <div>
                        <div className="text-xs font-semibold uppercase tracking-[0.12em] text-slate-400">Change Log</div>
                        <div className="text-sm text-slate-300">Changes for this part only</div>
                      </div>
                      <div className="text-xs font-semibold text-blue-300">
                        {partAuditEntries.filter(e => e.after.includes(viewingPartEntry.partNo)).length} change{partAuditEntries.filter(e => e.after.includes(viewingPartEntry.partNo)).length === 1 ? "" : "s"} logged
                      </div>
                    </div>
                    <div className="mt-4 space-y-3">
                      {partAuditEntries.filter(e => e.after.includes(viewingPartEntry.partNo) || e.before.includes(viewingPartEntry.partNo)).length === 0 ? (
                        <div className="px-4 py-8 text-center text-slate-400">
                          No tracked changes yet.
                        </div>
                      ) : (
                        partAuditEntries.filter(e => e.after.includes(viewingPartEntry.partNo) || e.before.includes(viewingPartEntry.partNo)).map((entry) => (
                          <div key={entry.id} className="border border-white/10 rounded-lg bg-slate-900/30 hover:bg-slate-900/50 transition">
                            <div className="grid grid-cols-4 gap-3 px-4 py-3 border-b border-white/10 bg-blue-900/20">
                              <div>
                                <div className="text-xs text-blue-300 font-semibold mb-1">Time</div>
                                <div className="text-sm text-slate-300">{new Date(entry.timestamp).toLocaleString()}</div>
                              </div>
                              <div>
                                <div className="text-xs text-blue-300 font-semibold mb-1">Changed By</div>
                                <div className="text-sm text-slate-300 break-words">{entry.by}</div>
                              </div>
                              <div>
                                <div className="text-xs text-blue-300 font-semibold mb-1">Action</div>
                                <div className="text-sm text-slate-300">{entry.action}</div>
                              </div>
                              <div>
                                <div className="text-xs text-blue-300 font-semibold mb-1">Field</div>
                                <div className="text-sm text-slate-300">{entry.field}</div>
                              </div>
                            </div>
                            <div className="grid grid-cols-2 gap-0">
                              <div className="px-4 py-3 border-r border-white/10">
                                <div className="text-xs text-slate-400 font-semibold mb-2">BEFORE</div>
                                <div className="text-sm text-slate-400">{renderVisitSummary(entry.before)}</div>
                              </div>
                              <div className="px-4 py-3">
                                <div className="text-xs text-green-400 font-semibold mb-2">AFTER</div>
                                <div className="text-sm text-slate-200">{renderVisitSummary(entry.after, entry.before)}</div>
                              </div>
                            </div>
                          </div>
                        ))
                      )}
                    </div>
                  </div>
                </div>
              </div>
            ) : null}

            {/* Alert Message Input */}
            <div>
              <h4 className="font-semibold text-slate-300 mb-4">Alert Message</h4>
              <div className="flex gap-2">
                <textarea
                  placeholder="Type an alert message that will display at the top..."
                  className="flex-1 bg-slate-900 border border-white/10 rounded px-3 py-2 text-sm text-white placeholder-slate-500 focus:outline-none focus:border-amber-500"
                  rows={3}
                  value={newAlertMessage}
                  onChange={(e) => setNewAlertMessage(e.target.value)}
                />
                <button
                  onClick={addAlertMessage}
                  className="bg-amber-600 hover:bg-amber-700 text-white font-semibold py-2 px-4 rounded text-sm transition"
                >
                  Add
                </button>
              </div>
              <div className="flex items-center gap-5 mt-3">
                <label className="flex items-center gap-2 text-sm text-slate-300 cursor-pointer select-none">
                  <input
                    type="checkbox"
                    checked={newAlertShowInternal}
                    onChange={(e) => setNewAlertShowInternal(e.target.checked)}
                    className="accent-amber-500"
                  />
                  Show internally (top of this ticket page)
                </label>
                <label className="flex items-center gap-2 text-sm text-slate-300 cursor-pointer select-none">
                  <input
                    type="checkbox"
                    checked={newAlertMobilePopup}
                    onChange={(e) => setNewAlertMobilePopup(e.target.checked)}
                    className="accent-amber-500"
                  />
                  Send as popup to technician on mobile
                </label>
              </div>
            </div>
          </div>
        )}

        </div>
      </main>

      {/* Share Ticket via Internal Messenger Modal (root-level so it's
          available regardless of which tab is active) */}
      {isShareModalOpen ? (
        <div className="fixed inset-0 z-[100] flex items-center justify-center bg-slate-950/80 px-4 py-6 backdrop-blur-sm">
          <div className="w-full max-w-sm rounded-2xl border border-white/15 bg-slate-900 p-5 text-white shadow-2xl">
            <div className="flex items-start justify-between gap-3 border-b border-white/10 pb-3 mb-3">
              <div>
                <p className="text-xs font-semibold uppercase tracking-[0.16em] text-emerald-300">Internal Messenger</p>
                <h3 className="text-lg font-bold">Send Ticket #{ticketNo}</h3>
              </div>
              <button
                type="button"
                onClick={() => { setIsShareModalOpen(false); setShareQuery(""); setShareMessage(""); setShareError(null); }}
                className="rounded border border-white/15 bg-slate-950 px-2 py-1 text-xs text-slate-300 hover:border-slate-200/40"
              >
                Close
              </button>
            </div>

            <label className="block text-[10px] font-semibold uppercase tracking-wider text-slate-400 mb-1">Recipient name</label>
            <input
              autoFocus
              type="text"
              value={shareQuery}
              onChange={(e) => { setShareQuery(e.target.value); setShareError(null); }}
              onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); handleShareSubmit(); } }}
              placeholder="Enter teammate name…"
              className="w-full rounded border border-white/15 bg-slate-950 px-3 py-2 text-sm focus:outline-none focus:border-emerald-500"
            />

            {shareQuery.trim() && filteredShareContacts.length > 0 ? (
              <div className="mt-2 max-h-40 overflow-y-auto rounded border border-white/10 bg-slate-950/60">
                {filteredShareContacts.map((c) => (
                  <button
                    key={c.id}
                    type="button"
                    onClick={() => setShareQuery(c.display_name || c.email || "")}
                    className="w-full flex items-center justify-between gap-3 px-3 py-1.5 text-left text-xs hover:bg-emerald-500/10 transition"
                  >
                    <span className="truncate">
                      <span className="font-semibold text-slate-200">{c.display_name || c.email}</span>
                      <span className="text-slate-500 ml-2 text-[10px]">{c.role || ""}</span>
                    </span>
                  </button>
                ))}
              </div>
            ) : null}

            {shareError ? (
              <div className="mt-3 rounded border border-rose-400/30 bg-rose-500/10 px-3 py-2 text-xs text-rose-200">{shareError}</div>
            ) : null}

            <label className="block mt-3 text-[10px] font-semibold uppercase tracking-wider text-slate-400 mb-1">Message (optional)</label>
            <textarea
              value={shareMessage}
              onChange={(e) => setShareMessage(e.target.value)}
              placeholder="Add a note to send with the ticket…"
              rows={3}
              className="w-full rounded border border-white/15 bg-slate-950 px-3 py-2 text-sm focus:outline-none focus:border-emerald-500 resize-y"
            />
            <div className="mt-1 text-[10px] text-slate-500">
              {shareMessage.trim()
                ? `Recipient will see your note followed by #${ticketNo}.`
                : `Recipient will see just #${ticketNo} (clickable).`}
            </div>

            <button
              type="button"
              onClick={handleShareSubmit}
              disabled={shareSending || !shareQuery.trim()}
              className="mt-4 w-full inline-flex items-center justify-center gap-2 rounded-md border border-emerald-400/40 bg-emerald-500/20 px-3 py-2 text-sm font-semibold text-emerald-200 transition hover:bg-emerald-500/30 disabled:cursor-not-allowed disabled:opacity-50"
            >
              <Send className="h-4 w-4" />
              {shareSending ? "Sending…" : "Send"}
            </button>
          </div>
        </div>
      ) : null}

      {/* Per-model resource link editor (Exploded View / Service Bulletin /
          Tech Data Sheet) — each can hold multiple links. */}
      {modelResourceModal ? (
        <div className="fixed inset-0 z-[100] flex items-center justify-center bg-slate-950/80 px-4 py-6 backdrop-blur-sm">
          <div className="w-full max-w-md rounded-2xl border border-white/15 bg-slate-900 p-5 text-white shadow-2xl">
            <div className="mb-3 flex items-center justify-between">
              <div>
                <h3 className="text-sm font-semibold uppercase tracking-wide text-slate-200">
                  {modelResourceModal.kind === "exploded" ? "Exploded View links" : modelResourceModal.kind === "bulletin" ? "Service Bulletin links" : "Tech Data Sheet links"}
                </h3>
                <p className="mt-0.5 text-[11px] text-slate-400">
                  Shared with every ticket using model{" "}
                  <span className="font-mono text-slate-200">{ticket?.model || "—"}</span>.
                </p>
              </div>
              <button
                type="button"
                onClick={() => setModelResourceModal(null)}
                className="rounded border border-white/15 bg-slate-950 px-2 py-1 text-xs text-slate-300 hover:border-slate-200/40"
              >
                Close
              </button>
            </div>

            <label className="block text-xs font-semibold uppercase tracking-wide text-slate-400">URLs</label>
            <div className="mt-1 space-y-2 max-h-64 overflow-y-auto pr-1">
              {modelResourceModal.values.map((v, i) => (
                <div key={i} className="flex items-center gap-2">
                  <input
                    type="url"
                    value={v}
                    onChange={(e) => {
                      const next = [...modelResourceModal.values];
                      next[i] = e.target.value;
                      setModelResourceModal({ ...modelResourceModal, values: next });
                    }}
                    onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); handleSaveModelResource(); } }}
                    placeholder="https://…"
                    autoFocus={i === 0}
                    className="flex-1 rounded border border-white/15 bg-slate-950 px-3 py-2 text-sm text-white outline-none focus:border-blue-400"
                  />
                  <button
                    type="button"
                    onClick={() => {
                      const next = modelResourceModal.values.filter((_, idx) => idx !== i);
                      setModelResourceModal({ ...modelResourceModal, values: next.length ? next : [""] });
                    }}
                    className="shrink-0 rounded border border-white/15 bg-slate-950 p-2 text-slate-400 hover:text-rose-300 hover:border-rose-400/40"
                    title="Remove this link"
                    aria-label="Remove this link"
                  >
                    <X className="h-3.5 w-3.5" />
                  </button>
                </div>
              ))}
            </div>
            <button
              type="button"
              onClick={() => setModelResourceModal({ ...modelResourceModal, values: [...modelResourceModal.values, ""] })}
              className="mt-2 text-xs font-semibold text-blue-300 hover:text-blue-200"
            >
              + Add another link
            </button>

            <div className="mt-4 flex items-center justify-end gap-2">
              <button
                type="button"
                onClick={() => setModelResourceModal(null)}
                className="rounded-lg border border-white/15 bg-slate-950 px-3 py-1.5 text-xs font-semibold text-slate-200 hover:border-slate-200/40"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={handleSaveModelResource}
                disabled={modelResourceSaving || !ticket?.model}
                className="rounded-lg bg-blue-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-blue-500 disabled:opacity-50"
              >
                {modelResourceSaving ? "Saving…" : "Save"}
              </button>
            </div>
          </div>
        </div>
      ) : null}

      {/* Part Transaction row "Send" — a drop-ship request email, previewed
          and edited here before it actually goes out via the company's
          connected Gmail account. */}
      {dropshipRows.length > 0 && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4" onClick={closeDropshipModal}>
          <div className="w-full max-w-lg rounded-lg border border-white/10 bg-slate-900 p-6" onClick={(e) => e.stopPropagation()}>
            <h3 className="mb-1 text-lg font-bold text-white">Send Drop-Ship Request</h3>
            <p className="mb-4 text-xs text-slate-400">
              PO# {dropshipRows[0].poNo || "N/A"}
              {dropshipRows.length > 1
                ? ` · ${dropshipRows.length} parts`
                : ` · Part# ${dropshipRows[0].partNo || "N/A"}`}
            </p>

            {dropshipSent ? (
              <>
                <p className="mb-4 rounded-md border border-emerald-500/30 bg-emerald-500/10 px-3 py-2.5 text-sm text-emerald-300">
                  Sent to {dropshipTo}{dropshipCc.length > 0 ? ` (cc: ${dropshipCc.join(", ")})` : ""}.
                </p>
                {dropshipRecentError && (
                  <p className="mb-4 rounded-md border border-amber-500/30 bg-amber-500/10 px-3 py-2.5 text-xs text-amber-300">
                    {dropshipRecentError}
                  </p>
                )}
                <div className="flex justify-end">
                  <button type="button" onClick={closeDropshipModal} className="rounded-md bg-blue-600 px-4 py-2 text-sm font-semibold text-white hover:bg-blue-500">
                    Done
                  </button>
                </div>
              </>
            ) : (
              <>
                <div className="space-y-3">
                  <div>
                    <label className="block text-[10px] font-semibold uppercase tracking-wide text-slate-400">Recipient</label>
                    <input
                      type="email"
                      value={dropshipTo}
                      onChange={(e) => setDropshipTo(e.target.value)}
                      placeholder="distributor@example.com"
                      className="mt-1 w-full rounded-md border border-white/15 bg-slate-950 px-3 py-2 text-sm text-white focus:border-blue-500 focus:outline-none"
                    />
                    {dropshipRecent.length > 0 && (
                      <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
                        <span className="text-[10px] text-slate-500">Recent:</span>
                        {dropshipRecent.map((entry) => (
                          <button
                            key={entry.toEmail}
                            type="button"
                            onClick={() => applyDropshipRecent(entry)}
                            className="rounded border border-white/10 bg-white/5 px-2 py-0.5 text-[11px] text-slate-300 hover:border-blue-400/40 hover:text-white"
                            title={entry.ccEmails.length > 0 ? `CC: ${entry.ccEmails.join(", ")}` : "No CC saved"}
                          >
                            {entry.toEmail}
                          </button>
                        ))}
                      </div>
                    )}
                    {dropshipRecentError && (
                      <p className="mt-1 text-[11px] text-amber-400">{dropshipRecentError}</p>
                    )}
                  </div>
                  <div>
                    <label className="block text-[10px] font-semibold uppercase tracking-wide text-slate-400">CC (optional)</label>
                    <div className="mt-1 flex w-full flex-wrap items-center gap-1.5 rounded-md border border-white/15 bg-slate-950 px-2 py-1.5 focus-within:border-blue-500">
                      {dropshipCc.map((email) => (
                        <span key={email} className="flex items-center gap-1 rounded bg-white/10 px-2 py-1 text-xs text-white">
                          {email}
                          <button
                            type="button"
                            onClick={() => removeDropshipCc(email)}
                            className="text-slate-400 hover:text-white"
                            aria-label={`Remove ${email}`}
                          >
                            ×
                          </button>
                        </span>
                      ))}
                      <input
                        type="text"
                        value={dropshipCcInput}
                        onChange={(e) => setDropshipCcInput(e.target.value)}
                        onKeyDown={(e) => {
                          if (e.key === "Enter" || e.key === ",") {
                            e.preventDefault();
                            commitDropshipCcInput();
                          } else if (e.key === "Backspace" && dropshipCcInput === "" && dropshipCc.length > 0) {
                            removeDropshipCc(dropshipCc[dropshipCc.length - 1]);
                          }
                        }}
                        onBlur={commitDropshipCcInput}
                        placeholder={dropshipCc.length > 0 ? "Add another..." : "you@company.com"}
                        className="min-w-[10rem] flex-1 bg-transparent px-1 py-0.5 text-sm text-white focus:outline-none"
                      />
                    </div>
                    <p className="mt-1 text-[11px] text-slate-500">Press Enter after each address to add it.</p>
                  </div>
                  <div>
                    <label className="block text-[10px] font-semibold uppercase tracking-wide text-slate-400">Subject</label>
                    <input
                      type="text"
                      value={dropshipSubject}
                      onChange={(e) => setDropshipSubject(e.target.value)}
                      className="mt-1 w-full rounded-md border border-white/15 bg-slate-950 px-3 py-2 text-sm text-white focus:border-blue-500 focus:outline-none"
                    />
                  </div>
                  <div>
                    <label className="block text-[10px] font-semibold uppercase tracking-wide text-slate-400">Message (preview — edit before sending)</label>
                    <textarea
                      value={dropshipBody}
                      onChange={(e) => setDropshipBody(e.target.value)}
                      rows={12}
                      className="mt-1 w-full rounded-md border border-white/15 bg-slate-950 px-3 py-2 text-sm text-white focus:border-blue-500 focus:outline-none whitespace-pre-wrap"
                    />
                  </div>
                </div>

                {dropshipError && (
                  <p className="mt-3 rounded-md border border-rose-500/30 bg-rose-500/10 px-3 py-2 text-xs text-rose-300">{dropshipError}</p>
                )}

                <div className="mt-5 flex justify-end gap-2">
                  <button type="button" onClick={closeDropshipModal} className="rounded-md border border-white/15 px-4 py-2 text-sm text-slate-300 hover:bg-white/5">
                    Cancel
                  </button>
                  <button
                    type="button"
                    onClick={handleSendDropshipRequest}
                    disabled={dropshipSending || !dropshipTo.trim()}
                    className="rounded-md bg-blue-600 px-4 py-2 text-sm font-semibold text-white hover:bg-blue-500 disabled:opacity-50"
                  >
                    {dropshipSending ? "Sending…" : "Send"}
                  </button>
                </div>
              </>
            )}
          </div>
        </div>
      )}

      {/* Marcone Parts Order modal — opens when Submit POs catches at least
          one Marcone part. Non-Marcone parts already went through the
          silent batch flow before this point. */}
      <MarconePartsOrderModal
        open={marconeModal.open}
        onClose={() => setMarconeModal({ open: false, parts: [] })}
        parts={marconeModal.parts.map((p): MarconePartLine => ({
          id: p.id,
          partNo: p.partNo,
          distBrand: p.distBrand,
          partDesc: p.partDesc,
          partPrice: p.partPrice,
          coreValue: p.coreValue,
          quantity: p.quantity,
        }))}
        ticketNo={ticketNo}
        defaultShipTo={defaultShipTo}
        customerShipTo={customerShipTo}
        addressBook={partAddressBook}
        onPlaceOrder={handleMarconePlaceOrder}
        vendor="Marcone"
      />

      {/* Encompass Parts Order modal — same component as Marcone's (its UI
          was never vendor-specific), opens when Submit POs catches at
          least one Encompass part. */}
      <MarconePartsOrderModal
        open={encompassModal.open}
        onClose={() => setEncompassModal({ open: false, parts: [] })}
        parts={encompassModal.parts.map((p): MarconePartLine => ({
          id: p.id,
          partNo: p.partNo,
          distBrand: p.distBrand,
          partDesc: p.partDesc,
          partPrice: p.partPrice,
          coreValue: p.coreValue,
          quantity: p.quantity,
        }))}
        ticketNo={ticketNo}
        defaultShipTo={defaultShipTo}
        customerShipTo={customerShipTo}
        addressBook={partAddressBook}
        onPlaceOrder={handleEncompassPlaceOrder}
        vendor="Encompass"
      />

      {/* Parts on a cancelled ticket — see openCancelledPartsReview. */}
      <CancelledTicketPartsModal
        open={cancelPartsReview.open}
        ticketNo={ticketNo}
        parts={cancelPartsReview.parts}
        settledCount={cancelPartsReview.settledCount}
        justCancelled={cancelPartsReview.justCancelled}
        truckStockBranches={truckStockTargetBranches()}
        defaultBranch={
          truckStockTargetBranches().find((b) => b.toLowerCase() === normalizeLocationName(ticket?.location ?? "").toLowerCase()) ?? ""
        }
        onClose={() => setCancelPartsReview((s) => ({ ...s, open: false }))}
        onApply={applyCancelledPartsReview}
      />

      {/* Truck Stock batch modal — opens from the Truck Stock button next
          to Submit POs. Fulfils Need PO parts from in-house branches
          instead of placing distributor POs. */}
      <TruckStockBatchModal
        open={truckStockModal.open}
        onClose={() => setTruckStockModal({ open: false, parts: [] })}
        ticketNo={ticketNo}
        ticketBranch={ticket?.location || ""}
        parts={truckStockModal.parts.map((p) => ({
          id: p.id,
          partNo: p.partNo,
          partDesc: p.partDesc,
          quantity: p.quantity,
        }))}
        fetchStock={async (partNos) => {
          const { supabase } = await import("@/lib/supabase/client");
          const trimmed = partNos.map((p) => p.trim()).filter(Boolean);
          if (trimmed.length === 0) return [];
          const { data, error } = await supabase
            .from("truck_stock")
            .select("*")
            .in("part_no", trimmed)
            .gt("quantity", 0)
            .eq("status", "in_stock");
          if (error) {
            console.warn("truck stock batch fetch error:", error.message);
            return [];
          }
          // Units Listed on eBay (migration 0477) can't be pulled — offer what's available.
          const { availableAfterEbay } = await import("@/lib/supabase/truckStockEbay");
          return availableAfterEbay((data ?? []).map((r: any) => ({
            id: r.id,
            branch: r.branch ?? "",
            partNo: r.part_no ?? "",
            description: r.description ?? "",
            manufacturer: r.manufacturer ?? "",
            quantity: Number(r.quantity ?? 0),
            storageLocation: r.storage_location ?? "",
            notes: r.notes ?? "",
            status: (r.status === "in_use" ? "in_use" : "in_stock") as "in_use" | "in_stock",
            updatedAt: r.updated_at ?? undefined,
          })));
        }}
        onConfirm={handleTruckStockBatchConfirm}
      />

      {/* Squaretrade Appointment Completion URL — per-ticket dialog.
          Each Squaretrade ticket has its own unique token, so the
          claims team pastes the URL they received from Squaretrade
          and we persist it under this ticket number. Saving stamps
          the bare token form too, so they can paste either the
          whole URL or just the token. */}
      {squaretradeEditOpen && (
        <div
          className="fixed inset-0 z-[1000] flex items-center justify-center bg-slate-950/70 backdrop-blur-sm p-4"
          onClick={() => setSquaretradeEditOpen(false)}
        >
          <div
            className="w-full max-w-lg rounded-xl border border-white/15 bg-slate-900/95 p-5 shadow-2xl"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-start justify-between gap-3">
              <div>
                <h3 className="text-lg font-semibold text-white">Squaretrade appointment URL</h3>
                <p className="mt-1 text-xs text-slate-400">
                  Auto-synced from ServicePower running notes for ticket #{ticketNo}. Paste a full URL or just the token here only if SP didn't include the link.
                </p>
              </div>
              <button
                type="button"
                onClick={() => setSquaretradeEditOpen(false)}
                className="text-slate-400 hover:text-white"
              >
                ✕
              </button>
            </div>
            <label className="mt-4 block">
              <span className="block text-xs uppercase tracking-[0.08em] text-slate-400">URL or Token</span>
              <input
                value={squaretradeDraft}
                onChange={(e) => setSquaretradeDraft(e.target.value)}
                placeholder="https://www.squaretrade.com/.../confirmappointment?...&token=xxxxxxxx-xxxx-xxxx-xxxx-xxxxxxxxxxxx"
                className="mt-1 w-full rounded border border-white/15 bg-slate-800/80 px-3 py-2 text-sm text-white placeholder:text-slate-500 focus:border-blue-400 focus:outline-none"
                autoFocus
              />
            </label>
            <p className="mt-2 text-[11px] text-slate-500">
              Example token: <code className="text-slate-300">458838a4-a266-45c5-8fa7-f64560fb9c04</code>
            </p>
            <div className="mt-5 flex flex-wrap items-center justify-end gap-2">
              {squaretradeUrl && (
                <button
                  type="button"
                  onClick={() => {
                    void saveSquaretradeLink("");
                    setSquaretradeDraft("");
                    setSquaretradeEditOpen(false);
                  }}
                  className="rounded border border-rose-400/40 px-3 py-1.5 text-xs text-rose-300 hover:bg-rose-400/10"
                >
                  Clear
                </button>
              )}
              <button
                type="button"
                onClick={() => setSquaretradeEditOpen(false)}
                className="rounded border border-white/15 px-3 py-1.5 text-xs text-slate-300 hover:bg-white/5"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={() => {
                  const raw = squaretradeDraft.trim();
                  if (!raw) {
                    void saveSquaretradeLink("");
                    setSquaretradeEditOpen(false);
                    return;
                  }
                  // If it doesn't look like a URL, treat it as a bare
                  // token and build the canonical URL around it.
                  const looksLikeUrl = /^https?:\/\//i.test(raw);
                  const finalUrl = looksLikeUrl ? raw : buildSquaretradeUrlFromToken(raw);
                  void saveSquaretradeLink(finalUrl);
                  setSquaretradeEditOpen(false);
                }}
                className="rounded bg-blue-500 px-3 py-1.5 text-xs font-semibold text-white hover:bg-blue-400"
              >
                Save
              </button>
            </div>
          </div>
        </div>
      )}

      <Footer />
    </>
  );
}
