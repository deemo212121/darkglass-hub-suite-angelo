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
