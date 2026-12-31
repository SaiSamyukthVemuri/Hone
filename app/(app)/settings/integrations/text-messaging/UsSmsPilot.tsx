"use client";

import { useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { AppointmentSmsConsent } from "@/components/sms/AppointmentSmsConsent";
import type { SmsConsentText } from "@/lib/sms/appointment-sms-copy";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { cx, FOCUS_RING } from "@/components/ui/control-base";
import { useStarted } from "@/lib/forms/early-answers";
import { US_SMS_PILOT, type PilotChoices, type PilotReceipt } from "@/lib/sms/us-sms-pilot-copy";
import { acceptUsSmsPilot, withdrawUsSmsPilot } from "./us-sms-pilot-actions";

const headings = {
  offered: "US text sponsorship offer",
  accepted: "US text sponsorship accepted",
  expired: "US text sponsorship expired",
  revoked: "US text sponsorship ended",
};

export function UsSmsPilot({ initial, canAccept, preview }: {
  initial: PilotReceipt;
  canAccept: boolean;
  preview?: SmsConsentText | null;
}) {
  const started = useStarted();
  const router = useRouter();
  const busy = useRef(false);
  const [receipt, setReceipt] = useState(initial);
  const [choices, setChoices] = useState<PilotChoices>({ confirmations: false, reminder_24h: false, reminder_2h: false });
  const [agreed, setAgreed] = useState(false);
  const [ending, setEnding] = useState(false);
  const [pending, setPending] = useState(false);
  const [expired, setExpired] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const state = expired && receipt.state !== "revoked" ? "expired" : receipt.state;
  const offered = state === "offered";
  const open = offered || state === "accepted";
  const selected = US_SMS_PILOT.kinds.filter(([key]) => receipt.choices[key]);
  const mayAgree = US_SMS_PILOT.kinds.some(([key]) => choices[key]);
  const enabled = started && !pending;

  useEffect(() => {
    if (!open) return;
    let timer: ReturnType<typeof setTimeout>;
    function checkExpiry() {
      const remaining = Date.parse(receipt.expiresAt) - Date.now();
      if (remaining <= 0) setExpired(true);
      else timer = setTimeout(checkExpiry, Math.min(remaining, 86_400_000));
    }
    timer = setTimeout(checkExpiry, Math.max(0, Math.min(Date.parse(receipt.expiresAt) - Date.now(), 86_400_000)));
    return () => clearTimeout(timer);
  }, [open, receipt.expiresAt]);

  async function submit() {
    if (busy.current || !open || !enabled || (!ending && (!offered || !canAccept || !agreed || !mayAgree))) return;
    busy.current = true;
    setPending(true);
    setError(null);
    try {
      const answer = ending
        ? await withdrawUsSmsPilot(receipt.proof)
        : await acceptUsSmsPilot({ proof: receipt.proof, agreed, ...choices });
      if (!answer.ok) {
        setError(answer.error);
        return;
      }
      setReceipt(answer.data);
      setEnding(false);
      router.refresh();
    } catch {
      setError("We couldn’t confirm the sponsorship change. Reload to check the receipt.");
    } finally {
      busy.current = false;
      setPending(false);
    }
  }

  return (
    <Card as="section" aria-labelledby="us-sms-pilot" data-testid="us-sms-pilot" className="flex flex-col gap-3 text-sm">
      <h2 id="us-sms-pilot" className="text-base font-semibold" aria-live="polite">{headings[state]}</h2>
      <dl className="flex flex-wrap gap-x-8 gap-y-2">
        <div><dt className="text-fg-muted">Total SMS parts</dt><dd className="font-medium">{receipt.maxParts}</dd></div>
        <div><dt className="text-fg-muted">Expiry</dt><dd className="font-medium">
          <time dateTime={receipt.expiresAt}>{receipt.expiresAt.slice(0, -1).replace("T", " ")} UTC</time>
        </dd></div>
      </dl>
      {!open && <p>This offer no longer covers any texts. Paid plans and email settings are separate.</p>}
      {selected.length > 0 && (
        <p>Choices on the receipt · {selected.map(([, label]) => label).join(", ")}</p>
      )}
      {open && US_SMS_PILOT.lines.map(line => <p key={line}>{line}</p>)}
      {selected.length > 0 && <p>Agreement recorded · {US_SMS_PILOT.agreement}</p>}
      <p className="text-fg-muted">Sponsorship terms {receipt.termsVersion.split("_").at(-1)} ·{" "}
        <a href="/sms-terms" target="_blank" rel="noreferrer"
          className={cx("inline-flex min-h-11 items-center rounded underline", FOCUS_RING)}>SMS Terms</a>
        {" "}updated {US_SMS_PILOT.termsUpdated}
      </p>
      {state === "accepted" && !ending && !error && preview && (
        <details data-testid="pilot-consent-preview">
          <summary className={cx("min-h-11 cursor-pointer rounded py-3 font-medium", FOCUS_RING)}>Preview client consent</summary>
          <p className="mb-3 text-fg-muted">
            This example uses the text types on your receipt that are still switched on.
            Clients can choose after approval. No permission is recorded here.
          </p>
          <AppointmentSmsConsent text={preview} checked={false} preview />
        </details>
      )}
      {offered && !canAccept && <p>Acceptance is unavailable right now. You can still decline this offer.</p>}
      {offered && canAccept && !ending && (
        <fieldset disabled={!enabled} className="flex flex-col">
          <legend className="font-medium">Choose at least one text type for this offer</legend>
          {US_SMS_PILOT.kinds.map(([key, label]) => (
            <label key={key} className="flex min-h-11 items-center gap-3">
              <input type="checkbox" autoComplete="off" className="size-4 shrink-0" checked={choices[key]}
                onChange={event => {
                  setChoices({ ...choices, [key]: event.currentTarget.checked });
                  setAgreed(false);
                }} />
              {label}
            </label>
          ))}
          <label className="flex min-h-11 items-center gap-3">
            <input type="checkbox" autoComplete="off" className="size-4 shrink-0" checked={agreed} disabled={!mayAgree}
              onChange={event => setAgreed(event.currentTarget.checked)} />
            {US_SMS_PILOT.agreement}
          </label>
        </fieldset>
      )}
      {open && ending && <p>{offered ? "Decline this offer for your studio?" : "Ending sponsorship stops coverage."} This doesn’t change your billing or email settings.</p>}
      {open && (
        <div className="flex flex-wrap gap-2">
          {ending ? (
            <Button variant="danger" pending={pending} busyLabel="Ending…" disabled={!enabled}
              onClick={() => void submit()}>Confirm withdrawal</Button>
          ) : offered && canAccept ? (
            <Button variant="primary" pending={pending} busyLabel="Saving…" disabled={!enabled || !agreed || !mayAgree}
              onClick={() => void submit()}>Accept sponsorship</Button>
          ) : null}
          <Button disabled={!enabled} onClick={() => { setError(null); setEnding(!ending); }}>
            {ending ? "Go back" : offered ? "Decline offer" : "End sponsorship"}
          </Button>
        </div>
      )}
      {error && <p role="alert" className="text-danger-fg">{error}</p>}
    </Card>
  );
}
