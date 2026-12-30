import { useContext, useState } from "react";
import type { ProgramConfig } from "../domain/program";
import { send } from "./api";
import { Button, Field, Form, Loading, MeContext, Page, ROLES, Section, Table, Tag, dateTime, plural, toCents, useLoad, useMe } from "./ui";

const list = (v: FormDataEntryValue | null) => String(v ?? "").split(",").map((s) => s.trim()).filter(Boolean);
const YES: [string, string][] = [["yes", "Yes"], ["no", "No"]];
export function Organizations() {
  const me = useMe(), { data, error, reload } = useLoad<any[]>("/orgs"), [edit, setEdit] = useState<any>(null), admin = me.role === "opae_admin";
  if (!data) return <Page title="Organizations"><Loading error={error} retry={reload} /></Page>;
  return <Page title="Organizations" sub="New households go to the organization with the most room that serves their county." aside={admin && <button className="btn" onClick={() => setEdit({ counties: [], capacity: 50, accepting: true, active: true })}>Add organization</button>}>
    {edit && <Section title={edit.id ? edit.name : "New organization"}><Form key={edit.id ?? "new"} label="Save" extra={<button type="button" className="btn quiet" onClick={() => setEdit(null)}>Cancel</button>} done={async () => { setEdit(null); await reload(); }} onSend={(f) => send(edit.id ? "PUT" : "POST", "/orgs" + (edit.id ? "/" + edit.id : ""), { name: f.get("n"), counties: list(f.get("c")), capacity: Number(f.get("k")), accepting: f.get("a") === "yes", active: f.get("x") === "yes" })}>
      <div className="grid"><Field label="Name" name="n" required value={edit.name} /><Field label="Open cases it can carry" name="k" type="number" min={0} required value={edit.capacity} /><Field wide label="Counties served" name="c" required value={edit.counties.join(", ")} hint="Separate with commas." /><Field label="Accepting new households" name="a" required options={YES} value={edit.accepting ? "yes" : "no"} /><Field label="Active in the program" name="x" required options={YES} value={edit.active ? "yes" : "no"} hint="Its people can't sign in when this is No." /></div></Form></Section>}
    <div className="card"><Table caption="Organizations" empty="No organizations yet. Add the first one." rows={data} cols={[{ h: "Name", cell: (r) => r.name }, { h: "Counties", cell: (r) => r.counties.join(", ") }, { h: "Open cases", num: true, cell: (r) => `${r.open} of ${r.capacity}` }, { h: "Status", cell: (r) => !r.active ? <Tag kind="bad">Inactive</Tag> : r.accepting ? <Tag kind="good">Accepting</Tag> : <Tag kind="warn">Paused</Tag> }, ...(admin ? [{ h: "Edit", cell: (r: any) => <button className="link" onClick={() => setEdit(r)}>Edit<span className="sr"> {r.name}</span></button> }] : [])]} /></div>
  </Page>;
}
export function People() {
  const me = useMe(), { data, error, reload } = useLoad<any[]>("/users"), orgs = useLoad<any[]>("/orgs"), [edit, setEdit] = useState<any>(null), admin = me.role === "opae_admin", can = admin || me.role === "agency_manager";
  if (!data || !orgs.data) return <Page title="People"><Loading error={error ?? orgs.error} retry={reload} /></Page>;
  const roles = Object.entries(ROLES).filter(([r]) => admin || !r.startsWith("opae"));
  return <Page title="People" aside={can && <button className="btn" onClick={() => setEdit({ active: true, org_id: me.orgId })}>Add person</button>}>
    {edit && <Section title={edit.id ? edit.name : "New person"}><Form key={edit.id ?? "new"} label="Save" extra={<button type="button" className="btn quiet" onClick={() => setEdit(null)}>Cancel</button>} done={async () => { setEdit(null); await reload(); }} onSend={(f) => { const role = String(f.get("r")); return send(edit.id ? "PUT" : "POST", "/users" + (edit.id ? "/" + edit.id : ""), { name: f.get("n"), email: f.get("e"), role, orgId: role.startsWith("opae") ? null : f.get("o") || me.orgId, active: f.get("x") === "yes" }); }}>
      <div className="grid"><Field label="Name" name="n" required value={edit.name} /><Field label="Work email" name="e" type="email" required value={edit.email} hint="They sign in with this address." /><Field label="Role" name="r" required options={roles} value={edit.role} />{admin && <Field label="Organization" name="o" options={orgs.data.map((o) => [o.id, o.name])} value={edit.org_id} hint="Leave blank for OPAE." />}<Field label="Can sign in" name="x" required options={YES} value={edit.active ? "yes" : "no"} /></div></Form></Section>}
    <div className="card"><Table caption="People" empty="No people yet." rows={data} cols={[{ h: "Name", cell: (r) => <>{r.name}<br /><span className="muted">{r.email}</span></> }, { h: "Role", cell: (r) => ROLES[r.role] }, { h: "Organization", cell: (r) => r.org ?? "OPAE" }, { h: "Status", cell: (r) => r.active ? <Tag kind="good">Active</Tag> : <Tag kind="bad">Off</Tag> }, ...(can ? [{ h: "Edit", cell: (r: any) => <button className="link" onClick={() => setEdit(r)}>Edit<span className="sr"> {r.name}</span></button> }] : [])]} /></div></Page>;
}
export function HandOffs() {
  const me = useMe(), { data: d, error, reload } = useLoad<any>("/integration");
  if (!d) return <Page title="Hand-offs"><Loading error={error} retry={reload} /></Page>;
  const waiting = d.events.filter((e: any) => !e.acknowledged_at).length, bad = d.handoffs.filter((h: any) => h.outcome !== "routed" && !h.resolved).length;
  return <Page title="Hand-offs" sub={bad ? `${plural(bad, "hand-off needs", "hand-offs need")} attention` : "Every hand-off from EmpowerSaves is handled"}>
    <Section title="Households received from EmpowerSaves"><Table caption="Hand-offs" empty="Nothing received yet." rows={d.handoffs} cols={[{ h: "Received", cell: (r) => dateTime(r.received_at) }, { h: "Their reference", cell: (r) => r.external_id }, { h: "Case", cell: (r) => r.case_id ? <a href={"#case-" + r.case_id}>{r.number}</a> : "–" }, { h: "Result", cell: (r) => r.outcome === "routed" ? <Tag kind="good">Routed</Tag> : r.resolved ? <Tag kind="plain">Handled</Tag> : <Tag kind="warn">{r.outcome === "duplicate" ? "Duplicate home" : "Not assigned"}</Tag> }, { h: "Detail", cell: (r) => <>{r.detail}{me.role === "opae_admin" && r.outcome === "duplicate" && !r.resolved && <><br /><Button className="link" act={() => send("POST", `/handoffs/${r.id}/resolve`)} done={reload}>Mark as handled</Button></>}</> }]} /></Section>
    <Section title="Status sent back" aside={<span className="muted">{waiting} not yet collected</span>}><Table caption="Status events" empty="Nothing sent yet." rows={d.events} cols={[{ h: "When", cell: (r) => dateTime(r.created_at) }, { h: "Case", cell: (r) => <a href={"#case-" + r.case_id}>{r.number}</a> }, { h: "Status", cell: (r) => r.status.replace(/_/g, " ") }, { h: "Collected", cell: (r) => (r.acknowledged_at ? dateTime(r.acknowledged_at) : "Not yet") }]} /></Section></Page>;
}
export function Rules() {
  const { me, refresh } = useContext(MeContext), c = me.program, [extra, setExtra] = useState(0), [saved, setSaved] = useState(false);
  const dollars = (v: number | null) => (v == null ? "" : v / 100), cap = (v: FormDataEntryValue | null) => (String(v ?? "").trim() ? toCents(v) : null);
  const save = async (f: FormData) => {
    setSaved(false);
    const g = (n: string) => f.getAll(n).map(String), n = (k: string) => Number(f.get(k));
    const config: ProgramConfig = { ...c, income: { ...c.income, maxPct: n("pct"), guidelineYear: n("gy"), base: toCents(f.get("base")), perPerson: toCents(f.get("per")) }, preferredCounties: list(f.get("pc")), utilities: list(f.get("ut")),
      homeCap: cap(f.get("hc")), preferredReservePct: n("rs"), approverMustDiffer: f.get("ad") === "yes", applyLinkDays: n("ld"),
      measures: g("mc").flatMap((code, i) => (g("ml")[i]?.trim() ? [{ code: code || g("ml")[i]!.toUpperCase().replace(/[^A-Z0-9]+/g, "_").slice(0, 20), label: g("ml")[i]!.trim(), category: g("mk")[i]!.trim() || "Other", cap: cap(g("mx")[i]!) }] : [])),
      years: c.years.map((y, i) => ({ ...y, homesTarget: Number(g("yt")[i]) })),
      stages: Object.fromEntries(Object.entries(c.stages).map(([k, s]) => [k, { label: String(f.get("sl_" + k)).trim(), targetDays: f.get("sd_" + k) ? n("sd_" + k) : null }])) as ProgramConfig["stages"] };
    await send("PUT", "/program", { version: me.version, config }); await refresh(); setExtra(0); setSaved(true);
  };
  const ro = me.role !== "opae_admin";
  return <Page title="Program rules" sub={`Version ${me.version}. Each eligibility decision records the version it was made under.`}>
    <fieldset disabled={ro} className="bare"><Form key={me.version} label="Save rules" onSend={save}>
      <Section title="Eligibility"><div className="grid"><Field label="Income limit, % of poverty guideline" name="pct" type="number" required value={c.income.maxPct} /><Field label="Guideline year" name="gy" type="number" required value={c.income.guidelineYear} /><Field label="Guideline for one person" name="base" required value={dollars(c.income.base)} inputMode="decimal" /><Field label="Each additional person" name="per" required value={dollars(c.income.perPerson)} inputMode="decimal" />
        <Field wide label="Electric companies" name="ut" required value={c.utilities.join(", ")} hint="Separate with commas." /><Field wide label="Preference counties" name="pc" required value={c.preferredCounties.join(", ")} hint="Separate with commas." /></div></Section>
      <Section title="Routing and approval"><div className="grid"><Field label="Places held for preference counties, %" name="rs" type="number" min={0} max={100} required value={c.preferredReservePct} hint="Share of each organization's capacity." /><Field label="A second person approves measures" name="ad" required options={YES} value={c.approverMustDiffer ? "yes" : "no"} /><Field label="Cost limit per home" name="hc" value={dollars(c.homeCap)} inputMode="decimal" hint="Leave blank for no limit." /><Field label="Days an application link works" name="ld" type="number" min={1} max={365} required value={c.applyLinkDays} /></div></Section>
      <Section title="Approved measures">{[...c.measures, ...Array.from({ length: extra }, () => ({ code: "", label: "", category: "", cap: null }))].map((m, i) => <div className="grid three" key={i}><input type="hidden" name="mc" value={m.code} /><Field label={`Measure ${i + 1}`} name="ml" value={m.label} /><Field label={`Category ${i + 1}`} name="mk" value={m.category} /><Field label={`Cost limit ${i + 1}`} name="mx" value={dollars(m.cap)} inputMode="decimal" /></div>)}<button type="button" className="link" onClick={() => setExtra(extra + 1)}>Add a measure</button><p className="hint">Clear a name to remove that measure. Jobs that already use it keep it.</p></Section>
      <Section title="Homes to complete each program year"><div className="grid three">{c.years.map((y, i) => <Field key={i} label={`Year ${i + 1}`} name="yt" type="number" min={0} required value={y.homesTarget} />)}</div></Section>
      <Section title="Steps and target times">{Object.entries(c.stages).map(([k, s]) => <div className="grid" key={k}><Field label={`Name of the ${k} step`} name={"sl_" + k} required value={s.label} /><Field label={`Target days for ${k}`} name={"sd_" + k} type="number" min={1} value={s.targetDays} /></div>)}</Section>
    </Form></fieldset>{saved && <p role="status" className="saved">Rules saved as version {me.version}.</p>}</Page>;
}
