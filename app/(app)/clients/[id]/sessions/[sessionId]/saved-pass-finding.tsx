"use client";

import { useRef, useState, useTransition } from "react";
import { ConfirmDialog } from "@/components/confirm-dialog";
import { removePassFindingAction } from "./remove-pass-finding-action";

type Target = Parameters<typeof removePassFindingAction>[0];

export function SavedPassFinding({ target, passNumber, closeOthers }: {
  target: Target;
  passNumber: number;
  closeOthers: () => boolean;
}) {
  const [open, setOpen] = useState(false);
  const [pending, startTransition] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const saving = useRef(false);

  function save() {
    if (saving.current || error) return;
    saving.current = true;
    startTransition(async () => {
      try {
        const result = await removePassFindingAction(target);
        if (result.ok) setOpen(false);
        else setError(result.error);
      } catch {
        setError("Could not confirm the save. Reload and check this pass before trying again.");
      } finally {
        saving.current = false;
      }
    });
  }

  return (
    <>
      <button
        type="button"
        aria-label={`Remove ${target.finding} from pass ${passNumber}`}
        className="inline-flex min-h-11 min-w-11 max-w-full items-center gap-2 rounded-full bg-surface-sunken px-3 text-left [overflow-wrap:anywhere]"
        onClick={() => { if (!saving.current && closeOthers()) setOpen(true); }}
      >
        <span>{target.finding}</span><span aria-hidden="true">×</span>
      </button>
      <ConfirmDialog
        open={open}
        title={`Remove this finding from pass ${passNumber}?`}
        description="The note, readings and other findings will stay on this pass."
        confirmLabel={error ? undefined : "Save removal"}
        cancelLabel={error ? "Close" : "Cancel"}
        busyLabel="Saving…"
        pending={pending}
        error={error}
        onConfirm={save}
        onCancel={() => { if (!saving.current) setOpen(false); }}
      >
        <p className="whitespace-pre-wrap [overflow-wrap:anywhere]">{target.finding}</p>
      </ConfirmDialog>
    </>
  );
}
