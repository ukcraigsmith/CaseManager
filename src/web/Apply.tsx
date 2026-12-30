import { useEffect, useRef, useState } from "react";
import { env, send } from "./api";
import { Answers, Documents, Members } from "./Application";
import { Field, Form, Loading, useLoad, useMe } from "./ui";

const STEPS = ["Your home", "People and income", "Documents", "Check and submit"];
/** What a household sees from its private link. */
export function Apply() {
  const me = useMe(), { data: d, error, reload } = useLoad<any>("/cases/" + me.caseId), [step, setStep] = useState(0), h = useRef<HTMLHeadingElement>(null);
  useEffect(() => { h.current?.focus({ preventScroll: true }); scrollTo(0, 0); }, [step]);
  if (!d) return <main className="solo"><Loading error={error} retry={reload} /></main>;
  const next = async () => { await reload(); setStep((s) => s + 1); };
  const open = d.case.stage === "application", missing = d.required.filter((r: any) => !d.documents.some((x: any) => x.kind === r.key && x.status !== "rejected"));
  return <div className="apply"><header><div className="brand">Comfort Assist<span>Home energy help for Ohio households</span></div>{env.demo && <a href="#">Leave the household view</a>}</header>
    <main id="main">{!open ? <><h1>{d.case.stage === "completed" ? "Work on your home is complete" : "We have your application"}</h1><p>Case number <strong>{d.case.number}</strong>. {d.case.org ? `${d.case.org} will contact you about the next step.` : "We'll match you with an agency near you, and they'll contact you."}</p></> : <>
      <p className="muted">{d.case.first_name} {d.case.last_name}, {d.case.address}, {d.case.city}</p>
      <ol className="steps">{STEPS.map((s, i) => <li key={s} className={i < step ? "done" : i === step ? "now" : ""} aria-current={i === step ? "step" : undefined}>{s}</li>)}</ol>
      <h1 ref={h} tabIndex={-1}>{STEPS[step]}</h1>
      <div className="card">
        {step === 0 && <><p>Your answers are saved each time you continue. You can come back with the same link.</p><Answers d={d} editable reload={next} label="Save and continue" /></>}
        {step === 1 && <><p>List everyone who lives in the home and any income they have.</p><Members key={d.application.household_size} d={d} editable reload={next} label="Save and continue" /></>}
        {step === 2 && <><Documents d={d} editable reload={reload} /><button className="btn" onClick={() => setStep(3)}>Continue</button></>}
        {step === 3 && <>{missing.length > 0 && <p className="alert">Still needed: {missing.map((m: any) => m.label.toLowerCase()).join(", ")}</p>}
          <h2>Your home</h2><Answers d={d} editable={false} reload={reload} /><h2>People and income</h2><Members d={d} editable={false} reload={reload} />
          <Form label="Submit application" done={reload} onSend={(f) => send("POST", `/cases/${d.case.id}/submit`, { certifiedName: f.get("n") })}><Field label="Type your full name to confirm these answers are true and complete" name="n" required autoComplete="name" /></Form></>}
        {step > 0 && <p><button className="link" onClick={() => setStep(step - 1)}>Back</button></p>}
      </div></>}</main></div>;
}
