import { readFileSync } from "node:fs";
import { PGlite } from "@electric-sql/pglite";
import { expect, it } from "vitest";
import { sampleApp } from "../src/server/setup";
it("fills the trial with sample cases through the real API", async () => {
  const s = await sampleApp(await PGlite.create(), readFileSync("db/schema.sql", "utf8"), { baseUrl: "http://test", key: btoa("k".repeat(32)), seed: true, today: "2026-12-30" });
  expect(await s.owner("select t.template, count(*)::int n from cases c join case_types t on t.id=c.type_id group by 1 order by 1")).toEqual([{ template: "community_outreach", n: 5 }, { template: "emergency_assistance", n: 7 }, { template: "home_repair", n: 16 }, { template: "workforce", n: 8 }]);
}, 60000);
