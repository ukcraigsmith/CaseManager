import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { harness } from "./harness";
let h: Awaited<ReturnType<typeof harness>>, type: string, lily: string, omar: string;
beforeAll(async () => {
  h = await harness(); type = (h.types as any).community_outreach; const team = await h.ok(h.as("nora")("GET", "/volunteering/team")); [lily, omar] = ["Lily", "Omar"].map((n) => team.find((v: any) => v.name.startsWith(n)).id) as [string, string];
}, 60000);
afterAll(() => h.stop());
const st = async (p: Promise<{ status: number }>) => (await p).status, clear = (id: string, until: string | null = "2027-06-01") => h.ok(h.as("nora")("PUT", `/volunteering/team/${id}/clearance`, { until }));
let n = 0;
const family = async (ask: string | null = "Bring a box to a family of two") => { const id = (await h.ok(h.as("ben")("POST", "/cases", { type, answers: { first_name: "Ann", last_name: `Secret${++n}`, address: "9 Hidden Ln", needs: ["Rent or bills"], about: "Private story" } }))).id as string; if (ask) await h.ok(h.as("ben")("POST", `/cases/${id}/tasks`, { key: "visit", ask })); return id; };
const mine = (who: string) => h.ok(h.as(who)("GET", "/volunteering/mine")), request = async (caseId: string) => (await h.ok(h.as("ben")("GET", `/cases/${caseId}`))).tasks[0].id as string;
const shift = async (more = {}) => { const title = `Shift ${++n}`; await h.ok(h.as("nora")("POST", "/volunteering/shifts", { title, date: "2027-01-05", starts: "09:00", ends: "11:30", spots: 1, ...more })); return (await h.ok(h.as("nora")("GET", "/volunteering/shifts"))).shifts.filter((s: any) => s.title === title); };

describe("household requests", () => {
  it("shows volunteers only what staff wrote, and the household only to the one who takes it, until it's done", async () => {
    await clear(lily); const id = await family(), before = JSON.stringify(await mine("lily")), t = await request(id);
    expect(before).toContain("Bring a box"); for (const x of ["Secret", "Hidden", "Private", id, "CO-0"]) expect(before).not.toContain(x);
    expect(await st(h.as("lily")("GET", `/cases/${id}`))).toBe(404);
    expect((await h.ok(h.as("lily")("POST", `/volunteering/requests/${t}/take`))).caseId).toBe(id);
    const seen = await h.ok(h.as("lily")("GET", `/cases/${id}`)); expect(seen.sections.household.address).toBe("9 Hidden Ln"); expect(seen.sections.needs_form).toBeUndefined(); expect(JSON.stringify(seen)).not.toContain("Private story"); expect(seen.notes).toBeUndefined();
    expect(await st(h.as("omar")("GET", `/cases/${id}`))).toBe(404);
    await h.ok(h.as("lily")("POST", `/tasks/${t}/complete`, { answers: { date: "2026-12-29", outcome: "Delivered or visited" }, hours: 1.25 }));
    expect(await st(h.as("lily")("GET", `/cases/${id}`))).toBe(404);
    const d = await mine("lily"); expect(d.hours[0]).toMatchObject({ hours: 1.25, on_date: "2026-12-29", status: "waiting", what: "Delivery or visit" }); expect(JSON.stringify(d)).not.toContain("Secret");
  });
  it("needs clearance, which only a coordinator can give", async () => {
    await clear(omar, null); const id = await family(), t = await request(id), take = () => h.as("omar")("POST", `/volunteering/requests/${t}/take`);
    expect(await st(take())).toBe(403); expect(await st(h.as("ben")("POST", `/cases/${id}/tasks`, { key: "visit", assignee: omar }))).toBe(422);
    expect(await st(h.as("omar")("PUT", `/volunteering/team/${omar}/clearance`, { until: "2030-01-01" }))).toBe(403); expect(await st(h.as("ben")("PUT", `/volunteering/team/${omar}/clearance`, { until: "2030-01-01" }))).toBe(403);
    await clear(omar, "2026-12-29"); expect(await st(take())).toBe(403); await clear(omar, "2026-12-30"); expect(await st(take())).toBe(200);
  });
  it("goes to one volunteer even if two press at once, and can be given back", async () => {
    await clear(lily); await clear(omar); const id = await family(), t = await request(id), r = await Promise.all(["lily", "omar"].map((w) => h.as(w)("POST", `/volunteering/requests/${t}/take`)));
    expect(r.map((x) => x.status).sort()).toEqual([200, 409]); const [won, lost] = r[0]!.status === 200 ? ["lily", "omar"] : ["omar", "lily"];
    expect(await st(h.as(lost!)("POST", `/volunteering/requests/${t}/give-back`))).toBe(404); await h.ok(h.as(won!)("POST", `/volunteering/requests/${t}/give-back`));
    expect(await st(h.as(won!)("GET", `/cases/${id}`))).toBe(404); expect((await mine(lost!)).requests.some((x: any) => x.id === t)).toBe(true);
  });
  it("ends when the case ends", async () => {
    await clear(lily); const id = await family(), t = await request(id); await h.ok(h.as("lily")("POST", `/volunteering/requests/${t}/take`)); const open = await family(), o = await request(open);
    for (const x of [id, open]) await h.ok(h.act("ben", x, "close", { reason: "Moved" })); expect(await st(h.as("lily")("GET", `/cases/${id}`))).toBe(404); expect((await mine("lily")).requests.some((x: any) => x.id === o)).toBe(false); expect(await st(h.as("lily")("POST", `/volunteering/requests/${o}/take`))).toBe(404);
  });
  it("lets a coordinator run volunteering without seeing households", async () => {
    const id = await family(), d = await h.ok(h.as("nora")("GET", "/volunteering/shifts")); expect(d.requests.length).toBeGreaterThan(0); expect(JSON.stringify(d)).not.toContain(id); expect(JSON.stringify(d)).not.toContain("Secret"); expect(await st(h.as("nora")("GET", `/cases/${id}`))).toBe(404); expect(await h.ok(h.as("nora")("GET", "/cases"))).toEqual([]);
    expect((await h.ok(h.as("ruth")("GET", "/volunteering/shifts"))).requests.some((r: any) => r.case_id === id)).toBe(true);
  });
});

describe("shifts and hours", () => {
  it("never fills a shift past its spots, even at the same moment", async () => {
    const [s] = await shift(), r = await Promise.all(["lily", "omar"].map((w) => h.as(w)("POST", `/volunteering/shifts/${s.id}/join`))); expect(r.map((x) => x.status).sort()).toEqual([201, 409]);
    const won = r[0]!.status === 201 ? "lily" : "omar"; await h.ok(h.as(won)("POST", `/volunteering/shifts/${s.id}/leave`)); await h.ok(h.as("lily")("POST", `/volunteering/shifts/${s.id}/join`)); expect(await st(h.as("lily")("POST", `/volunteering/shifts/${s.id}/join`))).toBe(409);
    expect(await st(h.as("omar")("POST", `/volunteering/shifts/${s.id}/leave`, { userId: lily }))).toBe(409); // the id is ignored: volunteers act for themselves
  });
  it("repeats weekly, and refuses cancelled shifts and impossible times", async () => {
    const s = await shift({ weeks: 3, spots: 5 }); expect(s.map((x: any) => x.on_date)).toEqual(["2027-01-05", "2027-01-12", "2027-01-19"]); const { id, on_date, title, starts, ends, spots } = s[0];
    await h.ok(h.as("nora")("PUT", `/volunteering/shifts/${id}`, { title, date: on_date, starts, ends, spots, cancelled: true })); expect(await st(h.as("lily")("POST", `/volunteering/shifts/${id}/join`))).toBe(409);
    expect(await st(h.as("nora")("POST", "/volunteering/shifts", { title: "x", date: "2027-01-05", starts: "12:00", ends: "11:00", spots: 1 }))).toBe(422); expect(await st(h.as("lily")("POST", "/volunteering/shifts", { title: "x", date: "2027-01-05", starts: "10:00", ends: "11:00", spots: 1 }))).toBe(403);
  });
  it("counts hours once, after a coordinator has checked them", async () => {
    const [s] = await shift(); await h.ok(h.as("omar")("POST", `/volunteering/shifts/${s.id}/join`)); const before = (await mine("omar")).total; expect((await h.ok(h.as("nora")("GET", "/volunteering/hours"))).check.some((x: any) => x.title === s.title)).toBe(false);
    h.setToday("2027-01-05"); try {
      const g = (await h.ok(h.as("nora")("GET", "/volunteering/hours"))).check.find((x: any) => x.title === s.title); expect(g.hours).toBe(2.5); const came = () => h.as("nora")("POST", `/volunteering/signups/${g.id}/outcome`, { came: true, hours: 2.5 });
      expect((await Promise.all([came(), came()])).map((x) => x.status).sort()).toEqual([200, 409]); expect((await mine("omar")).total).toBe(2.5);
      await h.ok(h.as("omar")("POST", "/volunteering/hours", { date: "2027-01-04", hours: 1, what: "Bread run" })); const w = (await mine("omar")).hours.find((x: any) => x.what === "Bread run"); expect((await mine("omar")).total).toBe(2.5);
      expect(await st(h.as("omar")("POST", `/volunteering/hours/${w.id}/decide`, { confirm: true }))).toBe(403); expect(await st(h.as("lily")("DELETE", `/volunteering/hours/${w.id}`))).toBe(409); await h.ok(h.as("nora")("POST", `/volunteering/hours/${w.id}/decide`, { confirm: true })); expect((await mine("omar")).total).toBe(3.5); expect(await st(h.as("omar")("DELETE", `/volunteering/hours/${w.id}`))).toBe(409);
      expect((await h.as("nora")("GET", "/volunteering/hours.csv")).body).toContain("Omar Haddad,Bread run,1,confirmed");
    } finally { h.setToday("2026-12-30"); } expect(before).toBe(0);
  });
});

describe("who can do what", () => {
  it("lets a coordinator add and turn off volunteers, and nobody else", async () => {
    const nora = h.as("nora"), add = (role: string) => nora("POST", "/users", { name: "New", email: `new-${role}@x.example`, role, orgId: null, active: true }); expect(await st(add("volunteer"))).toBe(201); for (const r of ["admin", "caseworker", "coordinator"]) expect(await st(add(r))).toBe(403);
    const v = (await h.ok(nora("GET", "/volunteering/team"))).find((x: any) => x.name === "New"); await h.ok(nora("PUT", `/users/${v.id}`, { name: "New", email: v.email, role: "volunteer", orgId: null, active: false }));
    const ben = (await h.ok(h.as("ruth")("GET", "/users"))).find((u: any) => u.name === "Ben Ashworth"); expect([403, 404]).toContain(await st(nora("PUT", `/users/${ben.id}`, { name: "Ben", email: ben.email, role: "volunteer", orgId: null, active: true }))); expect(await st(nora("GET", "/users"))).toBe(403);
  });
  it("is off for customers that don't use it, and for staff who aren't part of it", async () => { for (const w of ["alana", "ben", "dana"]) { expect(await st(h.as(w)("GET", "/volunteering/shifts"))).toBe(403); expect(await st(h.as(w)("GET", "/volunteering/mine"))).toBe(403); } });
  it("holds in the database too, with the app's checks out of the way", async () => {
    await h.ok(h.as("lily")("PUT", "/volunteering/profile", { phone: "555-1", skills: null, availability: [], emergency: null })); await shift();
    const ws = (await h.owner("select id from workspaces where slug='grace'"))[0]!.id, other = (await h.owner("select id from workspaces where slug='harbor'"))[0]!.id, base = { actor: "t", scope: "assigned" as const, ws, userId: omar, volunteering: "volunteer" as const };
    const count = (ctx: object, t: string) => h.db.tx({ ...base, ...ctx }, async (q) => (await q(`select count(*)::int n from ${t}`))[0]!.n);
    expect(await count({}, "volunteers where id<>'" + omar + "'")).toBe(0); expect(await count({}, "volunteer_hours where user_id<>'" + omar + "'")).toBe(0); expect(await count({}, "shifts")).toBeGreaterThan(0);
    for (const t of ["shifts", "volunteers", "signups", "volunteer_hours"]) { expect(await count({ ws: other, volunteering: "coordinator", scope: "all" }, t)).toBe(0); expect(await count({ volunteering: "" }, t)).toBe(0); }
    const as = (ctx: object, sql: string) => h.db.tx({ ...base, ...ctx }, (q) => q(sql)); await expect(as({}, `update volunteers set cleared_until='2030-01-01' where id='${omar}'`)).rejects.toThrow(/coordinator/); await expect(as({}, `insert into volunteer_hours(workspace_id,user_id,on_date,hours,what,status) values ('${ws}','${omar}','2026-12-01',5,'x','confirmed')`)).rejects.toThrow(/row-level/); await expect(as({}, `insert into volunteer_hours(workspace_id,user_id,on_date,hours,what) values ('${ws}','${lily}','2026-12-01',5,'x')`)).rejects.toThrow(/row-level/);
    await expect(as({ volunteering: "coordinator" }, `insert into users(workspace_id,name,email,role) values ('${ws}','x','boss@x.example','admin')`)).rejects.toThrow(/row-level/);
  });
  it("won't let a volunteer role see every case", async () => { const roles = (await h.ok(h.as("ruth")("GET", "/me"))).roles; expect(await st(h.as("ruth")("PUT", "/roles", roles.map((r: any) => (r.key === "volunteer" ? { ...r, scope: "all" } : r))))).toBe(422); });
});
