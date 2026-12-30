import type { Q } from "./db";
import { sha256 } from "./crypto";
import { Role } from "../domain/config";
import { CaseConfig } from "../domain/config";
import { SAMPLE_OPERATOR, SAMPLE_WORKSPACES } from "../samples";
import { TEMPLATES } from "../templates";
import { ROLES } from "../templates/common";

/** Made-up organizations and households for trying the app. Never run against a real database. */
export const SAMPLE_API_KEY = "sample-partner-key";
const ORGS = [
  { name: "Lakeshore Community Action", serves: ["Cuyahoga", "Lake", "Lorain", "Geauga"], capacity: 12 },
  { name: "Maumee Valley Neighbors", serves: ["Lucas", "Wood", "Fulton", "Ottawa"], capacity: 10 },
  { name: "Steel Valley Home Partners", serves: ["Mahoning", "Trumbull", "Ashtabula", "Columbiana"], capacity: 10 },
];
const USES: Record<string, string[]> = { buckeye: ["home_repair"], harbor: ["emergency_assistance", "workforce"], grace: ["community_outreach"] };

/** Runs as the database owner. */
export async function seedBasics(q: Q) {
  let i = 0;
  await q("insert into users(name,email,role) values ($1,$2,'operator')", [...SAMPLE_OPERATOR]);
  for (const w of SAMPLE_WORKSPACES) {
    const mine = TEMPLATES.filter((t) => USES[w.slug]!.includes(t.key)), roles = new Map([ROLES.admin, ...mine.flatMap((t) => t.roles)].map((r) => [r.key, Role.parse(r)]));
    const ws = (await q("insert into workspaces(name,slug,roles) values ($1,$2,$3) returning id", [w.name, w.slug, JSON.stringify([...roles.values()])]))[0]!.id;
    const orgs: string[] = [];
    if (w.slug === "buckeye") for (const o of ORGS) orgs.push((await q("insert into orgs(workspace_id,name,serves,capacity) values ($1,$2,$3,$4) returning id", [ws, o.name, o.serves, o.capacity]))[0]!.id);
    for (const [name, email, role, org] of w.people) await q("insert into users(workspace_id,name,email,role,org_id) values ($1,$2,$3,$4,$5)", [ws, name, email, role, org === null ? null : orgs[org]]);
    for (const t of mine) {
      const cfg = JSON.stringify(CaseConfig.parse(t.config));
      const id = (await q("insert into case_types(workspace_id,template,draft,published,version,created_at) values ($1,$2,$3,$3,1,now()+make_interval(secs=>$4::int)) returning id", [ws, t.key, cfg, i++]))[0]!.id;
      await q("insert into case_type_versions(case_type_id,version,config,note) values ($1,1,$2,'Created from template')", [id, cfg]);
    }
    if (w.slug === "buckeye") await q("insert into api_keys(workspace_id,name,key_hash) values ($1,'Outreach partner',$2)", [ws, await sha256(SAMPLE_API_KEY)]);
  }
}
export const SAMPLE_PDF = new TextEncoder().encode("%PDF-1.4\n1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj\n2 0 obj<</Type/Pages/Kids[3 0 R]/Count 1>>endobj\n3 0 obj<</Type/Page/Parent 2 0 R/MediaBox[0 0 400 200]/Contents 4 0 R/Resources<</Font<</F1<</Type/Font/Subtype/Type1/BaseFont/Helvetica>>>>>>>>endobj\n4 0 obj<</Length 52>>stream\nBT /F1 20 Tf 40 100 Td (Sample document) Tj ET\nendstream endobj\ntrailer<</Root 1 0 R>>\n%%EOF\n");

interface AppLike { request(path: string, init?: RequestInit): Response | Promise<Response> }
type Call = (method: string, path: string, body?: unknown) => Promise<any>;
/** A small client that talks to the real API as one of the sample people. */
export function sampleClient(app: AppLike) {
  const tokens = new Map<string, string>();
  const call = async (path: string, init: RequestInit) => { const r = await app.request(path, init), j: any = await r.json(); if (!r.ok) throw new Error(`${init.method} ${path}: ${j.error}`); return j; };
  const as = (email: string): Call => async (method, path, body) => {
    if (!tokens.has(email)) tokens.set(email, (await call("/api/sample-sign-in", { method: "POST", body: JSON.stringify({ email }) })).token);
    return call("/api" + path, { method, headers: { "x-sample-session": tokens.get(email)!, "x-requested-with": "case-manager" }, body: method === "GET" ? undefined : body instanceof FormData ? body : JSON.stringify(body ?? {}) });
  };
  const partner: Call = (method, path, body) => call("/api/v1" + path, { method, headers: { authorization: "Bearer " + SAMPLE_API_KEY }, body: body ? JSON.stringify(body) : undefined });
  return { as, partner };
}
export const upload = (kind: string) => { const f = new FormData(); f.set("kind", kind); f.set("file", new File([SAMPLE_PDF], `${kind}.pdf`, { type: "application/pdf" })); return f; };

type HomeStep = "new" | "review" | "audit" | "approval" | "work" | "inspection" | "payment" | "completed" | "deferred" | "ineligible";
const HOMES: [string, string, string, string, string, string, HomeStep, number, number, number][] = [
  // first, last, address, city, zip, county, how far, household size, income a year, days at this step
  ["Marlene", "Hughes", "2914 Archwood Ave", "Cleveland", "44109", "Cuyahoga", "completed", 2, 31200, 20], ["Rosa", "Delgado", "3408 Clark Ave", "Cleveland", "44109", "Cuyahoga", "payment", 5, 61000, 4],
  ["Walter", "Greene", "815 Colorado Ave", "Lorain", "44052", "Lorain", "inspection", 1, 19800, 6], ["Tamika", "Rowe", "12609 Buckeye Rd", "Cleveland", "44120", "Cuyahoga", "work", 3, 40100, 18],
  ["Patrick", "Dunn", "76 Chestnut St", "Painesville", "44077", "Lake", "approval", 2, 28900, 9], ["Irene", "Novak", "4120 Pearl Rd", "Cleveland", "44109", "Cuyahoga", "audit", 1, 17400, 25],
  ["Denise", "Carver", "9804 Union Ave", "Cleveland", "44105", "Cuyahoga", "review", 4, 47500, 3], ["Grace", "Whitaker", "322 Center St", "Chardon", "44024", "Geauga", "ineligible", 2, 68400, 10],
  ["Leon", "Pruitt", "1846 Dorr St", "Toledo", "43607", "Lucas", "completed", 3, 36700, 30], ["Agnes", "Kaczmarek", "2231 Lagrange St", "Toledo", "43608", "Lucas", "work", 1, 16900, 52],
  ["Curtis", "Lamb", "208 S Main St", "Bowling Green", "43402", "Wood", "review", 3, 44800, 11], ["Yolanda", "Price", "3315 Upton Ave", "Toledo", "43613", "Lucas", "deferred", 4, 51100, 15],
  ["Bernice", "Tolliver", "1023 Glenwood Ave", "Youngstown", "44502", "Mahoning", "completed", 2, 27600, 9], ["Shirley", "Banks", "418 W Ravenwood Ave", "Youngstown", "44511", "Mahoning", "audit", 1, 20500, 7],
  ["Terrence", "Coles", "533 Bridge St", "Ashtabula", "44004", "Ashtabula", "new", 5, 0, 16], ["Evelyn", "Marsh", "360 E Church St", "Marion", "43302", "Marion", "new", 2, 0, 2],
];
const JOBS = [[["ATTIC", 3150], ["AIRSEAL", 1275], ["FURNACE", 4890]], [["HEATPUMP", 8650], ["AIRSEAL", 980]], [["WALL", 4120], ["ATTIC", 2480]]] as const;

/** Puts people through the real API, so the sample data obeys every rule the app does. */
export async function seedCases(app: AppLike, owner: Q, clock: { set(day: string): void }, end: string) {
  const back = (n: number) => new Date(Date.parse(end) - n * 864e5).toISOString().slice(0, 10), { as, partner } = sampleClient(app);
  const age = (id: string, days: number, total: number) => owner("update cases set stage_since=now()-make_interval(days=>$2::int), created_at=now()-make_interval(days=>$3::int) where id=$1", [id, days, total]);
  const typesOf = async (who: Call) => (await who("GET", "/me")).types as { id: string; config: CaseConfig }[];
  const act = (who: Call, id: string, action: string, answers: object = {}, exception?: string) => who("POST", `/cases/${id}/act/${action}`, { answers, exception });
  const doTask = async (staff: Call, worker: Call, id: string, key: string, assignee: string, answers: object, items: object[] = []) => {
    const people = (await staff("GET", `/cases/${id}`)).people as any[]; await staff("POST", `/cases/${id}/tasks`, { key, assignee: people.find((p) => p.role === assignee && (p.role !== "volunteer" || p.cleared)).id });
    if (answers) { const t = ((await staff("GET", `/cases/${id}`)).tasks as any[]).find((t) => t.key === key && !t.done_at); await worker("POST", `/tasks/${t.id}/complete`, { answers, items }); }
  };
  const docs = async (staff: Call, id: string, kinds: string[], accept = true) => { for (const k of kinds) { const d = await staff("POST", `/cases/${id}/documents`, upload(k)); if (accept) await staff("POST", `/documents/${d.id}/review`, { accept: true }); } };

  // Home repair, across partner agencies.
  const admin = as("dana@buckeye.example"), money = as("marcus@buckeye.example"), home = (await typesOf(admin))[0]!.id, homes = SAMPLE_WORKSPACES[0].people;
  let j = -1;
  for (const [first_name, last_name, address, city, zip, county, step, size, income, days] of HOMES) {
    j++; const org = ORGS.findIndex((o) => o.serves.includes(county)), at = (role: string) => as(homes.find((p) => p[3] === org && p[2] === role)![1]);
    clock.set(back(days + 45));
    const contact = { first_name, last_name, address, city, zip, county, phone: `555-01${j + 10}`, email: `${first_name}.${last_name}@example.com`.toLowerCase() };
    const id: string = j % 4 === 1 && org >= 0 ? (await at("partner_staff")("POST", "/cases", { type: home, answers: contact })).id : (await partner("POST", "/cases", { type: home, externalId: `OP-${1000 + j}`, answers: contact })).caseId;
    const done = () => age(id, days, step === "new" ? days : days + 45); if (step === "new") { await done(); continue; }
    const staff = at("partner_staff"), lead = at("partner_manager"), rent = j % 5 === 2, put = (s: string, v: object) => staff("PUT", `/cases/${id}/sections/${s}`, v);
    await put("home", { utility: ["Lucas", "Wood"].includes(county) ? "Toledo Edison" : ["Mahoning"].includes(county) ? "Ohio Edison" : "The Illuminating Company", utility_account: String(110000000000 + j * 7919), property_type: "Single-family house", tenure: rent ? "Rent" : "Own", for_sale: false, foreclosure: false, ...(rent ? { landlord: "Birchwood Rentals, 555-0199" } : {}) });
    await put("income", { size, household: Array.from({ length: size }, (_, i) => ({ name: `${i ? ["", "Alex", "Jamie", "Taylor", "Jordan"][i] : first_name} ${last_name}`, relationship: i ? (i === 1 ? "Spouse or partner" : "Child") : "Applicant", income: i ? 0 : income * 100, source: i ? "None" : ["Wages", "Social Security", "Pension"][j % 3] })) });
    await docs(staff, id, ["income", "bill", ...(rent ? ["landlord"] : [])], step !== "review"); await act(staff, id, "submit", { signed: `${first_name} ${last_name}` });
    if (step === "review") { await done(); continue; }
    if (step === "ineligible") { await act(lead, id, "ineligible", { reason: "Income is over 250% of the poverty guideline." }); await done(); continue; }
    await act(staff, id, "eligible"); clock.set(back(days + 22));
    if (step === "audit") { const p = ((await staff("GET", `/cases/${id}`)).people as any[]).find((p) => p.role === "inspector"); await staff("POST", `/cases/${id}/tasks`, { key: "audit", assignee: p.id, due: back(-5) }); await done(); continue; }
    await doTask(staff, at("inspector"), id, "audit", "inspector", { visited: back(days + 24), blower_door: 2400 + j * 90, notes: "Attic access is clear." }, JOBS[j % 3]!.map(([code, d]) => ({ code, estimate: d * 100 })));
    await act(staff, id, "audited"); if (step === "approval") { await done(); continue; }
    if (step === "deferred") { await act(staff, id, "defer", { reason: "Active roof leak over the attic. Needs repair before insulation.", until: back(-30) }); await done(); continue; }
    const items = async () => (await staff("GET", `/cases/${id}`)).items as any[]; for (const m of await items()) await lead("POST", `/items/${m.id}/decide`, { approve: true });
    await act(lead, id, "order"); const con = at("contractor"), p = ((await staff("GET", `/cases/${id}`)).people as any[]).find((p) => p.role === "contractor"); await staff("POST", `/cases/${id}/tasks`, { key: "install", assignee: p.id, due: step === "work" ? back(days - 40) : back(days + 5) });
    clock.set(back(days + 6)); const all = await items(); for (const m of step === "work" ? all.slice(0, 1) : all) await con("POST", `/items/${m.id}/complete`, { date: back(days + 6), finalCost: Math.round(m.approved * (j % 3 ? 1 : 0.96)) });
    if (step === "work") { await done(); continue; }
    const install = ((await staff("GET", `/cases/${id}`)).tasks as any[]).find((t) => t.key === "install"); await con("POST", `/tasks/${install.id}/complete`, { answers: {} }); await act(con, id, "work_done"); if (step === "inspection") { await done(); continue; }
    clock.set(back(days)); await doTask(staff, at("inspector"), id, "inspection", "inspector", { visited: back(days + 2), result: "Pass", notes: "All measures verified." }); await act(staff, id, "passed");
    if (step === "completed") await act(money, id, "pay", { reference: `Payment ${2200 + j}` }); await done();
  }
  clock.set(end); await admin("POST", `/types/${home}/overhead`, { amount: 6739000, memo: "Platform fee, Program Year 1", date: "2026-07-01" });

  // Emergency assistance and workforce training, inside one organization.
  const boss = as("jerome@harbor.example"), staff = as("mina@harbor.example"), pay = as("owen@harbor.example"), teach = as("tess@harbor.example"), [help, work] = (await typesOf(staff)) as unknown as [{ id: string }, { id: string }];
  const REQUESTS: [string, string, string[], string, number, number, string, number, [string, number][]][] = [
    ["Keisha", "Monroe", ["Rent"], "Lost job or hours", 21000, 3, "helped", 12, [["RENT", 875]]], ["Daniel", "Reyes", ["Utilities", "Food"], "Unexpected bill", 34000, 4, "helped", 5, [["ELECTRIC", 312], ["FOOD", 150]]], ["Loretta", "Haines", ["Utilities"], "Illness or injury", 15800, 1, "payment", 2, [["ELECTRIC", 268]]],
    ["Abdi", "Warsame", ["Rent", "Food"], "Lost job or hours", 29500, 5, "approval", 1, [["RENT", 1350], ["FOOD", 200]]], ["Christine", "Vogel", ["Rent"], "Family change", 25500, 2, "review", 4, []], ["Miguel", "Santos", ["Transport"], "Other", 19000, 2, "application", 1, []], ["Paula", "Engel", ["Rent"], "Unexpected bill", 72000, 2, "declined", 8, []],
  ];
  for (const [first_name, last_name, needs, cause, income, size, step, days, costs] of REQUESTS) {
    clock.set(back(days)); const id = (await staff("POST", "/cases", { type: help.id, answers: { first_name, last_name, phone: "555-0150", address: `${200 + income % 700} Harbor St`, city: "Sandusky", zip: "44870", needs, cause, deadline: back(days - 9), shutoff: needs.includes("Utilities"), helped: false, ...(needs.includes("Rent") ? { rent_owed: 87500, landlord: "Lakeview Apartments, 555-0170" } : {}), ...(needs.includes("Utilities") ? { utility_owed: 31200 } : {}), household: Array.from({ length: size }, (_, i) => ({ name: i ? `Family member ${i}` : `${first_name} ${last_name}`, relationship: i ? "Child" : "Applicant", income: i ? 0 : income * 100, source: i ? "None" : "Wages" })) } })).id;
    if (step === "application") { await age(id, days, days); continue; }
    await docs(staff, id, ["id", "bill"], step !== "review"); await act(staff, id, "submit", { signed: `${first_name} ${last_name}` });
    if (step === "declined") await act(staff, id, "decline", { reason: "Over income" });
    if (["approval", "payment", "helped"].includes(step)) { await act(staff, id, "accept"); for (const [code, d] of costs) await staff("POST", `/cases/${id}/items`, { code, estimate: d * 100 }); }
    if (["payment", "helped"].includes(step)) { const get = async () => (await boss("GET", `/cases/${id}`)).items as any[]; for (const i of await get()) await boss("POST", `/items/${i.id}/decide`, { approve: true }); await act(staff, id, "to_payment"); if (step === "helped") { for (const i of await get()) await pay("POST", `/items/${i.id}/complete`, { date: back(days), finalCost: i.approved }); await act(pay, id, "pay", { reference: `Check ${4100 + days}`, referrals: ["Benefits enrollment"] }); } }
    await age(id, days, days + 3);
  }
  const PEOPLE: [string, string, string, string[], string, number, [string, string, number] | null][] = [
    ["Andre", "Whitlock", "Building trades", ["Transport"], "completed", 20, ["Erie Shore Builders", "Carpenter apprentice", 2450]], ["Sofia", "Marin", "Health care", ["Childcare"], "placed", 70, ["Firelands Care Center", "Nursing assistant", 1975]], ["Tyrone", "Fields", "Information technology", ["Internet or computer"], "job_search", 24, null],
    ["Hannah", "Pike", "Health care", ["Childcare", "Transport"], "training", 45, null], ["Luis", "Aguilar", "Building trades", ["Language"], "training", 100, null], ["Renee", "Holt", "Food service", ["Housing"], "plan", 6, null], ["Jamal", "Greer", "Undecided", ["Legal"], "assessment", 3, null], ["Becca", "Lund", "Information technology", [], "exited", 33, null],
  ];
  const ORDER = ["assessment", "plan", "training", "job_search", "placed", "completed"];
  for (const [first_name, last_name, track, barriers, step, days, job] of PEOPLE) {
    const far = step === "exited" ? 2 : ORDER.indexOf(step), start = days + far * 25 + (step === "completed" ? 190 : 0), log = (kind: string, answers: object) => staff("POST", `/cases/${id}/records`, { kind, answers }); clock.set(back(start));
    const id: string = (await staff("POST", "/cases", { type: work.id, answers: { first_name, last_name, email: `${first_name}.${last_name}@example.com`.toLowerCase(), phone: "555-0160", track, birth_date: `19${80 + far * 2}-04-12`, education: "High school or GED", employed: false, barriers, referred_by: ["Self", "Partner agency", "School"][far % 3] } })).id;
    await docs(staff, id, ["consent"]); await act(staff, id, "enroll", { signed: `${first_name} ${last_name}` }); await log("visit", { date: back(start), how: "In person", hours: 1, note: "Intake meeting. Talked through goals and what could get in the way." });
    if (far >= 1) { await doTask(staff, teach, id, "assessment", "instructor", { reading: 10, math: 9 }); await act(staff, id, "assessed"); await log("goal", { goal: "Finish the training track", status: far >= 3 ? "Reached" : "Working on it", target: back(start - 100) }); }
    if (far >= 2) { await staff("PUT", `/cases/${id}/sections/plan`, { goal: `Full-time work in ${track.toLowerCase()}`, supports: ["Bus pass", "Mentor"], agreed: back(start - 20) }); await act(staff, id, "start"); if (step !== "exited") await doTask(staff, teach, id, "progress", "instructor", { attendance: 94, standing: "On track" }); await log("visit", { date: back(Math.max(days, 1)), how: "Phone", hours: 0.5, note: "Check-in. Attendance is steady." }); }
    if (step === "exited") await act(staff, id, "exit", { reason: "Moved away" });
    if (far >= 3) await act(staff, id, "search"); if (job) { const began = step === "completed" ? days + 185 : days; await log("job", { employer: job[0], role: job[1], start: back(began), wage: job[2], kind: "Full time" }); await act(staff, id, "place"); }
    if (step === "completed") { clock.set(back(days)); await act(staff, id, "complete"); } await age(id, days, start);
  }

  // A small church outreach team.
  const ben = as("ben@gracestreet.example"), lily = as("lily@gracestreet.example"), omar = as("omar@gracestreet.example"), nora = as("nora@gracestreet.example"), outreach = (await typesOf(ben))[0]!.id;
  const team = async () => (await nora("GET", "/volunteering/team")) as { id: string; name: string }[], lilyId = (await team()).find((v) => v.name.startsWith("Lily"))!.id;
  clock.set(back(20)); await nora("PUT", `/volunteering/team/${lilyId}/clearance`, { until: back(-345) });
  await lily("PUT", "/volunteering/profile", { phone: "555-0181", skills: "Has a van. Speaks Vietnamese.", availability: ["Weekday afternoons", "Weekends"], emergency: "Minh Tran, 555-0182" }); await omar("PUT", "/volunteering/profile", { phone: "555-0183", skills: "Cooking, homework help", availability: ["Weekday evenings"], emergency: null });
  const pantry = { title: "Food pantry", about: "Sort donations, pack boxes and greet people.", place: "Church hall", starts: "09:00", ends: "12:00" }; await nora("POST", "/volunteering/shifts", { ...pantry, date: back(17), spots: 4, weeks: 6 });
  await nora("POST", "/volunteering/shifts", { title: "Community supper", about: "Cook, serve and clean up.", place: "Church kitchen", date: back(-6), starts: "16:30", ends: "19:30", spots: 6 });
  for (const s of (await nora("GET", "/volunteering/shifts")).shifts as any[]) { if (s.title === "Food pantry" && s.on_date <= back(-4)) await lily("POST", `/volunteering/shifts/${s.id}/join`); if (s.on_date === back(3) || s.title === "Community supper") await omar("POST", `/volunteering/shifts/${s.id}/join`); }
  clock.set(end); for (const g of (await nora("GET", "/volunteering/hours")).check as any[]) if (g.on_date < back(5)) await nora("POST", `/volunteering/signups/${g.id}/outcome`, { came: true, hours: g.hours });
  await omar("POST", "/volunteering/hours", { date: back(2), hours: 1.5, what: "Picked up donated bread" });
  const FAMILIES: [string, string, string[], number, number, string, number, [number, string, string, number][]][] = [
    ["Nadia", "Flores", ["Food", "Baby supplies"], 1, 3, "helping", 21, [[20, "Food", "Two bags of groceries", 80], [9, "Baby supplies", "Diapers and formula", 45]]], ["Earl", "Simmons", ["Visit or prayer", "Transport"], 1, 0, "helping", 12, [[11, "Transport", "Ride to the clinic", 20]]], ["Joy", "Okonkwo", ["Clothing"], 2, 2, "new", 1, []],
    ["Peter", "Lang", ["Rent or bills"], 2, 1, "well", 40, [[38, "Rent or bills", "Water bill", 95], [30, "Food", "Weekly box", 60]]], ["Maria", "Dale", ["Food"], 1, 1, "helping", 70, [[68, "Food", "Weekly box", 60], [40, "Food", "Weekly box", 60], [12, "Food", "Weekly box", 60]]],
  ];
  for (const [first_name, last_name, needs, adults, children, step, days, given] of FAMILIES) {
    clock.set(back(days)); const id: string = (await ben("POST", "/cases", { type: outreach, answers: { first_name, last_name, phone: `555-01${70 + days % 30}`, city: "Springfield", adults, children, needs, heard: "Member or friend" } })).id;
    if (step !== "new") await act(ben, id, "welcome"); for (const [ago, kind, details, value] of given) await ben("POST", `/cases/${id}/records`, { kind: "given", answers: { date: back(ago), kind, details, value: value * 100 } });
    if (first_name === "Nadia") { const p = ((await ben("GET", `/cases/${id}`)).people as any[]).find((p) => p.name === "Lily Tran"); await ben("POST", `/cases/${id}/tasks`, { key: "visit", assignee: p.id, due: back(-3) }); await ben("POST", `/cases/${id}/records`, { kind: "referral", answers: { date: back(8), to: "County WIC office", status: "Contact made" } }); }
    if (first_name === "Maria") await ben("POST", `/cases/${id}/tasks`, { key: "visit", ask: "Bring a weekly food box to a family of two on the east side. Two bags, no stairs.", due: back(-4) });
    if (first_name === "Earl") await doTask(ben, lily, id, "visit", "volunteer", { date: back(10), outcome: "Delivered or visited", notes: "Glad to have company." }); if (step === "well") await act(ben, id, "well"); await age(id, step === "well" ? 5 : days, days);
  }
  clock.set(end);
}
