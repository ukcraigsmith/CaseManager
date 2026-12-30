import { createContext, useCallback, useContext, useEffect, useId, useRef, useState, type FormEvent, type ReactNode } from "react";
import type { CaseConfig, Role } from "../domain/config";
import { stageOf } from "../domain/config";
import { get } from "./api";

export interface CaseType { id: string; version: number; active: boolean; changed: boolean; draftName?: string; config: CaseConfig | null }
export interface Me { id: string; name: string; email: string; scope: "all" | "org" | "assigned" | "applicant" | "operator"; admin: boolean; readOnly: boolean; managesPeople: boolean; volunteering: "" | "volunteer" | "coordinator"; role: string; roleLabel: string; roles: Role[]; orgId: string | null; orgName: string | null; workspace?: string; caseId?: string; today: string; types: CaseType[] }
export const MeContext = createContext<{ me: Me; refresh: () => Promise<void> }>(null as any);
export const useMe = () => useContext(MeContext).me;
export const useRefresh = () => useContext(MeContext).refresh;
/** The published configuration of one kind of case. */
export const useType = (id: string) => useMe().types.find((t) => t.id === id)?.config ?? null;
export const roleName = (me: Me, key: string) => me.roles.find((r) => r.key === key)?.label ?? key;

export const money = (c: number | null | undefined, exact = false) => c == null ? "–" : (c / 100).toLocaleString("en-US", { style: "currency", currency: "USD", maximumFractionDigits: exact || c % 100 ? 2 : 0, minimumFractionDigits: exact || c % 100 ? 2 : 0 });
export const date = (d: string | null | undefined) => !d ? "–" : new Date(d.length === 10 ? d + "T12:00:00" : d).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" });
export const dateTime = (d: string) => new Date(d).toLocaleString("en-US", { month: "short", day: "numeric", year: "numeric", hour: "numeric", minute: "2-digit" });
export const toCents = (v: FormDataEntryValue | null) => { const n = Number(String(v ?? "").replace(/[$,\s]/g, "")); return Number.isFinite(n) ? Math.round(n * 100) : NaN; };
export const plural = (n: number, one: string, many = one + "s") => `${n.toLocaleString("en-US")} ${n === 1 ? one : many}`;

export function useLoad<T = any>(path: string | null) {
  const [s, set] = useState<{ data?: T; error?: string }>({});
  const seq = useRef(0);
  const load = useCallback(async () => {
    if (!path) return;
    const n = ++seq.current;
    try { const data = await get<T>(path); if (n === seq.current) set({ data }); }
    catch (e) { if (n === seq.current) set((o) => ({ ...o, error: (e as Error).message })); }
  }, [path]);
  useEffect(() => { void load(); }, [load]);
  return { ...s, reload: load };
}
export function Loading({ error, retry }: { error?: string; retry?: () => void }) {
  return error ? <p className="alert" role="alert">{error} {retry && <button className="link" onClick={retry}>Try again</button>}</p> : <p className="muted" role="status">Loading…</p>;
}

/** Runs one server action at a time and shows what went wrong next to the control that caused it. */
export function useAct(done?: () => unknown) {
  const [busy, setBusy] = useState(false), [error, setError] = useState("");
  const run = async (fn: () => Promise<unknown>) => {
    if (busy) return false;
    setBusy(true); setError("");
    try { await fn(); await done?.(); return true; } catch (e) { setError((e as Error).message); return false; } finally { setBusy(false); }
  };
  return { busy, run, note: error ? <p className="alert" role="alert">{error}</p> : null };
}
export function Form({ children, onSend, label, done, className = "", quiet, extra }: { children?: ReactNode; onSend: (f: FormData, el: HTMLFormElement) => Promise<unknown>; label: string; done?: () => unknown; className?: string; quiet?: boolean; extra?: ReactNode }) {
  const act = useAct(done);
  const submit = async (e: FormEvent<HTMLFormElement>) => { e.preventDefault(); const el = e.currentTarget; await act.run(() => onSend(new FormData(el), el)); };
  return <form onSubmit={submit} className={"form " + className}>{children}{act.note}<div className="actions"><button className={quiet ? "btn quiet" : "btn"} disabled={act.busy}>{act.busy ? "Saving…" : label}</button>{extra}</div></form>;
}
export function Button({ children, act, done, className = "btn quiet" }: { children: ReactNode; act: () => Promise<unknown>; done?: () => unknown; className?: string }) {
  const a = useAct(done);
  return <span className="inline"><button type="button" className={className} disabled={a.busy} onClick={() => a.run(act)}>{children}</button>{a.note}</span>;
}
interface FieldProps { label: string; name: string; hint?: string; type?: string; value?: string | number | null; required?: boolean; options?: (string | [string, string])[]; needed?: boolean; area?: boolean; wide?: boolean; min?: string | number; max?: string | number; step?: number; inputMode?: "decimal" | "numeric" | "tel" | "email"; autoComplete?: string; onChange?: (v: string) => void }
export function Field({ label, name, hint, type = "text", value, required, needed, options, area, wide, onChange, ...rest }: FieldProps) {
  const id = useId(), common = { id, name, required, defaultValue: value ?? "", "aria-describedby": hint ? id + "h" : undefined, onChange: (e: any) => onChange?.(e.target.value) };
  return <div className={"field" + (wide || area ? " wide" : "")}>
    <label htmlFor={id}>{label}{!required && !needed && !options && <span className="muted"> (optional)</span>}</label>
    {options ? <select {...common}><option value="">Choose…</option>{options.map((o) => { const [v, l] = Array.isArray(o) ? o : [o, o]; return <option key={v} value={v}>{l}</option>; })}</select>
      : area ? <textarea rows={3} {...common} /> : <input type={type} {...common} {...rest} />}
    {hint && <p id={id + "h"} className="hint">{hint}</p>}
  </div>;
}
export function Page({ title, children, aside, sub }: { title: string; children: ReactNode; aside?: ReactNode; sub?: ReactNode }) {
  const h = useRef<HTMLHeadingElement>(null);
  useEffect(() => { document.title = title + " · Case manager"; h.current?.focus({ preventScroll: true }); window.scrollTo(0, 0); }, [title]);
  return <><header className="page-head"><div><h1 ref={h} tabIndex={-1}>{title}</h1>{sub && <div className="sub">{sub}</div>}</div>{aside}</header>{children}</>;
}
export const Section = ({ title, children, aside }: { title: string; children: ReactNode; aside?: ReactNode }) => <section className="card"><div className="card-head"><h2>{title}</h2>{aside}</div>{children}</section>;
export function StageTag({ cfg, stage }: { cfg: CaseConfig | null; stage: string }) { const s = cfg && stageOf(cfg, stage); return <span className={"tag s-" + (s?.kind ?? "open")}>{s?.label ?? stage}</span>; }
export const Tag = ({ kind, children }: { kind: "good" | "warn" | "bad" | "plain"; children: ReactNode }) => <span className={"tag t-" + kind}>{children}</span>;

export interface Col { h: string; cell: (r: any) => ReactNode; num?: boolean }
/** A table on wide screens and a stack of labelled rows on phones. */
export function Table({ cols, rows, empty, caption }: { cols: Col[]; rows: any[]; empty: string; caption: string }) {
  if (!rows.length) return <p className="muted">{empty}</p>;
  return <table><caption className="sr">{caption}</caption><thead><tr>{cols.map((c) => <th key={c.h} scope="col" className={c.num ? "num" : ""}>{c.h}</th>)}</tr></thead>
    <tbody>{rows.map((r, i) => <tr key={r.id ?? i}>{cols.map((c) => <td key={c.h} data-l={c.h} className={c.num ? "num" : ""}>{c.cell(r)}</td>)}</tr>)}</tbody></table>;
}
export function daysAtStep(since: string) { return Math.max(0, Math.floor((Date.now() - Date.parse(since)) / 864e5)); }
export const overdue = (cfg: CaseConfig | null, row: any) => { const t = cfg && stageOf(cfg, row.stage)?.targetDays; return !!t && daysAtStep(row.stage_since) > t; };
export function Age({ row, cfg }: { row: any; cfg: CaseConfig | null }) {
  const target = cfg && stageOf(cfg, row.stage)?.targetDays, d = daysAtStep(row.stage_since);
  return target && d > target ? <span className="late">{plural(d, "day")}, {d - target} over</span> : <>{d ? plural(d, "day") : "Today"}</>;
}
