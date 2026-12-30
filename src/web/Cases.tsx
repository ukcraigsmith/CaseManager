import { useEffect, useState } from "react";
import type { Stage } from "../domain/program";
import { ALL_STAGES } from "../domain/program";
import { send } from "./api";
import { Age, Field, Form, Loading, Page, Section, StageTag, Table, Tag, date, daysAtStep, plural, useLoad, useMe, type Col } from "./ui";

export const caseCols = (org: boolean): Col[] => [
  { h: "Case", cell: (r) => <a href={"#case-" + r.id}>{r.number}</a> },
  { h: "Household", cell: (r) => <>{r.first_name} {r.last_name}<br /><span className="muted">{r.address}, {r.city}</span></> },
  { h: "County", cell: (r) => <>{r.county}{r.preferred_county && <><br /><span className="muted">Preference county</span></>}</> },
  { h: "Step", cell: (r) => <StageTag stage={r.stage} /> },
  { h: "Time at step", cell: (r) => <Age row={r} /> },
  ...(org ? [{ h: "Organization", cell: (r: any) => r.org ?? <Tag kind="warn">Not assigned</Tag> }] : []),
];
const isOpae = (role: string) => role.startsWith("opae");

export function CaseList() {
  const me = useMe();
  const [f, set] = useState({ q: "", stage: "", county: "", org: "" }), [q, setQ] = useState("");
  useEffect(() => { const t = setTimeout(() => set((o) => ({ ...o, q })), 250); return () => clearTimeout(t); }, [q]);
  const { data, error, reload } = useLoad<any[]>("/cases?" + new URLSearchParams(f)), orgs = useLoad<any[]>(isOpae(me.role) ? "/orgs" : null);
  const pick = (k: keyof typeof f, label: string, options: [string, string][]) => <label>{label}<select value={f[k]} onChange={(e) => set({ ...f, [k]: e.target.value })}><option value="">All</option>{options.map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select></label>;
  return <Page title="Cases" aside={me.role !== "opae_viewer" && <a className="btn" href="#new-case">New case</a>}>
    <div className="filters"><label>Search<input type="search" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Name, address or case number" /></label>
      {pick("stage", "Step", ALL_STAGES.map((s) => [s, me.program.stages[s]!.label]))}{pick("county", "County", me.counties.map((c) => [c, c]))}
      {isOpae(me.role) && pick("org", "Organization", [["none", "Not assigned"], ...(orgs.data ?? []).map((o) => [o.id, o.name] as [string, string])])}</div>
    {!data ? <Loading error={error} retry={reload} /> : <div className="card"><p className="muted" role="status">{data.length === 500 ? "First 500 cases. Narrow the search to see others." : plural(data.length, "case")}</p>
      <Table caption="Cases" cols={caseCols(isOpae(me.role))} rows={data} empty="No cases match. Clear a filter to see more." /></div>}
  </Page>;
}

const TODO: Record<string, Partial<Record<Stage, string>>> = {
  agency_manager: { review: "Review eligibility", approval: "Approve measures and issue the work order", application: "Help finish the application", audit: "Schedule the energy audit", inspection: "Schedule the final inspection", work: "Follow the work", deferred: "Check on deferred homes" },
  agency_staff: { review: "Review eligibility", application: "Help finish the application", audit: "Schedule the energy audit", approval: "Waiting for a manager's approval", inspection: "Schedule the final inspection", work: "Follow the work", deferred: "Check on deferred homes" },
  contractor: { work: "Work to do" }, inspector: { audit: "Energy audits", inspection: "Final inspections" },
};
export function Work() {
  const me = useMe(), { data, error, reload } = useLoad<any[]>("/cases");
  const field = me.role === "contractor" || me.role === "inspector";
  const groups = Object.entries(TODO[me.role] ?? {}) as [Stage, string][];
  if (!data) return <Page title={field ? "My jobs" : "My work"}><Loading error={error} retry={reload} /></Page>;
  const late = data.filter((r) => { const t = me.program.stages[r.stage as Stage]?.targetDays; return t && daysAtStep(r.stage_since) > t; }).length;
  const active = groups.map(([s, l]) => ({ s, l, rows: data.filter((r) => r.stage === s) })).filter((g) => g.rows.length);
  const cols = caseCols(false).filter((c) => c.h !== "Step");
  if (me.role === "contractor") cols.push({ h: "Due", cell: (r) => date(r.work_due) });
  return <Page title={me.role === "contractor" ? "My jobs" : me.role === "inspector" ? "My visits" : "My work"} sub={active.length ? late ? `${plural(late, "case")} past the target time` : "Everything is inside its target time" : undefined}>
    {active.map((g) => <Section key={g.s} title={`${g.l} (${g.rows.length})`}><Table caption={g.l} cols={cols} rows={g.rows} empty="" /></Section>)}
    {!active.length && <div className="card"><p>Nothing is waiting for you. New work appears here when it's assigned.</p></div>}
  </Page>;
}

export const contactFields = (counties: string[]) => <div className="grid">
  <Field label="First name" name="firstName" required /><Field label="Last name" name="lastName" required />
  <Field label="Street address" name="address" required wide /><Field label="City" name="city" required /><Field label="ZIP code" name="zip" required inputMode="numeric" />
  <Field label="County" name="county" required options={counties} /><Field label="Phone" name="phone" inputMode="tel" /><Field label="Email" name="email" type="email" /></div>;
export function NewCase() {
  const me = useMe(), orgs = useLoad<any[]>(isOpae(me.role) ? "/orgs" : null);
  return <Page title="New case" sub="For a household already on your list. Households from EmpowerSaves arrive on their own."><div className="card">
    <Form label="Create case" onSend={async (f) => { const x: any = Object.fromEntries(f); x.orgId ||= null; location.hash = "case-" + (await send("POST", "/cases", x)).id; }}>
      {contactFields(me.counties)}{orgs.data && <Field label="Organization" name="orgId" options={orgs.data.map((o) => [o.id, o.name])} />}</Form></div></Page>;
}
