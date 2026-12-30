import { readFileSync, existsSync, mkdirSync, writeFileSync } from "node:fs";
import { randomBytes, createHash } from "node:crypto";
import { serve } from "@hono/node-server";
import { serveStatic } from "@hono/node-server/serve-static";
import { Hono } from "hono";
import pgPkg from "pg";
import { createApp } from "./app";
import { Vault } from "./crypto";
import { poolDb } from "./db";

const env = process.env;
const port = Number(env.PORT ?? 3000);
const baseUrl = (env.BASE_URL ?? `http://localhost:${port}`).replace(/\/$/, "");
const need = (k: string) => env[k] || (() => { console.error(`${k} is not set. See .env.example.`); process.exit(1); })();

let api;
if (env.DATABASE_URL) {
  pgPkg.types.setTypeParser(1082, (s) => s); pgPkg.types.setTypeParser(20, Number);
  const pool = new pgPkg.Pool({ connectionString: need("DATABASE_URL"), max: 10 });
  const dataKey = need("DATA_KEY");
  const { openId } = await import("./oidc");
  const oidc = await openId({ issuer: need("OIDC_ISSUER"), clientId: need("OIDC_CLIENT_ID"), clientSecret: need("OIDC_CLIENT_SECRET"), redirectUri: baseUrl + "/auth/callback",
    cookieKey: createHash("sha256").update("sign-in:" + dataKey).digest(), requireMfa: env.OIDC_REQUIRE_MFA !== "false" });
  api = createApp({ db: poolDb(pool), vault: await Vault.open(dataKey), baseUrl, sampleSignIn: false, oidc });
} else {
  // No database configured: run on sample data kept in .data, with a sign-in page that lets you pick a person.
  const { PGlite } = await import("@electric-sql/pglite");
  const { sampleApp } = await import("./setup");
  const fresh = !existsSync(".data/key");
  mkdirSync(".data", { recursive: true });
  const key = fresh ? randomBytes(32).toString("base64") : readFileSync(".data/key", "utf8");
  if (fresh) console.log("Creating sample data. This takes a few seconds.");
  const s = await sampleApp(await PGlite.create(".data/pg"), readFileSync("db/schema.sql", "utf8"), { baseUrl, key, seed: fresh });
  if (fresh) writeFileSync(".data/key", key, { mode: 0o600 });
  api = s.app;
}
const app = new Hono();
app.use("*", async (c, next) => {
  await next();
  c.header("Content-Security-Policy", "default-src 'self'; img-src 'self' data: blob:; style-src 'self' 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'");
  if (baseUrl.startsWith("https:")) c.header("Strict-Transport-Security", "max-age=31536000");
});
app.get("/healthz", (c) => c.text("ok"));
app.route("/", api);
app.use("*", serveStatic({ root: "dist/web" }));
serve({ fetch: app.fetch, port, hostname: env.HOST ?? (env.DATABASE_URL ? "0.0.0.0" : "127.0.0.1") }, () => console.log(`Case manager is running at ${baseUrl}`));
