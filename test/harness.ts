import { readFileSync } from "node:fs";
import { PGlite } from "@electric-sql/pglite";
import pg from "pg";
import { createApp } from "../src/server/app";
import { Vault } from "../src/server/crypto";
import { pgliteDb, poolDb, type Db, type Q } from "../src/server/db";
import { SAMPLE_API_KEY, SAMPLE_PDF, seedBasics } from "../src/server/seed";
import { SAMPLE_OPERATOR, SAMPLE_WORKSPACES } from "../src/samples";

const schema = readFileSync("db/schema.sql", "utf8");
/** A fresh database per test file. Set TEST_DATABASE_URL (a superuser) to use a real Postgres server instead of the in-process one. */
export async function harness() {
  let db: Db, owner: Q, stop: () => Promise<unknown>;
  const url = process.env.TEST_DATABASE_URL;
  if (url) {
    pg.types.setTypeParser(1082, (s) => s); pg.types.setTypeParser(20, Number);
    const name = "t_" + crypto.randomUUID().replace(/-/g, ""), root = new pg.Client(url);
    await root.connect();
    await root.query("select pg_advisory_lock(1)"); // roles are shared by the whole server
    await root.query(`do $$ begin if not exists (select 1 from pg_roles where rolname='cm_api') then create role cm_api nologin; end if; if not exists (select 1 from pg_roles where rolname='cm_login') then create role cm_login login password 'test' in role cm_api; end if; end $$`);
    await root.query(`create database ${name}`);
    await root.query("select pg_advisory_unlock(1)");
    const u = new URL(url); u.pathname = "/" + name;
    const own = new pg.Pool({ connectionString: u.href, max: 2 });
    await own.query(schema);
    u.username = "cm_login"; u.password = "test";
    db = poolDb(new pg.Pool({ connectionString: u.href, max: 8 }));
    owner = async (s, p) => (await own.query(s, p as any[])).rows;
    stop = async () => { await db.close(); await own.end(); await new Promise((r) => setTimeout(r, 200)); await root.query(`drop database ${name} with (force)`); await root.end(); };
  } else {
    const lite = await PGlite.create();
    await lite.exec(schema);
    db = pgliteDb(lite); owner = async (s, p) => (await lite.query(s, p as any[])).rows as any[]; stop = () => lite.close();
  }
  await seedBasics(owner);
  let now = "2026-12-30";
  const app = createApp({ db, vault: await Vault.open(btoa("k".repeat(32))), baseUrl: "http://test", sampleSignIn: true, today: () => now });
  const tokens = new Map<string, string>();
  const send = async (headers: Record<string, string>, method: string, path: string, body?: unknown) => {
    const r = await app.request(path, { method, headers, body: method === "GET" ? undefined : body instanceof FormData ? body : JSON.stringify(body ?? {}) });
    const t = await r.text();
    let j: any = t; try { j = JSON.parse(t); } catch { /* not JSON */ }
    return { status: r.status, body: j, headers: r.headers };
  };
  const as = (who: string) => async (method: string, path: string, body?: unknown) => {
    const email = who.includes("@") ? who : who === "pat" ? SAMPLE_OPERATOR[1] : SAMPLE_WORKSPACES.flatMap((w) => w.people.map((p) => p[1] as string)).find((e) => e.startsWith(who + "@"))!;
    if (!tokens.has(who)) tokens.set(who, (await send({}, "POST", "/api/sample-sign-in", { email })).body.token);
    return send({ "x-sample-session": tokens.get(who)!, "x-requested-with": "case-manager" }, method, "/api" + path, body);
  };
  const partner = (method: string, path: string, body?: unknown) => send({ authorization: "Bearer " + SAMPLE_API_KEY }, method, "/api/v1" + path, body);
  const applicant = (url: string) => (method: string, path: string, body?: unknown) => send({ "x-apply-token": url.split("#apply-")[1]!, "x-requested-with": "case-manager" }, method, "/api" + path, body);

  let n = 0;
  const ok = async (p: Promise<{ status: number; body: any }>) => { const r = await p; if (r.status >= 300) throw new Error(`${r.status} ${JSON.stringify(r.body)}`); return r.body; };
  const home = (over = {}) => ({ first_name: "Test", last_name: "Household", address: `${++n} Main St`, city: "Cleveland", zip: "44109", county: "Cuyahoga", ...over });
  const file = (kind: string, bytes: Uint8Array = SAMPLE_PDF, name = "proof.pdf") => { const f = new FormData(); f.set("kind", kind); f.set("file", new File([bytes as BlobPart], name)); return f; };
  const types = Object.fromEntries((await owner("select template, id from case_types")).map((t) => [t.template, t.id])) as Record<"home_repair" | "emergency_assistance" | "workforce", string>;
  const act = (who: string, id: string, action: string, answers: object = {}, exception?: string) => as(who)("POST", `/cases/${id}/act/${action}`, { answers, exception });
  const get = async (id: string, who = "luis") => ok(as(who)("GET", `/cases/${id}`));
  const doTask = async (id: string, key: string, role: string, who: string, answers: object, items: object[] = []) => {
    await ok(as("luis")("POST", `/cases/${id}/tasks`, { key, assignee: (await get(id)).people.find((p: any) => p.role === role).id }));
    await ok(as(who)("POST", `/tasks/${(await get(id)).tasks.find((t: any) => t.key === key && !t.done_at).id}/complete`, { answers, items }));
  };
  /** Takes a new Lakeshore home as far as the given step. */
  const caseAt = async (stage: string, o: { income?: number; estimate?: number } = {}) => {
    const luis = as("luis"), id: string = (await ok(luis("POST", "/cases", { type: types.home_repair, answers: home() }))).id;
    if (stage === "application") return id;
    await ok(luis("PUT", `/cases/${id}/sections/home`, { utility: "Ohio Edison", utility_account: "987654321", property_type: "Single-family house", tenure: "Own", for_sale: false, foreclosure: false }));
    await ok(luis("PUT", `/cases/${id}/sections/income`, { size: 1, household: [{ name: "Test", income: o.income ?? 2000000 }] }));
    const docs = [await ok(luis("POST", `/cases/${id}/documents`, file("income"))), await ok(luis("POST", `/cases/${id}/documents`, file("bill")))];
    await ok(act("luis", id, "submit", { signed: "Test" })); for (const x of docs) await ok(luis("POST", `/documents/${x.id}/review`, { accept: true }));
    if (stage === "review") return id;
    await ok(act("luis", id, "eligible")); if (stage === "audit") return id;
    await doTask(id, "audit", "inspector", "robin", { visited: now }, [{ code: "ATTIC", estimate: o.estimate ?? 500000 }]); await ok(act("luis", id, "audited")); if (stage === "approval") return id;
    const m = (await get(id)).items[0]; await ok(as("priya")("POST", `/items/${m.id}/decide`, { approve: true })); await ok(act("priya", id, "order")); if (stage === "work") return id;
    await doTask(id, "install", "contractor", "casey", {}); await ok(as("casey")("POST", `/items/${m.id}/complete`, { date: now, finalCost: m.estimate - 1000 })); await ok(act("casey", id, "work_done")); if (stage === "inspection") return id;
    await doTask(id, "inspection", "inspector", "robin", { visited: now, result: "Pass" }); await ok(act("luis", id, "passed"));
    return id;
  };
  return { db, owner, app, as, partner, applicant, home, file, ok, types, act, get, doTask, caseAt, stop, setToday: (d: string) => { now = d; } };
}
