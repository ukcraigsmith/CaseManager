import type { PGlite } from "@electric-sql/pglite";
import type { Pool } from "pg";

export type Row = Record<string, any>;
export interface Q { (sql: string, params?: unknown[]): Promise<Row[]> }
/** Who a transaction acts for. Row-level security in the database reads these values. */
export interface Ctx { scope: "all" | "org" | "assigned" | "applicant" | "system" | "operator"; actor: string; ws?: string | null; userId?: string | null; orgId?: string | null; caseId?: string | null; admin?: boolean; volunteering?: "" | "volunteer" | "coordinator"; readOnly?: boolean; people?: boolean }
export interface Db { tx<T>(ctx: Ctx | null, fn: (q: Q) => Promise<T>): Promise<T>; close(): Promise<void> }

async function assume(q: Q, ctx: Ctx | null) {
  await q("set local role cm_api");
  const yes = (b?: boolean) => (b ? "yes" : "");
  await q(`select ${["scope", "actor", "ws", "user_id", "org_id", "case_id", "admin", "readonly", "people", "volunteering"].map((k, i) => `set_config('app.${k}',$${i + 1},true)`).join(",")}`,
    [ctx?.scope ?? "", ctx?.actor ?? "", ctx?.ws ?? "", ctx?.userId ?? "", ctx?.orgId ?? "", ctx?.caseId ?? "", yes(ctx?.admin), yes(ctx?.readOnly), yes(ctx?.people), ctx?.volunteering ?? ""]);
}

export function pgliteDb(pg: PGlite): Db {
  return {
    tx: (ctx, fn) => pg.transaction(async (t) => {
      const q: Q = async (sql, params) => (await t.query(sql, params as any[], { parsers: { 1082: (s: string) => s, 20: Number } })).rows as Row[];
      await assume(q, ctx);
      return fn(q);
    }) as any,
    close: () => pg.close(),
  };
}

export function poolDb(pool: Pool): Db {
  pool.on("error", (e) => console.error("idle database connection lost:", e.message)); // without this, a database restart would stop the server
  return {
    async tx(ctx, fn) {
      const c = await pool.connect();
      try {
        await c.query("begin");
        const q: Q = async (sql, params) => (await c.query(sql, params as any[])).rows;
        await assume(q, ctx);
        const out = await fn(q);
        await c.query("commit");
        c.release();
        return out;
      } catch (e) {
        try { await c.query("rollback"); c.release(); } catch { c.release(true); }
        throw e;
      }
    },
    close: () => pool.end(),
  };
}
