"use client";

import { useRef, useState } from "react";
import { AppointmentSmsConsent } from "@/components/sms/AppointmentSmsConsent";
import { Button } from "@/components/ui/button";
import type { ActionResult } from "@/lib/actions/action-result";
import { SMS_TERMS_PATH } from "@/lib/sms/appointment-sms-copy";
import type { AppointmentChangePanel } from "@/lib/sms/appointment-change-portal";
import { setAppointmentChangeConsent } from "./appointment-change-actions";
import styles from "./portal-home.module.css";

export function PortalAppointmentChanges({ panel }: { panel: AppointmentChangePanel }) {
  const [checked, setChecked] = useState(false);
  const [pending, setPending] = useState<"agree" | "withdraw" | null>(null);
  const [result, setResult] = useState<ActionResult | null>(null);
  const started = useRef(false);
  const { withdrawal, optIn } = panel;

  async function save(action: "agree" | "withdraw") {
    const decision = action === "agree"
      ? checked && optIn && { action: "agree" as const, accepted: true, revision: optIn.offer.revision,
          wording: optIn.offer.wording, version: optIn.offer.version }
      : withdrawal && { action: "withdraw" as const, revision: withdrawal };
    if (!decision || started.current) return;
    started.current = true;
    setPending(action);
    try {
      setResult(await setAppointmentChangeConsent(decision));
    } catch {
      setResult({ ok: false, error: "We couldn’t confirm your choice. Reload the page to check." });
    }
  }

  return (
    <section className={styles.paper} aria-label="Appointment change texts" data-testid="portal-appointment-changes">
      <h2>Appointment change texts</h2>
      <p className="mb-3 text-sm">This choice is separate from booking confirmations, reminders and waitlist texts.</p>
      {result ? (
        <div>
          {result.ok ? <p role="status">{pending === "withdraw" ? "Appointment change texts turned off."
            : "Choice saved. It doesn’t undo a STOP. Delivery depends on your studio’s settings."}</p>
            : <p role="alert">{result.error}</p>}
          <button type="button" className="min-h-11 text-sm underline" onClick={() => window.location.reload()}>
            Reload your choices
          </button>
        </div>
      ) : (
        <fieldset disabled={!!pending} className="grid min-w-0 justify-items-start gap-3">
          {optIn && (
            <>
              <p className="text-sm">For the number ending in {optIn.lastFour}. Quiet hours may delay delivery.</p>
              <AppointmentSmsConsent text={{ version: optIn.offer.version, label: optIn.offer.wording,
                lines: [], terms: { href: SMS_TERMS_PATH, label: "Text messaging terms" } }}
                checked={checked} onChange={setChecked} />
              <Button type="button" variant="primary" pending={pending === "agree"} busyLabel="Saving…"
                disabled={!checked} onClick={() => void save("agree")}>Agree to appointment change texts</Button>
            </>
          )}
          {withdrawal && (
            <>
              <p className="text-sm">You previously agreed to these texts. Your studio’s settings and any STOP still apply.</p>
              <Button type="button" variant="secondary" pending={pending === "withdraw"} busyLabel="Saving…"
                onClick={() => void save("withdraw")}>Turn off appointment change texts</Button>
            </>
          )}
        </fieldset>
      )}
    </section>
  );
}
