import { Hono, type Context } from "hono";
import { getCookie, setCookie, deleteCookie } from "hono/cookie";
import { HTTPException } from "hono/http-exception";
import { z } from "zod";
import type { Ctx, Db, Q, Row } from "./db";
import { randomToken, sha256, type Vault } from "./crypto";
import { ALL_STAGES, ProgramConfig, programYear, type Stage } from "../domain/program";
import { evaluate, incomeLimit, requiredDocuments, type Facts } from "../domain/eligibility";
import { route, type OrgLoad } from "../domain/routing";
import { OHIO_COUNTIES } from "../domain/counties";

export interface Deps {
  db: Db; vault: Vault; baseUrl: string;
  /** Lets people pick a sample user instead of signing in. Never set in production. */
  sampleSignIn: boolean;
  today?: () => string;
  oidc?: { start(): Promise<{ url: string; state: string }>; finish(url: URL, state: string): Promise<string> };
}
interface Me extends Ctx { name: string; email?: string; orgName?: string | null }
type Env = { Variables: { me: Me } };
type C = Context<Env>;

const fail = (status: 400 | 401 | 403 | 404 | 409 | 422, message: string): never => { throw new HTTPException(status, { message }); };
const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Use a date like 2027-01-31").refine((s) => !Number.isNaN(Date.parse(s)) && new Date(s).toISOString().slice(0, 10) === s, "That date doesn't exist");
const text = (max = 200) => z.string().trim().min(1).max(max);
const opt = (max = 200) => z.string().trim().max(max).nullish().transform((s) => s || null);
const cents = z.number().int().positive().max(2_000_000_000);
const uuid = z.string().uuid();
const HOURS = 12, MAX_FILE = 10 * 1024 * 1024;

const Contact = z.object({
  firstName: text(80), lastName: text(80), phone: opt(30), email: z.email().nullish().or(z.literal("").transform(() => null)),
  address: text(), city: text(80), zip: z.string().trim().regex(/^\d{5}(-\d{4})?$/, "Use a five-digit ZIP code"),
  county: z.string().refine((c) => OHIO_COUNTIES.includes(c), "Choose an Ohio county"),
});
const Answers = z.object({
  householdSize: z.number().int().min(1).max(30).nullable(),
  utility: opt(80), utilityAccount: opt(40), propertyType: opt(40),
  tenure: z.enum(["own", "rent"]).nullable(), forSale: z.boolean().nullable(), inForeclosure: z.boolean().nullable(),
  landlordName: opt(120), landlordContact: opt(120),
  phone: opt(30), email: z.email().nullish().or(z.literal("").transform(() => null)),
}).partial();
const Handoff = Contact.extend({
  externalId: text(100), campaign: opt(100), incomeBand: opt(60),
  householdSize: z.number().int().min(1).max(30).nullish(), utility: opt(80), propertyType: opt(40),
  tenure: z.enum(["own", "rent"]).nullish(), energyProfile: z.record(z.string(), z.unknown()).nullish(),
});

/** What EmpowerSaves is told as a case moves. */
const SIGNAL: Partial<Record<Stage, string>> = {
  review: "application_submitted", audit: "eligible", approval: "audit_completed", work: "measures_approved", inspection: "work_completed",
  payment: "inspection_passed", completed: "completed", deferred: "deferred", ineligible: "ineligible", withdrawn: "withdrawn", application: "application_reopened",
};

const dedupe = (address: string, zip: string) => {
  const short: Record<string, string> = { street: "st", avenue: "ave", road: "rd", drive: "dr", lane: "ln", boulevard: "blvd", court: "ct", place: "pl", north: "n", south: "s", east: "e", west: "w", apartment: "apt", unit: "apt" };
  return address.toLowerCase().replace(/#/g, " apt ").replace(/[^a-z0-9 ]/g, " ").split(/\s+/).filter(Boolean).map((w) => short[w] ?? w).join(" ") + "|" + zip.slice(0, 5);
};
const sniff = (b: Uint8Array) => {
  const at = (...x: number[]) => x.every((v, i) => b[i] === v);
  return at(0x25, 0x50, 0x44, 0x46) ? "application/pdf" : at(0x89, 0x50, 0x4e, 0x47) ? "image/png" : at(0xff, 0xd8, 0xff) ? "image/jpeg" : null;
};
const csvCell = (v: unknown) => {
  let s = v == null ? "" : String(v);
  if (/^[=+\-@\t\r]/.test(s) && typeof v !== "number") s = "'" + s; // keep spreadsheets from running it as a formula
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};

export function createApp(d: Deps) {
  const app = new Hono<Env>();
  const today = d.today ?? (() => new Intl.DateTimeFormat("en-CA", { timeZone: "America/New_York" }).format(new Date()));
  const secure = d.baseUrl.startsWith("https:");

  // --- helpers ---------------------------------------------------------------
  const run = <T>(c: C, fn: (q: Q, me: Me) => Promise<T>) => d.db.tx(c.get("me"), (q) => fn(q, c.get("me")));
  const body = async <S extends z.ZodType>(c: C, schema: S): Promise<z.output<S>> => {
    const r = schema.safeParse(await c.req.json().catch(() => fail(400, "The request could not be read")));
    if (!r.success) { const i = r.error.issues[0]!; fail(422, `${i.path.join(".") || "Input"}: ${i.message}`); }
    return r.data as z.output<S>;
  };
  const id = (c: C, name = "id") => { const r = uuid.safeParse(c.req.param(name)); return r.success ? r.data : fail(404, "Not found"); };
  const allow = (me: Me, ...roles: string[]) => { if (!roles.includes(me.role)) fail(403, "Your role can't do this"); };
  const STAFF = ["opae_admin", "agency_manager", "agency_staff"], LEAD = ["opae_admin", "agency_manager"];
  const program = async (q: Q) => { const p = (await q("select version, config from program"))[0]!; return { version: p.version as number, cfg: p.config as ProgramConfig }; };
  /** Locks the case so two people can't move it at once. Row-level security makes other organizations' cases "not found". */
  const caseRow = async (q: Q, cid: string, ...stages: Stage[]) => {
    const k = (await q("select * from cases where id=$1 for update", [cid]))[0] ?? fail(404, "Case not found");
    if (stages.length && !stages.includes(k.stage)) fail(409, "The case is no longer at the step this needs. Reload to see where it is.");
    return k;
  };
  const signal = async (q: Q, k: Row, status: string, detail: object = {}) => {
    if (k.external_id) await q("insert into status_events(case_id,external_id,status,detail) values ($1,$2,$3,$4)", [k.id, k.external_id, status, JSON.stringify(detail)]);
  };
  const move = async (q: Q, k: Row, stage: Stage) => {
    await q("update cases set stage=$2, stage_since=now() where id=$1", [k.id, stage]);
    await signal(q, k, SIGNAL[stage]!);
  };
  const facts = async (q: Q, k: Row) => {
    const a = (await q("select * from applications where case_id=$1", [k.id]))[0]!;
    const members = await q("select id,name,relationship,annual_income,income_source from members where case_id=$1 and not removed order by (relationship='Applicant') desc, name", [k.id]);
    const documents = await q("select id,kind,filename,mime,size,status,reason,uploaded_by,created_at from documents where case_id=$1 order by created_at", [k.id]);
    const f: Facts = {
      householdSize: a.household_size, members: members.map((m) => ({ annualIncome: m.annual_income })), utility: a.utility, county: k.county,
      propertyType: a.property_type, tenure: a.tenure, forSale: a.for_sale, inForeclosure: a.in_foreclosure, documents: documents as any,
    };
    return { a, members, documents, f };
  };
  const post = (q: Q, me: Me, e: { fund: string; kind: string; amount: number; year: number; k?: Row; measure?: string; memo?: string | null; date?: string }) =>
    q("insert into ledger(fund,kind,amount,program_year,org_id,case_id,measure_id,memo,created_by,entry_date) values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)",
      [e.fund, e.kind, e.amount, e.year, e.k?.org_id ?? null, e.k?.id ?? null, e.measure ?? null, e.memo ?? null, me.userId, e.date ?? today()]);
  /** Commits money, refusing to promise more than the program has. The lock makes concurrent approvals take turns. */
  const commit = async (q: Q, me: Me, cfg: ProgramConfig, k: Row, measure: string, amount: number) => {
    await q("select lock_fund()");
    const used = Number((await q("select direct_used() u"))[0]!.u);
    if (used + amount > cfg.directBudget) fail(409, "This would commit more than the program has left");
    await post(q, me, { fund: "direct", kind: "commit", amount, year: programYear(cfg, today()), k, measure });
  };
  const releaseOpen = async (q: Q, me: Me, cfg: ProgramConfig, k: Row, memo: string) => {
    const open = await q("select measure_id, sum(case kind when 'commit' then amount else -amount end)::float8 open from ledger where case_id=$1 group by measure_id having sum(case kind when 'commit' then amount else -amount end) > 0", [k.id]);
    for (const o of open) await post(q, me, { fund: "direct", kind: "release", amount: Number(o.open), year: programYear(cfg, today()), k, measure: o.measure_id, memo });
  };
  const loads = async (q: Q): Promise<OrgLoad[]> => (await q(`select o.*, (select count(*) from cases c where c.org_id=o.id and c.stage not in ('completed','ineligible','withdrawn'))::int open from orgs o order by name`)) as OrgLoad[];
  const makeLink = async (q: Q, caseId: string, days: number) => {
    const t = randomToken();
    await q("insert into apply_links(token_hash,case_id,expires_at) values ($1,$2,now()+make_interval(days=>$3::int))", [await sha256(t), caseId, days]);
    return `${d.baseUrl}/#apply-${t}`;
  };
  const createCase = async (q: Q, cfg: ProgramConfig, x: z.output<typeof Contact>, more: { source: string; orgId: string | null; externalId?: string; campaign?: string | null }) =>
    (await q(`insert into cases(org_id,source,external_id,campaign,first_name,last_name,phone,email,address,city,zip,county,dedupe_key,preferred_county)
      values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14) returning *`, [more.orgId, more.source, more.externalId ?? null, more.campaign ?? null, x.firstName, x.lastName, x.phone, x.email ?? null,
      x.address, x.city, x.zip, x.county, dedupe(x.address, x.zip), cfg.preferredCounties.includes(x.county)]))[0]!;

  // --- errors and headers ------------------------------------------------------
  app.onError((e, c) => {
    if (e instanceof HTTPException) return c.json({ error: e.message }, e.status);
    if ((e as any).code === "23505") return c.json({ error: "That already exists" }, 409);
    if ((e as any).code === "42501") return c.json({ error: "Your role can't do this" }, 403);
    console.error(e);
    return c.json({ error: "Something went wrong. Nothing was saved." }, 500);
  });
  app.use("*", async (c, next) => {
    await next();
    c.header("X-Content-Type-Options", "nosniff"); c.header("Referrer-Policy", "no-referrer"); c.header("X-Frame-Options", "DENY");
    if (c.req.path.startsWith("/api")) c.header("Cache-Control", "no-store");
  });

  // --- machine interface for EmpowerSaves --------------------------------------
  const v1 = new Hono<Env>();
  v1.use("*", async (c, next) => {
    const key = c.req.header("authorization")?.match(/^Bearer (.+)$/)?.[1];
    const name = key && (await d.db.tx(null, async (q) => (await q("select auth_api_key($1) n", [await sha256(key)]))[0]!.n));
    if (!name) fail(401, "Unknown API key");
    c.set("me", { role: "system", actor: `${name} (integration)`, name });
    await next();
  });
  v1.post("/handoffs", async (c) => {
    const x = await body(c, Handoff);
    const out = await run(c, async (q) => {
      await q("select pg_advisory_xact_lock(710002)"); // hand-offs one at a time: capacity counts and duplicates stay right
      const prior = (await q("select outcome, case_id from handoffs where external_id=$1", [x.externalId]))[0];
      if (prior) return { outcome: prior.outcome, case_id: prior.outcome === "duplicate" ? null : prior.case_id, replay: true, url: null as string | null };
      const { cfg } = await program(q);
      const same = (await q("select id, number from cases where dedupe_key=$1 and stage not in ('ineligible','withdrawn')", [dedupe(x.address, x.zip)]))[0];
      const log = (outcome: string, detail: string, caseId: string) => q("insert into handoffs(external_id,payload,outcome,detail,case_id) values ($1,$2,$3,$4,$5)", [x.externalId, JSON.stringify(x), outcome, detail, caseId]);
      if (same) { await log("duplicate", `Same home as ${same.number}`, same.id); return { outcome: "duplicate", case_id: null, replay: false, url: null }; }
      const r = route(cfg, x.county, await loads(q));
      const k = await createCase(q, cfg, x, { source: "outreach", orgId: r.org?.id ?? null, externalId: x.externalId, campaign: x.campaign });
      await q("insert into applications(case_id,household_size,income_band,utility,property_type,tenure,energy_profile) values ($1,$2,$3,$4,$5,$6,$7)",
        [k.id, x.householdSize ?? null, x.incomeBand, x.utility, x.propertyType, x.tenure ?? null, x.energyProfile ? JSON.stringify(x.energyProfile) : null]);
      await log(r.org ? "routed" : "unrouted", r.org ? `${r.org.name}: ${r.reason}` : r.reason, k.id);
      await signal(q, k, r.org ? "assigned" : "waiting_for_assignment");
      return { outcome: r.org ? "routed" : "unrouted", case_id: k.id, replay: false, url: await makeLink(q, k.id, cfg.applyLinkDays) };
    });
    return c.json({ externalId: x.externalId, caseId: out.case_id, outcome: out.outcome, applicationUrl: out.url }, out.replay ? 200 : 201);
  });
  v1.get("/status-events", async (c) => {
    const rows = await run(c, (q) => q("select id::text, external_id, case_id, status, detail, created_at from status_events where acknowledged_at is null order by id limit 200"));
    return c.json({ events: rows });
  });
  v1.post("/status-events/ack", async (c) => {
    const { ids } = await body(c, z.object({ ids: z.array(z.string().regex(/^\d{1,18}$/)).max(200) }));
    const n = await run(c, (q) => q("update status_events set acknowledged_at=now() where id = any($1::bigint[]) and acknowledged_at is null returning id", [ids]));
    return c.json({ acknowledged: n.length });
  });
  app.route("/api/v1", v1);

  // --- sign-in -------------------------------------------------------------------
  const cookie = "cm_session";
  const begin = async (c: C, email: string) => {
    const t = randomToken(), h = await sha256(t);
    const uid = await d.db.tx(null, async (q) => (await q("select auth_start($1,$2,$3) id", [email, h, HOURS]))[0]!.id);
    if (!uid) fail(403, "There is no active account for this email. Ask your administrator to add you.");
    setCookie(c, cookie, t, { httpOnly: true, secure, sameSite: "Lax", path: "/", maxAge: HOURS * 3600 });
    return t;
  };
  app.get("/api/sign-in", (c) => c.json({ sample: d.sampleSignIn, sso: !!d.oidc }));
  if (d.sampleSignIn) {
    app.get("/api/sample-users", async (c) => c.json(await d.db.tx({ role: "system", actor: "sign-in" }, (q) => q("select u.name,u.email,u.role,o.name org from users u left join orgs o on o.id=u.org_id where u.active order by u.created_at, u.name"))));
    app.post("/api/sample-sign-in", async (c) => c.json({ token: await begin(c, (await body(c, z.object({ email: z.string() }))).email) }));
  }
  if (d.oidc) {
    app.get("/auth/login", async (c) => {
      const s = await d.oidc!.start();
      setCookie(c, "cm_oidc", s.state, { httpOnly: true, secure, sameSite: "Lax", path: "/auth", maxAge: 600 });
      return c.redirect(s.url);
    });
    app.get("/auth/callback", async (c) => {
      const state = getCookie(c, "cm_oidc"); deleteCookie(c, "cm_oidc", { path: "/auth" });
      if (!state) return fail(400, "Sign-in took too long. Start again.");
      let email: string;
      try { email = await d.oidc!.finish(new URL(c.req.url), state); } catch (e) { console.error("sign-in failed:", (e as Error).message); return fail(401, "Sign-in could not be verified. Start again."); }
      await begin(c, email);
      return c.redirect("/");
    });
  }

  // --- everything below needs a person: staff by session, applicants by their link --------
  const api = new Hono<Env>();
  api.use("*", async (c, next) => {
    if (c.req.method !== "GET" && c.req.header("x-requested-with") !== "case-manager") fail(403, "Request refused"); // cross-site forms can't send this header
    const link = c.req.header("x-apply-token");
    if (link) {
      const cid = await d.db.tx(null, async (q) => (await q("select auth_apply($1) id", [await sha256(link)]))[0]!.id);
      if (!cid) fail(401, "This link has expired. Ask your agency for a new one.");
      c.set("me", { role: "applicant", actor: "Applicant", name: "Applicant", caseId: cid });
    } else {
      const t = getCookie(c, cookie) ?? (d.sampleSignIn ? c.req.header("x-sample-session") : undefined);
      const u = t && (await d.db.tx(null, async (q) => (await q("select * from auth_session($1)", [await sha256(t)]))[0]));
      if (!u) return fail(401, "Sign in to continue");
      c.set("me", { role: u.role, actor: `${u.name} <${u.email}>`, name: u.name, email: u.email, userId: u.id, orgId: u.org_id, orgName: u.org_name });
    }
    await next();
  });
  api.post("/sign-out", async (c) => {
    const t = getCookie(c, cookie) ?? c.req.header("x-sample-session");
    if (t) await d.db.tx(null, async (q) => q("select auth_end($1)", [await sha256(t)]));
    deleteCookie(c, cookie, { path: "/" });
    return c.json({ ok: true });
  });
  api.get("/me", (c) => run(c, async (q, me) => {
    const { cfg, version } = await program(q);
    return c.json({ id: me.userId, name: me.name, email: me.email, role: me.role, orgId: me.orgId, orgName: me.orgName, caseId: me.caseId, today: today(), program: cfg, version, counties: OHIO_COUNTIES });
  }));

  // --- cases -----------------------------------------------------------------------
  api.get("/cases", (c) => run(c, async (q, me) => {
    if (me.role === "applicant") allow(me);
    const x = c.req.query();
    const rows = await q(`select k.id,k.number,k.stage,k.stage_since,k.first_name,k.last_name,k.address,k.city,k.county,k.preferred_county,k.source,k.org_id,k.work_due,k.defer_until,o.name org
      from cases k left join orgs o on o.id=k.org_id
      where ($1='' or k.stage=$1) and ($2='' or k.county=$2) and ($3='' or ($3='none' and k.org_id is null) or k.org_id::text=$3)
        and ($4='' or strpos(lower(k.number||' '||k.first_name||' '||k.last_name||' '||k.address||' '||k.city), lower($4))>0)
      order by k.preferred_county desc, k.stage_since limit 500`, [x.stage ?? "", x.county ?? "", x.org ?? "", (x.q ?? "").trim()]);
    return c.json(rows);
  }));
  api.post("/cases", async (c) => {
    const x = await body(c, Contact.extend({ orgId: uuid.nullish() }));
    return run(c, async (q, me) => {
      allow(me, ...STAFF);
      const { cfg } = await program(q);
      if ((await q("select home_has_case($1) y", [dedupe(x.address, x.zip)]))[0]!.y) fail(409, "This home already has a case in the program. If you can't find it, contact OPAE.");
      const k = await createCase(q, cfg, x, { source: "agency", orgId: me.orgId ?? x.orgId ?? null });
      await q("insert into applications(case_id) values ($1)", [k.id]);
      return c.json({ id: k.id, number: k.number }, 201);
    });
  });
  api.get("/cases/:id", (c) => run(c, async (q, me) => {
    const cid = id(c);
    const k = (await q("select k.*, o.name org from cases k left join orgs o on o.id=k.org_id where k.id=$1", [cid]))[0] ?? fail(404, "Case not found");
    const { cfg } = await program(q);
    delete k.dedupe_key;
    const field = me.role === "contractor" || me.role === "inspector", applicant = me.role === "applicant";
    const out: Row = { case: k };
    if (!field) {
      const { a, members, documents, f } = await facts(q, k);
      const account = a.utility_account_enc ? await d.vault.openText(a.utility_account_enc, "utility:" + cid) : null;
      delete a.utility_account_enc;
      if (applicant) for (const x of documents) delete x.uploaded_by;
      const ev = evaluate(cfg, f);
      Object.assign(out, { application: { ...a, utility_account: account }, members, documents, required: requiredDocuments(cfg, a.tenure) });
      if (!applicant) Object.assign(out, { eligibility: { ...ev, limit: a.household_size ? incomeLimit(cfg, a.household_size) : null },
        decisions: await q("select x.*, u.name by_name from decisions x left join users u on u.id=x.decided_by where case_id=$1 order by created_at desc", [cid]),
        notes: await q("select n.*, u.name by_name from notes n left join users u on u.id=n.author where case_id=$1 order by created_at desc", [cid]),
        ledger: await q("select l.*, l.id::text id, m.label from ledger l left join measures m on m.id=l.measure_id where l.case_id=$1 order by l.id", [cid]) });
    }
    if (!applicant) {
      out.visits = await q("select v.*, u.name assignee_name from visits v left join users u on u.id=v.assignee where case_id=$1 order by created_at", [cid]);
      out.measures = await q("select * from measures where case_id=$1 order by created_at", [cid]);
      out.people = await q("select id,name,role from users where active and role in ('contractor','inspector') and org_id=$1 order by name", [k.org_id]);
    }
    if (applicant) out.case = Object.fromEntries(["id", "number", "stage", "first_name", "last_name", "phone", "email", "address", "city", "zip", "county", "org"].map((f) => [f, k[f]]));
    return c.json(out);
  }));
  const editable = async (q: Q, me: Me, cid: string) => {
    allow(me, ...STAFF, "applicant");
    return me.role === "applicant" ? caseRow(q, cid, "application") : caseRow(q, cid, "application", "review");
  };
  api.patch("/cases/:id/application", async (c) => {
    const x = await body(c, Answers); const cid = id(c);
    return run(c, async (q, me) => {
      await editable(q, me, cid);
      const { cfg } = await program(q);
      if (x.utility && x.utility !== "Other" && !cfg.utilities.includes(x.utility)) fail(422, "Choose an electric company from the list");
      if (x.propertyType && !cfg.propertyTypes.some((p) => p.key === x.propertyType)) fail(422, "Choose a property type from the list");
      const cols: [string, unknown][] = [];
      const put = (key: keyof typeof x, col: string) => { if (x[key] !== undefined) cols.push([col, x[key]]); };
      put("householdSize", "household_size"); put("utility", "utility"); put("propertyType", "property_type"); put("tenure", "tenure");
      put("forSale", "for_sale"); put("inForeclosure", "in_foreclosure"); put("landlordName", "landlord_name"); put("landlordContact", "landlord_contact");
      if (x.utilityAccount !== undefined) cols.push(["utility_account_enc", x.utilityAccount ? await d.vault.sealText(x.utilityAccount, "utility:" + cid) : null]);
      if (cols.length) await q(`update applications set ${cols.map(([k], i) => `${k}=$${i + 2}`).join(",")} where case_id=$1`, [cid, ...cols.map((k) => k[1])]);
      if (x.phone !== undefined) await q("update cases set phone=$2 where id=$1", [cid, x.phone]);
      if (x.email !== undefined) await q("update cases set email=$2 where id=$1", [cid, x.email]);
      return c.json({ ok: true });
    });
  });
  api.put("/cases/:id/members", async (c) => {
    const x = await body(c, z.array(z.object({ id: uuid.nullish(), name: text(120), relationship: text(40), annualIncome: z.number().int().min(0).max(2_000_000_000), incomeSource: opt(120) })).max(30));
    const cid = id(c);
    return run(c, async (q, me) => {
      await editable(q, me, cid);
      await q("update members set removed=true where case_id=$1 and not removed and not (id = any($2::uuid[]))", [cid, x.flatMap((m) => m.id ?? [])]);
      for (const m of x) {
        if (m.id) await q("update members set name=$3,relationship=$4,annual_income=$5,income_source=$6 where id=$1 and case_id=$2 and not removed", [m.id, cid, m.name, m.relationship, m.annualIncome, m.incomeSource]);
        else await q("insert into members(case_id,name,relationship,annual_income,income_source) values ($1,$2,$3,$4,$5)", [cid, m.name, m.relationship, m.annualIncome, m.incomeSource]);
      }
      return c.json({ ok: true });
    });
  });
  api.post("/cases/:id/documents", async (c) => {
    const cid = id(c);
    if (Number(c.req.header("content-length") ?? 0) > MAX_FILE + 10_000) fail(422, "Files can be up to 10 MB");
    const form = await c.req.formData().catch(() => fail(400, "The file could not be read"));
    const file = form.get("file"), kind = String(form.get("kind") ?? "");
    if (!(file instanceof File)) return fail(422, "Choose a file");
    if (file.size > MAX_FILE) fail(422, "Files can be up to 10 MB");
    const bytes = new Uint8Array(await file.arrayBuffer());
    const mime = sniff(bytes) ?? fail(422, "Upload a PDF, PNG or JPEG file");
    return run(c, async (q, me) => {
      await editable(q, me, cid);
      if (!(await program(q)).cfg.documents.some((x) => x.key === kind)) fail(422, "Choose what kind of document this is");
      const did = crypto.randomUUID();
      await q("insert into documents(id,case_id,kind,filename,mime,size,content_enc,uploaded_by) values ($1,$2,$3,$4,$5,$6,$7,$8)",
        [did, cid, kind, file.name.replace(/[^\w .()-]/g, "_").slice(-120) || "document", mime, bytes.length, await d.vault.seal(bytes, "document:" + did), me.name]);
      return c.json({ id: did }, 201);
    });
  });
  api.get("/documents/:id", (c) => run(c, async (q) => {
    const did = id(c);
    const r = (await q("select filename,mime,content_enc from documents where id=$1", [did]))[0] ?? fail(404, "Document not found");
    return c.body((await d.vault.open(r.content_enc, "document:" + did)) as any, 200, { "Content-Type": r.mime, "Content-Disposition": `attachment; filename="${r.filename}"` });
  }));
  api.post("/documents/:id/review", async (c) => {
    const x = await body(c, z.object({ accept: z.boolean(), reason: opt(500) }));
    const did = id(c);
    return run(c, async (q, me) => {
      allow(me, ...STAFF);
      if (!x.accept && !x.reason) fail(422, "Say what's wrong so the household can fix it");
      const r = (await q("select case_id,kind from documents where id=$1", [did]))[0] ?? fail(404, "Document not found");
      const k = await caseRow(q, r.case_id, "application", "review");
      await q("update documents set status=$2,reason=$3,reviewed_by=$4 where id=$1", [did, x.accept ? "accepted" : "rejected", x.reason, me.userId]);
      if (!x.accept) await signal(q, k, "document_needed", { document: r.kind });
      return c.json({ ok: true });
    });
  });
  api.post("/cases/:id/submit", async (c) => {
    const x = await body(c, z.object({ certifiedName: text(160) })); const cid = id(c);
    return run(c, async (q, me) => {
      allow(me, ...STAFF, "applicant");
      const k = await caseRow(q, cid, "application");
      const { cfg } = await program(q); const { a, members, documents } = await facts(q, k);
      const missing = [
        !a.household_size && "household size", a.household_size && members.length !== a.household_size && "everyone in the household", !a.utility && "electric company",
        !a.property_type && "property type", !a.tenure && "whether you own or rent", a.for_sale == null && "whether the home is for sale", a.in_foreclosure == null && "whether the home is in foreclosure",
        ...requiredDocuments(cfg, a.tenure).filter((r) => !documents.some((x) => x.kind === r.key && x.status !== "rejected")).map((r) => r.label.toLowerCase()),
      ].filter(Boolean);
      if (missing.length) fail(422, "Still needed: " + missing.join(", "));
      await q("update applications set certified_name=$2, certified_at=now(), submitted_at=now() where case_id=$1", [cid, x.certifiedName]);
      await move(q, k, "review");
      return c.json({ ok: true });
    });
  });
  api.post("/cases/:id/reopen", async (c) => {
    const x = await body(c, z.object({ reason: text(500) })); const cid = id(c);
    return run(c, async (q, me) => {
      allow(me, ...STAFF); const k = await caseRow(q, cid, "review");
      await q("insert into notes(case_id,body,author) values ($1,$2,$3)", [cid, "Sent back to the household: " + x.reason, me.userId]);
      await move(q, k, "application"); return c.json({ ok: true });
    });
  });
  api.post("/cases/:id/link", (c) => run(c, async (q, me) => {
    allow(me, ...STAFF); const cid = id(c); await caseRow(q, cid, "application");
    const { cfg } = await program(q);
    return c.json({ url: await makeLink(q, cid, cfg.applyLinkDays), days: cfg.applyLinkDays }, 201);
  }));
  api.post("/cases/:id/decision", async (c) => {
    const x = await body(c, z.object({ outcome: z.enum(["eligible", "ineligible"]), reason: opt(1000) })); const cid = id(c);
    return run(c, async (q, me) => {
      allow(me, ...STAFF);
      const k = await caseRow(q, cid, "review");
      const { cfg, version } = await program(q); const { f } = await facts(q, k); const ev = evaluate(cfg, f);
      const override = x.outcome === "eligible" && !ev.allPass;
      if (x.outcome === "ineligible" && !x.reason) fail(422, "Give the reason the household isn't eligible");
      if (x.outcome === "eligible" && !k.org_id) fail(409, "Assign the case to an organization first");
      if (override && me.role !== "opae_admin") fail(403, "Some checks haven't passed. Only OPAE can approve an exception.");
      if (override && !x.reason) fail(422, "Give the reason for this exception");
      await q("insert into decisions(case_id,outcome,fpl_pct,checks,program_version,override,reason,decided_by) values ($1,$2,$3,$4,$5,$6,$7,$8)",
        [cid, x.outcome, ev.fplPct, JSON.stringify(ev.checks), version, override, x.reason, me.userId]);
      await move(q, k, x.outcome === "eligible" ? "audit" : "ineligible");
      return c.json({ ok: true });
    });
  });
  api.post("/cases/:id/route", async (c) => {
    const x = await body(c, z.object({ orgId: uuid.nullable(), reason: opt(500) })); const cid = id(c);
    return run(c, async (q, me) => {
      allow(me, "opae_admin");
      const k = await caseRow(q, cid, "application", "review", "audit");
      if ((await q("select 1 from ledger where case_id=$1 limit 1", [cid])).length) fail(409, "Money is already committed under the current organization");
      let orgId = x.orgId;
      if (!orgId) { const r = route((await program(q)).cfg, k.county, await loads(q)); if (!r.org) fail(409, r.reason); orgId = r.org!.id; }
      if (!(await q("select 1 from orgs where id=$1 and active", [orgId])).length) fail(422, "Choose an active organization");
      if (k.org_id && k.org_id !== orgId && !x.reason) fail(422, "Give the reason for moving this case");
      await q("update cases set org_id=$2, contractor_id=null, inspector_id=null where id=$1", [cid, orgId]);
      if (x.reason) await q("insert into notes(case_id,body,author) values ($1,$2,$3)", [cid, "Organization changed: " + x.reason, me.userId]);
      await q("update handoffs set resolved=true where case_id=$1 and outcome='unrouted'", [cid]);
      await signal(q, k, "assigned");
      return c.json({ ok: true });
    });
  });
  api.post("/cases/:id/notes", async (c) => {
    const x = await body(c, z.object({ body: text(4000) })); const cid = id(c);
    return run(c, async (q, me) => { allow(me, ...STAFF); await caseRow(q, cid); await q("insert into notes(case_id,body,author) values ($1,$2,$3)", [cid, x.body, me.userId]); return c.json({ ok: true }, 201); });
  });

  // --- job: audit, measures, work, inspection ----------------------------------------
  const person = async (q: Q, k: Row, uid: string, role: string) => {
    if (!(await q("select 1 from users where id=$1 and role=$2 and active and org_id=$3", [uid, role, k.org_id])).length) fail(422, `Choose an active ${role} from this organization`);
  };
  api.post("/cases/:id/visits", async (c) => {
    const x = await body(c, z.object({ scheduledFor: day, assignee: uuid })); const cid = id(c);
    return run(c, async (q, me) => {
      allow(me, ...STAFF);
      const k = await caseRow(q, cid, "audit", "inspection"); const kind = k.stage;
      await person(q, k, x.assignee, "inspector");
      const open = (await q("select id from visits where case_id=$1 and kind=$2 and completed_on is null", [cid, kind]))[0];
      if (open) await q("update visits set scheduled_for=$2, assignee=$3 where id=$1", [open.id, x.scheduledFor, x.assignee]);
      else await q("insert into visits(case_id,kind,scheduled_for,assignee) values ($1,$2,$3,$4)", [cid, kind, x.scheduledFor, x.assignee]);
      await q("update cases set inspector_id=$2 where id=$1", [cid, x.assignee]);
      await signal(q, k, kind + "_scheduled", { date: x.scheduledFor });
      return c.json({ ok: true }, 201);
    });
  });
  const addMeasure = async (q: Q, me: Me, cfg: ProgramConfig, cid: string, x: { code: string; estimate: number }) => {
    const m = cfg.measures.find((m) => m.code === x.code) ?? fail(422, "Choose a measure from the program's list");
    await q("insert into measures(case_id,code,label,category,estimate,proposed_by) values ($1,$2,$3,$4,$5,$6)", [cid, m.code, m.label, m.category, x.estimate, me.userId]);
  };
  const NewMeasure = z.object({ code: z.string(), estimate: cents });
  api.post("/visits/:id/complete", async (c) => {
    const x = await body(c, z.object({ completedOn: day, result: z.enum(["pass", "fail"]), notes: text(4000), measures: z.array(NewMeasure).max(30).default([]) })); const vid = id(c);
    return run(c, async (q, me) => {
      allow(me, ...STAFF, "inspector");
      const v = (await q("select * from visits where id=$1 and completed_on is null", [vid]))[0] ?? fail(404, "Visit not found or already completed");
      const k = await caseRow(q, v.case_id, v.kind);
      if (me.role === "inspector" && v.assignee !== me.userId) fail(403, "This visit is assigned to someone else");
      if (x.completedOn > today()) fail(422, "The visit can't be completed in the future");
      const { cfg } = await program(q);
      if (v.kind === "audit") {
        if (x.result === "pass" && !x.measures.length) fail(422, "List at least one recommended measure");
        for (const m of x.measures) await addMeasure(q, me, cfg, k.id, m);
      }
      await q("update visits set completed_on=$2,result=$3,notes=$4 where id=$1", [vid, x.completedOn, x.result, x.notes]);
      if (v.kind === "audit") {
        if (x.result === "pass") await move(q, k, "approval");
        else { await q("update cases set resume_stage='audit', defer_reason=$2 where id=$1", [k.id, x.notes]); await move(q, k, "deferred"); }
      } else await move(q, k, x.result === "pass" ? "payment" : "work");
      return c.json({ ok: true });
    });
  });
  api.post("/cases/:id/measures", async (c) => {
    const x = await body(c, NewMeasure); const cid = id(c);
    return run(c, async (q, me) => { allow(me, ...STAFF); await caseRow(q, cid, "approval", "work"); await addMeasure(q, me, (await program(q)).cfg, cid, x); return c.json({ ok: true }, 201); });
  });
  api.post("/measures/:id/decide", async (c) => {
    const x = await body(c, z.object({ approve: z.boolean(), amount: cents.nullish(), reason: opt(500) })); const mid = id(c);
    return run(c, async (q, me) => {
      allow(me, ...LEAD);
      const m0 = (await q("select case_id from measures where id=$1", [mid]))[0] ?? fail(404, "Measure not found");
      const k = await caseRow(q, m0.case_id, "approval", "work");
      const m = (await q("select * from measures where id=$1", [mid]))[0]!;
      const { cfg } = await program(q);
      if (!x.approve) {
        if (m.status !== "proposed") fail(409, "Only a proposed measure can be declined");
        await q("update measures set status='rejected', approved_by=$2 where id=$1", [mid, me.userId]); return c.json({ ok: true });
      }
      if (!["proposed", "approved"].includes(m.status)) fail(409, "This measure is already closed");
      if (cfg.approverMustDiffer && m.proposed_by === me.userId) fail(403, "Someone other than the person who proposed a measure has to approve it");
      const amount = x.amount ?? m.estimate;
      const cap = cfg.measures.find((z) => z.code === m.code)?.cap;
      const others = Number((await q("select coalesce(sum(approved),0)::float8 s from measures where case_id=$1 and id<>$2 and status in ('approved','installed')", [k.id, mid]))[0]!.s);
      const over = (cap != null && amount > cap) || (cfg.homeCap != null && others + amount > cfg.homeCap);
      if (over && me.role !== "opae_admin") fail(403, "This is over the program's cost limit. OPAE has to approve it.");
      if (over && !x.reason) fail(422, "Give the reason for going over the cost limit");
      const delta = amount - (m.approved ?? 0);
      if (delta > 0) await commit(q, me, cfg, k, mid, delta);
      if (delta < 0) await post(q, me, { fund: "direct", kind: "release", amount: -delta, year: programYear(cfg, today()), k, measure: mid, memo: "Approved amount lowered" });
      await q("update measures set status='approved', approved=$2, approved_by=$3, cap_override_reason=$4 where id=$1", [mid, amount, me.userId, over ? x.reason : null]);
      return c.json({ ok: true });
    });
  });
  api.post("/cases/:id/work-order", async (c) => {
    const x = await body(c, z.object({ contractorId: uuid, due: day })); const cid = id(c);
    return run(c, async (q, me) => {
      allow(me, ...STAFF);
      const k = await caseRow(q, cid, "approval", "work");
      const s = (await q("select count(*) filter (where status='proposed')::int open, count(*) filter (where status in ('approved','installed'))::int ok from measures where case_id=$1", [cid]))[0]!;
      if (k.stage === "approval" && s.open) fail(409, "Approve or decline every proposed measure first");
      if (!s.ok) fail(409, "Approve at least one measure first");
      await person(q, k, x.contractorId, "contractor");
      await q("update cases set contractor_id=$2, work_due=$3 where id=$1", [cid, x.contractorId, x.due]);
      if (k.stage === "approval") await move(q, k, "work");
      return c.json({ ok: true });
    });
  });
  api.post("/measures/:id/install", async (c) => {
    const x = await body(c, z.object({ installDate: day, finalCost: cents })); const mid = id(c);
    return run(c, async (q, me) => {
      allow(me, ...STAFF, "contractor");
      const m = (await q("select * from measures where id=$1", [mid]))[0] ?? fail(404, "Measure not found");
      await caseRow(q, m.case_id, "work");
      if (!["approved", "installed"].includes(m.status)) fail(409, "This measure isn't approved");
      if (x.installDate > today()) fail(422, "The install date can't be in the future");
      if (x.finalCost > m.approved) fail(422, "The final cost is more than was approved. Ask for a higher approval first.");
      await q("update measures set status='installed', install_date=$2, final_cost=$3 where id=$1", [mid, x.installDate, x.finalCost]);
      return c.json({ ok: true });
    });
  });
  api.post("/cases/:id/work-complete", (c) => run(c, async (q, me) => {
    allow(me, ...STAFF, "contractor");
    const k = await caseRow(q, id(c), "work");
    if ((await q("select 1 from measures where case_id=$1 and status in ('approved','proposed')", [k.id])).length) fail(409, "Record the install date and cost of every measure first");
    await move(q, k, "inspection"); return c.json({ ok: true });
  }));
  api.post("/cases/:id/pay", async (c) => {
    const x = await body(c, z.object({ reference: text(100) })); const cid = id(c);
    return run(c, async (q, me) => {
      allow(me, "opae_admin");
      const k = await caseRow(q, cid, "payment"); const { cfg } = await program(q); const year = programYear(cfg, today());
      for (const m of await q("select * from measures where case_id=$1 and status='installed'", [cid])) {
        if (m.final_cost > 0) await post(q, me, { fund: "direct", kind: "disburse", amount: m.final_cost, year, k, measure: m.id, memo: x.reference });
      }
      await releaseOpen(q, me, cfg, k, "Under the approved amount");
      await q("update cases set completed_on=$2 where id=$1", [cid, today()]);
      await move(q, k, "completed"); return c.json({ ok: true });
    });
  });
  const LIVE: Stage[] = ["application", "review", "audit", "approval", "work", "inspection"];
  api.post("/cases/:id/defer", async (c) => {
    const x = await body(c, z.object({ reason: text(1000), until: day.nullish() })); const cid = id(c);
    return run(c, async (q, me) => {
      allow(me, ...STAFF); const k = await caseRow(q, cid, "audit", "approval", "work");
      await q("update cases set resume_stage=stage, defer_reason=$2, defer_until=$3 where id=$1", [cid, x.reason, x.until ?? null]);
      await move(q, k, "deferred"); return c.json({ ok: true });
    });
  });
  api.post("/cases/:id/resume", (c) => run(c, async (q, me) => {
    allow(me, ...STAFF); const k = await caseRow(q, id(c), "deferred");
    await q("update cases set resume_stage=null, defer_reason=null, defer_until=null where id=$1", [k.id]);
    await move(q, k, k.resume_stage); return c.json({ ok: true });
  }));
  api.post("/cases/:id/withdraw", async (c) => {
    const x = await body(c, z.object({ reason: text(1000) })); const cid = id(c);
    return run(c, async (q, me) => {
      allow(me, ...LEAD); const k = await caseRow(q, cid, ...LIVE, "deferred");
      if ((await q("select 1 from measures where case_id=$1 and status='installed'", [cid])).length) fail(409, "Work is already installed, so this case has to finish inspection and payment");
      await releaseOpen(q, me, (await program(q)).cfg, k, "Case withdrawn");
      await q("insert into notes(case_id,body,author) values ($1,$2,$3)", [cid, "Withdrawn: " + x.reason, me.userId]);
      await move(q, k, "withdrawn"); return c.json({ ok: true });
    });
  });
  api.get("/cases/:id/history", (c) => run(c, async (q, me) => {
    allow(me, ...STAFF, "opae_viewer");
    return c.json(await q("select id::text,at,actor,tbl,action,before,after from audit_log where case_id=$1 order by audit_log.id desc limit 500", [id(c)]));
  }));

  // --- money and reports ----------------------------------------------------------------
  const OFFICE = ["opae_admin", "opae_viewer", "agency_manager", "agency_staff"];
  const S = (kind: string) => `coalesce(sum(amount) filter (where kind='${kind}'),0)::float8`;
  const totals = `${S("commit")} - ${S("release")} - ${S("disburse")} committed, ${S("disburse")} disbursed`;
  api.get("/ledger", (c) => run(c, async (q, me) => {
    allow(me, ...OFFICE);
    return c.json({
      total: (await q(`select ${totals} from ledger where fund='direct'`))[0],
      byYear: await q(`select program_year, ${totals} from ledger where fund='direct' group by program_year order by program_year`),
      byOrg: await q(`select o.id, o.name, ${totals} from ledger l join orgs o on o.id=l.org_id where fund='direct' group by o.id,o.name order by o.name`),
      admin: await q("select id::text, amount, program_year, memo, entry_date from ledger where fund='admin' order by ledger.id desc"),
      entries: await q("select l.id::text, l.kind, l.amount, l.program_year, l.entry_date, l.memo, k.number, k.id case_id, o.name org, m.label from ledger l join cases k on k.id=l.case_id left join orgs o on o.id=l.org_id left join measures m on m.id=l.measure_id where fund='direct' order by l.id desc limit 200"),
    });
  }));
  api.post("/ledger/admin", async (c) => {
    const x = await body(c, z.object({ amount: cents, memo: text(300), date: day }));
    return run(c, async (q, me) => {
      allow(me, "opae_admin"); const { cfg } = await program(q);
      await q("select lock_fund()");
      const used = Number((await q("select coalesce(sum(amount),0)::float8 s from ledger where fund='admin'"))[0]!.s);
      if (used + x.amount > cfg.adminBudget) fail(409, "This is more than the administrative fund has left");
      await post(q, me, { fund: "admin", kind: "disburse", amount: x.amount, year: programYear(cfg, x.date), memo: x.memo, date: x.date });
      return c.json({ ok: true }, 201);
    });
  });
  const report = async (q: Q) => {
    const { cfg } = await program(q);
    const homes = await q("select completed_on, county, org_id from cases where stage='completed'");
    const years = cfg.years.map((y, i) => ({ year: i + 1, ...y, homes: homes.filter((h) => programYear(cfg, h.completed_on) === i + 1).length, paid: 0 }));
    for (const r of await q(`select program_year, ${S("disburse")} paid from ledger where fund='direct' group by program_year`)) { const y = years[r.program_year - 1]; if (y) y.paid = Number(r.paid); }
    return {
      years, homes: homes.length,
      stages: await q("select stage, count(*)::int n from cases group by stage"),
      sources: await q("select source, count(*)::int cases, count(*) filter (where stage='completed')::int homes from cases group by source order by source"),
      counties: await q(`select k.county, bool_or(k.preferred_county) preferred, count(*)::int cases, count(*) filter (where k.stage='completed')::int homes,
        coalesce(sum(l.paid),0)::float8 paid from cases k left join (select case_id, sum(amount) paid from ledger where kind='disburse' group by case_id) l on l.case_id=k.id group by k.county order by k.county`),
      measures: await q("select category, count(*)::int n, sum(final_cost)::float8 cost from measures m join cases k on k.id=m.case_id where m.status='installed' and k.stage='completed' group by category order by category"),
      averageCost: homes.length ? Number((await q("select coalesce(sum(final_cost),0)::float8 s from measures m join cases k on k.id=m.case_id where m.status='installed' and k.stage='completed'"))[0]!.s) / homes.length : null,
    };
  };
  api.get("/reports", (c) => run(c, async (q, me) => { allow(me, ...OFFICE); return c.json(await report(q)); }));
  api.get("/reports/:name", (c) => run(c, async (q, me) => {
    allow(me, ...OFFICE);
    const name = c.req.param("name"); let rows: Row[];
    if (name === "public.csv") rows = (await report(q)).years.map((y) => ({ program_year: y.year, start: y.start, end: y.end, homes_weatherized: y.homes, weatherization_payments_usd: y.paid / 100 }));
    else if (name === "homes.csv") rows = await q(`select k.number case_number, o.name organization, k.county, k.preferred_county preference_county, k.source, k.stage, k.completed_on,
        coalesce((select sum(amount) from ledger l where l.case_id=k.id and kind='disburse'),0)::float8/100 paid_usd from cases k left join orgs o on o.id=k.org_id order by k.number`);
    else if (name === "ledger.csv") rows = await q("select l.id::text entry, l.entry_date, l.fund, l.kind, l.amount::float8/100 amount_usd, l.program_year, o.name organization, k.number case_number, m.label measure, l.memo from ledger l left join cases k on k.id=l.case_id left join orgs o on o.id=l.org_id left join measures m on m.id=l.measure_id order by l.id");
    else return fail(404, "No such report");
    const head = rows[0] ? Object.keys(rows[0]) : ["no_rows"];
    return c.body([head.join(","), ...rows.map((r) => head.map((h) => csvCell(r[h])).join(","))].join("\r\n") + "\r\n", 200, { "Content-Type": "text/csv; charset=utf-8", "Content-Disposition": `attachment; filename="${name}"` });
  }));

  // --- administration --------------------------------------------------------------------
  api.get("/orgs", (c) => run(c, async (q, me) => { allow(me, ...OFFICE); return c.json(me.orgId ? await q("select id,name from orgs where id=$1", [me.orgId]) : await loads(q)); }));
  const Org = z.object({ name: text(160), counties: z.array(z.string().refine((x) => OHIO_COUNTIES.includes(x), "Choose Ohio counties")).max(88), capacity: z.number().int().min(0).max(100000), accepting: z.boolean(), active: z.boolean() });
  api.post("/orgs", async (c) => { const x = await body(c, Org); return run(c, async (q, me) => { allow(me, "opae_admin"); await q("insert into orgs(name,counties,capacity,accepting,active) values ($1,$2,$3,$4,$5)", [x.name, x.counties, x.capacity, x.accepting, x.active]); return c.json({ ok: true }, 201); }); });
  api.put("/orgs/:id", async (c) => { const x = await body(c, Org); return run(c, async (q, me) => { allow(me, "opae_admin"); const r = await q("update orgs set name=$2,counties=$3,capacity=$4,accepting=$5,active=$6 where id=$1 returning id", [id(c), x.name, x.counties, x.capacity, x.accepting, x.active]); return r.length ? c.json({ ok: true }) : fail(404, "Not found"); }); });
  api.get("/users", (c) => run(c, async (q, me) => { allow(me, "opae_admin", "opae_viewer", "agency_manager"); return c.json(await q("select u.id,u.name,u.email,u.role,u.active,u.org_id,o.name org from users u left join orgs o on o.id=u.org_id order by o.name nulls first,u.name")); }));
  const User = z.object({ name: text(120), email: z.email(), role: z.enum(["opae_admin", "opae_viewer", "agency_manager", "agency_staff", "contractor", "inspector"]), orgId: uuid.nullable(), active: z.boolean() });
  const checkUser = (me: Me, x: z.output<typeof User>) => {
    allow(me, ...LEAD);
    if (x.role.startsWith("opae") !== (x.orgId === null)) fail(422, "OPAE users have no organization. Everyone else needs one.");
    if (me.role === "agency_manager" && x.orgId !== me.orgId) fail(403, "You can only manage people in your own organization");
  };
  api.post("/users", async (c) => { const x = await body(c, User); return run(c, async (q, me) => { checkUser(me, x); await q("insert into users(name,email,role,org_id,active) values ($1,$2,$3,$4,$5)", [x.name, x.email, x.role, x.orgId, x.active]); return c.json({ ok: true }, 201); }); });
  api.put("/users/:id", async (c) => { const x = await body(c, User); return run(c, async (q, me) => { checkUser(me, x); const uid = id(c); if (uid === me.userId && (!x.active || x.role !== me.role)) fail(409, "You can't remove your own access"); const r = await q("update users set name=$2,email=$3,role=$4,org_id=$5,active=$6 where id=$1 returning id", [uid, x.name, x.email, x.role, x.orgId, x.active]); return r.length ? c.json({ ok: true }) : fail(404, "Not found"); }); });
  api.put("/program", async (c) => {
    const x = await body(c, z.object({ version: z.number().int(), config: ProgramConfig }));
    if (ALL_STAGES.some((s) => !x.config.stages[s])) fail(422, "Every step needs a label");
    return run(c, async (q, me) => {
      allow(me, "opae_admin");
      const r = await q("update program set config=$1, version=version+1, updated_at=now() where version=$2 returning version", [JSON.stringify(x.config), x.version]);
      return r.length ? c.json(r[0]!) : fail(409, "Someone else changed the rules. Reload and try again.");
    });
  });
  api.get("/integration", (c) => run(c, async (q, me) => {
    allow(me, "opae_admin", "opae_viewer");
    return c.json({ handoffs: await q("select h.id,h.external_id,h.outcome,h.detail,h.resolved,h.received_at,h.case_id,k.number from handoffs h left join cases k on k.id=h.case_id order by h.resolved, (h.outcome='routed'), h.received_at desc limit 200"),
      events: await q("select e.id::text,e.external_id,e.status,e.created_at,e.acknowledged_at,k.number,k.id case_id from status_events e join cases k on k.id=e.case_id order by e.id desc limit 100") });
  }));
  api.post("/handoffs/:id/resolve", (c) => run(c, async (q, me) => { allow(me, "opae_admin"); await q("update handoffs set resolved=true where id=$1", [id(c)]); return c.json({ ok: true }); }));
  app.route("/api", api);
  app.all("/api/*", () => fail(404, "Not found"));
  return app;
}
