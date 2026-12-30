import type { PGlite } from "@electric-sql/pglite";
import type { Pool } from "pg";

export type Row = Record<string, any>;
export interface Q { (sql: string, params?: unknown[]): Promise<Row[]> }
/** Who a transaction acts for. Row-level security in the database reads these values. */
export interface Ctx { role: string; actor: string; userId?: string | null; orgId?: string | null; caseId?: string | null }
export interface Db { tx<T>(ctx: Ctx | null, fn: (q: Q) => Promise<T>): Promise<T>; close(): Promise<void> }

async function assume(q: Q, ctx: Ctx | null) {
  await q("set local role cm_api");
  await q("select set_config('app.role',$1,true), set_config('app.actor',$2,true), set_config('app.user_id',$3,true), set_config('app.org_id',$4,true), set_config('app.case_id',$5,true)",
    [ctx?.role ?? "", ctx?.actor ?? "", ctx?.userId ?? "", ctx?.orgId ?? "", ctx?.caseId ?? ""]);
}

export function pgliteDb(pg: PGlite): Db {
  return {
    tx: (ctx, fn) => pg.transaction(async (t) => {
      const q: Q = async (sql, params) => (await t.query(sql, params as any[], { parsers: { 1082: (s: string) => s } })).rows as Row[];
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
