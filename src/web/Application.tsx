import { useState } from "react";
import { download, send } from "./api";
import { Button, Field, Form, Tag, money, toCents, useMe } from "./ui";

const yn = (v: any) => (v == null ? "" : v ? "yes" : "no");
const YN: [string, string][] = [["no", "No"], ["yes", "Yes"]];
/** The household's answers. Staff and applicants use the same form. */
export function Answers({ d, editable, reload, label = "Save answers" }: { d: any; editable: boolean; reload: () => unknown; label?: string }) {
  const me = useMe(), a = d.application, k = d.case, [tenure, setTenure] = useState<string>(a.tenure ?? "");
  const type = me.program.propertyTypes.find((p) => p.key === a.property_type)?.label;
  if (!editable) return <dl className="facts">{([["Household size", a.household_size], ["Phone", k.phone], ["Email", k.email], ["Electric company", a.utility], ["Account number", a.utility_account], ["Property type", type], ["Own or rent", a.tenure && (a.tenure === "own" ? "Owns" : "Rents")], ["For sale", yn(a.for_sale)], ["In foreclosure", yn(a.in_foreclosure)], ["Landlord", a.landlord_name], ["Landlord contact", a.landlord_contact], ["Certified by", a.certified_name]] as [string, any][]).map(([l, v]) => <div key={l}><dt>{l}</dt><dd>{v || "–"}</dd></div>)}</dl>;
  const bool = (v: FormDataEntryValue | null) => (v === "yes" ? true : v === "no" ? false : null);
  return <Form label={label} quiet={label === "Save answers"} done={reload} onSend={(f) => send("PATCH", `/cases/${k.id}/application`, {
    householdSize: Number(f.get("size")) || null, utility: f.get("utility"), utilityAccount: f.get("account"), propertyType: f.get("type"), tenure: f.get("tenure") || null,
    forSale: bool(f.get("sale")), inForeclosure: bool(f.get("fore")), phone: f.get("phone"), email: f.get("email"), landlordName: f.get("ln"), landlordContact: f.get("lc") })}>
    <div className="grid"><Field label="People living in the home" name="size" needed type="number" min={1} max={30} value={a.household_size} hint="Count everyone, including children." />
      <Field label="Property type" name="type" value={a.property_type} options={me.program.propertyTypes.map((p) => [p.key, p.label])} />
      <Field label="Electric company" name="utility" value={a.utility} options={[...me.program.utilities, ["Other", "Another company"]]} /><Field label="Electric account number" name="account" value={a.utility_account} />
      <Field label="Is the home for sale?" name="sale" value={yn(a.for_sale)} options={YN} /><Field label="Is the home in foreclosure?" name="fore" value={yn(a.in_foreclosure)} options={YN} />
      <Field label="Own or rent" name="tenure" value={a.tenure} options={[["own", "Own"], ["rent", "Rent"]]} onChange={setTenure} />
      {tenure === "rent" && <><Field label="Landlord name" name="ln" value={a.landlord_name} /><Field label="Landlord phone or email" name="lc" value={a.landlord_contact} /></>}
      <Field label="Phone" name="phone" value={k.phone} inputMode="tel" /><Field label="Email" name="email" type="email" value={k.email} /></div></Form>;
}

let key = 0;
export function Members({ d, editable, reload, label = "Save household" }: { d: any; editable: boolean; reload: () => unknown; label?: string }) {
  const k = d.case, blank = (first: boolean) => ({ key: ++key, name: first ? `${k.first_name} ${k.last_name}` : "", relationship: first ? "Applicant" : "", annual_income: null, income_source: "" });
  const [rows, set] = useState<any[]>(() => { const r = d.members.map((m: any) => ({ ...m, key: ++key })); while (r.length < (d.application.household_size ?? 1)) r.push(blank(!r.length)); return r; });
  const total = d.members.reduce((s: number, m: any) => s + m.annual_income, 0);
  if (!editable) return <>{d.members.length ? <ul className="plain">{d.members.map((m: any) => <li key={m.id}><strong>{m.name}</strong>, {m.relationship.toLowerCase()}: {money(m.annual_income)} a year{m.income_source && ` from ${m.income_source.toLowerCase()}`}</li>)}</ul> : <p className="muted">No one is listed.</p>}<p><strong>Total: {money(total)} a year</strong></p></>;
  return <Form label={label} quiet={label === "Save household"} done={reload} onSend={(f) => {
    const g = (n: string) => f.getAll(n);
    return send("PUT", `/cases/${k.id}/members`, rows.map((r, i) => ({ id: r.id, name: g("name")[i], relationship: g("rel")[i], annualIncome: toCents(g("inc")[i]!), incomeSource: g("src")[i] })));
  }}>{rows.map((m, i) => <fieldset key={m.key} className="member"><legend>Person {i + 1}</legend><div className="grid four">
    <Field label="Full name" name="name" required value={m.name} /><Field label="Relationship" name="rel" required value={m.relationship} options={["Applicant", "Spouse or partner", "Child", "Parent", "Other relative", "Not related"]} />
    <Field label="Income per year before tax" name="inc" required value={m.annual_income == null ? "" : m.annual_income / 100} inputMode="decimal" hint="Enter 0 if none." /><Field label="Where it comes from" name="src" value={m.income_source} /></div>
    {rows.length > 1 && <button type="button" className="link" onClick={() => set(rows.filter((r) => r !== m))}>Remove person {i + 1}</button>}</fieldset>)}
    <button type="button" className="link" onClick={() => set([...rows, blank(false)])}>Add a person</button></Form>;
}

export function Documents({ d, editable, review, reload }: { d: any; editable: boolean; review?: boolean; reload: () => Promise<void> }) {
  const me = useMe(), needed = new Set(d.required.map((r: any) => r.key));
  const kinds = me.program.documents.filter((x) => needed.has(x.key) || d.documents.some((y: any) => y.kind === x.key) || (editable && x.requiredFor === "optional"));
  return <ul className="docs">{kinds.map((t) => <li key={t.key}><div><strong>{t.label}</strong>{!needed.has(t.key) && <span className="muted"> (optional)</span>}<p className="hint">{t.help}</p></div>
    {d.documents.filter((x: any) => x.kind === t.key).map((x: any) => <div className="doc" key={x.id}><button className="link" onClick={() => download("/documents/" + x.id, x.filename)}>{x.filename}</button> <Tag kind={x.status === "accepted" ? "good" : x.status === "rejected" ? "bad" : "warn"}>{{ accepted: "Accepted", rejected: "Needs a new copy", pending: "Waiting for review" }[x.status as string]}</Tag>{x.reason && <p>{x.reason}</p>}
      {review && x.status === "pending" && <div className="actions"><Button act={() => send("POST", `/documents/${x.id}/review`, { accept: true })} done={reload}>Accept</Button><details><summary>Reject</summary><Form quiet label="Reject document" done={reload} onSend={(f) => send("POST", `/documents/${x.id}/review`, { accept: false, reason: f.get("r") })}><Field label="What's wrong with it" name="r" required /></Form></details></div>}</div>)}
    {editable && <Upload caseId={d.case.id} kind={t.key} label={t.label} reload={reload} />}</li>)}</ul>;
}
function Upload({ caseId, kind, label, reload }: { caseId: string; kind: string; label: string; reload: () => Promise<void> }) {
  return <Form quiet className="row upload" label="Upload" done={reload} onSend={async (f, el) => { f.set("kind", kind); await send("POST", `/cases/${caseId}/documents`, f); el.reset(); }}>
    <div className="field"><label>Upload {label.toLowerCase()}<input type="file" name="file" required accept=".pdf,.png,.jpg,.jpeg" /></label><p className="hint">PDF, PNG or JPEG, up to 10 MB</p></div></Form>;
}
