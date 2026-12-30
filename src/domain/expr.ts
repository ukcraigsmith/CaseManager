/**
 * The rule language used in configuration, for example:
 *   sum(members.income) <= table("poverty", householdSize) * 2.5
 * It is parsed and interpreted here and never run as code. A missing answer makes a rule
 * "unknown" (null) rather than true or false, so nothing passes on an unanswered question.
 */
export type Node =
  | { t: "lit"; v: unknown } | { t: "ref"; path: string[] } | { t: "list"; items: Node[] }
  | { t: "un"; op: "not" | "-"; a: Node } | { t: "bin"; op: string; a: Node; b: Node } | { t: "call"; name: string; args: Node[] };

export interface Scope {
  values: Record<string, unknown>;
  tables: Record<string, { rows: [number, number][]; step: number }>;
  today: string;
  docs: { kind: string; status: string }[];
  tasks: { key: string; done: boolean; data: Record<string, unknown> }[];
  records: { kind: string; data: Record<string, unknown> }[];
  items: { status: string; estimate: number; approved: number | null; final_cost: number | null }[];
}
export class RuleError extends Error {}

const TOKEN = /\s*(?:(\d+(?:\.\d+)?)|"([^"]*)"|'([^']*)'|([A-Za-z_]\w*)|(<=|>=|!=|==|[-+*/()<>=,.[\]]))/y;
type Tok = { k: "num" | "str" | "id" | "op"; v: string };
function lex(s: string): Tok[] {
  const out: Tok[] = []; TOKEN.lastIndex = 0;
  while (TOKEN.lastIndex < s.trimEnd().length) {
    const at = TOKEN.lastIndex, m = TOKEN.exec(s);
    if (!m) throw new RuleError(`I can't read "${s.slice(at, at + 12).trim()}"`);
    out.push(m[1] != null ? { k: "num", v: m[1] } : m[2] != null || m[3] != null ? { k: "str", v: (m[2] ?? m[3])! } : m[4] != null ? { k: "id", v: m[4] } : { k: "op", v: m[5]! });
  }
  return out;
}
export const FUNCTIONS: Record<string, [min: number, max: number, help: string]> = {
  sum: [1, 1, "Adds a column of a list: sum(members.income)"], count: [1, 1, "How many rows a list has"], table: [2, 2, "Looks a number up: table(\"poverty\", householdSize)"],
  blank: [1, 1, "True when a question isn't answered"], if: [3, 3, "if(test, then, otherwise)"], min: [2, 2, "The smaller number"], max: [2, 2, "The larger number"], round: [1, 1, "Rounds to a whole number"],
  today: [0, 0, "Today's date"], days: [2, 2, "Days from one date to another"], accepted: [1, 1, "True when a document is accepted: accepted(\"income\")"],
  done: [1, 1, "True when a task is complete: done(\"audit\")"], task: [2, 2, "An answer from a task: task(\"audit\", \"result\")"],
  records: [1, 1, "How many entries a log has: records(\"visit\")"], record_sum: [2, 2, "Adds up a log's answers: record_sum(\"visit\", \"hours\")"], latest: [2, 2, "The newest entry's answer: latest(\"job\", \"wage\")"],
  items: [1, 1, "How many cost items have a status: items(\"proposed\")"], approved_total: [0, 0, "Total approved cost"], final_total: [0, 0, "Total final cost"],
};
const PREC: Record<string, number> = { or: 1, and: 2, "=": 3, "==": 3, "!=": 3, "<": 3, ">": 3, "<=": 3, ">=": 3, in: 3, "+": 4, "-": 4, "*": 5, "/": 5 };

const cache = new Map<string, Node>();
export function parse(src: string): Node {
  const hit = cache.get(src); if (hit) return hit;
  if (src.length > 2000) throw new RuleError("This rule is too long");
  const toks = lex(src); let i = 0, depth = 0;
  const peek = () => toks[i], is = (v: string) => peek()?.k === "op" && peek()!.v === v;
  const want = (v: string) => { if (!is(v)) throw new RuleError(peek() ? `Expected "${v}" before "${peek()!.v}"` : `Expected "${v}" at the end`); i++; };
  const args = (close: string) => { const a: Node[] = []; if (!is(close)) do a.push(expr(0)); while (is(",") && ++i); want(close); return a; };
  const prim = (): Node => {
    const t = toks[i++]; if (!t) throw new RuleError("The rule stops too early");
    if (t.k === "num") return { t: "lit", v: Number(t.v) };
    if (t.k === "str") return { t: "lit", v: t.v };
    if (t.k === "op") {
      if (t.v === "(") { const e = expr(0); want(")"); return e; }
      if (t.v === "[") return { t: "list", items: args("]") };
      if (t.v === "-") return { t: "un", op: "-", a: expr(5) };
      throw new RuleError(`"${t.v}" isn't expected there`);
    }
    if (t.v === "not") return { t: "un", op: "not", a: expr(2) };
    if (t.v === "yes" || t.v === "true") return { t: "lit", v: true };
    if (t.v === "no" || t.v === "false") return { t: "lit", v: false };
    if (is("(")) {
      const f = Object.hasOwn(FUNCTIONS, t.v) ? FUNCTIONS[t.v]! : null; if (!f) throw new RuleError(`There is no function called "${t.v}"`);
      i++; const a = args(")"); if (a.length < f[0] || a.length > f[1]) throw new RuleError(`"${t.v}" needs ${f[0]} value${f[0] === 1 ? "" : "s"}`);
      return { t: "call", name: t.v, args: a };
    }
    const path = [t.v]; while (is(".")) { i++; const n = toks[i++]; if (n?.k !== "id") throw new RuleError("Expected a column name after the dot"); path.push(n.v); }
    return { t: "ref", path };
  };
  const expr = (min: number): Node => {
    if (++depth > 60) throw new RuleError("This rule is nested too deeply");
    let a = prim();
    for (let t = peek(); t && Object.hasOwn(PREC, t.v) && t.k !== "str" && PREC[t.v]! > min; t = peek()) { i++; a = { t: "bin", op: t.v === "==" ? "=" : t.v, a, b: expr(PREC[t.v]!) }; }
    depth--; return a;
  };
  const out = expr(0);
  if (i < toks.length) throw new RuleError(`"${toks[i]!.v}" isn't expected there`);
  if (cache.size > 5000) cache.clear();
  cache.set(src, out); return out;
}
export function walk(n: Node, f: (n: Node) => void) { f(n); if (n.t === "list") n.items.forEach((x) => walk(x, f)); if (n.t === "un") walk(n.a, f); if (n.t === "bin") { walk(n.a, f); walk(n.b, f); } if (n.t === "call") n.args.forEach((x) => walk(x, f)); }

const nil = (v: unknown) => v === undefined || v === null || v === "";
const own = (o: Record<string, unknown>, k: string) => (Object.hasOwn(o, k) ? o[k] : null);
const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : null);
const DAY = /^\d{4}-\d{2}-\d{2}$/;
export function run(n: Node, s: Scope): unknown {
  switch (n.t) {
    case "lit": return n.v;
    case "list": return n.items.map((x) => run(x, s));
    case "ref": { const v = own(s.values, n.path[0]!); if (n.path.length === 1) return nil(v) ? null : v; return Array.isArray(v) ? v.map((r) => own(r ?? {}, n.path[1]!)) : null; }
    case "un": { const a = run(n.a, s); if (n.op === "-") { const x = num(a); return x === null ? null : -x; } return typeof a === "boolean" ? !a : null; }
    case "bin": {
      const a = run(n.a, s);
      if (n.op === "and") { if (a === false) return false; const b = run(n.b, s); return b === false ? false : a === true && b === true ? true : null; }
      if (n.op === "or") { if (a === true) return true; const b = run(n.b, s); return b === true ? true : a === false && b === false ? false : null; }
      const b = run(n.b, s); if (nil(a) || nil(b)) return null;
      if (n.op === "in") return Array.isArray(b) ? (b.some(nil) && !b.includes(a) ? null : b.includes(a)) : null;
      if (n.op === "=" || n.op === "!=") { const eq = Array.isArray(a) ? a.includes(b) : a === b; return n.op === "=" ? eq : !eq; }
      const dates = typeof a === "string" && typeof b === "string" && DAY.test(a) && DAY.test(b);
      const x = dates ? Date.parse(a) : num(a), y = dates ? Date.parse(b as string) : num(b); if (x === null || y === null) return null;
      switch (n.op) { case "<": return x < y; case ">": return x > y; case "<=": return x <= y; case ">=": return x >= y; case "+": return dates ? null : x + y; case "-": return dates ? null : x - y; case "*": return dates ? null : x * y; case "/": return dates || y === 0 ? null : x / y; }
      return null;
    }
    case "call": {
      const a = (i: number) => run(n.args[i]!, s), done = (k: unknown) => s.tasks.filter((t) => t.key === k && t.done).at(-1);
      switch (n.name) {
        case "sum": { const v = a(0); if (!Array.isArray(v)) return null; return v.some((x) => num(x) === null) ? null : v.reduce((x: number, y) => x + (y as number), 0); }
        case "count": { const v = a(0); return Array.isArray(v) ? v.length : null; }
        case "table": { const t = Object.hasOwn(s.tables, String(a(0))) ? s.tables[String(a(0))]! : null, k = num(a(1)); if (!t || k === null || !t.rows.length) return null; const hit = t.rows.find((r) => r[0] === k); if (hit) return hit[1]; const last = t.rows.reduce((x, y) => (y[0] > x[0] ? y : x)); return k > last[0] && t.step ? last[1] + t.step * (k - last[0]) : null; }
        case "blank": { const v = a(0); return nil(v) || (Array.isArray(v) && !v.length); }
        case "if": { const c = a(0); return c === true ? a(1) : c === false ? a(2) : null; }
        case "min": case "max": { const x = num(a(0)), y = num(a(1)); return x === null || y === null ? null : Math[n.name](x, y); }
        case "round": { const x = num(a(0)); return x === null ? null : Math.round(x); }
        case "today": return s.today;
        case "days": { const x = a(0), y = a(1); return typeof x === "string" && typeof y === "string" && DAY.test(x) && DAY.test(y) ? Math.round((Date.parse(y) - Date.parse(x)) / 864e5) : null; }
        case "accepted": { const k = a(0); return s.docs.some((d) => d.kind === k && d.status === "accepted") ? true : null; }
        case "done": return !!done(a(0));
        case "task": { const v = own(done(a(0))?.data ?? {}, String(a(1))); return nil(v) ? null : v; }
        case "records": { const k = a(0); return s.records.filter((x) => x.kind === k).length; }
        case "record_sum": { const k = a(0), f = String(a(1)); return s.records.filter((x) => x.kind === k).reduce((t, x) => t + (num(own(x.data, f)) ?? 0), 0); }
        case "latest": { const k = a(0), v = own(s.records.filter((x) => x.kind === k).at(-1)?.data ?? {}, String(a(1))); return nil(v) ? null : v; }
        case "items": { const k = a(0); return s.items.filter((x) => x.status === k).length; }
        case "approved_total": return s.items.reduce((t, x) => t + (["approved", "completed", "paid"].includes(x.status) ? x.approved ?? 0 : 0), 0);
        case "final_total": return s.items.reduce((t, x) => t + (x.final_cost ?? 0), 0);
      }
      return null;
    }
  }
}
export const evaluate = (src: string, s: Scope) => run(parse(src), s);
/** For rules: only a definite yes counts. */
export const holds = (src: string | null | undefined, s: Scope) => !src?.trim() || evaluate(src, s) === true;
