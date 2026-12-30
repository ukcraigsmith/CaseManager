import { LANGUAGES, ROLES, STAFF, must, q, why, type Template } from "./common";

const KINDS = ["Food", "Clothing", "Household items", "Rent or bills", "Transport", "Baby supplies", "Visit or prayer", "Other"], HELPERS = [...STAFF, "volunteer"];
/** For churches and community groups: one light record for each household, what they asked for, and what was given. */
export const communityOutreach: Template = {
  key: "community_outreach", group: "Basic needs", roles: [ROLES.supervisor, ROLES.caseworker, ROLES.viewer, ROLES.volunteer, ROLES.coordinator],
  config: {
    name: "Community outreach", prefix: "CO", one: "Household", many: "Households",
    description: "For churches and community groups: keep one simple record for each household, what they asked for, what was given, and which volunteer followed up.",
    title: ["first_name", "last_name"], subtitle: ["city"], listFields: ["needs"], unique: ["first_name", "last_name", "phone"], createRoles: STAFF,
    sections: [{ key: "household", label: "Household", help: "A volunteer who brings something or visits sees these details until it's done.", editRoles: STAFF, portal: true, sharedWithAssigned: true, fields: [
      must("first_name", "First name"), must("last_name", "Last name"), q("phone", "Phone", "phone"), q("address", "Street address"), q("city", "City"), q("language", "Preferred language", "choice", { options: LANGUAGES }), q("diet", "Allergies or food needs"),
    ] }, { key: "needs_form", label: "What they need", help: "Only staff see these answers.", editRoles: STAFF, portal: true, fields: [
      q("adults", "Adults at home", "number"), q("children", "Children at home", "number"), must("needs", "What would help?", "multichoice", { options: KINDS }), q("heard", "How did they find us?", "choice", { options: ["Member or friend", "Walked in", "Event", "Another organization", "Website", "Other"] }), q("about", "Anything else we should know", "longtext"),
    ] }],
    stages: [{ key: "new", label: "New", targetDays: 2 }, { key: "helping", label: "Getting help", targetDays: 60 }, { key: "well", label: "Doing well", kind: "done" }, { key: "closed", label: "Closed", kind: "closed" }],
    actions: [
      { key: "welcome", label: "Start helping", from: ["new"], to: "helping", roles: STAFF, portal: true, needsAnswers: true },
      { key: "well", label: "Doing well now", from: ["helping"], to: "well", roles: STAFF, when: 'records("given") > 0', whenHelp: "Add what was given first" },
      { key: "again", label: "Needs help again", from: ["well"], to: "helping", roles: STAFF },
      { key: "close", label: "Close", from: ["new", "helping"], to: "closed", roles: STAFF, tone: "danger", ask: [why()] },
    ],
    tasks: [{ key: "visit", label: "Delivery or visit", stages: ["new", "helping"], assignRoles: HELPERS, manageRoles: STAFF, dueDays: 7, volunteers: true, fields: [must("date", "Date", "date"), must("outcome", "How did it go?", "choice", { options: ["Delivered or visited", "Nobody home", "Rescheduled"] }), q("notes", "Notes", "longtext")] }],
    records: [
      { key: "given", one: "Help given", many: "Help given", editRoles: STAFF, fields: [must("date", "Date", "date"), must("kind", "What", "choice", { options: KINDS }), q("details", "Details"), q("value", "Rough value", "money")] },
      { key: "referral", one: "Referral", many: "Referrals", editRoles: STAFF, fields: [must("date", "Date", "date"), must("to", "Referred to"), must("status", "Status", "choice", { options: ["Told them about it", "Contact made", "Getting help there", "Didn't work out"] })] },
    ],
    portal: { heading: "How can we help?", intro: "Share only what you are comfortable with. Someone from our team will call you.", submit: "welcome", done: "Someone will be in touch soon.", certify: "", linkDays: 14 },
  },
};
