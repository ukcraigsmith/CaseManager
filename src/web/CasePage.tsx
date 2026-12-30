import { useState } from "react";
import type { CaseConfig } from "../domain/config";
import { stageOf } from "../domain/config";
import { download, send } from "./api";
import { Ask, Facts, scopeFor, show, valuesOf } from "./forms";
import { Button, Field, Form, Loading, Page, Section, StageTag, Table, Tag, date, dateTime, money, plural, roleName, toCents, useAct, useLoad, useMe, useType } from "./ui";

interface P { d: any; cfg: CaseConfig; reload: () => Promise<void> }
const act = (d: any, key: string, answers: object = {}, exception?: unknown) => send("POST", `/cases/${d.case.id}/act/${key}`, { answers, exception: exception || null });
const ended = (d: any) => ["done", "closed"].includes(d.case.stage_kind);
export function CasePage({ id }: { id: string }) {
  const { data: d, error, reload } = useLoad<any>("/cases/" + id);
  return d ? <Loaded d={d} reload={reload} error={error} /> : <Page title="Case"><Loading error={error} retry={reload} /></Page>;
}
function Loaded({ d, reload, error }: { d: any; reload: () => Promise<void>; error?: string }) {
  const me = useMe(), cfg = useType(d.case.type_id), k = d.case, full = !!d.notes, [current, setTab] = useState(() => d.tasks.some((t: any) => !t.done_at && t.assignee === me.id) ? "tasks" : !full && cfg?.costs ? "costs" : "forms");
  if (!cfg) return <Page title={k.title}><p className="alert">This kind of case isn't available any more.</p></Page>;
  const hasTasks = cfg.tasks.length > 0 && (full || d.tasks.length > 0), logs = cfg.records.filter((r) => full || r.sharedWithAssigned);
  const helping = !full && me.volunteering === "volunteer", tabs: [string, string][] = [...(helping && hasTasks ? [] : [["forms", "Forms"]]), ...(full && cfg.documents.length ? [["documents", "Documents"]] : []), ...(hasTasks ? [["tasks", "Tasks"]] : []), ...logs.map((r) => ["log:" + r.key, `${r.many} (${d.records.filter((x: any) => x.kind === r.key).length})`]), ...(cfg.costs ? [["costs", cfg.costs.many]] : []), ...(full ? [["notes", `Notes (${d.notes.length})`], ["steps", "Steps taken"], ["history", "History"]] : [])] as [string, string][];
  const line = cfg.stages.filter((s) => ["open", "done"].includes(s.kind)), at = line.findIndex((s) => s.key === (k.stage_kind === "waiting" ? k.resume_stage : k.stage));
  return <Page title={k.title} aside={<StageTag cfg={cfg} stage={k.stage} />} sub={[k.number, k.subtitle, k.org].filter(Boolean).join(" · ")}>
    {error && <p className="alert" role="alert">{error}</p>}
    {at >= 0 && <ol className="steps" aria-label="Progress">{line.map((s, i) => <li key={s.key} className={i < at || k.stage_kind === "done" ? "done" : i === at ? "now" : ""} aria-current={i === at ? "step" : undefined}>{s.label}</li>)}</ol>}
    <Next d={d} cfg={cfg} reload={reload} />
    <div className="tabs" role="group" aria-label="Case sections">{tabs.map(([t, l]) => <button key={t} aria-pressed={current === t} onClick={() => setTab(t)}>{l}</button>)}</div>
    {current === "forms" && <>{full && cfg.checks.length > 0 && <Checks d={d} />}{cfg.sections.filter((s) => full || s.sharedWithAssigned).map((s) => <FormSection key={s.key} s={s} d={d} cfg={cfg} reload={reload} />)}</>}
    {current === "tasks" && <Tasks d={d} cfg={cfg} reload={reload} />}
    {helping && current === "tasks" && cfg.sections.filter((s) => s.sharedWithAssigned).map((s) => <FormSection key={s.key} s={s} d={d} cfg={cfg} reload={reload} />)}
    {current === "documents" && <Section title="Documents"><Documents d={d} cfg={cfg} reload={reload} editable={!me.readOnly && cfg.documentRoles.includes(me.role) && !ended(d)} review /></Section>}
    {logs.map((r) => current === "log:" + r.key && <Log key={r.key} r={r} d={d} cfg={cfg} reload={reload} />)}
    {current === "costs" && cfg.costs && <Costs d={d} cfg={cfg} reload={reload} />}
    {current === "notes" && <Section title="Notes">{!me.readOnly && <Form label="Add note" quiet done={reload} onSend={async (f, el) => { await send("POST", `/cases/${k.id}/notes`, { body: f.get("body") }); el.reset(); }}><Field area label="New note" name="body" required /></Form>}<ul className="notes">{d.notes.map((n: any) => <li key={n.id}><p>{n.body}</p><span className="muted">{n.by_name}, {dateTime(n.created_at)}</span></li>)}</ul></Section>}
    {current === "steps" && <Section title="Steps taken"><Table caption="Steps taken" empty="Nothing yet. This is a new case." rows={d.actions} cols={[{ h: "When", cell: (r) => dateTime(r.created_at) }, { h: "Who", cell: (r) => r.by_name }, { h: "Action", cell: (r) => r.label }, { h: "Details", cell: (r) => <Details r={r} cfg={cfg} /> }]} /></Section>}
    {current === "history" && <History id={k.id} />}
  </Page>;
}
function Details({ r, cfg }: { r: any; cfg: CaseConfig }) {
  const ask = cfg.actions.find((a) => a.key === r.key)?.ask ?? [], failed = (r.checks ?? []).filter((c: any) => c.result !== "pass");
  const lines = [...Object.entries(r.answers).filter(([, v]) => v != null).map(([k, v]) => { const f = ask.find((f) => f.key === k); return `${f?.label ?? k}: ${show(f ?? { type: "text" }, v)}`; }), ...(r.exception_reason ? [`Exception: ${r.exception_reason}`] : []), ...(failed.length ? [`Not passed at the time: ${failed.map((c: any) => c.label).join(", ")}`] : [])];
  return lines.length ? <ul className="plain">{lines.map((l) => <li key={l}>{l}</li>)}</ul> : <>–</>;
}
function Next({ d, cfg, reload }: P) {
  const me = useMe(), k = d.case, stage = stageOf(cfg, k.stage), [link, setLink] = useState(""), staff = !me.readOnly && !!d.notes, orgs = useLoad<any[]>(staff && me.scope === "all" ? "/orgs" : null);
  if (ended(d) && !d.offers.length) return <section className="next" aria-label="Next step"><h2>{stage?.label} on {date(k.finished_on)}</h2></section>;
  const offers = d.offers.map((o: any) => ({ ...o, a: cfg.actions.find((a) => a.key === o.key)! })), main = offers.filter((o: any) => o.a.tone === "main"), other = offers.filter((o: any) => o.a.tone !== "main");
  const open = d.tasks?.filter((t: any) => !t.done_at) ?? [], give = staff ? cfg.tasks.filter((t) => t.stages.includes(k.stage) && t.manageRoles.includes(me.role) && !open.some((x: any) => x.key === t.key) && !d.tasks.some((x: any) => x.key === t.key && x.done_at && Date.parse(x.done_at) >= Date.parse(k.stage_since))) : [];
  const scope = (v: object) => scopeFor(cfg, { ...valuesOf(d), ...v }, me.today, d), noOrg = staff && me.scope === "all" && !!orgs.data?.length && !k.org_id, first = cfg.stages[0]!.key === k.stage;
  const one = (o: any) => { const send1 = async (v: object, ex?: unknown) => act(d, o.key, v, ex);
    return <div key={o.key} className="offer">{!o.blocked.length ? o.a.ask.length ? <Ask strict fields={o.a.ask} scope={scope} label={o.a.label} done={reload} onSend={(v) => send1(v)} /> : <Button className="btn" act={() => send1({})} done={reload}>{o.a.label}</Button>
      : <><p className="blocked"><strong>{o.a.label}</strong>{o.blocked.map((b: string) => <span key={b}>{b}</span>)}</p>{o.exception && <details><summary>Go ahead as an exception</summary><Ask quiet strict fields={o.a.ask} scope={scope} label={`${o.a.label} as an exception`} done={reload} onSend={(v, f) => send1(v, f.get("ex"))}><Field area required label="Reason for the exception" name="ex" /></Ask></details>}</>}</div>; };
  return <section className="next" aria-label="Next step"><h2>{stage?.label}{ended(d) && ` on ${date(k.finished_on)}`}</h2>
    {noOrg && <Assign d={d} orgs={orgs.data!} cfg={cfg} reload={reload} />}
    {open.map((t: any) => <p key={t.id}>{t.label}: {t.assignee_name ? `assigned to ${t.assignee_name}` : t.ask ? "waiting for a volunteer" : "needs someone to do it"}{t.due && `, due ${date(t.due)}`}.</p>)}
    {staff && open.filter((t: any) => !t.assignee).map((t: any) => { const def = cfg.tasks.find((x) => x.key === t.key); return def?.stages.includes(k.stage) && def.manageRoles.includes(me.role) && <details key={t.id}><summary>Choose someone yourself</summary><AssignTask t={def} d={d} current={t} reload={reload} /></details>; })}
    {give.map((t) => <AssignTask key={t.key} t={t} d={d} reload={reload} />)}
    {main.map(one)}
    {staff && first && cfg.portal && cfg.createRoles.includes(me.role) && <div className="offer">{link ? <div className="copy"><code>{link}</code><button className="btn quiet" onClick={() => navigator.clipboard.writeText(link).catch(() => {})}>Copy link</button><a className="btn quiet" href={"#" + link.split("#")[1]}>Open as the applicant</a></div> : <Button act={async () => setLink((await send("POST", `/cases/${k.id}/link`)).url)}>Create a link for the applicant</Button>}</div>}
    {!main.length && !give.length && !open.length && !noOrg && <p>{me.readOnly ? "You have read-only access." : other.length ? "" : "Nothing here needs you at this step."}</p>}
    {(other.length > 0 || (staff && me.scope === "all" && k.org_id && orgs.data)) && <details><summary>Other actions</summary><div className="others">{other.map((o: any) => <details key={o.key}><summary>{o.a.label}</summary>{one(o)}</details>)}{staff && me.scope === "all" && k.org_id && orgs.data && <details><summary>Move to another organization</summary><Assign d={d} orgs={orgs.data} cfg={cfg} reload={reload} /></details>}</div></details>}
  </section>;
}
function Assign({ d, orgs, cfg, reload }: P & { orgs: any[] }) {
  const k = d.case, area = cfg.routing && valuesOf(d)[cfg.routing.field] as string;
  return <Form className="row" label={k.org_id ? "Move" : "Assign"} done={reload} onSend={(f) => send("POST", `/cases/${k.id}/assign`, { orgId: f.get("o"), reason: f.get("r") })}><Field label="Organization" name="o" required options={orgs.filter((o) => o.active && o.id !== k.org_id).map((o) => [o.id, `${o.name} (${o.open} of ${o.capacity} places in use${area && !o.serves.includes(area) ? `, doesn't list ${area}` : ""})`])} /><Field label="Reason" name="r" required={!!k.org_id} /></Form>;
}
function AssignTask({ t, d, reload, current }: { t: CaseConfig["tasks"][number]; d: any; reload: () => Promise<void>; current?: any }) {
  const me = useMe(), people = d.people.filter((p: any) => t.assignRoles.includes(p.role) && (!p.org_id || p.org_id === d.case.org_id)), helper = (r: string) => me.roles.find((x) => x.key === r)?.volunteering === "volunteer";
  const ready = people.filter((p: any) => !t.volunteers || p.cleared || !helper(p.role)), waiting = people.length - ready.length;
  const hint = [!people.length && "Nobody here has a role that can do this. Add someone under People.", waiting && `${plural(waiting, "volunteer")} not listed: not cleared for household visits.`].filter(Boolean).join(" ") || undefined;
  return <><Form className="row" quiet={!!current} label={current ? "Change" : `Assign ${t.label.toLowerCase()}`} done={reload} onSend={(f) => send("POST", `/cases/${d.case.id}/tasks`, { key: t.key, assignee: f.get("a"), due: f.get("d") || null })}><Field label={`${t.label}: who`} name="a" required value={current?.assignee} options={ready.map((p: any) => [p.id, `${p.name}, ${roleName(me, p.role)}`])} hint={hint} /><Field label="Due" name="d" type="date" value={current?.due} hint={!current && t.dueDays ? `${plural(t.dueDays, "day")} from now if left blank` : undefined} /></Form>
    {t.volunteers && !current && <details><summary>Ask volunteers instead</summary><Form className="row" quiet label="Ask volunteers" done={reload} onSend={(f) => send("POST", `/cases/${d.case.id}/tasks`, { key: t.key, ask: f.get("m"), due: f.get("d") || null })}><Field area label="What volunteers will read" name="m" required hint="Every volunteer sees this. Leave out the name, address and anything private. Whoever takes it sees those." /><Field label="Due" name="d" type="date" /></Form></details>}</>;
}
const Mark = ({ r }: { r: string }) => <Tag kind={r === "pass" ? "good" : r === "fail" ? "bad" : "warn"}>{r === "pass" ? "Pass" : r === "fail" ? "Doesn't meet" : "Needed"}</Tag>;
export const CheckList = ({ checks }: { checks: any[] }) => <ul className="checks">{checks.map((c) => <li key={c.key}><Mark r={c.result} /><div><strong>{c.label}</strong><br />{c.explain}</div></li>)}</ul>;
const Checks = ({ d }: { d: any }) => <Section title="Rules"><CheckList checks={d.checks} /></Section>;
function FormSection({ s, d, cfg, reload }: P & { s: CaseConfig["sections"][number] }) {
  const me = useMe(), [edit, setEdit] = useState(false), mine = d.sections[s.key] ?? {}, scope = (v: object) => scopeFor(cfg, { ...valuesOf(d), ...v }, me.today, d);
  const can = !me.readOnly && s.editRoles.includes(me.role) && !ended(d) && (!s.editStages.length || s.editStages.includes(d.case.stage));
  return <Section title={s.label} aside={can && !edit && <button className="btn quiet" onClick={() => setEdit(true)}>Edit<span className="sr"> {s.label}</span></button>}>{s.help && <p className="muted">{s.help}</p>}
    {edit ? <Ask fields={s.fields} base={valuesOf(d)} initial={mine} scope={scope} label="Save" extra={<button type="button" className="btn quiet" onClick={() => setEdit(false)}>Cancel</button>} done={async () => { await reload(); setEdit(false); }} onSend={(v) => send("PUT", `/cases/${d.case.id}/sections/${s.key}`, v)} /> : <Facts fields={s.fields} values={mine} scope={scope({})} />}</Section>;
}
export function Documents({ d, cfg, editable, review, reload }: P & { editable: boolean; review?: boolean }) {
  const needed = new Set(d.required), kinds = cfg.documents.filter((x) => needed.has(x.key) || !x.requiredIf.trim() || d.documents.some((y: any) => y.kind === x.key));
  return <ul className="docs">{kinds.map((t) => <li key={t.key}><div><strong>{t.label}</strong>{!needed.has(t.key) && <span className="muted"> (optional)</span>}{t.help && <p className="hint">{t.help}</p>}</div>
    {d.documents.filter((x: any) => x.kind === t.key).map((x: any) => <div className="doc" key={x.id}><button className="link" onClick={() => download("/documents/" + x.id, x.filename)}>{x.filename}</button> <Tag kind={x.status === "accepted" ? "good" : x.status === "rejected" ? "bad" : "warn"}>{{ accepted: "Accepted", rejected: "Needs a new copy", pending: "Waiting for review" }[x.status as string]}</Tag>{x.reason && <p>{x.reason}</p>}
      {review && editable && x.status === "pending" && <div className="actions"><Button act={() => send("POST", `/documents/${x.id}/review`, { accept: true })} done={reload}>Accept<span className="sr"> {t.label}</span></Button><details><summary>Reject</summary><Form quiet label="Reject document" done={reload} onSend={(f) => send("POST", `/documents/${x.id}/review`, { accept: false, reason: f.get("r") })}><Field label="What's wrong with it" name="r" required /></Form></details></div>}</div>)}
    {editable && <Form quiet className="row upload" label="Upload" done={reload} onSend={async (f, el) => { f.set("kind", t.key); await send("POST", `/cases/${d.case.id}/documents`, f); el.reset(); }}><div className="field"><label>Upload {t.label.toLowerCase()}<input type="file" name="file" required accept=".pdf,.png,.jpg,.jpeg" /></label><p className="hint">PDF, PNG or JPEG, up to 10 MB</p></div></Form>}</li>)}</ul>;
}
function Tasks({ d, cfg, reload }: P) {
  const me = useMe();
  return <>{d.tasks.map((t: any) => { const def = cfg.tasks.find((x) => x.key === t.key), live = def?.stages.includes(d.case.stage) && !t.done_at && !me.readOnly, manage = !!d.notes && !!def?.manageRoles.includes(me.role);
    return <Section key={t.id} title={t.label} aside={t.done_at ? <Tag kind="good">Done {date(t.done_at)}</Tag> : <Tag kind={t.due && t.due < me.today ? "bad" : "plain"}>{t.due ? `Due ${date(t.due)}` : "Open"}</Tag>}>
      <p className="muted">{t.done_at ? `Completed by ${t.done_by_name ?? "someone outside your organization"}` : t.assignee_name ? `Assigned to ${t.assignee_name}` : t.ask ? "Waiting for a volunteer. They read this:" : "Not assigned"}</p>
      {t.ask && <p>{t.ask}</p>}
      {t.done_at && def && <Facts fields={def.fields} values={t.data} scope={scopeFor(cfg, t.data, me.today)} />}
      {live && (manage || t.assignee === me.id) && <TaskForm t={t} def={def!} d={d} cfg={cfg} reload={reload} />}
      {live && manage && <details><summary>Change who does it or when</summary><AssignTask t={def!} d={d} current={t} reload={reload} /></details>}</Section>; })}
    {!d.tasks.length && <div className="card"><p className="muted">No tasks yet. They're assigned at the step they belong to.</p></div>}</>;
}
function TaskForm({ t, def, d, cfg, reload }: P & { t: any; def: CaseConfig["tasks"][number] }) {
  const me = useMe(), [n, setN] = useState(1), c = cfg.costs, helping = def.volunteers && me.volunteering === "volunteer", leave = () => { location.hash = "volunteer"; };
  return <Ask strict fields={def.fields} base={valuesOf(d)} initial={Object.fromEntries(def.fields.filter((f) => f.type === "date" && f.required).slice(0, 1).map((f) => [f.key, me.today]))} scope={(v) => scopeFor(cfg, v, me.today, d)} label="Complete task" done={helping ? leave : reload} extra={helping && <Button className="link" act={() => send("POST", `/volunteering/requests/${t.id}/give-back`)} done={leave}>I can't do this after all</Button>} onSend={(answers, f) => { const cost = f.getAll("cost"); return send("POST", `/tasks/${t.id}/complete`, { answers, hours: Number(f.get("hours")) || null, items: f.getAll("code").flatMap((code, i) => (code ? [{ code, estimate: toCents(cost[i]!) }] : [])) }); }}>
    {helping && <><Field label="Hours you spent" name="hours" type="number" min={0.25} max={24} step={0.25} hint="A coordinator checks these before they count." /><p className="muted">You won't see this page once the task is complete.</p></>}
    {def.addsItems && c && <fieldset><legend>{c.many} to propose</legend>{Array.from({ length: n }, (_, i) => <div className="grid" key={i}><Field label={`${c.one} ${i + 1}`} name="code" options={c.catalog.map((m) => [m.code, `${m.label} (${m.category})`])} /><Field label={`Estimated cost ${i + 1}`} name="cost" inputMode="decimal" /></div>)}<button type="button" className="link" onClick={() => setN(n + 1)}>Add another</button></fieldset>}</Ask>;
}
function Log({ r, d, cfg, reload }: P & { r: CaseConfig["records"][number] }) {
  const me = useMe(), [edit, setEdit] = useState<any>(null), can = !me.readOnly && r.editRoles.includes(me.role) && !ended(d) && (!r.stages.length || r.stages.includes(d.case.stage)), scope = (v: object) => scopeFor(cfg, { ...valuesOf(d), ...v }, me.today, d);
  return <Section title={r.many} aside={can && !edit && <button className="btn quiet" onClick={() => setEdit({ data: Object.fromEntries(r.fields.filter((f) => f.type === "date" && f.required).slice(0, 1).map((f) => [f.key, me.today])) })}>Add {r.one.toLowerCase()}</button>}>{r.help && <p className="muted">{r.help}</p>}
    {edit && <Ask key={edit.id ?? "new"} strict fields={r.fields} initial={edit.data} scope={scope} label="Save" extra={<button type="button" className="btn quiet" onClick={() => setEdit(null)}>Cancel</button>} done={async () => { await reload(); setEdit(null); }} onSend={(answers) => send(edit.id ? "PUT" : "POST", edit.id ? `/records/${edit.id}` : `/cases/${d.case.id}/records`, { kind: r.key, answers })} />}
    <ul className="notes">{d.records.filter((x: any) => x.kind === r.key).map((x: any) => <li key={x.id}><Facts fields={r.fields} values={x.data} scope={scope(x.data)} /><span className="muted">{x.author_name}, {dateTime(x.updated_at)}</span> {can && !edit && <button className="link" onClick={() => setEdit(x)}>Edit<span className="sr"> {r.one.toLowerCase()} from {dateTime(x.updated_at)}</span></button>}</li>)}</ul></Section>;
}
export const KIND: Record<string, string> = { commit: "Committed", release: "Released", pay: "Paid" };
function Costs({ d, cfg, reload }: P) {
  const me = useMe(), c = cfg.costs!, k = d.case, add = !me.readOnly && c.addRoles.includes(me.role) && c.addStages.includes(k.stage);
  return <><Section title={c.many} aside={c.caseLimit != null && <span className="muted">Limit for each {cfg.one.toLowerCase()}: {money(c.caseLimit)}</span>}><div className="measures">{d.items.map((i: any) => <Cost key={i.id} i={i} d={d} cfg={cfg} reload={reload} />)}</div>{!d.items.length && <p className="muted">None yet.</p>}
    {add && <details open={!d.items.length}><summary>Propose a {c.one.toLowerCase()}</summary><Form quiet className="row" label="Propose" done={reload} onSend={(f, el) => send("POST", `/cases/${k.id}/items`, { code: f.get("c"), estimate: toCents(f.get("e")) }).then(() => el.reset())}><Field label={c.one} name="c" required options={c.catalog.map((m) => [m.code, m.limit != null ? `${m.label} (up to ${money(m.limit)})` : m.label])} /><Field label="Estimated cost" name="e" required inputMode="decimal" /></Form></details>}</Section>
    {d.ledger && <Section title="Money"><Table caption="Ledger entries" empty="No money is committed yet. Approving a cost commits it." rows={d.ledger} cols={[{ h: "Date", cell: (r) => date(r.entry_date) }, { h: "Entry", cell: (r) => KIND[r.kind] }, { h: "For", cell: (r) => r.label ?? "–" }, { h: "Note", cell: (r) => r.memo ?? "–" }, { h: "Amount", num: true, cell: (r) => (r.kind === "release" ? "−" : "") + money(r.amount, true) }]} /></Section>}</>;
}
function Cost({ i, d, cfg, reload }: P & { i: any }) {
  const me = useMe(), c = cfg.costs!, stage = d.case.stage, limit = c.catalog.find((m) => m.code === i.code)?.limit, own = c.secondPerson && i.proposed_by === me.id, a = useAct(reload);
  const decide = !me.readOnly && !!d.notes && c.approveRoles.includes(me.role) && c.approveStages.includes(stage), finish = !me.readOnly && c.completeRoles.includes(me.role) && c.completeStages.includes(stage), limited = (limit != null || c.caseLimit != null) && c.overLimitRoles.includes(me.role);
  const approve = (f: FormData) => send("POST", `/items/${i.id}/decide`, { approve: true, amount: toCents(f.get("a")), reason: f.get("r") }), over = limited && <Field label="Reason, if over a limit" name="r" />;
  return <article className="measure"><div className="m-head"><div><strong>{i.label}</strong><br /><span className="muted">{i.category}</span></div><Tag kind={["completed", "paid"].includes(i.status) ? "good" : i.status === "declined" ? "bad" : i.status === "approved" ? "plain" : "warn"}>{{ proposed: "Proposed", approved: "Approved", declined: "Declined", completed: "Completed", paid: "Paid" }[i.status as string]}</Tag></div>
    <dl><div><dt>Estimate</dt><dd>{money(i.estimate)}</dd></div><div><dt>Approved</dt><dd>{money(i.approved)}</dd></div><div><dt>Final</dt><dd>{money(i.final_cost)}</dd></div>{limit != null && <div><dt>Limit</dt><dd>{money(limit)}</dd></div>}</dl>{i.over_limit_reason && <p className="muted">Over the limit: {i.over_limit_reason}</p>}
    {decide && i.status === "proposed" && (own ? <p className="muted">You proposed this, so someone else has to approve it.</p> : <Form className="row" label="Approve" done={reload} onSend={approve} extra={<button type="button" className="btn quiet" disabled={a.busy} onClick={() => a.run(() => send("POST", `/items/${i.id}/decide`, { approve: false }))}>Decline</button>}><Field label="Approved amount" name="a" required value={i.estimate / 100} inputMode="decimal" />{over}</Form>)}{a.note}
    {finish && i.status === "approved" && <Form className="row" quiet label="Record as complete" done={reload} onSend={(f) => send("POST", `/items/${i.id}/complete`, { date: f.get("d"), finalCost: toCents(f.get("c")) })}><Field label="Date" name="d" type="date" required max={me.today} value={me.today} /><Field label="Final cost" name="c" required inputMode="decimal" hint={`Up to ${money(i.approved)}`} /></Form>}
    {decide && i.status === "approved" && !own && <details><summary>Change the approved amount</summary><Form className="row" quiet label="Save amount" done={reload} onSend={approve}><Field label="New approved amount" name="a" required value={i.approved / 100} inputMode="decimal" />{over}</Form></details>}</article>;
}
const TABLES: Record<string, string> = { cases: "Case", case_sections: "Form", documents: "Document", actions: "Step", tasks: "Task", records: "Log entry", items: "Cost", ledger: "Ledger entry", notes: "Note", intake: "Partner hand-over" };
const SKIP = new Set(["id", "case_id", "workspace_id", "type_id", "created_at", "updated_at", "stage_since", "unique_key", "checks", "org_id", "shared"]);
function History({ id }: { id: string }) {
  const { data, error, reload } = useLoad<any[]>(`/cases/${id}/history`);
  if (!data) return <Loading error={error} retry={reload} />;
  const say = (v: any) => v == null || v === "" ? "blank" : typeof v === "object" ? JSON.stringify(v).slice(0, 160) : String(v).slice(0, 80);
  const flat = (o: any) => ({ ...o, data: undefined, ...(o?.data ?? {}) }), diff = (r: any) => { const b = flat(r.before), a = flat(r.after); return Object.keys(a).filter((f) => !SKIP.has(f) && JSON.stringify(b[f]) !== JSON.stringify(a[f]) && a[f] !== undefined).map((f) => <li key={f}>{f.replace(/_/g, " ")}: {say(b[f])} to {say(a[f])}</li>); };
  return <Section title="History"><Table caption="Every change to this case" empty="No changes yet." rows={data} cols={[{ h: "When", cell: (r) => dateTime(r.at) }, { h: "Who", cell: (r) => r.actor }, { h: "Record", cell: (r) => TABLES[r.tbl] ?? r.tbl }, { h: "Change", cell: (r) => (r.action === "insert" ? "Added" : <ul className="diff">{diff(r)}</ul>) }]} /></Section>;
}
