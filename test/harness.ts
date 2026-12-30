import { readFileSync } from "node:fs";
import { PGlite } from "@electric-sql/pglite";
import pg from "pg";
import { createApp } from "../src/server/app";
import { Vault } from "../src/server/crypto";
import { pgliteDb, poolDb, type Db, type Q } from "../src/server/db";
import { SAMPLE_API_KEY, SAMPLE_PDF, seedBasics } from "../src/server/seed";

const schema = readFileSync("db/schema.sql", "utf8");
/** A fresh database per test file. Set TEST_DATABASE_URL (a superuser) to use a real Postgres server instead of the in-process one. */
export async function harness() {
  let db: Db, owner: Q, stop: () => Promise<unknown>;
  const url = process.env.TEST_DATABASE_URL;
  if (url) {
    pg.types.setTypeParser(1082, (s) => s);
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
    const email = { dana: "dana@opae.example", morgan: "morgan@opae.example" }[who] ?? who + "@" + ({ priya: "lakeshore", luis: "lakeshore", casey: "lakeshore", robin: "lakeshore" }[who] ?? ({ helen: "maumee", andre: "maumee", jo: "maumee", sam: "maumee" }[who] ?? "steelvalley")) + ".example";
    if (!tokens.has(who)) tokens.set(who, (await send({}, "POST", "/api/sample-sign-in", { email })).body.token);
    return send({ "x-sample-session": tokens.get(who)!, "x-requested-with": "case-manager" }, method, "/api" + path, body);
  };
  const partner = (method: string, path: string, body?: unknown) => send({ authorization: "Bearer " + SAMPLE_API_KEY }, method, "/api/v1" + path, body);
  const applicant = (url: string) => (method: string, path: string, body?: unknown) => send({ "x-apply-token": url.split("#apply-")[1]!, "x-requested-with": "case-manager" }, method, "/api" + path, body);

  let n = 0;
  const home = (over = {}) => ({ firstName: "Test", lastName: "Household", address: `${++n} Main St`, city: "Cleveland", zip: "44109", county: "Cuyahoga", ...over });
  const file = (kind: string, bytes: Uint8Array = SAMPLE_PDF, name = "proof.pdf") => { const f = new FormData(); f.set("kind", kind); f.set("file", new File([bytes as BlobPart], name)); return f; };
  const ok = async (p: Promise<{ status: number; body: any }>) => { const r = await p; if (r.status >= 300) throw new Error(`${r.status} ${JSON.stringify(r.body)}`); return r.body; };
  /** Takes a new Lakeshore household as far as the given stage. */
  const caseAt = async (stage: string, o: { income?: number; estimate?: number } = {}) => {
    const luis = as("luis"), priya = as("priya");
    const { id } = await ok(luis("POST", "/cases", home()));
    if (stage === "application") return id as string;
    await ok(luis("PATCH", `/cases/${id}/application`, { householdSize: 1, utility: "The Illuminating Company", propertyType: "single_family", tenure: "own", forSale: false, inForeclosure: false }));
    await ok(luis("PUT", `/cases/${id}/members`, [{ name: "Test", relationship: "Applicant", annualIncome: o.income ?? 2000000 }]));
    const docs = [await ok(luis("POST", `/cases/${id}/documents`, file("income"))), await ok(luis("POST", `/cases/${id}/documents`, file("utility_bill")))];
    await ok(luis("POST", `/cases/${id}/submit`, { certifiedName: "Test" }));
    for (const x of docs) await ok(luis("POST", `/documents/${x.id}/review`, { accept: true }));
    if (stage === "review") return id as string;
    await ok(luis("POST", `/cases/${id}/decision`, { outcome: "eligible" }));
    const people = (await ok(luis("GET", `/cases/${id}`))).people; const who = (r: string) => people.find((p: any) => p.role === r).id;
    const visit = async () => { await ok(luis("POST", `/cases/${id}/visits`, { scheduledFor: now, assignee: who("inspector") })); return (await ok(luis("GET", `/cases/${id}`))).visits.find((v: any) => !v.completed_on).id; };
    if (stage === "audit") return id as string;
    await ok(as("robin")("POST", `/visits/${await visit()}/complete`, { completedOn: now, result: "pass", notes: "Fine", measures: [{ code: "ATTIC", estimate: o.estimate ?? 500000 }] }));
    if (stage === "approval") return id as string;
    const m = (await ok(luis("GET", `/cases/${id}`))).measures[0];
    await ok(priya("POST", `/measures/${m.id}/decide`, { approve: true }));
    await ok(luis("POST", `/cases/${id}/work-order`, { contractorId: who("contractor"), due: "2027-02-01" }));
    if (stage === "work") return id as string;
    await ok(as("casey")("POST", `/measures/${m.id}/install`, { installDate: now, finalCost: m.approved ?? m.estimate }));
    await ok(as("casey")("POST", `/cases/${id}/work-complete`));
    if (stage === "inspection") return id as string;
    await ok(as("robin")("POST", `/visits/${await visit()}/complete`, { completedOn: now, result: "pass", notes: "Good" }));
    return id as string;
  };
  return { db, owner, app, as, partner, applicant, home, file, ok, caseAt, stop, setToday: (d: string) => { now = d; } };
}
