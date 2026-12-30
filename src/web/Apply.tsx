import { useEffect, useRef, useState } from "react";
import { shown } from "../domain/engine";
import { env, send } from "./api";
import { Documents } from "./CasePage";
import { Ask, Facts, scopeFor, valuesOf } from "./forms";
import { Loading, useLoad, useMe } from "./ui";

/** What an applicant sees from their private link: the forms, documents and submit action the configuration shares with them. */
export function Apply() {
  const me = useMe(), cfg = me.types[0]?.config, { data: d, error, reload } = useLoad<any>("/cases/" + me.caseId), [step, setStep] = useState(0), h = useRef<HTMLHeadingElement>(null);
  useEffect(() => { document.title = cfg?.portal?.heading ?? "Application"; h.current?.focus({ preventScroll: true }); scrollTo(0, 0); }, [step, cfg]);
  if (!d || !cfg?.portal) return <main className="solo"><Loading error={error} retry={reload} /></main>;
  const p = cfg.portal, docs = cfg.documents.length > 0, steps = [...cfg.sections.map((s) => s.label), ...(docs ? ["Documents"] : []), "Check and submit"], last = steps.length - 1, open = d.case.stage === cfg.stages[0]!.key, submit = cfg.actions.find((a) => a.key === p.submit), offer = d.offers.find((o: any) => o.key === p.submit);
  const values = valuesOf(d), scope = (v: object) => scopeFor(cfg, { ...values, ...v }, me.today, d), next = async () => { await reload(); setStep((s) => s + 1); }, section = cfg.sections[step];
  return <div className="apply"><header><div className="brand">{me.workspace ?? cfg.name}<span>{cfg.name}</span></div>{env.demo && <a href="#">Leave the applicant view</a>}</header>
    <main id="main">{!open ? <><h1>Thank you</h1><p>{p.done || "We have your answers."}</p><p>Your number is <strong>{d.case.number}</strong>.</p></> : <>
      {step === 0 && <><p className="lead">{p.heading}</p>{p.intro && <p>{p.intro}</p>}</>}
      <ol className="steps">{steps.map((s, i) => <li key={s} className={i < step ? "done" : i === step ? "now" : ""} aria-current={i === step ? "step" : undefined}>{s}</li>)}</ol>
      <h1 ref={h} tabIndex={-1}>{steps[step]}</h1>
      <div className="card">
        {section && <>{section.help && <p>{section.help}</p>}<Ask key={section.key} fields={section.fields} base={values} initial={d.sections[section.key] ?? {}} scope={scope} label="Save and continue" done={next} onSend={(v) => send("PUT", `/cases/${me.caseId}/sections/${section.key}`, v)} /></>}
        {docs && step === last - 1 && <><Documents d={d} cfg={cfg} editable reload={reload} /><button className="btn" onClick={() => setStep(last)}>Continue</button></>}
        {step === last && <>{cfg.sections.map((s) => <section key={s.key}><h2>{s.label}</h2><Facts fields={s.fields.filter((f) => shown(f, scope({})))} values={d.sections[s.key] ?? {}} scope={scope({})} /></section>)}
          {offer?.blocked.length ? <p className="alert">{offer.blocked.join(". ")}</p> : submit && <Ask strict fields={submit.ask} scope={scope} label={submit.label} done={reload} onSend={(answers) => send("POST", `/cases/${me.caseId}/act/${submit.key}`, { answers })}>{p.certify && <p>{p.certify}</p>}</Ask>}</>}
        {step > 0 && <p><button className="link" onClick={() => setStep(step - 1)}>Back</button></p>}
      </div></>}</main></div>;
}
