import { useState, type ReactNode } from "react";
import { STAGES, type Stage } from "../domain/program";
import { send } from "./api";
import { Age, Button, Field, Form, Loading, Page, Section, StageTag, Table, Tag, date, dateTime, money, plural, toCents, useAct, useLoad, useMe } from "./ui";
import { Answers, Documents, Members } from "./Application";

const STAFF = ["opae_admin", "agency_manager", "agency_staff"], LEAD = ["opae_admin", "agency_manager"];
export function CasePage({ id }: { id: string }) {
  const me = useMe(), { data: d, error, reload } = useLoad<any>("/cases/" + id);
  const [tab, setTab] = useState("");
  if (!d) return <Page title="Case"><Loading error={error} retry={reload} /></Page>;
  const k = d.case, stage = k.stage as Stage, staff = STAFF.includes(me.role), field = !d.application;
  const tabs: [string, string][] = field ? [["job", "Job"]] : [["application", "Application"], ["job", "Job"], ["funding", "Funding"], ["notes", `Notes (${d.notes.length})`], ["history", "History"]];
  const current = tab || (field || !["application", "review", "ineligible"].includes(stage) ? "job" : "application");
  const step = STAGES.indexOf((stage === "deferred" ? k.resume_stage : stage) as any);
  return <Page title={`${k.first_name} ${k.last_name}`} aside={<StageTag stage={stage} />} sub={<>{k.number} · {k.address}, {k.city} {k.zip} · {k.county} County{k.preferred_county && " (preference county)"} · {k.org ?? "Not assigned"}</>}>
    {step >= 0 && <ol className="steps" aria-label="Progress">{STAGES.map((s, i) => <li key={s} className={i < step || stage === "completed" ? "done" : i === step ? "now" : ""} aria-current={i === step ? "step" : undefined}>{me.program.stages[s]!.label}</li>)}</ol>}
    <NextStep d={d} reload={reload} go={setTab} />
    {tabs.length > 1 && <div className="tabs" role="group" aria-label="Case sections">{tabs.map(([t, l]) => <button key={t} aria-pressed={current === t} onClick={() => setTab(t)}>{l}</button>)}</div>}
    {current === "application" && <>
      <Checks d={d} />
      <Section title="Household and home"><Answers d={d} editable={staff && ["application", "review"].includes(stage)} reload={reload} /></Section>
      <Section title="Household members and income"><Members d={d} editable={staff && ["application", "review"].includes(stage)} reload={reload} /></Section>
      <Section title="Documents"><Documents d={d} editable={staff && ["application", "review"].includes(stage)} review={staff && ["application", "review"].includes(stage)} reload={reload} /></Section></>}
    {current === "job" && <Job d={d} reload={reload} />}
    {current === "funding" && <Section title="Funding"><Table caption="Ledger entries for this case" empty="No money is committed yet. Approving a measure commits its cost." rows={d.ledger} cols={[
      { h: "Date", cell: (r) => date(r.entry_date) }, { h: "Entry", cell: (r) => KIND[r.kind] }, { h: "Measure", cell: (r) => r.label ?? "–" }, { h: "Note", cell: (r) => r.memo ?? "–" }, { h: "Amount", num: true, cell: (r) => (r.kind === "release" ? "−" : "") + money(r.amount, true) }]} /></Section>}
    {current === "notes" && <Section title="Notes">{staff && <Form label="Add note" quiet done={reload} onSend={async (f, el) => { await send("POST", `/cases/${id}/notes`, { body: f.get("body") }); el.reset(); }}><Field area label="New note" name="body" required /></Form>}
      <ul className="notes">{d.notes.map((n: any) => <li key={n.id}><p>{n.body}</p><span className="muted">{n.by_name}, {dateTime(n.created_at)}</span></li>)}</ul></Section>}
    {current === "history" && <History id={id} />}
    {staff && <CaseTools d={d} reload={reload} />}
  </Page>;
}
export const KIND: Record<string, string> = { commit: "Committed", release: "Released", disburse: "Paid" };

function Checks({ d }: { d: any }) {
  const dec = d.decisions[0];
  return <Section title="Eligibility checks">
    {dec && <p className="decided"><Tag kind={dec.outcome === "eligible" ? "good" : "bad"}>{dec.outcome === "eligible" ? "Eligible" : "Not eligible"}</Tag> Decided by {dec.by_name} on {date(dec.created_at)}{dec.override && " as an exception"}{dec.reason && <>: {dec.reason}</>}</p>}
    <ul className="checks">{d.eligibility.checks.map((c: any) => <li key={c.key}><Tag kind={c.result === "pass" ? "good" : c.result === "fail" ? "bad" : "warn"}>{c.result === "pass" ? "Pass" : c.result === "fail" ? "Doesn't meet" : "Needed"}</Tag><div><strong>{c.label}</strong><br />{c.detail}</div></li>)}</ul></Section>;
}

function NextStep({ d, reload, go }: { d: any; reload: () => Promise<void>; go: (t: string) => void }) {
  const me = useMe(), k = d.case, p = `/cases/${k.id}`, staff = STAFF.includes(me.role), lead = LEAD.includes(me.role), stage = k.stage as Stage;
  const [link, setLink] = useState(""), people = (r: string) => (d.people ?? []).filter((x: any) => x.role === r).map((x: any) => [x.id, x.name] as [string, string]);
  const visit = d.visits?.find((v: any) => v.kind === stage && !v.completed_on), mine = me.role === "inspector" ? visit?.assignee === me.id : staff;
  const box = (title: string, body?: ReactNode) => <section className="next" aria-label="Next step"><h2>{title}</h2>{body}</section>;
  if (!k.org_id && ["application", "review", "audit"].includes(stage) && me.role === "opae_admin") return box("Assign this household to an organization", <AssignForm k={k} reload={reload} />);
  if (stage === "application") return box("The household is completing the application", staff && <>
    <p>Fill it in with them below, or send them a private link.</p>
    {link ? <div className="copy"><code>{link}</code><button className="btn quiet" onClick={() => navigator.clipboard.writeText(link).catch(() => {})}>Copy link</button><a className="btn quiet" href={"#" + link.split("#")[1]}>Open as the household</a></div> : <Button act={async () => setLink((await send("POST", p + "/link")).url)}>Create application link</Button>}
    <Form className="row" label="Submit for review" done={reload} onSend={(f) => send("POST", p + "/submit", { certifiedName: f.get("n") })}><Field label="Name of the person certifying the answers" name="n" required value={d.application.certified_name} /></Form></>);
  if (stage === "review") {
    const ok = d.eligibility.allPass, wait = d.documents.filter((x: any) => x.status === "pending").length;
    return box(ok ? "Every check passes. Record the decision." : wait ? `Review ${plural(wait, "document")}, then decide` : "Some checks need attention", staff && <>
      {ok ? <Form label="Record as eligible" done={reload} onSend={(f) => send("POST", p + "/decision", { outcome: "eligible", reason: f.get("r") })} /> : <p>{wait ? "Accept or reject each document in the list below." : "See the checks below for what's missing or doesn't meet the rules."}</p>}
      <details><summary>Other decisions</summary><div className="split">
        <Form quiet label="Send back to the household" done={reload} onSend={(f) => send("POST", p + "/reopen", { reason: f.get("r") })}><Field area required label="What needs to change" name="r" /></Form>
        <Form quiet label="Record as not eligible" done={reload} onSend={(f) => send("POST", p + "/decision", { outcome: "ineligible", reason: f.get("r") })}><Field area required label="Why the household isn't eligible" name="r" /></Form>
        {!ok && (me.role === "opae_admin" ? <Form quiet label="Approve as an exception" done={reload} onSend={(f) => send("POST", p + "/decision", { outcome: "eligible", reason: f.get("r") })}><Field area required label="Reason for the exception" name="r" /></Form> : <p>Only OPAE can approve a household when a check hasn't passed.</p>)}</div></details></>);
  }
  if (stage === "audit" || stage === "inspection") {
    const name = stage === "audit" ? "energy audit" : "final inspection";
    const schedule = staff && <Form className="row" quiet={!!visit} label={visit ? "Change visit" : "Schedule visit"} done={reload} onSend={(f) => send("POST", p + "/visits", { scheduledFor: f.get("d"), assignee: f.get("a") })}><Field label="Date" name="d" type="date" required value={visit?.scheduled_for} /><Field label="Inspector" name="a" required options={people("inspector")} value={visit?.assignee} /></Form>;
    if (!visit) return box(`Schedule the ${name}`, schedule || <p>The organization will schedule this visit.</p>);
    return box(`${name[0]!.toUpperCase() + name.slice(1)} on ${date(visit.scheduled_for)}`, <><p>Assigned to {visit.assignee_name}.</p>{mine && <CompleteVisit visit={visit} reload={reload} />}{schedule && <details><summary>Change the date or inspector</summary>{schedule}</details>}</>);
  }
  if (stage === "approval") {
    const open = d.measures.filter((m: any) => m.status === "proposed").length;
    if (open) return box(lead ? `Approve or decline ${plural(open, "measure")}` : "Waiting for a manager to approve the measures", lead && <button className="btn" onClick={() => { go("job"); setTimeout(() => document.getElementById("measures")?.scrollIntoView(), 50); }}>Go to measures</button>);
    return box("Issue the work order", staff && <Form className="row" label="Issue work order" done={reload} onSend={(f) => send("POST", p + "/work-order", { contractorId: f.get("c"), due: f.get("d") })}><Field label="Contractor" name="c" required options={people("contractor")} /><Field label="Due date" name="d" type="date" required /></Form>);
  }
  if (stage === "work") {
    const left = d.measures.filter((m: any) => ["approved", "proposed"].includes(m.status)).length;
    return box(left ? `${plural(left, "measure")} still to install` : "All measures are installed", <><p>Work is due {date(k.work_due)}. Record each install date and final cost under Measures.</p>{!left && (staff || me.role === "contractor") && <Button className="btn" act={() => send("POST", p + "/work-complete")} done={reload}>Mark work complete</Button>}</>);
  }
  if (stage === "payment") return box(`Pay ${money(d.measures.filter((m: any) => m.status === "installed").reduce((s: number, m: any) => s + m.final_cost, 0))}`, me.role === "opae_admin" ? <Form className="row" label="Record payment" done={reload} onSend={(f) => send("POST", p + "/pay", { reference: f.get("r") })}><Field label="Payment reference" name="r" required hint="Check or transfer number" /></Form> : <p>The home passed inspection. OPAE records the payment.</p>);
  if (stage === "deferred") return box("Work is deferred", <><p>{k.defer_reason}{k.defer_until && ` Check again on ${date(k.defer_until)}.`}</p>{staff && <Button className="btn" act={() => send("POST", p + "/resume")} done={reload}>Resume the case</Button>}</>);
  if (stage === "completed") return box(`Completed on ${date(k.completed_on)}`);
  return null;
}
function AssignForm({ k, reload }: { k: any; reload: () => Promise<void> }) {
  const { data } = useLoad<any[]>("/orgs");
  return <Form className="row" label={k.org_id ? "Move case" : "Assign"} done={reload} onSend={(f) => send("POST", `/cases/${k.id}/route`, { orgId: f.get("o"), reason: f.get("r") })}>
    <Field label="Organization" name="o" required options={(data ?? []).filter((o) => o.active && o.id !== k.org_id).map((o) => [o.id, `${o.name} (${o.open} of ${o.capacity} places in use${o.counties.includes(k.county) ? "" : `, doesn't list ${k.county}`})`])} />
    <Field label="Reason" name="r" required={!!k.org_id} /></Form>;
}
function CompleteVisit({ visit, reload }: { visit: any; reload: () => Promise<void> }) {
  const me = useMe(), [n, setN] = useState(1), audit = visit.kind === "audit";
  return <Form label="Record visit" done={reload} onSend={(f) => {
    const codes = f.getAll("code"), costs = f.getAll("cost");
    return send("POST", `/visits/${visit.id}/complete`, { completedOn: f.get("d"), result: f.get("res"), notes: f.get("notes"), measures: audit && f.get("res") === "pass" ? codes.flatMap((c, i) => (c ? [{ code: c, estimate: toCents(costs[i]!) }] : [])) : [] });
  }}>
    <div className="grid"><Field label="Visit date" name="d" type="date" required value={me.today} max={me.today} /><Field label="Result" name="res" required options={audit ? [["pass", "Home is ready for work"], ["fail", "Not ready, defer the home"]] : [["pass", "Passes inspection"], ["fail", "Work must be corrected"]]} />
      <Field area label="Findings" name="notes" required /></div>
    {audit && <fieldset><legend>Recommended measures</legend>{Array.from({ length: n }, (_, i) => <div className="grid" key={i}><Field label={`Measure ${i + 1}`} name="code" options={me.program.measures.map((m) => [m.code, `${m.label} (${m.category})`])} /><Field label={`Estimated cost ${i + 1}`} name="cost" inputMode="decimal" /></div>)}
      <button type="button" className="link" onClick={() => setN(n + 1)}>Add another measure</button></fieldset>}
  </Form>;
}

function Job({ d, reload }: { d: any; reload: () => Promise<void> }) {
  const me = useMe(), k = d.case, stage = k.stage as Stage, staff = STAFF.includes(me.role), lead = LEAD.includes(me.role);
  const contractor = d.people.find((x: any) => x.id === k.contractor_id);
  return <>
    <Section title="Visits"><Table caption="Visits" empty="No visits yet. The energy audit is scheduled once the household is eligible." rows={d.visits} cols={[
      { h: "Visit", cell: (r) => (r.kind === "audit" ? "Energy audit" : "Final inspection") }, { h: "Date", cell: (r) => date(r.completed_on ?? r.scheduled_for) }, { h: "Inspector", cell: (r) => r.assignee_name ?? "–" },
      { h: "Result", cell: (r) => !r.completed_on ? <Tag kind="plain">Scheduled</Tag> : r.result === "pass" ? <Tag kind="good">Passed</Tag> : <Tag kind="bad">Not passed</Tag> }, { h: "Findings", cell: (r) => r.notes ?? "–" }]} /></Section>
    <Section title="Measures" aside={(contractor || k.contractor_id) && <span className="muted">Contractor: {contractor?.name ?? "assigned"}, due {date(k.work_due)}</span>}>
      <div id="measures" className="measures">{d.measures.map((m: any) => <Measure key={m.id} m={m} stage={stage} lead={lead} install={staff || me.role === "contractor"} reload={reload} />)}</div>
      {!d.measures.length && <p className="muted">The energy audit lists the recommended measures.</p>}
      {staff && ["approval", "work"].includes(stage) && <details><summary>Propose another measure</summary><Form quiet className="row" label="Propose" done={reload} onSend={(f, el) => send("POST", `/cases/${k.id}/measures`, { code: f.get("c"), estimate: toCents(f.get("e")) }).then(() => el.reset())}><Field label="Measure" name="c" required options={me.program.measures.map((m) => [m.code, m.label])} /><Field label="Estimated cost" name="e" required inputMode="decimal" /></Form></details>}
    </Section></>;
}
function Measure({ m, stage, lead, install, reload }: { m: any; stage: Stage; lead: boolean; install: boolean; reload: () => Promise<void> }) {
  const me = useMe(), cap = me.program.measures.find((x) => x.code === m.code)?.cap;
  const limited = cap != null || me.program.homeCap != null, own = me.program.approverMustDiffer && m.proposed_by === me.id, act = useAct(reload);
  return <article className="measure"><div className="m-head"><div><strong>{m.label}</strong><br /><span className="muted">{m.category}</span></div><Tag kind={m.status === "installed" ? "good" : m.status === "rejected" ? "bad" : m.status === "approved" ? "plain" : "warn"}>{{ proposed: "Proposed", approved: "Approved", rejected: "Declined", installed: "Installed" }[m.status as string]}</Tag></div>
    <dl><div><dt>Estimate</dt><dd>{money(m.estimate)}</dd></div><div><dt>Approved</dt><dd>{money(m.approved)}</dd></div><div><dt>Final</dt><dd>{money(m.final_cost)}</dd></div>{m.install_date && <div><dt>Installed</dt><dd>{date(m.install_date)}</dd></div>}{cap != null && <div><dt>Cost limit</dt><dd>{money(cap)}</dd></div>}</dl>
    {m.cap_override_reason && <p className="muted">Over the limit: {m.cap_override_reason}</p>}
    {lead && ["approval", "work"].includes(stage) && m.status === "proposed" && (own ? <p className="muted">You proposed this, so someone else has to approve it.</p> : <Form className="row" label="Approve" done={reload} extra={<button type="button" className="btn quiet" disabled={act.busy} onClick={() => act.run(() => send("POST", `/measures/${m.id}/decide`, { approve: false }))}>Decline</button>} onSend={(f) => send("POST", `/measures/${m.id}/decide`, { approve: true, amount: toCents(f.get("a")), reason: f.get("r") })}><Field label="Approved amount" name="a" required value={m.estimate / 100} inputMode="decimal" />{me.role === "opae_admin" && limited && <Field label="Reason, if over a limit" name="r" />}</Form>)}
    {act.note}
    {install && stage === "work" && m.status === "approved" && <Form className="row" quiet label="Record install" done={reload} onSend={(f) => send("POST", `/measures/${m.id}/install`, { installDate: f.get("d"), finalCost: toCents(f.get("c")) })}><Field label="Install date" name="d" type="date" required max={me.today} /><Field label="Final cost" name="c" required inputMode="decimal" hint={`Up to ${money(m.approved)}`} /></Form>}
    {lead && stage === "work" && m.status === "approved" && !own && <details><summary>Change the approved amount</summary><Form className="row" quiet label="Save amount" done={reload} onSend={(f) => send("POST", `/measures/${m.id}/decide`, { approve: true, amount: toCents(f.get("a")), reason: f.get("r") })}><Field label="New approved amount" name="a" required value={m.approved / 100} inputMode="decimal" />{me.role === "opae_admin" && limited && <Field label="Reason, if over a limit" name="r" />}</Form></details>}
  </article>;
}

const TABLES: Record<string, string> = { cases: "Case", applications: "Application", members: "Household member", documents: "Document", decisions: "Eligibility decision", visits: "Visit", measures: "Measure", ledger: "Ledger entry", notes: "Note", handoffs: "Hand-off" };
const SKIP = new Set(["id", "case_id", "created_at", "stage_since", "dedupe_key", "checks", "org_id"]);
function History({ id }: { id: string }) {
  const { data, error, reload } = useLoad<any[]>(`/cases/${id}/history`);
  if (!data) return <Loading error={error} retry={reload} />;
  const show = (v: any) => v == null || v === "" ? "blank" : typeof v === "object" ? JSON.stringify(v) : String(v).slice(0, 80);
  return <Section title="History"><Table caption="Every change to this case" empty="No changes yet." rows={data} cols={[
    { h: "When", cell: (r) => dateTime(r.at) }, { h: "Who", cell: (r) => r.actor }, { h: "Record", cell: (r) => TABLES[r.tbl] ?? r.tbl },
    { h: "Change", cell: (r) => r.action === "insert" ? "Added" : <ul className="diff">{Object.keys(r.after ?? {}).filter((f) => !SKIP.has(f) && JSON.stringify(r.before?.[f]) !== JSON.stringify(r.after[f])).map((f) => <li key={f}>{f.replace(/_/g, " ")}: {show(r.before?.[f])} to {show(r.after[f])}</li>)}</ul> }]} /></Section>;
}
function CaseTools({ d, reload }: { d: any; reload: () => Promise<void> }) {
  const me = useMe(), k = d.case, s = k.stage as Stage, p = `/cases/${k.id}`;
  const defer = ["audit", "approval", "work"].includes(s), withdraw = LEAD.includes(me.role) && !["completed", "ineligible", "withdrawn", "payment"].includes(s), moveOrg = me.role === "opae_admin" && k.org_id && ["application", "review", "audit"].includes(s);
  if (!defer && !withdraw && !moveOrg) return null;
  return <div className="tools">
    {defer && <details><summary>Defer this home</summary><Form quiet label="Defer" done={reload} onSend={(f) => send("POST", p + "/defer", { reason: f.get("r"), until: f.get("u") || null })}><Field area label="Why the home isn't ready for work" name="r" required /><Field label="Check again on" name="u" type="date" /></Form></details>}
    {moveOrg && <details><summary>Move to another organization</summary><AssignForm k={k} reload={reload} /></details>}
    {withdraw && <details><summary>Withdraw this case</summary><Form quiet label="Withdraw case" done={reload} onSend={(f) => send("POST", p + "/withdraw", { reason: f.get("r") })}><p>This closes the case and releases any money committed to it. It can't be undone.</p><Field area label="Reason" name="r" required /></Form></details>}
  </div>;
}
