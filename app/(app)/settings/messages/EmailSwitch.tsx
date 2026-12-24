"use client";

import { useState, useTransition } from "react";
import { CONTROL_MIN_TOUCH, cx } from "@/components/ui/control-base";
import type { EmailSwitchKey } from "@/lib/messages/overview";
import { setMessageEmailSwitchAction } from "./actions";

export function EmailSwitch({ switchKey, initial, label }: { switchKey: EmailSwitchKey; initial: boolean; label: string }) {
  const [on, setOn] = useState(initial);
  const [pending, startTransition] = useTransition();
  const [error, setError] = useState<string | null>(null);

  function change(next: boolean) {
    setOn(next);
    setError(null);
    const fd = new FormData();
    fd.set("key", switchKey);
    fd.set("value", next ? "true" : "false");
    startTransition(async () => {
      const res = await setMessageEmailSwitchAction(fd);
      if (!res.ok) {
        setOn(!next);
        setError(res.error);
      }
    });
  }

  return (
    <span className="flex flex-col items-start gap-1">
      <label className={cx(CONTROL_MIN_TOUCH, "cursor-pointer gap-2")}>
        <input
          type="checkbox"
          role="switch"
          aria-label={label}
          aria-busy={pending || undefined}
          checked={on}
          disabled={pending}
          onChange={(event) => change(event.target.checked)}
          className="peer sr-only"
        />
        <span
          aria-hidden="true"
          className="relative h-6 w-10 rounded-full bg-neutral-200 transition-colors after:absolute after:left-1 after:top-1 after:h-4 after:w-4 after:rounded-full after:bg-white after:shadow-sm after:transition-transform peer-checked:bg-neutral-900 peer-checked:after:translate-x-4 peer-focus-visible:ring-2 peer-focus-visible:ring-neutral-900 peer-focus-visible:ring-offset-2 peer-disabled:opacity-60 motion-reduce:transition-none motion-reduce:after:transition-none"
        />
        <span className="w-16 text-sm text-fg-muted" aria-live="polite">
          {pending ? "Saving…" : on ? "Email on" : "Email off"}
        </span>
      </label>
      {error && (
        <span role="alert" className="text-xs text-danger-fg">
          {error}
        </span>
      )}
    </span>
  );
}
