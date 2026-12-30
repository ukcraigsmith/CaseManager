import type { ProgramConfig } from "./program";

export interface Facts {
  householdSize: number | null;
  members: { annualIncome: number }[];
  utility: string | null;
  county: string;
  propertyType: string | null;
  tenure: string | null;
  forSale: boolean | null;
  inForeclosure: boolean | null;
  documents: { kind: string; status: string }[];
}
export type Result = "pass" | "fail" | "unknown";
export interface Check { key: string; label: string; result: Result; detail: string }

const money = (c: number) => "$" + Math.round(c / 100).toLocaleString("en-US");

export const guideline = (cfg: ProgramConfig, size: number) => cfg.income.base + cfg.income.perPerson * (size - 1);
export const incomeLimit = (cfg: ProgramConfig, size: number) => Math.floor((guideline(cfg, size) * cfg.income.maxPct) / 100);

export function requiredDocuments(cfg: ProgramConfig, tenure: string | null) {
  return cfg.documents.filter((d) => d.requiredFor === "everyone" || (d.requiredFor === "renters" && tenure === "rent"));
}

/** Checks the program's rules against what is on file. It informs the decision; a person makes it. */
export function evaluate(cfg: ProgramConfig, f: Facts): { checks: Check[]; fplPct: number | null; allPass: boolean } {
  const checks: Check[] = [];
  const add = (key: string, label: string, result: Result, detail: string) => checks.push({ key, label, result, detail });
  let fplPct: number | null = null;

  if (!f.householdSize || f.members.length !== f.householdSize) {
    add("income", "Household income", "unknown", f.householdSize ? `${f.members.length} of ${f.householdSize} household members listed` : "Household size not given");
  } else {
    const total = f.members.reduce((s, m) => s + m.annualIncome, 0);
    const limit = incomeLimit(cfg, f.householdSize);
    fplPct = Math.round((total / guideline(cfg, f.householdSize)) * 1000) / 10;
    add("income", "Household income", total <= limit ? "pass" : "fail",
      `${money(total)} a year is ${fplPct}% of the ${cfg.income.guidelineYear} poverty guideline for ${f.householdSize}. The limit is ${cfg.income.maxPct}%, or ${money(limit)}.`);
  }
  add("utility", "Service territory", !f.utility ? "unknown" : cfg.utilities.includes(f.utility) ? "pass" : "fail", f.utility || "Electric company not given");
  const type = cfg.propertyTypes.find((p) => p.key === f.propertyType);
  add("property", "Property type", !type ? "unknown" : type.eligible ? "pass" : "fail", type?.label ?? "Property type not given");
  const yn = (key: string, label: string, v: boolean | null, yes: string, no: string) =>
    add(key, label, v == null ? "unknown" : v ? "fail" : "pass", v == null ? "Not answered" : v ? yes : no);
  yn("for_sale", "Not for sale", f.forSale, "The home is for sale", "The home is not for sale");
  yn("foreclosure", "Not in foreclosure", f.inForeclosure, "The home is in foreclosure", "The home is not in foreclosure");
  if (!f.tenure) add("tenure", "Own or rent", "unknown", "Not answered");
  for (const d of requiredDocuments(cfg, f.tenure)) {
    const mine = f.documents.filter((x) => x.kind === d.key);
    const ok = mine.some((x) => x.status === "accepted");
    add("doc_" + d.key, d.label, ok ? "pass" : "unknown", ok ? "Accepted" : mine.some((x) => x.status === "pending") ? "Uploaded, waiting for review" : mine.length ? "Rejected, needs a new copy" : "Not uploaded");
  }
  return { checks, fplPct, allPass: checks.every((c) => c.result === "pass") };
}
