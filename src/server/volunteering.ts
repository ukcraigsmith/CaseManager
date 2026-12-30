import type { Hono } from "hono";
import { z } from "zod";
import type { CaseConfig } from "../domain/config";
import type { C, Env, Me } from "./app";
import { csv, day, fail, opt, text } from "./common";
import type { Q, Row } from "./db";

interface Tools {
  run<T>(c: C, fn: (q: Q, me: Me) => Promise<T>): Promise<T>;
  body<S extends z.ZodType>(c: C, schema: S): Promise<z.output<S>>;
  id(c: C, name?: string): string;
  need(ok: unknown): void;
  today(): string;
  elevated<T>(q: Q, me: Me, fn: () => Promise<T>): Promise<T>;
  typeRow(q: Q, id: string): Promise<{ cfg: CaseConfig }>;
  caseRow(q: Q, id: string): Promise<{ k: Row; cfg: CaseConfig }>;
}
const TIMES = ["Weekday mornings", "Weekday afternoons", "Weekday evenings", "Weekends"] as const;
const clock = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, "Use a time like 09:30"), hours = z.number().positive("Enter the hours").max(24, "A day has 24 hours");
const Shift = z.object({ title: text(120), about: opt(1000), place: opt(200), date: day, starts: clock, ends: clock, spots: z.number().int().min(1, "At least one spot").max(500) });
const lengthOf = (s: Row) => { const m = (t: string) => Number(t.slice(0, 2)) * 60 + Number(t.slice(3)); return Math.round(((m(s.ends) - m(s.starts)) / 60) * 100) / 100; };
const plus = (d: string, days: number) => new Date(Date.parse(d) + days * 864e5).toISOString().slice(0, 10);

/** The people who help: their details, shifts, hours, and the household requests they take. */
export function volunteering(api: Hono<Env>, { run, body, id, need, today, elevated, typeRow, caseRow }: Tools) {
  const volunteer = (me: Me) => need(me.volunteering === "volunteer"), coordinator = (me: Me) => need(me.volunteering === "coordinator");
  /** Whether a request is still there for volunteers, by the case type's current rules. */
  const offered = (cfg: CaseConfig, t: Row, k: Row) => { const def = cfg.tasks.find((x) => x.key === t.key); return !!def?.volunteers && def.stages.includes(k.stage) && ["open", "waiting"].includes(k.stage_kind) ? def : null; };
  /** Requests nobody has taken. Only what staff wrote for volunteers leaves here, never whose household it is. */
  const requests = (q: Q, me: Me) => elevated(q, me, async () => {
    const out: Row[] = [], cfgs = new Map<string, CaseConfig>();
    for (const t of await q("select t.id, t.key, t.label, t.ask, t.due, k.type_id, k.stage, k.stage_kind, k.org_id, k.id case_id from tasks t join cases k on k.id=t.case_id where t.ask is not null and t.assignee is null and t.done_at is null order by t.due nulls last, t.created_at limit 200")) {
      if (!cfgs.has(t.type_id)) cfgs.set(t.type_id, (await typeRow(q, t.type_id)).cfg);
      const def = offered(cfgs.get(t.type_id)!, t, t); if (!def) continue;
      if (me.volunteering === "volunteer" && (!def.assignRoles.includes(me.role) || (me.orgId && me.orgId !== t.org_id))) continue;
      out.push({ id: t.id, label: t.label, ask: t.ask, due: t.due, ...(me.scope === "all" ? { case_id: t.case_id } : {}) });
    }
    return out;
  });
  const shift = async (q: Q, sid: string) => (await q("select * from shifts where id=$1 for update", [sid]))[0] ?? fail(404, "Shift not found");

  api.get("/volunteering/mine", (c) => run(c, async (q, me) => {
    volunteer(me);
    const taken = new Map((await elevated(q, me, () => q("select shift_id, count(*)::int n from signups g join shifts s on s.id=g.shift_id where s.on_date>=$1 group by shift_id", [today()]))).map((r) => [r.shift_id, r.n]));
    const mine = new Set((await q("select shift_id from signups where user_id=$1", [me.userId])).map((r) => r.shift_id));
    const shifts = (await q("select id,title,about,place,on_date,starts,ends,spots,cancelled from shifts where on_date>=$1 order by on_date, starts limit 200", [today()])).filter((s) => !s.cancelled || mine.has(s.id)).map((s) => ({ ...s, left: Math.max(0, s.spots - (taken.get(s.id) ?? 0)), mine: mine.has(s.id) }));
    return c.json({ shifts, requests: await requests(q, me), cleared: (await q("select cleared($1,$2) y", [me.userId, today()]))[0]!.y,
      tasks: await q("select t.id, t.case_id, t.label, t.due, k.title, k.subtitle from tasks t join cases k on k.id=t.case_id where t.assignee=$1 and t.done_at is null order by t.due nulls last", [me.userId]),
      hours: await q("select id,on_date,hours::float8 hours,what,status from volunteer_hours where user_id=$1 order by on_date desc, created_at desc limit 200", [me.userId]),
      total: (await q("select coalesce(sum(hours),0)::float8 n from volunteer_hours where user_id=$1 and status='confirmed' and on_date>=$2", [me.userId, today().slice(0, 4) + "-01-01"]))[0]!.n,
      profile: (await q("select phone,skills,availability,emergency,cleared_until from volunteers where id=$1", [me.userId]))[0] ?? { availability: [] } });
  }));
  api.put("/volunteering/profile", async (c) => {
    const x = await body(c, z.object({ phone: opt(40), skills: opt(500), availability: z.array(z.enum(TIMES)), emergency: opt(200) }));
    return run(c, async (q, me) => { volunteer(me); await q("insert into volunteers(id,workspace_id,phone,skills,availability,emergency) values ($1,$2,$3,$4,$5,$6) on conflict (id) do update set phone=$3,skills=$4,availability=$5,emergency=$6", [me.userId, me.ws, x.phone, x.skills, x.availability, x.emergency]); return c.json({ ok: true }); });
  });
  api.post("/volunteering/hours", async (c) => {
    const x = await body(c, z.object({ date: day, hours, what: text(200) }));
    return run(c, async (q, me) => { volunteer(me); if (x.date > today()) fail(422, "The date can't be in the future"); await q("insert into volunteer_hours(workspace_id,user_id,on_date,hours,what) values ($1,$2,$3,$4,$5)", [me.ws, me.userId, x.date, x.hours, x.what]); return c.json({ ok: true }, 201); });
  });
  api.delete("/volunteering/hours/:id", (c) => run(c, async (q, me) => { volunteer(me); return (await q("delete from volunteer_hours where id=$1 returning id", [id(c)])).length ? c.json({ ok: true }) : fail(409, "Hours that were already checked can't be removed"); }));

  // Volunteers act for themselves. A coordinator can add or take off anyone.
  const Who = z.object({ userId: z.string().uuid().nullish() });
  const who = (me: Me, x: z.output<typeof Who>) => { need(me.volunteering); return me.volunteering === "coordinator" ? x.userId ?? fail(422, "Choose a volunteer") : me.userId!; };
  api.post("/volunteering/shifts/:id/join", async (c) => {
    const x = await body(c, Who), sid = id(c);
    return run(c, async (q, me) => {
      const uid = who(me, x); if (me.volunteering === "coordinator" && !(await q("select 1 from users where id=$1 and active and is_volunteer_role(role)", [uid])).length) fail(422, "Choose an active volunteer");
      await elevated(q, me, async () => { // the lock makes sign-ups take turns, so a shift can't be overfilled
        const s = await shift(q, sid); if (s.cancelled) fail(409, "This shift was cancelled"); if (s.on_date < today()) fail(409, "This shift is over");
        const on = await q("select user_id from signups where shift_id=$1", [sid]); if (on.some((g) => g.user_id === uid)) fail(409, "Already signed up"); if (on.length >= s.spots) fail(409, "This shift is full");
        await q("insert into signups(workspace_id,shift_id,user_id) values ($1,$2,$3)", [me.ws, sid, uid]);
      });
      return c.json({ ok: true }, 201);
    });
  });
  api.post("/volunteering/shifts/:id/leave", async (c) => {
    const x = await body(c, Who), sid = id(c);
    return run(c, async (q, me) => { const uid = who(me, x), s = (await q("select on_date from shifts where id=$1", [sid]))[0] ?? fail(404, "Shift not found"); if (s.on_date < today() && me.volunteering === "volunteer") fail(409, "This shift is over"); return (await q("delete from signups where shift_id=$1 and user_id=$2 returning id", [sid, uid])).length ? c.json({ ok: true }) : fail(409, "Not signed up, or already checked off"); });
  });

  // --- household requests ---------------------------------------------------------------
  const caseOf = async (q: Q, tid: string) => { const t = (await q("select case_id from tasks where id=$1", [tid]))[0] ?? fail(404, "Request not found"), r = await caseRow(q, t.case_id); return { ...r, t: (await q("select * from tasks where id=$1", [tid]))[0]! }; };
  api.post("/volunteering/requests/:id/take", (c) => run(c, async (q, me) => {
    volunteer(me); const tid = id(c);
    if (!(await q("select cleared($1,$2) y", [me.userId, today()]))[0]!.y) fail(403, "You need to be cleared for household visits first. Ask your coordinator.");
    const caseId = await elevated(q, me, async () => {
      const { k, cfg, t } = await caseOf(q, tid), def = t.ask ? offered(cfg, t, k) : null;
      if (!def || !def.assignRoles.includes(me.role) || (me.orgId && me.orgId !== k.org_id)) return fail(404, "Request not found");
      if (t.assignee || t.done_at) fail(409, "Someone else has already taken this. Thank you for offering.");
      await q("update tasks set assignee=$2 where id=$1", [tid, me.userId]); return k.id;
    });
    return c.json({ caseId });
  }));
  api.post("/volunteering/requests/:id/give-back", (c) => run(c, async (q, me) => {
    volunteer(me); const tid = id(c);
    await elevated(q, me, async () => { const { t } = await caseOf(q, tid); if (t.assignee !== me.userId || t.done_at || !t.ends_access) fail(404, "Request not found"); await q("update tasks set assignee=null where id=$1", [tid]); });
    return c.json({ ok: true });
  }));

  // --- coordinators -----------------------------------------------------------------------
  api.get("/volunteering/shifts", (c) => run(c, async (q, me) => {
    coordinator(me); const people = await q("select g.shift_id, g.user_id, u.name from signups g join users u on u.id=g.user_id order by u.name");
    return c.json({ shifts: (await q("select * from shifts where on_date>=$1 order by on_date, starts limit 300", [today()])).map((s) => ({ ...s, people: people.filter((p) => p.shift_id === s.id) })), volunteers: await q("select id,name from users where active and is_volunteer_role(role) order by name"), requests: await requests(q, me) });
  }));
  const ordered = (x: { starts: string; ends: string }) => { if (x.ends <= x.starts) fail(422, "The end time has to be after the start"); };
  api.post("/volunteering/shifts", async (c) => {
    const x = await body(c, Shift.extend({ weeks: z.number().int().min(1).max(26).default(1) })); ordered(x);
    return run(c, async (q, me) => { coordinator(me); if (x.date < today()) fail(422, "The date can't be in the past"); for (let i = 0; i < x.weeks; i++) await q("insert into shifts(workspace_id,title,about,place,on_date,starts,ends,spots) values ($1,$2,$3,$4,$5,$6,$7,$8)", [me.ws, x.title, x.about, x.place, plus(x.date, i * 7), x.starts, x.ends, x.spots]); return c.json({ ok: true }, 201); });
  });
  api.put("/volunteering/shifts/:id", async (c) => {
    const x = await body(c, Shift.extend({ cancelled: z.boolean() })); ordered(x);
    return run(c, async (q, me) => { coordinator(me); const sid = id(c); await shift(q, sid); if (x.date < today()) fail(422, "The date can't be in the past"); const n = (await q("select count(*)::int n from signups where shift_id=$1", [sid]))[0]!.n; if (x.spots < n) fail(409, `${n} people are already signed up`); await q("update shifts set title=$2,about=$3,place=$4,on_date=$5,starts=$6,ends=$7,spots=$8,cancelled=$9 where id=$1", [sid, x.title, x.about, x.place, x.date, x.starts, x.ends, x.spots, x.cancelled]); return c.json({ ok: true }); });
  });
  const year = () => today().slice(0, 4) + "-01-01";
  api.get("/volunteering/team", (c) => run(c, async (q, me) => { coordinator(me); return c.json(await q("select u.id,u.name,u.email,u.role,u.active,v.phone,v.skills,coalesce(v.availability,'{}') availability,v.emergency,v.cleared_until,coalesce((select sum(hours) from volunteer_hours h where h.user_id=u.id and h.status='confirmed' and h.on_date>=$1),0)::float8 hours from users u left join volunteers v on v.id=u.id where is_volunteer_role(u.role) order by u.active desc, u.name", [year()])); }));
  api.put("/volunteering/team/:id/clearance", async (c) => {
    const x = await body(c, z.object({ until: day.nullable() }));
    return run(c, async (q, me) => { coordinator(me); const uid = id(c); if (!(await q("select 1 from users where id=$1 and is_volunteer_role(role)", [uid])).length) fail(404, "Volunteer not found"); await q("insert into volunteers(id,workspace_id,cleared_until) values ($1,$2,$3) on conflict (id) do update set cleared_until=$3", [uid, me.ws, x.until]); return c.json({ ok: true }); });
  });
  api.get("/volunteering/hours", (c) => run(c, async (q, me) => {
    coordinator(me); const row = "h.id,h.on_date,h.hours::float8 hours,h.what,h.status,u.name from volunteer_hours h join users u on u.id=h.user_id";
    return c.json({ waiting: await q(`select ${row} where h.status='waiting' order by h.on_date`), recent: await q(`select ${row} where h.status<>'waiting' order by h.on_date desc, u.name limit 100`),
      check: (await q("select g.id,u.name,s.title,s.on_date,s.starts,s.ends from signups g join shifts s on s.id=g.shift_id join users u on u.id=g.user_id where g.outcome is null and not s.cancelled and s.on_date<=$1 order by s.on_date, s.starts, u.name", [today()])).map((s) => ({ ...s, hours: lengthOf(s) })),
      total: (await q("select coalesce(sum(hours),0)::float8 hours, count(distinct user_id)::int people from volunteer_hours where status='confirmed' and on_date>=$1", [year()]))[0] });
  }));
  api.post("/volunteering/hours/:id/decide", async (c) => { const x = await body(c, z.object({ confirm: z.boolean() })); return run(c, async (q, me) => { coordinator(me); return (await q("update volunteer_hours set status=$2, decided_by=$3 where id=$1 and status='waiting' returning id", [id(c), x.confirm ? "confirmed" : "declined", me.userId])).length ? c.json({ ok: true }) : fail(409, "These hours were already checked"); }); });
  api.post("/volunteering/signups/:id/outcome", async (c) => {
    const x = await body(c, z.object({ came: z.boolean(), hours: hours.nullish() }));
    return run(c, async (q, me) => {
      coordinator(me); if (x.came && !x.hours) fail(422, "Enter the hours"); const g = (await q("select g.*, s.title, s.on_date, s.cancelled from signups g join shifts s on s.id=g.shift_id where g.id=$1 for update of g", [id(c)]))[0] ?? fail(404, "Sign-up not found");
      if (g.outcome) fail(409, "Already checked off"); if (g.cancelled) fail(409, "This shift was cancelled"); if (g.on_date > today()) fail(409, "This shift hasn't happened yet");
      await q("update signups set outcome=$2 where id=$1", [g.id, x.came ? "came" : "missed"]);
      if (x.came) await q("insert into volunteer_hours(workspace_id,user_id,on_date,hours,what,signup_id,status,decided_by) values ($1,$2,$3,$4,$5,$6,'confirmed',$7)", [me.ws, g.user_id, g.on_date, x.hours, g.title, g.id, me.userId]);
      return c.json({ ok: true });
    });
  });
  api.get("/volunteering/hours.csv", (c) => run(c, async (q, me) => { coordinator(me); return c.body(csv(await q("select h.on_date \"Date\", u.name \"Volunteer\", h.what \"What\", h.hours::float8 \"Hours\", h.status \"Status\" from volunteer_hours h join users u on u.id=h.user_id order by h.on_date, u.name")), 200, { "Content-Type": "text/csv; charset=utf-8", "Content-Disposition": 'attachment; filename="volunteer-hours.csv"' }); }));
}
