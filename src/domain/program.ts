import { z } from "zod";

const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const cents = z.number().int().nonnegative();

export const STAGES = ["application", "review", "audit", "approval", "work", "inspection", "payment", "completed"] as const;
export const ALL_STAGES = [...STAGES, "deferred", "ineligible", "withdrawn"] as const;
export type Stage = (typeof ALL_STAGES)[number];

export const ProgramConfig = z.object({
  name: z.string().min(1),
  sponsor: z.string(),
  income: z.object({
    maxPct: z.number().positive().max(1000),
    guidelineYear: z.number().int(),
    /** HHS guideline for one person, and the step for each additional person, in cents a year. */
    base: cents, perPerson: cents,
  }),
  utilities: z.array(z.string().min(1)).min(1),
  preferredCounties: z.array(z.string()),
  propertyTypes: z.array(z.object({ key: z.string(), label: z.string(), eligible: z.boolean() })).min(1),
  documents: z.array(z.object({ key: z.string(), label: z.string(), help: z.string(), requiredFor: z.enum(["everyone", "renters", "optional"]) })),
  measures: z.array(z.object({ code: z.string(), label: z.string(), category: z.string(), cap: cents.nullable() })),
  homeCap: cents.nullable(),
  years: z.array(z.object({ start: date, end: date, homesTarget: z.number().int().nonnegative() })).min(1),
  directBudget: cents,
  adminBudget: cents,
  /** Share of each organization's capacity held back for preference counties. */
  preferredReservePct: z.number().min(0).max(100),
  approverMustDiffer: z.boolean(),
  applyLinkDays: z.number().int().min(1).max(365),
  stages: z.record(z.enum(ALL_STAGES), z.object({ label: z.string().min(1), targetDays: z.number().int().positive().nullable() })),
});
export type ProgramConfig = z.infer<typeof ProgramConfig>;

const usd = (n: number) => n * 100;

/** Rules stated in the Statement of Work. Anything it leaves to the design workshops is null or a plain starting value. */
export const comfortAssist: ProgramConfig = {
  name: "Comfort Assist",
  sponsor: "Ohio Partners for Affordable Energy",
  income: { maxPct: 250, guidelineYear: 2026, base: usd(15960), perPerson: usd(5680) },
  utilities: ["Ohio Edison", "The Illuminating Company", "Toledo Edison"],
  preferredCounties: ["Ashtabula", "Cuyahoga", "Lucas", "Mahoning", "Marion"],
  propertyTypes: [
    { key: "single_family", label: "Single-family house", eligible: true },
    { key: "manufactured", label: "Manufactured home", eligible: true },
    { key: "multi_tenant", label: "Multi-tenant building", eligible: false },
  ],
  documents: [
    { key: "income", label: "Proof of income", help: "Recent pay stubs, a benefits letter or a tax return for everyone with income.", requiredFor: "everyone" },
    { key: "utility_bill", label: "Electric bill", help: "Your latest bill, showing your name and service address.", requiredFor: "everyone" },
    { key: "landlord", label: "Landlord agreement", help: "Signed permission from the owner for work on the home.", requiredFor: "renters" },
    { key: "other", label: "Other document", help: "Anything else your agency asked for.", requiredFor: "optional" },
  ],
  measures: [
    { code: "ATTIC", label: "Attic insulation", category: "Building shell", cap: null },
    { code: "WALL", label: "Wall insulation", category: "Building shell", cap: null },
    { code: "AIRSEAL", label: "Air sealing", category: "Building shell", cap: null },
    { code: "FURNACE", label: "Furnace replacement", category: "HVAC", cap: null },
    { code: "HEATPUMP", label: "Heat pump", category: "HVAC", cap: null },
    { code: "TUNE", label: "Heating system repair", category: "HVAC", cap: null },
    { code: "SAFETY", label: "Health and safety repair", category: "Health and safety", cap: null },
  ],
  homeCap: null,
  years: [
    { start: "2026-06-01", end: "2027-05-31", homesTarget: 392 },
    { start: "2027-06-01", end: "2028-05-31", homesTarget: 392 },
    { start: "2028-06-01", end: "2029-05-31", homesTarget: 392 },
  ],
  directBudget: usd(10_000_000),
  adminBudget: usd(1_000_000),
  preferredReservePct: 0,
  approverMustDiffer: true,
  applyLinkDays: 60,
  stages: {
    application: { label: "Application", targetDays: 14 },
    review: { label: "Eligibility review", targetDays: 7 },
    audit: { label: "Energy audit", targetDays: 21 },
    approval: { label: "Measure approval", targetDays: 7 },
    work: { label: "Work order", targetDays: 45 },
    inspection: { label: "Final inspection", targetDays: 14 },
    payment: { label: "Payment", targetDays: 14 },
    completed: { label: "Completed", targetDays: null },
    deferred: { label: "Deferred", targetDays: null },
    ineligible: { label: "Not eligible", targetDays: null },
    withdrawn: { label: "Withdrawn", targetDays: null },
  },
};

/** 1-based program year for a date, clamped to the first and last year. */
export function programYear(cfg: ProgramConfig, day: string): number {
  const i = cfg.years.findIndex((y) => day <= y.end);
  return i < 0 ? cfg.years.length : i + 1;
}
