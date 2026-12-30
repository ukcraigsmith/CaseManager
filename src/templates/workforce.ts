import { CONTACT, ROLES, STAFF, must, q, why, type Template } from "./common";

const ACTIVE = ["plan", "training", "job_search", "placed"], ALL = ["intake", "assessment", ...ACTIVE];
/** Long-running casework with no payments: a plan, visit notes, goals, placements and outcomes. */
export const workforce: Template = {
  key: "workforce", group: "Jobs and training",
  roles: [ROLES.supervisor, ROLES.caseworker, ROLES.viewer, ROLES.instructor],
  config: {
    name: "Workforce training", prefix: "WT", one: "Participant", many: "Participants",
    description: "Guide each participant from intake through a service plan, training and job search to a job they keep, with visit notes, goals and outcomes.",
    title: ["first_name", "last_name"], subtitle: ["track"], listFields: ["track", "referred_by"], unique: ["email"], createRoles: STAFF, documentRoles: STAFF,
    sections: [
      { key: "contact", label: "Participant", editRoles: STAFF, portal: true, sharedWithAssigned: true, fields: [...CONTACT.map((f) => (f.key === "email" ? { ...f, required: true } : f)), q("track", "Training track", "choice", { options: ["Building trades", "Health care", "Information technology", "Food service", "Undecided"] })] },
      { key: "background", label: "Background", editRoles: STAFF, portal: true, fields: [
        must("birth_date", "Date of birth", "date"), must("education", "Highest education", "choice", { options: ["No diploma", "High school or GED", "Some college", "Degree"] }),
        must("employed", "Working now?", "yesno"), must("wage_before", "Current hourly pay", "money", { showIf: "employed = yes" }),
        q("barriers", "What could get in the way?", "multichoice", { options: ["Childcare", "Transport", "Housing", "Health", "Legal", "Language", "Internet or computer"] }), q("referred_by", "Referred by", "choice", { options: ["Self", "Partner agency", "Court or probation", "School", "Other"] }),
      ] },
      { key: "plan", label: "Service plan", editRoles: STAFF, editStages: ACTIVE, fields: [q("goal", "Job goal", "longtext"), q("supports", "Supports we will provide", "multichoice", { options: ["Bus pass", "Childcare referral", "Laptop loan", "Work clothes", "Tutoring", "Mentor"] }), q("agreed", "Participant agreed to the plan on", "date"), q("review", "Next plan review", "date")] },
    ],
    documents: [{ key: "consent", label: "Signed consent", help: "Permission to share progress with training partners.", requiredIf: "yes" }, { key: "resume", label: "Resume" }, { key: "certificate", label: "Training certificate", portal: false }],
    checks: [{ key: "age", label: "Age 18 or over", rule: "days(birth_date, today()) >= 6574", explain: "Born {birth_date}" }],
    stages: [
      { key: "intake", label: "Intake", targetDays: 7 }, { key: "assessment", label: "Assessment", targetDays: 14 }, { key: "plan", label: "Service plan", targetDays: 14 }, { key: "training", label: "Training", targetDays: 90 }, { key: "job_search", label: "Job search", targetDays: 60 }, { key: "placed", label: "Placed, checking in", targetDays: 180 },
      { key: "completed", label: "Goal reached", kind: "done" }, { key: "paused", label: "Paused", kind: "waiting" }, { key: "exited", label: "Left early", kind: "closed" },
    ],
    actions: [
      { key: "enroll", label: "Submit intake", from: ["intake"], to: "assessment", roles: STAFF, portal: true, needsAnswers: true, ask: [must("signed", "Type your full name to sign")] },
      { key: "assessed", label: "Start service plan", from: ["assessment"], to: "plan", roles: STAFF, needsChecks: true, exceptionRoles: ["admin", "supervisor"], when: 'done("assessment")', whenHelp: "The skills assessment has to be complete" },
      { key: "start", label: "Start training", from: ["plan"], to: "training", roles: STAFF, when: 'not blank(agreed) and records("goal") > 0', whenHelp: "The participant has to agree to the plan, with at least one goal" },
      { key: "search", label: "Move to job search", from: ["plan", "training"], to: "job_search", roles: STAFF, tone: "other" },
      { key: "place", label: "Record as placed", from: ["training", "job_search"], to: "placed", roles: STAFF, when: 'records("job") > 0', whenHelp: "Add the job first" },
      { key: "complete", label: "Goal reached", from: ["placed"], to: "completed", roles: STAFF, when: 'days(latest("job", "start"), today()) >= 180 and blank(latest("job", "end"))', whenHelp: "The participant has to be in the job for 180 days", exceptionRoles: ["admin", "supervisor"] },
      { key: "lost", label: "Back to job search", from: ["placed"], to: "job_search", roles: STAFF, tone: "other", ask: [why()] },
      { key: "pause", label: "Pause", from: ALL, to: "paused", roles: STAFF, tone: "other", ask: [why()] }, { key: "resume", label: "Resume", from: ["paused"], to: "@resume", roles: STAFF },
      { key: "exit", label: "Close early", from: [...ALL, "paused"], to: "exited", roles: STAFF, tone: "danger", ask: [must("reason", "Reason", "choice", { options: ["Moved away", "Lost contact", "Found work on their own", "Health or family", "Asked to leave", "Other"] })] },
    ],
    tasks: [
      { key: "assessment", label: "Skills assessment", stages: ["assessment"], assignRoles: [...STAFF, "instructor"], manageRoles: STAFF, dueDays: 10, fields: [must("reading", "Reading level (grade)", "number"), must("math", "Math level (grade)", "number"), q("notes", "Notes", "longtext")] },
      { key: "progress", label: "Training progress report", stages: ["training"], assignRoles: ["instructor", ...STAFF], manageRoles: STAFF, dueDays: 30, fields: [must("attendance", "Attendance (%)", "number"), must("standing", "Standing", "choice", { options: ["On track", "Needs support", "At risk"] }), q("notes", "Notes", "longtext")] },
    ],
    records: [
      { key: "visit", one: "Visit note", many: "Visit notes", help: "Private to staff. Instructors can't see these.", editRoles: STAFF, fields: [must("date", "Date", "date"), must("how", "How", "choice", { options: ["In person", "Phone", "Video", "Text"] }), must("hours", "Hours", "number"), must("note", "Note", "longtext")] },
      { key: "goal", one: "Goal", many: "Goals", editRoles: STAFF, sharedWithAssigned: true, fields: [must("goal", "Goal"), must("status", "Status", "choice", { options: ["Working on it", "Reached", "Dropped"] }), q("target", "Target date", "date")] },
      { key: "job", one: "Job", many: "Jobs", editRoles: STAFF, stages: ["training", "job_search", "placed"], fields: [must("employer", "Employer"), must("role", "Job title"), must("start", "Start date", "date"), must("wage", "Hourly pay", "money"), must("kind", "Type", "choice", { options: ["Full time", "Part time", "Apprenticeship"] }), q("end", "End date", "date")] },
    ],
    portal: { heading: "Join our training program", intro: "Tell us about yourself. A coach will call you within a week.", submit: "enroll", done: "Thank you. A coach will be in touch.", certify: "I confirm that what I have entered is true.", linkDays: 30 },
  },
};
