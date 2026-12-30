import type { PGlite } from "@electric-sql/pglite";
import { createApp } from "./app";
import { Vault } from "./crypto";
import { pgliteDb, type Q } from "./db";
import { seedBasics, seedCases } from "./seed";

/** The whole application on an in-process Postgres with sample data. Used for local trials, tests and the browser demo. */
export async function sampleApp(pg: PGlite, schema: string, o: { baseUrl: string; today?: string; cases?: boolean; key: string; seed: boolean }) {
  const real = o.today ?? new Date().toISOString().slice(0, 10);
  let now = real;
  const app = createApp({ db: pgliteDb(pg), vault: await Vault.open(o.key), baseUrl: o.baseUrl, sampleSignIn: true, today: () => now });
  const owner: Q = async (sql, p) => (await pg.query(sql, p as any[])).rows as any[];
  if (o.seed) {
    await pg.exec(schema);
    await seedBasics(owner);
    if (o.cases !== false) await seedCases(app, owner, { set: (d) => { now = d; } }, real);
  }
  now = real;
  return { app, owner, setToday: (d: string) => { now = d; } };
}
