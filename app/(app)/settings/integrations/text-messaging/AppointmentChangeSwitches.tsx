"use client";

import { useRef, useState } from "react";
import { Card } from "@/components/ui/card";
import { SwitchRow } from "@/components/ui/switch";
import { actionFailureMessage, type ActionResult } from "@/lib/actions/action-result";
import type { AppointmentChangeSettings } from "@/lib/sms/appointment-change";
import { saveAppointmentChangeSwitch } from "./appointment-change-actions";

type Setting = keyof AppointmentChangeSettings;
const labels = { cancellations: "Cancellations", reschedules: "Rescheduled appointments" };

export function AppointmentChangeSwitches({ studioId, settings, available }: {
  studioId: string; settings: AppointmentChangeSettings; available: boolean;
}) {
  const [values, setValues] = useState(settings);
  const [pending, setPending] = useState<Setting | null>(null);
  const [answer, setAnswer] = useState<ActionResult | null>(null);
  const busy = useRef(false);

  async function change(setting: Setting, enabled: boolean) {
    if (busy.current || (enabled && !available)) return;
    busy.current = true;
    setPending(setting);
    setAnswer(null);
    try {
      const result = await saveAppointmentChangeSwitch(studioId, setting, enabled);
      if (result.ok) setValues((current) => ({ ...current, [setting]: enabled }));
      setAnswer(result);
    } catch (error) {
      setAnswer({ ok: false, error: actionFailureMessage(error) });
    } finally {
      busy.current = false;
      setPending(null);
    }
  }

  return (
    <Card as="section" data-testid="appointment-change-settings" aria-label="Appointment change texts">
      <h2 className="font-medium">Appointment change texts</h2>
      <p className="mt-1 text-sm text-fg-muted">
        Clients choose these texts separately in their portal. Each setting saves on its own. Email settings stay the same.
      </p>
      {!available && <p className="mt-2 text-sm">You can turn settings off here. To turn one on, check that texting is active.</p>}
      <div className="mt-3 divide-y divide-border">
        {(["cancellations", "reschedules"] as const).map((setting) => (
          <SwitchRow key={setting} autoComplete="off" label={labels[setting]} checked={values[setting]}
            pending={pending === setting} disabled={(!!pending && pending !== setting) || (!available && !values[setting])}
            onChange={(event) => void change(setting, event.currentTarget.checked)} />
        ))}
      </div>
      <p role={answer && !answer.ok ? "alert" : "status"} className="min-h-5 text-sm">
        {pending ? "Saving…" : answer?.ok ? "Saved" : answer?.error}
      </p>
    </Card>
  );
}
