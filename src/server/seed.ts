import type { Q } from "./db";
import { sha256 } from "./crypto";
import { comfortAssist } from "../domain/program";

/** Made-up organizations, people and households for trying the app. Never run against a real database. */
export const SAMPLE_API_KEY = "sample-empowersaves-key";
const ORGS = [
  { name: "Lakeshore Community Action", counties: ["Cuyahoga", "Lake", "Lorain", "Geauga"], capacity: 12 },
  { name: "Maumee Valley Neighbors", counties: ["Lucas", "Wood", "Fulton", "Ottawa"], capacity: 10 },
  { name: "Steel Valley Home Partners", counties: ["Mahoning", "Trumbull", "Ashtabula", "Columbiana"], capacity: 10 },
];
const PEOPLE: [string, string, string, number | null][] = [
  ["Dana Whitfield", "dana@opae.example", "opae_admin", null], ["Morgan Ellery", "morgan@opae.example", "opae_viewer", null],
  ["Priya Raman", "priya@lakeshore.example", "agency_manager", 0], ["Luis Ortega", "luis@lakeshore.example", "agency_staff", 0],
  ["Casey Brandt", "casey@lakeshore.example", "contractor", 0], ["Robin Achebe", "robin@lakeshore.example", "inspector", 0],
  ["Helen Moss", "helen@maumee.example", "agency_manager", 1], ["Andre Pickett", "andre@maumee.example", "agency_staff", 1],
  ["Jo Lindqvist", "jo@maumee.example", "contractor", 1], ["Sam Okafor", "sam@maumee.example", "inspector", 1],
  ["Theo Marchetti", "theo@steelvalley.example", "agency_manager", 2], ["Nina Kowalski", "nina@steelvalley.example", "agency_staff", 2],
  ["Reese Dalton", "reese@steelvalley.example", "contractor", 2], ["Kim Sato", "kim@steelvalley.example", "inspector", 2],
];

/** Runs as the database owner. */
export async function seedBasics(q: Q) {
  await q("insert into program(id,config) values (1,$1)", [JSON.stringify(comfortAssist)]);
  const ids: string[] = [];
  for (const o of ORGS) ids.push((await q("insert into orgs(name,counties,capacity) values ($1,$2,$3) returning id", [o.name, o.counties, o.capacity]))[0]!.id);
  let i = 0;
  for (const [name, email, role, org] of PEOPLE) await q("insert into users(name,email,role,org_id,created_at) values ($1,$2,$3,$4,now()+make_interval(secs=>$5::int))", [name, email, role, org === null ? null : ids[org], i++]);
  await q("insert into api_keys(name,key_hash) values ('EmpowerSaves',$1)", [await sha256(SAMPLE_API_KEY)]);
}

type Step = "new" | "started" | "review" | "audit" | "approval" | "work" | "inspection" | "payment" | "completed" | "deferred" | "ineligible";
const HOMES: [string, string, string, string, string, string, Step, number, number, number][] = [
  // first, last, address, city, zip, county, how far, household size, income per year, days at this step
  ["Marlene", "Hughes", "2914 Archwood Ave", "Cleveland", "44109", "Cuyahoga", "completed", 2, 31200, 20],
  ["Victor", "Bell", "1177 E 71st St", "Cleveland", "44103", "Cuyahoga", "completed", 4, 52800, 12],
  ["Rosa", "Delgado", "3408 Clark Ave", "Cleveland", "44109", "Cuyahoga", "payment", 5, 61000, 4],
  ["Walter", "Greene", "815 Colorado Ave", "Lorain", "44052", "Lorain", "inspection", 1, 19800, 6],
  ["Tamika", "Rowe", "12609 Buckeye Rd", "Cleveland", "44120", "Cuyahoga", "work", 3, 40100, 18],
  ["Patrick", "Dunn", "76 Chestnut St", "Painesville", "44077", "Lake", "approval", 2, 28900, 9],
  ["Irene", "Novak", "4120 Pearl Rd", "Cleveland", "44109", "Cuyahoga", "audit", 1, 17400, 25],
  ["Denise", "Carver", "9804 Union Ave", "Cleveland", "44105", "Cuyahoga", "review", 4, 47500, 3],
  ["Omar", "Haddad", "1530 W 104th St", "Cleveland", "44102", "Cuyahoga", "started", 5, 58000, 5],
  ["Grace", "Whitaker", "322 Center St", "Chardon", "44024", "Geauga", "ineligible", 2, 68400, 10],
  ["Leon", "Pruitt", "1846 Dorr St", "Toledo", "43607", "Lucas", "completed", 3, 36700, 30],
  ["Agnes", "Kaczmarek", "2231 Lagrange St", "Toledo", "43608", "Lucas", "work", 1, 16900, 52],
  ["Marcus", "Teller", "617 Oak St", "Toledo", "43605", "Lucas", "work", 6, 70300, 8],
  ["Joyce", "Abernathy", "4409 Willys Pkwy", "Toledo", "43612", "Lucas", "approval", 2, 29800, 2],
  ["Curtis", "Lamb", "208 S Main St", "Bowling Green", "43402", "Wood", "review", 3, 44800, 11],
  ["Yolanda", "Price", "3315 Upton Ave", "Toledo", "43613", "Lucas", "deferred", 4, 51100, 15],
  ["Howard", "Stiles", "129 Jackson St", "Port Clinton", "43452", "Ottawa", "new", 2, 0, 1],
  ["Bernice", "Tolliver", "1023 Glenwood Ave", "Youngstown", "44502", "Mahoning", "completed", 2, 27600, 9],
  ["Anthony", "Russo", "2750 Mahoning Ave", "Youngstown", "44509", "Mahoning", "inspection", 4, 49900, 3],
  ["Shirley", "Banks", "418 W Ravenwood Ave", "Youngstown", "44511", "Mahoning", "audit", 1, 20500, 7],
  ["Donald", "Fisk", "1219 Lake Ave", "Ashtabula", "44004", "Ashtabula", "work", 3, 38200, 21],
  ["Lucille", "Hartman", "845 Tod Ave NW", "Warren", "44485", "Trumbull", "review", 2, 33100, 1],
  ["Terrence", "Coles", "533 Bridge St", "Ashtabula", "44004", "Ashtabula", "new", 5, 0, 16],
  ["Evelyn", "Marsh", "360 E Church St", "Marion", "43302", "Marion", "new", 2, 0, 2],
  ["Gerald", "Yoder", "718 Silver St", "Marion", "43302", "Marion", "new", 3, 0, 1],
];
const JOBS = [
  [["ATTIC", 3150], ["AIRSEAL", 1275], ["FURNACE", 4890]], [["HEATPUMP", 8650], ["AIRSEAL", 980]], [["WALL", 4120], ["ATTIC", 2480]], [["FURNACE", 5230], ["SAFETY", 740], ["ATTIC", 2860]],
] as const;

export const SAMPLE_PDF = new TextEncoder().encode("%PDF-1.4\n1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj\n2 0 obj<</Type/Pages/Kids[3 0 R]/Count 1>>endobj\n3 0 obj<</Type/Page/Parent 2 0 R/MediaBox[0 0 400 200]/Contents 4 0 R/Resources<</Font<</F1<</Type/Font/Subtype/Type1/BaseFont/Helvetica>>>>>>>>endobj\n4 0 obj<</Length 52>>stream\nBT /F1 20 Tf 40 100 Td (Sample document) Tj ET\nendstream endobj\ntrailer<</Root 1 0 R>>\n%%EOF\n");

interface AppLike { request(path: string, init?: RequestInit): Response | Promise<Response> }
/** Puts households through the real API, so the sample data obeys every rule the app does. */
export async function seedCases(app: AppLike, owner: Q, clock: { set(day: string): void }, end: string) {
  const back = (n: number) => new Date(Date.parse(end) - n * 864e5).toISOString().slice(0, 10);
  const call = async (path: string, init: RequestInit) => {
    const r = await app.request(path, init); const j: any = await r.json();
    if (!r.ok) throw new Error(`${init.method} ${path}: ${j.error}`);
    return j;
  };
  const tokens = new Map<string, string>();
  const as = (email: string) => async (method: string, path: string, body?: unknown) => {
    if (!tokens.has(email)) tokens.set(email, (await call("/api/sample-sign-in", { method: "POST", body: JSON.stringify({ email }) })).token);
    return call("/api" + path, { method, headers: { "x-sample-session": tokens.get(email)!, "x-requested-with": "case-manager" }, body: method === "GET" ? undefined : body instanceof FormData ? body : JSON.stringify(body ?? {}) });
  };
  const opae = as("dana@opae.example");
  let n = 0;
  for (const [firstName, lastName, address, city, zip, county, step, size, income, age] of HOMES) {
    const org = ORGS.findIndex((o) => o.counties.includes(county)), at = (role: string) => as(PEOPLE.find((p) => p[3] === org && p[2] === role)![1]);
    const j = n++, agency = j % 4 === 1 && org >= 0, utility = county === "Lucas" || county === "Wood" || county === "Ottawa" ? "Toledo Edison" : ["Cuyahoga", "Lake", "Geauga"].includes(county) ? "The Illuminating Company" : "Ohio Edison";
    const contact = { firstName, lastName, address, city, zip, county, phone: `555-01${String(j + 10)}`, email: `${firstName}.${lastName}@example.com`.toLowerCase() };
    clock.set(back(age + 45));
    let id: string;
    if (agency) id = (await at("agency_staff")("POST", "/cases", contact)).id;
    else id = (await call("/api/v1/handoffs", { method: "POST", headers: { authorization: "Bearer " + SAMPLE_API_KEY }, body: JSON.stringify({ ...contact, externalId: `ES-${1000 + j}`, campaign: ["Winter text", "Direct mail A", "Outbound call"][j % 3], householdSize: size, utility, propertyType: "single_family", incomeBand: "Under 250%" }) })).caseId;
    const done = async () => { await owner("update cases set stage_since=now()-make_interval(days=>$2::int), created_at=now()-make_interval(days=>$3::int) where id=$1", [id, age, step === "new" ? age : age + 45]); };
    if (step === "new") { await done(); continue; }
    const staff = at("agency_staff"), lead = at("agency_manager"), insp = at("inspector"), con = at("contractor");
    const rent = j % 5 === 2;
    await staff("PATCH", `/cases/${id}/application`, { householdSize: size, utility, utilityAccount: String(110000000000 + j * 7919), propertyType: "single_family", tenure: rent ? "rent" : "own", forSale: false, inForeclosure: false, ...(rent ? { landlordName: "Birchwood Rentals", landlordContact: "555-0199" } : {}) });
    const names = ["", "Alex", "Jamie", "Taylor", "Jordan", "Riley"];
    await staff("PUT", `/cases/${id}/members`, Array.from({ length: size }, (_, i) => ({ name: i ? `${names[i]} ${lastName}` : `${firstName} ${lastName}`, relationship: i ? (i === 1 ? "Spouse or partner" : "Child") : "Applicant", annualIncome: i ? 0 : income * 100, incomeSource: i ? null : ["Wages", "Social Security", "Pension"][j % 3]! })));
    const docs: string[] = [];
    for (const kind of ["income", ...(step === "started" ? [] : ["utility_bill"]), ...(rent && step !== "started" ? ["landlord"] : [])]) { const f = new FormData(); f.set("kind", kind); f.set("file", new File([SAMPLE_PDF], `${kind}.pdf`, { type: "application/pdf" })); docs.push((await staff("POST", `/cases/${id}/documents`, f)).id); }
    if (step === "started") { await done(); continue; }
    await staff("POST", `/cases/${id}/submit`, { certifiedName: `${firstName} ${lastName}` });
    if (step === "review") { if (j % 2) await staff("POST", `/documents/${docs[0]}/review`, { accept: true }); await done(); continue; }
    for (const x of docs) await staff("POST", `/documents/${x}/review`, { accept: true });
    if (step === "ineligible") { await lead("POST", `/cases/${id}/decision`, { outcome: "ineligible", reason: "Income is over 250% of the poverty guideline." }); await done(); continue; }
    await staff("POST", `/cases/${id}/decision`, { outcome: "eligible" });
    clock.set(back(age + 30));
    const people = (await staff("GET", `/cases/${id}`)).people as { id: string; role: string }[];
    const who = (r: string) => people.find((p) => p.role === r)!.id;
    await staff("POST", `/cases/${id}/visits`, { scheduledFor: step === "audit" ? back(-5) : back(age + 25), assignee: who("inspector") });
    if (step === "audit") { await done(); continue; }
    clock.set(back(age + 22));
    const visit = async () => ((await staff("GET", `/cases/${id}`)).visits as any[]).find((v) => !v.completed_on).id;
    const job = JOBS[j % JOBS.length]!;
    await insp("POST", `/visits/${await visit()}/complete`, { completedOn: back(age + 24), result: "pass", notes: "Blower door and heating system tested. Attic access is clear.", measures: job.map(([code, d]) => ({ code, estimate: d * 100 })) });
    if (step === "approval") { await done(); continue; }
    if (step === "deferred") { await staff("POST", `/cases/${id}/defer`, { reason: "Active roof leak over the attic. Needs repair before insulation.", until: back(-30) }); await done(); continue; }
    const ms = async () => (await staff("GET", `/cases/${id}`)).measures as any[];
    for (const m of await ms()) await lead("POST", `/measures/${m.id}/decide`, { approve: true });
    await staff("POST", `/cases/${id}/work-order`, { contractorId: who("contractor"), due: step === "work" ? back(age - 40) : back(age + 5) });
    const all = await ms();
    for (const m of step === "work" ? all.slice(0, 1) : all) { clock.set(back(age + 6)); await con("POST", `/measures/${m.id}/install`, { installDate: back(age + 6), finalCost: Math.round(m.approved * (j % 3 ? 1 : 0.96)) }); }
    if (step === "work") { await done(); continue; }
    await con("POST", `/cases/${id}/work-complete`);
    await staff("POST", `/cases/${id}/visits`, { scheduledFor: step === "inspection" ? back(-3) : back(age + 2), assignee: who("inspector") });
    if (step === "inspection") { await done(); continue; }
    clock.set(back(age));
    await insp("POST", `/visits/${await visit()}/complete`, { completedOn: back(age + 2), result: "pass", notes: "All measures verified. No follow-up needed." });
    if (step === "completed") await opae("POST", `/cases/${id}/pay`, { reference: `Payment ${2200 + j}` });
    await done();
  }
  clock.set(end);
  await opae("POST", "/ledger/admin", { amount: 6739000, memo: "Platform fee, Program Year 1", date: "2026-07-01" });
}
