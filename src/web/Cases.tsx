import { useEffect, useState } from "react";
import type { CaseConfig } from "../domain/config";
import { fieldOf } from "../domain/config";
import { send } from "./api";
import { Ask, scopeFor, show } from "./forms";
import { Age, Loading, Page, Section, StageTag, Table, Tag, date, overdue, plural, useLoad, useMe, useType, type Col, type Me } from "./ui";

export const Tabs = ({ id, on }: { id: string; on: string }) => { const cfg = useType(id)!; return <nav className="tabs" aria-label={cfg.name}>{[["overview", "Overview"], ["cases", cfg.many], ...(cfg.costs ? [["funding", "Funding"]] : []), ["reports", "Reports"]].map(([k, l]) => <a key={k} href={`#${k}/${id}`} aria-current={on === k ? "page" : undefined}>{l}</a>)}</nav>; };
export const caseCols = (cfg: CaseConfig, org: boolean, step = true): Col[] => [
  { h: "Number", cell: (r) => <a href={"#case/" + r.id}>{r.number}</a> },
  { h: cfg.one, cell: (r) => <>{r.title}{r.subtitle && <><br /><span className="muted">{r.subtitle}</span></>}</> },
  ...cfg.listFields.map((k) => fieldOf(cfg, k)!).map((f) => ({ h: f.label, cell: (r: any) => show(f, r.fields?.[f.key]) })),
  ...(step ? [{ h: "Step", cell: (r: any) => <><StageTag cfg={cfg} stage={r.stage} />{r.priority && <> <Tag kind="plain">Priority</Tag></>}</> }] : []),
  { h: "Time at step", cell: (r) => <Age row={r} cfg={cfg} /> },
  ...(org ? [{ h: "Organization", cell: (r: any) => r.org ?? <Tag kind="warn">Not assigned</Tag> }] : []),
];
export function TypeCases({ id }: { id: string }) {
  const me = useMe(), cfg = useType(id)!, [f, set] = useState({ q: "", stage: "", org: "" }), [q, setQ] = useState(""), all = me.scope === "all";
  useEffect(() => { const t = setTimeout(() => set((o) => ({ ...o, q })), 250); return () => clearTimeout(t); }, [q]);
  const { data, error, reload } = useLoad<any[]>("/cases?" + new URLSearchParams({ type: id, ...f })), orgs = useLoad<any[]>(all ? "/orgs" : null), partners = all && !!orgs.data?.length;
  const pick = (k: "stage" | "org", label: string, options: [string, string][]) => <label>{label}<select value={f[k]} onChange={(e) => set({ ...f, [k]: e.target.value })}><option value="">All</option>{options.map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select></label>;
  return <Page title={cfg.name} aside={!me.readOnly && cfg.createRoles.includes(me.role) && <a className="btn" href={"#new/" + id}>New {cfg.one.toLowerCase()}</a>}><Tabs id={id} on="cases" />
    <div className="filters"><label>Search<input type="search" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Name or number" /></label>{pick("stage", "Step", cfg.stages.map((s) => [s.key, s.label]))}{partners && pick("org", "Organization", [["none", "Not assigned"], ...orgs.data!.map((o) => [o.id, o.name] as [string, string])])}</div>
    {!data ? <Loading error={error} retry={reload} /> : <div className="card"><p className="muted" role="status">{data.length === 500 ? "First 500. Narrow the search to see others." : plural(data.length, cfg.one.toLowerCase(), cfg.many.toLowerCase())}</p><Table caption={cfg.many} cols={caseCols(cfg, partners)} rows={data} empty="Nothing matches. Clear a filter to see more." /></div>}</Page>;
}
/** Steps where this role is expected to do something. */
const acts = (cfg: CaseConfig, me: Me, stage: string) => cfg.actions.some((a) => a.tone === "main" && a.from.includes(stage) && a.roles.includes(me.role));
export function Work() {
  const me = useMe(), { data, error, reload } = useLoad<any[]>("/cases?open=1");
  if (!data) return <Page title="My work"><Loading error={error} retry={reload} /></Page>;
  const live = me.types.filter((t) => t.config), mine = data.filter((r) => r.mine), cfgOf = (r: any) => live.find((t) => t.id === r.type_id)?.config ?? null, late = data.filter((r) => overdue(cfgOf(r), r) && (r.mine || (cfgOf(r) && acts(cfgOf(r)!, me, r.stage)))).length;
  const groups = live.flatMap((t) => t.config!.stages.map((s) => ({ t, s, rows: data.filter((r) => r.type_id === t.id && r.stage === s.key) }))).filter((g) => g.rows.length && acts(g.t.config!, me, g.s.key));
  return <Page title="My work" sub={mine.length + groups.length ? (late ? `${plural(late, "case")} past the target time` : "Everything is inside its target time") : undefined}>
    {mine.length > 0 && <Section title={`Tasks assigned to you (${mine.length})`}><Table caption="Tasks assigned to you" empty="" rows={mine} cols={[{ h: "Number", cell: (r) => <a href={"#case/" + r.id}>{r.number}</a> }, { h: "Name", cell: (r) => <>{r.title}{r.subtitle && <><br /><span className="muted">{r.subtitle}</span></>}</> }, { h: "Step", cell: (r) => <StageTag cfg={cfgOf(r)} stage={r.stage} /> }, { h: "Due", cell: (r) => r.my_due && r.my_due < me.today ? <span className="late">{date(r.my_due)}</span> : date(r.my_due) }]} /></Section>}
    {groups.map((g) => <Section key={g.t.id + g.s.key} title={`${live.length > 1 ? g.t.config!.name + ": " : ""}${g.s.label} (${g.rows.length})`}><Table caption={g.s.label} cols={caseCols(g.t.config!, false, false)} rows={g.rows} empty="" /></Section>)}
    {!mine.length && !groups.length && <div className="card"><p>Nothing is waiting for you. New work appears here when it's assigned.</p></div>}</Page>;
}
export function NewCase({ id }: { id: string }) {
  const me = useMe(), cfg = useType(id)!, orgs = useLoad<any[]>(me.scope === "all" ? "/orgs" : null), need = new Set([...cfg.title, ...cfg.unique, ...cfg.listFields]), fields = cfg.sections.filter((s, i) => i === 0 || s.fields.some((f) => need.has(f.key))).flatMap((s) => s.fields);
  return <Page title={`New ${cfg.one.toLowerCase()}`} sub={cfg.name}><div className="card"><Ask fields={fields} scope={(v) => scopeFor(cfg, v, me.today)} label="Create" onSend={async (v, f) => { location.hash = "case/" + (await send("POST", "/cases", { type: id, answers: v, orgId: f.get("org") || null })).id; }}>
    {!!orgs.data?.length && <div className="field"><label htmlFor="org">Organization</label><select id="org" name="org"><option value="">{cfg.routing ? "Assign automatically" : "None"}</option>{orgs.data.filter((o) => o.active).map((o) => <option key={o.id} value={o.id}>{o.name}</option>)}</select></div>}</Ask></div></Page>;
}
