import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { harness } from "./harness";
let h: Awaited<ReturnType<typeof harness>>;
beforeAll(async () => { h = await harness(); }, 60000);
afterAll(() => h.stop());
const stage = async (id: string, who = "dana") => (await h.get(id, who)).case.stage;
const st = async (p: Promise<{ status: number }>) => (await p).status;

describe("one customer never reaches another", () => {
  it("in the app, whatever id is asked for", async () => {
    const id = await h.caseAt("review"), k = await h.get(id), alana = h.as("alana"), doc = k.documents[0].id;
    for (const [m, p, b] of [["GET", `/cases/${id}`], ["GET", `/documents/${doc}`], ["PUT", `/cases/${id}/sections/contact`, { city: "X" }], ["POST", `/cases/${id}/act/eligible`], ["POST", `/cases/${id}/notes`, { body: "x" }], ["GET", `/types/${h.types.home_repair}/report`], ["GET", `/types/${h.types.home_repair}/draft`], ["GET", `/types/${h.types.home_repair}/cases.csv`], ["POST", `/types/${h.types.home_repair}/publish`, { rev: 1 }], ["POST", "/cases", { type: h.types.home_repair, answers: h.home() }]] as [string, string, unknown][])
      expect(await st(alana(m, p, b)), `${m} ${p}`).toBe(404);
    expect((await alana("GET", `/cases/${id}/history`)).body).toEqual([]);
    expect((await alana("GET", "/cases")).body.map((x: any) => x.id)).not.toContain(id);
    expect((await alana("GET", "/users")).body.every((u: any) => u.email.endsWith("@harbor.example"))).toBe(true);
    expect((await alana("GET", "/orgs")).body).toEqual([]);
    const org = (await h.as("dana")("GET", "/orgs")).body[0].id;
    expect(await st(alana("POST", "/users", { name: "X", email: "x1@x.example", role: "caseworker", orgId: org, active: true }))).toBeGreaterThanOrEqual(400);
  });
  it("in the database, even with the app's checks out of the way", async () => {
    await h.caseAt("payment");
    const harbor = (await h.owner("select id from workspaces where slug='harbor'"))[0]!.id, buckeye = (await h.owner("select id from workspaces where slug='buckeye'"))[0]!.id;
    const as = (scope: any) => h.db.tx({ scope, actor: "test", ws: harbor, admin: true }, async (q) => {
      const out: Record<string, number> = {};
      for (const t of ["cases", "case_sections", "documents", "tasks", "records", "items", "actions", "notes", "ledger", "orgs", "intake", "status_events", "audit_log"]) out[t] = (await q(`select count(*)::int n from ${t} ${["cases", "ledger", "orgs", "intake", "status_events", "audit_log"].includes(t) ? `where workspace_id='${buckeye}'` : "where exists (select 1 from cases c where c.id=case_id)"}`))[0]!.n; return out;
    });
    const before = await h.owner("select count(*)::int n from cases where workspace_id=$1", [harbor]);
    for (const scope of ["all", "system"]) expect(Object.values(await as(scope)).reduce((a, b) => a + b, 0), scope).toBe(before[0]!.n * 0);
    await expect(h.db.tx({ scope: "all", actor: "t", ws: harbor, admin: true }, (q) => q("insert into orgs(workspace_id,name) values ($1,'x')", [buckeye]))).rejects.toThrow(/row-level security/);
    expect(await h.db.tx({ scope: "all", actor: "t", ws: harbor, admin: true }, (q) => q("update cases set title='x' where workspace_id=$1 returning id", [buckeye]))).toEqual([]);
    expect(await h.db.tx(null, (q) => q("select id from cases"))).toEqual([]);
  });
  it("and an operator sees workspaces but nothing in them", async () => {
    const pat = h.as("pat"); expect((await pat("GET", "/workspaces")).body).toHaveLength(3);
    for (const p of ["/cases", "/users", "/orgs", `/types/${h.types.home_repair}/draft`]) expect(await st(pat("GET", p)), p).toBe(403);
    expect(await h.db.tx({ scope: "operator", actor: "op" }, (q) => q("select id from cases union all select id from users"))).toEqual([]);
    expect(await st(h.as("dana")("GET", "/workspaces"))).toBe(403); expect(await st(h.as("dana")("POST", "/workspaces", { name: "X", slug: "xx", adminName: "X", adminEmail: "x@x.example", templates: [] }))).toBe(403);
  });
});

describe("who can see and do what", () => {
  it("keeps partner agencies to their own cases, and viewers to reading", async () => {
    const id = await h.caseAt("review"), helen = h.as("helen"), doc = (await h.get(id)).documents[0].id;
    expect([await st(helen("GET", `/cases/${id}`)), await st(helen("GET", `/documents/${doc}`)), await st(h.act("helen", id, "ineligible", { reason: "x" }))]).toEqual([404, 404, 404]);
    expect((await helen("GET", `/types/${h.types.home_repair}/cases.csv`)).body).not.toContain("Lakeshore");
    const seen = await h.get(id, "morgan"); expect(seen.offers).toEqual([]);
    for (const r of [h.act("morgan", id, "ineligible", { reason: "x" }), h.as("morgan")("POST", `/cases/${id}/notes`, { body: "x" }), h.as("morgan")("PUT", `/cases/${id}/sections/contact`, { city: "X" })]) expect(await st(r)).toBe(403);
  });
  it("shows an assigned person only shared forms, their tasks and costs", async () => {
    const id = await h.caseAt("approval"), k = await h.get(id, "robin");
    expect(Object.keys(k.sections)).toEqual(["contact"]); for (const x of ["documents", "checks", "notes", "ledger", "actions", "people"]) expect(k).not.toHaveProperty(x);
    expect(await st(h.as("casey")("GET", `/cases/${id}`))).toBe(404); expect(await st(h.as("robin")("GET", `/types/${h.types.home_repair}/ledger`))).toBe(403);
  });
  it("lets partner managers add people below them, in their own agency", async () => {
    const orgs = (await h.as("dana")("GET", "/orgs")).body, mine = orgs.find((o: any) => o.name.startsWith("Lakeshore")).id, other = orgs.find((o: any) => o.name.startsWith("Maumee")).id;
    const add = (role: string, orgId: string | null, email: string) => st(h.as("priya")("POST", "/users", { name: "N", email, role, orgId, active: true }));
    expect([await add("partner_staff", mine, "n1@x.example"), await add("partner_staff", other, "n2@x.example"), await add("admin", mine, "n3@x.example"), await add("caseworker", mine, "n4@x.example")]).toEqual([201, 403, 403, 403]);
    expect(await st(h.as("luis")("POST", "/users", { name: "N", email: "n5@x.example", role: "partner_staff", orgId: mine, active: true }))).toBe(403);
  });
  it("refuses requests without a session, or from another site", async () => {
    expect((await h.app.request("/api/cases")).status).toBe(401);
    const t = (await (await h.app.request("/api/sample-sign-in", { method: "POST", body: JSON.stringify({ email: "dana@buckeye.example" }) })).json() as any).token;
    expect((await h.app.request("/api/orgs", { method: "POST", headers: { "x-sample-session": t }, body: "{}" })).status).toBe(403);
  });
});

describe("a case follows its configuration", () => {
  it("goes from application to payment with the money right", async () => {
    const id = await h.caseAt("payment", { estimate: 400000 }), used = async () => Number((await h.owner("select coalesce(sum(case kind when 'commit' then amount else -amount end),0)::float8 n from ledger where case_id=$1", [id]))[0]!.n);
    expect(await used()).toBe(400000); expect(await st(h.act("luis", id, "pay", { reference: "1" }))).toBe(409); expect((await h.act("marcus", id, "pay")).body.error).toContain("Payment reference");
    await h.ok(h.act("marcus", id, "pay", { reference: "ACH 1" })); const k = await h.get(id, "dana");
    expect(k.case).toMatchObject({ stage: "completed", stage_kind: "done", finished_on: "2026-12-30" }); expect(await used()).toBe(0); expect(k.ledger.map((l: any) => [l.kind, l.amount])).toEqual([["commit", 400000], ["pay", 399000], ["release", 1000]]);
    expect(await st(h.as("dana")("PUT", `/cases/${id}/sections/contact`, { city: "X" }))).toBe(403);
  });
  it("says what is missing, and stops on failed rules unless someone allowed gives a reason", async () => {
    const a = await h.caseAt("application"); expect((await h.act("luis", a, "submit", { signed: "T" })).body.error).toMatch(/Electric company.*Proof of income/);
    const id = await h.caseAt("review", { income: 9900000 }); expect((await h.act("luis", id, "eligible")).body.error).toContain("Income limit"); expect(await st(h.act("luis", id, "eligible", {}, "please"))).toBe(422); expect((await h.act("dana", id, "eligible")).body.error).toContain("reason");
    await h.ok(h.act("dana", id, "eligible", {}, "Medical costs")); const last = (await h.get(id)).actions[0]; expect(last).toMatchObject({ key: "eligible", exception_reason: "Medical costs", version: 1 }); expect(last.checks.find((c: any) => c.key === "income").result).toBe("fail");
  });
  it("asks for two different people when a step says so", async () => {
    const id = await h.caseAt("approval"), m = (await h.get(id)).items[0]; await h.ok(h.as("dana")("POST", `/items/${m.id}/decide`, { approve: true })); await h.ok(h.act("dana", id, "order"));
    await h.doTask(id, "install", "contractor", "casey", {}); await h.ok(h.as("casey")("POST", `/items/${m.id}/complete`, { date: "2026-12-30", finalCost: 400000 })); await h.ok(h.act("casey", id, "work_done")); await h.doTask(id, "inspection", "inspector", "robin", { visited: "2026-12-30", result: "Pass" }); await h.ok(h.act("luis", id, "passed"));
    expect((await h.act("dana", id, "pay", { reference: "1" })).body.error).toContain("Someone else"); await h.ok(h.act("marcus", id, "pay", { reference: "1" }));
  });
  it("pauses and comes back to the same step, and gives money back on withdrawal", async () => {
    const id = await h.caseAt("work"); await h.ok(h.act("luis", id, "defer", { reason: "Roof leak" })); expect(await stage(id)).toBe("deferred"); await h.ok(h.act("luis", id, "resume")); expect(await stage(id)).toBe("work");
    await h.ok(h.act("luis", id, "withdraw", { reason: "Moved" })); expect((await h.get(id)).ledger.map((l: any) => l.kind)).toEqual(["commit", "release"]);
  });
  it("two people pressing the same button move the case once", async () => { const id = await h.caseAt("review"), r = await Promise.all([h.act("luis", id, "eligible"), h.act("priya", id, "eligible")]); expect(r.map((x) => x.status).sort()).toEqual([200, 409]); });
  it("finds the same home twice, even in another agency", async () => {
    await h.ok(h.as("luis")("POST", "/cases", { type: h.types.home_repair, answers: h.home({ address: "77 North Elm Street" }) })); const r = await h.as("helen")("POST", "/cases", { type: h.types.home_repair, answers: h.home({ address: "77 N. Elm St" }) }); expect(r.status).toBe(409); expect(r.body.error).toContain("already");
  });
  it("doesn't demand an optional answer just because duplicates are matched on it", async () => {
    const ben = h.as("ben"), t = (await h.ok(ben("GET", "/me"))).types[0].id, add = (answers: object) => ben("POST", "/cases", { type: t, answers: { first_name: "Al", last_name: "Ray", needs: ["Food"], ...answers } });
    expect(await st(add({}))).toBe(201); expect(await st(add({}))).toBe(201); expect(await st(add({ phone: "555-0100" }))).toBe(201); expect(await st(add({ phone: "555 0100" }))).toBe(409);
  });
  it("runs a process with no money at all", async () => {
    const mina = h.as("mina"), id = (await h.ok(mina("POST", "/cases", { type: h.types.workforce, answers: { first_name: "Jo", last_name: "Lee", email: "jo@x.example", birth_date: "1990-01-01", education: "Degree", employed: false } }))).id;
    await h.ok(mina("POST", `/cases/${id}/records`, { kind: "visit", answers: { date: "2026-12-30", how: "Phone", hours: 1, note: "Private note" } })); expect((await mina("POST", `/cases/${id}/records`, { kind: "job", answers: {} })).status).toBe(409);
    await h.ok(mina("POST", `/cases/${id}/documents`, h.file("consent"))).then((d) => mina("POST", `/documents/${d.id}/review`, { accept: true })); await h.ok(h.act("mina", id, "enroll", { signed: "Jo" })); expect((await h.act("mina", id, "assessed")).body.error).toContain("assessment");
    const tess = (await h.get(id, "mina")).people.find((p: any) => p.role === "instructor").id; await h.ok(mina("POST", `/cases/${id}/tasks`, { key: "assessment", assignee: tess }));
    const t = await h.get(id, "tess"); expect(t.records).toEqual([]); expect(JSON.stringify(t)).not.toContain("1990-01-01"); await h.ok(h.as("tess")("POST", `/tasks/${t.tasks[0].id}/complete`, { answers: { reading: 9, math: 8 } })); await h.ok(h.act("mina", id, "assessed")); expect(await stage(id, "mina")).toBe("plan");
    const r = await h.ok(mina("GET", `/types/${h.types.workforce}/report?by=track`)); expect(r.logs.find((l: any) => l.key === "visit").tally.find((x: any) => x.label === "Hours").total).toBe(1); expect(await st(mina("GET", `/types/${h.types.workforce}/ledger`))).toBe(404);
  });
});

describe("costs", () => {
  const request = async () => { const mina = h.as("mina"), id = (await h.ok(mina("POST", "/cases", { type: h.types.emergency_assistance, answers: { first_name: "A", last_name: "B", address: "1 Dock St", city: "Sandusky", zip: "44870", needs: ["Rent"], cause: "Other", deadline: "2027-01-05", rent_owed: 100000, landlord: "L", shutoff: false, helped: false, household: [{ name: "A", income: 0 }] } }))).id; for (const k of ["id", "bill"]) { const d = await h.ok(mina("POST", `/cases/${id}/documents`, h.file(k))); await h.ok(mina("POST", `/documents/${d.id}/review`, { accept: true })); } await h.ok(h.act("mina", id, "submit", { signed: "A" })); await h.ok(h.act("mina", id, "accept")); return id as string; };
  const add = async (id: string, code: string, estimate: number, who = "mina") => { await h.ok(h.as(who)("POST", `/cases/${id}/items`, { code, estimate })); return (await h.get(id, "mina")).items.at(-1).id as string; };
  it("holds to item and case limits, and to a second person", async () => {
    const id = await request(), rent = await add(id, "RENT", 130000), decide = (who: string, i: string, b: object) => h.as(who)("POST", `/items/${i}/decide`, { approve: true, ...b });
    expect(await st(decide("mina", rent, {}))).toBe(403); expect((await decide("jerome", rent, {})).body.error).toContain("reason"); await h.ok(decide("jerome", rent, { amount: 120000 }));
    const power = await add(id, "ELECTRIC", 40000); expect((await decide("jerome", power, {})).body.error).toContain("limit"); await h.ok(decide("jerome", power, { reason: "Shutoff notice" }));
    const own = await add(id, "FOOD", 1000, "jerome"); expect((await decide("jerome", own, {})).body.error).toContain("Someone other");
  });
  it("never promises more than the fund has, even at the same moment", async () => {
    const a = await h.caseAt("approval", { estimate: 600_000_000 }), b = await h.caseAt("approval", { estimate: 600_000_000 }), items = await Promise.all([a, b].map(async (id) => (await h.get(id)).items[0].id));
    const r = await Promise.all(items.map((i) => h.as("priya")("POST", `/items/${i}/decide`, { approve: true }))); expect(r.map((x) => x.status).sort()).toEqual([200, 409]); for (const id of [a, b]) await h.ok(h.act("luis", id, "withdraw", { reason: "Test over" }));
    const l = await h.ok(h.as("dana")("GET", `/types/${h.types.home_repair}/ledger`)); expect(l.total.committed).toBeLessThan(100_000_000);
  });
});

describe("partner systems and applicants", () => {
  const send = (externalId: string, over = {}) => h.partner("POST", "/cases", { type: h.types.home_repair, externalId, answers: h.home(over) });
  it("creates and routes a case once, however often it is sent", async () => { const x = { type: h.types.home_repair, externalId: "OP-1", answers: h.home({ county: "Lucas" }) }, a = await h.partner("POST", "/cases", x), b = await h.partner("POST", "/cases", x); expect([a.status, a.body.outcome, b.status, b.body.caseId]).toEqual([201, "assigned", 200, a.body.caseId]); expect(await st(h.as("helen")("GET", `/cases/${a.body.caseId}`))).toBe(200); });
  it("flags duplicates and holds what nobody serves for assignment", async () => {
    await send("OP-2", { address: "9 South Oak Ave", county: "Lucas" }); expect((await send("OP-3", { address: "9 S Oak Avenue", county: "Lucas" })).body).toMatchObject({ outcome: "duplicate", caseId: null });
    const r = await send("OP-4", { county: "Marion" }); expect(r.body.outcome).toBe("waiting"); await h.ok(h.as("dana")("POST", `/cases/${r.body.caseId}/assign`, { orgId: (await h.as("dana")("GET", "/orgs")).body[0].id })); expect((await h.as("dana")("GET", "/partners")).body.intake.find((x: any) => x.external_id === "OP-4").resolved).toBe(true);
  });
  it("reports status until acknowledged, and refuses bad keys, bad answers and other customers' case types", async () => {
    const { events } = (await h.partner("GET", "/status-events")).body; expect(events.map((e: any) => e.status)).toContain("received"); await h.ok(h.partner("POST", "/status-events/ack", { ids: events.map((e: any) => e.id) })); expect((await h.partner("GET", "/status-events")).body.events).toEqual([]);
    expect((await h.app.request("/api/v1/status-events", { headers: { authorization: "Bearer nope" } })).status).toBe(401); expect((await send("OP-9", { county: "Kent" })).status).toBe(422); expect(await st(h.partner("POST", "/cases", { type: h.types.workforce, externalId: "OP-10", answers: {} }))).toBe(404);
  });
  it("gives an applicant their own application and nothing else", async () => {
    const a = (await send("OP-5", { county: "Lucas" })).body, me = h.applicant(a.applicationUrl), k = `/cases/${a.caseId}`;
    await h.ok(me("PUT", k + "/sections/home", { utility: "Toledo Edison", utility_account: "55512345", property_type: "Single-family house", tenure: "Own", for_sale: false, foreclosure: false })); expect((await me("POST", k + "/act/submit", { answers: { signed: "T" } })).body.error).toMatch(/How many people.*Proof of income/);
    const mine = (await me("GET", k)).body; expect(mine.sections.home.utility_account).toBe("55512345"); for (const x of ["checks", "notes", "ledger", "items", "tasks", "records", "actions", "people"]) expect(mine).not.toHaveProperty(x);
    expect(mine.offers.map((o: any) => o.key)).toEqual(["submit"]); expect(await st(me("GET", `/cases/${await h.caseAt("application")}`))).toBe(404); for (const p of ["/cases", "/orgs", "/users", `/types/${h.types.home_repair}/report`]) expect(await st(me("GET", p)), p).toBe(403);
    const cfg = (await me("GET", "/me")).body.types[0].config; expect([cfg.costs, cfg.routing, cfg.checks]).toEqual([null, null, []]);
    expect(await st(me("POST", k + "/act/withdraw", { answers: { reason: "x" } }))).toBe(409); expect(JSON.stringify(await h.owner("select * from case_sections")) + JSON.stringify(await h.owner("select * from audit_log"))).not.toContain("55512345");
    await h.ok(me("PUT", k + "/sections/income", { size: 1, household: [{ name: "T", income: 0 }] })); for (const d of ["income", "bill"]) await h.ok(me("POST", k + "/documents", h.file(d))); await h.ok(me("POST", k + "/act/submit", { answers: { signed: "T" } })); expect(await st(me("PUT", k + "/sections/income", { size: 2 }))).toBe(403); expect(await st(me("POST", k + "/documents", h.file("other")))).toBe(403);
  });
  it("only takes real PDFs and pictures", async () => { const id = await h.caseAt("application"); expect(await st(h.as("luis")("POST", `/cases/${id}/documents`, h.file("income", new TextEncoder().encode("<script>"))))).toBe(422); const d = await h.ok(h.as("luis")("POST", `/cases/${id}/documents`, h.file("income"))); const r = await h.as("luis")("GET", `/documents/${d.id}`); expect(r.headers.get("content-disposition")).toContain("attachment"); expect(Buffer.from((await h.owner("select content_enc c from documents where id=$1", [d.id]))[0]!.c).includes("Sample document")).toBe(false); });
});

describe("changing the configuration", () => {
  const T = () => `/types/${h.types.home_repair}`, dana = (m: string, p: string, b?: unknown) => h.as("dana")(m, p, b), edit = async (f: (c: any) => void) => { const d = await h.ok(dana("GET", T() + "/draft")); f(d.draft); return h.ok(dana("PUT", T() + "/draft", { rev: d.rev, config: d.draft })); };
  it("a draft changes nothing until it is published, then applies to cases already open", async () => {
    const id = await h.caseAt("review", { income: 5000000 }); expect(await st(h.act("luis", id, "eligible"))).toBe(422);
    const r = await edit((c) => { c.checks.find((x: any) => x.key === "income").rule = 'sum(household.income) <= table("poverty", size) * 4'; c.sections[1].fields.push({ key: "pets", label: "Any pets?", type: "yesno" }); }); expect(r.problems).toEqual([]); expect(await st(h.act("luis", id, "eligible"))).toBe(422);
    await h.ok(dana("POST", T() + "/publish", { rev: r.rev, note: "Raise income limit" })); await h.ok(h.as("luis")("PUT", `/cases/${id}/sections/home`, { pets: true })); await h.ok(h.act("luis", id, "eligible")); expect((await h.get(id)).actions[0].version).toBe(2);
    await h.ok(dana("POST", T() + "/restore", { version: 1 })); const d = await h.ok(dana("GET", T() + "/draft")); expect(d.draft.checks.find((x: any) => x.key === "income").rule).toContain("2.5"); expect(d.versions).toHaveLength(2); await h.ok(dana("POST", T() + "/publish", { rev: d.rev }));
  });
  it("won't publish something broken or that strands open cases", async () => {
    await h.caseAt("audit"); const messages = async (f: (c: any) => void) => { const r = await edit(f), out = r.problems.map((p: any) => p.message).join("\n"); expect(await st(dana("POST", T() + "/publish", { rev: r.rev }))).toBe(422); await h.ok(dana("POST", T() + "/restore", { version: 1 })); return out; };
    expect(await messages((c) => { c.checks[0].rule = "nothing = 1"; })).toContain("no question called"); expect(await messages((c) => { c.stages = c.stages.filter((s: any) => s.key !== "audit"); })).toContain('at "Energy audit"'); expect(await messages((c) => { c.sections[2].fields[0].type = "text"; })).toContain("already has answers"); expect(await messages((c) => { c.costs.budget = 1; })).toContain("budget is less");
  });
  it("refuses a stale edit, and anyone but an administrator", async () => { const d = await h.ok(dana("GET", T() + "/draft")); await edit(() => {}); expect(await st(dana("PUT", T() + "/draft", { rev: d.rev, config: d.draft }))).toBe(409); for (const w of ["luis", "marcus", "robin", "morgan"]) expect(await st(h.as(w)("GET", T() + "/draft")), w).toBe(403); });
  it("adds a case type from a template, invisible to staff until published", async () => {
    const { id } = await h.ok(h.as("alana")("POST", "/types", { template: "home_repair" })), seen = async (w: string) => (await h.ok(h.as(w)("GET", "/me"))).types.map((t: any) => t.id); expect(await seen("alana")).toContain(id); expect(await seen("mina")).not.toContain(id); expect(await st(h.as("mina")("POST", "/cases", { type: id, answers: h.home() }))).toBe(404);
    const d = await h.ok(h.as("alana")("GET", `/types/${id}/draft`)); expect(d.problems).toEqual([]); await h.ok(h.as("alana")("POST", `/types/${id}/publish`, { rev: d.rev })); await h.ok(h.as("mina")("POST", "/cases", { type: id, answers: h.home() }));
  });
  it("protects roles in use", async () => { const roles = (await h.ok(dana("GET", "/me"))).roles; expect((await dana("PUT", "/roles", roles.filter((r: any) => r.key !== "inspector"))).body.error).toContain("Inspector"); expect((await dana("PUT", "/roles", roles.map((r: any) => (r.key === "admin" ? { ...r, admin: false } : r)))).status).toBe(409); await h.ok(dana("PUT", "/roles", [...roles, { key: "auditor", label: "Auditor", scope: "all", readOnly: true }])); });
  it("sets up a new customer from templates, separate from the start", async () => {
    await h.ok(h.as("pat")("POST", "/workspaces", { name: "New Nonprofit", slug: "newnp", adminName: "Eve", adminEmail: "eve@newnp.example", templates: ["workforce", "blank"] })); const eve = h.as("eve@newnp.example"), me = await h.ok(eve("GET", "/me"));
    expect(me.types).toHaveLength(2); expect(me.roles.map((r: any) => r.key)).toEqual(expect.arrayContaining(["admin", "caseworker", "instructor"])); expect((await eve("GET", "/cases")).body).toEqual([]); expect((await eve("GET", "/users")).body).toHaveLength(1);
  });
});

describe("the record", () => {
  it("keeps every change and can't be rewritten", async () => {
    const id = await h.caseAt("audit"), log = (await h.as("luis")("GET", `/cases/${id}/history`)).body; expect(log.length).toBeGreaterThan(8); expect(log.every((r: any) => r.actor)).toBe(true); expect(JSON.stringify(log)).toContain("protected"); expect(JSON.stringify(log)).not.toContain("987654321");
    for (const t of ["actions", "ledger", "audit_log", "case_type_versions"]) await expect(h.owner(`delete from ${t}`), t).rejects.toThrow(/append-only/);
  });
  it("exports safely to a spreadsheet", async () => { await h.ok(h.as("luis")("POST", "/cases", { type: h.types.home_repair, answers: h.home({ last_name: "=HYPERLINK(1)" }) })); const r = await h.as("dana")("GET", `/types/${h.types.home_repair}/cases.csv`); expect(r.body).toContain("'=HYPERLINK(1)"); expect(r.body).not.toContain("account number"); });
});
