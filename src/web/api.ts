type Send = (path: string, init: RequestInit) => Promise<Response>;
type Save = (name: string, blob: Blob) => void | Promise<void>;
/** The browser demo swaps these for an in-page server. */
export const env: { send: Send; save: Save; demo: boolean } = {
  send: (p, i) => fetch(p, i),
  save: (name, blob) => { const a = document.createElement("a"); a.href = URL.createObjectURL(blob); a.download = name; a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 1000); },
  demo: false,
};
let applyToken: string | null = null, sampleSession: string | null = null;
export const useApplyLink = (t: string | null) => { applyToken = t; };

export class ApiError extends Error { constructor(public status: number, m: string) { super(m); } }
async function raw(method: string, path: string, body?: unknown) {
  const headers: Record<string, string> = { "x-requested-with": "case-manager" };
  if (applyToken) headers["x-apply-token"] = applyToken; else if (sampleSession) headers["x-sample-session"] = sampleSession;
  if (body !== undefined && !(body instanceof FormData)) headers["content-type"] = "application/json";
  let r: Response;
  try { r = await env.send("/api" + path, { method, headers, body: body === undefined ? undefined : body instanceof FormData ? body : JSON.stringify(body) }); }
  catch { throw new ApiError(0, "Can't reach the server. Check your connection and try again."); }
  if (!r.ok) throw new ApiError(r.status, ((await r.json().catch(() => null)) as any)?.error ?? "Something went wrong. Try again.");
  return r;
}
export const get = async <T = any>(p: string): Promise<T> => (await raw("GET", p)).json();
export const send = async <T = any>(method: string, p: string, body: unknown = {}): Promise<T> => (await raw(method, p, body)).json();
export const download = async (p: string, name: string) => env.save(name, await (await raw("GET", p)).blob());
export async function sampleSignIn(email: string) { const { token } = await send("POST", "/sample-sign-in", { email }); if (env.demo) sampleSession = token; }
export async function signOut() { await send("POST", "/sign-out"); sampleSession = null; }
