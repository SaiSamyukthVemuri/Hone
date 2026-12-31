"use client";

import { useRef, useState } from "react";
import { AppointmentSmsConsent } from "@/components/sms/AppointmentSmsConsent";
import { Button } from "@/components/ui/button";
import type { ActionResult } from "@/lib/actions/action-result";
import type { RenewalOffer } from "@/lib/portal/sms-renewal";
import { renewAppointmentTexts } from "./sms-renewal-actions";
import styles from "./portal-home.module.css";

export function PortalSmsRenewal({ offer }: { offer: RenewalOffer }) {
  const [checked, setChecked] = useState(false);
  const [result, setResult] = useState<ActionResult | "saving" | null>(null);
  const submitted = useRef(false);
  const pending = result === "saving";

  async function renew() {
    if (!checked || submitted.current) return;
    submitted.current = true;
    setResult("saving");
    try {
      setResult(await renewAppointmentTexts(offer.proof, checked));
    } catch {
      setResult({ ok: false, error: "We couldn’t confirm your agreement. Reload to check before trying again." });
    }
  }

  return (
    <section className={styles.paper} aria-label="Appointment text agreement" data-testid="portal-sms-renewal">
      <h2>Appointment texts</h2>
      {result && result !== "saving" ? (
        result.ok ? <p role="status">Agreement renewed. Your reminder settings stay the same. This doesn’t undo a STOP.</p>
          : <p role="alert">{result.error}</p>
      ) : (
        <fieldset disabled={pending} className="grid min-w-0 justify-items-start gap-4">
          <p className="text-sm">You can renew your agreement for the number ending in {offer.lastFour}. Leave the box unchecked to keep things as they are.</p>
          <AppointmentSmsConsent text={offer.text} checked={checked} onChange={setChecked} />
          <Button variant="primary" pending={pending} busyLabel="Saving…" disabled={!checked} onClick={renew}>
            Renew appointment texts
          </Button>
        </fieldset>
      )}
    </section>
  );
}
