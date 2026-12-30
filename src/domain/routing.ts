import type { ProgramConfig } from "./program";
export interface OrgLoad { id: string; name: string; counties: string[]; capacity: number; active: boolean; accepting: boolean; open: number }

/** Service area first, then free capacity, then the least loaded organization. No match returns null and OPAE assigns by hand. */
export function route(cfg: ProgramConfig, county: string, orgs: OrgLoad[]): { org: OrgLoad | null; reason: string } {
  const serving = orgs.filter((o) => o.active && o.accepting && o.counties.includes(county));
  if (!serving.length) return { org: null, reason: `No participating organization accepting households serves ${county} County` };
  const share = cfg.preferredCounties.includes(county) ? 1 : 1 - cfg.preferredReservePct / 100;
  const free = serving.filter((o) => o.open < Math.floor(o.capacity * share));
  if (!free.length) return { org: null, reason: `Every organization serving ${county} County is at capacity` };
  free.sort((a, b) => a.open / a.capacity - b.open / b.capacity || a.name.localeCompare(b.name));
  const org = free[0]!;
  return { org, reason: `Serves ${county} County, ${org.open} of ${org.capacity} places in use` };
}
