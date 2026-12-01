/**
 * Branch Commission's Flash tech / Damages / Total damage, read from where
 * they're already recorded — the Flash Tech Calendar (trips TO a branch) and
 * Accounting → Tech Damages (damages in a branch's area). Shown only when
 * nothing was typed or imported for that branch and week; read-only, nothing
 * here writes.
 */
import { supabase } from "./client";
import { getTechDamages } from "./techDamages";
import { branchMatchKey } from "@/lib/branchName";

export interface AutoBranchFacts {
  /** Flashtech trips to this branch overlapping the period ("Name 11/2–11/6"). */
  flashTrips: string[];
  /** Tech Damages in this branch's area dated inside the period ("Name 11/3 #12345"). */
  damages: string[];
}

const md = (iso: string) => {
  const [, m, d] = iso.split("-");
  return `${Number(m)}/${Number(d)}`;
};

/** A place name ("Raleigh, NC", "Raleigh NC") belongs to a branch key ("raleigh"). */
export function placeMatchesBranch(place: string | null | undefined, branchKey: string): boolean {
  const p = branchMatchKey(place);
  if (!p || !branchKey) return false;
  if (p === branchKey) return true;
  return branchKey.length >= 4 && p.startsWith(branchKey);
}

/**
 * Facts per branch key for the given dates (inclusive). `inPeriod` lets the
 * combined view skip the weeks between two ticked weeks.
 */
export async function getAutoBranchFacts(
  branchKeys: string[],
  start: string,
  end: string,
  inPeriod: (isoDate: string) => boolean = () => true
): Promise<Map<string, AutoBranchFacts>> {
  const out = new Map<string, AutoBranchFacts>();
  for (const k of branchKeys) if (k) out.set(k, { flashTrips: [], damages: [] });

  const [tripsRes, damages] = await Promise.all([
    supabase
      .from("flash_tech_trips")
      .select("technician_name, destination_location, start_date, end_date, trip_type, status_override")
      .lte("start_date", end)
      .gte("end_date", start)
      .limit(5000),
    getTechDamages().catch(() => []),
  ]);
  if (tripsRes.error) throw new Error(tripsRes.error.message);

  for (const t of tripsRes.data ?? []) {
    if ((t.trip_type ?? "Flashtech") !== "Flashtech" || t.status_override === "Cancelled") continue;
    // Any day of the trip inside the (ticked) period.
    let hit = false;
    for (let d = t.start_date > start ? t.start_date : start; d <= (t.end_date < end ? t.end_date : end); d = nextDay(d)) {
      if (inPeriod(d)) { hit = true; break; }
    }
    if (!hit) continue;
    for (const [k, f] of out) {
      if (placeMatchesBranch(t.destination_location, k)) f.flashTrips.push(`${t.technician_name} ${md(t.start_date)}–${md(t.end_date)}`);
    }
  }

  for (const d of damages) {
    if ((d as { deletedAt?: string | null }).deletedAt) continue;
    if (!d.damageDate || d.damageDate < start || d.damageDate > end || !inPeriod(d.damageDate)) continue;
    for (const [k, f] of out) {
      if (placeMatchesBranch(d.area, k)) f.damages.push(`${d.technicianName} ${md(d.damageDate)}${d.ticketNumber ? ` #${d.ticketNumber}` : ""}`);
    }
  }
  return out;
}

function nextDay(iso: string): string {
  const dt = new Date(`${iso}T12:00:00`);
  dt.setDate(dt.getDate() + 1);
  return `${dt.getFullYear()}-${String(dt.getMonth() + 1).padStart(2, "0")}-${String(dt.getDate()).padStart(2, "0")}`;
}

export interface FlashStay {
  profileId: string | null;
  name: string;
  destination: string;
  startDate: string;
  endDate: string;
}

/** Flashtech trips (not cancelled) overlapping the dates — who went where, when. Read-only. */
export async function getFlashStays(start: string, end: string): Promise<FlashStay[]> {
  const { data, error } = await supabase
    .from("flash_tech_trips")
    .select("technician_profile_id, technician_name, destination_location, start_date, end_date, trip_type, status_override")
    .lte("start_date", end)
    .gte("end_date", start)
    .limit(5000);
  if (error) throw new Error(error.message);
  return (data ?? [])
    .filter((t: any) => (t.trip_type ?? "Flashtech") === "Flashtech" && t.status_override !== "Cancelled" && t.start_date && t.end_date)
    .map((t: any) => ({
      profileId: t.technician_profile_id ?? null,
      name: t.technician_name ?? "",
      destination: t.destination_location ?? "",
      startDate: t.start_date,
      endDate: t.end_date,
    }));
}
