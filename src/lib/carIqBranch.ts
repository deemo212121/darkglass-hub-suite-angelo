/**
 * Car IQ invoice → branch of each fuel line, from where the driver fueled:
 * the station's city ("Shell – COLUMBUS, GA" → Columbus, GA) is looked up
 * in the branches' zip coverage (the cities each branch serves). When the
 * city isn't covered (a highway stop), the caller falls back to the driver's
 * own branch. Pure apart from reading the built-in coverage table.
 */

import { LOCATIONS_DATA, ZIP_COVERAGE } from "./zipCoverage";

const norm = (s: string) => s.toLowerCase().replace(/^(saint|st\.?)\s+/, "st ").replace(/[^a-z]/g, "");

/** "Shell – COLUMBUS, GA" → { city: "COLUMBUS", state: "GA" }. */
export function stationPlace(location: string): { city: string; state: string } {
  const where = location.split(/\s+[–—-]\s+/).pop() ?? location;
  const m = /^(.*?),\s*([A-Za-z]{2})\s*$/.exec(where.trim());
  return m ? { city: m[1].trim(), state: m[2].toUpperCase() } : { city: where.trim(), state: "" };
}

/** First 3 digits of a ZIP → state (enough to tell Columbus, GA from Columbus, MS). */
const ZIP3: [number, number, string][] = [
  [10, 27, "MA"], [28, 29, "RI"], [30, 38, "NH"], [39, 49, "ME"], [50, 59, "VT"], [60, 69, "CT"], [70, 89, "NJ"],
  [100, 149, "NY"], [150, 196, "PA"], [197, 199, "DE"], [200, 205, "DC"], [206, 219, "MD"], [220, 246, "VA"],
  [247, 268, "WV"], [270, 289, "NC"], [290, 299, "SC"], [300, 319, "GA"], [320, 349, "FL"], [350, 369, "AL"],
  [370, 385, "TN"], [386, 397, "MS"], [398, 399, "GA"], [400, 427, "KY"], [430, 459, "OH"], [460, 479, "IN"],
  [480, 499, "MI"], [500, 528, "IA"], [530, 549, "WI"], [550, 567, "MN"], [570, 577, "SD"], [580, 588, "ND"],
  [590, 599, "MT"], [600, 629, "IL"], [630, 658, "MO"], [660, 679, "KS"], [680, 693, "NE"], [700, 714, "LA"],
  [716, 729, "AR"], [730, 749, "OK"], [750, 799, "TX"], [800, 816, "CO"], [820, 831, "WY"], [832, 838, "ID"],
  [840, 847, "UT"], [850, 865, "AZ"], [870, 884, "NM"], [885, 885, "TX"], [889, 898, "NV"], [900, 961, "CA"],
  [967, 968, "HI"], [970, 979, "OR"], [980, 994, "WA"], [995, 999, "AK"],
];
export function zipState(zip: string): string {
  const n = Number(String(zip).slice(0, 3));
  if (!Number.isFinite(n)) return "";
  return ZIP3.find(([lo, hi]) => n >= lo && n <= hi)?.[2] ?? "";
}

let cityIndex: Map<string, Map<string, number>> | null = null;
/** "city|ST" → branch → how many of that city's zips the branch covers. */
function index(): Map<string, Map<string, number>> {
  if (cityIndex) return cityIndex;
  const m = new Map<string, Map<string, number>>();
  const add = (city: string, state: string, branch: string, n = 1) => {
    const k = `${norm(city)}|${state.toUpperCase()}`;
    if (!norm(city) || !state || !branch) return;
    const b = m.get(k) ?? new Map<string, number>();
    b.set(branch, (b.get(branch) ?? 0) + n);
    m.set(k, b);
  };
  for (const [zip, z] of Object.entries(ZIP_COVERAGE)) add(z.city, zipState(zip), z.location);
  // A branch's own city always counts for it, strongly.
  for (const l of LOCATIONS_DATA) if (!l.isPhilippines && !l.isMexico) add(l.city, l.state, l.location, 1000);
  cityIndex = m;
  return m;
}

/** The branch covering the station's city and state ("" when no branch covers it). */
export function branchOfStation(location: string): string {
  const { city, state } = stationPlace(location);
  const hits = index().get(`${norm(city)}|${state}`);
  if (!hits) return "";
  return [...hits].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))[0][0];
}

export interface TechTrip {
  technicianProfileId: string | null;
  technicianName: string;
  destinationLocation: string;
  startDate: string; // YYYY-MM-DD
  endDate: string;
  status: string;
}
export type TechAreaSource = "flash" | "assigned" | "none";

/** "11/02/2026" → "2026-11-02" (already-ISO dates pass through). */
export function toIsoDay(s: string): string {
  const t = s.trim();
  if (/^\d{4}-\d{2}-\d{2}/.test(t)) return t.slice(0, 10);
  const m = /^(\d{1,2})\/(\d{1,2})\/(\d{4})/.exec(t);
  return m ? `${m[3]}-${m[1].padStart(2, "0")}-${m[2].padStart(2, "0")}` : "";
}

const words = (n: string | null | undefined) => (n || "").toLowerCase().replace(/[^a-z\s]/g, " ").split(/\s+/).filter(Boolean);
/**
 * Car IQ cuts names short ("Adejaun Tyso" for Adejaun Tyson): the first name
 * must be the same and the cut last name must start the person's last name
 * (middle names / initials in the profile are skipped).
 */
export function nameMatches(driver: string, full: string | null | undefined): boolean {
  const d = words(driver);
  const f = words(full);
  if (!d.length || !f.length) return false;
  if (f.join(" ").startsWith(d.join(" "))) return true;
  if (d[0] !== f[0]) return false;
  if (d.length === 1) return true;
  const last = d[d.length - 1];
  return f.slice(1).some((w) => w.startsWith(last));
}

export type AreaPerson = { id: string; display_name: string | null; assigned_branch: string | null; branch_access?: string | null; is_active?: boolean; username?: string | null; email?: string | null };

/** The person's name, username and email (adejaun.tyson@… → "adejaun tyson") — any can match the driver. */
const namesOf = (p: AreaPerson) => [p.display_name, p.username, (p.email || "").split("@")[0].replace(/[._-]+/g, " ")];
/** Also "Tyson Adejaun" / "Tyson, Adejaun" stored last-name first. */
const reversed = (n: string | null | undefined) => words(n).reverse().join(" ");
const personMatches = (driver: string, p: AreaPerson) => namesOf(p).some((n) => nameMatches(driver, n) || nameMatches(driver, reversed(n)));

export interface TechArea {
  /** Where they worked that day: the Flash Tech trip's destination, else their own branch. */
  branch: string;
  /** Their own branch on the profile (or their one branch access). */
  original: string;
  source: TechAreaSource;
  trip?: TechTrip;
  /** Why no branch was found. */
  why?: string;
}

/**
 * Where the tech was assigned that day: a Flash Tech Calendar trip covering
 * the date → its destination; else the branch on their profile (or their one
 * branch access). `why` says what was found when no branch could be.
 */
export function techAreaOf(driver: string, day: string, people: AreaPerson[], trips: TechTrip[]): TechArea {
  if (!driver.trim()) return { branch: "", original: "", source: "none", why: "No driver name on the line" };
  let who = people.filter((p) => personMatches(driver, p));
  // An old, deactivated account with the same name shouldn't make it ambiguous.
  const active = who.filter((p) => p.is_active !== false);
  if (active.length) who = active;
  const ids = new Set(who.map((p) => p.id));

  let original = "";
  let why: string | undefined;
  const own = new Set(who.map((p) => (p.assigned_branch || "").trim()).filter(Boolean));
  const access = new Set(who.flatMap((p) => String(p.branch_access ?? "").split("|").map((x) => x.trim())).filter((x) => x && x !== "*"));
  if (!who.length) why = `No user named like "${driver.trim()}"`;
  else if (own.size === 1) original = [...own][0];
  else if (own.size > 1) why = `${who.length} users match with different branches: ${[...own].join(", ")}`;
  else if (access.size === 1) original = [...access][0];
  else why = `${who.map((p) => p.display_name).join(", ")} has no assigned branch`;

  const iso = toIsoDay(day);
  const trip = iso
    ? trips.find(
        (tr) =>
          tr.status !== "Cancelled" &&
          tr.startDate <= iso &&
          iso <= tr.endDate &&
          !!tr.destinationLocation.trim() &&
          ((tr.technicianProfileId && ids.has(tr.technicianProfileId)) || nameMatches(driver, tr.technicianName) || nameMatches(driver, reversed(tr.technicianName))),
      )
    : undefined;
  if (trip) return { branch: trip.destinationLocation.trim(), original, source: "flash", trip };
  return original ? { branch: original, original, source: "assigned" } : { branch: "", original: "", source: "none", why };
}

/** techAreaOf for many lines: each driver's people and trips are looked up once, so a whole year of swipes stays fast. */
export function techAreaFinder(people: AreaPerson[], trips: TechTrip[]): (driver: string, day: string) => TechArea {
  const byDriver = new Map<string, { who: AreaPerson[]; own: TechTrip[] }>();
  return (driver, day) => {
    let d = byDriver.get(driver);
    if (!d) {
      const who = driver.trim() ? people.filter((p) => personMatches(driver, p)) : [];
      const ids = new Set(who.map((p) => p.id));
      const own = trips.filter((t) => (t.technicianProfileId && ids.has(t.technicianProfileId)) || nameMatches(driver, t.technicianName) || nameMatches(driver, reversed(t.technicianName)));
      d = { who, own };
      byDriver.set(driver, d);
    }
    return techAreaOf(driver, day, d.who, d.own);
  };
}

/** Car IQ cuts names short ("Adejaun Tyso") — the person whose name starts with it, when they point to one branch. */
export function branchOfDriver(driver: string, people: { display_name: string | null; assigned_branch: string | null }[]): string {
  const t = driver.trim().toLowerCase();
  if (!t) return "";
  const hits = new Set(
    people
      .filter((p) => { const n = (p.display_name || "").trim().toLowerCase(); return n && (n === t || n.startsWith(t)); })
      .map((p) => (p.assigned_branch || "").trim())
      .filter(Boolean),
  );
  return hits.size === 1 ? [...hits][0] : "";
}
