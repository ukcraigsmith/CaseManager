// Creates the schema on an empty Postgres database, with the first platform operator, who then creates workspaces.
// DATABASE_ADMIN_URL must be the owner. ADMIN_EMAIL and ADMIN_NAME name the operator. APP_LOGIN is the login the app uses.
import { readFileSync } from "node:fs";
import pg from "pg";

const { DATABASE_ADMIN_URL, ADMIN_EMAIL, ADMIN_NAME, APP_LOGIN } = process.env;
if (!DATABASE_ADMIN_URL || !ADMIN_EMAIL || !ADMIN_NAME) { console.error("Set DATABASE_ADMIN_URL, ADMIN_EMAIL and ADMIN_NAME."); process.exit(1); }
const c = new pg.Client(DATABASE_ADMIN_URL);
await c.connect();
if ((await c.query("select to_regclass('public.cases') t")).rows[0].t) { console.log("The schema is already there. Nothing changed."); await c.end(); process.exit(0); }
await c.query("begin");
await c.query(readFileSync("db/schema.sql", "utf8"));
await c.query("insert into users(name,email,role) values ($1,$2,'operator')", [ADMIN_NAME, ADMIN_EMAIL]);
if (APP_LOGIN) await c.query(`grant cm_api to ${pg.escapeIdentifier(APP_LOGIN)}`);
await c.query("commit");
await c.end();
console.log("Database ready. Sign in as the operator to create the first workspace.");
