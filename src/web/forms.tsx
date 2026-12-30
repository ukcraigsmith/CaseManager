import { useId, useState, type ReactNode } from "react";
import type { CaseConfig, Field as Q } from "../domain/config";
import { allFields } from "../domain/config";
import { shown, type Values } from "../domain/engine";
import type { Scope } from "../domain/expr";
import { Form, date, money } from "./ui";

/** What rules on the page can see. The server decides again with everything on file. */
export const scopeFor = (cfg: CaseConfig | null, values: Values, today: string, d?: any): Scope => ({
  values, today, tables: Object.fromEntries((cfg?.tables ?? []).map((t) => [t.key, t])), docs: d?.documents ?? [],
  tasks: (d?.tasks ?? []).map((t: any) => ({ key: t.key, done: !!t.done_at, data: t.data })), records: [...(d?.records ?? [])].reverse(), items: d?.items ?? [],
});
export const valuesOf = (d: any): Values => Object.assign({}, ...Object.values(d.sections ?? {}));
export const show = (f: { type: string }, v: unknown): string => v == null || v === "" || (Array.isArray(v) && !v.length) ? "–" : typeof v === "boolean" ? (v ? "Yes" : "No") : f.type === "money" ? money(v as number) : f.type === "date" ? date(v as string) : Array.isArray(v) ? v.join(", ") : String(v);

const parse = (type: string, s: string) => { if (!s.trim()) return null; const n = Number(s.replace(/[$,\s]/g, "")); return !Number.isFinite(n) ? s : type === "money" ? Math.round(n * 100) : n; }; // unreadable text goes to the server as typed, which says so
function NumberIn({ type, value, set, ...rest }: { type: string; value: unknown; set: (v: unknown) => void; [k: string]: any }) {
  const [text, setText] = useState(value == null ? "" : String(type === "money" ? (value as number) / 100 : value));
  return <input {...rest} inputMode="decimal" value={text} onChange={(e) => { setText(e.target.value); set(parse(type, e.target.value)); }} />;
}
function One({ f, value, set, strict }: { f: Pick<Q, "key" | "label" | "type" | "required" | "options"> & { help?: string }; value: any; set: (v: unknown) => void; strict?: boolean }) {
  const id = useId(), opt = !f.required && <span className="muted"> (optional)</span>, hint = f.help && <p id={id + "h"} className="hint">{f.help}</p>;
  if (f.type === "yesno" || f.type === "multichoice") {
    const many = f.type === "multichoice", opts: [string, unknown][] = many ? f.options.map((o) => [o, o]) : [["Yes", true], ["No", false]], now: unknown[] = many ? value ?? [] : [value];
    return <fieldset className={"choices" + (many ? " wide" : "")} aria-describedby={f.help ? id + "h" : undefined}><legend>{f.label}{opt}</legend><div>{opts.map(([l, v]) => <label key={l}><input type={many ? "checkbox" : "radio"} name={id} required={strict && f.required && !many} checked={now.includes(v)} onChange={(e) => set(many ? (e.target.checked ? [...now, v] : now.filter((x) => x !== v)) : v)} />{l}</label>)}</div>{hint}</fieldset>;
  }
  const common = { id, required: strict && f.required, "aria-describedby": f.help ? id + "h" : undefined }, on = (e: any) => set(e.target.value || null);
  return <div className={"field" + (f.type === "longtext" ? " wide" : "")}><label htmlFor={id}>{f.label}{opt}</label>
    {f.type === "choice" ? <select {...common} value={value ?? ""} onChange={on}><option value="">Choose…</option>{f.options.map((o) => <option key={o}>{o}</option>)}</select>
      : f.type === "longtext" ? <textarea rows={3} {...common} value={value ?? ""} onChange={on} />
        : f.type === "number" || f.type === "money" ? <NumberIn {...common} type={f.type} value={value} set={set} />
          : <input {...common} type={{ date: "date", email: "email", phone: "tel" }[f.type as string] ?? "text"} value={value ?? ""} onChange={on} />}{hint}</div>;
}
let n = 0;
function Rows({ f, value, set }: { f: Q; value: Values[] | null; set: (v: unknown) => void }) {
  const [keys, setKeys] = useState<number[]>(() => (value ?? []).map(() => ++n)), rows = value ?? [];
  return <fieldset className="wide rows"><legend>{f.label}{!f.required && <span className="muted"> (optional)</span>}</legend>{f.help && <p className="hint">{f.help}</p>}
    {rows.map((r, i) => <div className="row-item" key={keys[i]} role="group" aria-label={`${f.label}, row ${i + 1}`}><div className="grid">{f.columns.map((c) => <One key={c.key} f={c} value={r[c.key]} set={(v) => set(rows.map((x, j) => (j === i ? { ...x, [c.key]: v } : x)))} />)}</div>
      <button type="button" className="link" onClick={() => { setKeys(keys.filter((_, j) => j !== i)); set(rows.filter((_, j) => j !== i)); }}>Remove row {i + 1}</button></div>)}
    <button type="button" className="btn quiet" onClick={() => { setKeys([...keys, ++n]); set([...rows, {}]); }}>Add a row</button></fieldset>;
}
export function Inputs({ fields, values, set, scope, strict }: { fields: Q[]; values: Values; set: (k: string, v: unknown) => void; scope: Scope; strict?: boolean }) {
  return <div className="grid">{fields.filter((f) => shown(f, scope)).map((f) => f.type === "list" ? <Rows key={f.key} f={f} value={values[f.key] as Values[] | null} set={(v) => set(f.key, v)} /> : <One key={f.key} f={f} value={values[f.key]} set={(v) => set(f.key, v)} strict={strict} />)}</div>;
}
/** Asks a set of questions. Questions that are hidden by their rule are saved as blank, so an old answer can't linger. */
export function Ask({ fields, base = {}, initial = {}, scope, onSend, label, done, quiet, strict, children, extra, reset }: { fields: Q[]; base?: Values; initial?: Values; scope: (v: Values) => Scope; onSend: (v: Values, f: FormData) => Promise<unknown>; label: string; done?: () => unknown; quiet?: boolean; strict?: boolean; children?: ReactNode; extra?: ReactNode; reset?: boolean }) {
  const [v, set] = useState<Values>(initial), [round, again] = useState(0), s = scope({ ...base, ...v });
  return <Form label={label} quiet={quiet} extra={extra} done={done} onSend={async (f) => { await onSend(Object.fromEntries(fields.map((q) => [q.key, shown(q, s) ? v[q.key] ?? null : null])), f); if (reset) { set(initial); again(round + 1); } }}>
    <Inputs key={round} fields={fields} values={v} scope={s} strict={strict} set={(k, x) => set((o) => ({ ...o, [k]: x }))} />{children}</Form>;
}
export function Facts({ fields, values, scope }: { fields: Q[]; values: Values; scope: Scope }) {
  const seen = fields.filter((f) => shown(f, scope)), lists = seen.filter((f) => f.type === "list");
  return <><dl className="facts">{seen.filter((f) => f.type !== "list").map((f) => <div key={f.key}><dt>{f.label}</dt><dd>{show(f, values[f.key])}</dd></div>)}</dl>
    {lists.map((f) => { const rows = (values[f.key] as Values[] | null) ?? []; return <div key={f.key} className="listed"><h3>{f.label}</h3>{rows.length ? <ul className="plain">{rows.map((r, i) => <li key={i}>{f.columns.map((c) => show(c, r[c.key])).filter((x) => x !== "–").join(", ")}</li>)}</ul> : <p className="muted">Not answered.</p>}</div>; })}</>;
}
export { allFields };
