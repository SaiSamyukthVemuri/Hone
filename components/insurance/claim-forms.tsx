"use client";

import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";

import { claimStepAction, editClaimAction, playInsurerAction, prepareClaimAction, prepareClaimsAction, recordInsurancePaymentAction, reviewCreditAction, takeBackPaymentAction } from "@/app/(app)/insurance/claim-actions";
import { Button } from "@/components/ui/button";
import { FieldLabel, fieldControlClass } from "@/components/ui/field";
import { STEP_WORDS, type ClaimLine, type Step } from "@/lib/insurance/claims";
import { minorFrom, minorText } from "@/lib/insurance/input";
import { SUBMIT_BY, type SubmitBy } from "@/lib/insurance/words";
import { SaveForm } from "./save-form";

const AMOUNT = "Enter an amount like 45.00.";
const refuse = (error: string) => Promise.resolve({ ok: false as const, error });
const OFFLINE = "We couldn't reach Hone. Nothing was changed. Please try again.";

function Act({ label, run, variant = "secondary" }: { label: string; run: () => Promise<{ ok: true; go?: string; note?: string } | { ok: false; error: string }>; variant?: "primary" | "secondary" | "quiet" }) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [said, setSaid] = useState<{ ok: boolean; text: string } | null>(null);
  return (
    <span className="inline-flex flex-wrap items-center gap-3">
      <Button type="button" variant={variant} pending={pending} busyLabel="Working…" onClick={() => { setSaid(null); start(async () => {
        let r: Awaited<ReturnType<typeof run>>;
        try { r = await run(); } catch { r = { ok: false, error: OFFLINE }; }
        if (!r.ok) setSaid({ ok: false, text: r.error });
        else if (r.note) setSaid({ ok: true, text: r.note });
        // Constraint: busy until the new page is here, so nothing acts on the version from before.
        const go = r.ok ? r.go : undefined;
        start(() => (go ? router.push(go) : router.refresh()));
      }); }}>{label}</Button>
      {said && <span role={said.ok ? "status" : "alert"} className={said.ok ? "text-sm text-fg-muted" : "text-sm text-danger-fg"}>{said.text}</span>}
    </span>
  );
}

export function PrepareClaim({ visit, day, caseId, label = "Prepare claim" }: { visit: string; day: string; caseId: string; label?: string }) {
  const [request] = useState(() => crypto.randomUUID());
  return <Act label={label} run={async () => { const r = await prepareClaimAction({ visit, day, caseId, request }); return r.ok ? { ok: true, go: `/insurance/claims/${r.claim}` } : r; }} />;
}
export function PrepareAll({ from, to, count, payer = null, practitioner = null }: { from: string; to: string; count: number; payer?: string | null; practitioner?: string | null }) {
  return <Act label={count === 1 ? "Prepare 1 claim" : `Prepare ${count} claims`} run={async () => { const r = await prepareClaimsAction({ from, to, payer, practitioner }); return r.ok ? { ok: true, note: r.left > 0 ? `${r.made} prepared, ${r.left} to go.` : `${r.made} prepared.` } : r; }} />;
}

export const PlayInsurer = ({ id, sent }: { id: string; sent: boolean }) => <Act variant="quiet" label={sent ? "Test: play the insurer's answer" : "Test: send to a made-up insurer"} run={async () => { const r = await playInsurerAction(id); return r.ok ? { ok: true, note: "Done. Every step is marked as a test." } : r; }} />;

export type ClaimHead = { id: string; revision: number };
export function LinesForm({ claim, lines, charge, expected, currency }: { claim: ClaimHead; lines: ClaimLine[]; charge: number; expected: number | null; currency: string }) {
  const [rows, setRows] = useState<ClaimLine[]>(lines.length > 0 ? lines : [{}]);
  const [money, setMoney] = useState({ charge: minorText(charge), expected: minorText(expected) });
  const [request, setRequest] = useState(() => crypto.randomUUID());
  const set = (i: number, x: ClaimLine) => setRows(rows.map((r, n) => (n === i ? { ...r, ...x } : r)));
  return (
    <SaveForm testId="claim-lines" label="Save claim" onDone={() => setRequest(crypto.randomUUID())} onSave={() => {
      const c = minorFrom(money.charge), e = minorFrom(money.expected);
      if (c === undefined || c === null || e === undefined) return refuse(AMOUNT);
      if (e !== null && e > c) return refuse("The expected amount can't be more than the charge.");
      if (rows.some((r) => r.units && !/^[1-9]\d{0,2}$/.test(r.units.trim()))) return refuse("Units must be a whole number.");
      return editClaimAction({ ...claim, request, edit: { lines: rows, charge: c, expected: e } });
    }}>
      {rows.map((r, i) => (
        <fieldset key={i} className="grid gap-4 sm:grid-cols-[8rem_1fr_6rem_auto]">
          <legend className="sr-only">Service line {i + 1}</legend>
          <FieldLabel label="Code"><input value={r.code ?? ""} maxLength={20} onChange={(e) => set(i, { code: e.target.value })} className={fieldControlClass()} /></FieldLabel>
          <FieldLabel label="Description"><input value={r.text ?? ""} maxLength={200} onChange={(e) => set(i, { text: e.target.value })} className={fieldControlClass()} /></FieldLabel>
          <FieldLabel label="Units"><input inputMode="numeric" value={r.units ?? ""} maxLength={3} onChange={(e) => set(i, { units: e.target.value })} className={fieldControlClass()} /></FieldLabel>
          {rows.length > 1 ? <Button type="button" variant="quiet" className="self-end" onClick={() => setRows(rows.filter((_, n) => n !== i))} aria-label={`Remove service line ${i + 1}`}>Remove</Button> : <span />}
        </fieldset>
      ))}
      {rows.length < 12 && <Button type="button" variant="quiet" className="w-fit" onClick={() => setRows([...rows, {}])}>Add a line</Button>}
      <div className="grid gap-4 sm:grid-cols-2">
        <FieldLabel label={`Charge (${currency.toUpperCase()})`}><input inputMode="decimal" value={money.charge} onChange={(e) => setMoney({ ...money, charge: e.target.value })} className={fieldControlClass()} /></FieldLabel>
        <FieldLabel label={`Expected from the insurer (${currency.toUpperCase()})`} hint="Optional. This isn't money received."><input inputMode="decimal" value={money.expected} onChange={(e) => setMoney({ ...money, expected: e.target.value })} className={fieldControlClass()} /></FieldLabel>
      </div>
    </SaveForm>
  );
}

function StepForm({ claim, step, today, submitBy, share, onClose }: { claim: ClaimHead; step: Step; today: string; submitBy: SubmitBy; share: number | null; onClose: () => void }) {
  const router = useRouter();
  const words = STEP_WORDS[step];
  const [f, setF] = useState({ reason: "", on: today, by: submitBy as string, reference: "", share: minorText(share) });
  const [request] = useState(() => crypto.randomUUID());
  return (
    <SaveForm testId={`claim-${step}`} label={words.button} saved={words.done} onFresh={onClose} extra={(busy) => <Button type="button" variant="quiet" disabled={busy} onClick={onClose}>Cancel</Button>} onSave={async () => {
      const amount = step === "client_share" ? minorFrom(f.share) : null;
      if (amount === undefined) return { ok: false, error: AMOUNT };
      if (words.reason && f.reason.trim() === "") return { ok: false, error: "Write a short reason." };
      const r = await claimStepAction({ ...claim, request, step, reason: f.reason, on: f.on, by: f.by, reference: f.reference, share: amount });
      if (r.ok && r.claim !== claim.id) router.push(`/insurance/claims/${r.claim}`);
      return r;
    }}>
      {words.reason && <FieldLabel label={words.reason} hint={words.note}><textarea rows={2} maxLength={500} value={f.reason} onChange={(e) => setF({ ...f, reason: e.target.value })} className={fieldControlClass()} /></FieldLabel>}
      {step === "submitted" && (
        <div className="grid gap-4 sm:grid-cols-3">
          <FieldLabel label="Sent on"><input type="date" max={today} value={f.on} onChange={(e) => setF({ ...f, on: e.target.value })} className={fieldControlClass()} /></FieldLabel>
          <FieldLabel label="Sent through"><select value={f.by} onChange={(e) => setF({ ...f, by: e.target.value })} className={fieldControlClass()}>{Object.entries(SUBMIT_BY).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select></FieldLabel>
          <FieldLabel label="Confirmation number" hint="Optional"><input value={f.reference} maxLength={120} onChange={(e) => setF({ ...f, reference: e.target.value })} className={fieldControlClass()} /></FieldLabel>
        </div>
      )}
      {step === "client_share" && <FieldLabel label="The client's share" hint="What the insurer says the client pays in total for this visit. Nothing is charged."><input inputMode="decimal" value={f.share} onChange={(e) => setF({ ...f, share: e.target.value })} className={fieldControlClass()} /></FieldLabel>}
    </SaveForm>
  );
}
export function ClaimSteps({ claim, steps, today, submitBy, share, main }: { claim: ClaimHead; steps: readonly Step[]; today: string; submitBy: SubmitBy; share: number | null; main?: Step }) {
  const [open, setOpen] = useState<Step | null>(null);
  if (open) return <StepForm key={open} claim={claim} step={open} today={today} submitBy={submitBy} share={share} onClose={() => setOpen(null)} />;
  return (
    <div className="flex flex-wrap items-center gap-2" data-testid="claim-steps">
      {steps.map((s) => (s === "ready" || s === "pending" || s === "reopened"
        ? <Act key={s} label={STEP_WORDS[s].button} variant={s === main ? "primary" : "secondary"} run={async () => { const r = await claimStepAction({ ...claim, request: crypto.randomUUID(), step: s }); return r.ok ? { ok: true } : r; }} />
        : <Button key={s} type="button" variant={s === main ? "primary" : s === "closed" ? "quiet" : "secondary"} onClick={() => setOpen(s)}>{STEP_WORDS[s].button}</Button>))}
    </div>
  );
}

export function PaymentForm({ claim, today, open, share, currency }: { claim: string; today: string; open: string; share: number | null; currency: string }) {
  const blank = { on: today, reference: "", paid: "", writtenOff: "", share: minorText(share) };
  const [f, setF] = useState(blank);
  const [id, setId] = useState(() => crypto.randomUUID());
  const [note, setNote] = useState("");
  const unit = currency.toUpperCase();
  return (
    <SaveForm testId="insurance-payment" label="Record payment" saved={note || "Recorded."} onDone={() => { setF({ ...blank, share: f.share }); setId(crypto.randomUUID()); }} onSave={async () => {
      const [paid, writtenOff, part] = [f.paid, f.writtenOff, f.share].map(minorFrom);
      if (paid === undefined || writtenOff === undefined || part === undefined) return { ok: false, error: AMOUNT };
      const r = await recordInsurancePaymentAction({ claim, id, on: f.on, reference: f.reference, paid, writtenOff, share: part });
      if (r.ok) setNote(r.credit > 0 ? "Recorded. Part of it is more than this visit owed, so it's kept as extra to review." : "Recorded.");
      return r;
    }}>
      <p className="text-sm text-fg-muted">{open} is still open for this visit.</p>
      <div className="grid gap-4 sm:grid-cols-2">
        <FieldLabel label="Payment or statement number"><input value={f.reference} maxLength={120} autoComplete="off" onChange={(e) => setF({ ...f, reference: e.target.value })} className={fieldControlClass()} /></FieldLabel>
        <FieldLabel label="Received on"><input type="date" max={today} value={f.on} onChange={(e) => setF({ ...f, on: e.target.value })} className={fieldControlClass()} /></FieldLabel>
        <FieldLabel label={`Paid by the insurer (${unit})`}><input inputMode="decimal" value={f.paid} onChange={(e) => setF({ ...f, paid: e.target.value })} className={fieldControlClass()} /></FieldLabel>
        <FieldLabel label={`Agreed write-off (${unit})`} hint="What you agreed not to collect."><input inputMode="decimal" value={f.writtenOff} onChange={(e) => setF({ ...f, writtenOff: e.target.value })} className={fieldControlClass()} /></FieldLabel>
        <FieldLabel label={`The client's share (${unit})`} hint="In total, copay included. Leave empty if the insurer didn't say."><input inputMode="decimal" value={f.share} onChange={(e) => setF({ ...f, share: e.target.value })} className={fieldControlClass()} /></FieldLabel>
      </div>
    </SaveForm>
  );
}

function WithReason({ label, ask, testId, save }: { label: string; ask: string; testId: string; save: (reason: string) => Promise<{ ok: true } | { ok: false; error: string }> }) {
  const [open, setOpen] = useState(false);
  const [reason, setReason] = useState("");
  if (!open) return <Button type="button" size="sm" variant="quiet" onClick={() => setOpen(true)}>{label}</Button>;
  return (
    <SaveForm testId={testId} label={label} extra={<Button type="button" variant="quiet" onClick={() => setOpen(false)}>Cancel</Button>} onDone={() => setOpen(false)} onSave={() => (reason.trim() === "" ? refuse("Write a short reason.") : save(reason))}>
      <FieldLabel label={ask}><input value={reason} maxLength={500} onChange={(e) => setReason(e.target.value)} className={fieldControlClass()} /></FieldLabel>
    </SaveForm>
  );
}
export const TakeBack = ({ id }: { id: string }) => <WithReason label="Take back" ask="Why was it taken back or wrong?" testId="take-back" save={(reason) => takeBackPaymentAction(id, reason)} />;
export const ReviewCredit = ({ id }: { id: string }) => <WithReason label="Mark reviewed" ask="What did you do with the extra money?" testId="review-credit" save={(note) => reviewCreditAction(id, note)} />;
