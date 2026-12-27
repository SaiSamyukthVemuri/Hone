"use client";

import { useState, useTransition } from "react";
import { OnlyOnceStarted } from "@/components/forms/only-once-started";
import { SaveStatus, useSaveFeedback } from "@/components/settings/save-status";
import { Panel } from "@/components/ui/panel";
import { SwitchRow } from "@/components/ui/switch";
import { actionFailureMessage } from "@/lib/actions/action-result";
import { setSeparateChartsAction } from "./visit-charts-actions";

export function VisitChartsSwitch({ initial, available }: { initial: boolean; available: boolean }) {
  const [on, setOn] = useState(initial);
  const [pending, startTransition] = useTransition();
  const feedback = useSaveFeedback();

  function toggle() {
    const next = !on;
    setOn(next);
    feedback.saving();
    const form = new FormData();
    form.set("separate_charts", String(next));
    startTransition(async () => {
      try {
        const result = await setSeparateChartsAction(form);
        if (result.ok) return feedback.saved();
        setOn(!next);
        feedback.failed(result.error);
      } catch (error) {
        setOn(!next);
        feedback.failed(actionFailureMessage(error));
      }
    });
  }

  return (
    <Panel title="Charts for each appointment" headingLevel={3}>
      <OnlyOnceStarted>
        <SwitchRow
          label="Separate charts for electrolysis and laser"
          description={on
            ? "Each appointment can have two charts: one for electrolysis and one for laser."
            : "Each appointment has one chart for the whole visit."}
          checked={on}
          pending={pending}
          disabled={!available}
          onChange={toggle}
        />
      </OnlyOnceStarted>
      <p className="text-sm text-fg-muted">
        The appointment still has one price. A second chart does not add a second charge. Charts you already have stay as they are.
      </p>
      {!available && <p role="status" className="text-sm text-fg-muted">This choice is not available yet.</p>}
      <SaveStatus state={feedback.state} />
    </Panel>
  );
}
