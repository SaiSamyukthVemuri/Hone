import React, { useState } from "react";
import { createRoot } from "react-dom/client";
import { compareTreatments, demoHistory } from "../../lib/treatment-review/intelligence";
import { inspectScreen, demoScreen, confirmScreen } from "../../lib/treatment-review/capture";
import { reviewClaim, demoClaim } from "../../lib/treatment-review/claims";
import { founderMetrics, demoStudios } from "../../lib/treatment-review/metrics";

declare const __TRANSCRIPT__: string | null;

function Intelligence() {
  const [changes, filter] = useState(false);
  return <>
    <h1>What changed since last time?</h1>
    <p>Each area uses its own two most recent finalized visits.</p>
    <button aria-pressed={changes} onClick={() => filter(!changes)}>Changes only</button>
    {compareTreatments(demoHistory).map(area => {
      const fields = area.fields.filter(f => !changes || f.changed);
      return <article key={area.area}>
        <h2>{area.area} · {area.visits} {area.visits === 1 ? "visit" : "visits"}</h2>
        <p>{area.previous ? area.previous.startedAt.slice(0,10) + " → " : "First recorded visit · "}{area.latest.startedAt.slice(0,10)}</p>
        {area.warning && <p>{area.warning}</p>}
        {!fields.length && !area.warning && <p>No comparable changes.</p>}
        {fields.map(f => <div className="row" key={f.label}>
          <span>{f.changed ? <mark>{f.label}</mark> : f.label}</span>
          <b>{area.previous && (f.before ?? "Unrecorded") + " → "}{f.after ?? "Unrecorded"}</b>
        </div>)}
      </article>;
    })}
  </>;
}

function Capture() {
  const [text, edit] = useState(__TRANSCRIPT__ ?? demoScreen);
  const [checked, check] = useState<string | null>(null);
  const screen = inspectScreen(text);
  return <>
    <h1>Review machine readings</h1>
    <p>Senior 3G · Thermo Flash. Compare each field with the screen. This preview cannot write to a chart.</p>
    <article>
      <label>{__TRANSCRIPT__ === null ? "Sample transcription" : "Local OCR transcription"}
        <textarea rows={6} maxLength={8192} value={text} spellCheck={false}
          onChange={event => { edit(event.target.value); check(null); }}/>
      </label>
      {screen.fields.map(f => <div className="row" key={f.key}><span>{f.label}</span>
        <b>{f.value === null ? "Check reading" : f.value + " " + f.unit}</b></div>)}
      <p role="status">{!screen.identified ? "Check the machine and mode." : !screen.complete ?
        "Resolve missing, duplicate or unexpected readings." : confirmScreen(text, checked) ?
        "Reviewed locally. Nothing saved." : "Transcription only. Device limits are unverified."}</p>
      <button className="primary" disabled={!screen.complete || checked === text} onClick={() => check(text)}>Confirm transcription</button>
    </article>
  </>;
}

function Claims() {
  const [denied, toggle] = useState(false);
  const report = reviewClaim(denied ? { ...demoClaim, status: "denied", missing: [],
    reason: "Documentation requested", snapshot: { ...demoClaim.snapshot, approval: null } } : demoClaim);
  return <>
    <h1>{report.heading}</h1>
    <p>{report.summary}</p>
    <button aria-pressed={denied} onClick={() => toggle(!denied)}>Denial example</button>
    {report.findings.map((f,i) => <article key={i}><h2>{f.source}</h2>{f.action}</article>)}
    <small>Review only. No insurer contact or coverage decision.</small>
  </>;
}

function Metrics() {
  const m = founderMetrics(demoStudios);
  const cards = [
    ["Paying studios", m.paidStudios], ["Free studios", m.freeStudios],
    ["Monthly recurring revenue", "USD $" + m.mrrCents.USD / 100],
    ["Monthly recurring revenue", "CAD $" + m.mrrCents.CAD / 100],
    ["Studios charting", m.weeklyChartingStudios], ["Paid studios charting", m.weeklyPaidChartingStudios],
    ["Charting retention", m.retentionPercent + "%"], ["Finalized charts", m.charts],
    ["Median active chart time", m.medianChartSeconds + " s"],
  ];
  return <>
    <h1>Independent studios</h1>
    <p>Sample week compared with the previous seven days. Excludes internal and test studios.</p>
    <div className="grid">{cards.map(([label,value],i) => <article key={i}><small>{label}</small><b>{value}</b></article>)}</div>
    <p>{m.retainedStudios} of {m.previousChartingStudios} previously active studios charted again. Timing covers {m.timedCharts} of {m.charts} charts.</p>
  </>;
}

const panels = { Intelligence, Capture, Claims, Metrics };
function Review() {
  const [page, select] = useState<keyof typeof panels>(__TRANSCRIPT__ === null ? "Intelligence" : "Capture");
  const Panel = panels[page];
  return <>
    <header><strong>Hone</strong><small>Offline review · {__TRANSCRIPT__ === null ? "Synthetic data" : "Local OCR and sample records"}</small></header>
    <nav aria-label="Review sections">{(Object.keys(panels) as (keyof typeof panels)[]).map(name =>
      <button key={name} aria-pressed={page === name} onClick={() => select(name)}>{name}</button>)}</nav>
    <Panel/>
  </>;
}
createRoot(document.getElementById("root")!).render(<Review/>);
