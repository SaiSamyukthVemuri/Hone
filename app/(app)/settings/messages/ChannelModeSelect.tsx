"use client";

import { useState, useTransition } from "react";
import { fieldControlClass } from "@/components/ui/field";
import { MODE_LABELS, type ChannelMode, type ModeNotification } from "@/lib/messages/channel-mode";
import { setMessageChannelModeAction } from "./actions";

export function ChannelModeSelect({ notification, initial, modes, label }: { notification: ModeNotification; initial: ChannelMode; modes: ChannelMode[]; label: string }) {
  const [mode, setMode] = useState<ChannelMode>(initial);
  const [pending, startTransition] = useTransition();
  const [error, setError] = useState<string | null>(null);

  function change(next: ChannelMode) {
    const previous = mode;
    setMode(next);
    setError(null);
    const fd = new FormData();
    fd.set("notification", notification);
    fd.set("mode", next);
    startTransition(async () => {
      const res = await setMessageChannelModeAction(fd);
      if (!res.ok) {
        setMode(previous);
        setError(res.error);
      }
    });
  }

  return (
    <span className="flex w-full flex-col items-start gap-1">
      <label className="flex w-full flex-col gap-1 text-xs text-fg-muted">
        Sent by
        <select
          aria-label={label}
          aria-busy={pending || undefined}
          value={mode}
          disabled={pending}
          onChange={(event) => change(event.target.value as ChannelMode)}
          className={fieldControlClass({ className: "max-w-xs" })}
        >
          {modes.map((m) => (
            <option key={m} value={m}>
              {MODE_LABELS[m]}
            </option>
          ))}
        </select>
      </label>
      <span className="text-xs text-fg-muted" aria-live="polite">
        {pending ? "Saving…" : null}
      </span>
      {error && (
        <span role="alert" className="text-xs text-danger-fg">
          {error}
        </span>
      )}
    </span>
  );
}

export function TextTest({ sample }: { sample: string }) {
  return (
    <details className="w-full text-sm">
      <summary className="inline-flex min-h-11 cursor-pointer items-center text-xs text-fg-muted underline underline-offset-4 pointer-fine:min-h-0">
        Test text
      </summary>
      <div className="mt-2 flex max-w-xs flex-col gap-1">
        <p className="rounded-lg bg-surface-sunken px-3 py-2 text-sm text-fg [overflow-wrap:anywhere]">{sample}</p>
        <p className="text-xs text-fg-muted">Simulated: nothing is sent. This is what a client would get.</p>
      </div>
    </details>
  );
}
