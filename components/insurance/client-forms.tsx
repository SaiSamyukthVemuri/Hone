"use client";

import { useRouter } from "next/navigation";
import { useRef, useState } from "react";

import { finishDocumentAction, recordChecksAction, removeDocumentAction, saveInsuranceAction, startDocumentAction } from "@/app/(app)/insurance/actions";
import { ConfirmDialog } from "@/components/confirm-dialog";
import { Button } from "@/components/ui/button";
import { FieldLabel, fieldControlClass } from "@/components/ui/field";
import { fileProblem, FILE_TYPES } from "@/lib/insurance/files";
import { bpsFrom, minorFrom, minorText, texts, wholeFrom } from "@/lib/insurance/input";
import type { Approval, Code, InsuranceCase, Payer } from "@/lib/insurance/server";
import { CASE_FIELDS, CHECK_RESULT, DOCUMENT_KIND, TREATMENT_ANSWER, UNIT, type CheckResult, type DocumentKind, type TreatmentAnswer, type Unit } from "@/lib/insurance/words";
import { More, SaveForm, TextFields } from "./save-form";

const bad = (error: string) => Promise.resolve({ ok: false as const, error });

export function CaseForm({ clientId, payers, row, replaces, currency, today }: { clientId: string; payers: Payer[]; row?: InsuranceCase; replaces?: InsuranceCase; currency: "cad" | "usd" | null; today: string }) {
  // Constraint: an amount written in another currency is entered again, never carried over.
  const same = row?.amounts_in === currency;
  const [id, setId] = useState(() => row?.id ?? crypto.randomUUID());
  const blank = { payer_id: payers.length === 1 ? payers[0].id : "", rank: replaces?.rank ?? "primary", starts_on: today, ends_on: "", copay: "", deductible: "", coinsurance: "" };
  const [f, setF] = useState(row ? { payer_id: row.payer_id, rank: row.rank, starts_on: row.starts_on ?? "", ends_on: row.ends_on ?? "", copay: same ? minorText(row.copay_minor) : "", deductible: same ? minorText(row.deductible_minor) : "", coinsurance: row.coinsurance_bps === null ? "" : String(row.coinsurance_bps / 100) } : blank);
  const [details, setDetails] = useState(row?.details ?? {});
  const [codes, setCodes] = useState<Code[]>(row?.diagnoses ?? []);
  const set = (x: Partial<typeof f>) => setF({ ...f, ...x });
  const save = (archived = false) => {
    const copay = minorFrom(f.copay), deductible = minorFrom(f.deductible), coinsurance = bpsFrom(f.coinsurance);
    if (!f.payer_id) return bad("Choose the insurer.");
    if (copay === undefined || deductible === undefined) return bad("Enter amounts like 30 or 30.00.");
    if (coinsurance === undefined) return bad("Enter coinsurance as a percentage up to 100.");
    if (f.starts_on && f.ends_on && f.ends_on < f.starts_on) return bad("The end date is before the start date.");
    const diagnoses = codes.map((c) => texts(c as Record<string, string>)).filter((c) => c.code || c.text);
    if (diagnoses.some((c) => !c.by)) return bad("Say who recorded each diagnosis.");
    return saveInsuranceAction("case", {
      id, revision: row?.revision ?? null,
      data: { client_id: clientId, payer_id: f.payer_id, rank: f.rank, starts_on: f.starts_on, ends_on: f.ends_on, copay_minor: copay, deductible_minor: deductible, coinsurance_bps: coinsurance, details: texts(details), diagnoses, archived, ...(replaces ? { replaces_id: replaces.id } : {}) },
    });
  };
  const [main, more] = [CASE_FIELDS.slice(0, 3), CASE_FIELDS.slice(3)];
  return (
    <SaveForm testId="case-form" onSave={() => save()} label={row ? "Save" : replaces ? "Replace insurance" : "Add insurance"} onDone={() => { if (!row) { setF(blank); setDetails({}); setCodes([]); setId(crypto.randomUUID()); } }}
      extra={row && !row.archived_at ? <Archive onArchive={() => save(true)} /> : undefined}>
      {row && <p className="text-sm text-fg-muted">This corrects the record, for past visits too. When the client gets new insurance, use Replace instead.</p>}
      <div className="grid gap-4 sm:grid-cols-2">
        <FieldLabel label="Insurer" required>
          <select value={f.payer_id} onChange={(e) => set({ payer_id: e.target.value })} className={fieldControlClass()}>
            <option value="">Choose…</option>{payers.filter((p) => !p.archived_at || p.id === f.payer_id).map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
          </select>
        </FieldLabel>
        <FieldLabel label="Pays"><select value={f.rank} onChange={(e) => set({ rank: e.target.value as "primary" | "secondary" })} className={fieldControlClass()}><option value="primary">First</option><option value="secondary">Second</option></select></FieldLabel>
        <FieldLabel label="Coverage starts" required={Boolean(replaces)} hint="Finished visits from this day on use it too."><input type="date" value={f.starts_on} onChange={(e) => set({ starts_on: e.target.value })} className={fieldControlClass()} /></FieldLabel>
        <FieldLabel label="Coverage ends"><input type="date" value={f.ends_on} onChange={(e) => set({ ends_on: e.target.value })} className={fieldControlClass()} /></FieldLabel>
      </div>
      <TextFields fields={main} value={details} onChange={setDetails} />
      <More label="What the client pays">
        <p className="text-sm text-fg-muted">What the plan says, for estimates. The insurer&apos;s answer to a claim decides the final amounts.</p>
        <div className="grid gap-4 sm:grid-cols-3">
          <FieldLabel label="Copay"><input inputMode="decimal" value={f.copay} onChange={(e) => set({ copay: e.target.value })} className={fieldControlClass()} /></FieldLabel>
          <FieldLabel label="Deductible"><input inputMode="decimal" value={f.deductible} onChange={(e) => set({ deductible: e.target.value })} className={fieldControlClass()} /></FieldLabel>
          <FieldLabel label="Coinsurance (%)"><input inputMode="decimal" value={f.coinsurance} onChange={(e) => set({ coinsurance: e.target.value })} className={fieldControlClass()} /></FieldLabel>
        </div>
      </More>
      <More label="Diagnosis on record" open={codes.length > 0}>
        <p className="text-sm text-fg-muted">Copy what a clinician wrote. Hone never suggests a diagnosis.</p>
        {codes.map((c, i) => {
          const put = (x: Partial<Code>) => setCodes(codes.map((y, n) => (n === i ? { ...y, ...x } : y)));
          return (
            <div key={i} className="grid items-end gap-3 sm:grid-cols-[7rem_1fr_1fr_auto]">
              <FieldLabel label="Code"><input value={c.code ?? ""} onChange={(e) => put({ code: e.target.value })} className={fieldControlClass()} /></FieldLabel>
              <FieldLabel label="Diagnosis"><input value={c.text ?? ""} onChange={(e) => put({ text: e.target.value })} className={fieldControlClass()} /></FieldLabel>
              <FieldLabel label="Recorded by" required><input value={c.by ?? ""} onChange={(e) => put({ by: e.target.value })} className={fieldControlClass()} /></FieldLabel>
              <Button variant="quiet" onClick={() => setCodes(codes.filter((_, n) => n !== i))}>Remove</Button>
            </div>
          );
        })}
        {codes.length < 12 && <div><Button onClick={() => setCodes([...codes, {}])}>Add a diagnosis</Button></div>}
      </More>
      <More label="More details"><TextFields fields={more} value={details} onChange={setDetails} /></More>
    </SaveForm>
  );
}

function Archive({ onArchive }: { onArchive: () => Promise<{ ok: true } | { ok: false; error: string }> }) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  return (
    <>
      <Button variant="quiet" onClick={() => { setError(null); setOpen(true); }}>Archive</Button>
      <ConfirmDialog open={open} title="Archive this record?" description="It won't be used for new visits. Past visits and claims keep it." confirmLabel="Archive" busyLabel="Archiving…" pending={busy} error={error} onCancel={() => setOpen(false)}
        onConfirm={async () => { setBusy(true); const r = await onArchive(); setBusy(false); if (r.ok) { setOpen(false); router.refresh(); } else setError(r.error); }} />
    </>
  );
}

export function ApprovalForm({ caseId, row }: { caseId: string; row?: Approval }) {
  const [id, setId] = useState(() => row?.id ?? crypto.randomUUID());
  const blank = { number: "", starts_on: "", ends_on: "", unit: "visits" as Unit, approved: "", used_before: "" };
  const [f, setF] = useState(row ? { number: row.number ?? "", starts_on: row.starts_on ?? "", ends_on: row.ends_on ?? "", unit: row.unit, approved: row.approved === null ? "" : String(row.approved), used_before: row.used_before ? String(row.used_before) : "" } : blank);
  const [details, setDetails] = useState(row?.details ?? {});
  const set = (x: Partial<typeof f>) => setF({ ...f, ...x });
  const save = (archived = false) => {
    const approved = wholeFrom(f.approved, 100_000), before = wholeFrom(f.used_before, 100_000);
    if (approved === undefined || approved === 0 || before === undefined) return bad("Enter whole numbers for what was approved and used.");
    if (f.starts_on && f.ends_on && f.ends_on < f.starts_on) return bad("The end date is before the start date.");
    return saveInsuranceAction("authorization", { id, revision: row?.revision ?? null, data: { case_id: caseId, ...f, approved, used_before: before ?? 0, details: texts(details), archived } });
  };
  return (
    <SaveForm testId="approval-form" onSave={() => save()} label={row ? "Save" : "Add approval"} onDone={() => { if (!row) { setF(blank); setDetails({}); setId(crypto.randomUUID()); } }} extra={row && !row.archived_at ? <Archive onArchive={() => save(true)} /> : undefined}>
      <div className="grid gap-4 sm:grid-cols-3">
        <FieldLabel label="Approval number"><input value={f.number} maxLength={80} autoComplete="off" onChange={(e) => set({ number: e.target.value })} className={fieldControlClass()} /></FieldLabel>
        <FieldLabel label="Starts" hint="Empty means from today."><input type="date" value={f.starts_on} onChange={(e) => set({ starts_on: e.target.value })} className={fieldControlClass()} /></FieldLabel>
        <FieldLabel label="Ends"><input type="date" value={f.ends_on} onChange={(e) => set({ ends_on: e.target.value })} className={fieldControlClass()} /></FieldLabel>
        <FieldLabel label="Approved"><input inputMode="numeric" value={f.approved} onChange={(e) => set({ approved: e.target.value })} className={fieldControlClass()} /></FieldLabel>
        <FieldLabel label="Counted in"><select value={f.unit} onChange={(e) => set({ unit: e.target.value as Unit })} className={fieldControlClass()}>{Object.entries(UNIT).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select></FieldLabel>
        <FieldLabel label="Used before Hone"><input inputMode="numeric" value={f.used_before} onChange={(e) => set({ used_before: e.target.value })} className={fieldControlClass()} /></FieldLabel>
      </div>
      <TextFields fields={[{ key: "service", label: "What was approved", wide: true }]} value={details} onChange={setDetails} />
    </SaveForm>
  );
}

const localNow = () => { const d = new Date(); return new Date(d.getTime() - d.getTimezoneOffset() * 60_000).toISOString().slice(0, 16); };
export function CheckForm({ cases, onDone }: { cases: string[]; onDone?: () => void }) {
  const [request, setRequest] = useState(() => crypto.randomUUID());
  const [f, setF] = useState({ result: "verified" as CheckResult, treatment: "not_stated" as TreatmentAnswer, checkedAt: localNow(), nextOn: "" });
  const [details, setDetails] = useState<Record<string, string>>({});
  const set = (x: Partial<typeof f>) => setF({ ...f, ...x });
  return (
    <SaveForm testId="check-form" label={cases.length > 1 ? `Save for ${cases.length} clients` : "Save check"} onDone={() => { setRequest(crypto.randomUUID()); setDetails({}); onDone?.(); }}
      onSave={() => recordChecksAction({ cases, request, ...f, checkedAt: new Date(f.checkedAt).toISOString(), details: texts(details) })}>
      <div className="grid gap-4 sm:grid-cols-2">
        <FieldLabel label="Policy"><select value={f.result} onChange={(e) => set({ result: e.target.value as CheckResult })} className={fieldControlClass()}>{Object.entries(CHECK_RESULT).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select></FieldLabel>
        <FieldLabel label="What the insurer said"><select value={f.treatment} onChange={(e) => set({ treatment: e.target.value as TreatmentAnswer })} className={fieldControlClass()}>{Object.entries(TREATMENT_ANSWER).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select></FieldLabel>
        <FieldLabel label="Checked"><input type="datetime-local" required value={f.checkedAt} onChange={(e) => set({ checkedAt: e.target.value })} className={fieldControlClass()} /></FieldLabel>
        <FieldLabel label="Check again on"><input type="date" value={f.nextOn} onChange={(e) => set({ nextOn: e.target.value })} className={fieldControlClass()} /></FieldLabel>
      </div>
      <TextFields value={details} onChange={setDetails} fields={[{ key: "source", label: "Where the answer came from", hint: "For example, the phone line or the insurer's website." }, { key: "reference", label: "Reference number" }, { key: "limits", label: "Limits or conditions", type: "textarea", wide: true }]} />
    </SaveForm>
  );
}

export function UploadForm({ clientId, cases, approvals }: { clientId: string; cases: { id: string; label: string }[]; approvals: { id: string; case_id: string; label: string }[] }) {
  const router = useRouter();
  const input = useRef<HTMLInputElement>(null);
  const [f, setF] = useState({ kind: "card" as DocumentKind, target: null as string | null, expiresOn: "" });
  const [file, setFile] = useState<{ id: string; file: File } | null>(null);
  const [progress, setProgress] = useState<number | null>(null);
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);
  const busy = progress !== null;
  // Constraint: read on every render, because insurance and approvals are added on this same page.
  const usual = f.kind !== "approval" || approvals.length === 0 ? cases[0]?.id ?? "client" : approvals.length === 1 ? approvals[0].id : "";
  const target = f.target ?? usual;
  const send = async () => {
    if (!file || !target) return;
    setMessage(null); setProgress(0);
    const fail = (text: string) => { setProgress(null); setMessage({ ok: false, text }); };
    try {
      const approval = approvals.find((a) => a.id === target);
      const started = await startDocumentAction({ id: file.id, client: clientId, caseId: approval?.case_id ?? (target === "client" ? "" : target), approvalId: approval?.id ?? "", kind: f.kind, fileName: file.file.name, type: file.file.type, size: file.file.size, expiresOn: f.expiresOn });
      if (!started.ok) return fail(started.error);
      const url = started.url;
      if (url) await new Promise<void>((done, stop) => {
        const x = new XMLHttpRequest();
        x.open("PUT", url);
        x.setRequestHeader("content-type", file.file.type);
        x.upload.onprogress = (e) => { if (e.lengthComputable) setProgress(Math.round((e.loaded / e.total) * 95)); };
        x.onload = () => (x.status < 300 || x.status === 409 ? done() : stop(new Error("refused")));
        x.onerror = () => stop(new Error("network"));
        x.send(file.file);
      });
      const finished = await finishDocumentAction(file.id);
      if (!finished.ok) { setFile({ id: crypto.randomUUID(), file: file.file }); return fail(finished.error); }
      setProgress(null); setFile(null); if (input.current) input.current.value = "";
      setMessage({ ok: true, text: "Document added" });
      router.refresh();
    } catch {
      fail("The upload stopped. Your file is still selected, so you can try again.");
    }
  };
  return (
    <form data-testid="document-form" className="flex flex-col gap-4" onSubmit={(e) => { e.preventDefault(); void send(); }}>
      <div className="grid gap-4 sm:grid-cols-2">
        <FieldLabel label="Type"><select value={f.kind} disabled={busy} onChange={(e) => setF({ ...f, kind: e.target.value as DocumentKind })} className={fieldControlClass()}>{Object.entries(DOCUMENT_KIND).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select></FieldLabel>
        <FieldLabel label="Belongs to">
          <select required value={target} disabled={busy} onChange={(e) => setF({ ...f, target: e.target.value })} className={fieldControlClass()}>
            {target === "" && <option value="" disabled>Choose the approval</option>}<option value="client">This client</option>{cases.map((c) => <option key={c.id} value={c.id}>{c.label}</option>)}{approvals.map((a) => <option key={a.id} value={a.id}>{a.label}</option>)}
          </select>
        </FieldLabel>
        <FieldLabel label="File" hint="PDF or photo, up to 10 MB">
          <input ref={input} type="file" accept={FILE_TYPES.join(",")} disabled={busy} className={fieldControlClass()} onChange={(e) => {
            const chosen = e.target.files?.[0];
            const problem = chosen ? fileProblem(chosen) : null;
            setMessage(problem ? { ok: false, text: problem } : null);
            setFile(chosen && !problem ? { id: crypto.randomUUID(), file: chosen } : null);
          }} />
        </FieldLabel>
        <FieldLabel label="Expires"><input type="date" value={f.expiresOn} disabled={busy} onChange={(e) => setF({ ...f, expiresOn: e.target.value })} className={fieldControlClass()} /></FieldLabel>
      </div>
      {busy && <progress aria-label="Upload progress" max={100} value={progress} className="h-1.5 w-full accent-current" />}
      <div className="flex flex-wrap items-center gap-3">
        <Button type="submit" variant="primary" disabled={!file} pending={busy} busyLabel="Uploading…">{message && !message.ok && file ? "Try again" : "Add document"}</Button>
        {message && <p role={message.ok ? "status" : "alert"} className={message.ok ? "text-sm text-fg-muted" : "text-sm text-danger-fg"}>{message.text}</p>}
      </div>
    </form>
  );
}

export function RemoveDocument({ id, name }: { id: string; name: string }) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  return (
    <>
      <Button size="sm" variant="quiet" onClick={() => { setError(null); setOpen(true); }}>Remove</Button>
      <ConfirmDialog open={open} title={`Remove ${name}?`} description="Nobody will be able to open it. The history keeps a note that it was here." confirmLabel="Remove" busyLabel="Removing…" pending={busy} error={error} onCancel={() => setOpen(false)}
        onConfirm={async () => { setBusy(true); const r = await removeDocumentAction(id, reason); setBusy(false); if (r.ok) { setOpen(false); router.refresh(); } else setError(r.error); }}>
        <FieldLabel label="Reason" required><input maxLength={300} value={reason} onChange={(e) => setReason(e.target.value)} className={fieldControlClass()} /></FieldLabel>
      </ConfirmDialog>
    </>
  );
}
