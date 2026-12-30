// Creates the schema on an empty Postgres database, with the program rules and the first administrator.
// DATABASE_ADMIN_URL must be the owner. ADMIN_EMAIL and ADMIN_NAME name the first OPAE administrator.
import { readFileSync } from "node:fs";
import pg from "pg";
import { comfortAssist } from "../src/domain/program";
import { randomToken, sha256 } from "../src/server/crypto";

const { DATABASE_ADMIN_URL, ADMIN_EMAIL, ADMIN_NAME, APP_LOGIN } = process.env;
if (!DATABASE_ADMIN_URL || !ADMIN_EMAIL || !ADMIN_NAME) { console.error("Set DATABASE_ADMIN_URL, ADMIN_EMAIL and ADMIN_NAME."); process.exit(1); }
const c = new pg.Client(DATABASE_ADMIN_URL);
await c.connect();
if ((await c.query("select to_regclass('public.cases') t")).rows[0].t) { console.log("The schema is already there. Nothing changed."); await c.end(); process.exit(0); }
await c.query("begin");
await c.query(readFileSync("db/schema.sql", "utf8"));
await c.query("insert into program(id,config) values (1,$1)", [JSON.stringify(comfortAssist)]);
await c.query("insert into users(name,email,role) values ($1,$2,'opae_admin')", [ADMIN_NAME, ADMIN_EMAIL]);
const key = randomToken();
await c.query("insert into api_keys(name,key_hash) values ('EmpowerSaves',$1)", [await sha256(key)]);
if (APP_LOGIN) await c.query(`grant cm_api to ${pg.escapeIdentifier(APP_LOGIN)}`);
await c.query("commit");
await c.end();
console.log("Database ready.\nEmpowerSaves API key (shown once, store it safely): " + key);
