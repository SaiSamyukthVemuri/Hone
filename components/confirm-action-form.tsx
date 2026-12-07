"use client";

import { useId, useRef, useState, useTransition } from "react";
import { Button, type ButtonVariant } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/confirm-dialog";
import { isActionFailure, type ActionResult } from "@/lib/actions/action-result";

type Props = {
  action: (formData: FormData) => Promise<void | ActionResult>;
  fields: Record<string, string>;
  triggerLabel: string;
  triggerAriaLabel?: string;
  title: string;
  description: string;
  confirmLabel: string;
  busyLabel?: string;
  tone?: "default" | "danger";
  triggerVariant?: ButtonVariant;
  afterSuccess?: { focusId: string; announceId: string; message: string };
};

const SETTLE_POLL_MS = 50;
const SETTLE_MAX_MS = 3000;

function moveFocusAfterRemoval(trigger: HTMLElement | null, after: NonNullable<Props["afterSuccess"]>) {
  const started = Date.now();
  const tick = () => {
    const gone = !trigger || !trigger.isConnected;
    if (gone || Date.now() - started > SETTLE_MAX_MS) {
      const target = document.getElementById(after.focusId);
      if (target && (document.activeElement === document.body || document.activeElement === null || gone)) target.focus();
      const live = document.getElementById(after.announceId);
      if (live) live.textContent = after.message;
      return;
    }
    window.setTimeout(tick, SETTLE_POLL_MS);
  };
  window.setTimeout(tick, SETTLE_POLL_MS);
}

export function ConfirmActionForm({
  action,
  fields,
  triggerLabel,
  triggerAriaLabel,
  title,
  description,
  confirmLabel,
  busyLabel = "Working…",
  tone = "danger",
  triggerVariant = "secondary",
  afterSuccess,
}: Props) {
  const triggerId = useId();
  const [open, setOpen] = useState(false);
  const [pending, startTransition] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const inFlight = useRef(false);

  function onConfirm() {
    if (inFlight.current) return;
    inFlight.current = true;
    const fd = new FormData();
    for (const [k, v] of Object.entries(fields)) fd.set(k, v);
    setError(null);
    startTransition(async () => {
      try {
        const result = await action(fd);
        // An action that RETURNS a refusal (HON-124 item 20: production redacts a thrown message) must not read as success: the dialog stays
        // open and shows its own plain sentence, so the person can cancel or try again.
        if (isActionFailure(result)) {
          setError(result.error);
          return;
        }
        setOpen(false);
        if (afterSuccess) moveFocusAfterRemoval(document.getElementById(triggerId), afterSuccess);
      } catch {
        setError("That did not go through. Check the list, then try again.");
      } finally {
        inFlight.current = false;
      }
    });
  }

  return (
    <>
      <Button id={triggerId} type="button" variant={triggerVariant} size="sm" aria-label={triggerAriaLabel} onClick={() => { setError(null); setOpen(true); }}>
        {triggerLabel}
      </Button>
      <ConfirmDialog
        open={open}
        title={title}
        description={description}
        confirmLabel={confirmLabel}
        busyLabel={busyLabel}
        tone={tone}
        pending={pending}
        error={error}
        onConfirm={onConfirm}
        onCancel={() => setOpen(false)}
      />
    </>
  );
}
