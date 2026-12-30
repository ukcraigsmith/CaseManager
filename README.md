# Comfort Assist Case Manager

The application and service-delivery platform for the FirstEnergy Comfort Assist Program, built to Kinetech's half of the Statement of Work (v11). It takes a household from the EmpowerSaves hand-off through application, eligibility, energy audit, measure approval, work order, final inspection and payment, and keeps the one ledger for the program's $10 million.

## Try it

    npm install
    npm run dev

Open http://localhost:3000 and pick a person. With no database configured it runs on made-up households kept in `.data`. Delete that folder to start over.

## What it does

| Statement of Work | Where |
|---|---|
| Receive pre-qualified households | `POST /api/v1/handoffs`. Safe to resend. The same home written another way is flagged, not duplicated |
| Guided application with document upload | A private link per household, or staff fill it in |
| Eligibility | Income against the 2026 poverty guidelines, service territory, property, sale and foreclosure, landlord agreement. A person decides. OPAE can record an exception with a reason |
| Routing | Service area, capacity and an optional reserve for preference counties. Unmatched households wait for OPAE |
| Job workflow | Audit, approval, work order, installs, inspection, payment, with deferral |
| Cost limits | Per measure and per home, applied at approval. Only OPAE can go over, with a reason |
| Funding ledger | Append-only. Committed, paid and remaining by program year and organization. It can't commit more than the fund holds. Administrative costs are a separate fund |
| Data segregation | Enforced by row-level security in Postgres, not only in the app |
| Status signals | `GET /api/v1/status-events`, then `POST /api/v1/status-events/ack` |
| Reporting | Homes, spending, counties, measures, deferrals, and the figures for FirstEnergy's public report, with CSV downloads |
| Audit support | Every change to every record, with who and when, on each case's History tab |

## To confirm with OPAE

The Statement of Work leaves these to the design workshops. An OPAE administrator can change them under Program rules unless noted.

- The approved measure list is a starting list. No cost limits are set.
- Homes per year are the planning model's 1,176 split evenly.
- No capacity is reserved for preference counties.
- Target days for each step are placeholders.
- Only OPAE records payments, and only after the final inspection passes (in code).
- The hand-off fields and status names are a proposal for the shared specification with EmpowerSaves (in code).

## Hand-off interface

Send `Authorization: Bearer <key>`.

    POST /api/v1/handoffs
    { "externalId": "ES-1001", "firstName": "...", "lastName": "...", "address": "...", "city": "...", "zip": "44109",
      "county": "Cuyahoga", "phone": "...", "email": "...", "campaign": "...", "householdSize": 3, "incomeBand": "...",
      "utility": "Ohio Edison", "propertyType": "single_family", "tenure": "own", "energyProfile": {} }

The answer is `{ externalId, caseId, outcome, applicationUrl }`. `outcome` is `routed`, `unrouted` or `duplicate`. `applicationUrl` is the household's private link and is given once. Fields from `phone` on are optional.

## Run it for real

Needs Node 22, Postgres 16 and an OpenID Connect provider such as Microsoft Entra ID.

1. Create a database and a login for the app that owns nothing.
2. `DATABASE_ADMIN_URL=... ADMIN_EMAIL=... ADMIN_NAME=... APP_LOGIN=<app login> npm run migrate`. It prints the EmpowerSaves key once.
3. Fill in the settings in `.env.example`, then `npm run build && npm start`.

Not done yet, and needed before real households: virus scanning of uploads, email or text notices, a retention and deletion schedule, backups and monitoring, moving encryption keys to a managed key store, schema upgrades after the first install, and an outside accessibility audit and penetration test.

## Tests

    npm run check
    npm test
    npm run test:e2e

`npm test` uses an in-process Postgres. Set `TEST_DATABASE_URL` to a superuser on a real server to run the same tests there. The browser tests walk a household from link to payment and check every screen against WCAG 2.2 AA rules that a tool can detect, at desktop and phone widths.
