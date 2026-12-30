import { z } from "zod";
import { FUNCTIONS, parse, walk, type Node } from "./expr";

const key = z.string().regex(/^[a-zA-Z][a-zA-Z0-9_]{0,39}$/, "Use letters, numbers and underscores, starting with a letter");
const label = z.string().trim().min(1, "Needs a name").max(200);
const help = z.string().max(500).default("");
const rule = z.string().max(2000).default("");
const roles = z.array(z.string()).default([]);
const cents = z.number().int().nonnegative();

export const FIELD_TYPES = { text: "Short text", longtext: "Long text", number: "Number", money: "Money", date: "Date", yesno: "Yes or no", choice: "Pick one", multichoice: "Pick several", email: "Email", phone: "Phone", list: "List of rows" } as const;
export type FieldType = keyof typeof FIELD_TYPES;
const types = Object.keys(FIELD_TYPES) as [FieldType, ...FieldType[]];
const Column = z.object({ key, label, type: z.enum(types).exclude(["list", "multichoice", "longtext"]), required: z.boolean().default(false), options: z.array(z.string().trim().min(1).max(200)).max(300).default([]) });
export const Field = z.object({ key, label, type: z.enum(types), help, required: z.boolean().default(false), options: z.array(z.string().trim().min(1).max(200)).max(300).default([]), showIf: rule, encrypted: z.boolean().default(false), columns: z.array(Column).max(12).default([]) });
export type Field = z.infer<typeof Field>;

export const CaseConfig = z.object({
  name: label, description: help, prefix: z.string().regex(/^[A-Z]{1,6}$/, "Use one to six capital letters"), one: label, many: label,
  title: z.array(key).min(1, "Choose what names a case").max(4), subtitle: z.array(key).max(4).default([]), listFields: z.array(key).max(4).default([]),
  /** Two open or finished cases can't share the same answers to these questions. */
  unique: z.array(key).max(6).default([]),
  createRoles: roles,
  sections: z.array(z.object({ key, label, help, fields: z.array(Field).max(100), editRoles: roles, editStages: z.array(key).default([]), portal: z.boolean().default(false), sharedWithAssigned: z.boolean().default(false) })).min(1).max(30),
  documents: z.array(z.object({ key, label, help, requiredIf: rule, portal: z.boolean().default(true) })).max(50).default([]),
  documentRoles: roles,
  tables: z.array(z.object({ key, label, rows: z.array(z.tuple([z.number(), z.number()])).max(500), step: z.number().default(0), money: z.boolean().default(false) })).max(20).default([]),
  checks: z.array(z.object({ key, label, rule: z.string().max(2000), explain: help })).max(60).default([]),
  stages: z.array(z.object({ key, label, targetDays: z.number().int().positive().nullable().default(null), kind: z.enum(["open", "waiting", "done", "closed"]).default("open") })).min(2).max(40),
  actions: z.array(z.object({
    key, label, from: z.array(key).min(1, "Choose the steps it can be used from"), to: z.string(), roles, portal: z.boolean().default(false),
    needsAnswers: z.boolean().default(false), needsChecks: z.boolean().default(false), when: rule, whenHelp: help, exceptionRoles: roles,
    ask: z.array(Field).max(20).default([]), tone: z.enum(["main", "other", "danger"]).default("main"), notSameAs: z.string().default(""), signal: z.string().max(60).default(""),
    money: z.enum(["none", "release", "pay"]).default("none"),
  })).max(100),
  tasks: z.array(z.object({ key, label, stages: z.array(key).min(1), assignRoles: roles, manageRoles: roles, fields: z.array(Field).max(40), dueDays: z.number().int().positive().nullable().default(null), addsItems: z.boolean().default(false),
    /** Can be offered to volunteers, who pick it up themselves. Whoever only sees assigned cases loses sight of the case once it's done. */
    volunteers: z.boolean().default(false) })).max(40).default([]),
  /** Logs that grow over the life of a case: visit notes, goals, placements. */
  records: z.array(z.object({ key, one: label, many: label, help, fields: z.array(Field).min(1).max(40), editRoles: roles, stages: z.array(key).default([]), sharedWithAssigned: z.boolean().default(false) })).max(20).default([]),
  costs: z.object({
    one: label, many: label, catalog: z.array(z.object({ code: z.string().min(1).max(40), label, category: z.string().trim().min(1).max(80), limit: cents.positive().nullable() })).max(200), caseLimit: cents.positive().nullable(),
    addStages: z.array(key), approveStages: z.array(key), completeStages: z.array(key), addRoles: roles, approveRoles: roles, completeRoles: roles, overLimitRoles: roles, secondPerson: z.boolean().default(true),
    fund: z.string(), budget: cents, overheadBudget: cents.default(0), periods: z.array(z.object({ label, start: z.string().regex(/^\d{4}-\d{2}-\d{2}$/), end: z.string().regex(/^\d{4}-\d{2}-\d{2}$/), target: z.number().int().nonnegative() })).min(1).max(20),
  }).nullable().default(null),
  routing: z.object({ field: key, priority: rule, reservePct: z.number().min(0).max(100).default(0) }).nullable().default(null),
  portal: z.object({ heading: label, intro: z.string().max(2000).default(""), submit: key, done: z.string().max(1000).default(""), certify: z.string().max(1000).default(""), linkDays: z.number().int().min(1).max(365).default(60) }).nullable().default(null),
});
export type CaseConfig = z.infer<typeof CaseConfig>;
/** What a template author writes; the defaults above fill in the rest. */
export type CaseConfigInput = z.input<typeof CaseConfig>;
export type Stage = CaseConfig["stages"][number];
export type Action = CaseConfig["actions"][number];

export const Role = z.object({ key, label, /** all: every case in the workspace. org: their organization's. assigned: only cases with a task of theirs. */ scope: z.enum(["all", "org", "assigned"]), admin: z.boolean().default(false), readOnly: z.boolean().default(false), managesPeople: z.boolean().default(false),
  /** volunteer: takes shifts and requests. coordinator: runs shifts, hours and the volunteer list. */
  volunteering: z.enum(["none", "volunteer", "coordinator"]).default("none") });
export type Role = z.infer<typeof Role>;
export const RESUME = "@resume";

export const allFields = (c: CaseConfig) => c.sections.flatMap((s) => s.fields);
export const fieldOf = (c: CaseConfig, k: string) => allFields(c).find((f) => f.key === k);
export const stageOf = (c: CaseConfig, k: string) => c.stages.find((s) => s.key === k);

export interface Problem { where: string; message: string }
/** Everything that would make a configuration misbehave, in words an administrator can act on. */
export function problems(c: CaseConfig, workspaceRoles: Role[]): Problem[] {
  const roleKeys = workspaceRoles.map((r) => r.key);
  const out: Problem[] = [], say = (where: string, message: string) => out.push({ where, message });
  const dup = (where: string, ks: string[]) => { for (const k of new Set(ks.filter((k, i) => ks.indexOf(k) !== i))) say(where, `"${k}" is used twice`); };
  const fields = allFields(c), fk = new Set(fields.map((f) => f.key)), sk = new Set(c.stages.map((s) => s.key)), tk = new Map(c.tasks.map((t) => [t.key, t])), dk = new Set(c.documents.map((d) => d.key)), tb = new Set(c.tables.map((t) => t.key));
  const reserved = new Set([...Object.keys(FUNCTIONS), "and", "or", "not", "in", "yes", "no", "true", "false"]);
  dup("Forms", c.sections.map((s) => s.key)); dup("Forms", fields.map((f) => f.key)); dup("Steps", c.stages.map((s) => s.key)); dup("Actions", c.actions.map((a) => a.key)); dup("Tasks", c.tasks.map((t) => t.key)); dup("Logs", c.records.map((r) => r.key)); dup("Documents", c.documents.map((d) => d.key)); dup("Rules", c.checks.map((x) => x.key)); dup("Lookup tables", c.tables.map((t) => t.key));
  if (c.costs) dup("Costs", c.costs.catalog.map((i) => i.code));
  const text = (n?: Node) => (n?.t === "lit" ? String(n.v) : null);
  const check = (where: string, src: string, extra: string[] = []) => {
    if (!src.trim()) return;
    let n: Node; try { n = parse(src); } catch (e) { return say(where, (e as Error).message); }
    walk(n, (x) => {
      if (x.t === "ref") {
        const f = fieldOf(c, x.path[0]!);
        if (!f && !extra.includes(x.path[0]!)) say(where, `There is no question called "${x.path[0]}"`);
        else if (x.path.length > 1 && (f?.type !== "list" || !f.columns.some((k) => k.key === x.path[1]))) say(where, `"${x.path.join(".")}" isn't a column in a list`);
        else if (f?.encrypted) say(where, `"${f.label}" is protected, so rules can't use it`);
      }
      if (x.t !== "call") return;
      const a = text(x.args[0]);
      if (x.name === "table" && !tb.has(a ?? "")) say(where, `There is no lookup table called "${a}"`);
      if (x.name === "accepted" && !dk.has(a ?? "")) say(where, `There is no document called "${a}"`);
      if ((x.name === "done" || x.name === "task") && !tk.has(a ?? "")) say(where, `There is no task called "${a}"`);
      if (x.name === "task" && tk.has(a ?? "") && !tk.get(a!)!.fields.some((f) => f.key === text(x.args[1]))) say(where, `The task "${a}" has no question called "${text(x.args[1])}"`);
      if (["records", "record_sum", "latest"].includes(x.name)) { const r = c.records.find((r) => r.key === a); if (!r) say(where, `There is no log called "${a}"`); else if (x.args[1] && !r.fields.some((f) => f.key === text(x.args[1]))) say(where, `The log "${a}" has no question called "${text(x.args[1])}"`); }
      if (x.name === "items" && !["proposed", "approved", "declined", "completed", "paid"].includes(a ?? "")) say(where, `"${a}" isn't a cost status`);
    });
  };
  const wantStages = (where: string, ks: string[]) => { for (const k of ks) if (!sk.has(k)) say(where, `There is no step called "${k}"`); };
  const wantRoles = (where: string, ks: string[], some = false) => { for (const k of ks) if (!roleKeys.includes(k)) say(where, `There is no role called "${k}"`); if (some && !ks.length) say(where, "Choose at least one role"); };
  const oneField = (where: string, f: { key: string; label: string; type: string; options: string[] }) => { if (reserved.has(f.key)) say(where, `"${f.key}" can't be used as a question's short name`); if (["choice", "multichoice"].includes(f.type) && !f.options.length) say(where, `"${f.label}" needs options to pick from`); };
  const checkFields = (where: string, fs: Field[], extra: string[] = []) => { for (const f of fs) { oneField(where, f); check(`${where}, ${f.label}`, f.showIf, extra); if (f.type === "list") { if (!f.columns.length) say(where, `"${f.label}" needs at least one column`); dup(`${where}, ${f.label}`, f.columns.map((x) => x.key)); f.columns.forEach((x) => oneField(`${where}, ${f.label}`, x)); } if (f.encrypted && f.type !== "text") say(where, `"${f.label}" can only be protected if it's short text`); } };
  for (const k of [...c.title, ...c.subtitle, ...c.listFields, ...c.unique]) { const f = fieldOf(c, k); if (!f) say("Basics", `There is no question called "${k}"`); else if (f.encrypted || f.type === "list") say("Basics", `"${f.label}" can't be shown in lists`); else { const s = c.sections.find((s) => s.fields.includes(f))!; if (!s.sharedWithAssigned && (c.title.includes(k) || c.subtitle.includes(k)) ) say("Basics", `"${f.label}" names the case, so its form "${s.label}" must be visible to people who only see assigned cases`); } }
  wantRoles("Basics", c.createRoles, true); wantRoles("Documents", c.documentRoles, c.documents.length > 0);
  for (const s of c.sections) { checkFields(s.label, s.fields); wantStages(s.label, s.editStages); wantRoles(s.label, s.editRoles); }
  for (const d of c.documents) check(`Document ${d.label}`, d.requiredIf);
  for (const x of c.checks) { if (!x.rule.trim()) say(`Rule ${x.label}`, "The rule is empty"); check(`Rule ${x.label}`, x.rule); }
  for (const a of c.actions) { const w = `Action ${a.label}`; wantStages(w, a.from); if (a.to !== RESUME) wantStages(w, [a.to]); wantRoles(w, a.roles, !a.portal); wantRoles(w, a.exceptionRoles); check(w, a.when); dup(w, a.ask.map((f) => f.key)); checkFields(w, a.ask, a.ask.map((f) => f.key)); if (a.when.trim() && !a.whenHelp.trim()) say(w, "Say what has to happen first, so people know why the action isn't available"); if (a.notSameAs && !c.actions.some((b) => b.key === a.notSameAs)) say(w, `There is no action called "${a.notSameAs}"`); if (a.money !== "none" && !c.costs) say(w, "It moves money, but costs are off"); }
  for (const t of c.tasks) { const w = `Task ${t.label}`; wantStages(w, t.stages); wantRoles(w, t.assignRoles, true); wantRoles(w, t.manageRoles, true); dup(w, t.fields.map((f) => f.key)); checkFields(w, t.fields, t.fields.map((f) => f.key)); if (t.addsItems && !c.costs) say(w, "It lists costs, but costs are off"); if (t.volunteers && !workspaceRoles.some((r) => r.volunteering === "volunteer" && t.assignRoles.includes(r.key))) say(w, "It's offered to volunteers, so let a volunteer role do it"); }
  for (const r of c.records) { const w = `Log ${r.many}`; wantStages(w, r.stages); wantRoles(w, r.editRoles, true); dup(w, r.fields.map((f) => f.key)); checkFields(w, r.fields, r.fields.map((f) => f.key)); if (r.fields.some((f) => f.encrypted)) say(w, "Protected questions belong in a form, not a log"); }
  if (c.costs) { const k = c.costs; wantStages("Costs", [...k.addStages, ...k.approveStages, ...k.completeStages]); wantRoles("Costs", k.addRoles); wantRoles("Costs", k.approveRoles, true); wantRoles("Costs", k.completeRoles, true); wantRoles("Costs", k.overLimitRoles); if (!k.catalog.length) say("Costs", "Add at least one cost item"); k.periods.forEach((p, i) => { if (p.end < p.start) say("Costs", `${p.label} ends before it starts`); if (i && p.start <= k.periods[i - 1]!.end) say("Costs", `${p.label} overlaps ${k.periods[i - 1]!.label}`); }); }
  if (c.routing) { const f = fieldOf(c, c.routing.field); if (!f || !["text", "choice"].includes(f.type)) say("Routing", "Choose a short text or pick-one question to route by"); check("Routing", c.routing.priority); }
  if (c.portal) { const a = c.actions.find((a) => a.key === c.portal!.submit); if (!a?.portal) say("Applicant portal", "Choose the action applicants use to submit, and allow applicants to use it"); else if (!a.from.includes(c.stages[0]!.key)) say("Applicant portal", `Applicants submit from the first step, "${c.stages[0]!.label}"`); if (!c.sections.some((s) => s.portal)) say("Applicant portal", "Show at least one form to applicants"); }
  // Roles that only see assigned cases can't read money, and read-only roles can't act.
  const narrow = (where: string, ks: string[], money: boolean) => { for (const k of ks) { const r = workspaceRoles.find((r) => r.key === k); if (r?.readOnly) say(where, `"${r.label}" is read-only`); else if (money && r?.scope === "assigned") say(where, `"${r.label}" only sees assigned cases, so it can't approve or pay money`); } };
  for (const a of c.actions) narrow(`Action ${a.label}`, [...a.roles, ...a.exceptionRoles], a.money !== "none");
  if (c.costs) narrow("Costs", [...c.costs.approveRoles, ...c.costs.overLimitRoles], true);
  // Steps nobody can reach, or that nobody can leave.
  const reach = new Set([c.stages[0]!.key]); for (let grew = true; grew; ) { grew = false; for (const a of c.actions) if (a.to !== RESUME && !reach.has(a.to) && a.from.some((f) => reach.has(f))) { reach.add(a.to); grew = true; } }
  for (const s of c.stages) { if (!reach.has(s.key)) say("Steps", `Nothing leads to "${s.label}"`); if (["open", "waiting"].includes(s.kind) && !c.actions.some((a) => a.from.includes(s.key))) say("Steps", `Cases get stuck at "${s.label}": no action leaves it`); }
  if (["done", "closed"].includes(c.stages[0]!.kind)) say("Steps", "The first step can't be a finished one");
  if (!c.stages.some((s) => s.kind === "done")) say("Steps", "Mark at least one step as finished");
  return out;
}
