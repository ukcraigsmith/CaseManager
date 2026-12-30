import { describe, expect, test } from "vitest";
import { CaseConfig, Role, problems } from "../src/domain/config";
import { clean, missing, offers, periodOf, route, runChecks, uniqueKey } from "../src/domain/engine";
import { RuleError, evaluate, holds, parse, type Scope } from "../src/domain/expr";
import { TEMPLATES } from "../src/templates";
import { ROLES } from "../src/templates/common";

const scope = (values: Record<string, unknown> = {}, more: Partial<Scope> = {}): Scope => ({ values, tables: {}, today: "2026-12-30", docs: [], tasks: [], records: [], items: [], ...more });
const of = (key: string) => { const t = TEMPLATES.find((t) => t.key === key)!; return { cfg: CaseConfig.parse(t.config), roles: [ROLES.admin, ...t.roles].map((r) => Role.parse(r)) }; };
const change = (key: string, f: (c: CaseConfig) => void) => { const { cfg, roles } = of(key); f(cfg); return problems(cfg, roles).map((p) => `${p.where}: ${p.message}`); };
const full = (cfg: CaseConfig, v: Record<string, unknown>) => scope(v, { tables: Object.fromEntries(cfg.tables.map((t) => [t.key, t])) });

describe("rule language", () => {
  const s = scope({ a: 2, b: null, yes_no: true, pick: "Rent", many: ["Rent", "Food"], born: "2000-01-31", people: [{ pay: 100 }, { pay: 250 }], gap: [{ pay: 100 }, { pay: null }] }, {
    tables: { t: { rows: [[1, 100], [2, 150]], step: 50 } }, tasks: [{ key: "x", done: true, data: { r: "Fail" } }, { key: "x", done: true, data: { r: "Pass" } }, { key: "y", done: false, data: {} }], docs: [{ kind: "id", status: "accepted" }, { kind: "bill", status: "pending" }],
    records: [{ kind: "v", data: { h: 1.5 } }, { kind: "v", data: { h: 2 } }], items: [{ status: "approved", estimate: 5, approved: 4, final_cost: null }, { status: "paid", estimate: 9, approved: 9, final_cost: 8 }] });
  test.each([
    ["1 + 2 * 3", 7], ["(1 + 2) * 3", 9], ["10 - 2 - 3", 5], ["-a + 5", 3], ["8 / 0", null], ["a = 2 and pick = 'Rent'", true], ["not a = 3", true], ["a > 1 or b > 1", true], ["a > 5 and b > 1", false], ["a > 1 and b > 1", null], ["b = 1", null], ["not b = 1", null],
    ["pick in ['Rent', 'Food']", true], ["many = 'Food'", true], ["many != 'Fuel'", true], ["yes_no = yes", true], ["sum(people.pay)", 350], ["sum(gap.pay)", null], ["count(people)", 2], ["table('t', 2)", 150], ["table('t', 4)", 250], ["table('t', 0)", null],
    ["blank(b)", true], ["blank(a)", false], ["if(a = 2, 10, 20)", 10], ["min(3, a)", 2], ["days(born, today())", 9830], ["born < today()", true], ["accepted('id')", true], ["accepted('bill')", null], ["task('x', 'r')", "Pass"], ["done('y')", false], ["records('v')", 2], ["record_sum('v', 'h')", 3.5], ["latest('v', 'h')", 2], ["items('approved')", 1], ["approved_total()", 13], ["final_total()", 8],
    ["constructor", null], ["people.__proto__", [null, null]],
  ])("%s", (src, want) => expect(evaluate(src, s)).toEqual(want));
  test.each(["", "1 +", "foo(1)", "a b", "sum()", "constructor(1)", "a = = 2", "a; b", "(".repeat(80), "a.b(1)", "`x`"])("refuses %s", (src) => expect(() => parse(src)).toThrow(RuleError));
  test("only a definite yes counts", () => { expect(holds("b = 1", s)).toBe(false); expect(holds("", s)).toBe(true); });
});

describe("templates", () => {
  test.each(TEMPLATES.map((t) => t.key))("%s can be published as it is", (key) => { const { cfg, roles } = of(key); expect(problems(cfg, roles)).toEqual([]); });
  test("home repair decides income at 250% of the guideline", () => {
    const { cfg } = of("home_repair"), at = (income: number, size = 2) => runChecks(cfg, full(cfg, { size, household: [{ income }, { income: 0 }] })).find((c) => c.key === "income")!;
    expect(at(5_410_000).result).toBe("pass"); expect(at(5_410_001).result).toBe("fail"); expect(at(5_410_000).explain).toContain("250%, or $54,100");
    expect(runChecks(cfg, full(cfg, {})).every((c) => c.result === "unknown")).toBe(true);
  });
  test("a renter needs a landlord and their agreement", () => { const { cfg } = of("home_repair"), home = cfg.sections[1]!.fields; expect(missing(home, full(cfg, { tenure: "Rent" }))).toContain("Landlord's name and phone"); expect(missing(home, full(cfg, { tenure: "Own" }))).not.toContain("Landlord's name and phone"); });
  test("workforce needs 180 days in the job, and a supervisor can make an exception", () => {
    const { cfg } = of("workforce"), at = (role: string, start: string) => offers(cfg, "placed", role, scope({}, { records: [{ kind: "job", data: { start } }] })).find((o) => o.action.key === "complete")!;
    expect(at("caseworker", "2026-07-03").blocked).toEqual([]); expect(at("caseworker", "2026-07-04")).toMatchObject({ exception: false, blocked: [expect.stringContaining("180 days")] }); expect(at("supervisor", "2026-07-04").exception).toBe(true); expect(offers(cfg, "placed", "viewer", scope())).toEqual([]);
  });
});

describe("configuration checks", () => {
  test.each<[string, (c: CaseConfig) => void, string]>([
    ["a rule about a missing question", (c) => { c.checks[0]!.rule = "nope = 1"; }, 'no question called "nope"'], ["a broken rule", (c) => { c.checks[0]!.rule = "size >"; }, "stops too early"], ["an empty rule", (c) => { c.checks[0]!.rule = " "; }, "rule is empty"],
    ["a rule on a protected answer", (c) => { c.checks[0]!.rule = 'utility_account = "1"'; }, "is protected"], ["a missing step", (c) => { c.actions[0]!.to = "gone"; }, 'no step called "gone"'], ["a dead end", (c) => { c.stages.push({ key: "limbo", label: "Limbo", kind: "open", targetDays: null }); c.actions[1]!.to = "limbo"; }, 'stuck at "Limbo"'],
    ["a step nothing leads to", (c) => { c.actions = c.actions.filter((a) => a.key !== "defer"); }, 'Nothing leads to "Deferred"'], ["an unknown role", (c) => { c.actions[0]!.roles = ["ghost"]; }, 'no role called "ghost"'], ["a read-only role acting", (c) => { c.actions[0]!.roles.push("viewer"); }, "is read-only"], ["a contractor paying", (c) => { c.actions.find((a) => a.key === "pay")!.roles.push("contractor"); }, "only sees assigned cases"],
    ["two questions with one name", (c) => { c.sections[1]!.fields.push(c.sections[0]!.fields[0]!); }, "used twice"], ["money without costs", (c) => { c.costs = null; }, "costs are off"], ["a pick-one with nothing to pick", (c) => { c.sections[0]!.fields[4]!.options = []; }, "needs options"], ["overlapping periods", (c) => { c.costs!.periods[1]!.start = "2027-01-01"; }, "overlaps"],
    ["a portal with no submit", (c) => { c.actions[0]!.portal = false; }, "Choose the action applicants use"], ["a title hidden from contractors", (c) => { c.sections[0]!.sharedWithAssigned = false; }, "names the case"],
  ])("catches %s", (_, f, want) => expect(change("home_repair", f).join("\n")).toContain(want));
});

describe("engine", () => {
  const { cfg } = of("home_repair");
  test("answers are checked by type", () => {
    const f = cfg.sections.flatMap((s) => s.fields), err = (v: Record<string, unknown>) => clean(f, v).error;
    expect(err({ first_name: " Ann ", size: 2, for_sale: false })).toBeUndefined(); expect(clean(f, { first_name: " Ann " }).values.first_name).toBe("Ann");
    for (const bad of [{ size: "2" }, { for_sale: "no" }, { county: "Kent" }, { email: "x" }, { nope: 1 }, { household: [{ name: "A" }] }, { household: "x" }]) expect(err(bad), JSON.stringify(bad)).toBeTruthy();
    expect(clean([{ key: "d", label: "D", type: "date", options: [], columns: [] }], { d: "2027-02-30" }).error).toBeTruthy();
  });
  test("one address written two ways is one home", () => { const k = (address: string) => uniqueKey(cfg, { address, zip: "44109" }); expect(k("12 Elm Street, Unit 4")).toBe(k("12 elm st. #4")); expect(k("12 Elm St")).not.toBe(k("14 Elm St")); expect(uniqueKey(cfg, { address: "12 Elm" })).toBeNull(); });
  test("routing", () => {
    const o = (name: string, open: number, more = {}) => ({ id: name, name, serves: ["Lucas"], capacity: 10, active: true, accepting: true, open, ...more }), s = scope({ county: "Lucas" });
    expect(route(cfg, s, [o("A", 5), o("B", 2)]).org?.name).toBe("B"); expect(route(cfg, s, [o("A", 10)]).org).toBeNull(); expect(route(cfg, s, [o("A", 0, { accepting: false })]).org).toBeNull(); expect(route(cfg, scope({ county: "Wood" }), [o("A", 0)]).org).toBeNull();
    const held = { ...cfg, routing: { ...cfg.routing!, reservePct: 50 } }, both = (county: string) => route(held, scope({ county }), [o("A", 5, { serves: ["Lucas", "Wood"] })]).org; expect(both("Lucas")).toBeTruthy(); expect(both("Wood")).toBeNull();
  });
  test("funding periods", () => { expect(periodOf(cfg, "2027-05-31")).toBe(0); expect(periodOf(cfg, "2027-06-01")).toBe(1); expect(periodOf(cfg, "2031-01-01")).toBe(2); });
});
