"use client";

import { useState, useTransition } from "react";
import { SaveStatus, useSaveFeedback } from "@/components/settings/save-status";
import { Card } from "@/components/ui/card";
import { FOCUS_RING, UI_TRANSITION, cx } from "@/components/ui/control-base";
import { OptionGroup } from "@/components/ui/option";
import { PRACTITIONER_COLORS } from "@/lib/practitioner-colors";
import { updatePractitionerColorAction } from "./actions";
import { actionFailureMessage } from "@/lib/actions/action-result";

type Props = {
  initialColor: string;
};

export function ColorPicker({ initialColor }: Props) {
  const [selected, setSelected] = useState(initialColor);
  const [pending, startTransition] = useTransition();
  const feedback = useSaveFeedback();

  function pick(token: string) {
    if (token === selected || pending) return;
    feedback.saving();
    const previous = selected;
    setSelected(token);
    const fd = new FormData();
    fd.set("color", token);
    startTransition(async () => {
      try {
        const result = await updatePractitionerColorAction(fd);
        if (!result.ok) {
          setSelected(previous);
          feedback.failed(result.error);
          return;
        }
        feedback.saved();
      } catch (err) {
        setSelected(previous);
        feedback.failed(actionFailureMessage(err));
      }
    });
  }

  return (
    <Card as="section" id="calendar-color" padded={false} className="flex scroll-mt-24 flex-col gap-2 rounded-xl p-4" aria-label="Calendar color">
      <OptionGroup legend={<span className="text-sm font-medium">Calendar color</span>} className="-mx-1 flex flex-wrap">
          {PRACTITIONER_COLORS.map((c) => {
            const isSelected = c.token === selected;
            return (
              <button
                key={c.token}
                type="button"
                onClick={() => pick(c.token)}
                aria-disabled={pending || undefined}
                aria-label={`${c.label} appointment color${isSelected ? ", selected" : ""}`}
                aria-pressed={isSelected}
                className={cx("group flex size-11 cursor-pointer items-center justify-center rounded-full", FOCUS_RING)}
              >
                <span
                  aria-hidden="true"
                  className={cx(
                    "size-7 rounded-full ring-offset-2 ring-offset-surface",
                    c.bg,
                    UI_TRANSITION,
                    isSelected ? "ring-2 ring-fg" : "group-hover:ring-2 group-hover:ring-line-strong",
                  )}
                />
              </button>
            );
          })}
      </OptionGroup>
      <p className="text-xs text-fg-muted">
        Your appointments will appear in this color on the calendar.
      </p>
      <SaveStatus state={feedback.state} savedLabel="Calendar colour saved." />
    </Card>
  );
}
