import { HTTPException } from "hono/http-exception";
import { z } from "zod";
import type { Row } from "./db";

export const fail = (status: 400 | 401 | 403 | 404 | 409 | 422, message: string): never => { throw new HTTPException(status, { message }); };
export const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Use a date like 2027-01-31").refine((s) => !Number.isNaN(Date.parse(s)) && new Date(s).toISOString().startsWith(s), "That date doesn't exist");
export const text = (max = 200) => z.string().trim().min(1, "This is needed").max(max);
export const opt = (max = 200) => z.string().trim().max(max).nullish().transform((s) => s || null);
const csvCell = (v: unknown) => {
  let s = v == null ? "" : typeof v === "object" ? JSON.stringify(v) : String(v);
  if (/^[=+\-@\t\r]/.test(s) && typeof v !== "number") s = "'" + s; // keep spreadsheets from running it as a formula
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};
export const csv = (rows: Row[], head = Object.keys(rows[0] ?? { no_rows: 1 })) => [head.map(csvCell).join(","), ...rows.map((r) => head.map((h) => csvCell(r[h])).join(","))].join("\r\n") + "\r\n";
