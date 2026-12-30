import { describe, expect, it } from "vitest";
import { comfortAssist as cfg, ProgramConfig, programYear } from "../src/domain/program";
import { evaluate, incomeLimit, type Facts } from "../src/domain/eligibility";
import { route, type OrgLoad } from "../src/domain/routing";

const good: Facts = { householdSize: 4, members: [8250000, 0, 0, 0].map((annualIncome) => ({ annualIncome })), utility: "Ohio Edison", county: "Mahoning", propertyType: "single_family", tenure: "own", forSale: false, inForeclosure: false,
  documents: [{ kind: "income", status: "accepted" }, { kind: "utility_bill", status: "accepted" }] };
const failing = (f: Partial<Facts>) => evaluate(cfg, { ...good, ...f }).checks.filter((c) => c.result !== "pass").map((c) => c.key);

describe("eligibility", () => {
  it("uses the published 2026 guidelines", () => { expect(incomeLimit(cfg, 1)).toBe(3990000); expect(incomeLimit(cfg, 4)).toBe(8250000); expect(incomeLimit(cfg, 9)).toBe(15350000); });
  it("passes at exactly 250% and fails a cent over", () => {
    expect(evaluate(cfg, good)).toMatchObject({ allPass: true, fplPct: 250 });
    expect(failing({ members: [8250001, 0, 0, 0].map((annualIncome) => ({ annualIncome })) })).toEqual(["income"]);
  });
  it.each([[{ propertyType: "multi_tenant" }, "property"], [{ forSale: true }, "for_sale"], [{ inForeclosure: true }, "foreclosure"], [{ utility: "AEP Ohio" }, "utility"], [{ tenure: "rent" }, "doc_landlord"], [{ householdSize: 5 }, "income"]])("stops on %o", (f, key) => expect(failing(f as Partial<Facts>)).toEqual([key]));
  it("treats unanswered as unknown, never as a pass", () => expect(evaluate(cfg, { ...good, forSale: null }).allPass).toBe(false));
});
describe("program years", () => {
  it("turn over on June 1", () => { expect(programYear(cfg, "2026-12-30")).toBe(1); expect(programYear(cfg, "2027-05-31")).toBe(1); expect(programYear(cfg, "2027-06-01")).toBe(2); expect(programYear(cfg, "2029-07-01")).toBe(3); });
  it("ships valid rules", () => expect(ProgramConfig.parse(cfg)).toEqual(cfg));
});
describe("routing", () => {
  const o = (id: string, open: number, x: Partial<OrgLoad> = {}): OrgLoad => ({ id, name: id, counties: ["Lucas", "Wood"], capacity: 10, active: true, accepting: true, open, ...x });
  it("picks the least loaded organization in the county", () => { expect(route(cfg, "Lucas", [o("a", 5), o("b", 2), o("c", 0, { counties: ["Lake"] })]).org?.id).toBe("b"); });
  it("skips full, paused and inactive ones", () => { expect(route(cfg, "Lucas", [o("a", 10), o("b", 0, { accepting: false }), o("c", 0, { active: false })]).org).toBeNull(); });
  it("holds reserved places for preference counties", () => { const c = { ...cfg, preferredReservePct: 50 }; expect(route(c, "Wood", [o("a", 5)]).org).toBeNull(); expect(route(c, "Lucas", [o("a", 5)]).org?.id).toBe("a"); });
});
