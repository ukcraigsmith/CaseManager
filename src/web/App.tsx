import { useCallback, useEffect, useState } from "react";
import { ApiError, env, get, sampleSignIn, signOut, useApplyLink } from "./api";
import { MeContext, ROLES, useLoad, type Me, Loading, useAct } from "./ui";
import { CaseList, NewCase, Work } from "./Cases";
import { CasePage } from "./CasePage";
import { Apply } from "./Apply";
import { Funding, Overview, Reports } from "./Money";
import { HandOffs, Organizations, People, Rules } from "./Admin";

const useHash = () => { const [h, set] = useState(location.hash.slice(1)); useEffect(() => { const f = () => set(location.hash.slice(1)); addEventListener("hashchange", f); return () => removeEventListener("hashchange", f); }, []); return h; };
const OPAE = [["overview", "Overview"], ["cases", "Cases"], ["funding", "Funding"], ["reports", "Reports"], ["organizations", "Organizations"], ["people", "People"], ["rules", "Program rules"], ["handoffs", "Hand-offs"]];
const NAV: Record<string, string[][]> = {
  opae_admin: OPAE, opae_viewer: OPAE,
  agency_manager: [["work", "My work"], ["cases", "Cases"], ["funding", "Funding"], ["reports", "Reports"], ["people", "People"]],
  agency_staff: [["work", "My work"], ["cases", "Cases"], ["funding", "Funding"], ["reports", "Reports"]],
  contractor: [["work", "My jobs"]], inspector: [["work", "My visits"]],
};

export function App() {
  const hash = useHash();
  const token = hash.startsWith("apply-") ? hash.slice(6) : null;
  useApplyLink(token);
  const [me, setMe] = useState<Me | null>(), [error, setError] = useState("");
  const refresh = useCallback(async () => {
    try { setMe(await get<Me>("/me")); setError(""); } catch (e) { if (e instanceof ApiError && e.status === 401) { setMe(null); setError(token ? e.message : ""); } else setError((e as Error).message); }
  }, [token]);
  useEffect(() => { setMe(undefined); void refresh(); }, [refresh]);
  if (error && !me) return <main className="solo"><h1>{token ? "This link doesn't work" : "Something went wrong"}</h1><p>{error}</p></main>;
  if (me === undefined || (me && !!token !== (me.role === "applicant"))) return <main className="solo"><Loading /></main>;
  if (me === null) return <SignIn done={refresh} />;
  const ctx = { me, refresh };
  if (token) return <MeContext.Provider value={ctx}><Apply /></MeContext.Provider>;
  const nav = NAV[me.role]!, page = hash.startsWith("case-") || hash === "new-case" ? hash : nav.some((n) => n[0] === hash) ? hash : nav[0]![0]!;
  const View = { overview: Overview, work: Work, cases: CaseList, funding: Funding, reports: Reports, organizations: Organizations, people: People, rules: Rules, handoffs: HandOffs, "new-case": NewCase }[page];
  return <MeContext.Provider value={ctx}>
    <a className="skip" href="#main" onClick={(e) => { e.preventDefault(); document.getElementById("main")!.focus(); }}>Skip to content</a>
    <div className="shell">
      <div className="side">
        <a className="brand" href={"#" + nav[0]![0]}>Comfort Assist<span>Case manager</span></a>
        <nav aria-label="Main">{nav.map(([k, l]) => <a key={k} href={"#" + k} aria-current={page === k || (k === "cases" && (page.startsWith("case-") || page === "new-case")) ? "page" : undefined}>{l}</a>)}</nav>
        <div className="who"><strong>{me.name}</strong><span>{ROLES[me.role]}{me.orgName ? `, ${me.orgName}` : ""}</span><button className="link" onClick={async () => { await signOut(); location.hash = ""; setMe(null); }}>{env.demo ? "Switch person" : "Sign out"}</button></div>
      </div>
      <main id="main" tabIndex={-1}>{page.startsWith("case-") ? <CasePage key={page} id={page.slice(5)} /> : View ? <View /> : null}</main>
    </div>
  </MeContext.Provider>;
}

function SignIn({ done }: { done: () => Promise<void> }) {
  const { data, error } = useLoad<{ sample: boolean; sso: boolean }>("/sign-in");
  const people = useLoad<any[]>(data?.sample ? "/sample-users" : null), act = useAct(done);
  return <main className="solo signin"><h1>Comfort Assist Case Manager</h1>
    {!data ? <Loading error={error} /> : data.sso ? <><p>Use your work account.</p><a className="btn" href="/auth/login">Sign in</a></> : <>
      <p>This copy runs on made-up households. Pick a person to see what their role sees.</p>{act.note}
      <ul className="picker">{people.data?.map((u) => <li key={u.email}><button disabled={act.busy} onClick={() => act.run(() => sampleSignIn(u.email))}><strong>{u.name}</strong><span>{ROLES[u.role]}</span><span className="muted">{u.org ?? "Ohio Partners for Affordable Energy"}</span></button></li>)}</ul></>}
  </main>;
}
