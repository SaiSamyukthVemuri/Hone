"use client";

import { useState, useTransition } from "react";
import { Button } from "@/components/ui/button";
import { FieldLabel, fieldControlClass } from "@/components/ui/field";
import { TEST_CODE_IDLE, type TestCodeState } from "@/lib/sms/sender-picker-copy";
import { checkTestNumberCodeAction, sendTestNumberCodeAction } from "./actions";

/**
 * Sam, 6 Dec: the owner proves the mobile number for the one test text with a one-time code before anything is set up. The verified id is
 * submitted with the setup form only once the code checked out, and only for the number it was sent to: editing the number drops it. The
 * server consumes it once, for that number, within ten minutes, whatever this component shows.
 */
export function TestNumberVerification() {
  const [phone, setPhone] = useState("");
  const [code, setCode] = useState("");
  const [sent, setSent] = useState<TestCodeState & { phone?: string }>(TEST_CODE_IDLE);
  const [checked, setChecked] = useState<TestCodeState>(TEST_CODE_IDLE);
  const [pending, start] = useTransition();
  const pendingId = sent.verificationId && sent.phone === phone ? sent.verificationId : null;
  const verifiedId = pendingId && checked.verified && checked.verificationId === pendingId ? pendingId : null;

  return (
    <div className="flex flex-col gap-2" data-picker-step="test-number">
      <FieldLabel label="Your mobile number, for one test text" required hint="Only you receive texts here: first a code, then the test text.">
        <input
          name="testDestination"
          type="tel"
          autoComplete="tel"
          required
          value={phone}
          onChange={(e) => setPhone(e.target.value)}
          className={fieldControlClass()}
        />
      </FieldLabel>
      <div>
        <Button
          type="button"
          disabled={pending || phone.trim() === ""}
          onClick={() =>
            start(async () => {
              const out = await sendTestNumberCodeAction(phone);
              setSent({ ...out, phone });
              setChecked(TEST_CODE_IDLE);
              setCode("");
            })
          }
        >
          Text me a code
        </Button>
      </div>
      {sent.message ? <p role="status" className="text-sm">{sent.message}</p> : null}
      {pendingId && !verifiedId ? (
        <div className="flex flex-wrap items-end gap-2">
          <FieldLabel label="Code" required>
            <input
              name="testCode"
              inputMode="numeric"
              autoComplete="one-time-code"
              maxLength={6}
              value={code}
              onChange={(e) => setCode(e.target.value)}
              className={fieldControlClass()}
            />
          </FieldLabel>
          <Button
            type="button"
            disabled={pending || !/^\d{6}$/.test(code.trim())}
            onClick={() =>
              start(async () => {
                setChecked(await checkTestNumberCodeAction({ verificationId: pendingId, phone, code }));
              })
            }
          >
            Check code
          </Button>
        </div>
      ) : null}
      {checked.message ? <p role="status" className="text-sm">{checked.message}</p> : null}
      {verifiedId ? <input type="hidden" name="testVerificationId" value={verifiedId} /> : null}
    </div>
  );
}
