"use client";

import { useState, useTransition } from "react";
import { updateStudioDisplayPreferencesAction } from "../studio/actions";
import {
  BIRTHDAY_REMINDER_COLORS,
  resolveBirthdayColor,
} from "@/lib/birthday-colors";
import type { BirthdayReminderColor } from "@/lib/types/database";
import type { TimeFormat } from "@/lib/booking/tz";
import { Button } from "@/components/ui/button";
import { Option, OptionGroup } from "@/components/ui/option";
import { Panel } from "@/components/ui/panel";
import { SaveStatus, useSaveFeedback } from "@/components/settings/save-status";
import { useUnsavedChangesGuard } from "@/components/settings/unsaved-changes";
import { actionFailureMessage } from "@/lib/actions/action-result";

const TIME_FORMAT_OPTIONS: ReadonlyArray<{ value: TimeFormat; label: string }> =
  [
    { value: "12h", label: "12-hour · 2:30 PM" },
    { value: "24h", label: "24-hour · 14:30" },
  ];

type Props = {
  initialBirthdayColor: BirthdayReminderColor;
  initialTimeFormat: TimeFormat;
};

export function StudioDisplayPreferencesForm({
  initialBirthdayColor,
  initialTimeFormat,
}: Props) {
  const [saved, setSaved] = useState({
    color: initialBirthdayColor,
    timeFormat: initialTimeFormat,
  });
  const [birthdayColor, setBirthdayColor] =
    useState<BirthdayReminderColor>(initialBirthdayColor);
  const [timeFormat, setTimeFormat] = useState<TimeFormat>(initialTimeFormat);
  const [pending, startTransition] = useTransition();
  const feedback = useSaveFeedback();

  const dirty =
    birthdayColor !== saved.color || timeFormat !== saved.timeFormat;
  useUnsavedChangesGuard("studio-display-preferences", dirty);

  function handleSubmit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    feedback.saving();
    const fd = new FormData();
    fd.set("birthday_reminder_color", birthdayColor);
    fd.set("time_format", timeFormat);
    startTransition(async () => {
      try {
        const result = await updateStudioDisplayPreferencesAction(fd);
        if (result.ok) {
          setSaved({ color: birthdayColor, timeFormat });
          feedback.saved();
        } else {
          feedback.failed(result.error);
        }
      } catch (err) {
        feedback.failed(actionFailureMessage(err));
      }
    });
  }

  return (
    <form onSubmit={handleSubmit}>
      <Panel title="Calendar" headingLevel={3} className="gap-5">
        <div id="birthday-color" className="flex scroll-mt-24 flex-col gap-1.5">
          <OptionGroup legend={<span className="text-sm font-medium">Birthday reminder color</span>} className="flex flex-wrap gap-2">
            {BIRTHDAY_REMINDER_COLORS.map((opt) => (
              <Option
                key={opt.value}
                kind="button"
                size="chip"
                selected={birthdayColor === opt.value}
                onClick={() => {
                  setBirthdayColor(opt.value);
                  feedback.reset();
                }}
                label={
                  <span className="inline-flex items-center gap-2">
                    <span aria-hidden className={`inline-block h-3.5 w-3.5 rounded-full ${resolveBirthdayColor(opt.value).swatch}`} />
                    {opt.label}
                  </span>
                }
              />
            ))}
          </OptionGroup>
          <p className="text-xs text-fg-muted">
            Choose the accent color used for birthday reminders. Red is reserved
            for allergies and cautions.
          </p>
        </div>

        <div id="time-format" className="flex scroll-mt-24 flex-col gap-1.5">
          <OptionGroup legend={<span className="text-sm font-medium">Time format</span>} className="flex flex-wrap gap-2">
            {TIME_FORMAT_OPTIONS.map((opt) => (
              <Option
                key={opt.value}
                kind="button"
                size="chip"
                selected={timeFormat === opt.value}
                onClick={() => {
                  setTimeFormat(opt.value);
                  feedback.reset();
                }}
                label={opt.label}
              />
            ))}
          </OptionGroup>
          <p className="text-xs text-fg-muted">
            How times are shown on your calendar, dashboard, and availability.
            Client-facing messages (texts, emails, online booking) always use
            12-hour time.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-3 border-t border-line pt-4">
          <Button type="submit" variant="primary" disabled={!dirty} pending={pending} busyLabel="Saving">
            Save
          </Button>
          <SaveStatus state={feedback.state} savedLabel="Calendar display preferences saved." />
        </div>
      </Panel>
    </form>
  );
}
