"use client";

import { useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { fieldControlClass } from "@/components/ui/field";
import { cardDraft } from "@/lib/document-review/draft";
import { reviewText } from "@/lib/document-review/check";
import { prepareImage, scan } from "@/lib/document-review/scan";
import type { Review } from "@/lib/document-review/types";
import type { ReviewProps } from "./DocumentReview";

const instructions = {
  receipt: "Check the vendor, date, currency, tax and total. Attach the receipt separately if you need to keep it.",
  insurance: "Use one document for this client. Review only. Nothing goes to an insurer or into the record.",
  machine: "Include the model, mode and labelled readings. This preview cannot change a chart or machine.",
  card: "Use one client and one visit. For handwriting, select a single line at a time.",
};
const example = {
  receipt: "Vendor: Example Studio\nDate: 2026-01-12\nTotal: CAD 45.20",
  insurance: "Member ID: SYN123\nAuthorization number: AUTH-871",
  machine: "Senior 3G\nThermo Flash\nH.F. time 0.04 s\nH.F. intensity 32%\nPulse 2",
  card: "Client: Lee Park\nArea: Chin\nLast visit: 2026-01-12",
};
const cardLabels = ["Client", "Area", "Last visit", "Probe", "Modality", "Reaction", "Caution", "Notes"];

type Stage = "empty" | "loading" | "ready" | "reading";
type Check = { review: Review; confirmed: boolean };

export default function Reader({ kind, selected, onApply, close }: ReviewProps & { close: () => void }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const job = useRef<AbortController | null>(null);
  const [stage, setStage] = useState<Stage>("empty");
  const [error, setError] = useState("");
  const [text, setText] = useState("");
  const [check, setCheck] = useState<Check>();
  const [line, setLine] = useState(kind === "card" ? "Client" : "");
  const [suggestion, setSuggestion] = useState<string>();
  const [top, setTop] = useState(0);
  const [bottom, setBottom] = useState(100);
  const busy = stage === "loading" || stage === "reading";
  const hasImage = stage === "reading" || stage === "ready";

  useEffect(() => {
    function clear() { job.current?.abort(); }
    function hide() { clear(); close(); }
    window.addEventListener("pagehide", hide);
    return () => { clear(); window.removeEventListener("pagehide", hide); };
  }, [close]);

  function change(next: string) {
    setCheck(undefined);
    setSuggestion(undefined);
    setError("");
    setText(next);
  }
  function reset() {
    job.current?.abort();
    change("");
    if (canvas.current) canvas.current.width = 0;
    setStage("empty");
    setTop(0);
    setBottom(100);
  }
  async function load(file: File) {
    reset();
    if (!canvas.current) return;
    const control = job.current = new AbortController();
    setStage("loading");
    try {
      await prepareImage(file, canvas.current, control.signal);
      if (!control.signal.aborted) setStage("ready");
    } catch {
      if (!control.signal.aborted) {
        reset();
        setError("Choose a readable JPG or PNG up to 8 MB and 16 megapixels.");
      }
    }
  }
  async function read() {
    const page = canvas.current;
    if (!page || stage !== "ready") return;
    const control = job.current = new AbortController();
    setStage("reading");
    setError("");
    setCheck(undefined);
    try {
      const start = line ? Math.floor(page.height * top / 100) : 0;
      const end = line ? Math.ceil(page.height * bottom / 100) : page.height;
      const pixels = page.getContext("2d")?.getImageData(0, start, page.width, end - start);
      if (!pixels) throw new Error();
      const result = await scan(pixels, !!line, control.signal);
      if (control.signal.aborted) return;
      if (line) {
        if (result) setSuggestion(result);
        else setError("No reliable match. Enter this line by hand.");
        return;
      }
      change(result);
      setCheck({ review: reviewText(kind, result, selected), confirmed: false });
    } catch {
      if (!control.signal.aborted) setError("Couldn’t read this image. Try a clearer crop or enter the text below.");
    } finally {
      if (!control.signal.aborted) setStage("ready");
    }
  }
  function addLine() {
    if (!line || !suggestion?.trim() || busy) return;
    const next = [text.trim(), line + ": " + suggestion.trim()].filter(Boolean).join("\n");
    if (next.length > 24000) {
      setError("There is too much text. Check this card manually.");
      return;
    }
    change(next);
    setCheck({ review: reviewText(kind, next, selected), confirmed: false });
  }
  const fields = check?.review.fields ?? [];
  const values = Object.fromEntries(fields.map(field => [field.key, field.value]));
  const needsName = kind === "card" && !cardDraft(values);
  return (
    <section aria-label="Document review" className="mt-3 grid min-w-0 gap-4 rounded-lg border border-line bg-surface p-4 text-fg">
      <div className="space-y-1">
        <h3 className="font-semibold">Review on this device</h3>
        <p className="text-fg-muted">The reader keeps the image on this device. {instructions[kind]}</p>
      </div>
      <label className="grid min-w-0 gap-1 font-medium">
        Choose a photo or scan
        <input type="file" accept="image/jpeg,image/png" className="w-full min-w-0 text-sm" disabled={busy}
          onChange={event => {
            const file = event.target.files?.[0];
            event.target.value = "";
            if (file) void load(file);
          }} />
      </label>
      <div hidden={!hasImage} className="relative mx-auto max-w-full">
        <canvas ref={canvas} aria-label="Original document" className="block h-auto max-h-96 max-w-full" />
        {line && <div aria-hidden className="pointer-events-none absolute inset-x-0 border-y-2 border-accent bg-accent/10"
          style={{ top: top + "%", bottom: (100 - bottom) + "%" }} />}
      </div>
      {hasImage && kind === "card" && (
        <fieldset className="grid gap-2" disabled={busy || suggestion !== undefined}>
          <label>Read as
            <select className={fieldControlClass()} value={line} onChange={e => setLine(e.target.value)}>
              {cardLabels.map(label => <option key={label} value={label}>Handwritten {label.toLowerCase()}</option>)}
              <option value="">Printed card with labels</option>
            </select>
          </label>
          {line && <>
            <p className="text-xs text-fg-muted">Fit the band to one handwritten value. Check the result against the image before adding it.</p>
            <label className="grid gap-1">Top of line<input type="range" min={0} max={99} value={top}
              onChange={e => setTop(Math.min(Number(e.target.value), bottom - 1))} /></label>
            <label className="grid gap-1">Bottom of line<input type="range" min={1} max={100} value={bottom}
              onChange={e => setBottom(Math.max(Number(e.target.value), top + 1))} /></label>
          </>}
        </fieldset>
      )}
      {busy ? (
        <div className="flex flex-wrap items-center gap-2">
          <span role="status">{stage === "loading" ? "Opening image…" : "Reading on this device…"}</span>
          <Button onClick={() => {
            job.current?.abort();
            if (stage === "loading") reset();
            else setStage("ready");
          }}>Cancel</Button>
        </div>
      ) : suggestion !== undefined ? (
        <div className="grid gap-2">
          <label className="grid gap-1 font-medium">Check the handwritten {line.toLowerCase()}
            <input className={fieldControlClass()} autoComplete="off" spellCheck={false} value={suggestion}
              maxLength={160} onChange={e => setSuggestion(e.target.value)} />
          </label>
          <div className="flex flex-wrap gap-2">
            <Button disabled={!suggestion.trim()} onClick={addLine}>Add checked line</Button>
            <Button variant="quiet" onClick={() => setSuggestion(undefined)}>Discard line</Button>
          </div>
        </div>
      ) : hasImage && <Button disabled={!line && !!text} onClick={() => void read()}>{line ? "Read handwritten line" : "Read image"}</Button>}
      {error && <p role="alert" className="text-fg">{error}</p>}
      <label className="grid gap-1 font-medium">Document text
        <textarea aria-label="Document text" autoComplete="off" spellCheck={false} value={text} maxLength={24000} rows={5} disabled={busy || suggestion !== undefined}
          className={fieldControlClass({ className: "font-normal" })} placeholder={example[kind]} onChange={e => change(e.target.value)} />
      </label>
      <div className="flex flex-wrap gap-2">
        <Button disabled={busy || suggestion !== undefined || !text.trim()} onClick={() => setCheck({ review: reviewText(kind, text, selected), confirmed: false })}>Check fields</Button>
        <Button variant="quiet" onClick={reset}>Clear</Button>
      </div>
      {check && (
        <div className="grid min-w-0 gap-3" aria-live="polite">
          {check.review.warnings.map((warning, i) => <p key={i} className="text-sm text-fg-muted">{warning}</p>)}
          {!!fields.length && <dl className="divide-y divide-line">
            {fields.map(field => (
              <div key={field.key} className="grid gap-0.5 py-2 [overflow-wrap:anywhere]">
                <dt className="text-xs text-fg-muted">{field.label}</dt>
                <dd className="font-medium" data-field={field.key}>{field.value}</dd>
                <dd className="text-xs text-fg-muted">Source · {field.source}</dd>
              </div>
            ))}
          </dl>}
          {onApply && !!fields.length && (needsName ? <p>Include the client’s full name before preparing an import.</p> : <>
            <label className="flex items-start gap-2">
              <input type="checkbox" checked={check.confirmed} onChange={e => setCheck({ ...check, confirmed: e.target.checked })} />
              I checked these fields against the original.
            </label>
            <Button variant="primary" disabled={!check.confirmed || busy} onClick={() => {
              if (busy || !check.confirmed) return;
              onApply(values);
              close();
            }}>{kind === "card" ? "Prepare import row" : "Fill expense draft"}</Button>
          </>)}
        </div>
      )}
    </section>
  );
}
