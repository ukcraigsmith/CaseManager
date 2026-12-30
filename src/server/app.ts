import { Hono, type Context } from "hono";
import { getCookie, setCookie, deleteCookie } from "hono/cookie";
import { HTTPException } from "hono/http-exception";
import { z } from "zod";
import type { Ctx, Db, Q, Row } from "./db";
import { randomToken, sha256, type Vault } from "./crypto";
import { CaseConfig, Role, allFields, fieldOf, problems, stageOf, type Field } from "../domain/config";
import { clean, finished, missing, namesOf, offers, periodOf, requiredDocs, route, runChecks, target, uniqueKey, type OrgLoad, type Values } from "../domain/engine";
import { holds, type Scope } from "../domain/expr";
import { TEMPLATES } from "../templates";
import { volunteering } from "./volunteering";
import { csv, day, fail, opt, text } from "./common";

export interface Deps {
  db: Db; vault: Vault; baseUrl: string;
  /** Lets people pick a sample user instead of signing in. Never set in production. */
  sampleSignIn: boolean;
  today?: () => string;
  oidc?: { start(): Promise<{ url: string; state: string }>; finish(url: URL, state: string): Promise<string> };
}
export interface Me extends Ctx { name: string; email?: string; role: string; roleLabel?: string; orgName?: string | null; wsName?: string; roles: Role[] }
export type Env = { Variables: { me: Me } };
export type C = Context<Env>;


const cents = z.number().int().positive("Enter an amount").max(1e12);
const uuid = z.string().uuid();
const Answers = z.record(z.string(), z.unknown());
const HOURS = 12, MAX_FILE = 10 * 1024 * 1024;

const sniff = (b: Uint8Array) => {
  const at = (...x: number[]) => x.every((v, i) => b[i] === v);
  return at(0x25, 0x50, 0x44, 0x46) ? "application/pdf" : at(0x89, 0x50, 0x4e, 0x47) ? "image/png" : at(0xff, 0xd8, 0xff) ? "image/jpeg" : null;
};

export function createApp(d: Deps) {
  const app = new Hono<Env>();
  const today = d.today ?? (() => new Intl.DateTimeFormat("en-CA", { timeZone: "America/New_York" }).format(new Date()));
  const secure = d.baseUrl.startsWith("https:");

  // --- helpers -------------------------------------------------------------------
  const run = <T>(c: C, fn: (q: Q, me: Me) => Promise<T>) => d.db.tx(c.get("me"), (q) => fn(q, c.get("me")));
  const body = async <S extends z.ZodType>(c: C, schema: S): Promise<z.output<S>> => {
    const r = schema.safeParse(await c.req.json().catch(() => fail(400, "The request could not be read")));
    if (!r.success) { const i = r.error.issues[0]!; fail(422, `${i.path.join(".") || "Input"}: ${i.message}`); }
    return r.data as z.output<S>;
  };
  const id = (c: C, name = "id") => { const r = uuid.safeParse(c.req.param(name)); return r.success ? r.data : fail(404, "Not found"); };
  const need = (ok: unknown) => { if (!ok) fail(403, "Your role can't do this"); };
  const staff = (me: Me) => me.scope === "all" || me.scope === "org";
  const admin = (me: Me) => need(me.admin);
  /** Rules need every answer, including ones this person may not read. Only results leave this block, never the data. */
  const elevated = async <T>(q: Q, me: Me, fn: () => Promise<T>): Promise<T> => {
    if (me.scope === "all" || me.scope === "system") return fn();
    await q("select set_config('app.scope','system',true)");
    try { return await fn(); } finally { await q("select set_config('app.scope',$1,true)", [me.scope]).catch(() => {}); }
  };
  const typeRow = async (q: Q, tid: string) => {
    const t = (await q("select id, version, published, active from case_types where id=$1", [tid]))[0];
    if (!t?.published) return fail(404, "This kind of case isn't available");
    return { id: t.id as string, version: t.version as number, active: t.active as boolean, cfg: CaseConfig.parse(t.published) };
  };
  /** Locks the case so two people can't move it at once. Row-level security makes cases you can't see "not found". */
  const caseRow = async (q: Q, cid: string) => {
    const k = (await q("select * from cases where id=$1 for update", [cid]))[0] ?? fail(404, "Case not found");
    return { k, ...(await typeRow(q, k.type_id)) };
  };
  const readSections = async (q: Q, cid: string): Promise<Record<string, Values>> => Object.fromEntries((await q("select section, data from case_sections where case_id=$1", [cid])).map((r) => [r.section, r.data]));
  const scopeOf = async (q: Q, me: Me, k: Row, cfg: CaseConfig): Promise<Scope> => elevated(q, me, async () => {
    const values: Values = {}, data = await readSections(q, k.id);
    for (const s of cfg.sections) for (const f of s.fields) if (!f.encrypted) values[f.key] = data[s.key]?.[f.key] ?? null; else values[f.key] = data[s.key]?.[f.key] ? "protected" : null;
    return {
      values, today: today(), tables: Object.fromEntries(cfg.tables.map((t) => [t.key, t])),
      docs: (await q("select kind,status from documents where case_id=$1 order by created_at", [k.id])) as any,
      tasks: (await q("select key, data, done_at from tasks where case_id=$1 order by done_at nulls last", [k.id])).map((t) => ({ key: t.key, done: !!t.done_at, data: t.data })),
      records: (await q("select kind,data from records where case_id=$1 order by created_at", [k.id])) as any,
      items: (await q("select status, estimate, approved, final_cost from items where case_id=$1", [k.id])) as any,
    };
  });
  const answers = (fields: Field[], input: Values) => { const r = clean(fields, input); return r.error ? fail(422, r.error) : r.values; };
  const complete = (fields: Field[], v: Values, s: Scope) => { const m = missing(fields, { ...s, values: { ...s.values, ...v } }); if (m.length) fail(422, "Still needed: " + m.join(", ")); };
  const signal = async (q: Q, k: Row, status: string) => { if (k.external_id && status) await q("insert into status_events(workspace_id,case_id,external_id,status) values ($1,$2,$3,$4)", [k.workspace_id, k.id, k.external_id, status]); };
  const loads = async (q: Q) => (await q(`select o.*, (select count(*) from cases c where c.org_id=o.id and c.stage_kind in ('open','waiting'))::int open from orgs o order by name`)) as OrgLoad[];
  const makeLink = async (q: Q, caseId: string, days: number) => {
    const t = randomToken(); await q("insert into apply_links values ($1,$2,now()+make_interval(days=>$3::int))", [await sha256(t), caseId, days]);
    return `${d.baseUrl}/#apply-${t}`;
  };
  const seal = async (cfg: CaseConfig, cid: string, v: Values) => {
    const out = { ...v };
    for (const [k, x] of Object.entries(v)) if (x !== null && fieldOf(cfg, k)?.encrypted) out[k] = { enc: await d.vault.sealText(String(x), `field:${cid}:${k}`) };
    return out;
  };
  const unseal = async (cfg: CaseConfig, cid: string, v: Values) => {
    const out: Values = { ...v };
    for (const [k, x] of Object.entries(v)) if (x && typeof x === "object" && "enc" in x) out[k] = await d.vault.openText((x as any).enc, `field:${cid}:${k}`);
    return out;
  };
  /** Keeps the case's name, duplicate key and priority in step with its answers. */
  const refresh = async (q: Q, me: Me, k: Row, cfg: CaseConfig) => {
    const s = await scopeOf(q, me, k, cfg), n = namesOf(cfg, s.values);
    await q("update cases set title=$2, subtitle=$3, unique_key=$4, priority=$5 where id=$1", [k.id, n.title, n.subtitle, uniqueKey(cfg, s.values), !!cfg.routing?.priority.trim() && holds(cfg.routing!.priority, s)]);
  };
  const post = (q: Q, me: Me, e: { type: string; fund?: string; kind: string; amount: number; period: number; k?: Row; item?: string | null; memo?: string | null; date?: string }) =>
    q("insert into ledger(workspace_id,type_id,fund,kind,amount,period,org_id,case_id,item_id,memo,created_by,entry_date) values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)",
      [me.ws, e.type, e.fund ?? "main", e.kind, e.amount, e.period, e.k?.org_id ?? null, e.k?.id ?? null, e.item ?? null, e.memo ?? null, me.userId ?? null, e.date ?? today()]);
  const releaseOpen = async (q: Q, me: Me, cfg: CaseConfig, k: Row, memo: string) => {
    for (const o of await q("select item_id, sum(case kind when 'commit' then amount else -amount end)::float8 n from ledger where case_id=$1 group by item_id having sum(case kind when 'commit' then amount else -amount end)>0", [k.id]))
      await post(q, me, { type: k.type_id, kind: "release", amount: Number(o.n), period: periodOf(cfg, today()), k, item: o.item_id, memo });
  };
  const openCase = async (q: Q, me: Me, t: Awaited<ReturnType<typeof typeRow>>, input: Values, more: { source: string; orgId?: string | null; externalId?: string }) => {
    const { cfg } = t, v = answers(allFields(cfg), input);
    const gaps = [...new Set([...cfg.title, ...cfg.unique.filter((f) => fieldOf(cfg, f)!.required)])].filter((f) => v[f] == null).map((f) => fieldOf(cfg, f)!.label);
    if (gaps.length) fail(422, "Still needed: " + gaps.join(", "));
    const key = uniqueKey(cfg, v);
    if (key && (await q("select already_exists($1,$2) y", [t.id, key]))[0]!.y) fail(409, `There is already a ${cfg.one.toLowerCase()} with these details. If you can't find it, another organization may have it.`);
    let orgId = more.orgId ?? null, why = "";
    if (!orgId && cfg.routing && (me.scope === "all" || me.scope === "system")) { const r = route(cfg, { values: v, tables: {}, today: today(), docs: [], tasks: [], records: [], items: [] }, await loads(q)); orgId = r.org?.id ?? null; why = r.org ? `${r.org.name}: ${r.reason}` : r.reason; }
    const n = (await q("select next_number($1) n", [t.id]))[0]!.n, first = cfg.stages[0]!, names = namesOf(cfg, v), cid = crypto.randomUUID();
    // The id is chosen here because an insert can't return a row until its own policies can see it.
    await q("insert into cases(id,workspace_id,type_id,number,org_id,stage,stage_kind,title,subtitle,unique_key,source,external_id) values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)",
      [cid, me.ws, t.id, `${cfg.prefix}-${String(n).padStart(5, "0")}`, orgId, first.key, first.kind, names.title, names.subtitle, key, more.source, more.externalId ?? null]);
    for (const s of cfg.sections) { const mine = Object.fromEntries(s.fields.filter((f) => v[f.key] != null).map((f) => [f.key, v[f.key]])); await q("insert into case_sections values ($1,$2,$3,$4)", [cid, s.key, s.sharedWithAssigned, JSON.stringify(await seal(cfg, cid, mine))]); }
    const k = (await q("select * from cases where id=$1", [cid]))[0]!;
    await refresh(q, me, k, cfg);
    return { k, why };
  };
  const roleIs = (me: Me, roles: string[]) => !me.readOnly && roles.includes(me.role);

  // --- errors and headers -----------------------------------------------------------
  app.onError((e, c) => {
    if (e instanceof HTTPException) return c.json({ error: e.message }, e.status);
    const code = (e as any).code;
    if (code === "23505") return c.json({ error: "That already exists" }, 409);
    if (code === "42501") return c.json({ error: "Your role can't do this" }, 403);
    console.error(e);
    return c.json({ error: "Something went wrong. Nothing was saved." }, 500);
  });
  app.use("*", async (c, next) => {
    await next();
    c.header("X-Content-Type-Options", "nosniff"); c.header("Referrer-Policy", "no-referrer"); c.header("X-Frame-Options", "DENY");
    if (c.req.path.startsWith("/api")) c.header("Cache-Control", "no-store");
  });

  // --- partner systems -----------------------------------------------------------------
  const v1 = new Hono<Env>();
  v1.use("*", async (c, next) => {
    const key = c.req.header("authorization")?.match(/^Bearer (.+)$/)?.[1];
    const r = key && (await d.db.tx(null, async (q) => (await q("select * from auth_api_key($1)", [await sha256(key)]))[0]));
    if (!r) return fail(401, "Unknown API key");
    c.set("me", { scope: "system", actor: `${r.name} (partner system)`, name: r.name, ws: r.workspace_id, role: "", roles: [] });
    await next();
  });
  v1.post("/cases", async (c) => {
    const x = await body(c, z.object({ type: uuid, externalId: text(100), answers: Answers }));
    const out = await run(c, async (q, me) => {
      await q("select pg_advisory_xact_lock(hashtextextended($1,2))", [me.ws]); // one at a time: capacity counts and duplicates stay right
      const prior = (await q("select outcome, case_id from intake where external_id=$1", [x.externalId]))[0];
      if (prior) return { outcome: prior.outcome, caseId: prior.outcome === "duplicate" ? null : prior.case_id, url: null as string | null, replay: true };
      const t = await typeRow(q, x.type); if (!t.active) fail(409, "This kind of case is closed to new entries");
      const log = (outcome: string, detail: string, caseId: string) => q("insert into intake(workspace_id,external_id,payload_keys,outcome,detail,case_id) values ($1,$2,$3,$4,$5,$6)", [me.ws, x.externalId, Object.keys(x.answers), outcome, detail, caseId]);
      const key = uniqueKey(t.cfg, answers(allFields(t.cfg), x.answers));
      const same = key && (await q("select id, number from cases where type_id=$1 and unique_key=$2 and stage_kind<>'closed'", [t.id, key]))[0];
      if (same) { await log("duplicate", `Same details as ${same.number}`, same.id); return { outcome: "duplicate", caseId: null, url: null, replay: false }; }
      const { k, why } = await openCase(q, me, t, x.answers, { source: "partner", externalId: x.externalId });
      const outcome = k.org_id || !t.cfg.routing ? "assigned" : "waiting";
      await log(outcome, why, k.id); await signal(q, k, outcome === "assigned" ? "received" : "waiting_for_assignment");
      return { outcome, caseId: k.id, url: t.cfg.portal ? await makeLink(q, k.id, t.cfg.portal.linkDays) : null, replay: false };
    });
    return c.json({ externalId: x.externalId, caseId: out.caseId, outcome: out.outcome, applicationUrl: out.url }, out.replay ? 200 : 201);
  });
  v1.get("/status-events", async (c) => c.json({ events: await run(c, (q) => q("select id::text, external_id, case_id, status, created_at from status_events where acknowledged_at is null order by status_events.id limit 200")) }));
  v1.post("/status-events/ack", async (c) => {
    const { ids } = await body(c, z.object({ ids: z.array(z.string().regex(/^\d{1,18}$/)).max(200) }));
    return c.json({ acknowledged: (await run(c, (q) => q("update status_events set acknowledged_at=now() where id = any($1::bigint[]) and acknowledged_at is null returning id", [ids]))).length });
  });
  app.route("/api/v1", v1);

  // --- sign-in ---------------------------------------------------------------------------
  const cookie = "cm_session";
  const begin = async (c: C, email: string) => {
    const t = randomToken(), h = await sha256(t);
    const uid = await d.db.tx(null, async (q) => (await q("select auth_start($1,$2,$3) id", [email, h, HOURS]))[0]!.id);
    if (!uid) fail(403, "There is no active account for this email. Ask your administrator to add you.");
    setCookie(c, cookie, t, { httpOnly: true, secure, sameSite: "Lax", path: "/", maxAge: HOURS * 3600 });
    return t;
  };
  app.get("/api/sign-in", (c) => c.json({ sample: d.sampleSignIn, sso: !!d.oidc }));
  if (d.sampleSignIn) app.post("/api/sample-sign-in", async (c) => c.json({ token: await begin(c, (await body(c, z.object({ email: z.string() }))).email) }));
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
      await begin(c, email); return c.redirect("/");
    });
  }

  // --- people by session, applicants by their link --------------------------------------------
  const api = new Hono<Env>();
  api.use("*", async (c, next) => {
    if (c.req.method !== "GET" && c.req.header("x-requested-with") !== "case-manager") fail(403, "Request refused"); // cross-site forms can't send this header
    const link = c.req.header("x-apply-token");
    if (link) {
      const r = await d.db.tx(null, async (q) => (await q("select * from auth_apply($1)", [await sha256(link)]))[0]);
      if (!r) return fail(401, "This link has expired. Ask for a new one.");
      c.set("me", { scope: "applicant", actor: "Applicant", name: "Applicant", role: "", roles: [], caseId: r.case_id, ws: r.workspace_id });
    } else {
      const t = getCookie(c, cookie) ?? (d.sampleSignIn ? c.req.header("x-sample-session") : undefined);
      const u = t && (await d.db.tx(null, async (q) => (await q("select * from auth_session($1)", [await sha256(t)]))[0]));
      if (!u) return fail(401, "Sign in to continue");
      const base = { actor: `${u.name} <${u.email}>`, name: u.name, email: u.email, userId: u.id, role: u.role };
      if (!u.workspace_id) c.set("me", { ...base, scope: "operator", roles: [], roleLabel: "Platform operator" });
      else {
        const roles = z.array(Role).parse(u.roles), r = roles.find((r) => r.key === u.role);
        if (!r) return fail(403, "Your role no longer exists. Ask your administrator.");
        c.set("me", { ...base, scope: r.scope, admin: r.admin, readOnly: r.readOnly, people: r.managesPeople, volunteering: !roles.some((x) => x.volunteering !== "none") ? "" : r.admin ? "coordinator" : r.volunteering === "none" ? "" : r.volunteering, roleLabel: r.label, roles, ws: u.workspace_id, wsName: u.workspace_name, orgId: u.org_id, orgName: u.org_name });
      }
    }
    await next();
  });
  api.post("/sign-out", async (c) => {
    const t = getCookie(c, cookie) ?? c.req.header("x-sample-session");
    if (t) await d.db.tx(null, async (q) => q("select auth_end($1)", [await sha256(t)]));
    deleteCookie(c, cookie, { path: "/" }); return c.json({ ok: true });
  });
  api.get("/me", (c) => run(c, async (q, me) => {
    const types = me.scope === "operator" ? [] : (await q(`select id, version, published, active, draft->>'name' draft_name, (draft is distinct from published) changed from case_types ${me.scope === "applicant" ? "where id=(select type_id from cases where id=$1)" : "where $1::uuid is null or true"} order by created_at`, [me.caseId ?? null]))
      .filter((t) => t.published || me.admin).map((t) => ({ id: t.id, version: t.version, active: t.active, changed: !!me.admin && t.changed, draftName: me.admin ? t.draft_name : undefined, config: t.published ? portalOnly(me, CaseConfig.parse(t.published)) : null }));
    return c.json({ id: me.userId, name: me.name, email: me.email, scope: me.scope, admin: !!me.admin, readOnly: !!me.readOnly, managesPeople: !!me.people, volunteering: me.volunteering ?? "", role: me.role, roleLabel: me.roleLabel, roles: me.scope === "applicant" ? [] : me.roles, orgId: me.orgId, orgName: me.orgName, workspace: me.wsName, caseId: me.caseId, today: today(), types });
  }));
  /** Applicants get only the parts of the configuration their page needs. */
  const portalOnly = (me: Me, cfg: CaseConfig): CaseConfig => me.scope !== "applicant" ? cfg : { ...cfg, sections: cfg.sections.filter((s) => s.portal), documents: cfg.documents.filter((x) => x.portal), checks: [], tables: [], tasks: [], records: [], costs: null, routing: null, actions: cfg.actions.filter((a) => a.portal), createRoles: [], documentRoles: [] };

  // --- operator: one workspace per customer -----------------------------------------------------
  api.get("/templates", (c) => { const me = c.get("me"); need(me.admin || me.scope === "operator"); return c.json(TEMPLATES.map((t) => ({ key: t.key, group: t.group, name: t.config.name, description: t.config.description }))); });
  api.get("/workspaces", (c) => run(c, async (q, me) => { need(me.scope === "operator"); return c.json(await q("select id,name,slug,active,created_at from workspaces order by name")); }));
  const addType = async (q: Q, me: Me, key: string, publish: boolean) => {
    const t = TEMPLATES.find((t) => t.key === key) ?? fail(422, "Choose a template"), cfg = CaseConfig.parse(t.config), tid = crypto.randomUUID();
    const ws = (await q("select roles from workspaces where id=$1", [me.ws]))[0]!, have: Role[] = ws.roles, add = t.roles.map((r) => Role.parse(r)).filter((r) => !have.some((h) => h.key === r.key));
    if (add.length) await q("update workspaces set roles=$2 where id=$1", [me.ws, JSON.stringify([...have, ...add])]);
    const used = new Set((await q("select draft->>'prefix' p from case_types")).map((r) => r.p)); let n = 0;
    while (used.has(cfg.prefix)) cfg.prefix = t.config.prefix.slice(0, 5) + String.fromCharCode(65 + n++ % 26);
    await q("insert into case_types(id,workspace_id,template,draft,published,version) values ($1,$2,$3,$4,$5,$6)", [tid, me.ws, key, JSON.stringify(cfg), publish ? JSON.stringify(cfg) : null, publish ? 1 : 0]);
    if (publish) await q("insert into case_type_versions(case_type_id,version,config,published_by,note) values ($1,1,$2,$3,'Created from template')", [tid, JSON.stringify(cfg), me.userId ?? null]);
    return tid;
  };
  api.post("/workspaces", async (c) => {
    const x = await body(c, z.object({ name: text(120), slug: z.string().regex(/^[a-z][a-z0-9-]{1,40}$/, "Use small letters, numbers and hyphens"), adminName: text(120), adminEmail: z.email(), templates: z.array(z.string()).max(20) }));
    return run(c, async (q, me) => {
      need(me.scope === "operator");
      const wid = crypto.randomUUID(), base: Role[] = [Role.parse({ key: "admin", label: "Administrator", scope: "all", admin: true, managesPeople: true })];
      await q("insert into workspaces(id,name,slug,roles) values ($1,$2,$3,$4)", [wid, x.name, x.slug, JSON.stringify(base)]);
      await q("insert into users(workspace_id,name,email,role) values ($1,$2,$3,'admin')", [wid, x.adminName, x.adminEmail]);
      await q("select set_config('app.scope','all',true), set_config('app.ws',$1,true), set_config('app.admin','yes',true), set_config('app.user_id','',true)", [wid]);
      for (const t of new Set(x.templates)) await addType(q, { ...me, ws: wid, userId: null }, t, false);
      return c.json({ id: wid }, 201);
    });
  });
  api.use("*", async (c, next) => { if (c.get("me").scope === "operator") fail(403, "Operators set up workspaces and can't open what's in them"); await next(); });

  // --- cases ----------------------------------------------------------------------------------------
  api.get("/cases", (c) => run(c, async (q, me) => {
    need(me.scope !== "applicant"); const x = c.req.query(), tid = x.type && uuid.safeParse(x.type).success ? x.type : null;
    const rows = await q(`select k.id,k.type_id,k.number,k.stage,k.stage_kind,k.stage_since,k.title,k.subtitle,k.priority,k.source,k.org_id,o.name org,
        (select min(t.due)::text from tasks t where t.case_id=k.id and t.done_at is null and t.assignee=me_id()) my_due, exists(select 1 from tasks t where t.case_id=k.id and t.done_at is null and t.assignee=me_id()) mine
      from cases k left join orgs o on o.id=k.org_id
      where ($1::uuid is null or k.type_id=$1) and ($2='' or k.stage=$2) and ($3='' or ($3='none' and k.org_id is null) or k.org_id::text=$3)
        and ($4='' or strpos(lower(k.number||' '||k.title||' '||k.subtitle), lower($4))>0) and ($5='' or k.stage_kind in ('open','waiting'))
      order by k.priority desc, k.stage_since limit 500`, [tid, x.stage ?? "", x.org ?? "", (x.q ?? "").trim(), x.open ?? ""]);
    if (tid && rows.length) {
      const { cfg } = await typeRow(q, tid);
      if (cfg.listFields.length) {
        const by = new Map(rows.map((r) => [r.id, r]));
        for (const s of await q("select case_id, data from case_sections where case_id = any($1::uuid[]) and section = any($2)", [rows.map((r) => r.id), cfg.sections.filter((s) => s.fields.some((f) => cfg.listFields.includes(f.key))).map((s) => s.key)]))
          for (const f of cfg.listFields) if (s.data[f] != null) (by.get(s.case_id)!.fields ??= {})[f] = s.data[f];
      }
    }
    return c.json(rows);
  }));
  api.post("/cases", async (c) => {
    const x = await body(c, z.object({ type: uuid, answers: Answers, orgId: uuid.nullish() }));
    return run(c, async (q, me) => {
      const t = await typeRow(q, x.type); need(staff(me) && roleIs(me, t.cfg.createRoles)); if (!t.active) fail(409, "This kind of case is closed to new entries");
      const { k } = await openCase(q, me, t, x.answers, { source: "staff", orgId: me.scope === "org" ? me.orgId : x.orgId });
      return c.json({ id: k.id, number: k.number }, 201);
    });
  });
  api.get("/cases/:id", (c) => run(c, async (q, me) => {
    const cid = id(c), k = (await q("select k.*, o.name org from cases k left join orgs o on o.id=k.org_id where k.id=$1", [cid]))[0] ?? fail(404, "Case not found");
    const { cfg } = await typeRow(q, k.type_id), s = await scopeOf(q, me, k, cfg), applicant = me.scope === "applicant", all = staff(me);
    const raw = await readSections(q, cid), sections: Record<string, Values> = {};
    for (const x of cfg.sections) if (raw[x.key] && (!applicant || x.portal)) { sections[x.key] = await unseal(cfg, cid, raw[x.key]!); if (me.scope === "assigned") for (const f of x.fields) if (f.encrypted) delete sections[x.key]![f.key]; }
    const pick = (o: Row, ks: string[]) => Object.fromEntries(ks.map((f) => [f, o[f]])), basics = ["id", "type_id", "number", "stage", "stage_kind", "stage_since", "title", "subtitle", "org_id", "org"];
    const out: Row = { case: pick(k, all ? [...basics, "resume_stage", "priority", "source", "finished_on", "created_at"] : basics), sections,
      offers: me.readOnly ? [] : offers(cfg, k.stage, me.role, s, applicant).map((o) => ({ key: o.action.key, blocked: o.blocked, exception: o.exception })) };
    if (all || applicant) {
      const docs = await q("select id,kind,filename,size,status,reason,uploaded_by,created_at from documents where case_id=$1 order by created_at", [cid]), seen = new Set(cfg.documents.filter((x) => !applicant || x.portal).map((x) => x.key));
      out.documents = docs.filter((x) => seen.has(x.kind)).map((x) => (applicant ? { ...x, uploaded_by: undefined } : x)); out.required = requiredDocs(cfg, s).map((x) => x.key).filter((x) => seen.has(x));
    }
    if (!applicant) {
      out.tasks = await q("select t.*, u.name assignee_name, v.name done_by_name from tasks t left join users u on u.id=t.assignee left join users v on v.id=t.done_by where case_id=$1 order by t.created_at", [cid]);
      out.records = await q("select r.*, u.name author_name from records r left join users u on u.id=r.author where case_id=$1 order by r.created_at desc", [cid]);
      out.items = await q("select * from items where case_id=$1 order by created_at", [cid]);
    }
    if (all) {
      out.checks = runChecks(cfg, s);
      out.actions = await q("select a.*, u.name user_name from actions a left join users u on u.id=a.by_user where case_id=$1 order by a.created_at desc", [cid]);
      out.notes = await q("select n.*, u.name by_name from notes n left join users u on u.id=n.author where case_id=$1 order by n.created_at desc", [cid]);
      out.ledger = await q("select l.id::text id, l.kind, l.amount, l.period, l.entry_date, l.memo, i.label from ledger l left join items i on i.id=l.item_id where l.case_id=$1 order by l.id", [cid]);
      out.people = await q("select id,name,role,org_id,cleared(id,$2) cleared from users where active and (org_id is null or org_id=$1) order by name", [k.org_id, today()]);
    }
    return c.json(out);
  }));
  /** Applicants can change things until they submit. Staff follow each form's own settings. */
  const mayEdit = (me: Me, k: Row, cfg: CaseConfig, s: CaseConfig["sections"][number]) => me.scope === "applicant" ? s.portal && !!cfg.portal && k.stage === cfg.stages[0]!.key : roleIs(me, s.editRoles) && !finished(cfg, k.stage) && (!s.editStages.length || s.editStages.includes(k.stage));
  api.put("/cases/:id/sections/:key", async (c) => {
    const x = await body(c, Answers), cid = id(c);
    return run(c, async (q, me) => {
      const { k, cfg } = await caseRow(q, cid), s = cfg.sections.find((s) => s.key === c.req.param("key")) ?? fail(404, "Form not found");
      if (!mayEdit(me, k, cfg, s)) fail(403, "This form can't be changed at this step or by your role");
      const v = await seal(cfg, cid, answers(s.fields, x));
      if (cfg.unique.some((f) => f in v && v[f] == null && fieldOf(cfg, f)!.required) || cfg.title.some((f) => f in v && v[f] == null)) fail(422, "The details that identify this case can't be blank");
      const saved = await q("update case_sections set data=data||$3::jsonb, shared=$4 where case_id=$1 and section=$2 returning section", [cid, s.key, JSON.stringify(v), s.sharedWithAssigned]);
      if (!saved.length) await q("insert into case_sections values ($1,$2,$3,$4)", [cid, s.key, s.sharedWithAssigned, JSON.stringify(v)]); // a form added after the case was opened
      await refresh(q, me, k, cfg); return c.json({ ok: true });
    });
  });
  api.post("/cases/:id/act/:action", async (c) => {
    const x = await body(c, z.object({ answers: Answers.default({}), exception: opt(1000) })), cid = id(c);
    return run(c, async (q, me) => {
      if (me.readOnly) need(false);
      const { k, cfg, version } = await caseRow(q, cid), s = await scopeOf(q, me, k, cfg);
      const o = offers(cfg, k.stage, me.role, s, me.scope === "applicant").find((o) => o.action.key === c.req.param("action")) ?? fail(409, "That isn't available now. Reload to see where the case is."), a = o.action;
      if (o.blocked.length && !o.exception) fail(422, o.blocked[0]!);
      if (o.blocked.length && !x.exception) fail(422, "Give the reason for this exception");
      if (a.notSameAs && (await elevated(q, me, () => q("select by_user from actions where case_id=$1 and key=$2 order by created_at desc limit 1", [cid, a.notSameAs])))[0]?.by_user === me.userId) fail(403, "Someone else has to do this step");
      const v = answers(a.ask, x.answers); complete(a.ask, v, s);
      const to = stageOf(cfg, target(a, k.resume_stage) ?? "") ?? fail(409, "The step this case paused at no longer exists. Ask your administrator.");
      if (a.money === "pay") {
        for (const i of await q("select * from items where case_id=$1 and status='completed'", [cid])) { if (i.final_cost > 0) await post(q, me, { type: k.type_id, kind: "pay", amount: i.final_cost, period: periodOf(cfg, today()), k, item: i.id, memo: String(Object.values(v).find((z) => typeof z === "string") ?? "") || null }); await q("update items set status='paid' where id=$1", [i.id]); }
        await releaseOpen(q, me, cfg, k, "Under the approved amount");
      }
      if (a.money === "release") await releaseOpen(q, me, cfg, k, a.label);
      await q("insert into actions(case_id,key,label,from_stage,to_stage,version,checks,answers,exception_reason,by_user,by_name) values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)",
        [cid, a.key, a.label, k.stage, to.key, version, a.needsChecks ? JSON.stringify(runChecks(cfg, s)) : null, JSON.stringify(v), o.blocked.length ? x.exception : null, me.userId ?? null, me.name]);
      await q("update cases set stage=$2, stage_kind=$3, stage_since=case when stage=$2 then stage_since else now() end, resume_stage=$4, finished_on=$5 where id=$1",
        [cid, to.key, to.kind, to.kind === "waiting" ? (stageOf(cfg, k.stage)?.kind === "waiting" ? k.resume_stage : k.stage) : null, ["done", "closed"].includes(to.kind) ? today() : null]);
      await signal(q, k, a.signal); return c.json({ ok: true });
    });
  });
  api.post("/cases/:id/link", (c) => run(c, async (q, me) => {
    const { k, cfg } = await caseRow(q, id(c)); need(staff(me) && !me.readOnly && roleIs(me, cfg.createRoles));
    if (!cfg.portal || k.stage !== cfg.stages[0]!.key) fail(409, "Links work only while the application is open");
    return c.json({ url: await makeLink(q, k.id, cfg.portal!.linkDays), days: cfg.portal!.linkDays }, 201);
  }));
  api.post("/cases/:id/assign", async (c) => {
    const x = await body(c, z.object({ orgId: uuid.nullable(), reason: opt(500) })), cid = id(c);
    return run(c, async (q, me) => {
      need(me.scope === "all" && !me.readOnly); const { k, cfg } = await caseRow(q, cid); if (finished(cfg, k.stage)) fail(409, "This case is finished");
      if ((await q("select 1 from ledger where case_id=$1 limit 1", [cid])).length) fail(409, "Money is already committed under the current organization");
      let orgId = x.orgId; if (!orgId) { const r = route(cfg, await scopeOf(q, me, k, cfg), await loads(q)); if (!r.org) fail(409, r.reason); orgId = r.org!.id; }
      if (!(await q("select 1 from orgs where id=$1 and active", [orgId])).length) fail(422, "Choose an active organization");
      if (k.org_id && k.org_id !== orgId && !x.reason) fail(422, "Give the reason for moving this case");
      await q("update cases set org_id=$2 where id=$1", [cid, orgId]);
      await q("update tasks set assignee=null where case_id=$1 and done_at is null", [cid]);
      if (x.reason) await q("insert into notes(case_id,body,author) values ($1,$2,$3)", [cid, "Organization changed: " + x.reason, me.userId]);
      await q("update intake set resolved=true where case_id=$1 and outcome='waiting'", [cid]); await signal(q, k, "assigned"); return c.json({ ok: true });
    });
  });
  api.post("/cases/:id/notes", async (c) => {
    const x = await body(c, z.object({ body: text(4000) })), cid = id(c);
    return run(c, async (q, me) => { need(staff(me) && !me.readOnly); await caseRow(q, cid); await q("insert into notes(case_id,body,author) values ($1,$2,$3)", [cid, x.body, me.userId]); return c.json({ ok: true }, 201); });
  });

  // --- documents ------------------------------------------------------------------------------------------
  api.post("/cases/:id/documents", async (c) => {
    const cid = id(c); if (Number(c.req.header("content-length") ?? 0) > MAX_FILE + 10_000) fail(422, "Files can be up to 10 MB");
    const form = await c.req.formData().catch(() => fail(400, "The file could not be read")), file = form.get("file"), kind = String(form.get("kind") ?? "");
    if (!(file instanceof File)) return fail(422, "Choose a file"); if (file.size > MAX_FILE) fail(422, "Files can be up to 10 MB");
    const bytes = new Uint8Array(await file.arrayBuffer()), mime = sniff(bytes) ?? fail(422, "Upload a PDF, PNG or JPEG file");
    return run(c, async (q, me) => {
      const { k, cfg } = await caseRow(q, cid), t = cfg.documents.find((x) => x.key === kind) ?? fail(422, "Choose what kind of document this is");
      if (me.scope === "applicant" ? !t.portal || k.stage !== cfg.stages[0]!.key : !roleIs(me, cfg.documentRoles) || finished(cfg, k.stage)) fail(403, "Documents can't be added at this step or by your role");
      const did = crypto.randomUUID();
      await q("insert into documents(id,case_id,kind,filename,mime,size,content_enc,uploaded_by) values ($1,$2,$3,$4,$5,$6,$7,$8)", [did, cid, kind, file.name.replace(/[^\w .()-]/g, "_").slice(-120) || "document", mime, bytes.length, await d.vault.seal(bytes, "document:" + did), me.name]);
      return c.json({ id: did }, 201);
    });
  });
  api.get("/documents/:id", (c) => run(c, async (q) => {
    const did = id(c), r = (await q("select filename,mime,content_enc,kind,case_id from documents where id=$1", [did]))[0] ?? fail(404, "Document not found");
    if (c.get("me").scope === "applicant") { const t = (await q("select type_id from cases where id=$1", [r.case_id]))[0]!; if (!(await typeRow(q, t.type_id)).cfg.documents.some((x) => x.key === r.kind && x.portal)) fail(404, "Document not found"); }
    return c.body((await d.vault.open(r.content_enc, "document:" + did)) as any, 200, { "Content-Type": r.mime, "Content-Disposition": `attachment; filename="${r.filename}"` });
  }));
  api.post("/documents/:id/review", async (c) => {
    const x = await body(c, z.object({ accept: z.boolean(), reason: opt(500) })), did = id(c);
    return run(c, async (q, me) => {
      if (!x.accept && !x.reason) fail(422, "Say what's wrong so it can be fixed");
      const r = (await q("select case_id from documents where id=$1", [did]))[0] ?? fail(404, "Document not found"), { k, cfg } = await caseRow(q, r.case_id);
      need(roleIs(me, cfg.documentRoles)); if (finished(cfg, k.stage)) fail(409, "This case is finished");
      await q("update documents set status=$2,reason=$3,reviewed_by=$4 where id=$1", [did, x.accept ? "accepted" : "rejected", x.reason, me.userId]);
      if (!x.accept) await signal(q, k, "document_needed"); return c.json({ ok: true });
    });
  });

  // --- tasks, logs and costs --------------------------------------------------------------------------------
  const addItem = async (q: Q, me: Me, cfg: CaseConfig, cid: string, x: { code: string; estimate: number }) => {
    const m = cfg.costs?.catalog.find((m) => m.code === x.code) ?? fail(422, "Choose an item from the list");
    await q("insert into items(case_id,code,label,category,estimate,proposed_by) values ($1,$2,$3,$4,$5,$6)", [cid, m.code, m.label, m.category, x.estimate, me.userId]);
  };
  api.post("/cases/:id/tasks", async (c) => {
    const x = await body(c, z.object({ key: z.string(), assignee: uuid.nullish(), ask: opt(300), due: day.nullish() })), cid = id(c);
    return run(c, async (q, me) => {
      const { k, cfg } = await caseRow(q, cid), t = cfg.tasks.find((t) => t.key === x.key) ?? fail(422, "Choose a task"); need(staff(me) && roleIs(me, t.manageRoles));
      if (!t.stages.includes(k.stage)) fail(409, "This task doesn't belong to the current step");
      if (x.assignee) {
        const u = (await q("select role, cleared(id,$4) ok from users where id=$1 and active and role=any($2) and (org_id is null or org_id=$3)", [x.assignee, t.assignRoles, k.org_id, today()]))[0] ?? fail(422, "Choose someone who can do this task for this organization");
        if (t.volunteers && !u.ok && me.roles.find((r) => r.key === u.role)?.volunteering === "volunteer") fail(422, "This volunteer isn't cleared for household visits yet. A coordinator can clear them.");
      } else { if (!t.volunteers) fail(422, "Choose who does this"); if (!x.ask) fail(422, "Say what volunteers should know before one of them takes it"); }
      const due = x.due ?? (t.dueDays ? new Date(Date.parse(today()) + t.dueDays * 864e5).toISOString().slice(0, 10) : null), open = (await q("select id from tasks where case_id=$1 and key=$2 and done_at is null", [cid, t.key]))[0];
      if (open) await q("update tasks set assignee=$2,due=$3,ask=coalesce($4,ask) where id=$1", [open.id, x.assignee ?? null, due, x.ask]); else await q("insert into tasks(case_id,key,label,assignee,due,ask,ends_access) values ($1,$2,$3,$4,$5,$6,$7)", [cid, t.key, t.label, x.assignee ?? null, due, x.ask, t.volunteers]);
      return c.json({ ok: true }, 201);
    });
  });
  const ItemInput = z.object({ code: z.string(), estimate: cents });
  api.post("/tasks/:id/complete", async (c) => {
    const x = await body(c, z.object({ answers: Answers, items: z.array(ItemInput).max(50).default([]), hours: z.number().positive().max(24).nullish() })), tid = id(c);
    return run(c, async (q, me) => {
      const t = (await q("select * from tasks where id=$1 and done_at is null", [tid]))[0] ?? fail(404, "Task not found or already done"), { k, cfg } = await caseRow(q, t.case_id), def = cfg.tasks.find((z) => z.key === t.key) ?? fail(409, "This task is no longer part of the process");
      need(!me.readOnly && (t.assignee === me.userId || (staff(me) && roleIs(me, def.manageRoles)))); if (!def.stages.includes(k.stage)) fail(409, "The case has moved on from this task");
      const v = answers(def.fields, x.answers); complete(def.fields, v, await scopeOf(q, me, k, cfg));
      if (x.items.length && !def.addsItems) fail(422, "This task doesn't list costs"); for (const i of x.items) await addItem(q, me, cfg, k.id, i);
      await q("update tasks set data=$2, done_by=$3, done_at=now() where id=$1", [tid, JSON.stringify(v), me.userId]);
      const on = def.fields.filter((f) => f.type === "date").map((f) => v[f.key] as string | null).find((x) => x && x <= today()) ?? today();
      if (x.hours && me.volunteering === "volunteer") await q("insert into volunteer_hours(workspace_id,user_id,on_date,hours,what,task_id) values ($1,$2,$3,$4,$5,$6)", [me.ws, me.userId, on, x.hours, t.label, tid]);
      return c.json({ ok: true });
    });
  });
  const saveRecord = async (c: C, rid: string | null) => {
    const x = await body(c, z.object({ kind: z.string(), answers: Answers })), cid = rid ? null : id(c);
    return run(c, async (q, me) => {
      const old = rid ? ((await q("select * from records where id=$1", [rid]))[0] ?? fail(404, "Entry not found")) : null, { k, cfg } = await caseRow(q, old?.case_id ?? cid), r = cfg.records.find((r) => r.key === (old?.kind ?? x.kind)) ?? fail(422, "Choose a log");
      need(roleIs(me, r.editRoles)); if (finished(cfg, k.stage) || (r.stages.length && !r.stages.includes(k.stage))) fail(409, "Entries can't be changed at this step");
      const v = answers(r.fields, x.answers); complete(r.fields, v, await scopeOf(q, me, k, cfg));
      if (old) await q("update records set data=$2, shared=$3, updated_at=now() where id=$1", [old.id, JSON.stringify(v), r.sharedWithAssigned]); else await q("insert into records(case_id,kind,shared,data,author) values ($1,$2,$3,$4,$5)", [k.id, r.key, r.sharedWithAssigned, JSON.stringify(v), me.userId]);
      return c.json({ ok: true }, old ? 200 : 201);
    });
  };
  api.post("/cases/:id/records", (c) => saveRecord(c, null)); api.put("/records/:id", (c) => saveRecord(c, id(c)));
  api.post("/cases/:id/items", async (c) => {
    const x = await body(c, ItemInput), cid = id(c);
    return run(c, async (q, me) => { const { k, cfg } = await caseRow(q, cid); need(cfg.costs && roleIs(me, cfg.costs.addRoles)); if (!cfg.costs!.addStages.includes(k.stage)) fail(409, "Costs can't be added at this step"); await addItem(q, me, cfg, cid, x); return c.json({ ok: true }, 201); });
  });
  const itemCase = async (q: Q, iid: string) => { const i0 = (await q("select case_id from items where id=$1", [iid]))[0] ?? fail(404, "Cost not found"), r = await caseRow(q, i0.case_id); return { ...r, costs: r.cfg.costs ?? fail(409, "Costs are off for this kind of case"), i: (await q("select * from items where id=$1", [iid]))[0]! }; };
  api.post("/items/:id/decide", async (c) => {
    const x = await body(c, z.object({ approve: z.boolean(), amount: cents.nullish(), reason: opt(500) })), iid = id(c);
    return run(c, async (q, me) => {
      const { k, cfg, costs, i } = await itemCase(q, iid); need(staff(me) && roleIs(me, costs.approveRoles)); if (!costs.approveStages.includes(k.stage)) fail(409, "Costs can't be approved at this step");
      if (!x.approve) { if (i.status !== "proposed") fail(409, "Only a proposed cost can be declined"); await q("update items set status='declined', approved_by=$2 where id=$1", [iid, me.userId]); return c.json({ ok: true }); }
      if (!["proposed", "approved"].includes(i.status)) fail(409, "This cost is already closed");
      if (costs.secondPerson && i.proposed_by === me.userId) fail(403, "Someone other than the person who proposed a cost has to approve it");
      const amount = x.amount ?? i.estimate, limit = costs.catalog.find((z) => z.code === i.code)?.limit, others = Number((await q("select coalesce(sum(approved),0)::float8 s from items where case_id=$1 and id<>$2 and status in ('approved','completed','paid')", [k.id, iid]))[0]!.s);
      const over = (limit != null && amount > limit) || (costs.caseLimit != null && others + amount > costs.caseLimit);
      if (over && !costs.overLimitRoles.includes(me.role)) fail(403, "This is over the cost limit and needs someone who can approve exceptions"); if (over && !x.reason) fail(422, "Give the reason for going over the limit");
      const delta = amount - (i.approved ?? 0), period = periodOf(cfg, today());
      if (delta > 0) { // the lock makes approvals take turns, so together they can't promise more than the fund has
        await q("select lock_fund($1)", [k.type_id]); if (Number((await q("select fund_used($1,'main') u", [k.type_id]))[0]!.u) + delta > costs.budget) fail(409, "This would commit more than the fund has left");
        await post(q, me, { type: k.type_id, kind: "commit", amount: delta, period, k, item: iid });
      } else if (delta < 0) await post(q, me, { type: k.type_id, kind: "release", amount: -delta, period, k, item: iid, memo: "Approved amount lowered" });
      await q("update items set status='approved', approved=$2, approved_by=$3, over_limit_reason=$4 where id=$1", [iid, amount, me.userId, over ? x.reason : null]); return c.json({ ok: true });
    });
  });
  api.post("/items/:id/complete", async (c) => {
    const x = await body(c, z.object({ date: day, finalCost: cents })), iid = id(c);
    return run(c, async (q, me) => {
      const { k, costs, i } = await itemCase(q, iid); need(roleIs(me, costs.completeRoles)); if (!costs.completeStages.includes(k.stage)) fail(409, "Costs can't be completed at this step");
      if (!["approved", "completed"].includes(i.status)) fail(409, "This cost isn't approved"); if (x.date > today()) fail(422, "The date can't be in the future"); if (x.finalCost > i.approved) fail(422, "The final cost is more than was approved. Ask for a higher approval first.");
      await q("update items set status='completed', completed_on=$2, final_cost=$3 where id=$1", [iid, x.date, x.finalCost]); return c.json({ ok: true });
    });
  });
  api.get("/cases/:id/history", (c) => run(c, async (q, me) => { need(staff(me)); return c.json((await q("select id::text,at,actor,tbl,action,before,after from audit_log where case_id=$1 order by audit_log.id desc limit 500", [id(c)])).map((r) => JSON.parse(JSON.stringify(r, (_, v) => (v && typeof v === "object" && "enc" in v ? "protected" : v))))); }));

  // --- money and reports ---------------------------------------------------------------------------------------
  const S = (kind: string) => `coalesce(sum(amount) filter (where kind='${kind}'),0)::float8`, totals = `${S("commit")} - ${S("release")} - ${S("pay")} committed, ${S("pay")} paid`;
  api.get("/types/:id/ledger", (c) => run(c, async (q, me) => {
    need(staff(me)); const t = await typeRow(q, id(c)); if (!t.cfg.costs) fail(404, "Costs are off for this kind of case");
    return c.json({ total: (await q(`select ${totals} from ledger where type_id=$1 and fund='main'`, [t.id]))[0], byPeriod: await q(`select period, ${totals} from ledger where type_id=$1 and fund='main' group by period order by period`, [t.id]),
      byOrg: await q(`select coalesce(o.name,'No organization') name, ${totals} from ledger l left join orgs o on o.id=l.org_id where type_id=$1 and fund='main' group by o.name order by 1`, [t.id]), overhead: await q("select id::text, amount, memo, entry_date from ledger where type_id=$1 and fund='overhead' order by ledger.id desc", [t.id]),
      entries: await q("select l.id::text, l.kind, l.amount, l.entry_date, k.number, k.id case_id, o.name org, i.label from ledger l join cases k on k.id=l.case_id left join orgs o on o.id=l.org_id left join items i on i.id=l.item_id where l.type_id=$1 and fund='main' order by l.id desc limit 200", [t.id]) });
  }));
  api.post("/types/:id/overhead", async (c) => {
    const x = await body(c, z.object({ amount: cents, memo: text(300), date: day }));
    return run(c, async (q, me) => {
      admin(me); const t = await typeRow(q, id(c)); if (!t.cfg.costs?.overheadBudget) fail(409, "There is no overhead fund for this kind of case");
      await q("select lock_fund($1)", [t.id]); if (Number((await q("select fund_used($1,'overhead') u", [t.id]))[0]!.u) + x.amount > t.cfg.costs!.overheadBudget) fail(409, "This is more than the overhead fund has left");
      await post(q, me, { type: t.id, fund: "overhead", kind: "pay", amount: x.amount, period: periodOf(t.cfg, x.date), memo: x.memo, date: x.date }); return c.json({ ok: true }, 201);
    });
  });
  const groupable = (cfg: CaseConfig) => allFields(cfg).filter((f) => !f.encrypted && (["choice", "yesno", "multichoice"].includes(f.type) || f.key === cfg.routing?.field)).map((f) => ({ key: f.key, label: f.label }));
  const paidJoin = "left join (select case_id, sum(amount) paid from ledger where kind='pay' group by case_id) l on l.case_id=k.id";
  api.get("/types/:id/report", (c) => run(c, async (q, me) => {
    need(staff(me)); const t = await typeRow(q, id(c)), { cfg } = t, by = groupable(cfg).find((g) => g.key === c.req.query("by"))?.key ?? groupable(cfg).find((g) => cfg.listFields.includes(g.key))?.key ?? groupable(cfg)[0]?.key;
    const done = await q("select finished_on from cases where type_id=$1 and stage_kind='done'", [t.id]), paid = await q(`select period, ${S("pay")} paid from ledger where type_id=$1 and fund='main' group by period`, [t.id]);
    const section = by && cfg.sections.find((s) => s.fields.some((f) => f.key === by))!.key;
    const groups = by ? await q(`select v.x value, count(*)::int cases, count(*) filter (where k.stage_kind='done')::int finished, coalesce(sum(l.paid),0)::float8 paid from cases k join case_sections s on s.case_id=k.id and s.section=$2 ${paidJoin}
      cross join lateral (select jsonb_array_elements_text(case when jsonb_typeof(s.data->$3)='array' then s.data->$3 when s.data->$3 is null or s.data->$3='null' then '["Not answered"]' else jsonb_build_array(s.data->$3) end) x) v where k.type_id=$1 group by v.x order by cases desc, value`, [t.id, section, by]) : [];
    const logs = [];
    for (const r of cfg.records) {
      const data = await q("select r.case_id, r.data from records r join cases k on k.id=r.case_id where k.type_id=$1 and r.kind=$2", [t.id, r.key]), tally: Row[] = [];
      for (const f of r.fields) {
        if (["number", "money"].includes(f.type)) { const xs = data.map((x) => x.data[f.key]).filter((x) => typeof x === "number"); tally.push({ label: f.label, type: f.type, total: xs.reduce((a, b) => a + b, 0), average: xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : null }); }
        if (f.type === "choice") tally.push({ label: f.label, type: f.type, counts: f.options.map((o) => [o, data.filter((x) => x.data[f.key] === o).length]).filter((x) => x[1]) });
      }
      logs.push({ key: r.key, label: r.many, entries: data.length, cases: new Set(data.map((x) => x.case_id)).size, tally });
    }
    return c.json({ stages: await q("select stage, count(*)::int n from cases where type_id=$1 group by stage", [t.id]), finished: done.length, periods: cfg.costs?.periods.map((p, i) => ({ ...p, finished: done.filter((x) => periodOf(cfg, x.finished_on) === i).length, paid: Number(paid.find((x) => x.period === i)?.paid ?? 0) })) ?? null,
      orgs: await q("select coalesce(o.name,'No organization') name, count(*)::int cases, count(*) filter (where k.stage_kind='done')::int finished from cases k left join orgs o on o.id=k.org_id where k.type_id=$1 group by o.name order by 1", [t.id]), groupable: groupable(cfg), by, groups, logs,
      items: await q("select category, count(*)::int n, sum(coalesce(final_cost,0))::float8 cost from items i join cases k on k.id=i.case_id where k.type_id=$1 and i.status in ('completed','paid') group by category order by category", [t.id]) });
  }));
  const file = (c: C, name: string, s: string) => c.body(s, 200, { "Content-Type": "text/csv; charset=utf-8", "Content-Disposition": `attachment; filename="${name}"` });
  api.get("/types/:id/cases.csv", (c) => run(c, async (q, me) => {
    need(staff(me)); const t = await typeRow(q, id(c)), fields = allFields(t.cfg).filter((f) => !f.encrypted && f.type !== "list"), data = new Map<string, Values>();
    for (const s of await q("select s.case_id, s.data from case_sections s join cases k on k.id=s.case_id where k.type_id=$1", [t.id])) data.set(s.case_id, { ...data.get(s.case_id), ...s.data });
    const rows = (await q(`select k.id, k.number, o.name org, k.stage, k.created_at::date::text opened, k.finished_on, coalesce(l.paid,0)::float8 paid from cases k left join orgs o on o.id=k.org_id ${paidJoin} where k.type_id=$1 order by k.number`, [t.id])).map((k) => {
      const v = data.get(k.id) ?? {}, r: Row = { Number: k.number, Organization: k.org, Step: stageOf(t.cfg, k.stage)?.label ?? k.stage, Opened: k.opened, Finished: k.finished_on, ...(t.cfg.costs ? { Paid: k.paid / 100 } : {}) };
      for (const f of fields) { const x = v[f.key]; r[f.label in r ? `${f.label} (${f.key})` : f.label] = x == null ? null : f.type === "money" ? (x as number) / 100 : typeof x === "boolean" ? (x ? "Yes" : "No") : Array.isArray(x) ? x.join("; ") : x; } return r;
    });
    return file(c, "cases.csv", csv(rows));
  }));
  api.get("/types/:id/ledger.csv", (c) => run(c, async (q, me) => { need(staff(me)); const t = await typeRow(q, id(c)); return file(c, "ledger.csv", csv(await q("select l.id::text entry, l.entry_date, l.fund, l.kind, l.amount::float8/100 amount, l.period+1 period, o.name organization, k.number case_number, i.label item, l.memo from ledger l left join cases k on k.id=l.case_id left join orgs o on o.id=l.org_id left join items i on i.id=l.item_id where l.type_id=$1 order by l.id", [t.id]))); }));

  // --- configuration ---------------------------------------------------------------------------------------------
  /** Publishing must not strand work already in progress. */
  const conflicts = async (q: Q, t: Row, cfg: CaseConfig) => {
    const out: { where: string; message: string }[] = []; if (!t.published) return out;
    const old = CaseConfig.parse(t.published), used = await q("select * from stages_in_use($1)", [t.id]); if (!used.length) return out;
    for (const s of used) if (!stageOf(cfg, s.stage)) out.push({ where: "Steps", message: `${s.n} case${s.n === 1 ? " is" : "s are"} at "${stageOf(old, s.stage)?.label ?? s.stage}", so it can't be removed yet` });
    for (const s of used) { const a = stageOf(old, s.stage), b = stageOf(cfg, s.stage); if (a && b && a.kind !== b.kind) out.push({ where: "Steps", message: `"${a.label}" has cases, so it can't change between open, paused, finished and closed` }); }
    for (const f of allFields(old)) { const n = fieldOf(cfg, f.key); if (n && (n.type !== f.type || n.encrypted !== f.encrypted)) out.push({ where: "Forms", message: `"${f.label}" already has answers, so its type and protection can't change. Add a new question instead.` }); const a = old.sections.find((s) => s.fields.includes(f))!.key, b = n && cfg.sections.find((s) => s.fields.includes(n))!.key; if (b && a !== b) out.push({ where: "Forms", message: `"${f.label}" already has answers, so it can't move to another form` }); }
    if (old.costs && !cfg.costs) out.push({ where: "Costs", message: "Costs are in use and can't be turned off" });
    if (old.costs && cfg.costs && cfg.costs.periods.length < old.costs.periods.length) out.push({ where: "Costs", message: "Funding periods can be added or changed, but not removed" });
    if (cfg.costs && Number((await q("select fund_used($1,'main') u", [t.id]))[0]!.u) > cfg.costs.budget) out.push({ where: "Costs", message: "The budget is less than what is already committed" });
    return out;
  };
  const review = async (q: Q, me: Me, t: Row, cfg: CaseConfig) => {
    const other = (await q("select draft->>'name' n from case_types where id<>$1 and (published->>'prefix'=$2 or draft->>'prefix'=$2)", [t.id, cfg.prefix]))[0];
    return [...problems(cfg, me.roles), ...(await conflicts(q, t, cfg)), ...(other ? [{ where: "Basics", message: `"${other.n}" already uses the prefix ${cfg.prefix}` }] : [])];
  };
  const draftRow = async (q: Q, tid: string) => (await q("select * from case_types where id=$1 for update", [tid]))[0] ?? fail(404, "Not found");
  api.post("/types", async (c) => { const x = await body(c, z.object({ template: z.string() })); return run(c, async (q, me) => { admin(me); return c.json({ id: await addType(q, me, x.template, false) }, 201); }); });
  api.get("/types/:id/draft", (c) => run(c, async (q, me) => {
    admin(me); const t = await draftRow(q, id(c)), cfg = CaseConfig.parse(t.draft);
    return c.json({ id: t.id, rev: t.draft_rev, version: t.version, active: t.active, draft: cfg, published: t.published && CaseConfig.parse(t.published), problems: await review(q, me, t, cfg), versions: await q("select v.version, v.note, v.published_at, u.name by_name from case_type_versions v left join users u on u.id=v.published_by where case_type_id=$1 order by v.version desc", [t.id]) });
  }));
  api.put("/types/:id/draft", async (c) => {
    const x = await body(c, z.object({ rev: z.number().int(), config: CaseConfig }));
    return run(c, async (q, me) => { admin(me); const t = await draftRow(q, id(c)); if (t.draft_rev !== x.rev) fail(409, "Someone else changed this draft. Reload to get their changes."); await q("update case_types set draft=$2, draft_rev=draft_rev+1 where id=$1", [t.id, JSON.stringify(x.config)]); return c.json({ rev: x.rev + 1, problems: await review(q, me, t, x.config) }); });
  });
  api.post("/types/:id/publish", async (c) => {
    const x = await body(c, z.object({ rev: z.number().int(), note: opt(500) }));
    return run(c, async (q, me) => {
      admin(me); const t = await draftRow(q, id(c)); if (t.draft_rev !== x.rev) fail(409, "Someone else changed this draft. Reload to get their changes.");
      const cfg = CaseConfig.parse(t.draft), bad = await review(q, me, t, cfg); if (bad.length) fail(422, `${bad[0]!.where}: ${bad[0]!.message}`);
      await q("update case_types set published=$2, version=version+1 where id=$1", [t.id, JSON.stringify(cfg)]);
      await q("insert into case_type_versions(case_type_id,version,config,published_by,note) values ($1,$2,$3,$4,$5)", [t.id, t.version + 1, JSON.stringify(cfg), me.userId, x.note]);
      await q("update case_sections s set shared = coalesce((select (x->>'sharedWithAssigned')::boolean from jsonb_array_elements($2::jsonb) x where x->>'key'=s.section), false) from cases k where k.id=s.case_id and k.type_id=$1", [t.id, JSON.stringify(cfg.sections)]);
      await q("update records r set shared = coalesce((select (x->>'sharedWithAssigned')::boolean from jsonb_array_elements($2::jsonb) x where x->>'key'=r.kind), false) from cases k where k.id=r.case_id and k.type_id=$1", [t.id, JSON.stringify(cfg.records)]);
      return c.json({ version: t.version + 1 });
    });
  });
  api.post("/types/:id/restore", async (c) => { const x = await body(c, z.object({ version: z.number().int() })); return run(c, async (q, me) => { admin(me); const t = await draftRow(q, id(c)), v = (await q("select config from case_type_versions where case_type_id=$1 and version=$2", [t.id, x.version]))[0] ?? fail(404, "No such version"); await q("update case_types set draft=$2, draft_rev=draft_rev+1 where id=$1", [t.id, JSON.stringify(v.config)]); return c.json({ ok: true }); }); });
  api.put("/types/:id/active", async (c) => { const x = await body(c, z.object({ active: z.boolean() })); return run(c, async (q, me) => { admin(me); const t = await draftRow(q, id(c)); await q("update case_types set active=$2 where id=$1", [t.id, x.active]); return c.json({ ok: true }); }); });
  api.put("/roles", async (c) => {
    const x = await body(c, z.array(Role).min(1).max(40));
    return run(c, async (q, me) => {
      admin(me); if (new Set(x.map((r) => r.key)).size !== x.length) fail(422, "Two roles have the same short name");
      if (x.some((r) => r.admin && (r.scope !== "all" || r.readOnly))) fail(422, "Administrators need to see every case and be able to make changes");
      for (const r of x) { if (r.volunteering === "volunteer" && (r.scope !== "assigned" || r.readOnly)) fail(422, `"${r.label}": volunteers can only see what's assigned to them, and need to be able to make changes`); if (r.volunteering === "coordinator" && (r.scope === "org" || r.readOnly)) fail(422, `"${r.label}": coordinators work across the whole organization and need to be able to make changes`); } if (!x.find((r) => r.key === me.role)?.admin) fail(409, "You can't remove your own administrator access");
      for (const u of await q("select distinct role, (org_id is null) no_org from users")) { const r = x.find((r) => r.key === u.role); if (!r) fail(409, `People still have the role "${me.roles.find((r) => r.key === u.role)?.label ?? u.role}"`); if (r!.scope === "org" && u.no_org) fail(409, `Someone with the role "${r!.label}" has no organization`); }
      for (const t of await q("select published from case_types where published is not null")) { const cfg = CaseConfig.parse(t.published), p = problems(cfg, x)[0]; if (p) fail(409, `${cfg.name}, ${p.where}: ${p.message}`); }
      await q("update workspaces set roles=$2 where id=$1", [me.ws, JSON.stringify(x)]); return c.json({ ok: true });
    });
  });

  // --- people, organizations, partners -----------------------------------------------------------------------------
  api.get("/orgs", (c) => run(c, async (q, me) => { need(staff(me)); return c.json(me.scope === "org" ? await q("select id,name from orgs where id=$1", [me.orgId]) : await loads(q)); }));
  const Org = z.object({ name: text(160), serves: z.array(text(120)).max(500), capacity: z.number().int().min(0).max(100000), accepting: z.boolean(), active: z.boolean() });
  api.post("/orgs", async (c) => { const x = await body(c, Org); return run(c, async (q, me) => { admin(me); await q("insert into orgs(workspace_id,name,serves,capacity,accepting,active) values ($1,$2,$3,$4,$5,$6)", [me.ws, x.name, x.serves, x.capacity, x.accepting, x.active]); return c.json({ ok: true }, 201); }); });
  api.put("/orgs/:id", async (c) => { const x = await body(c, Org); return run(c, async (q, me) => { admin(me); return (await q("update orgs set name=$2,serves=$3,capacity=$4,accepting=$5,active=$6 where id=$1 returning id", [id(c), x.name, x.serves, x.capacity, x.accepting, x.active])).length ? c.json({ ok: true }) : fail(404, "Not found"); }); });
  api.get("/users", (c) => run(c, async (q, me) => { need(me.admin || me.people || me.scope === "all"); return c.json(await q("select u.id,u.name,u.email,u.role,u.active,u.org_id,o.name org from users u left join orgs o on o.id=u.org_id order by o.name nulls first,u.name")); }));
  const User = z.object({ name: text(120), email: z.email(), role: z.string(), orgId: uuid.nullable(), active: z.boolean() });
  const checkUser = async (q: Q, me: Me, x: z.output<typeof User>, uid?: string) => {
    const r = me.roles.find((r) => r.key === x.role) ?? fail(422, "Choose a role");
    if (!me.admin && me.volunteering === "coordinator" && r.volunteering === "volunteer" && !x.orgId) { const old = uid ? (await q("select role from users where id=$1", [uid]))[0] : null; if (!uid || me.roles.find((z) => z.key === old?.role)?.volunteering === "volunteer") return; }
    need(me.admin || me.people);
    if (r.scope === "org" && !x.orgId) fail(422, "This role needs an organization");
    if (!me.admin) { if (r.admin || r.scope === "all" || x.orgId !== me.orgId) fail(403, "You can only manage people in your own organization, below administrator level"); const old = uid && (await q("select role from users where id=$1", [uid]))[0]; if (old && me.roles.find((z) => z.key === old.role)?.scope === "all") fail(403, "Only an administrator can change this person"); }
    if (uid === me.userId && (!x.active || x.role !== me.role)) fail(409, "You can't remove your own access");
  };
  api.post("/users", async (c) => { const x = await body(c, User); return run(c, async (q, me) => { await checkUser(q, me, x); await q("insert into users(workspace_id,name,email,role,org_id,active) values ($1,$2,$3,$4,$5,$6)", [me.ws, x.name, x.email, x.role, x.orgId, x.active]); return c.json({ ok: true }, 201); }); });
  api.put("/users/:id", async (c) => { const x = await body(c, User); return run(c, async (q, me) => { const uid = id(c); await checkUser(q, me, x, uid); return (await q("update users set name=$2,email=$3,role=$4,org_id=$5,active=$6 where id=$1 returning id", [uid, x.name, x.email, x.role, x.orgId, x.active])).length ? c.json({ ok: true }) : fail(404, "Not found"); }); });
  api.get("/partners", (c) => run(c, async (q, me) => { admin(me); return c.json({ keys: await q("select id,name,active,created_at from api_keys order by created_at"), intake: await q("select i.*, k.number from intake i left join cases k on k.id=i.case_id order by i.resolved, (i.outcome='assigned'), i.received_at desc limit 200"), events: await q("select e.id::text,e.external_id,e.status,e.created_at,e.acknowledged_at,k.number,k.id case_id from status_events e join cases k on k.id=e.case_id order by e.id desc limit 100") }); }));
  api.post("/partners/keys", async (c) => { const x = await body(c, z.object({ name: text(100) })); return run(c, async (q, me) => { admin(me); const key = randomToken(); await q("insert into api_keys(workspace_id,name,key_hash) values ($1,$2,$3)", [me.ws, x.name, await sha256(key)]); return c.json({ key }, 201); }); });
  api.post("/partners/keys/:id/off", (c) => run(c, async (q, me) => { admin(me); await q("update api_keys set active=false where id=$1", [id(c)]); return c.json({ ok: true }); }));
  api.post("/intake/:id/resolve", (c) => run(c, async (q, me) => { admin(me); await q("update intake set resolved=true where id=$1", [id(c)]); return c.json({ ok: true }); }));
  volunteering(api, { run, body, id, need, today, elevated, typeRow, caseRow });
  app.route("/api", api);
  app.all("/api/*", () => fail(404, "Not found"));
  return app;
}
