# Case Manager

A case management platform for nonprofits. Each organization gets its own workspace and sets up the kinds of case it handles, without code: forms, documents, rules, steps, tasks, logs, costs, partner routing, an applicant page and roles. It serves both sides: the people being helped, and the volunteers who help them.

## Templates

| Template | For | Uses |
| --- | --- | --- |
| Community outreach | Churches and community groups | Household record, help given, referrals, volunteer visits, shifts and hours |
| Home repair and weatherization | One agency or a partner network | Eligibility rules, audits, approved work, a fund, routing, payment |
| Emergency assistance | Rent, utilities, food and other urgent costs | Fast decisions, limits, payments |
| Workforce training | Long-running casework with no payments | Service plan, visit notes, goals, jobs, outcomes |
| New kind of case | Starting from scratch | Three steps and one form |

Home repair follows the rules in the Comfort Assist Statement of Work. The poverty table is the 2026 HHS guideline for the 48 contiguous states. Limits, budgets and target days in the other templates are starting values for each organization to set. To add a template, write one file in `src/templates` and list it in `index.ts`.

## Try it

Node 22 or later:

```
npm install
npm run dev
```

Open http://localhost:3000 and pick a person. Three made-up customers are loaded. Data is kept in `.data`; delete that folder to start again.

## How it works

- **Configuration is data.** A kind of case is one checked document (`src/domain/config.ts`). Administrators edit a draft. Publishing is refused if a rule is broken, a step is unreachable, or open cases would be stranded. Every version is kept and can be restored.
- **Rules** use a small language that is parsed and interpreted, never run as code (`src/domain/expr.ts`). An unanswered question makes a rule "needed", never a pass.
- **Customers are separated in the database.** Every request runs as a role that owns nothing, under Postgres row-level security (`db/schema.sql`). Platform operators can create workspaces and can't read cases.
- **Roles** see every case, their organization's cases, or only cases with a task of theirs.
- **Volunteers** sign up for shifts, log hours and take household requests. Before taking one they read only what staff wrote for them. Afterwards they see the forms shared with volunteers, until the task is done. A coordinator clears people for household visits, checks hours, and doesn't need to see households. Shifts never refer to a household, so they could be listed publicly later. A workspace has this side once a role takes part in it (`src/server/volunteering.ts`).
- **Money** is an append-only ledger. Approvals take turns, so a fund can't be overcommitted.
- **History** of every change is kept and can't be edited. Documents and protected answers are encrypted with AES-256-GCM.

## Run it for real

1. Create an empty Postgres 16 database and a separate login for the app.
2. Copy `.env.example` to `.env` and fill it in. Sign-in uses OpenID Connect and expects multi-factor sign-in.
3. `npm run migrate` creates the schema and the first platform operator.
4. `npm run build && npm start`. The operator signs in and creates the first workspace.

Connected systems add cases with `POST /api/v1/cases` and read progress from `GET /api/v1/status-events`. Each workspace makes its own keys.

## Checks

```
npm run check       # types
npm test            # rules, API, volunteering, separation between customers
npm run test:e2e    # browser flows, accessibility (WCAG 2.2 AA, automated), wide and phone
```

Set `TEST_DATABASE_URL` to run the API tests against a real Postgres server.

## Not done yet

- Hosting, backups, monitoring, and upgrades for a database that already holds data
- Virus scanning of uploads, and email or text notices
- A managed key store, key rotation and a retention schedule
- Volunteers signing themselves up, reminders before a shift, background check services, fundraising and a public list of opportunities
- Applications people can start themselves. Today staff or a connected system creates the private link.
- Moving data from the first version (the single-program Comfort Assist app)
- Outside security and accessibility reviews. Automated checks don't replace them.
