import { STAGES, programYear, type Stage } from "../domain/program";
import { download, send } from "./api";
import { KIND } from "./CasePage";
import { caseCols } from "./Cases";
import { Field, Form, Loading, Page, Section, Table, date, daysAtStep, money, plural, toCents, useLoad, useMe } from "./ui";

const whole = (c: number) => money(Math.round(c / 100) * 100);
/** Paid and committed money against a total. Values are printed beside it, so colour never carries the meaning alone. */
function FundBar({ paid, committed, total, mark }: { paid: number; committed: number; total: number; mark?: { at: number; label: string } }) {
  const w = (n: number) => `${Math.min(100, (n / total) * 100)}%`, left = total - paid - committed;
  return <div className="fund"><div className="bar" role="img" aria-label={`${money(paid)} paid, ${money(committed)} committed, ${money(left)} remaining of ${money(total)}`}>
    {paid > 0 && <i className="paid" style={{ width: w(paid) }} title={`Paid ${money(paid)}`} />}{committed > 0 && <i className="com" style={{ width: w(committed) }} title={`Committed ${money(committed)}`} />}{mark && <b style={{ left: w(mark.at) }} title={mark.label} />}</div>
    <dl className="key"><div><dt><i className="paid" />Paid</dt><dd>{whole(paid)}</dd></div><div><dt><i className="com" />Committed</dt><dd>{whole(committed)}</dd></div><div><dt><i className="left" />Remaining</dt><dd>{whole(left)}</dd></div>{mark && <div><dt><i className="mark" />{mark.label}</dt><dd>{whole(mark.at)}</dd></div>}</dl></div>;
}
const thirds = (total: number, year: number, n: number) => Math.round((total * year) / n);

export function Overview() {
  const me = useMe(), l = useLoad<any>("/ledger"), r = useLoad<any>("/reports"), c = useLoad<any[]>("/cases");
  if (!l.data || !r.data || !c.data) return <Page title="Overview"><Loading error={l.error ?? r.error ?? c.error} /></Page>;
  const cfg = me.program, y = programYear(cfg, me.today), year = r.data.years[y - 1], t = l.data.total;
  const late = c.data.filter((k) => { const d = cfg.stages[k.stage as Stage]?.targetDays; return d && daysAtStep(k.stage_since) > d; }), open = c.data.filter((k) => !k.org_id && !["withdrawn", "ineligible"].includes(k.stage));
  const n = (s: string) => r.data.stages.find((x: any) => x.stage === s)?.n ?? 0, top = Math.max(1, ...STAGES.map(n));
  return <Page title="Overview" sub={`Program Year ${y}, ${date(year.start)} to ${date(year.end)}`}>
    <Section title={`${whole(t.committed + t.disbursed)} of ${money(cfg.directBudget)} is paid or committed`}><FundBar paid={t.disbursed} committed={t.committed} total={cfg.directBudget} mark={{ at: thirds(cfg.directBudget, y, cfg.years.length), label: `Spending goal by ${date(year.end)}` }} /></Section>
    <div className="two"><Section title={`${plural(year.homes, "home")} completed of ${year.homesTarget} this year`}><div className="bar" role="img" aria-label={`${year.homes} of ${year.homesTarget}`}><i className="paid" style={{ width: `${Math.min(100, (year.homes / Math.max(1, year.homesTarget)) * 100)}%` }} /></div><p className="muted">Average cost per completed home: {money(r.data.averageCost && Math.round(r.data.averageCost / 100) * 100)}</p></Section>
      <Section title="Cases at each step"><ul className="pipe">{STAGES.map((s) => <li key={s}><span>{cfg.stages[s]!.label}</span><i style={{ width: `${(n(s) / top) * 100}%` }} /><b>{n(s)}</b></li>)}<li><span>{cfg.stages.deferred!.label}</span><i className="hold" style={{ width: `${(n("deferred") / top) * 100}%` }} /><b>{n("deferred")}</b></li></ul></Section></div>
    {open.length > 0 && <Section title={`${plural(open.length, "household")} waiting for an organization`}><Table caption="Not assigned" cols={caseCols(false)} rows={open} empty="" /></Section>}
    <Section title={`${plural(late.length, "case")} past the target time`}><Table caption="Past the target time" cols={caseCols(true)} rows={late} empty="Every case is inside its target time." /></Section>
  </Page>;
}

const moneyCols = [{ h: "Paid", num: true, cell: (r: any) => money(r.disbursed) }, { h: "Committed", num: true, cell: (r: any) => money(r.committed) }];
export function Funding() {
  const me = useMe(), { data: d, error, reload } = useLoad<any>("/ledger"), cfg = me.program, opae = me.role.startsWith("opae");
  if (!d) return <Page title="Funding"><Loading error={error} retry={reload} /></Page>;
  const spent = d.admin.reduce((s: number, a: any) => s + a.amount, 0), years = cfg.years.map((y, i) => ({ id: i, year: i + 1, ...y, committed: 0, disbursed: 0, ...d.byYear.find((b: any) => b.program_year === i + 1) }));
  return <Page title="Funding" sub={opae ? "Direct household assistance and administrative costs are kept in separate funds." : `Money for ${me.orgName} households`}>
    {opae ? <Section title="Direct household assistance"><FundBar paid={d.total.disbursed} committed={d.total.committed} total={cfg.directBudget} /></Section>
      : <Section title="Direct household assistance"><dl className="key"><div><dt>Paid</dt><dd>{money(d.total.disbursed)}</dd></div><div><dt>Committed</dt><dd>{money(d.total.committed)}</dd></div></dl></Section>}
    <div className="two"><Section title="By program year"><Table caption="By program year" empty="" rows={years} cols={[{ h: "Year", cell: (r) => <>Year {r.year}<br /><span className="muted">to {date(r.end)}</span></> }, ...moneyCols]} /></Section>
      {opae && <Section title="By organization"><Table caption="By organization" empty="No money is committed yet." rows={d.byOrg} cols={[{ h: "Organization", cell: (r) => r.name }, ...moneyCols]} /></Section>}</div>
    {opae && <Section title="Administrative and platform costs" aside={<span className="muted">{money(spent)} of {money(cfg.adminBudget)} paid</span>}><Table caption="Administrative costs" empty="No costs recorded yet." rows={d.admin} cols={[{ h: "Date", cell: (r) => date(r.entry_date) }, { h: "For", cell: (r) => r.memo }, { h: "Amount", num: true, cell: (r) => money(r.amount) }]} />
      {me.role === "opae_admin" && <details><summary>Record a cost</summary><Form className="row" quiet label="Record cost" done={reload} onSend={async (f, el) => { await send("POST", "/ledger/admin", { amount: toCents(f.get("a")), memo: f.get("m"), date: f.get("d") }); el.reset(); }}><Field label="Amount" name="a" required inputMode="decimal" /><Field label="What it's for" name="m" required /><Field label="Date" name="d" type="date" required value={me.today} /></Form></details>}</Section>}
    <Section title="Latest entries" aside={<button className="btn quiet" onClick={() => download("/reports/ledger.csv", "ledger.csv")}>Download ledger</button>}><Table caption="Ledger entries" empty="No entries yet." rows={d.entries} cols={[{ h: "Date", cell: (r) => date(r.entry_date) }, { h: "Case", cell: (r) => <a href={"#case-" + r.case_id}>{r.number}</a> }, { h: "Entry", cell: (r) => KIND[r.kind] }, { h: "Measure", cell: (r) => r.label ?? "–" }, ...(opae ? [{ h: "Organization", cell: (r: any) => r.org }] : []), { h: "Amount", num: true, cell: (r) => (r.kind === "release" ? "−" : "") + money(r.amount, true) }]} /></Section>
  </Page>;
}

export function Reports() {
  const me = useMe(), { data: d, error, reload } = useLoad<any>("/reports"), cfg = me.program, opae = me.role.startsWith("opae");
  if (!d) return <Page title="Reports"><Loading error={error} retry={reload} /></Page>;
  const goal = cfg.directBudget / cfg.years.length, deferred = d.stages.find((s: any) => s.stage === "deferred")?.n ?? 0;
  return <Page title="Reports" sub={opae ? undefined : `Results for ${me.orgName}`} aside={<div className="actions">{opae && <button className="btn" onClick={() => download("/reports/public.csv", "firstenergy-public-report.csv")}>FirstEnergy public figures</button>}<button className="btn quiet" onClick={() => download("/reports/homes.csv", "homes.csv")}>All homes</button></div>}>
    <Section title="Homes and spending by program year"><Table caption="By program year" empty="" rows={d.years.map((y: any) => ({ id: y.year, ...y }))} cols={[{ h: "Year", cell: (r) => <>Year {r.year}<br /><span className="muted">{date(r.start)} to {date(r.end)}</span></> }, { h: "Homes weatherized", num: true, cell: (r) => opae ? `${r.homes} of ${r.homesTarget}` : r.homes }, { h: "Weatherization payments", num: true, cell: (r) => money(r.paid) }, ...(opae ? [{ h: "Spending goal", num: true, cell: () => money(Math.round(goal / 100) * 100) }] : [])]} />
      <p className="muted">Average cost per home: {money(d.averageCost && Math.round(d.averageCost / 100) * 100)}. Homes deferred now: {deferred}.</p></Section>
    <Section title="Results by county"><Table caption="By county" empty="No cases yet." rows={d.counties.map((c: any) => ({ id: c.county, ...c })).sort((a: any, b: any) => Number(b.preferred) - Number(a.preferred))} cols={[{ h: "County", cell: (r) => <>{r.county}{r.preferred && <span className="muted"> (preference)</span>}</> }, { h: "Cases", num: true, cell: (r) => r.cases }, { h: "Homes completed", num: true, cell: (r) => r.homes }, { h: "Paid", num: true, cell: (r) => money(r.paid) }]} /></Section>
    <div className="two"><Section title="Measures installed"><Table caption="Measures" empty="No completed homes yet." rows={d.measures.map((m: any) => ({ id: m.category, ...m }))} cols={[{ h: "Category", cell: (r) => r.category }, { h: "Installed", num: true, cell: (r) => r.n }, { h: "Cost", num: true, cell: (r) => money(r.cost) }]} /></Section>
      <Section title="Where households came from"><Table caption="Source" empty="No cases yet." rows={d.sources.map((s: any) => ({ id: s.source, ...s }))} cols={[{ h: "Source", cell: (r) => (r.source === "outreach" ? "EmpowerSaves outreach" : "Existing agency applicants") }, { h: "Cases", num: true, cell: (r) => r.cases }, { h: "Homes completed", num: true, cell: (r) => r.homes }]} /></Section></div>
  </Page>;
}
