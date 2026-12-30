import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { harness } from "./harness";
let h: Awaited<ReturnType<typeof harness>>;
beforeAll(async () => { h = await harness(); }, 60000);
afterAll(() => h.stop());
const stage = async (id: string) => (await h.as("dana")("GET", `/cases/${id}`)).body.case.stage;

describe("hand-off from EmpowerSaves", () => {
  it("creates and routes a case once, however often it is sent", async () => {
    const x = { ...h.home({ county: "Lucas" }), externalId: "ES-1", householdSize: 3, campaign: "Text 1", energyProfile: { kwh: 9000 } };
    const a = await h.partner("POST", "/handoffs", x), b = await h.partner("POST", "/handoffs", x);
    expect([a.status, a.body.outcome, b.status]).toEqual([201, "routed", 200]);
    expect(b.body.caseId).toBe(a.body.caseId);
    expect((await h.as("helen")("GET", `/cases/${a.body.caseId}`)).body.application.household_size).toBe(3);
  });
  it("flags the same home written another way", async () => {
    await h.partner("POST", "/handoffs", { ...h.home({ address: "77 North Elm Street", county: "Lucas" }), externalId: "ES-2" });
    const r = await h.partner("POST", "/handoffs", { ...h.home({ address: "77 N. Elm St", county: "Lucas" }), externalId: "ES-3" });
    expect(r.body).toMatchObject({ outcome: "duplicate", caseId: null });
  });
  it("holds a household nobody serves for OPAE to assign", async () => {
    const r = await h.partner("POST", "/handoffs", { ...h.home({ county: "Marion" }), externalId: "ES-4" });
    expect(r.body.outcome).toBe("unrouted");
    const org = (await h.as("dana")("GET", "/orgs")).body[0];
    expect((await h.as("dana")("POST", `/cases/${r.body.caseId}/route`, { orgId: org.id })).status).toBe(200);
    expect((await h.as("dana")("GET", "/integration")).body.handoffs.find((x: any) => x.external_id === "ES-4").resolved).toBe(true);
  });
  it("returns status until it is acknowledged", async () => {
    const { events } = (await h.partner("GET", "/status-events")).body;
    expect(events.map((e: any) => e.status)).toContain("assigned");
    await h.partner("POST", "/status-events/ack", { ids: events.map((e: any) => e.id) });
    expect((await h.partner("GET", "/status-events")).body.events).toEqual([]);
  });
  it("refuses a wrong key and bad data", async () => {
    expect((await h.app.request("/api/v1/status-events", { headers: { authorization: "Bearer nope" } })).status).toBe(401);
    expect((await h.partner("POST", "/handoffs", { ...h.home({ county: "Kent" }), externalId: "ES-9" })).status).toBe(422);
  });
  it("gives the household a link to its own application and nothing else", async () => {
    const a = (await h.partner("POST", "/handoffs", { ...h.home({ county: "Lucas" }), externalId: "ES-5" })).body, me = h.applicant(a.applicationUrl);
    expect((await me("PATCH", `/cases/${a.caseId}/application`, { householdSize: 1, utility: "Toledo Edison", utilityAccount: "12345", propertyType: "single_family", tenure: "own", forSale: false, inForeclosure: false })).status).toBe(200);
    expect((await me("POST", `/cases/${a.caseId}/submit`, { certifiedName: "T" })).body.error).toMatch(/everyone in the household.*proof of income/);
    const mine = (await me("GET", `/cases/${a.caseId}`)).body;
    expect(mine.application.utility_account).toBe("12345");
    for (const k of ["eligibility", "notes", "ledger", "measures"]) expect(mine).not.toHaveProperty(k);
    expect((await me("GET", `/cases/${await h.caseAt("application")}`)).status).toBe(404);
    for (const p of ["/cases", "/orgs", "/ledger", "/reports", "/users"]) expect((await me("GET", p)).status).toBe(403);
    expect(JSON.stringify(await h.owner("select * from applications"))).not.toContain("12345");
  });
});

describe("who can see and do what", () => {
  it("keeps each organization to its own households", async () => {
    const id = await h.caseAt("review"), doc = (await h.as("luis")("GET", `/cases/${id}`)).body.documents[0].id;
    expect((await h.as("helen")("GET", `/cases/${id}`)).status).toBe(404);
    expect((await h.as("helen")("GET", `/documents/${doc}`)).status).toBe(404);
    expect((await h.as("helen")("POST", `/cases/${id}/decision`, { outcome: "eligible" })).status).toBe(404);
    expect((await h.as("helen")("GET", `/cases/${id}/history`)).body).toEqual([]);
    expect((await h.as("helen")("GET", "/reports/homes.csv")).body).not.toContain("Lakeshore");
    expect((await h.as("morgan")("GET", `/cases/${id}`)).status).toBe(200);
  });
  it("is enforced by the database, not only by the app", async () => {
    const orgs = await h.owner("select id from orgs order by name"), ctx = { role: "agency_staff", actor: "x", orgId: orgs[1]!.id, userId: orgs[1]!.id };
    const mine = await h.db.tx(ctx, (q) => q("select distinct org_id from cases"));
    expect(mine.map((r) => r.org_id)).toEqual([orgs[1]!.id]);
    expect(await h.db.tx(null, (q) => q("select * from cases"))).toEqual([]);
    await expect(h.db.tx({ role: "opae_admin", actor: "x" }, (q) => q("delete from ledger"))).rejects.toThrow(/permission denied/);
    await expect(h.db.tx({ role: "opae_admin", actor: "x" }, (q) => q("select * from sessions"))).rejects.toThrow(/permission denied/);
    await expect(h.db.tx({ role: "opae_viewer", actor: "x" }, (q) => q("update cases set first_name='x'"))).rejects.toThrow(/row-level security/);
  });
  it("shows contractors only their jobs, without income or documents", async () => {
    const id = await h.caseAt("work"), other = await h.caseAt("review");
    const r = (await h.as("casey")("GET", `/cases/${id}`)).body;
    expect(r.measures).toHaveLength(1);
    for (const k of ["application", "members", "documents", "eligibility", "decisions", "ledger", "notes"]) expect(r).not.toHaveProperty(k);
    expect((await h.as("casey")("GET", `/cases/${other}`)).status).toBe(404);
    expect((await h.as("casey")("GET", `/cases/${id}/history`)).status).toBe(403);
  });
  it("needs a session and the anti-forgery header, and signs out", async () => {
    expect((await h.app.request("/api/cases")).status).toBe(401);
    expect((await h.app.request("/api/cases", { method: "POST", body: "{}" })).status).toBe(403);
    await h.as("nina")("POST", "/sign-out");
    expect((await h.as("nina")("GET", "/me")).status).toBe(401);
  });
  it("lets managers add people only to their own organization", async () => {
    const orgs = (await h.as("dana")("GET", "/orgs")).body, u = { name: "New", email: "new@x.example", role: "agency_staff", active: true };
    const own = orgs.find((o: any) => o.name.startsWith("Lakeshore")).id, other = orgs.find((o: any) => o.name.startsWith("Maumee")).id;
    expect((await h.as("priya")("POST", "/users", { ...u, orgId: other })).status).toBe(403);
    expect((await h.as("priya")("POST", "/users", { ...u, role: "opae_admin", orgId: null })).status).toBe(403);
    expect((await h.as("priya")("POST", "/users", { ...u, orgId: own })).status).toBe(201);
    expect((await h.as("luis")("POST", "/users", { ...u, email: "b@x.example", orgId: own })).status).toBe(403);
  });
});

describe("eligibility decisions", () => {
  it("need every check to pass unless OPAE records an exception", async () => {
    const id = await h.caseAt("review", { income: 9000000 });
    expect((await h.as("priya")("POST", `/cases/${id}/decision`, { outcome: "eligible", reason: "x" })).status).toBe(403);
    expect((await h.as("dana")("POST", `/cases/${id}/decision`, { outcome: "eligible" })).status).toBe(422);
    expect((await h.as("dana")("POST", `/cases/${id}/decision`, { outcome: "eligible", reason: "Approved by board" })).status).toBe(200);
    expect((await h.as("dana")("GET", `/cases/${id}`)).body.decisions[0]).toMatchObject({ override: true, by_name: "Dana Whitfield", program_version: 1 });
  });
  it("stores documents encrypted, returns them intact, and refuses other file types", async () => {
    const id = await h.caseAt("application"), luis = h.as("luis");
    const d = (await luis("POST", `/cases/${id}/documents`, h.file("income"))).body.id;
    const got = await luis("GET", `/documents/${d}`);
    expect(got.body).toMatch(/^%PDF/); expect(got.headers.get("content-disposition")).toMatch(/^attachment/);
    expect(Buffer.from((await h.owner("select content_enc c from documents where id=$1", [d]))[0]!.c).toString("latin1")).not.toContain("PDF");
    expect((await luis("POST", `/cases/${id}/documents`, h.file("income", new TextEncoder().encode("<script>"), "a.pdf"))).status).toBe(422);
  });
});

describe("work and money", () => {
  const money = async () => (await h.as("dana")("GET", "/ledger")).body.total;
  it("runs a job from audit to payment and balances the ledger", async () => {
    const before = await money(), id = await h.caseAt("payment");
    expect((await money()).committed - before.committed).toBe(500000);
    expect((await h.as("priya")("POST", `/cases/${id}/pay`, { reference: "x" })).status).toBe(403);
    expect((await h.as("dana")("POST", `/cases/${id}/pay`, { reference: "Check 1" })).status).toBe(200);
    expect((await h.as("dana")("POST", `/cases/${id}/pay`, { reference: "Check 1" })).status).toBe(409);
    const after = await money();
    expect([after.committed - before.committed, after.disbursed - before.disbursed]).toEqual([0, 500000]);
    const r = (await h.as("dana")("GET", "/reports")).body;
    expect(r.years[0]).toMatchObject({ homes: 1, paid: 500000 });
    expect((await h.as("dana")("GET", "/reports/public.csv")).body.split("\r\n")[1]).toBe("1,2026-06-01,2027-05-31,1,5000");
  });
  it("stops the proposer approving, and approvals over a cost limit", async () => {
    const id = await h.caseAt("approval"), dana = h.as("dana"), priya = h.as("priya");
    await priya("POST", `/cases/${id}/measures`, { code: "WALL", estimate: 100000 });
    const ms = (await dana("GET", `/cases/${id}`)).body.measures, wall = ms.find((m: any) => m.code === "WALL").id, attic = ms.find((m: any) => m.code === "ATTIC").id;
    expect((await priya("POST", `/measures/${wall}/decide`, { approve: true })).status).toBe(403);
    expect((await h.as("luis")("POST", `/measures/${attic}/decide`, { approve: true })).status).toBe(403);
    const { program, version } = (await dana("GET", "/me")).body;
    const capped = { ...program, measures: program.measures.map((m: any) => (m.code === "ATTIC" ? { ...m, cap: 400000 } : m)) };
    expect((await dana("PUT", "/program", { version, config: capped })).status).toBe(200);
    expect((await dana("PUT", "/program", { version, config: capped })).status).toBe(409);
    expect((await priya("POST", `/measures/${attic}/decide`, { approve: true })).status).toBe(403);
    expect((await dana("POST", `/measures/${attic}/decide`, { approve: true })).status).toBe(422);
    expect((await dana("POST", `/measures/${attic}/decide`, { approve: true, reason: "Large attic" })).status).toBe(200);
    expect((await h.as("luis")("POST", `/cases/${id}/work-order`, { contractorId: wall, due: "2027-01-31" })).status).toBe(409);
    await dana("PUT", "/program", { version: version + 1, config: program });
  });
  it("never commits more than the fund, even when approvals race", async () => {
    const dana = h.as("dana"), { program, version } = (await dana("GET", "/me")).body;
    const ids = [await h.caseAt("approval"), await h.caseAt("approval"), await h.caseAt("approval")];
    const used = Number((await h.owner("select sum(case kind when 'commit' then amount when 'release' then -amount else 0 end)::float8 s from ledger where fund='direct'"))[0]!.s);
    await dana("PUT", "/program", { version, config: { ...program, directBudget: used + 1000000 } });
    const ms = await Promise.all(ids.map(async (i) => (await dana("GET", `/cases/${i}`)).body.measures[0].id));
    const r = await Promise.all(ms.map((m) => h.as("priya")("POST", `/measures/${m}/decide`, { approve: true })));
    expect(r.map((x) => x.status).sort()).toEqual([200, 200, 409]);
    await dana("PUT", "/program", { version: version + 1, config: program });
  });
  it("releases commitments when a case is withdrawn, and pauses and resumes a deferred one", async () => {
    const before = await money(), id = await h.caseAt("work");
    await h.as("luis")("POST", `/cases/${id}/defer`, { reason: "Roof leak" }); expect(await stage(id)).toBe("deferred");
    await h.as("luis")("POST", `/cases/${id}/resume`); expect(await stage(id)).toBe("work");
    expect((await h.as("priya")("POST", `/cases/${id}/withdraw`, { reason: "Moved" })).status).toBe(200);
    expect((await money()).committed).toBe(before.committed);
  });
  it("sends work back after a failed inspection and holds costs to the approval", async () => {
    const id = await h.caseAt("inspection"), luis = h.as("luis"), k = (await luis("GET", `/cases/${id}`)).body;
    await luis("POST", `/cases/${id}/visits`, { scheduledFor: "2026-12-30", assignee: k.people.find((p: any) => p.role === "inspector").id });
    const v = (await luis("GET", `/cases/${id}`)).body.visits.find((v: any) => !v.completed_on).id;
    await h.as("robin")("POST", `/visits/${v}/complete`, { completedOn: "2026-12-30", result: "fail", notes: "Gap at hatch" });
    expect(await stage(id)).toBe("work");
    expect((await h.as("casey")("POST", `/measures/${k.measures[0].id}/install`, { installDate: "2026-12-30", finalCost: 500001 })).status).toBe(422);
  });
  it("records who changed what, and the record can't be edited", async () => {
    const id = await h.caseAt("review");
    const log = (await h.as("priya")("GET", `/cases/${id}/history`)).body;
    expect(log.some((x: any) => x.tbl === "documents" && x.actor === "Luis Ortega <luis@lakeshore.example>")).toBe(true);
    expect(JSON.stringify(log)).not.toContain("_enc");
    await expect(h.owner("update audit_log set actor='x'")).rejects.toThrow(/append-only/);
  });
  it("keeps spreadsheet formulas out of exports", async () => {
    await h.as("dana")("POST", "/ledger/admin", { amount: 100, memo: "=1+1", date: "2026-12-01" });
    expect((await h.as("dana")("GET", "/reports/ledger.csv")).body).toContain("'=1+1");
  });
});
