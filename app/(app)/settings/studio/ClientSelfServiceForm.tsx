"use client";

import { PORTAL_OFF_STAFF_MESSAGE } from "@/lib/booking/client-self-service-policy";

import { useState, useTransition } from "react";
import { OnlyOnceStarted } from "@/components/forms/only-once-started";
import { SaveStatus, useSaveFeedback } from "@/components/settings/save-status";
import { Panel } from "@/components/ui/panel";
import { SwitchRow } from "@/components/ui/switch";
import { actionFailureMessage } from "@/lib/actions/action-result";
import { setClientSelfServiceAction } from "./actions";

type Initial = { cancellation: boolean; reschedule: boolean };

const ROWS: ReadonlyArray<{
  key: keyof Initial;
  label: string;
  helper: string;
}> = [
  {
    key: "cancellation",
    label: "Let clients cancel online",
    helper:
      "When off, the cancel link in emails and on the booking page tells the client the studio handles cancellations directly. Their appointment is not changed.",
  },
  {
    key: "reschedule",
    label: "Let clients reschedule online",
    helper:
      "When off, the reschedule link tells the client the studio handles changes directly. Their appointment is not changed.",
  },
];

export function ClientSelfServiceForm({
  initial,
  portalEnabled = true,
  studioManaged = false,
}: {
  initial: Initial;
  portalEnabled?: boolean;
  studioManaged?: boolean;
}) {
  const [state, setState] = useState(initial);
  const [pending, startTransition] = useTransition();
  const [changing, setChanging] = useState<keyof Initial | null>(null);
  const feedback = useSaveFeedback();

  function toggle(key: keyof Initial) {
    const next = { ...state, [key]: !state[key] };
    setState(next);
    setChanging(key);
    feedback.saving();
    const fd = new FormData();
    fd.set("client_cancellation_enabled", next.cancellation ? "true" : "false");
    fd.set("client_reschedule_enabled", next.reschedule ? "true" : "false");
    startTransition(async () => {
      try {
        const res = await setClientSelfServiceAction(fd);
        if (res.ok) return feedback.saved();
        setState(state);
        feedback.failed(res.error);
      } catch (err) {
        setState(state);
        feedback.failed(actionFailureMessage(err));
      }
    });
  }

  return (
    <Panel title="Online changes" headingLevel={3} aside={studioManaged ? "Paused" : undefined}>
      <p className="text-sm text-fg-muted">
        Choose what clients can change themselves from their email links. Reminders and
        aftercare emails keep sending either way; only the cancel and reschedule options change. The client portal and online rebooking are not affected by these switches.
      </p>
      {studioManaged && <p className="text-sm text-fg-muted">Studio-managed appointments is on. These saved preferences apply again when you turn it off.</p>}
      {!portalEnabled && (
        <p
          data-testid="client-portal-off-status"
          className="rounded-md bg-surface-sunken p-3 text-sm text-fg"
        >
          {PORTAL_OFF_STAFF_MESSAGE}
        </p>
      )}
      <OnlyOnceStarted>
      <div className="divide-y divide-line border-t border-line">
        {ROWS.map((r) => (
          <SwitchRow
            key={r.key}
            label={r.label}
            description={r.helper}
            checked={state[r.key]}
            pending={pending && changing === r.key}
            disabled={studioManaged || (pending && changing !== r.key)}
            onChange={() => toggle(r.key)}
            className="py-3"
          />
        ))}
      </div>
      </OnlyOnceStarted>
      <SaveStatus state={feedback.state} savedLabel="Client self-service settings saved." />
    </Panel>
  );
}
