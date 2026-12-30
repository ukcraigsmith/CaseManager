import { OHIO_COUNTIES } from "../domain/counties";
import { CONTACT, HOUSEHOLD, POVERTY, ROLES, must, q, usd, why, type Template } from "./common";

const staff = ["admin", "supervisor", "caseworker", "partner_manager", "partner_staff"], lead = ["admin", "supervisor", "partner_manager"];
const OPEN = ["application", "review", "audit", "approval", "work", "inspection"];

/** Follows the rules in the Comfort Assist Statement of Work. What it leaves open is blank here or a plain starting value. */
export const homeRepair: Template = {
  key: "home_repair", group: "Housing",
  roles: [ROLES.supervisor, ROLES.caseworker, ROLES.finance, ROLES.viewer, ROLES.partner_manager, ROLES.partner_staff, ROLES.inspector, ROLES.contractor],
  config: {
    name: "Home repair and weatherization", prefix: "HR", one: "Home", many: "Homes",
    description: "Take a household from application through audit, approved work, inspection and payment, across one agency or a network of partners.",
    title: ["first_name", "last_name"], subtitle: ["address", "city"], listFields: ["county"], unique: ["address", "zip"], createRoles: staff, documentRoles: staff,
    sections: [
      { key: "contact", label: "Applicant and address", editRoles: staff, portal: true, sharedWithAssigned: true, fields: [...CONTACT, must("address", "Street address"), must("city", "City"), must("zip", "ZIP code"), must("county", "County", "choice", { options: OHIO_COUNTIES })] },
      { key: "home", label: "The home", editRoles: staff, portal: true, fields: [
        must("utility", "Electric company", "choice", { options: ["Ohio Edison", "The Illuminating Company", "Toledo Edison", "Another company"] }),
        q("utility_account", "Electric account number", "text", { encrypted: true, help: "Stored encrypted." }),
        must("property_type", "Type of home", "choice", { options: ["Single-family house", "Manufactured home", "Multi-tenant building"] }),
        must("tenure", "Own or rent", "choice", { options: ["Own", "Rent"] }),
        must("landlord", "Landlord's name and phone", "text", { showIf: 'tenure = "Rent"' }),
        must("for_sale", "Is the home for sale?", "yesno"), must("foreclosure", "Is the home in foreclosure?", "yesno"),
      ] },
      { key: "income", label: "Household and income", editRoles: staff, portal: true, fields: [must("size", "How many people live in the home?", "number"), HOUSEHOLD] },
    ],
    documents: [
      { key: "income", label: "Proof of income", help: "Recent pay stubs, a benefits letter or a tax return for everyone with income.", requiredIf: "yes" },
      { key: "bill", label: "Electric bill", help: "The latest bill, showing the name and service address.", requiredIf: "yes" },
      { key: "landlord", label: "Landlord agreement", help: "Signed permission from the owner for work on the home.", requiredIf: 'tenure = "Rent"' },
      { key: "other", label: "Other document" },
    ],
    tables: [POVERTY],
    checks: [
      { key: "listed", label: "Everyone is listed", rule: "count(household) = size", explain: "{count(household)} of {size} people listed" },
      { key: "income", label: "Income limit", rule: 'sum(household.income) <= table("poverty", size) * 2.5', explain: '{$sum(household.income)} a year is {sum(household.income) / table("poverty", size) * 100}% of the poverty guideline. The limit is 250%, or {$table("poverty", size) * 2.5}.' },
      { key: "utility", label: "Service area", rule: 'utility in ["Ohio Edison", "The Illuminating Company", "Toledo Edison"]', explain: "Served by {utility}" },
      { key: "property", label: "Type of home", rule: 'property_type != "Multi-tenant building"', explain: "{property_type}" },
      { key: "sale", label: "Not for sale", rule: "for_sale = no", explain: "For sale: {for_sale}" },
      { key: "foreclosure", label: "Not in foreclosure", rule: "foreclosure = no", explain: "In foreclosure: {foreclosure}" },
    ],
    stages: [
      { key: "application", label: "Application", targetDays: 14 }, { key: "review", label: "Eligibility review", targetDays: 7 }, { key: "audit", label: "Energy audit", targetDays: 21 },
      { key: "approval", label: "Work approval", targetDays: 7 }, { key: "work", label: "Work order", targetDays: 45 }, { key: "inspection", label: "Final inspection", targetDays: 14 }, { key: "payment", label: "Payment", targetDays: 14 },
      { key: "completed", label: "Completed", kind: "done" }, { key: "deferred", label: "Deferred", kind: "waiting" }, { key: "ineligible", label: "Not eligible", kind: "closed" }, { key: "withdrawn", label: "Withdrawn", kind: "closed" },
    ],
    actions: [
      { key: "submit", label: "Submit application", from: ["application"], to: "review", roles: staff, portal: true, needsAnswers: true, ask: [must("signed", "Type your full name to sign")], signal: "submitted" },
      { key: "eligible", label: "Mark eligible", from: ["review"], to: "audit", roles: staff, needsChecks: true, exceptionRoles: ["admin", "supervisor"], signal: "eligible" },
      { key: "ineligible", label: "Mark not eligible", from: ["review"], to: "ineligible", roles: lead, ask: [why()], tone: "danger", signal: "not_eligible" },
      { key: "return", label: "Send back to applicant", from: ["review"], to: "application", roles: staff, ask: [why("What needs to change")], tone: "other", signal: "more_information" },
      { key: "audited", label: "Send for approval", from: ["audit"], to: "approval", roles: staff, when: 'done("audit") and items("proposed") > 0', whenHelp: "The energy audit has to be complete and list at least one measure" },
      { key: "order", label: "Issue work order", from: ["approval"], to: "work", roles: lead, when: 'items("proposed") = 0 and items("approved") > 0', whenHelp: "Decide every proposed measure and approve at least one" },
      { key: "work_done", label: "Work is finished", from: ["work"], to: "inspection", roles: [...staff, "contractor"], when: 'done("install") and items("approved") = 0 and items("completed") > 0', whenHelp: "The install task has to be complete, with a date and final cost for every approved measure" },
      { key: "rework", label: "Send back for rework", from: ["inspection"], to: "work", roles: staff, tone: "other", ask: [why("What has to be fixed")] },
      { key: "passed", label: "Accept inspection", from: ["inspection"], to: "payment", roles: staff, when: 'task("inspection", "result") = "Pass"', whenHelp: "The latest final inspection has to pass" },
      { key: "pay", label: "Record payment", from: ["payment"], to: "completed", roles: ["admin", "finance"], notSameAs: "order", money: "pay", ask: [must("reference", "Payment reference")], signal: "completed" },
      { key: "defer", label: "Defer", from: OPEN, to: "deferred", roles: staff, tone: "other", ask: [why(), q("until", "Look again on", "date")], signal: "deferred" },
      { key: "resume", label: "Resume", from: ["deferred"], to: "@resume", roles: staff, signal: "resumed" },
      { key: "withdraw", label: "Withdraw", from: [...OPEN, "deferred"], to: "withdrawn", roles: staff, money: "release", tone: "danger", when: 'items("completed") = 0', whenHelp: "Some work is already done, so this home has to go through inspection and payment", ask: [why()], signal: "withdrawn" },
    ],
    tasks: [
      { key: "audit", label: "Energy audit", stages: ["audit"], assignRoles: ["inspector"], manageRoles: staff, addsItems: true, dueDays: 14, fields: [must("visited", "Date of visit", "date"), q("blower_door", "Blower door reading (CFM50)", "number"), q("hazards", "Hazards found", "multichoice", { options: ["Mold", "Moisture or roof leak", "Knob and tube wiring", "Asbestos suspected", "Gas leak"] }), q("notes", "Notes", "longtext")] },
      { key: "install", label: "Install approved measures", stages: ["work"], assignRoles: ["contractor"], manageRoles: staff, dueDays: 45, fields: [q("notes", "Notes", "longtext")] },
      { key: "inspection", label: "Final inspection", stages: ["inspection"], assignRoles: ["inspector"], manageRoles: staff, dueDays: 10, fields: [must("visited", "Date of visit", "date"), must("result", "Result", "choice", { options: ["Pass", "Fail"] }), q("notes", "Notes", "longtext"), must("fix", "What has to be fixed", "longtext", { showIf: 'result = "Fail"' })] },
    ],
    costs: {
      one: "Measure", many: "Measures", caseLimit: null,
      catalog: [["ATTIC", "Attic insulation", "Building shell"], ["WALL", "Wall insulation", "Building shell"], ["AIRSEAL", "Air sealing", "Building shell"], ["FURNACE", "Furnace replacement", "Heating and cooling"], ["HEATPUMP", "Heat pump", "Heating and cooling"], ["TUNE", "Heating system repair", "Heating and cooling"], ["SAFETY", "Health and safety repair", "Health and safety"]].map(([code, label, category]) => ({ code: code!, label: label!, category: category!, limit: null })),
      addStages: ["audit", "approval"], approveStages: ["approval", "work"], completeStages: ["work"], addRoles: [...staff, "inspector"], approveRoles: lead, completeRoles: [...staff, "contractor"], overLimitRoles: ["admin", "supervisor"],
      fund: "Program fund", budget: usd(10_000_000), overheadBudget: usd(1_000_000),
      periods: [{ label: "Program Year 1", start: "2026-06-01", end: "2027-05-31", target: 392 }, { label: "Program Year 2", start: "2027-06-01", end: "2028-05-31", target: 392 }, { label: "Program Year 3", start: "2028-06-01", end: "2029-05-31", target: 392 }],
    },
    routing: { field: "county", priority: 'county in ["Ashtabula", "Cuyahoga", "Lucas", "Mahoning", "Marion"]', reservePct: 0 },
    portal: { heading: "Apply for help with your home", intro: "It takes about 15 minutes. Your answers are saved as you go, and you can come back with the same link.", submit: "submit", done: "We have your application. Your agency will contact you about the next step.", certify: "I confirm that what I have entered is true, and I agree to a home visit if I qualify." },
  },
};
