import type { CaseConfigInput, Role } from "../domain/config";
import type { z } from "zod";
import type { Field } from "../domain/config";

export type RoleInput = Partial<Role> & Pick<Role, "key" | "label" | "scope">;
export interface Template { key: string; group: string; config: CaseConfigInput; roles: RoleInput[] }
type F = z.input<typeof Field>;
type Opts = Partial<Omit<F, "key" | "label" | "type">>;

export const q = (key: string, label: string, type: F["type"] = "text", o: Opts = {}): F => ({ key, label, type, ...o });
/** A question that has to be answered. */
export const must = (key: string, label: string, type: F["type"] = "text", o: Opts = {}): F => q(key, label, type, { required: true, ...o });
export const why = (label = "Reason"): F => must("reason", label, "longtext");
export const usd = (n: number) => Math.round(n * 100);

/** Role names are shared between templates, so one person can work on several kinds of case. */
export const ROLES = {
  admin: { key: "admin", label: "Administrator", scope: "all", admin: true, managesPeople: true },
  supervisor: { key: "supervisor", label: "Supervisor", scope: "all" },
  caseworker: { key: "caseworker", label: "Case worker", scope: "all" },
  finance: { key: "finance", label: "Finance", scope: "all" },
  viewer: { key: "viewer", label: "Read only (funder, auditor)", scope: "all", readOnly: true },
  partner_manager: { key: "partner_manager", label: "Partner agency manager", scope: "org", managesPeople: true },
  partner_staff: { key: "partner_staff", label: "Partner agency staff", scope: "org" },
  inspector: { key: "inspector", label: "Inspector", scope: "assigned" },
  contractor: { key: "contractor", label: "Contractor", scope: "assigned" },
  instructor: { key: "instructor", label: "Instructor", scope: "assigned" },
  volunteer: { key: "volunteer", label: "Volunteer", scope: "assigned", volunteering: "volunteer" },
  coordinator: { key: "coordinator", label: "Volunteer coordinator", scope: "assigned", volunteering: "coordinator" },
} satisfies Record<string, RoleInput>;
export const STAFF = ["admin", "supervisor", "caseworker"];

/** 2026 HHS poverty guideline for the 48 contiguous states, a year. */
export const POVERTY = { key: "poverty", label: "2026 federal poverty guideline, a year", rows: Array.from({ length: 8 }, (_, i) => [i + 1, usd(15960 + 5680 * i)] as [number, number]), step: usd(5680), money: true };
export const LANGUAGES = ["English", "Spanish", "Arabic", "Somali", "Nepali", "Other"];
export const CONTACT: F[] = [
  must("first_name", "First name"), must("last_name", "Last name"),
  q("phone", "Phone", "phone"), q("email", "Email", "email"), q("language", "Preferred language", "choice", { options: LANGUAGES }),
];
export const HOUSEHOLD: F = must("household", "Everyone in the household", "list", {
  help: "List each person, including the applicant. Enter 0 for anyone without income.",
  columns: [{ key: "name", label: "Name", type: "text", required: true }, { key: "relationship", label: "Relationship", type: "choice", options: ["Applicant", "Spouse or partner", "Child", "Other relative", "Not related"] }, { key: "income", label: "Income a year", type: "money", required: true }, { key: "source", label: "Source of income", type: "choice", options: ["Wages", "Self-employment", "Social Security", "Pension", "Unemployment", "Other", "None"] }],
});
