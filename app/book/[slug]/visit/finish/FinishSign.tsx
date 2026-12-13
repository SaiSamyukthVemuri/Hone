"use client";

import { useState, useTransition } from "react";
import Link from "next/link";
import { Button, buttonClasses } from "@/components/ui/button";
import { bookAnotherAppointmentAction, type PortalRebookResult } from "@/app/portal/rebook-actions";
import { signBookingFormsAction } from "./actions";
import { StepCard } from "../VisitShell";

type Consent = { id: string; title: string; body: string; templateHash: string };

function Tick({ name, label, checked, onChange }: { name: string; label: string; checked: boolean; onChange: (v: boolean) => void }) {
  return (
    <label className="flex min-h-11 items-start gap-3 text-sm font-normal">
      <input type="checkbox" name={name} className="mt-0.5 h-[17px] w-[17px] accent-[var(--color-accent)]" checked={checked} onChange={(e) => onChange(e.target.checked)} />
      <span>{label}</span>
    </label>
  );
}

export function FinishSign({
  holdId,
  consents,
  policy,
  clientName,
}: {
  holdId: string;
  consents: Consent[];
  policy: string | null;
  clientName: string;
}) {
  const [agreed, setAgreed] = useState<Record<string, boolean>>({});
  const [accuracy, setAccuracy] = useState(false);
  const [policyOk, setPolicyOk] = useState(policy == null);
  const [signature, setSignature] = useState("");
  const [notes, setNotes] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [booked, setBooked] = useState<Extract<PortalRebookResult, { ok: true }> | null>(null);
  const [pending, startPending] = useTransition();

  const allTicked = accuracy && policyOk && consents.every((c) => agreed[c.id]);

  function confirm() {
    setError(null);
    if (!allTicked || signature.trim().length === 0) {
      setError("Please check each box and type your name to sign.");
      return;
    }
    startPending(async () => {
      if (consents.length > 0) {
        const fd = new FormData();
        fd.set("holdId", holdId);
        fd.set("signature_name", signature.trim());
        fd.set("accuracy_confirmed", "true");
        fd.set("policy_accepted", "true");
        for (const c of consents) {
          fd.append("template", `${c.id}:${c.templateHash}`);
          fd.set(`agree_${c.id}`, agreed[c.id] ? "true" : "false");
        }
        const signed = await signBookingFormsAction(fd);
        if (!signed.ok) {
          setError(signed.error);
          return;
        }
      }
      const book = new FormData();
      book.set("holdId", holdId);
      if (notes.trim()) book.set("notes", notes.trim());
      const r = await bookAnotherAppointmentAction(book);
      if (!r.ok) {
        setError(r.error);
        return;
      }
      setBooked(r);
    });
  }

  if (booked) {
    return (
      <StepCard title="You're booked." eyebrow="Confirmed">
        <p className="text-sm">
          {booked.serviceName} is confirmed.
          {booked.confirmationEmailStatus === "sent" && booked.confirmationEmail ? ` We sent the details to ${booked.confirmationEmail}.` : ""}
        </p>
        <div className="flex flex-wrap gap-3">
          <Link href="/portal" className={buttonClasses({ variant: "primary" })}>
            Go to my portal
          </Link>
          <Link href={booked.manageUrl} className={buttonClasses({ className: "inline-flex items-center" })}>
            Manage this visit
          </Link>
        </div>
      </StepCard>
    );
  }

  return (
    <StepCard eyebrow={consents.length > 0 ? "Step 2 of 2" : "Final step"} title={consents.length > 0 ? "Review & sign" : "Review your visit"}>
      <p className="text-sm text-fg-muted">
        {consents.length > 0 ? "Review each item and check every box. Sign once to submit them together." : "Your intake and forms are on file."}
      </p>
      {consents.map((c) => (
        <div key={c.id} className="border-t border-line pt-3">
          <details>
            <summary className="cursor-pointer text-sm font-semibold">{c.title}</summary>
            <p className="mt-3 whitespace-pre-wrap text-sm">{c.body}</p>
          </details>
          <Tick name={`agree_${c.id}`} label={`I agree to “${c.title}”.`} checked={!!agreed[c.id]} onChange={(v) => setAgreed((a) => ({ ...a, [c.id]: v }))} />
        </div>
      ))}
      <div className="border-t border-line pt-3">
        <Tick name="accuracy" label="My health information is accurate, and I will tell the studio about changes." checked={accuracy} onChange={setAccuracy} />
      </div>
      {policy ? (
        <div className="border-t border-line pt-3">
          <details>
            <summary className="cursor-pointer text-sm font-semibold">Booking policy</summary>
            <p className="mt-3 whitespace-pre-wrap text-sm">{policy}</p>
          </details>
          <Tick name="policy" label="I accept the studio's booking policy." checked={policyOk} onChange={setPolicyOk} />
        </div>
      ) : null}
      <label className="text-[13px] font-semibold">
        Note for your practitioner (optional)
        <textarea className="mt-1.5 block min-h-20 w-full rounded-md border border-line-strong p-3 font-normal" maxLength={1000} value={notes} onChange={(e) => setNotes(e.target.value)} />
      </label>
      {consents.length > 0 ? (
        <label className="text-[13px] font-semibold">
          Type your name to sign
          <input className="mt-1.5 block min-h-11 w-full rounded-md border border-line-strong px-3 font-normal" autoComplete="name" placeholder={clientName || "Your full name"} value={signature} onChange={(e) => setSignature(e.target.value)} />
        </label>
      ) : null}
      <p className="text-sm font-semibold">Nothing is charged today.</p>
      <Button variant="primary" pending={pending} onClick={consents.length > 0 ? confirm : confirmNoForms}>
        {consents.length > 0 ? "Sign & confirm booking" : "Confirm booking"}
      </Button>
      <span role="alert" className="text-sm text-danger-fg">{error ?? ""}</span>
    </StepCard>
  );

  function confirmNoForms() {
    setError(null);
    if (!accuracy || !policyOk) {
      setError("Please check each box to confirm.");
      return;
    }
    startPending(async () => {
      const book = new FormData();
      book.set("holdId", holdId);
      if (notes.trim()) book.set("notes", notes.trim());
      const r = await bookAnotherAppointmentAction(book);
      if (!r.ok) setError(r.error);
      else setBooked(r);
    });
  }
}
