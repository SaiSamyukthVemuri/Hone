"use client";

import { useState, useTransition } from "react";
import { updateOwnProfileAction } from "./actions";
import { SaveStatus, useSaveFeedback } from "@/components/settings/save-status";
import { useUnsavedChangesGuard } from "@/components/settings/unsaved-changes";
import { Button } from "@/components/ui/button";
import { fieldControlClass } from "@/components/ui/field";
import { Panel } from "@/components/ui/panel";
import { actionFailureMessage } from "@/lib/actions/action-result";

type Props = {
  initialDisplayName: string;
  email: string;
};

export function ProfileForm({ initialDisplayName, email }: Props) {
  const [displayName, setDisplayName] = useState(initialDisplayName);
  const [saved, setSaved] = useState(initialDisplayName);
  useUnsavedChangesGuard("profile-details", displayName !== saved);
  const [pending, startTransition] = useTransition();
  const feedback = useSaveFeedback();

  function handleSubmit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (!displayName.trim()) {
      feedback.failed("Your name is required.");
      return;
    }
    feedback.saving();
    const fd = new FormData();
    fd.set("display_name", displayName);

    startTransition(async () => {
      try {
        const result = await updateOwnProfileAction(fd);
        if (!result.ok) {
          feedback.failed(result.error);
          return;
        }
        setSaved(displayName);
        feedback.saved();
      } catch (err) {
        feedback.failed(actionFailureMessage(err));
      }
    });
  }

  return (
    <form onSubmit={handleSubmit}>
      <Panel title="About you" headingLevel={3} className="gap-5">
      <label id="your-name" className="flex scroll-mt-24 flex-col gap-1.5">
        <span className="text-sm font-medium">
          Your name<span className="ml-1 text-fg-muted">*</span>
        </span>
        <input
          value={displayName}
          onChange={(e) => setDisplayName(e.target.value)}
          required
          placeholder="The name your team will see"
          className={fieldControlClass({ className: "max-w-xl" })}
        />
        <span className="text-xs text-fg-muted">
          Shown next to sessions you perform and in the team roster.
        </span>
      </label>

      <div className="flex flex-col gap-1.5">
        <span className="text-sm font-medium">Email</span>
        <p className="text-sm text-fg-muted">
          {email}
        </p>
      </div>

      <div className="flex flex-wrap items-center gap-3 border-t border-line pt-4">
        <Button type="submit" variant="primary" pending={pending} busyLabel="Saving">
          Save
        </Button>
        <SaveStatus state={feedback.state} />
      </div>
      </Panel>
    </form>
  );
}
