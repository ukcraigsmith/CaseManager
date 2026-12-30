import { ROLES, STAFF, must, q, why, type Template } from "./common";
export const blank: Template = {
  key: "blank", group: "Start from scratch", roles: [ROLES.supervisor, ROLES.caseworker, ROLES.viewer],
  config: {
    name: "New kind of case", description: "The smallest working process: open, in progress, done.", prefix: "CASE", one: "Case", many: "Cases",
    title: ["first_name", "last_name"], createRoles: STAFF, documentRoles: STAFF,
    sections: [{ key: "about", label: "About", editRoles: STAFF, sharedWithAssigned: true, fields: [must("first_name", "First name"), must("last_name", "Last name"), q("phone", "Phone", "phone"), q("summary", "What do they need?", "longtext")] }],
    stages: [{ key: "open", label: "Open", targetDays: 7 }, { key: "progress", label: "In progress", targetDays: 30 }, { key: "done", label: "Done", kind: "done" }, { key: "closed", label: "Closed", kind: "closed" }],
    actions: [{ key: "start", label: "Start work", from: ["open"], to: "progress", roles: STAFF, needsAnswers: true }, { key: "finish", label: "Finish", from: ["progress"], to: "done", roles: STAFF }, { key: "close", label: "Close without finishing", from: ["open", "progress"], to: "closed", roles: STAFF, tone: "danger", ask: [why()] }],
  },
};
