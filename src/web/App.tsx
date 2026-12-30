import { useCallback, useEffect, useState } from "react";
import { SAMPLE_OPERATOR, SAMPLE_WORKSPACES } from "../samples";
import { ROLES } from "../templates/common";
import { Organizations, Partners, People, Roles, Workspaces } from "./Admin";
import { ApiError, env, get, sampleSignIn, signOut, useApplyLink } from "./api";
import { Apply } from "./Apply";
import { CasePage } from "./CasePage";
import { NewCase, TypeCases, Work } from "./Cases";
import { Funding, Overview, Reports } from "./Money";
import { Library, Setup } from "./Setup";
import { Hours, Mine, Shifts, Team } from "./Volunteering";
import { Loading, MeContext, useAct, useLoad, type Me } from "./ui";

const useHash = () => { const [h, set] = useState(location.hash.slice(1)); useEffect(() => { const f = () => set(location.hash.slice(1)); addEventListener("hashchange", f); return () => removeEventListener("hashchange", f); }, []); return h; };
const start = (me: Me) => me.scope === "operator" ? "workspaces" : me.scope === "all" && (me.admin || me.readOnly) ? (me.types.find((t) => t.config) ? `overview/${me.types.find((t) => t.config)!.id}` : "types") : me.volunteering === "volunteer" ? "volunteer" : me.volunteering === "coordinator" && me.scope === "assigned" ? "shifts" : "work";

export function App() {
  const hash = useHash(), token = hash.startsWith("apply-") ? hash.slice(6) : null;
  useApplyLink(token);
  const [me, setMe] = useState<Me | null>(), [error, setError] = useState("");
  const refresh = useCallback(async () => {
    try { setMe(await get<Me>("/me")); setError(""); } catch (e) { if (e instanceof ApiError && e.status === 401) { setMe(null); setError(token ? e.message : ""); } else setError((e as Error).message); }
  }, [token]);
  useEffect(() => { setMe(undefined); void refresh(); }, [refresh]);
  if (error && !me) return <main className="solo"><h1>{token ? "This link doesn't work" : "Something went wrong"}</h1><p>{error}</p></main>;
  if (me === undefined || (me && !!token !== (me.scope === "applicant"))) return <main className="solo"><Loading /></main>;
  if (me === null) return <SignIn done={refresh} />;
  const ctx = { me, refresh };
  if (token) return <MeContext.Provider value={ctx}><Apply /></MeContext.Provider>;
  const [page, id, tab] = (hash || start(me)).split("/") as [string, string?, string?], live = me.types.filter((t) => t.config), staff = me.scope === "all" || me.scope === "org";
  const nav: [string, [string, string, boolean][]][] = me.scope === "operator" ? [["", [["workspaces", "Workspaces", page === "workspaces"]]]] : [
    ["", me.readOnly || (me.volunteering && me.scope === "assigned") ? [] : [["work", "My work", page === "work"]]],
    ["Volunteering", me.volunteering === "volunteer" ? [["volunteer", "My volunteering", page === "volunteer" || page === "case"]] : me.volunteering === "coordinator" ? [["shifts", "Shifts", page === "shifts"], ["volunteers", "Volunteers", page === "volunteers"], ["hours", "Hours", page === "hours"]] : []],
    ...(staff ? [["Cases", live.map((t) => [`${me.scope === "all" && (me.admin || me.readOnly) ? "overview" : "cases"}/${t.id}`, t.config!.name, id === t.id && ["overview", "cases", "funding", "reports", "new"].includes(page)] as [string, string, boolean])] as [string, [string, string, boolean][]]] : []),
    ["Set up", [...(me.admin ? [["types", "Kinds of case", ["types", "setup"].includes(page)]] : []), ...(me.admin || me.managesPeople ? [["people", "People", page === "people"]] : []), ...(me.admin ? [["roles", "Roles", page === "roles"], ["organizations", "Partner organizations", page === "organizations"], ["partners", "Connected systems", page === "partners"]] : [])] as [string, string, boolean][]],
  ];
  const known = id ? me.types.some((t) => t.id === id && (t.config || page === "setup")) : false;
  const view = me.scope === "operator" ? <Workspaces /> : page === "case" && id ? <CasePage key={id} id={id} /> : staff && known && page === "cases" ? <TypeCases key={id} id={id!} /> : staff && known && page === "overview" ? <Overview key={id} id={id!} /> : staff && known && page === "funding" ? <Funding key={id} id={id!} /> : staff && known && page === "reports" ? <Reports key={id} id={id!} /> : staff && known && page === "new" ? <NewCase key={id} id={id!} />
    : me.admin && page === "types" ? <Library /> : me.admin && known && page === "setup" ? <Setup key={id} id={id!} tab={tab ?? "basics"} /> : (me.admin || me.managesPeople) && page === "people" ? <People /> : me.admin && page === "roles" ? <Roles /> : me.admin && page === "organizations" ? <Organizations /> : me.admin && page === "partners" ? <Partners /> : me.volunteering === "coordinator" && page === "shifts" ? <Shifts /> : me.volunteering === "coordinator" && page === "volunteers" ? <Team /> : me.volunteering === "coordinator" && page === "hours" ? <Hours /> : me.volunteering === "volunteer" ? <Mine /> : me.volunteering && me.scope === "assigned" ? <Shifts /> : <Work />;
  return <MeContext.Provider value={ctx}>
    <a className="skip" href="#main" onClick={(e) => { e.preventDefault(); document.getElementById("main")!.focus(); }}>Skip to content</a>
    <div className="shell">
      <div className="side">
        <a className="brand" href={"#" + start(me)}>{me.workspace ?? "Platform"}<span>Case manager</span></a>
        <nav aria-label="Main">{nav.filter((g) => g[1].length).map(([h, links]) => <div key={h}>{h && <p>{h}</p>}{links.map(([k, l, on]) => <a key={k} href={"#" + k} aria-current={on ? "page" : undefined}>{l}</a>)}</div>)}</nav>
        <div className="who"><strong>{me.name}</strong><span>{me.roleLabel}{me.orgName ? `, ${me.orgName}` : ""}</span><button className="link" onClick={async () => { await signOut(); location.hash = ""; setMe(null); }}>{env.demo ? "Switch person" : "Sign out"}</button></div>
      </div>
      <main id="main" tabIndex={-1}>{view}</main>
    </div>
  </MeContext.Provider>;
}

function SignIn({ done }: { done: () => Promise<void> }) {
  const { data, error } = useLoad<{ sample: boolean; sso: boolean }>("/sign-in"), act = useAct(done);
  const pick = (name: string, email: string, role: string) => <li key={email}><button disabled={act.busy} onClick={() => act.run(() => sampleSignIn(email))}><strong>{name}</strong><span>{role}</span></button></li>;
  return <main className="solo signin"><h1>Case manager</h1>
    {!data ? <Loading error={error} /> : data.sso ? <><p>Use your work account.</p><a className="btn" href="/auth/login">Sign in</a></> : <>
      <p>This copy runs on made-up people and organizations. Pick someone to see what their role sees. Each workspace is a separate customer.</p>{act.note}
      {SAMPLE_WORKSPACES.map((w) => <section key={w.slug}><h2>{w.name}</h2><p className="muted">{w.note}</p><ul className="picker">{w.people.map(([n, e, r]) => pick(n, e, ROLES[r].label))}</ul></section>)}
      <section><h2>The platform itself</h2><p className="muted">Creates workspaces for new customers, and can't open their cases.</p><ul className="picker">{pick(SAMPLE_OPERATOR[0], SAMPLE_OPERATOR[1], "Platform operator")}</ul></section></>}
  </main>;
}
