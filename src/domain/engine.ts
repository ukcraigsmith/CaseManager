import { RESUME, allFields, stageOf, type Action, type CaseConfig, type Field } from "./config";
import { evaluate, holds, type Scope } from "./expr";

export type Values = Record<string, unknown>;
const empty = (v: unknown) => v === undefined || v === null || v === "" || (Array.isArray(v) && !v.length);
const DAY = /^\d{4}-\d{2}-\d{2}$/;

/** Checks and tidies answers to a set of questions. Unknown keys are refused, so nothing outside the form is stored. */
export function clean(fields: Pick<Field, "key" | "label" | "type" | "options" | "columns">[], input: Values): { values: Values; error?: string } {
  const values: Values = {};
  const one = (f: { label: string; type: string; options: string[] }, v: unknown): unknown => {
    if (empty(v)) return null;
    const bad = (m: string) => { throw new Error(`${f.label}: ${m}`); };
    switch (f.type) {
      case "number": return typeof v === "number" && Number.isFinite(v) && Math.abs(v) < 1e12 ? v : bad("enter a number");
      case "money": return Number.isSafeInteger(v) && (v as number) >= 0 && (v as number) < 1e13 ? v : bad("enter an amount");
      case "yesno": return typeof v === "boolean" ? v : bad("choose yes or no");
      case "date": return typeof v === "string" && DAY.test(v) && !Number.isNaN(Date.parse(v)) && new Date(v).toISOString().startsWith(v) ? v : bad("enter a date");
      case "choice": return typeof v === "string" && f.options.includes(v) ? v : bad("choose from the list");
      case "multichoice": return Array.isArray(v) && v.every((x) => f.options.includes(x)) ? [...new Set(v)] : bad("choose from the list");
      case "email": return typeof v === "string" && v.length < 255 && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v.trim()) ? v.trim() : bad("enter an email address");
      default: { if (typeof v !== "string") return bad("enter text"); const s = v.trim(); return s.length > (f.type === "longtext" ? 10000 : 500) ? bad("this is too long") : s || null; }
    }
  };
  try {
    for (const [k, v] of Object.entries(input)) {
      const f = fields.find((f) => f.key === k); if (!f) throw new Error(`There is no question called "${k}"`);
      if (f.type !== "list") { values[k] = one(f, v); continue; }
      if (empty(v)) { values[k] = null; continue; }
      if (!Array.isArray(v) || v.length > 200) throw new Error(`${f.label}: enter up to 200 rows`);
      values[k] = v.map((row: Values, i) => Object.fromEntries(f.columns.map((c) => { const x = one({ ...c, label: `${f.label}, row ${i + 1}, ${c.label}` }, row?.[c.key]); if (c.required && empty(x)) throw new Error(`${f.label}, row ${i + 1}: ${c.label} is needed`); return [c.key, x]; })));
    }
  } catch (e) { return { values, error: (e as Error).message }; }
  return { values };
}
export const shown = (f: Pick<Field, "showIf">, s: Scope) => holds(f.showIf, s);
/** Questions that must be answered and aren't. Hidden ones don't count. */
export const missing = (fields: Field[], s: Scope) => fields.filter((f) => f.required && shown(f, s) && empty(s.values[f.key])).map((f) => f.label);
export const requiredDocs = (c: CaseConfig, s: Scope) => c.documents.filter((d) => d.requiredIf.trim() && holds(d.requiredIf, s));

export interface CheckResult { key: string; label: string; result: "pass" | "fail" | "unknown"; explain: string }
const fill = (text: string, s: Scope) => text.replace(/\{([^}]+)\}/g, (_, src: string) => {
  const money = src.startsWith("$"); let v: unknown = null; try { v = evaluate(money ? src.slice(1) : src, s); } catch { /* shown as not known */ }
  return v === null ? "not known" : typeof v === "boolean" ? (v ? "yes" : "no") : typeof v === "number" ? (money ? "$" + Math.round(v / 100).toLocaleString("en-US") : (Math.round(v * 10) / 10).toLocaleString("en-US")) : String(v);
});
export function runChecks(c: CaseConfig, s: Scope): CheckResult[] {
  const rules: CheckResult[] = c.checks.map((k) => { const v = evaluate(k.rule, s); return { key: k.key, label: k.label, result: v === true ? "pass" : v === false ? "fail" : "unknown", explain: fill(k.explain, s) }; });
  const docs: CheckResult[] = requiredDocs(c, s).map((d) => { const mine = s.docs.filter((x) => x.kind === d.key), ok = mine.some((x) => x.status === "accepted"); return { key: "doc_" + d.key, label: d.label, result: ok ? "pass" : "unknown", explain: ok ? "Accepted" : mine.some((x) => x.status === "pending") ? "Uploaded, waiting for review" : mine.length ? "Rejected, needs a new copy" : "Not uploaded" }; });
  return [...rules, ...docs];
}
export interface Offer { action: Action; blocked: string[]; exception: boolean }
/** What this role can do to the case now, and what is in the way. A blocked action with exception=true can go ahead with a reason. */
export function offers(c: CaseConfig, stage: string, role: string, s: Scope, applicant = false): Offer[] {
  return c.actions.filter((a) => a.from.includes(stage) && (applicant ? a.portal : a.roles.includes(role))).map((action) => {
    const blocked: string[] = [], hard: string[] = [];
    if (action.needsAnswers) {
      const m = c.sections.filter((x) => !applicant || x.portal).flatMap((x) => missing(x.fields, s));
      const d = requiredDocs(c, s).filter((d) => (!applicant || d.portal) && !s.docs.some((x) => x.kind === d.key && x.status !== "rejected")).map((d) => d.label);
      if (m.length + d.length) hard.push("Still needed: " + [...m, ...d].join(", "));
    }
    if (action.needsChecks) { const bad = runChecks(c, s).filter((x) => x.result !== "pass"); if (bad.length) blocked.push("Not passed yet: " + bad.map((x) => x.label).join(", ")); }
    if (!holds(action.when, s)) blocked.push(action.whenHelp || "This isn't available yet");
    return { action, blocked: [...hard, ...blocked], exception: !hard.length && blocked.length > 0 && action.exceptionRoles.includes(role) };
  });
}
export const target = (a: Action, resume: string | null) => (a.to === RESUME ? resume : a.to);
export function namesOf(c: CaseConfig, v: Values) {
  const join = (ks: string[], sep: string) => ks.map((k) => v[k]).filter((x) => !empty(x)).map(String).join(sep);
  const person = c.title.every((k) => /name/i.test(k));
  return { title: join(c.title, person ? " " : ", ") || "Untitled", subtitle: join(c.subtitle, ", ") };
}
const SHORT: Record<string, string> = { street: "st", avenue: "ave", road: "rd", drive: "dr", lane: "ln", boulevard: "blvd", court: "ct", place: "pl", north: "n", south: "s", east: "e", west: "w", apartment: "apt", unit: "apt" };
/** The same answers written differently ("12 Elm Street", "12 elm st.") give the same key. Null until every part is answered. */
export function uniqueKey(c: CaseConfig, v: Values): string | null {
  if (!c.unique.length || c.unique.some((k) => empty(v[k]))) return null;
  return c.unique.map((k) => String(v[k]).toLowerCase().replace(/#/g, " apt ").replace(/[^\p{L}\p{N} ]/gu, " ").split(/\s+/).filter(Boolean).map((w) => (Object.hasOwn(SHORT, w) ? SHORT[w] : w)).join(" ")).join("|");
}
export interface OrgLoad { id: string; name: string; serves: string[]; capacity: number; active: boolean; accepting: boolean; open: number }
/** Area served, then free places, then the least loaded. No match returns null and an administrator assigns it. */
export function route(c: CaseConfig, s: Scope, orgs: OrgLoad[]): { org: OrgLoad | null; reason: string } {
  const r = c.routing; if (!r) return { org: null, reason: "Routing is off" };
  const area = s.values[r.field]; if (empty(area)) return { org: null, reason: "The question it's routed by isn't answered" };
  const serving = orgs.filter((o) => o.active && o.accepting && o.serves.includes(String(area)));
  if (!serving.length) return { org: null, reason: `No organization taking new work serves ${area}` };
  const share = r.priority.trim() && holds(r.priority, s) ? 1 : 1 - r.reservePct / 100;
  const free = serving.filter((o) => o.open < Math.floor(o.capacity * share)).sort((a, b) => a.open / a.capacity - b.open / b.capacity || a.name.localeCompare(b.name));
  return free[0] ? { org: free[0], reason: `Serves ${area}, ${free[0].open} of ${free[0].capacity} places in use` } : { org: null, reason: `Every organization serving ${area} is full` };
}
export const periodOf = (c: CaseConfig, day: string) => { const p = c.costs?.periods ?? []; const i = p.findIndex((x) => day <= x.end); return i < 0 ? Math.max(0, p.length - 1) : i; };
export const finished = (c: CaseConfig, stage: string) => ["done", "closed"].includes(stageOf(c, stage)?.kind ?? "open");
export { allFields };
