import { useId, useState } from "react";
import type { CaseConfig, Field } from "../domain/config";
import { allFields } from "../domain/config";
import { FUNCTIONS, parse, type Node } from "../domain/expr";

type Kind = Field["type"] | "answered";
interface Subject { key: string; label: string; kind: Kind; options: string[] }
interface Line { on: string; op: string; v: string }
const OPS: Record<string, [string, string][]> = {
  number: [["=", "is"], ["!=", "is not"], [">=", "is at least"], ["<=", "is at most"], [">", "is more than"], ["<", "is less than"]],
  choice: [["=", "is"], ["!=", "is not"]], multichoice: [["=", "includes"], ["!=", "doesn't include"]], yesno: [["=", "is"]], date: [["<", "is before"], [">", "is after"], ["=", "is"]], done: [["yes", "is done"]],
};
const opsOf = (s?: Subject): [string, string][] => { const k = !s ? "choice" : s.kind === "money" ? "number" : s.kind === "answered" ? "done" : OPS[s.kind] ? s.kind : "choice"; return k === "done" ? OPS.done! : [...(s?.kind === "list" ? [] : OPS[k]!), ["filled", "is answered"], ["blank", "is not answered"]]; };
const subjects = (cfg: CaseConfig, own: Field[]): Subject[] => [...own, ...allFields(cfg).filter((f) => !own.some((o) => o.key === f.key))].filter((f) => !f.encrypted).map((f) => ({ key: f.key, label: f.label, kind: f.type as Kind, options: f.type === "yesno" ? ["Yes", "No"] : f.options })).concat(
  cfg.documents.map((d) => ({ key: `accepted("${d.key}")`, label: `Document accepted: ${d.label}`, kind: "answered" as Kind, options: [] })), cfg.tasks.map((t) => ({ key: `done("${t.key}")`, label: `Task complete: ${t.label}`, kind: "answered" as Kind, options: [] })));

/** Turns a rule back into lines when it is simple enough, so most rules never need to be read as text. */
function toLines(src: string, subs: Subject[]): { join: "and" | "or"; lines: Line[] } | null {
  if (!src.trim()) return { join: "and", lines: [] };
  let n: Node; try { n = parse(src); } catch { return null; }
  const flat = (n: Node, op: string): Node[] => (n.t === "bin" && n.op === op ? [...flat(n.a, op), ...flat(n.b, op)] : [n]), join = n.t === "bin" && n.op === "or" ? "or" : "and", lines: Line[] = [];
  for (const x of flat(n, join)) {
    const blank = x.t === "call" && x.name === "blank" ? x : x.t === "un" && x.op === "not" && x.a.t === "call" && x.a.name === "blank" ? x.a : null;
    if (blank?.t === "call" && blank.args[0]?.t === "ref" && blank.args[0].path.length === 1) { lines.push({ on: blank.args[0].path[0]!, op: blank === x ? "blank" : "filled", v: "" }); continue; }
    if (x.t === "call" && (x.name === "accepted" || x.name === "done") && x.args[0]?.t === "lit") { lines.push({ on: `${x.name}("${x.args[0].v}")`, op: "yes", v: "" }); continue; }
    if (x.t !== "bin" || x.a.t !== "ref" || x.a.path.length !== 1 || x.b.t !== "lit") return null;
    const on = x.a.path[0]!, s = subs.find((s) => s.key === on); if (!s || !opsOf(s).some(([o]) => o === x.op)) return null;
    lines.push({ on, op: x.op, v: typeof x.b.v === "boolean" ? (x.b.v ? "Yes" : "No") : s.kind === "money" ? String((x.b.v as number) / 100) : String(x.b.v) });
  }
  return { join, lines };
}
const quote = (s: string) => (s.includes('"') ? `'${s.replace(/'/g, "")}'` : `"${s}"`);
const toText = (join: string, lines: Line[], subs: Subject[]) => lines.map((l) => {
  const s = subs.find((s) => s.key === l.on); if (l.op === "yes") return l.on; if (l.op === "blank") return `blank(${l.on})`; if (l.op === "filled") return `not blank(${l.on})`;
  const v = s?.kind === "yesno" ? (l.v === "No" ? "no" : "yes") : s?.kind === "number" ? String(Number(l.v) || 0) : s?.kind === "money" ? String(Math.round((Number(l.v) || 0) * 100)) : quote(l.v); return `${l.on} ${l.op} ${v}`;
}).join(` ${join} `);

export function RuleEdit({ label, value, set, cfg, own = [], empty }: { label: string; value: string; set: (v: string) => void; cfg: CaseConfig; own?: Field[]; empty: string }) {
  const id = useId(), subs = subjects(cfg, own), simple = toLines(value, subs), [asText, setText] = useState(false), text = asText || !simple;
  let error = ""; if (text && value.trim()) try { parse(value); } catch (e) { error = (e as Error).message; }
  const put = (join: string, lines: Line[]) => set(toText(join, lines, subs)), line = (i: number, x: Partial<Line>) => put(simple!.join, simple!.lines.map((l, j) => (j === i ? { ...l, ...x } : l)));
  const fresh = (s: Subject): Line => ({ on: s.key, op: opsOf(s)[0]![0], v: s.options[0] ?? (["number", "money"].includes(s.kind) ? "0" : s.kind === "date" ? "2027-01-01" : "") });
  return <fieldset className="rule wide"><legend>{label}</legend>
    {text ? <div className="field"><label htmlFor={id} className="sr">{label} as text</label><textarea id={id} rows={2} value={value} spellCheck={false} aria-describedby={id + "h"} onChange={(e) => set(e.target.value)} /><p id={id + "h"} className={error ? "late" : "hint"}>{error || "Reads as a rule. Amounts of money are in cents."}</p>
      <details><summary>What a rule can use</summary><ul className="plain hint">{Object.values(FUNCTIONS).map(([, , h]) => <li key={h}>{h}</li>)}<li>Compare with = != &lt; &lt;= &gt; &gt;=, join with and, or, not</li><li>Questions: {allFields(cfg).filter((f) => !f.encrypted).map((f) => (f.type === "list" ? f.columns.map((c) => `${f.key}.${c.key}`).join(", ") : f.key)).join(", ")}</li></ul></details></div>
      : <>{!simple.lines.length && <p className="hint">{empty}</p>}
        {simple.lines.map((l, i) => { const s = subs.find((s) => s.key === l.on), needs = !["yes", "blank", "filled"].includes(l.op); return <div className="line" key={i} role="group" aria-label={`Condition ${i + 1}`}>
          <select aria-label="Question" value={l.on} onChange={(e) => put(simple.join, simple.lines.map((x, j) => (j === i ? fresh(subs.find((s) => s.key === e.target.value)!) : x)))}>{subs.map((s) => <option key={s.key} value={s.key}>{s.label}</option>)}</select>
          <select aria-label="Test" value={l.op} onChange={(e) => line(i, { op: e.target.value })}>{opsOf(s).map(([o, t]) => <option key={o} value={o}>{t}</option>)}</select>
          {needs && (s?.options.length ? <select aria-label="Value" value={l.v} onChange={(e) => line(i, { v: e.target.value })}>{[...new Set([...s.options, l.v])].map((o) => <option key={o}>{o}</option>)}</select> : <input aria-label={s?.kind === "money" ? "Value in dollars" : "Value"} type={s?.kind === "date" ? "date" : ["number", "money"].includes(s?.kind ?? "") ? "number" : "text"} value={l.v} onChange={(e) => line(i, { v: e.target.value })} />)}
          <button type="button" className="link" onClick={() => put(simple.join, simple.lines.filter((_, j) => j !== i))}>Remove<span className="sr"> condition {i + 1}</span></button></div>; })}
        {simple.lines.length > 1 && <label className="tick"><select value={simple.join} onChange={(e) => put(e.target.value, simple.lines)}><option value="and">All of these must be true</option><option value="or">Any one of these is enough</option></select><span className="sr">How conditions combine</span></label>}</>}
    <div className="actions">{!text && subs.length > 0 && <button type="button" className="link" onClick={() => put(simple.join, [...simple.lines, fresh(subs[0]!)])}>Add a condition</button>}{simple && <button type="button" className="link" onClick={() => setText(!asText)}>{text ? "Use the simple editor" : "Write it as text"}</button>}</div></fieldset>;
}
