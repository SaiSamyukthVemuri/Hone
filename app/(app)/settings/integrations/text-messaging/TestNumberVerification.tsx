"use client";

import { useEffect, useId, useRef, useState, useTransition, type KeyboardEvent } from "react";
import { Button } from "@/components/ui/button";
import { FieldLabel, fieldControlClass } from "@/components/ui/field";
import { PICKER_IDLE, TEST_CODE_LIMITS, type PickerActionState, type TestCodeRefusal, type TestCodeState } from "@/lib/sms/sender-picker-copy";
import { checkTestNumberCodeAction, sendTestNumberCodeAction } from "./actions";
import { FieldError } from "./SetupFormFields";
import { StepCheck, useNoteProgress } from "./SetupSteps";

type Challenge = {
  id: string;
  phone: string;
  setupResult: PickerActionState;
  message: string | null;
  worksUntil: number;
  simulation: TestCodeState["simulation"];
};

const SPENT_CODE: ReadonlySet<TestCodeRefusal> = new Set(["expired", "not_found", "too_many_attempts"]);
const EXPIRED = "That code has expired. Ask for a new one.";

const clock = (at: number) => new Date(at).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
const onEnter = (run: () => void) => (e: KeyboardEvent) => {
  if (e.key !== "Enter") return;
  e.preventDefault();
  run();
};

export function TestNumberVerification({ setupResult = PICKER_IDLE, onVerified }: { setupResult?: PickerActionState; onVerified?: (verified: boolean) => void }) {
  const [phone, setPhone] = useState("");
  const [code, setCode] = useState("");
  const [challenge, setChallenge] = useState<Challenge | null>(null);
  const [expiredId, setExpiredId] = useState<string | null>(null);
  const [provedId, setProvedId] = useState<string | null>(null);
  const [sendRefusal, setSendRefusal] = useState<TestCodeState | null>(null);
  const [codeRefusal, setCodeRefusal] = useState<TestCodeState | null>(null);
  const [sends, setSends] = useState<Record<string, number>>({});
  const [sending, startSending] = useTransition();
  const [checking, startChecking] = useTransition();
  const phoneInput = useRef<HTMLInputElement>(null);
  const codeInput = useRef<HTMLInputElement>(null);
  const success = useRef<HTMLParagraphElement>(null);
  const phoneErrorId = useId();
  const codeErrorId = useId();
  const note = useNoteProgress();

  const current = challenge && challenge.setupResult === setupResult && challenge.phone === phone ? challenge : null;
  const expired = current !== null && expiredId === current.id;
  const verifiedId = current && !expired && provedId === current.id ? current.id : null;
  const verified = verifiedId !== null;
  const needsFreshCode = !setupResult.ok && challenge !== null && challenge.setupResult !== setupResult && provedId === challenge.id;
  const spent = expired || (codeRefusal?.reason !== undefined && SPENT_CODE.has(codeRefusal.reason));
  const codeError = expired ? EXPIRED : (codeRefusal?.message ?? null);
  const limitReached = (sends[phone] ?? 0) >= TEST_CODE_LIMITS.startsPerNumberPerHour;
  const busy = sending || checking;

  useEffect(() => {
    if (!challenge) return;
    const timer = window.setTimeout(() => setExpiredId(challenge.id), Math.max(0, challenge.worksUntil - Date.now()));
    codeInput.current?.focus();
    return () => window.clearTimeout(timer);
  }, [challenge]);
  useEffect(() => {
    onVerified?.(verified);
    note({ mobileVerified: verified });
    if (verified) success.current?.focus();
  }, [verified, onVerified, note]);
  useEffect(() => () => note({ mobileVerified: false }), [note]);

  const send = () => {
    if (busy || limitReached || phone.trim() === "") return;
    startSending(async () => {
      const out = await sendTestNumberCodeAction(phone);
      if (!out.ok || !out.verificationId) {
        setSendRefusal(out);
        if (out.reason === "rate_limited") setSends((n) => ({ ...n, [phone]: TEST_CODE_LIMITS.startsPerNumberPerHour }));
        phoneInput.current?.focus();
        return;
      }
      setSendRefusal(null);
      setCodeRefusal(null);
      setCode("");
      setSends((n) => ({ ...n, [phone]: (n[phone] ?? 0) + 1 }));
      setChallenge({
        id: out.verificationId,
        phone,
        setupResult,
        message: out.message,
        worksUntil: Date.now() + TEST_CODE_LIMITS.ttlSeconds * 1000,
        simulation: out.simulation,
      });
    });
  };
  const check = () => {
    if (busy || !current || spent || !/^\d{6}$/.test(code.trim())) return;
    startChecking(async () => {
      const out = await checkTestNumberCodeAction({ verificationId: current.id, phone, code });
      if (out.ok && out.verified && out.verificationId === current.id) {
        setCodeRefusal(null);
        setProvedId(current.id);
        return;
      }
      setCodeRefusal(out);
      codeInput.current?.focus();
    });
  };

  const limitNote = limitReached && !verified ? <p className="text-sm">You have used the codes for this number for now. Try again in an hour.</p> : null;

  return (
    <div className="flex flex-col gap-3" data-picker-step="test-number">
      <p className="text-sm">
        Hone asks Twilio Verify to text a 6-digit code to the mobile you enter here. Once your studio&apos;s number is set up, Hone
        sends the same mobile one test appointment text.
      </p>
      <div className="flex flex-col gap-1.5">
        <FieldLabel label="Your own mobile number" required hint="We ask for it to check it is you setting this up. Clients never see it.">
          <input
            ref={phoneInput}
            name="testDestination"
            type="tel"
            autoComplete="tel"
            required
            value={phone}
            readOnly={busy}
            onChange={(e) => {
              setPhone(e.target.value);
              setSendRefusal(null);
              setCodeRefusal(null);
            }}
            onKeyDown={onEnter(() => (current ? undefined : send()))}
            aria-invalid={sendRefusal ? true : undefined}
            aria-describedby={sendRefusal ? phoneErrorId : undefined}
            className={fieldControlClass()}
          />
        </FieldLabel>
        {sendRefusal?.message ? <FieldError id={phoneErrorId}>{sendRefusal.message}</FieldError> : null}
      </div>

      {needsFreshCode ? <p role="status" className="text-sm">Request a new code before retrying setup.</p> : null}

      {!current ? (
        <div className="flex flex-col gap-2">
          <div>
            <Button type="button" pending={sending} busyLabel="Sending code…" disabled={phone.trim() === "" || limitReached} onClick={send}>Text me a code</Button>
          </div>
          {limitNote}
        </div>
      ) : null}

      {current && !verified ? (
        <div className="flex flex-col gap-3">
          <p role="status" className="text-sm">
            {current.message} {expired ? "" : `The code works until ${clock(current.worksUntil)}.`}
          </p>
          {current.simulation ? (
            <div data-testid="verification-simulation" role="note" aria-label="Simulation" className="flex flex-col gap-1 rounded-md border border-line bg-surface-sunken p-3 text-sm">
              <p className="font-semibold">Simulation</p>
              <p>Test studio only. No text will arrive on this phone.</p>
              <p>Enter <strong className="tabular-nums">{current.simulation.passCode}</strong> to pass. Any other six digits shows what a wrong code looks like.</p>
            </div>
          ) : null}
          <div className="flex flex-col gap-1.5">
            <FieldLabel label="6-digit code" required hint="From the text we sent to your own mobile.">
              <input
                ref={codeInput}
                name="testCode"
                inputMode="numeric"
                autoComplete="one-time-code"
                maxLength={6}
                value={code}
                readOnly={checking}
                onChange={(e) => {
                  setCode(e.target.value);
                  if (!spent) setCodeRefusal(null);
                }}
                onKeyDown={onEnter(check)}
                aria-invalid={codeError ? true : undefined}
                aria-describedby={codeError ? codeErrorId : undefined}
                className={fieldControlClass()}
              />
            </FieldLabel>
            {codeError ? <FieldError id={codeErrorId}>{codeError}</FieldError> : null}
          </div>
          <div className="flex flex-wrap gap-2">
            <Button type="button" variant="primary" pending={checking} busyLabel="Checking…" disabled={busy || spent || !/^\d{6}$/.test(code.trim())} onClick={check}>Check code</Button>
            <Button type="button" pending={sending} busyLabel="Sending code…" disabled={busy || limitReached} onClick={send}>Resend code</Button>
          </div>
          {limitNote}
        </div>
      ) : null}

      {current && verified ? (
        <p ref={success} tabIndex={-1} role="status" className="flex items-center gap-2 text-sm font-medium text-success-fg outline-hidden">
          <StepCheck />
          Mobile number verified. Finish setup by {clock(current.worksUntil)}.
        </p>
      ) : null}
      {verifiedId ? <input type="hidden" name="testVerificationId" value={verifiedId} /> : null}
    </div>
  );
}
