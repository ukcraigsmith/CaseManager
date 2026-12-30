import { CONTACT, HOUSEHOLD, POVERTY, ROLES, STAFF, must, q, usd, why, type Template } from "./common";

const lead = ["admin", "supervisor"];
/** Limits, budget and the income test are starting values for each organization to set. */
export const emergencyAssistance: Template = {
  key: "emergency_assistance", group: "Basic needs",
  roles: [ROLES.supervisor, ROLES.caseworker, ROLES.finance, ROLES.viewer],
  config: {
    name: "Emergency assistance", prefix: "EA", one: "Request", many: "Requests",
    description: "Help with rent, utilities, food and other urgent costs: a short application, a quick decision, and payment to the landlord or company.",
    title: ["first_name", "last_name"], subtitle: ["city"], listFields: ["needs", "deadline"], createRoles: STAFF, documentRoles: STAFF,
    sections: [
      { key: "contact", label: "About you", editRoles: STAFF, portal: true, sharedWithAssigned: true, fields: [...CONTACT, must("address", "Street address"), must("city", "City"), must("zip", "ZIP code")] },
      { key: "need", label: "What you need", editRoles: STAFF, portal: true, fields: [
        must("needs", "What do you need help with?", "multichoice", { options: ["Rent", "Utilities", "Food", "Transport", "Medicine", "Other"] }),
        must("cause", "What happened?", "choice", { options: ["Lost job or hours", "Illness or injury", "Family change", "Unexpected bill", "Other"] }),
        must("deadline", "When does this have to be paid?", "date"),
        must("rent_owed", "Rent owed", "money", { showIf: 'needs = "Rent"' }), must("landlord", "Landlord's name and phone", "text", { showIf: 'needs = "Rent"' }),
        must("utility_owed", "Utility bill owed", "money", { showIf: 'needs = "Utilities"' }),
        must("shutoff", "Do you have a shutoff or eviction notice?", "yesno"),
        must("helped", "Have we helped you in the last 12 months?", "yesno"), q("story", "Anything else we should know", "longtext"),
      ] },
      { key: "income", label: "Household and income", editRoles: STAFF, portal: true, fields: [HOUSEHOLD] },
    ],
    documents: [
      { key: "id", label: "Photo ID", help: "Any government photo ID.", requiredIf: "yes" },
      { key: "bill", label: "Bill or notice", help: "The bill, lease or notice that shows what is owed.", requiredIf: 'needs = "Rent" or needs = "Utilities"' },
      { key: "income", label: "Proof of income", help: "Last 30 days for everyone with income." },
    ],
    tables: [POVERTY],
    checks: [
      { key: "income", label: "Income limit", rule: 'sum(household.income) <= table("poverty", count(household)) * 2', explain: '{$sum(household.income)} a year for {count(household)}. The limit is 200% of the poverty guideline, or {$table("poverty", count(household)) * 2}.' },
      { key: "helped", label: "Not helped in the last 12 months", rule: "helped = no", explain: "Helped in the last 12 months: {helped}" },
    ],
    stages: [
      { key: "application", label: "Application", targetDays: 3 }, { key: "review", label: "Review", targetDays: 2 }, { key: "approval", label: "Amounts", targetDays: 1 }, { key: "payment", label: "Payment", targetDays: 3 },
      { key: "helped", label: "Helped", kind: "done" }, { key: "waiting", label: "Waiting on the applicant", kind: "waiting" }, { key: "declined", label: "Declined", kind: "closed" }, { key: "withdrawn", label: "Withdrawn", kind: "closed" },
    ],
    actions: [
      { key: "submit", label: "Submit request", from: ["application"], to: "review", roles: STAFF, portal: true, needsAnswers: true, ask: [must("signed", "Type your full name to sign")] },
      { key: "accept", label: "Accept request", from: ["review"], to: "approval", roles: STAFF, needsChecks: true, exceptionRoles: lead },
      { key: "wait", label: "Wait for the applicant", from: ["review", "approval"], to: "waiting", roles: STAFF, tone: "other", ask: [why("What is missing")] },
      { key: "resume", label: "Resume", from: ["waiting"], to: "@resume", roles: STAFF },
      { key: "to_payment", label: "Send to payment", from: ["approval"], to: "payment", roles: STAFF, when: 'items("proposed") = 0 and items("approved") > 0', whenHelp: "Decide every proposed amount and approve at least one" },
      { key: "back", label: "Send back", from: ["payment"], to: "approval", roles: [...STAFF, "finance"], tone: "other", ask: [why()], when: 'items("completed") = 0', whenHelp: "A payment has already been made" },
      { key: "pay", label: "Record payment", from: ["payment"], to: "helped", roles: ["admin", "finance"], money: "pay", when: 'items("approved") = 0 and items("completed") > 0', whenHelp: "Enter the date and final amount for every approved item", ask: [must("reference", "Check or payment number"), q("referrals", "Referred to", "multichoice", { options: ["Food pantry", "Housing counseling", "Workforce program", "Benefits enrollment", "Health care"] })] },
      { key: "decline", label: "Decline", from: ["review", "waiting"], to: "declined", roles: STAFF, tone: "danger", ask: [must("reason", "Reason", "choice", { options: ["Over income", "Helped recently", "Outside our area", "No funds left", "Couldn't reach applicant", "Other"] }), q("note", "Note", "longtext")] },
      { key: "withdraw", label: "Withdraw", from: ["application", "review", "approval", "waiting"], to: "withdrawn", roles: STAFF, money: "release", tone: "danger", ask: [why()] },
    ],
    costs: {
      one: "Payment", many: "Payments", caseLimit: usd(1500),
      catalog: [{ code: "RENT", label: "Rent", category: "Housing", limit: usd(1200) }, { code: "DEPOSIT", label: "Security deposit", category: "Housing", limit: usd(1200) }, { code: "ELECTRIC", label: "Electric or gas bill", category: "Utilities", limit: usd(500) }, { code: "WATER", label: "Water bill", category: "Utilities", limit: usd(300) }, { code: "FOOD", label: "Food card", category: "Food", limit: usd(200) }, { code: "TRANSPORT", label: "Bus pass or fuel", category: "Transport", limit: usd(100) }, { code: "OTHER", label: "Other urgent cost", category: "Other", limit: usd(250) }],
      addStages: ["review", "approval"], approveStages: ["approval"], completeStages: ["payment"], addRoles: STAFF, approveRoles: lead, completeRoles: ["admin", "finance"], overLimitRoles: lead,
      fund: "Assistance fund", budget: usd(250_000), periods: [{ label: "2026", start: "2026-01-01", end: "2026-12-31", target: 300 }, { label: "2027", start: "2027-01-01", end: "2027-12-31", target: 300 }],
    },
    portal: { heading: "Ask for emergency help", intro: "Tell us what is happening. Most requests get an answer within a few days.", submit: "submit", done: "We have your request. A case worker will contact you soon.", certify: "I confirm that what I have entered is true.", linkDays: 14 },
  },
};
